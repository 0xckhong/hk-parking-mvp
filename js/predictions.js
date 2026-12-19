import {
  GITHUB_STATS_BASE_URL,
  SUPABASE_PUBLIC_CONFIG,
  WEEKDAY_OPTIONS,
  HALF_HOUR_OPTIONS
} from './config.js';
import { loadLocalSupabaseConfig } from './storage.js';

const predictionCache = new Map();
const githubDayCache = new Map();
const CACHE_TTL_MS = 5 * 60 * 1000;

/**
 * 以香港時區 (Asia/Hong_Kong, UTC+8) 計算目前嘅 dayOfWeek (0-6) 與 hourSlot (0-47)
 */
export function getCurrentHktDayAndSlot(date = new Date()) {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'Asia/Hong_Kong',
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    }).formatToParts(date);

    const map = {};
    for (const p of parts) {
      map[p.type] = p.value;
    }

    const wkMap = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
    const dayOfWeek = wkMap[map.weekday] ?? date.getDay();
    const hour = Number(map.hour === '24' ? 0 : map.hour);
    const minute = Number(map.minute || 0);
    const hourSlot =
      (Number.isFinite(hour) ? hour : 0) * 2 + (minute >= 30 ? 1 : 0);

    return {
      dayOfWeek,
      hourSlot: Math.min(47, Math.max(0, hourSlot))
    };
  } catch {
    const hourSlot = date.getHours() * 2 + (date.getMinutes() >= 30 ? 1 : 0);
    return { dayOfWeek: date.getDay(), hourSlot };
  }
}

export function formatDayAndSlotLabel(dayOfWeek, hourSlot) {
  const dayLabel =
    WEEKDAY_OPTIONS.find((d) => d.value === Number(dayOfWeek))?.label || '同日';
  const timeLabel =
    HALF_HOUR_OPTIONS.find((h) => h.slot === Number(hourSlot))?.label || '同時段';
  return `${dayLabel} ${timeLabel}`;
}

/**
 * 安全防呆檢查：嚴格禁止喺前端使用 SUPABASE_SERVICE_ROLE_KEY 或 sb_secret_ 金鑰！
 */
export function validateFrontendAnonKey(key) {
  const trimmed = String(key || '').trim();
  if (!trimmed) {
    return { valid: false, isForbiddenSecret: false, reason: '未設定 SUPABASE_ANON_KEY' };
  }

  if (trimmed.startsWith('sb_secret_')) {
    return {
      valid: false,
      isForbiddenSecret: true,
      reason: '安全攔截：偵測到後端專用 sb_secret_ 金鑰！前端只可使用唯讀 anon / publishable key。'
    };
  }

  const parts = trimmed.split('.');
  if (parts.length === 3) {
    try {
      const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
      const padded = base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), '=');
      const payload = JSON.parse(atob(padded));
      if (payload?.role === 'service_role') {
        return {
          valid: false,
          isForbiddenSecret: true,
          reason: '安全攔截：偵測到 service_role 最高權限金鑰！前端已拒絕連線，請改用唯讀 SUPABASE_ANON_KEY。'
        };
      }
    } catch {
      // 非標準 JSON payload 則交由伺服器驗證
    }
  }

  return { valid: true, isForbiddenSecret: false, reason: '' };
}

export function getActiveSupabaseConfig() {
  const local = loadLocalSupabaseConfig();
  const url = (local.url || SUPABASE_PUBLIC_CONFIG.url || '').trim().replace(/\/+$/, '');
  const anonKey = (local.anonKey || SUPABASE_PUBLIC_CONFIG.anonKey || '').trim();
  return { url, anonKey, isFromLocal: Boolean(local.url || local.anonKey) };
}

export function clearPredictionCache() {
  predictionCache.clear();
  githubDayCache.clear();
}

function formatSlotHHMM(slot) {
  const s = ((Number(slot) % 48) + 48) % 48;
  const hh = String(Math.floor(s / 2)).padStart(2, '0');
  const mm = s % 2 === 0 ? '00' : '30';
  return `${hh}:${mm}`;
}

function circularSlotDiff(a, b) {
  const diff = Math.abs(a - b);
  return Math.min(diff, 48 - diff);
}

async function fetchGithubDayData(dow) {
  const cachedDay = githubDayCache.get(dow);
  if (cachedDay && Date.now() - cachedDay.ts < CACHE_TTL_MS) {
    return cachedDay.data;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const bucket = Math.floor(Date.now() / CACHE_TTL_MS);
    const res = await fetch(
      `${GITHUB_STATS_BASE_URL.replace(/\/+$/, '')}/stats_day_${dow}.json?t=${bucket}`,
      { signal: controller.signal }
    );
    if (res.status === 404) {
      const empty = { slots: {} };
      githubDayCache.set(dow, { ts: Date.now(), data: empty });
      return empty;
    }
    if (!res.ok) {
      throw new Error(`GitHub Stats HTTP ${res.status}`);
    }
    const data = await res.json();
    githubDayCache.set(dow, { ts: Date.now(), data });
    return data;
  } catch (err) {
    console.warn(`讀取 GitHub 自動統計分支 day ${dow} 暫時略過:`, err);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function parseStatTuple(arr) {
  if (!Array.isArray(arr) || arr.length < 3) return null;
  const n = Number(arr[0]);
  if (!Number.isFinite(n) || n < 1) return null;
  const sumVac = Number(arr[1]);
  const fullCnt = Number(arr[2]);
  return {
    n,
    avgVac: Math.max(0, sumVac / n),
    fullProb: Math.min(100, Math.max(0, (fullCnt / n) * 100))
  };
}

function estimateFromDaySlots(slotsObj, targetSlot, pid, maxDistSlots) {
  if (!slotsObj || typeof slotsObj !== 'object') return null;

  // 1. 精準同時段直接命中
  const exact = parseStatTuple(slotsObj[String(targetSlot)]?.[pid]);
  if (exact) {
    return {
      sampleCount: Math.max(1, Math.round(exact.n)),
      avgVacancy: Math.round(exact.avgVac),
      fullProbPct: Math.round(exact.fullProb),
      isEstimated: false,
      matchType: 'exact',
      sourceNote: '精準同時段往績'
    };
  }

  // 2. 同日相鄰時段線性插值／最近時段推算
  let bestBefore = null;
  let bestAfter = null;
  let bestNearest = null;

  for (const [k, slotMap] of Object.entries(slotsObj)) {
    const s = Number(k);
    if (!Number.isInteger(s)) continue;
    const dist = circularSlotDiff(s, targetSlot);
    if (dist === 0 || dist > maxDistSlots) continue;
    const stat = parseStatTuple(slotMap?.[pid]);
    if (!stat) continue;

    if (!bestNearest || dist < bestNearest.dist) {
      bestNearest = { slot: s, dist, stat };
    }
    const signedDelta = ((s - targetSlot + 72) % 48) - 24; // -24..+23
    if (signedDelta < 0 && (!bestBefore || dist < bestBefore.dist)) {
      bestBefore = { slot: s, dist, stat };
    } else if (signedDelta > 0 && (!bestAfter || dist < bestAfter.dist)) {
      bestAfter = { slot: s, dist, stat };
    }
  }

  if (bestBefore && bestAfter) {
    const totalD = bestBefore.dist + bestAfter.dist;
    const wBefore = bestAfter.dist / totalD;
    const wAfter = bestBefore.dist / totalD;
    return {
      sampleCount: Math.max(1, Math.round(bestBefore.stat.n + bestAfter.stat.n)),
      avgVacancy: Math.round(bestBefore.stat.avgVac * wBefore + bestAfter.stat.avgVac * wAfter),
      fullProbPct: Math.round(bestBefore.stat.fullProb * wBefore + bestAfter.stat.fullProb * wAfter),
      isEstimated: true,
      matchType: 'same_day_near',
      sourceNote: `參考同日 ${formatSlotHHMM(bestBefore.slot)}–${formatSlotHHMM(bestAfter.slot)} 估算`
    };
  }

  if (bestNearest) {
    return {
      sampleCount: Math.max(1, Math.round(bestNearest.stat.n)),
      avgVacancy: Math.round(bestNearest.stat.avgVac),
      fullProbPct: Math.round(bestNearest.stat.fullProb),
      isEstimated: true,
      matchType: 'same_day_near',
      sourceNote: `參考同日 ${formatSlotHHMM(bestNearest.slot)} 估算`
    };
  }

  return null;
}

function estimateAcrossDays(dayEntries, targetSlot, pid, maxDistSlots, groupLabel) {
  let wSum = 0;
  let vacWSum = 0;
  let fullWSum = 0;
  let totalSamples = 0;
  let minDist = Infinity;

  for (const { data } of dayEntries) {
    const slotsObj = data?.slots;
    if (!slotsObj) continue;
    for (const [k, slotMap] of Object.entries(slotsObj)) {
      const s = Number(k);
      if (!Number.isInteger(s)) continue;
      const dist = circularSlotDiff(s, targetSlot);
      if (dist > maxDistSlots) continue;
      const stat = parseStatTuple(slotMap?.[pid]);
      if (!stat) continue;

      const weight = 1 / (1 + dist * 0.75);
      wSum += weight;
      vacWSum += stat.avgVac * weight;
      fullWSum += stat.fullProb * weight;
      totalSamples += stat.n;
      if (dist < minDist) minDist = dist;
    }
  }

  if (wSum <= 0) return null;
  const distTag = minDist === 0 ? '同時段' : '相近時段';
  return {
    sampleCount: Math.max(1, Math.round(totalSamples)),
    avgVacancy: Math.round(vacWSum / wSum),
    fullProbPct: Math.round(fullWSum / wSum),
    isEstimated: true,
    matchType: 'day_group_est',
    sourceNote: `參考${groupLabel}${distTag}估算`
  };
}

/**
 * 從 GitHub 獨立 `parking-stats` 分支讀取指定星期幾嘅滾動統計 JSON
 * 支援三層智能推算：1) 精準同時段 -> 2) 同日 ±2.5 小時插值 -> 3) 同類日（平日／週末）或全週相近時段估算
 */
async function fetchGithubRollingPredictions(cleanIds, dayOfWeek, hourSlot) {
  if (!GITHUB_STATS_BASE_URL) {
    return {
      status: 'unconfigured',
      message: '尚未設定統計庫來源',
      predictionsMap: new Map()
    };
  }

  const dow = Number(dayOfWeek);
  const targetSlot = Number(hourSlot);

  const primaryDayData = await fetchGithubDayData(dow);
  if (!primaryDayData) {
    return {
      status: 'github_auto',
      message: '歷史數據收集中',
      predictionsMap: new Map()
    };
  }

  const map = new Map();
  const unresolvedIds = [];

  // Tier 1 & Tier 2：同日精準同時段 或 同日 ±2.5 小時 (5 格) 內插值估算
  for (const pid of cleanIds) {
    const res = estimateFromDaySlots(primaryDayData.slots, targetSlot, pid, 5);
    if (res) {
      map.set(String(pid), res);
    } else {
      unresolvedIds.push(pid);
    }
  }

  // Tier 3：若同日該時段暫未採集，自動參考「平日一至五」或「週末六日」及全週相近時段估算
  if (unresolvedIds.length > 0) {
    const isWeekend = dow === 0 || dow === 6;
    const sameGroupDays = isWeekend ? [0, 6] : [1, 2, 3, 4, 5];
    const otherDays = isWeekend ? [1, 2, 3, 4, 5] : [0, 6];
    const groupLabel = isWeekend ? '週末' : '平日';

    const peerDaysToLoad = sameGroupDays.filter((d) => d !== dow);
    const peerResults = await Promise.all(
      peerDaysToLoad.map(async (d) => ({ dow: d, data: await fetchGithubDayData(d) }))
    );
    const sameGroupEntries = [
      { dow, data: primaryDayData },
      ...peerResults.filter((x) => x.data)
    ];

    const stillMissing = [];
    for (const pid of unresolvedIds) {
      const est = estimateAcrossDays(sameGroupEntries, targetSlot, pid, 6, groupLabel);
      if (est) {
        map.set(String(pid), est);
      } else {
        stillMissing.push(pid);
      }
    }

    if (stillMissing.length > 0) {
      const otherResults = await Promise.all(
        otherDays.map(async (d) => ({ dow: d, data: await fetchGithubDayData(d) }))
      );
      const allWeekEntries = [
        ...sameGroupEntries,
        ...otherResults.filter((x) => x.data)
      ];
      for (const pid of stillMissing) {
        const est =
          estimateAcrossDays(allWeekEntries, targetSlot, pid, 6, '全週') ||
          estimateAcrossDays(allWeekEntries, targetSlot, pid, 12, '全週');
        if (est) {
          map.set(String(pid), est);
        }
      }
    }
  }

  return {
    status: 'github_auto',
    message: '已連接 GitHub 自動統計庫（支援智能相鄰時段估算）',
    predictionsMap: map
  };
}

/**
 * 查詢指定星期幾及時段嘅往績平均吉位與滿座風險：
 * - 若用戶填寫咗有效唯讀 Supabase 設定，優先查詢 Supabase RPC；
 * - 否則自動無縫讀取 GitHub `parking-stats` 每 30 分鐘滾動統計分支（免 API Key）。
 */
export async function fetchSlotPredictions(parkIds, dayOfWeek, hourSlot) {
  const cleanIds = [
    ...new Set(
      (parkIds || []).filter(
        (id) =>
          id &&
          !String(id).startsWith('mall-') &&
          !String(id).startsWith('mtr-') &&
          !String(id).startsWith('osm-')
      )
    )
  ];

  const { url, anonKey } = getActiveSupabaseConfig();

  if (anonKey) {
    const keyCheck = validateFrontendAnonKey(anonKey);
    if (!keyCheck.valid && keyCheck.isForbiddenSecret) {
      return {
        status: 'security_blocked',
        message: keyCheck.reason,
        predictionsMap: new Map()
      };
    }
  }

  if (cleanIds.length === 0) {
    return {
      status: url && anonKey ? 'ok' : 'github_auto',
      message: '',
      predictionsMap: new Map()
    };
  }

  // 預設走純 GitHub 自動滾動統計分支（方案 B）
  if (!url || !anonKey) {
    return fetchGithubRollingPredictions(cleanIds, dayOfWeek, hourSlot);
  }

  const cacheKey = `${dayOfWeek}:${hourSlot}:${cleanIds.slice().sort().join(',')}`;
  const cached = predictionCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < CACHE_TTL_MS) {
    return {
      status: 'ok',
      message: '',
      predictionsMap: cached.map
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);

  try {
    const res = await fetch(`${url}/rest/v1/rpc/get_parking_predictions`, {
      method: 'POST',
      headers: {
        apikey: anonKey,
        Authorization: `Bearer ${anonKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        p_park_ids: cleanIds,
        p_day_of_week: Number(dayOfWeek),
        p_hour_slot: Number(hourSlot)
      }),
      signal: controller.signal
    });

    if (!res.ok) {
      throw new Error(`Supabase HTTP ${res.status}`);
    }

    const rows = await res.json();
    const map = new Map();

    if (Array.isArray(rows)) {
      for (const row of rows) {
        if (!row?.park_id) continue;
        map.set(String(row.park_id), {
          sampleCount: Number(row.sample_count || 0),
          avgVacancy: Number(row.avg_vacancy ?? 0),
          fullProbPct: Number(row.full_prob_pct ?? 0)
        });
      }
    }

    const meterOnlyIds = cleanIds.filter((id) => String(id).startsWith('meter-') && !map.has(id));
    if (meterOnlyIds.length > 0) {
      const ghMeters = await fetchGithubRollingPredictions(meterOnlyIds, dayOfWeek, hourSlot);
      for (const [k, v] of ghMeters.predictionsMap.entries()) {
        map.set(k, v);
      }
    }

    predictionCache.set(cacheKey, { ts: Date.now(), map });

    return {
      status: 'ok',
      message: '',
      predictionsMap: map
    };
  } catch (err) {
    console.warn('Supabase 查詢失敗，自動切換至 GitHub 滾動統計庫:', err);
    return fetchGithubRollingPredictions(cleanIds, dayOfWeek, hourSlot);
  } finally {
    clearTimeout(timer);
  }
}
