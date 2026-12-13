import { SUPABASE_PUBLIC_CONFIG, WEEKDAY_OPTIONS, HALF_HOUR_OPTIONS } from './config.js';
import { loadLocalSupabaseConfig } from './storage.js';

const predictionCache = new Map();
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

  // 若為 JWT 格式，解碼 payload 檢查 role 欄位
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
      // 非標準 JSON payload 則交由 Supabase 伺服器驗證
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
}

/**
 * 批次向 Supabase RPC `get_parking_predictions` 查詢指定星期幾及時段嘅往績平均吉位與滿座風險
 */
export async function fetchSlotPredictions(parkIds, dayOfWeek, hourSlot) {
  const { url, anonKey } = getActiveSupabaseConfig();

  if (!url || !anonKey) {
    return {
      status: 'unconfigured',
      message: '尚未連接 Supabase 歷史庫（顯示即時數據，往績收集中）',
      predictionsMap: new Map()
    };
  }

  const keyCheck = validateFrontendAnonKey(anonKey);
  if (!keyCheck.valid) {
    return {
      status: keyCheck.isForbiddenSecret ? 'security_blocked' : 'unconfigured',
      message: keyCheck.reason,
      predictionsMap: new Map()
    };
  }

  const cleanIds = [...new Set((parkIds || []).filter((id) => id && !String(id).startsWith('mall-')))];
  if (cleanIds.length === 0) {
    return {
      status: 'ok',
      message: '',
      predictionsMap: new Map()
    };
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

    predictionCache.set(cacheKey, { ts: Date.now(), map });

    return {
      status: 'ok',
      message: '',
      predictionsMap: map
    };
  } catch (err) {
    console.warn('Supabase 歷史預測查詢降級:', err);
    return {
      status: 'error',
      message: '歷史數據連線暫不可用，已優雅降級為即時模式',
      predictionsMap: new Map()
    };
  } finally {
    clearTimeout(timer);
  }
}
