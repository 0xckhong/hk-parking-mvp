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

export function buildAmapNativeUrl(
  lat,
  lon,
  name,
  platform = detectMobilePlatform(),
  amapMeta = null
) {
  const safeName = encodeURIComponent(name || '目的地停車場');
  const hasVerifiedPoi =
    amapMeta &&
    typeof amapMeta.amapPoiId === 'string' &&
    amapMeta.amapPoiId.trim() &&
    Number.isFinite(Number(amapMeta.amapGcjLat)) &&
    Number.isFinite(Number(amapMeta.amapGcjLon));

  const targetLat = hasVerifiedPoi ? Number(amapMeta.amapGcjLat) : lat;
  const targetLon = hasVerifiedPoi ? Number(amapMeta.amapGcjLon) : lon;
  const devFlag = hasVerifiedPoi ? 0 : 1;
  const didParam = hasVerifiedPoi
    ? `&did=${encodeURIComponent(amapMeta.amapPoiId.trim())}`
    : '';

  if (platform === 'ios') {
    return `iosamap://path?sourceApplication=hk-parking-mvp${didParam}&dlat=${targetLat}&dlon=${targetLon}&dname=${safeName}&dev=${devFlag}&t=0`;
  }
  if (platform === 'android') {
    return `androidamap://route/plan?sourceApplication=hk-parking-mvp${didParam}&dlat=${targetLat}&dlon=${targetLon}&dname=${safeName}&dev=${devFlag}&t=0`;
  }
  return null;
}

export function buildGoogleMapsUrl(lat, lon) {
  return `https://www.google.com/maps/dir/?api=1&destination=${lat},${lon}&travelmode=driving`;
}

export function buildThePointAppUrl(platform = detectMobilePlatform()) {
  if (platform === 'ios') {
    return 'https://apps.apple.com/hk/app/the-point-by-shkp/id1181866241';
  }
  if (platform === 'android') {
    return 'https://play.google.com/store/apps/details?id=com.shkp.shkmalls';
  }
  return 'https://www.thepoint.com.hk/tc/contactless-parking.html';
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

const GOV_WEEKDAY_TO_NUM = {
  SUN: 0,
  MON: 1,
  TUE: 2,
  WED: 3,
  THU: 4,
  FRI: 5,
  SAT: 6
};

function parseClockToMinutes(hhStr, mmStr, isEnd = false) {
  const hh = Number(hhStr);
  const mm = Number(mmStr);
  if (!Number.isFinite(hh) || !Number.isFinite(mm)) return null;
  if (hh === 24 && mm === 0) return 1440;
  if (isEnd && hh === 0 && mm === 0) return 1440;
  // 香港車場標示 "07:01-23:00" / "23:01-07:00" 實為整點切換，避免 07:00 或 23:00 落入空隙
  if (!isEnd && mm === 1) return hh * 60;
  return hh * 60 + mm;
}

function isMinutesWithinWindow(mins, startMin, endMin, rawEndMm = 0) {
  if (startMin === null || endMin === null) return true;
  if (startMin === endMin) return true; // 24 小時（如 "07:00" 至 "07:00"）
  const beforeEnd = rawEndMm === 59 ? mins <= endMin : mins < endMin;
  if (startMin < endMin) {
    return mins >= startMin && beforeEnd;
  }
  // 跨午夜時段（如 23:00-07:00 或 19:00-07:00）
  return mins >= startMin || beforeEnd;
}

function isStreetMeterFreeAtSlot(operatingCode, dayOfWeek, mins) {
  const code = String(operatingCode || '').trim().toUpperCase();
  switch (code) {
    case 'A': // 一至六 08:00–24:00（周日及假期免入錶）
      return dayOfWeek === 0 || mins < 480;
    case 'B': // 一至六 08:00–20:00（周日及假期免入錶）
      return dayOfWeek === 0 || mins < 480 || mins >= 1200;
    case 'C': // 每日 08:00–20:00
      return mins < 480 || mins >= 1200;
    case 'D': // 每日 08:00–24:00（周日及假期 10:00–22:00）
      return dayOfWeek === 0 ? mins < 600 || mins >= 1320 : mins < 480;
    case 'E': // 每日 10:00–22:00
      return mins < 600 || mins >= 1320;
    case 'F': // 每日 07:00–24:00
      return mins < 420;
    case 'H': // 24小時營運收費
      return false;
    default:
      return mins < 480;
  }
}

function evaluateStructuredGovHourlyCharges(rawHourlyCharges, dayOfWeek, mins) {
  if (!Array.isArray(rawHourlyCharges) || rawHourlyCharges.length === 0) {
    return null;
  }

  const matchedPrices = [];
  const allPrices = [];

  for (const item of rawHourlyCharges) {
    const rawPrice = Number(item?.price);
    if (!Number.isFinite(rawPrice) || rawPrice <= 0) continue;

    const remarkStr = String(item?.remark || item?.usageThresholds?.[0]?.unit || '');
    const isHalfHour = /半小時|30\s*分鐘|half[\s-]*hour/i.test(remarkStr);
    const hourlyHkd = isHalfHour ? rawPrice * 2 : rawPrice;
    allPrices.push(hourlyHkd);

    let dayMatch = true;
    if (Array.isArray(item?.weekdays) && item.weekdays.length > 0) {
      const allowedDays = new Set();
      for (const wd of item.weekdays) {
        const key = String(wd || '').trim().toUpperCase();
        if (GOV_WEEKDAY_TO_NUM[key] !== undefined) {
          allowedDays.add(GOV_WEEKDAY_TO_NUM[key]);
        } else if (key === 'PH') {
          allowedDays.add(0);
        }
      }
      if (allowedDays.size > 0 && !allowedDays.has(dayOfWeek)) {
        dayMatch = false;
      }
    }

    let timeMatch = true;
    const pStart = String(item?.periodStart || '').trim();
    const pEnd = String(item?.periodEnd || '').trim();
    const sm = pStart.match(/^(\d{1,2}):(\d{2})$/);
    const em = pEnd.match(/^(\d{1,2}):(\d{2})$/);
    if (sm && em) {
      const startMin = parseClockToMinutes(sm[1], sm[2], false);
      const endMin = parseClockToMinutes(em[1], em[2], true);
      timeMatch = isMinutesWithinWindow(mins, startMin, endMin, Number(em[2]));
    }

    if (dayMatch && timeMatch) {
      matchedPrices.push(hourlyHkd);
    }
  }

  const pool = matchedPrices.length > 0 ? matchedPrices : allPrices;
  if (pool.length === 0) return null;

  const best = Math.min(...pool);
  const maxP = Math.max(...pool);
  return {
    hourlyHkd: best,
    isFromRange: maxP > best,
    isPackageOnly: false
  };
}

const WEEKDAY_TOKEN_RE =
  /一至四|五至日|一至五|一至六|平日|六日|六、日|週末|周末|假日|周日及假期|星期日|周日/;

function matchSegmentWeekday(seg, dayOfWeek) {
  if (/全日|平假日|一至日/.test(seg) && !WEEKDAY_TOKEN_RE.test(seg)) {
    return { matches: true, specificity: 0 };
  }
  if (/一至四/.test(seg)) {
    return { matches: dayOfWeek >= 1 && dayOfWeek <= 4, specificity: 1 };
  }
  if (/五至日/.test(seg)) {
    return {
      matches: dayOfWeek === 5 || dayOfWeek === 6 || dayOfWeek === 0,
      specificity: 1
    };
  }
  if (/一至五|平日/.test(seg)) {
    return { matches: dayOfWeek >= 1 && dayOfWeek <= 5, specificity: 1 };
  }
  if (/一至六/.test(seg)) {
    return { matches: dayOfWeek >= 1 && dayOfWeek <= 6, specificity: 1 };
  }
  if (
    (/周日及假期|星期日/.test(seg) || (/周日/.test(seg) && !/至周日/.test(seg))) &&
    !/六日|六、日/.test(seg)
  ) {
    return { matches: dayOfWeek === 0, specificity: 1 };
  }
  if (/六日|六、日|週末|周末|假日/.test(seg)) {
    return { matches: dayOfWeek === 0 || dayOfWeek === 6, specificity: 1 };
  }
  return { matches: true, specificity: 0 };
}

function matchSegmentTimeWindow(seg, mins) {
  const timeRangeMatch = seg.match(/(\d{1,2}):(\d{2})\s*[-–~至]\s*(\d{1,2}):(\d{2})/);
  if (timeRangeMatch) {
    const startMin = parseClockToMinutes(timeRangeMatch[1], timeRangeMatch[2], false);
    const endMin = parseClockToMinutes(timeRangeMatch[3], timeRangeMatch[4], true);
    const rawEndMm = Number(timeRangeMatch[4]);
    return {
      matches: isMinutesWithinWindow(mins, startMin, endMin, rawEndMm),
      specificity: 2
    };
  }
  if (/夜間|深夜/.test(seg)) {
    return { matches: mins >= 23 * 60 || mins < 7 * 60, specificity: 1.5 };
  }
  if (/日間/.test(seg)) {
    return { matches: mins >= 7 * 60 && mins < 23 * 60, specificity: 1.5 };
  }
  return { matches: true, specificity: 0 };
}

function stripSecondaryPriceParentheses(seg) {
  // 若括號外已有主收費 "$XX"，剔除括號內附註（如 "($14/半小時)"、"（比主場平 $4/hr）"、"（少於1小時 $23）"、"（日泊 $120）"）
  const withoutPriceParens = seg.replace(/[（(][^）)]*(?:\$|HK\$|港幣)[^）)]*[）)]/gi, ' ');
  if (/(?:\$|HK\$|港幣)\s*\d|\d+\s*(?:元|蚊)/.test(withoutPriceParens)) {
    return withoutPriceParens;
  }
  return seg;
}

function extractSegmentPrice(seg) {
  const cleaned = stripSecondaryPriceParentheses(seg);
  const priceMatch =
    cleaned.match(/(?:\$|HK\$|港幣)\s*(\d[\d,]*)(?:\s*[-–~至]\s*(?:\$|HK\$)?\s*(\d[\d,]*))?/i) ||
    cleaned.match(/(\d[\d,]*)(?:\s*[-–~至]\s*(\d[\d,]*))?\s*(?:元|蚊)/i);
  if (!priceMatch) return null;

  const p1 = Number(String(priceMatch[1]).replace(/,/g, ''));
  const p2 = priceMatch[2] ? Number(String(priceMatch[2]).replace(/,/g, '')) : null;
  if (!Number.isFinite(p1) || p1 <= 0) return null;

  let multiplier = 1;
  const afterIdx = (priceMatch.index || 0) + priceMatch[0].length;
  const tail = cleaned.slice(afterIdx, afterIdx + 12);
  const head = cleaned.slice(0, priceMatch.index || 0);
  if (/^\s*\/\s*半小時/.test(tail) || /每半小時\s*$/.test(head)) {
    multiplier = 2;
  } else if (/^\s*\/\s*15\s*分鐘/.test(tail) || /每\s*15\s*分鐘\s*$/.test(head)) {
    multiplier = 4;
  }

  const hourlyHkd = Math.round(p1 * multiplier);
  const hasRange = (Number.isFinite(p2) && p2 > p1) || /約|起/.test(cleaned);
  return { hourlyHkd, isFromRange: hasRange };
}

export function parseHourlyRateFromText(rateText, dayOfWeek = 1, mins = 840) {
  if (!rateText || typeof rateText !== 'string') return null;
  const text = rateText.trim();
  if (!text) return null;

  // 特殊最低消費結構：如置地／交易廣場／遮打「首 2 小時共 $200，其後 $50/hr」→ 首兩小時平均 $100/hr
  const minBundleMatch = text.match(/首\s*(\d+)\s*小時\s*共\s*(?:\$|HK\$)\s*(\d[\d,]*)/i);
  if (minBundleMatch) {
    const hrs = Number(minBundleMatch[1]);
    const total = Number(String(minBundleMatch[2]).replace(/,/g, ''));
    if (hrs > 0 && total > 0) {
      return {
        hourlyHkd: Math.round(total / hrs),
        isFromRange: true,
        isPackageOnly: false,
        bundleNote: `首${hrs}小時 $${total}`
      };
    }
  }

  // 先按主要分隔符切開，再對含「・」雙價錢子句（如「一至五 07:00-12:00 $30/hr・12:00-19:00 $40/hr」）繼承星期前綴展開
  const primaryChunks = text
    .split(/[｜|；;\n]/)
    .map((s) => s.trim())
    .filter(Boolean);

  const expandedSegments = [];
  for (const chunk of primaryChunks) {
    if (chunk.includes('・')) {
      const subParts = chunk.split('・').map((s) => s.trim()).filter(Boolean);
      const allHavePrice =
        subParts.length >= 2 &&
        subParts.every((p) => /(?:\$|HK\$|港幣)\s*\d/.test(p));
      if (allHavePrice) {
        const leadingDayMatch = subParts[0].match(WEEKDAY_TOKEN_RE);
        const inheritedDay = leadingDayMatch ? leadingDayMatch[0] : '';
        subParts.forEach((sp, idx) => {
          if (idx > 0 && inheritedDay && !WEEKDAY_TOKEN_RE.test(sp)) {
            expandedSegments.push(`${inheritedDay} ${sp}`);
          } else {
            expandedSegments.push(sp);
          }
        });
        continue;
      }
    }
    expandedSegments.push(chunk);
  }

  const hourlyCandidates = [];
  const packageCandidates = [];

  for (const seg of expandedSegments) {
    // 跳過「其後 $50/hr」呢類第二階段遞增子句（保留「首小時 $35」作為首小時入場基準）
    if (/^其後/.test(seg) && expandedSegments.some((other) => /首小時/.test(other))) {
      continue;
    }

    const stripped = stripSecondaryPriceParentheses(seg);
    const hasHourlyMarker =
      /\/\s*(?:hr|小時|半小時|15\s*分鐘)|時租|每小時|每半小時|首小時|折合\s*\$/i.test(stripped);
    const isFlatPackage =
      !hasHourlyMarker &&
      /日泊|夜泊|全日泊|長泊|月租|上限|\/\s*日|\/\s*24\s*hr/i.test(stripped);

    const extracted = extractSegmentPrice(seg);
    if (!extracted) continue;

    const dayRes = matchSegmentWeekday(stripped, dayOfWeek);
    const timeRes = matchSegmentTimeWindow(stripped, mins);

    const entry = {
      hourlyHkd: extracted.hourlyHkd,
      isFromRange: extracted.isFromRange,
      dayMatches: dayRes.matches,
      daySpec: dayRes.specificity,
      timeMatches: timeRes.matches,
      timeSpec: timeRes.specificity
    };

    if (isFlatPackage) {
      packageCandidates.push(entry);
    } else {
      hourlyCandidates.push(entry);
    }
  }

  const pickBestCandidate = (list) => {
    if (list.length === 0) return null;
    const exactBoth = list.filter((c) => c.dayMatches && c.timeMatches);
    const dayOnly = list.filter((c) => c.dayMatches);
    const pool = exactBoth.length > 0 ? exactBoth : dayOnly.length > 0 ? dayOnly : list;

    pool.sort((a, b) => {
      if (b.timeSpec !== a.timeSpec) return b.timeSpec - a.timeSpec;
      if (b.daySpec !== a.daySpec) return b.daySpec - a.daySpec;
      return a.hourlyHkd - b.hourlyHkd;
    });

    const top = pool[0];
    const sameTier = pool.filter(
      (c) => c.timeSpec === top.timeSpec && c.daySpec === top.daySpec
    );
    const minHkd = Math.min(...sameTier.map((c) => c.hourlyHkd));
    const maxHkd = Math.max(...sameTier.map((c) => c.hourlyHkd));
    return {
      hourlyHkd: minHkd,
      isFromRange: top.isFromRange || maxHkd > minHkd
    };
  };

  const bestHourly = pickBestCandidate(hourlyCandidates);
  if (bestHourly) {
    return {
      hourlyHkd: bestHourly.hourlyHkd,
      isFromRange: bestHourly.isFromRange,
      isPackageOnly: false
    };
  }

  const bestPkg = pickBestCandidate(packageCandidates);
  if (bestPkg) {
    return {
      hourlyHkd: bestPkg.hourlyHkd,
      isFromRange: true,
      isPackageOnly: true
    };
  }

  return null;
}

/**
 * 根據目標「星期幾 + 到達時段」計算車場或路邊咪錶嘅實際生效每小時收費（供「最平收費」排序及標籤顯示）
 */
export function evaluateEffectiveHourlyFee(
  park,
  {
    dayOfWeek = 1,
    hourSlot = 28,
    isScheduled = false,
    customNote = null,
    liveCachedFee = null
  } = {}
) {
  const mins = Math.max(0, Math.min(47, Number(hourSlot) || 0)) * 30;
  const prefixWord = isScheduled ? '該時段' : '現時';

  // 1. 用戶手動自訂時租備註優先
  if (customNote?.hourlyRateText) {
    const parsedCustom = parseHourlyRateFromText(customNote.hourlyRateText, dayOfWeek, mins);
    if (parsedCustom) {
      const suffix = parsedCustom.isPackageOnly ? '/次起' : parsedCustom.isFromRange ? '/hr 起' : '/hr';
      return {
        hasKnownFee: true,
        hourlyHkd: parsedCustom.hourlyHkd,
        badgeText: `${prefixWord} $${parsedCustom.hourlyHkd}${suffix}`,
        shortPriceText: `$${parsedCustom.hourlyHkd}`,
        isFreePeriod: parsedCustom.hourlyHkd === 0,
        isPackageOnly: parsedCustom.isPackageOnly
      };
    }
  }

  // 2. 運輸署新式路邊咪錶（自動判斷周日／夜間免入錶免費時段 vs 營運收費時段）
  if (park.isStreetMeter) {
    const baseMeterHkd =
      Number.isFinite(Number(park.meterHourlyHkd)) && Number(park.meterHourlyHkd) > 0
        ? Number(park.meterHourlyHkd)
        : parseHourlyRateFromText(park.hourlyRateText, dayOfWeek, mins)?.hourlyHkd ?? 16;

    const isFreeNow = isStreetMeterFreeAtSlot(park.meterOperatingCode, dayOfWeek, mins);
    if (isFreeNow) {
      return {
        hasKnownFee: true,
        hourlyHkd: 0,
        badgeText: `${prefixWord}免入錶 $0`,
        shortPriceText: '$0免錶',
        isFreePeriod: true,
        isPackageOnly: false
      };
    }
    return {
      hasKnownFee: true,
      hourlyHkd: baseMeterHkd,
      badgeText: `錶費折合 $${baseMeterHkd}/hr`,
      shortPriceText: `$${baseMeterHkd}`,
      isFreePeriod: false,
      isPackageOnly: false
    };
  }

  // 3. 優先解析詳細分時段時租文字（商場／港鐵／港島／運輸署備註），若屬政府簡化區間則用結構化 rawHourlyCharges 精準定位時段
  const hasDetailedTextClauses =
    typeof park.hourlyRateText === 'string' &&
    !/^時租\s*\$\d+–\$\d+\/hr$/.test(park.hourlyRateText.trim());

  if (hasDetailedTextClauses) {
    const parsedText = parseHourlyRateFromText(park.hourlyRateText, dayOfWeek, mins);
    if (parsedText) {
      const suffix = parsedText.isPackageOnly
        ? ' 日泊起'
        : parsedText.bundleNote
          ? `/hr (${parsedText.bundleNote})`
          : parsedText.isFromRange
            ? '/hr 起'
            : '/hr';
      return {
        hasKnownFee: true,
        hourlyHkd: parsedText.hourlyHkd,
        badgeText: `${prefixWord} $${parsedText.hourlyHkd}${suffix}`,
        shortPriceText: `$${parsedText.hourlyHkd}`,
        isFreePeriod: parsedText.hourlyHkd === 0,
        isPackageOnly: parsedText.isPackageOnly
      };
    }
  }

  const structuredGov = evaluateStructuredGovHourlyCharges(
    park.rawHourlyCharges,
    dayOfWeek,
    mins
  );
  if (structuredGov) {
    const suffix = structuredGov.isFromRange ? '/hr 起' : '/hr';
    return {
      hasKnownFee: true,
      hourlyHkd: structuredGov.hourlyHkd,
      badgeText: `${prefixWord} $${structuredGov.hourlyHkd}${suffix}`,
      shortPriceText: `$${structuredGov.hourlyHkd}`,
      isFreePeriod: structuredGov.hourlyHkd === 0,
      isPackageOnly: false
    };
  }

  if (park.hourlyRateText) {
    const fallbackText = parseHourlyRateFromText(park.hourlyRateText, dayOfWeek, mins);
    if (fallbackText) {
      const suffix = fallbackText.isPackageOnly
        ? ' 日泊起'
        : fallbackText.isFromRange
          ? '/hr 起'
          : '/hr';
      return {
        hasKnownFee: true,
        hourlyHkd: fallbackText.hourlyHkd,
        badgeText: `${prefixWord} $${fallbackText.hourlyHkd}${suffix}`,
        shortPriceText: `$${fallbackText.hourlyHkd}`,
        isFreePeriod: fallbackText.hourlyHkd === 0,
        isPackageOnly: fallbackText.isPackageOnly
      };
    }
  }

  // 4. 若用戶曾按「即查時租/優惠」快取咗網上最新時租摘要，自動納入比價
  if (liveCachedFee?.suggestedHourly) {
    const parsedLive = parseHourlyRateFromText(liveCachedFee.suggestedHourly, dayOfWeek, mins);
    if (parsedLive) {
      return {
        hasKnownFee: true,
        hourlyHkd: parsedLive.hourlyHkd,
        badgeText: `網上約 $${parsedLive.hourlyHkd}/hr`,
        shortPriceText: `$${parsedLive.hourlyHkd}`,
        isFreePeriod: parsedLive.hourlyHkd === 0,
        isPackageOnly: parsedLive.isPackageOnly
      };
    }
  }

  return {
    hasKnownFee: false,
    hourlyHkd: null,
    badgeText: '未標示時租',
    shortPriceText: '',
    isFreePeriod: false,
    isPackageOnly: false
  };
}

function getCheapestSortBucket(item) {
  const isClosed = item.effectiveVacancyScore <= -90;
  const isFull = !isClosed && item.effectiveVacancyScore < 0;
  const hasFee = Boolean(item.feeEval?.hasKnownFee);

  // 0: 開放中／有車位 + 已知收費（按實際時租由平至貴排最前）
  if (!isClosed && !isFull && hasFee) return 0;
  // 1: 暫時滿座（可等位）+ 已知收費（緊隨可泊平場之後，亦按由平至貴排列）
  if (!isClosed && isFull && hasFee) return 1;
  // 2: 開放中／有車位 + 政府未提供收費（可按卡片「即查時租/優惠」即時補上）
  if (!isClosed && !isFull && !hasFee) return 2;
  // 3: 暫停開放 或 已滿座且無收費
  return 3;
}

/**
 * 依目的地篩選範圍及排序車場（包含「目的地本場」精準優先加成、時段預測及「最平收費」智能比價排序）
 */
export function filterAndSortCarparks(
  carparks,
  destLat,
  destLon,
  radiusKm,
  sortBy = 'smart',
  destLabel = '',
  etaContext = {
    arrivalMode: 'now',
    dayOfWeek: 1,
    hourSlot: 28,
    predictionsMap: null,
    customDifficultyMap: {},
    customFeeNotes: {},
    getCachedFeeFn: null
  }
) {
  const withinRadius = [];
  const coreKeyword = extractCoreLandmarkKeyword(destLabel);
  const isScheduled = etaContext?.arrivalMode === 'scheduled';
  const predictionsMap = etaContext?.predictionsMap || null;
  const targetDay = Number(etaContext?.dayOfWeek ?? 1);
  const targetSlot = Number(etaContext?.hourSlot ?? 28);
  const customDifficultyMap = etaContext?.customDifficultyMap || {};
  const customFeeNotes = etaContext?.customFeeNotes || {};
  const getCachedFeeFn =
    typeof etaContext?.getCachedFeeFn === 'function' ? etaContext.getCachedFeeFn : null;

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
      ? predictionsMap.get(park.parkId) ||
        (park.predictionParkId ? predictionsMap.get(park.predictionParkId) : null) ||
        null
      : null;
    const effectiveVacancyScore = isScheduled
      ? evaluateFutureSlotScore(park, prediction, targetSlot)
      : park.vacancyEval.score;

    const feeEval = evaluateEffectiveHourlyFee(park, {
      dayOfWeek: targetDay,
      hourSlot: targetSlot,
      isScheduled,
      customNote: customFeeNotes[park.parkId] || null,
      liveCachedFee: getCachedFeeFn ? getCachedFeeFn(park.parkId) : null
    });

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
      feeEval,
      isDestinationMatch,
      prediction,
      effectiveVacancyScore,
      smartScore,
      isTopPick: false,
      isCheapestPick: false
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
  } else if (sortBy === 'cheapest') {
    // 按目標星期及時段嘅實際每小時收費由平至貴排序（有位平場優先，同價位再按實時吉位確認度及步程排序）
    withinRadius.sort((a, b) => {
      const bucketA = getCheapestSortBucket(a);
      const bucketB = getCheapestSortBucket(b);
      if (bucketA !== bucketB) return bucketA - bucketB;

      if (a.feeEval.hasKnownFee && b.feeEval.hasKnownFee) {
        if (a.feeEval.hourlyHkd !== b.feeEval.hourlyHkd) {
          return a.feeEval.hourlyHkd - b.feeEval.hourlyHkd;
        }
        // 同價位時：有明確實時吉位 (score > 5) 優先於「無實數商場場 (score === 5)」或「無即時數字 (score === 0)」
        const aConfirmedOpen = a.effectiveVacancyScore > 5 ? 1 : 0;
        const bConfirmedOpen = b.effectiveVacancyScore > 5 ? 1 : 0;
        if (bConfirmedOpen !== aConfirmedOpen) return bConfirmedOpen - aConfirmedOpen;
      }

      if (a.walkDistKm !== b.walkDistKm) return a.walkDistKm - b.walkDistKm;
      return b.smartScore - a.smartScore;
    });

    if (withinRadius.length > 0 && getCheapestSortBucket(withinRadius[0]) === 0) {
      withinRadius[0].isCheapestPick = true;
    }
  } else {
    // 'smart' 綜合推薦（預設）
    withinRadius.sort((a, b) => {
      if (b.smartScore !== a.smartScore) return b.smartScore - a.smartScore;
      return a.walkDistKm - b.walkDistKm;
    });
  }

  return withinRadius;
}
