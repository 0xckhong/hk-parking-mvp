/**
 * 香港車主「泊車計時器 + 實時跳錶估費 + 防失憶車位/影相備忘」引擎 (js/parkingTimer.js)
 *
 * 零後端、純本機 localStorage 持久化（就算殺 App 重開都會繼續精準計時）：
 * 1. 正計時模式 (Stopwatch)：入閘一撳（支援補填過去入閘時間），自動按車場時租 + 消費免泊時數實時估算泊車費，並提醒「仲有 X 分鐘跳下一個鐘」。
 * 2. 倒數提醒模式 (Countdown)：專為路邊咪錶續錶／商場免費泊車到期而設，最後 10 分鐘及到期時震動＋提示音。
 * 3. 防失憶車位備忘：記錄樓層／區域／柱號（如 B2 區 14 號柱）並支援現場影低柱位相片（自動壓縮存本機），行完街一鍵導航搵返部車。
 */

const TIMER_SESSION_KEY = 'hk_parking_timer_session_v1';
const TIMER_HISTORY_KEY = 'hk_parking_timer_history_v1';
const SAVED_PARKS_KEY = 'hk_parking_saved_parks_v1';

export const DEFAULT_TIMER_SESSION = {
  parkId: '',
  parkName: '自訂停車場 / 路邊咪錶',
  lat: null,
  lon: null,
  hourlyRateHkd: 24,
  freeHours: 0,
  mode: 'stopwatch', // 'stopwatch' | 'countdown'
  durationMins: 120,
  running: false,
  startedAtMs: null,
  spotNote: '',
  spotPhotoDataUrl: '',
  alertedWarning: false,
  alertedExpired: false
};

export function loadTimerSession() {
  try {
    const raw = localStorage.getItem(TIMER_SESSION_KEY);
    if (!raw) return { ...DEFAULT_TIMER_SESSION };
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return { ...DEFAULT_TIMER_SESSION };
    return {
      ...DEFAULT_TIMER_SESSION,
      ...parsed,
      hourlyRateHkd: Number.isFinite(Number(parsed.hourlyRateHkd))
        ? Math.max(0, Number(parsed.hourlyRateHkd))
        : 24,
      freeHours: Number.isFinite(Number(parsed.freeHours))
        ? Math.max(0, Math.min(12, Number(parsed.freeHours)))
        : 0,
      durationMins: Number.isFinite(Number(parsed.durationMins))
        ? Math.max(15, Math.min(720, Number(parsed.durationMins)))
        : 120
    };
  } catch {
    return { ...DEFAULT_TIMER_SESSION };
  }
}

export function saveTimerSession(session) {
  const clean = { ...DEFAULT_TIMER_SESSION, ...(session || {}) };
  try {
    localStorage.setItem(TIMER_SESSION_KEY, JSON.stringify(clean));
  } catch {
    // 若連相片超出 localStorage 配額，自動先省走相片確保計時狀態一定寫入
    try {
      localStorage.setItem(
        TIMER_SESSION_KEY,
        JSON.stringify({ ...clean, spotPhotoDataUrl: '' })
      );
    } catch {
      // Ignore
    }
  }
  return clean;
}

export function loadTimerHistory() {
  try {
    const raw = localStorage.getItem(TIMER_HISTORY_KEY);
    if (!raw) return [];
    const list = JSON.parse(raw);
    return Array.isArray(list) ? list.slice(0, 25) : [];
  } catch {
    return [];
  }
}

export function appendTimerHistory(entry) {
  const list = loadTimerHistory();
  list.unshift({
    id: `th-${Date.now().toString(36)}`,
    ...entry
  });
  const trimmed = list.slice(0, 25);
  try {
    localStorage.setItem(TIMER_HISTORY_KEY, JSON.stringify(trimmed));
  } catch {
    // Ignore
  }
  return trimmed;
}

export function clearTimerHistory() {
  try {
    localStorage.removeItem(TIMER_HISTORY_KEY);
  } catch {
    // Ignore
  }
  return [];
}

/**
 * 收藏特定停車場 ID 列表（供首頁「收藏車場」分頁及附近相片卡心心按鈕使用）
 */
export function loadSavedParkIds() {
  try {
    const raw = localStorage.getItem(SAVED_PARKS_KEY);
    if (!raw) return [];
    const list = JSON.parse(raw);
    return Array.isArray(list) ? [...new Set(list.map(String).filter(Boolean))] : [];
  } catch {
    return [];
  }
}

export function toggleSavedParkId(parkId) {
  const pid = String(parkId || '').trim();
  const current = loadSavedParkIds();
  if (!pid) return { savedIds: current, isSaved: false };
  const exists = current.includes(pid);
  const next = exists ? current.filter((x) => x !== pid) : [pid, ...current].slice(0, 40);
  try {
    localStorage.setItem(SAVED_PARKS_KEY, JSON.stringify(next));
  } catch {
    // Ignore
  }
  return { savedIds: next, isSaved: !exists };
}

export function parseHourlyRateFromPark(park, feeEval = null) {
  const fe = feeEval || park?.feeEval || null;
  if (fe?.hasKnownFee && Number.isFinite(fe.hourlyHkd) && fe.hourlyHkd >= 0) {
    return Math.round(fe.hourlyHkd);
  }
  if (Number.isFinite(park?.meterHourlyHkd) && park.meterHourlyHkd > 0) {
    return Math.round(park.meterHourlyHkd);
  }
  const txt = String(park?.hourlyRateText || '');
  const m = txt.match(/\$\s*(\d{1,3})/);
  if (m) {
    const n = Number(m[1]);
    if (Number.isFinite(n) && n > 0 && n <= 200) return n;
  }
  if (park?.isStreetMeter) return 16;
  return 24;
}

export function formatHhMmSs(totalSec) {
  const absSec = Math.max(0, Math.floor(Math.abs(totalSec)));
  const hh = String(Math.floor(absSec / 3600)).padStart(2, '0');
  const mm = String(Math.floor((absSec % 3600) / 60)).padStart(2, '0');
  const ss = String(absSec % 60).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

export function formatClockHHMM(ms) {
  if (!Number.isFinite(ms)) return '現在';
  const d = new Date(ms);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

/**
 * 計算泊車計時器實時狀態：已泊時間、倒數剩餘、估算收費、仲有幾分鐘跳下一個鐘
 */
export function computeTimerStatus(session, nowMs = Date.now()) {
  const rate = Math.max(0, Number(session?.hourlyRateHkd) || 0);
  const freeHrs = Math.max(0, Number(session?.freeHours) || 0);
  const durationSec = Math.max(60, (Number(session?.durationMins) || 120) * 60);
  const isCountdown = session?.mode === 'countdown';

  if (!session?.running || !Number.isFinite(session?.startedAtMs)) {
    return {
      running: false,
      elapsedSec: 0,
      remainingSec: durationSec,
      isOvertime: false,
      isWarningSoon: false,
      displayClock: isCountdown ? formatHhMmSs(durationSec) : '00:00:00',
      subtitleLabel: isCountdown ? `預計倒數 ${Math.round(durationSec / 60)} 分鐘` : '已停泊時間',
      estimatedFeeHkd: 0,
      billableHours: 0,
      minsToNextHour: 60,
      progressPct: 0
    };
  }

  const elapsedSec = Math.max(0, Math.floor((nowMs - session.startedAtMs) / 1000));
  const elapsedMins = elapsedSec / 60;
  // 香港車場多設 10-15 分鐘免費上落寬限；1 分鐘內不計費，之後按每小時計（扣除消費免泊時數）
  const rawHoursCharged = elapsedMins < 1 ? 0 : Math.ceil(elapsedMins / 60);
  const billableHours = Math.max(0, rawHoursCharged - freeHrs);
  const estimatedFeeHkd = Math.round(billableHours * rate);
  const secIntoCurrentHour = elapsedSec % 3600;
  const minsToNextHour =
    elapsedSec === 0 ? 60 : Math.max(1, Math.ceil((3600 - secIntoCurrentHour) / 60));

  const remainingSec = durationSec - elapsedSec;
  const isOvertime = isCountdown && remainingSec < 0;
  const isWarningSoon = isCountdown && remainingSec >= 0 && remainingSec <= 10 * 60;

  const displayClock = isCountdown
    ? `${isOvertime ? '+' : ''}${formatHhMmSs(remainingSec)}`
    : formatHhMmSs(elapsedSec);

  const subtitleLabel = isCountdown
    ? isOvertime
      ? '已超時！請盡快取車或入錶易續錶'
      : isWarningSoon
        ? '最後 10 分鐘提醒！準備取車／續錶'
        : '倒數剩餘時間'
    : '已停泊時間（實時跳錶估算）';

  const progressPct = isCountdown
    ? Math.min(100, Math.round((elapsedSec / durationSec) * 100))
    : Math.min(100, Math.round((secIntoCurrentHour / 3600) * 100));

  return {
    running: true,
    elapsedSec,
    remainingSec,
    isOvertime,
    isWarningSoon,
    displayClock,
    subtitleLabel,
    estimatedFeeHkd,
    billableHours,
    minsToNextHour,
    progressPct
  };
}

/**
 * 壓縮現場拍攝嘅車位／柱號相片至輕量 JPEG Data URL（< 45KB，方便直接存本機 localStorage）
 */
export function compressSpotPhotoFile(file, maxSide = 480, quality = 0.68) {
  return new Promise((resolve, reject) => {
    if (!file) {
      reject(new Error('未選擇相片'));
      return;
    }
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('讀取相片失敗'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('解析相片失敗'));
      img.onload = () => {
        const scale = Math.min(1, maxSide / Math.max(img.width || 1, img.height || 1));
        const w = Math.max(1, Math.round((img.width || maxSide) * scale));
        const h = Math.max(1, Math.round((img.height || maxSide) * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, w, h);
        try {
          resolve(canvas.toDataURL('image/jpeg', quality));
        } catch (err) {
          reject(err);
        }
      };
      img.src = String(reader.result || '');
    };
    reader.readAsDataURL(file);
  });
}

/**
 * 倒數到達提醒（手機震動 + 輕量 WebAudio 提示音，無需外部音檔）
 */
export function triggerTimerAlertFeedback() {
  try {
    if (navigator.vibrate) {
      navigator.vibrate([220, 120, 220, 120, 320]);
    }
  } catch {
    // Ignore
  }
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    [0, 0.24].forEach((offset) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = offset === 0 ? 880 : 1174;
      gain.gain.setValueAtTime(0.08, ctx.currentTime + offset);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + offset + 0.18);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(ctx.currentTime + offset);
      osc.stop(ctx.currentTime + offset + 0.2);
    });
  } catch {
    // Ignore
  }
}
