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

/**
 * 從 GitHub 獨立 `parking-stats` 分支讀取指定星期幾嘅滾動統計 JSON（單檔按星期快取，切換 48 個時段 0ms 即應）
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
  const slotKey = String(Number(hourSlot));
  let dayData = null;

  const cachedDay = githubDayCache.get(dow);
  if (cachedDay && Date.now() - cachedDay.ts < CACHE_TTL_MS) {
    dayData = cachedDay.data;
  } else {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const bucket = Math.floor(Date.now() / CACHE_TTL_MS);
      const res = await fetch(
        `${GITHUB_STATS_BASE_URL.replace(/\/+$/, '')}/stats_day_${dow}.json?t=${bucket}`,
        { signal: controller.signal }
      );
      if (res.status === 404) {
        // 該星期幾尚未到達首次排程時間（例如剛啟用首日查詢明日星期一），屬正常累積過程
        dayData = { slots: {} };
        githubDayCache.set(dow, { ts: Date.now(), data: dayData });
      } else if (!res.ok) {
        throw new Error(`GitHub Stats HTTP ${res.status}`);
      } else {
        dayData = await res.json();
        githubDayCache.set(dow, { ts: Date.now(), data: dayData });
      }
    } catch (err) {
      console.warn('讀取 GitHub 自動統計分支暫時略過:', err);
      return {
        status: 'github_auto',
        message: '歷史數據收集中',
        predictionsMap: new Map()
      };
    } finally {
      clearTimeout(timer);
    }
  }

  const slotMap = dayData?.slots?.[slotKey] || {};
  const map = new Map();

  for (const pid of cleanIds) {
    const arr = slotMap[pid];
    if (Array.isArray(arr) && arr.length >= 3 && Number(arr[0]) >= 1) {
      const n = Number(arr[0]);
      const sumVac = Number(arr[1]);
      const fullCnt = Number(arr[2]);
      map.set(String(pid), {
        sampleCount: Math.max(1, Math.round(n)),
        avgVacancy: Math.max(0, Math.round(sumVac / n)),
        fullProbPct: Math.min(100, Math.max(0, Math.round((fullCnt / n) * 100)))
      });
    }
  }

  return {
    status: 'github_auto',
    message: '已連接 GitHub 每 30 分鐘自動統計庫',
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
