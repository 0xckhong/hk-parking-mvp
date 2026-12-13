import {
  estimateUrbanWalkingFromStraightKm,
  getCachedWalkingRoute,
  HK_URBAN_DETOUR_FACTOR
} from './walking.js';
import { evaluateCarparkDifficulty } from './difficultyData.js';

/**
 * 檢查資料一線通即時空位 lastupdate 是否屬於近期有效實時訊號（24 小時內）
 */
function hasFreshLiveVacancySignal(pcRecord, vacancyType) {
  if (!pcRecord || (vacancyType !== 'A' && vacancyType !== 'B')) return false;
  if (!pcRecord.lastupdate) return true;
  const parsed = Date.parse(String(pcRecord.lastupdate).replace(' ', 'T') + '+08:00');
  if (Number.isNaN(parsed)) return true;
  // 若該車場喺過去 24 小時內持續推送實時 A/B 空位數據，代表實際營業中（避免被 data=info 靜態陳舊嘅 CLOSED 誤殺）
  return Date.now() - parsed < 24 * 60 * 60 * 1000;
}

/**
 * 私家車空位狀態及評分邏輯（已加入政府 API 靜態 CLOSED 假關閉避坑修正）
 *
 * 實測重大避坑：
 * data.gov.hk 嘅 `data=info` 靜態檔入面有高達 ~228 個大型商場（如 MOKO新世紀廣場、如心廣場、愉景新城、荃灣廣場、利園等）
 * 長期殘留靜態 `"opening_status": "CLOSED"`，但同一秒佢哋喺 `data=vacancy` 實時 API 卻持續每分鐘更新 `vacancy_type: "A"` 真實車位（如 MOKO 99 位）！
 * 因此：
 * - `vacancy_type === 'C'`（實時空位 API 明確回傳關閉）→ 一律標示「暫停開放 (-100)」
 * - `opening_status === 'CLOSED'` → 僅喺「無近期實時 A/B 空位訊號」時先當作「暫停開放 (-100)」；若有實時 A/B 數據則以實時空位為準！
 */
export function evaluatePrivateCarVacancy(openingStatus, pcRecord) {
  const statusUpper = String(openingStatus || '').trim().toUpperCase();
  const vacancyType = pcRecord?.vacancy_type
    ? String(pcRecord.vacancy_type).trim().toUpperCase()
    : null;
  const hasVacancyNum =
    pcRecord !== null &&
    pcRecord !== undefined &&
    pcRecord.vacancy !== null &&
    pcRecord.vacancy !== undefined &&
    pcRecord.vacancy !== '';
  const vacancy = hasVacancyNum ? Number(pcRecord.vacancy) : null;

  const isRealtimeActive = hasFreshLiveVacancySignal(pcRecord, vacancyType);

  // 1. 實時 API 明確報 vacancy_type === 'C'，或靜態報 CLOSED 且無實時活躍 A/B 訊號 → 暫停開放（評分 -100）
  if (vacancyType === 'C' || (statusUpper === 'CLOSED' && !isRealtimeActive)) {
    return {
      label: '暫停開放',
      score: -100,
      tone: 'closed',
      mainValue: '暫停',
      unitText: '',
      vacancySortKey: -100,
      rawVacancy: vacancy,
      vacancyType
    };
  }

  // 2. 無匹配空位紀錄（null）→ 未提供即時數字（評分 0）
  if (!pcRecord || !vacancyType || vacancy === null || Number.isNaN(vacancy)) {
    return {
      label: '未提供即時數字',
      score: 0,
      tone: 'neutral',
      mainValue: '—',
      unitText: '未提供',
      vacancySortKey: -10,
      rawVacancy: null,
      vacancyType: null
    };
  }

  // 3. vacancy_type === 'A'（實際數字）
  if (vacancyType === 'A') {
    if (vacancy === 0) {
      return {
        label: '已滿座',
        score: -50,
        tone: 'red',
        mainValue: '0',
        unitText: '位',
        vacancySortKey: -50,
        rawVacancy: 0,
        vacancyType
      };
    }
    if (vacancy === -1 || vacancy < 0) {
      return {
        label: '開放中（無實數）',
        score: 5,
        tone: 'gray',
        mainValue: '開放',
        unitText: '無實數',
        vacancySortKey: -5,
        rawVacancy: vacancy,
        vacancyType
      };
    }
    if (vacancy >= 1 && vacancy <= 5) {
      return {
        label: '極緊張（隨時滿）',
        score: 8,
        tone: 'yellow',
        mainValue: String(vacancy),
        unitText: '位',
        vacancySortKey: vacancy,
        rawVacancy: vacancy,
        vacancyType
      };
    }
    if (vacancy >= 6 && vacancy <= 15) {
      return {
        label: '車位適中',
        score: 25,
        tone: 'blue',
        mainValue: String(vacancy),
        unitText: '位',
        vacancySortKey: vacancy,
        rawVacancy: vacancy,
        vacancyType
      };
    }
    // vacancy > 15
    return {
      label: '車位充足（穩陣首選）',
      score: 40,
      tone: 'green',
      mainValue: String(vacancy),
      unitText: '位',
      vacancySortKey: vacancy,
      rawVacancy: vacancy,
      vacancyType
    };
  }

  // 4. vacancy_type === 'B'（狀態標示）
  if (vacancyType === 'B') {
    if (vacancy > 0) {
      return {
        label: '尚有車位',
        score: 15,
        tone: 'teal',
        mainValue: '有位',
        unitText: '狀態',
        vacancySortKey: 0.5,
        rawVacancy: vacancy,
        vacancyType
      };
    }
    if (vacancy === 0) {
      return {
        label: '已滿座',
        score: -50,
        tone: 'red',
        mainValue: '滿座',
        unitText: '',
        vacancySortKey: -50,
        rawVacancy: 0,
        vacancyType
      };
    }
    return {
      label: '開放中（無實數）',
      score: 5,
      tone: 'gray',
      mainValue: '開放',
      unitText: '無實數',
      vacancySortKey: -5,
      rawVacancy: vacancy,
      vacancyType
    };
  }

  // 其他未知類型安全降級
  return {
    label: '未提供即時數字',
    score: 0,
    tone: 'neutral',
    mainValue: '—',
    unitText: '未提供',
    vacancySortKey: -10,
    rawVacancy: vacancy,
    vacancyType
  };
}

/**
 * Haversine 公式計算兩點直線距離（公里）
 */
export function calculateHaversineKm(lat1, lon1, lat2, lon2) {
  const R = 6371;
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) *
      Math.cos(toRad(lat2)) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

/**
 * 估算泊車後步行距離與時間（已升級為香港街網繞行係數 + 燈位步速估算）
 */
export function estimateWalkingMinutes(straightDistKm) {
  return estimateUrbanWalkingFromStraightKm(straightDistKm).walkMinutes;
}

export function formatDistanceText(distKm) {
  if (distKm < 1) {
    return `${Math.round(distKm * 1000)}米`;
  }
  return `${distKm.toFixed(2)}公里`;
}

/**
 * 零成本雙地圖一鍵導航 URL Scheme
 * 注意高德網頁版必須保留 coordinate=wgs84 及 lon,lat 次序；
 * 手機原生 Scheme (iosamap:// / androidamap://) 則必須帶 dev=1 將香港 WGS-84 座標校準至高德圖資！
 */
export function buildAmapUrl(lat, lon, name) {
  const safeName = encodeURIComponent(name || '目的地停車場');
  return `https://uri.amap.com/navigation?to=${lon},${lat},${safeName}&mode=car&coordinate=wgs84&callnative=1`;
}

export function detectMobilePlatform() {
  if (typeof navigator === 'undefined') return 'web';
  const ua = navigator.userAgent || '';
  if (/iPhone|iPad|iPod/i.test(ua)) return 'ios';
  if (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1) return 'ios';
  if (/Android/i.test(ua)) return 'android';
  return 'web';
}

export function buildAmapNativeUrl(lat, lon, name, platform = detectMobilePlatform()) {
  const safeName = encodeURIComponent(name || '目的地停車場');
  if (platform === 'ios') {
    return `iosamap://navi?sourceApplication=hk-parking-mvp&poiname=${safeName}&lat=${lat}&lon=${lon}&dev=1&style=0`;
  }
  if (platform === 'android') {
    return `androidamap://navi?sourceApplication=hk-parking-mvp&poiname=${safeName}&lat=${lat}&lon=${lon}&dev=1&style=0`;
  }
  return null;
}

export function buildGoogleMapsUrl(lat, lon) {
  return `https://www.google.com/maps/dir/?api=1&destination=${lat},${lon}&travelmode=driving`;
}

const DISTRICT_AND_GENERIC_WORDS = [
  '香港', '九龍', '新界', '旺角', '尖沙咀', '銅鑼灣', '石硤尾', '深水埗',
  '長沙灣', '油麻地', '佐敦', '中環', '金鐘', '灣仔', '太古', '九龍塘',
  '九龍灣', '觀塘', '沙田', '元朗', '荃灣', '屯門', '葵芳', '將軍澳',
  '停車場', '商場', '我現時位置'
];

function extractCoreLandmarkKeyword(destLabel) {
  let clean = String(destLabel || '').trim();
  if (!clean) return '';
  for (const word of DISTRICT_AND_GENERIC_WORDS) {
    if (clean.length > word.length) {
      clean = clean.replace(new RegExp(word, 'gi'), ' ');
    }
  }
  clean = clean.replace(/[()（）\-_,，.。/]/g, ' ').trim();
  const tokens = clean.split(/\s+/).filter((t) => t.length >= 2);
  return tokens.join(' ').toLowerCase();
}

function checkIsDestinationCarpark(park, distKm, coreKeyword, rawDestLabel) {
  // 距離目標座標 75 米以內直屬建築物停車場
  if (distKm <= 0.075) return true;
  if (distKm > 0.38) return false;

  const candidates = [park.name, ...(park.aliases || [])]
    .filter(Boolean)
    .map((s) => String(s).toLowerCase());

  const rawLower = String(rawDestLabel || '').trim().toLowerCase();
  for (const cand of candidates) {
    const strippedCand = cand.replace(/停車場|商場/g, '').trim();
    if (strippedCand.length >= 2 && rawLower.includes(strippedCand)) {
      return true;
    }
    if (coreKeyword.length >= 2 && cand.includes(coreKeyword)) {
      return true;
    }
  }
  return false;
}

function evaluateFutureSlotScore(park, prediction, hourSlot) {
  // 若有足夠歷史樣本，以該時段往績平均剩餘車位（或路段吉錶數）與滿座機率計算預測評分
  if (prediction && prediction.sampleCount >= 1) {
    if (prediction.fullProbPct >= 80 || prediction.avgVacancy === 0) return -45;
    if (park.isStreetMeter) {
      if (prediction.fullProbPct >= 55 || prediction.avgVacancy <= 2) return 10;
      if (prediction.avgVacancy <= 6) return 26;
      return 36;
    }
    if (prediction.fullProbPct >= 50 || prediction.avgVacancy <= 5) return 8;
    if (prediction.avgVacancy <= 15) return 25;
    return 40;
  }

  // 當歷史數據仍在收集中：若用戶查詢日間時段 (08:00-22:00, slot 16-44)，
  // 避免深夜即時 API 回傳「暫停開放 (-100)」誤殺日間正常營業嘅商場車場
  const isDaytimeEta = hourSlot >= 16 && hourSlot <= 44;
  if (isDaytimeEta && park.vacancyEval.score === -100) {
    return 5;
  }
  return park.vacancyEval.score;
}

/**
 * 依目的地篩選範圍及排序車場（包含「目的地本場」精準優先加成及未來預計到達時段預測支援）
 */
export function filterAndSortCarparks(
  carparks,
  destLat,
  destLon,
  radiusKm,
  sortBy = 'smart',
  destLabel = '',
  etaContext = { arrivalMode: 'now', hourSlot: 28, predictionsMap: null, customDifficultyMap: {} }
) {
  const withinRadius = [];
  const coreKeyword = extractCoreLandmarkKeyword(destLabel);
  const isScheduled = etaContext?.arrivalMode === 'scheduled';
  const predictionsMap = etaContext?.predictionsMap || null;
  const targetSlot = Number(etaContext?.hourSlot ?? 28);
  const customDifficultyMap = etaContext?.customDifficultyMap || {};

  for (const park of carparks) {
    const distKm = calculateHaversineKm(destLat, destLon, park.latitude, park.longitude);
    if (distKm > radiusKm) continue;

    const exactRoute = getCachedWalkingRoute(destLat, destLon, park.parkId);
    const walkInfo = exactRoute || estimateUrbanWalkingFromStraightKm(distKm);
    const walkDistKm = walkInfo.walkDistKm;
    const walkMinutes = walkInfo.walkMinutes;
    const isExactWalkRoute = Boolean(walkInfo.isExactRoute);

    const difficultyEval = evaluateCarparkDifficulty(park, customDifficultyMap);

    const isDestinationMatch = checkIsDestinationCarpark(
      park,
      distKm,
      coreKeyword,
      destLabel
    );

    const prediction = predictionsMap
      ? predictionsMap.get(park.predictionParkId || park.parkId) || null
      : null;
    const effectiveVacancyScore = isScheduled
      ? evaluateFutureSlotScore(park, prediction, targetSlot)
      : park.vacancyEval.score;

    // 若該車場正是用戶搜尋的目的地本場，且並非「已滿座 (-50/-45)」或「暫停開放 (-100)」，給予 +52 本場優先加成
    const destBonus =
      isDestinationMatch && effectiveVacancyScore >= 0 ? 52 : 0;

    // 以真實行人步程折算有效距離（若某車場被高速公路/天橋阻隔需大幅繞路，會自動反映於評分扣減）
    const effectiveDistForScore = isExactWalkRoute
      ? walkDistKm / HK_URBAN_DETOUR_FACTOR
      : distKm;

    // 綜合推薦同時考慮「難泊指數」（地獄場 -28 避伏扣分、偏窄考牌 -10、闊落好泊 +4）
    const smartScore =
      effectiveVacancyScore +
      destBonus +
      (difficultyEval.scoreDelta || 0) -
      effectiveDistForScore * 25;

    withinRadius.push({
      ...park,
      distKm,
      walkDistKm,
      walkMinutes,
      isExactWalkRoute,
      difficultyEval,
      isDestinationMatch,
      prediction,
      effectiveVacancyScore,
      smartScore,
      isTopPick: false
    });
  }

  // 找出「綜合推薦」排第一且 (有效空位評分 > 0 或 目的地本場開放中) 嘅首選車場
  if (withinRadius.length > 0) {
    const bySmart = [...withinRadius].sort((a, b) => {
      if (b.smartScore !== a.smartScore) return b.smartScore - a.smartScore;
      return a.walkDistKm - b.walkDistKm;
    });
    if (
      bySmart[0].effectiveVacancyScore > 0 ||
      (bySmart[0].isDestinationMatch && bySmart[0].effectiveVacancyScore >= 0)
    ) {
      bySmart[0].isTopPick = true;
    }
  }

  if (sortBy === 'distance') {
    // 按實際步行距離由近至遠排序
    withinRadius.sort((a, b) => {
      if (a.walkDistKm !== b.walkDistKm) return a.walkDistKm - b.walkDistKm;
      if (a.distKm !== b.distKm) return a.distKm - b.distKm;
      return b.smartScore - a.smartScore;
    });
  } else if (sortBy === 'vacancy') {
    withinRadius.sort((a, b) => {
      if (isScheduled) {
        const aVac = a.prediction?.sampleCount ? a.prediction.avgVacancy : a.vacancyEval.vacancySortKey;
        const bVac = b.prediction?.sampleCount ? b.prediction.avgVacancy : b.vacancyEval.vacancySortKey;
        if (bVac !== aVac) return bVac - aVac;
      } else if (b.vacancyEval.vacancySortKey !== a.vacancyEval.vacancySortKey) {
        return b.vacancyEval.vacancySortKey - a.vacancyEval.vacancySortKey;
      }
      return a.walkDistKm - b.walkDistKm;
    });
  } else {
    // 'smart' 綜合推薦（預設）
    withinRadius.sort((a, b) => {
      if (b.smartScore !== a.smartScore) return b.smartScore - a.smartScore;
      return a.walkDistKm - b.walkDistKm;
    });
  }

  return withinRadius;
}
