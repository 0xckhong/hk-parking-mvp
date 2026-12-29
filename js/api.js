import {
  DATA_GOV_INFO_URL,
  TD_BASIC_INFO_URL,
  DATA_GOV_VACANCY_URL,
  GITHUB_STATS_BASE_URL,
  NOMINATIM_SEARCH_URL,
  PHOTON_SEARCH_URL,
  HK_GEODATA_SEARCH_URL,
  HK_ALS_SEARCH_URL
} from './config.js';
import {
  evaluatePrivateCarVacancy,
  calculateHaversineKm
} from './scoring.js';
import {
  CURATED_HK_MALL_CARPARKS,
  KNOWN_PUBLIC_CARPARK_CAPACITIES
} from './mallData.js';
import { MTR_STATION_CARPARKS } from './mtrData.js';
import {
  CURATED_HK_ISLAND_CARPARKS,
  HK_ISLAND_HUB_CANDIDATES
} from './hkIslandData.js';
import { CURATED_HK_HOTEL_CARPARKS } from './hotelData.js';
import { CURATED_HK_EXTRA_CARPARKS } from './hkExtraCarparksData.js';
import { IGEOCOM_CARPARK_ROWS } from './igeocomCarparksData.js';
import { EPD_EV_STATIONS, HK_PUBLIC_TOILETS } from './driverPoisData.js';

// 新鴻基地產 / The Point 旗下接入 data.gov.hk 嘅車場：閘機對外報送上限為兩位數 99（實際空位 ≥ 99 時應顯示「99+」）
const SHKP_PLUS_99_PARK_IDS = new Set([
  'tdc279p1', // 新城市廣場一期
  'tdc280p1', // 新城市廣場三期
  'tdc304p1', // 大埔超級城
  'tdc311p1', // 海天晉滙
  'tdc312p1', // 新都會廣場
  'tdc316p1', // Mikiki
  'tdc317p1', // V Walk
  'tdc319p1', // 新達廣場
  'tdc320p1', // 形點 I
  'tdc321p1', // 形點 II
  'tdc322p1', // 將軍澳中心
  'tdc324p1', // 新鴻基中心
  'tdc325p1', // 上水廣場
  'tdc327p1', // 荃灣廣場
  'tdc328p1', // 北角匯二至三期
  'tdc332p1', // apm
  'tdc336p1', // The ANGLE
  'tdc343p1', // 東港城
  'tdc367p1', // GO PARK 2
  'tdc368p1', // MOKO 新世紀廣場
  'tdc415p1', // 創紀之城1期
  'tdc416p1', // 創紀之城 2 & 3期
  'tdc417p1'  // 創紀之城6期
]);

let cachedToiletItems = null;

export function getAllPublicToiletItems() {
  if (cachedToiletItems) return cachedToiletItems;
  cachedToiletItems = HK_PUBLIC_TOILETS.map((row) => {
    const [parkId, name, district, addr, lat, lon, nearestMeterM] = row;
    const hasNearMeter = typeof nearestMeterM === 'number' && nearestMeterM >= 0 && nearestMeterM <= 80;
    const hasMidMeter = !hasNearMeter && typeof nearestMeterM === 'number' && nearestMeterM > 80;
    return {
      parkId,
      isToiletPoi: true,
      name,
      aliases: [name, addr].filter(Boolean),
      district: district || '',
      displayAddress: addr || district || '公眾洗手間',
      latitude: lat,
      longitude: lon,
      nearestMeterM,
      openingStatus: 'OPEN',
      openingHoursText: '公眾洗手間',
      isOpenAirHeight: true,
      hourlyRateText: hasNearMeter
        ? `門口約 ${nearestMeterM}m 內有合法咪錶位`
        : hasMidMeter
          ? `最近咪錶位距離約 ${nearestMeterM}m`
          : '150m 內無路邊咪錶，留神雙黃線／抄牌',
      privilegeText: hasNearMeter
        ? '司機急用友善：附近設有路邊咪錶位，落車前可留意有冇吉錶防抄牌'
        : '建議留意現場交通標誌，切勿於雙黃線或巴士站違泊落車',
      vacancyEval: {
        label: hasNearMeter
          ? `門口 ${nearestMeterM}m 有錶位`
          : hasMidMeter
            ? `${nearestMeterM}m 外有錶`
            : '附近無錶位（小心抄牌）',
        score: hasNearMeter ? 30 : hasMidMeter ? 15 : 5,
        tone: hasNearMeter ? 'green' : hasMidMeter ? 'blue' : 'yellow',
        mainValue: hasNearMeter ? `${nearestMeterM}m有錶` : '公廁',
        unitText: hasNearMeter ? '近咪錶' : '洗手間',
        vacancySortKey: hasNearMeter ? 150 - nearestMeterM : 0,
        rawVacancy: -1,
        vacancyType: 'TOILET'
      }
    };
  });
  return cachedToiletItems;
}
import { searchLoadedMeterStreets } from './meters.js';

let cachedInfoList = null;
let cachedTdRemarkMap = null;

async function fetchJsonWithTimeout(url, options = {}, timeoutMs = 15000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      ...options,
      signal: controller.signal
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

const WEEKDAY_MAP = {
  MON: '一',
  TUE: '二',
  WED: '三',
  THU: '四',
  FRI: '五',
  SAT: '六',
  SUN: '日',
  PH: '假期'
};

function formatWeekdaysLabel(weekdays) {
  if (!Array.isArray(weekdays) || weekdays.length === 0) return '';
  const set = new Set(weekdays.map((d) => String(d).toUpperCase()));
  const allSeven = ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN'].every((d) =>
    set.has(d)
  );
  if (allSeven) return '';

  const monToFri =
    ['MON', 'TUE', 'WED', 'THU', 'FRI'].every((d) => set.has(d)) &&
    !set.has('SAT') &&
    !set.has('SUN');
  if (monToFri) return '一至五 ';

  const monToSat =
    ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'].every((d) => set.has(d)) &&
    !set.has('SUN');
  if (monToSat) return '一至六 ';

  const satSunPh =
    set.has('SAT') && set.has('SUN') && set.size <= 3 && (!set.has('MON'));
  if (satSunPh) return set.has('PH') ? '六日及假期 ' : '六日 ';

  if (set.size === 2 && set.has('SUN') && set.has('PH')) return '周日及假期 ';

  return (
    weekdays
      .map((d) => WEEKDAY_MAP[String(d).toUpperCase()] || d)
      .join('、') + ' '
  );
}

/**
 * 解析資料一線通 openingHours 開放時間
 * 注意政府 API 中 periodStart === periodEnd（如 "07:00" 至 "07:00"）代表 24 小時開放！
 */
function parseOfficialOpeningHoursText(openingHoursArr) {
  if (!Array.isArray(openingHoursArr) || openingHoursArr.length === 0) {
    return null;
  }

  const parts = [];
  let all24Hours = true;

  for (const item of openingHoursArr) {
    const start = item?.periodStart ? String(item.periodStart).trim() : '';
    const end = item?.periodEnd ? String(item.periodEnd).trim() : '';
    if (!start && !end) continue;

    const is24h =
      (start && start === end) ||
      (start === '00:00' && (end === '24:00' || end === '23:59'));

    if (!is24h) {
      all24Hours = false;
    }

    const dayPrefix = formatWeekdaysLabel(item?.weekdays);
    const timeStr = is24h ? '24小時' : `${start}–${end}`;
    const combined = `${dayPrefix}${timeStr}`.trim();
    if (!parts.includes(combined)) {
      parts.push(combined);
    }
  }

  if (parts.length === 0) return null;
  if (all24Hours) return '24小時開放';
  return parts.slice(0, 2).join('｜');
}

const PAYMENT_METHOD_LABELS = {
  octopus: '八達通',
  visa: 'Visa',
  master: 'Master',
  unionpay: '銀聯',
  fps: '轉數快 FPS',
  alipay: 'Alipay',
  wechatpay: 'WeChat Pay',
  cash: '現金',
  'autopay-station': '自動繳費機',
  autopass: '易通行/自動識別'
};

function parseExtraCarparkDetails(info) {
  const payments = Array.isArray(info?.paymentMethods)
    ? info.paymentMethods
        .map((m) => PAYMENT_METHOD_LABELS[String(m).toLowerCase()] || m)
        .filter(Boolean)
    : [];

  const graceMins = Number(info?.gracePeriods?.[0]?.minutes);
  const totalSpaces = Number(info?.privateCar?.space);
  const evSpaces = Number(info?.privateCar?.spaceEV);
  const disSpaces = Number(info?.privateCar?.spaceDIS);

  const monthly = Array.isArray(info?.privateCar?.monthlyCharges)
    ? info.privateCar.monthlyCharges
        .map((m) => Number(m?.price))
        .filter((p) => Number.isFinite(p) && p > 0)
    : [];

  const facilitiesArr = Array.isArray(info?.facilities)
    ? info.facilities.map((f) => String(f).toLowerCase())
    : [];

  return {
    nature: info?.nature === 'government' ? '政府公眾車場' : info?.nature === 'commercial' ? '私營/商場車場' : null,
    carparkType: info?.carpark_Type ? String(info.carpark_Type).toLowerCase() : null,
    hasCarLift: facilitiesArr.some((f) => f.includes('lift')),
    contactNo: info?.contactNo ? String(info.contactNo).trim() : null,
    officialWebsite:
      info?.website && /^https?:\/\//i.test(String(info.website).trim())
        ? String(info.website).trim()
        : null,
    paymentText: payments.length > 0 ? [...new Set(payments)].join(' · ') : null,
    graceMinutes: Number.isFinite(graceMins) && graceMins > 0 ? graceMins : null,
    totalSpaces: Number.isFinite(totalSpaces) && totalSpaces > 0 ? totalSpaces : null,
    evSpaces: Number.isFinite(evSpaces) && evSpaces > 0 ? evSpaces : null,
    disSpaces: Number.isFinite(disSpaces) && disSpaces > 0 ? disSpaces : null,
    monthlyRateText:
      monthly.length > 0
        ? `月租 $${Math.min(...monthly).toLocaleString()}${
            Math.max(...monthly) > Math.min(...monthly)
              ? `–$${Math.max(...monthly).toLocaleString()}`
              : ''
          }`
        : null
  };
}

/**
 * 解析資料一線通 privateCar.hourlyCharges 及 dayNightParks 時租與日夜泊收費
 */
function parseOfficialFeeText(privateCarObj) {
  if (!privateCarObj || typeof privateCarObj !== 'object') return null;

  const segments = [];
  const hourly = Array.isArray(privateCarObj.hourlyCharges)
    ? privateCarObj.hourlyCharges
    : [];

  if (hourly.length > 0) {
    const prices = hourly
      .map((h) => Number(h?.price))
      .filter((p) => Number.isFinite(p) && p > 0);

    if (prices.length > 0) {
      const minP = Math.min(...prices);
      const maxP = Math.max(...prices);
      if (minP === maxP) {
        segments.push(`時租 $${minP}/hr`);
      } else {
        segments.push(`時租 $${minP}–$${maxP}/hr`);
      }
    }
  }

  const dayNight = Array.isArray(privateCarObj.dayNightParks)
    ? privateCarObj.dayNightParks
    : [];
  if (dayNight.length > 0) {
    const dnTexts = dayNight
      .filter((d) => Number.isFinite(Number(d?.price)) && Number(d.price) > 0)
      .slice(0, 2)
      .map((d) => {
        const isNight = String(d.type || '').toLowerCase().includes('night');
        const tag = isNight ? '夜泊' : '日泊';
        const period =
          d.periodStart && d.periodEnd ? ` (${d.periodStart}-${d.periodEnd})` : '';
        return `${tag} $${Number(d.price)}${period}`;
      });
    segments.push(...dnTexts);
  }

  return segments.length > 0 ? segments.join('｜') : null;
}

/**
 * 解析資料一線通 privateCar.privileges 泊車優惠
 */
function parseOfficialPrivilegeText(privateCarObj) {
  const privs = Array.isArray(privateCarObj?.privileges)
    ? privateCarObj.privileges
    : [];
  if (privs.length === 0) return null;

  const descriptions = privs
    .map((p) => p?.description || p?.remark || '')
    .map((s) =>
      String(s)
        .replace(/條款及細則[\s\S]*/i, '')
        .replace(/\n+/g, '；')
        .trim()
    )
    .filter(Boolean);

  return descriptions.length > 0 ? descriptions.join('｜').slice(0, 180) : null;
}

function parseTdRemarkExtras(remarkTc = '') {
  if (!remarkTc) return { feeText: null, spaces: null };
  const clean = String(remarkTc)
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .trim();

  let feeText = null;
  const priceLines = clean
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter(
      (l) =>
        /(?:\$|HK\$|港幣)\s*\d+/.test(l) &&
        !/高度限制/.test(l) &&
        l.length <= 64
    );
  if (priceLines.length > 0) {
    feeText = priceLines.slice(0, 2).join('｜');
  }

  let spaces = null;
  const capMatch = clean.match(
    /(?:私家車位|車位數目|車位總數|時租車位)\s*[:：約]?\s*(\d{2,4})\s*個?/
  );
  if (capMatch) {
    const n = Number(capMatch[1]);
    if (Number.isFinite(n) && n > 0) spaces = n;
  }

  return { feeText, spaces };
}

const ELEMENTS_OFFICIAL_PARKING_URL =
  'https://www.elementshk.com/eng/elements/location/parking';
const FESTIVAL_WALK_OFFICIAL_PARKING_URL =
  'https://backend.festivalwalk.com.hk/api/parking/space';
const OFFICIAL_SNAPSHOT_MAX_AGE_MS = 2 * 60 * 60 * 1000;

function parseElementsCountToken(rawText = '') {
  const clean = String(rawText || '').replace(/<[^>]+>/g, '').trim();
  if (!clean) return null;
  if (/full|滿/i.test(clean)) {
    return { rawVacancy: 0, mainValue: '0', isPlus: false };
  }
  const m = clean.match(/^(\d+)(\+)?$/);
  if (!m) return null;
  const num = Number(m[1]);
  if (!Number.isFinite(num) || num < 0) return null;
  const isPlus = Boolean(m[2]);
  return { rawVacancy: num, mainValue: isPlus ? `${num}+` : String(num), isPlus };
}

function normalizeOfficialTimestamp(rawTs = '') {
  const txt = String(rawTs || '').trim();
  const isoMatch = txt.match(/^\+?(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2})/);
  if (isoMatch) return `${isoMatch[1]} ${isoMatch[2]}`;
  const nowHkt = new Date(Date.now() + 8 * 60 * 60 * 1000);
  return nowHkt.toISOString().replace('T', ' ').slice(0, 19);
}

function isOfficialSnapshotFresh(updatedAtIso = '') {
  if (!updatedAtIso) return false;
  const ts = Date.parse(String(updatedAtIso).replace(/^\+/, ''));
  if (!Number.isFinite(ts)) return false;
  return Date.now() - ts <= OFFICIAL_SNAPSHOT_MAX_AGE_MS;
}

/**
 * 直接讀取又一城官網公開 JSON API（官方已開放 Access-Control-Allow-Origin: *）
 * 即時取得車位空位（如 100+ / 實數）及快充／Tesla／中速充電樁空位數
 */
async function fetchFestivalWalkLiveVacancy() {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const bucket = Math.floor(Date.now() / 30000);
    const res = await fetch(`${FESTIVAL_WALK_OFFICIAL_PARKING_URL}?_t=${bucket}`, {
      signal: controller.signal
    });
    if (!res.ok) return null;
    const json = await res.json();
    const data = json?.data;
    if (!data || typeof data !== 'object') return null;
    const parsed = parseElementsCountToken(data.lot);
    if (!parsed) return null;
    const toOptInt = (v) => {
      const n = Number(v);
      return Number.isFinite(n) && n >= 0 ? Math.floor(n) : null;
    };
    return {
      ...parsed,
      evFast: toOptInt(data['ev-fast']),
      tesla: toOptInt(data.tesla),
      evMed: toOptInt(data.ev),
      lastUpdate: normalizeOfficialTimestamp(data.last_updated),
      isSnapshot: false
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 讀取 GitHub `parking-stats` 分支每 30 分鐘更新之官方非 CORS 快照（科學園 P4、西九文化區 M+ 修復、及圓方/又一城後備）
 */
async function fetchOfficialLiveSnapshot() {
  if (!GITHUB_STATS_BASE_URL) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const bucket = Math.floor(Date.now() / 60000);
    const res = await fetch(
      `${GITHUB_STATS_BASE_URL.replace(/\/+$/, '')}/live_official_snapshot.json?t=${bucket}`,
      { signal: controller.signal }
    );
    if (!res.ok) return null;
    const data = await res.json();
    if (!data || typeof data.entries !== 'object') return null;
    if (!isOfficialSnapshotFresh(data.updatedAt)) return null;
    return data;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 直接讀取圓方官網公開停車場頁（官方已開放 Access-Control-Allow-Origin: *）
 * 解決政府 data.gov.hk 僅報單一總數／延遲問題，即時分開取得「圓方北場」及「圓方南場」與官方 App 同步之實時車位數
 */
async function fetchElementsLiveSplitVacancy() {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const bucket = Math.floor(Date.now() / 30000);
    const res = await fetch(`${ELEMENTS_OFFICIAL_PARKING_URL}?_t=${bucket}`, {
      signal: controller.signal
    });
    if (!res.ok) return null;
    const html = await res.text();
    const southMatch = html.match(
      /car-park-info__wrapper\s+south[\s\S]*?<h2>\s*([^<]+?)\s*<\/h2>/i
    );
    const northMatch = html.match(
      /car-park-info__wrapper\s+north[\s\S]*?<h2>\s*([^<]+?)\s*<\/h2>/i
    );
    const south = southMatch ? parseElementsCountToken(southMatch[1]) : null;
    const north = northMatch ? parseElementsCountToken(northMatch[1]) : null;
    if (!south && !north) return null;

    const nowHkt = new Date(Date.now() + 8 * 60 * 60 * 1000);
    const lastUpdate = nowHkt.toISOString().replace('T', ' ').slice(0, 19);
    return { south, north, lastUpdate };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 拉取並以 park_Id 合併政府「車場基本資料」、「私家車即時空位」、官方商場直連 API（圓方／又一城／科學園 P4／西九文化區）及香港熱門商場收費優惠庫
 */
export async function fetchMergedCarparks({ forceRefreshInfo = false } = {}) {
  const elementsSplitPromise = fetchElementsLiveSplitVacancy();
  const festivalWalkPromise = fetchFestivalWalkLiveVacancy();
  const officialSnapshotPromise = fetchOfficialLiveSnapshot();
  const infoPromise =
    !cachedInfoList || forceRefreshInfo
      ? fetchJsonWithTimeout(DATA_GOV_INFO_URL).catch((err) => {
          if (cachedInfoList) return { results: cachedInfoList };
          throw err;
        })
      : Promise.resolve({ results: cachedInfoList });

  const vacancyPromise = fetchJsonWithTimeout(DATA_GOV_VACANCY_URL);
  const tdBasicPromise =
    !cachedTdRemarkMap || forceRefreshInfo
      ? fetchJsonWithTimeout(TD_BASIC_INFO_URL, {}, 10000)
          .then((tdData) => {
            const arr = Array.isArray(tdData?.car_park) ? tdData.car_park : [];
            const map = new Map();
            for (const item of arr) {
              if (item?.park_id && item?.remark_tc) {
                map.set(String(item.park_id), parseTdRemarkExtras(item.remark_tc));
              }
            }
            if (map.size > 0) cachedTdRemarkMap = map;
            return map;
          })
          .catch(() => cachedTdRemarkMap || new Map())
      : Promise.resolve(cachedTdRemarkMap);

  const [infoData, vacancyData, tdRemarkMap, elementsLive, festivalWalkLive, officialSnapshot] =
    await Promise.all([
      infoPromise,
      vacancyPromise,
      tdBasicPromise,
      elementsSplitPromise,
      festivalWalkPromise,
      officialSnapshotPromise
    ]);

  const infoResults = Array.isArray(infoData?.results) ? infoData.results : [];
  const vacancyResults = Array.isArray(vacancyData?.results) ? vacancyData.results : [];

  if (infoResults.length > 0) {
    cachedInfoList = infoResults;
  }

  // 以 park_Id 建立私家車及電單車（骨位）即時空位索引
  const vacancyMap = new Map();
  const mcVacancyMap = new Map();
  for (const item of vacancyResults) {
    if (!item?.park_Id) continue;
    const pid = String(item.park_Id);
    const pcRecord =
      Array.isArray(item.privateCar) && item.privateCar.length > 0
        ? item.privateCar[0]
        : null;
    if (pcRecord) vacancyMap.set(pid, pcRecord);

    const mcRecord =
      Array.isArray(item.motorCycle) && item.motorCycle.length > 0
        ? item.motorCycle[0]
        : null;
    if (mcRecord) mcVacancyMap.set(pid, mcRecord);
  }

  const merged = [];
  for (const info of infoResults) {
    const parkId = info?.park_Id ? String(info.park_Id) : null;
    if (!parkId) continue;

    const lat = Number(info.latitude);
    const lon = Number(info.longitude);
    if (
      !Number.isFinite(lat) ||
      !Number.isFinite(lon) ||
      lat < 22.1 ||
      lat > 22.65 ||
      lon < 113.8 ||
      lon > 114.5
    ) {
      continue;
    }

    const rawHeight = info?.heightLimits?.[0]?.height;
    const heightNum =
      rawHeight !== undefined && rawHeight !== null && rawHeight !== ''
        ? Number(rawHeight)
        : null;

    const pcRecord = vacancyMap.get(parkId) ?? null;
    const mcRecord = mcVacancyMap.get(parkId) ?? null;
    const openingStatus = info.opening_status || null;
    const vacancyEval = evaluatePrivateCarVacancy(openingStatus, pcRecord);
    const isKnownShkpPlus99 = SHKP_PLUS_99_PARK_IDS.has(parkId);
    if (
      isKnownShkpPlus99 &&
      vacancyEval.vacancyType === 'A' &&
      vacancyEval.rawVacancy === 99
    ) {
      vacancyEval.mainValue = '99+';
      vacancyEval.isPlusCapped = true;
      vacancyEval.label = '車位充裕 (99+)';
    }

    let motorcycleInfo = null;
    if (info?.motorCycle || mcRecord) {
      const mcSpace = Number(info?.motorCycle?.space);
      motorcycleInfo = {
        hasMotorcycle: true,
        totalSpaces: Number.isFinite(mcSpace) && mcSpace > 0 ? mcSpace : null,
        hourlyRateText: parseOfficialFeeText(info?.motorCycle),
        rawHourlyCharges: Array.isArray(info?.motorCycle?.hourlyCharges)
          ? info.motorCycle.hourlyCharges
          : null,
        lastUpdate: mcRecord?.lastupdate || null,
        vacancyEval: evaluatePrivateCarVacancy(openingStatus, mcRecord)
      };
    }

    let hourlyRateText = parseOfficialFeeText(info.privateCar);
    const rawHourlyCharges = Array.isArray(info?.privateCar?.hourlyCharges)
      ? info.privateCar.hourlyCharges
      : null;
    const privilegeText = parseOfficialPrivilegeText(info.privateCar);
    const openingHoursText = parseOfficialOpeningHoursText(info.openingHours);
    const extraDetails = parseExtraCarparkDetails(info);
    const tdExtra = tdRemarkMap.get(parkId) || null;
    if (!hourlyRateText && tdExtra?.feeText) {
      hourlyRateText = tdExtra.feeText;
    }
    const parkName = info.name || '未命名停車場';
    const knownCap = KNOWN_PUBLIC_CARPARK_CAPACITIES.find((k) =>
      parkName.includes(k.match)
    );
    let resolvedTotalSpaces = extraDetails.totalSpaces || tdExtra?.spaces || null;
    if (!resolvedTotalSpaces && knownCap?.totalSpaces) {
      resolvedTotalSpaces = knownCap.totalSpaces;
      extraDetails.totalSpaces = knownCap.totalSpaces;
    }
    if (!hourlyRateText && knownCap?.hourlyRateText) {
      hourlyRateText = knownCap.hourlyRateText;
    }

    const ru = info?.renditionUrls;
    const rawPhotoUrl =
      ru && typeof ru === 'object'
        ? ru.carpark_photo || ru.square || ru.thumbnail || ru.banner || null
        : null;
    const photoUrl =
      typeof rawPhotoUrl === 'string' && /^https?:\/\//i.test(rawPhotoUrl.trim())
        ? rawPhotoUrl.trim().replace(/^http:\/\//i, 'https://')
        : null;

    merged.push({
      parkId,
      name: parkName,
      aliases: [],
      displayAddress: info.displayAddress || '',
      district: info.district || '',
      latitude: lat,
      longitude: lon,
      photoUrl,
      openingStatus,
      openingHoursText,
      heightLimit: Number.isFinite(heightNum) && heightNum > 0 ? heightNum : null,
      isOpenAirHeight: heightNum === 0,
      totalSpaces: resolvedTotalSpaces,
      lastUpdate: pcRecord?.lastupdate || null,
      hourlyRateText,
      rawHourlyCharges,
      privilegeText,
      extraDetails,
      motorcycleInfo,
      isThePointCarpark: isKnownShkpPlus99,
      isCuratedSupplement: false,
      vacancyEval
    });
  }

  // 合併政府 API 內同一棟新地商廈「The ANGLE」嘅重複紀錄（EKEO 舊源 park_Id '102' 與運輸署實時源 'tdc336p1'）
  const liveTheAngle = merged.find((p) => p.parkId === 'tdc336p1');
  const dupEkeoAngleIdx = merged.findIndex((p) => p.parkId === '102');
  if (liveTheAngle && dupEkeoAngleIdx !== -1) {
    const dupAngle = merged[dupEkeoAngleIdx];
    if (!liveTheAngle.totalSpaces && dupAngle.totalSpaces) {
      liveTheAngle.totalSpaces = dupAngle.totalSpaces;
      if (liveTheAngle.extraDetails) {
        liveTheAngle.extraDetails.totalSpaces = dupAngle.totalSpaces;
      }
    }
    if (!liveTheAngle.rawHourlyCharges && dupAngle.rawHourlyCharges) {
      liveTheAngle.rawHourlyCharges = dupAngle.rawHourlyCharges;
    }
    merged.splice(dupEkeoAngleIdx, 1);
  }

  // 將全港港鐵站泊車轉乘／車站上蓋車場庫 + 港島區精細獨立車場庫 + 九龍新界熱門商場庫 + 五星及熱門酒店庫 + 18區自我審查補盲庫與政府車場進行智能配對及補漏
  const ALL_CURATED_CARPARKS = [
    ...MTR_STATION_CARPARKS,
    ...CURATED_HK_ISLAND_CARPARKS,
    ...CURATED_HK_MALL_CARPARKS,
    ...CURATED_HK_HOTEL_CARPARKS,
    ...CURATED_HK_EXTRA_CARPARKS
  ];

  // 先處理「政府 API 合拼為單一記錄，但實際分為獨立南北／多入口」嘅車場（如：圓方停車場 → 圓方北停車場 + 圓方南停車場）
  const splitGroups = new Map();
  for (const item of ALL_CURATED_CARPARKS) {
    if (!item.splitFromGovMatch) continue;
    if (!splitGroups.has(item.splitFromGovMatch)) {
      splitGroups.set(item.splitFromGovMatch, []);
    }
    splitGroups.get(item.splitFromGovMatch).push(item);
  }

  for (const [govTargetName, splitItems] of splitGroups.entries()) {
    const targetIdx = merged.findIndex((g) => g.name === govTargetName);
    if (targetIdx !== -1) {
      const baseGov = merged[targetIdx];
      const expandedRecords = splitItems.map((sub) => {
        const splitParkId = `${baseGov.parkId}-${sub.splitIdSuffix || sub.parkId}`;
        const liveElementsLot =
          govTargetName === '圓方停車場' && elementsLive
            ? sub.splitIdSuffix === 'north'
              ? elementsLive.north
              : sub.splitIdSuffix === 'south'
                ? elementsLive.south
                : null
            : null;
        const snapElementsLot =
          !liveElementsLot && govTargetName === '圓方停車場'
            ? officialSnapshot?.entries?.[splitParkId] || null
            : null;

        let resolvedVacancyEval = baseGov.vacancyEval;
        let resolvedLastUpdate = baseGov.lastUpdate;
        let resolvedSharedNote = sub.sharedVacancyNote || null;
        let resolvedTotalSpaces = baseGov.totalSpaces || sub.totalSpaces || null;

        if (liveElementsLot) {
          const liveEval = evaluatePrivateCarVacancy('OPEN', {
            vacancy_type: 'A',
            vacancy: liveElementsLot.rawVacancy,
            lastupdate: elementsLive.lastUpdate
          });
          if (liveElementsLot.isPlus) {
            liveEval.mainValue = liveElementsLot.mainValue;
          }
          resolvedVacancyEval = liveEval;
          resolvedLastUpdate = elementsLive.lastUpdate;
          resolvedSharedNote =
            sub.splitIdSuffix === 'north' ? '官方北場實時' : '官方南場實時';
          // 拆開獨立南北場實時數時，不套用南北合共 896 分母以免誤導剩餘比例
          resolvedTotalSpaces = null;
        } else if (snapElementsLot && Number.isFinite(Number(snapElementsLot.vacancy))) {
          const snapEval = evaluatePrivateCarVacancy('OPEN', {
            vacancy_type: 'A',
            vacancy: Number(snapElementsLot.vacancy),
            lastupdate: snapElementsLot.lastUpdate
          });
          if (snapElementsLot.isPlus && snapElementsLot.mainValue) {
            snapEval.mainValue = String(snapElementsLot.mainValue);
          }
          resolvedVacancyEval = snapEval;
          resolvedLastUpdate = snapElementsLot.lastUpdate || baseGov.lastUpdate;
          resolvedSharedNote = snapElementsLot.sourceLabel || '官方分場快照';
          resolvedTotalSpaces = null;
        }

        return {
          ...baseGov,
          parkId: splitParkId,
          predictionParkId: baseGov.parkId,
          sharedVacancyNote: resolvedSharedNote,
          name: sub.name,
          mtrStation: sub.mtrStation || baseGov.mtrStation || null,
          isMtrParkAndRide: Boolean(sub.isMtrParkAndRide || baseGov.isMtrParkAndRide),
          aliases: [...new Set([...(baseGov.aliases || []), ...(sub.aliases || [])])],
          displayAddress: sub.displayAddress || baseGov.displayAddress,
          district: sub.district || baseGov.district,
          latitude: sub.latitude,
          longitude: sub.longitude,
          openingHoursText: baseGov.openingHoursText || sub.openingHoursText || null,
          heightLimit: baseGov.heightLimit || sub.heightLimit || null,
          totalSpaces: resolvedTotalSpaces,
          lastUpdate: resolvedLastUpdate,
          vacancyEval: resolvedVacancyEval,
          extraDetails: {
            ...(baseGov.extraDetails || {}),
            totalSpaces: baseGov.totalSpaces || sub.totalSpaces || null
          },
          hourlyRateText: baseGov.hourlyRateText || sub.hourlyRateText || null,
          privilegeText: baseGov.privilegeText || sub.privilegeText || null
        };
      });
      merged.splice(targetIdx, 1, ...expandedRecords);
    }
  }

  let supplementedCount = 0;
  for (const mall of ALL_CURATED_CARPARKS) {
    if (mall.splitFromGovMatch) {
      // 若政府 API 已有並已於上方拆分為南北獨立入口，直接略過；若萬一政府 API 缺席則照常補漏
      const alreadySplit = merged.some((g) => g.name === mall.name);
      if (alreadySplit) continue;
    }
    const maxMatchDistKm = Array.isArray(mall.excludeGovKeywords) ? 0.35 : 0.55;
    const matchedGovParks = merged.filter((govPark) => {
      const distKm = calculateHaversineKm(
        mall.latitude,
        mall.longitude,
        govPark.latitude,
        govPark.longitude
      );
      if (distKm > maxMatchDistKm) return false;
      const govNameLower = govPark.name.toLowerCase();
      if (
        Array.isArray(mall.excludeGovKeywords) &&
        mall.excludeGovKeywords.some((kw) => govNameLower.includes(String(kw).toLowerCase()))
      ) {
        return false;
      }
      return mall.aliases.some((al) => {
        const alLower = al.toLowerCase();
        if (!govNameLower.includes(alLower)) return false;
        // 防止「九龍站」誤配「西九龍站」、「荃灣站」誤配「荃灣西站」、「旺角站」誤配「旺角東站」
        if (alLower.includes('九龍站') && !alLower.includes('西九龍') && govNameLower.includes('西九龍')) {
          return false;
        }
        if (alLower === '荃灣站' && govNameLower.includes('荃灣西')) return false;
        if (alLower === '旺角站' && govNameLower.includes('旺角東')) return false;
        return true;
      });
    });

    if (matchedGovParks.length > 0) {
      // 政府 API 已有此車站／商場（可能包含一期、二期等多個 park_Id），保留全部即時空位並逐一補上總車位、時租、泊車轉乘優惠及開放時間
      for (const matchedGovPark of matchedGovParks) {
        matchedGovPark.aliases = [
          ...new Set([...(matchedGovPark.aliases || []), ...mall.aliases])
        ];
        if (mall.mtrStation && !matchedGovPark.mtrStation) {
          matchedGovPark.mtrStation = mall.mtrStation;
        }
        // 當精準一對一配對港島或啟德園區獨立車場時，採用標明「車道入口街道及防混淆提示」嘅詳細地址取代政府簡略地址
        if (
          matchedGovParks.length === 1 &&
          (mall.parkId.startsWith('hki-') || mall.parkId.startsWith('extra-kai-tak-')) &&
          mall.displayAddress
        ) {
          matchedGovPark.displayAddress = mall.displayAddress;
        }
        // 當已驗證實際車輛入口座標或高德精準 POI ID 時，一對一修正政府建築中心點偏移，避免高德導航錯入鄰街／另一車場
        if (matchedGovParks.length === 1) {
          if (
            mall.overrideCoords &&
            Number.isFinite(mall.latitude) &&
            Number.isFinite(mall.longitude)
          ) {
            matchedGovPark.latitude = mall.latitude;
            matchedGovPark.longitude = mall.longitude;
          }
          if (mall.amapPoiId) {
            matchedGovPark.amapPoiId = mall.amapPoiId;
            if (Number.isFinite(mall.amapGcjLat) && Number.isFinite(mall.amapGcjLon)) {
              matchedGovPark.amapGcjLat = mall.amapGcjLat;
              matchedGovPark.amapGcjLon = mall.amapGcjLon;
            }
          }
        }
        if (mall.isMtrParkAndRide) {
          matchedGovPark.isMtrParkAndRide = true;
        }
        if (mall.isHotelCarpark) {
          matchedGovPark.isHotelCarpark = true;
        }
        if (mall.isValetOnly) {
          matchedGovPark.isValetOnly = true;
        }
        if (mall.isHospitalCarpark) {
          matchedGovPark.isHospitalCarpark = true;
        }
        if (mall.isThePointCarpark) {
          matchedGovPark.isThePointCarpark = true;
        }
        if (matchedGovParks.length === 1 && mall.evChargerOverride) {
          matchedGovPark.evChargerInfo = { ...mall.evChargerOverride };
          matchedGovPark.hasEvCharging = true;
          matchedGovPark.hasLockedEvOverride = true;
        }
        if (!matchedGovPark.hourlyRateText && mall.hourlyRateText) {
          matchedGovPark.hourlyRateText = mall.hourlyRateText;
        }
        if (mall.privilegeText) {
          if (!matchedGovPark.privilegeText) {
            matchedGovPark.privilegeText = mall.privilegeText;
          } else if (
            mall.isMtrParkAndRide &&
            !matchedGovPark.privilegeText.includes('泊車轉乘')
          ) {
            matchedGovPark.privilegeText = `${mall.privilegeText}｜${matchedGovPark.privilegeText}`;
          }
        }
        if (!matchedGovPark.openingHoursText && mall.openingHoursText) {
          matchedGovPark.openingHoursText = mall.openingHoursText;
        }
        if (!matchedGovPark.heightLimit && mall.heightLimit) {
          matchedGovPark.heightLimit = mall.heightLimit;
          matchedGovPark.isOpenAirHeight = false;
        }
        if (!matchedGovPark.totalSpaces && mall.totalSpaces) {
          matchedGovPark.totalSpaces = mall.totalSpaces;
          if (matchedGovPark.extraDetails) {
            matchedGovPark.extraDetails.totalSpaces = mall.totalSpaces;
          }
        }
        // 若新接入政府 API 之新地 The Point 商場（如日後 Stage IGC 啟用 tdc4xx）報 99 上限，自動升級為 99+
        if (
          matchedGovPark.isThePointCarpark &&
          matchedGovPark.vacancyEval?.vacancyType === 'A' &&
          matchedGovPark.vacancyEval.rawVacancy === 99 &&
          (matchedGovPark.totalSpaces || 0) > 105
        ) {
          matchedGovPark.vacancyEval.mainValue = '99+';
          matchedGovPark.vacancyEval.isPlusCapped = true;
          matchedGovPark.vacancyEval.label = '車位充裕 (99+)';
        }
      }
    } else {
      // 政府 API 未收錄此港鐵站車場、商場、酒店或醫院／地標車場，補入名單
      supplementedCount += 1;
      const isPnR = Boolean(mall.isMtrParkAndRide);
      const isMtr = Boolean(mall.parkId?.startsWith('mtr-') || isPnR);
      const isHotel = Boolean(mall.isHotelCarpark);
      const isValet = Boolean(mall.isValetOnly);
      const isHospital = Boolean(mall.isHospitalCarpark);
      const isThePoint = Boolean(mall.isThePointCarpark);
      merged.push({
        parkId: mall.parkId,
        predictionParkId: mall.predictionParkId || null,
        name: mall.name,
        aliases: mall.aliases || [],
        mtrStation: mall.mtrStation || null,
        isMtrParkAndRide: isPnR,
        isHotelCarpark: isHotel,
        isValetOnly: isValet,
        isHospitalCarpark: isHospital,
        isThePointCarpark: isThePoint,
        hasEvCharging: Boolean(mall.evChargerOverride),
        hasLockedEvOverride: Boolean(mall.evChargerOverride),
        evChargerInfo: mall.evChargerOverride ? { ...mall.evChargerOverride } : null,
        displayAddress: mall.displayAddress,
        district: mall.district,
        latitude: mall.latitude,
        longitude: mall.longitude,
        amapPoiId: mall.amapPoiId || null,
        amapGcjLat: Number.isFinite(mall.amapGcjLat) ? mall.amapGcjLat : null,
        amapGcjLon: Number.isFinite(mall.amapGcjLon) ? mall.amapGcjLon : null,
        openingStatus: 'OPEN',
        openingHoursText: mall.openingHoursText || null,
        heightLimit: mall.heightLimit || null,
        isOpenAirHeight: Boolean(mall.isOpenAirHeight),
        totalSpaces: mall.totalSpaces || null,
        extraDetails: {
          nature: isValet
            ? '五星酒店禮賓代客泊車'
            : isHotel
              ? '酒店訪客及住客停車場'
              : isHospital
                ? '醫院訪客停車場'
                : null,
          totalSpaces: mall.totalSpaces || null
        },
        lastUpdate: null,
        hourlyRateText: mall.hourlyRateText || null,
        privilegeText: mall.privilegeText || null,
        isCuratedSupplement: true,
        vacancyEval: {
          label: isValet
            ? '酒店禮賓部代客泊車'
            : isHotel
              ? '酒店車場（自駕時租）'
              : isHospital
                ? '醫院訪客車場（無政府API）'
                : isPnR
                  ? '港鐵泊車轉乘（MTR App實時）'
                  : isThePoint
                    ? 'The Point App 實時剩位'
                    : isMtr
                      ? '港鐵站車場（無政府API）'
                      : '商場／地標車場（無即時API）',
          score: isValet ? 3 : isPnR ? 10 : 5,
          tone: isValet ? 'teal' : isPnR || isThePoint ? 'teal' : 'gray',
          mainValue: isValet ? '代客' : isThePoint ? 'App實時' : '開放',
          unitText: isValet
            ? '禮賓部'
            : isHotel
              ? '酒店場'
              : isHospital
                ? '醫院場'
                : isPnR
                  ? '泊車轉乘'
                  : isThePoint
                    ? 'The Point'
                    : isMtr
                      ? '港鐵站場'
                      : '時租場',
          vacancySortKey: isValet ? -3 : -4,
          rawVacancy: -1,
          vacancyType: isValet
            ? 'HOTEL_VALET'
            : isHotel
              ? 'HOTEL'
              : isHospital
                ? 'HOSPITAL'
                : isPnR
                  ? 'MTR_PNR'
                  : isThePoint
                    ? 'THE_POINT_APP'
                    : 'MALL'
        }
      });
    }
  }

  // 套用已驗證之全港官方直連／30分鐘快照數據：
  // 1) 又一城 (Festival Walk) 官網直連即時車位 + EV 充電樁空位
  // 2) 香港科學園 P4 (HKSTP Open API) 補齊政府缺漏
  // 3) 西九文化區官方 API (WKCDA) 自動修復政府錯報 M+ 停車場為「暫停開放 / C」之異常
  const snapEntries = officialSnapshot?.entries || {};
  for (const park of merged) {
    // 1) 又一城 (Festival Walk)
    if (park.parkId === 'mall-festival-walk') {
      const fwSnap = snapEntries['official-festival-walk'];
      const fw =
        festivalWalkLive ||
        (fwSnap && Number.isFinite(Number(fwSnap.vacancy))
          ? {
              rawVacancy: Number(fwSnap.vacancy),
              mainValue: String(fwSnap.mainValue || fwSnap.vacancy),
              isPlus: Boolean(fwSnap.isPlus),
              evFast: Number.isFinite(Number(fwSnap.evFast)) ? Number(fwSnap.evFast) : null,
              tesla: Number.isFinite(Number(fwSnap.tesla)) ? Number(fwSnap.tesla) : null,
              evMed: Number.isFinite(Number(fwSnap.evMed)) ? Number(fwSnap.evMed) : null,
              lastUpdate: fwSnap.lastUpdate || null,
              isSnapshot: true
            }
          : null);
      if (fw) {
        const fwEval = evaluatePrivateCarVacancy('OPEN', {
          vacancy_type: 'A',
          vacancy: fw.rawVacancy,
          lastupdate: fw.lastUpdate
        });
        if (fw.isPlus) {
          fwEval.mainValue = fw.mainValue;
        }
        park.openingStatus = 'OPEN';
        park.isCuratedSupplement = false;
        park.predictionParkId = 'official-festival-walk';
        park.lastUpdate = fw.lastUpdate;
        park.vacancyEval = fwEval;
        park.sharedVacancyNote = fw.isSnapshot ? '又一城官方快照' : '又一城官方實時';
        park.hasEvCharging = true;
        const evBits = [
          fw.evFast !== null ? `快充 ${fw.evFast}` : null,
          fw.tesla !== null ? `Tesla ${fw.tesla}` : null,
          fw.evMed !== null ? `中速 ${fw.evMed}` : null
        ].filter(Boolean);
        if (evBits.length > 0) {
          const evBanner = `官方實時空充電位：${evBits.join(' · ')}`;
          park.privilegeText = park.privilegeText
            ? `${evBanner}｜${park.privilegeText}`
            : evBanner;
        }
      }
      continue;
    }

    // 圓方南北場已於上方 splitGroups 優先取即時直連，僅失敗時才用官方快照，避免被舊快照覆蓋
    if (park.parkId === 'tdc8p10-north' || park.parkId === 'tdc8p10-south') {
      continue;
    }

    // 2) 科學園 P4 & 3) 西九文化區官方修復／更新
    const snap = snapEntries[park.parkId];
    if (!snap || !Number.isFinite(Number(snap.vacancy))) continue;
    const snapVac = Number(snap.vacancy);

    if (snap.mode === 'override') {
      const snapEval = evaluatePrivateCarVacancy('OPEN', {
        vacancy_type: 'A',
        vacancy: snapVac,
        lastupdate: snap.lastUpdate
      });
      if (snap.isPlus && snap.mainValue) {
        snapEval.mainValue = String(snap.mainValue);
      }
      park.openingStatus = 'OPEN';
      park.isCuratedSupplement = false;
      park.lastUpdate = snap.lastUpdate || park.lastUpdate;
      park.vacancyEval = snapEval;
      park.sharedVacancyNote = snap.sourceLabel || '官方實時';
    } else if (snap.mode === 'heal_or_fresher') {
      const govBrokenOrClosed =
        park.vacancyEval?.vacancyType === 'C' ||
        (park.vacancyEval?.rawVacancy ?? -1) < 0;
      const snapIsFresher =
        Boolean(snap.lastUpdate) &&
        (!park.lastUpdate || String(snap.lastUpdate) > String(park.lastUpdate));
      const shouldHeal = govBrokenOrClosed && snapVac > 0;
      const shouldRefresh =
        !govBrokenOrClosed && park.openingStatus !== 'CLOSED' && snapIsFresher && snapVac >= 0;

      if (shouldHeal || shouldRefresh) {
        const snapEval = evaluatePrivateCarVacancy('OPEN', {
          vacancy_type: 'A',
          vacancy: snapVac,
          lastupdate: snap.lastUpdate
        });
        park.openingStatus = 'OPEN';
        park.lastUpdate = snap.lastUpdate || park.lastUpdate;
        park.vacancyEval = snapEval;
        park.sharedVacancyNote = snap.sourceLabel || '西九官方';
      }
    }
  }

  // 地政總署 iGeoCom 全港登記停車場補盲（只有位置及名稱，無收費／即時空位）：運行時再剔除 80 米內已有場地，防政府名單新增後重複
  const IGEOCOM_DEDUPE_KM = 0.08;
  const SUB_TYPE_LABEL = { I: '室內停車場', O: '露天停車場', M: '多層停車場' };
  let landsdCount = 0;
  const baseMergedSnapshot = merged.slice();
  for (const row of IGEOCOM_CARPARK_ROWS) {
    const [parkId, zhName, enName, subType, district, address, lat, lon] = row;
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const tooClose = baseMergedSnapshot.some(
      (p) => calculateHaversineKm(lat, lon, p.latitude, p.longitude) <= IGEOCOM_DEDUPE_KM
    );
    if (tooClose) continue;
    landsdCount += 1;
    const displayName = /停車場|car\s*park/i.test(zhName) ? zhName : `${zhName}停車場`;
    const typeLabel = SUB_TYPE_LABEL[subType] || '停車場';
    merged.push({
      parkId,
      name: displayName,
      aliases: [zhName, enName].filter(Boolean),
      mtrStation: null,
      isMtrParkAndRide: false,
      isHotelCarpark: false,
      isValetOnly: false,
      isHospitalCarpark: false,
      isLandsdRegistry: true,
      displayAddress: address || district || '',
      district: district || '',
      latitude: lat,
      longitude: lon,
      openingStatus: 'OPEN',
      openingHoursText: null,
      heightLimit: null,
      isOpenAirHeight: subType === 'O',
      totalSpaces: null,
      extraDetails: {
        nature: `地政總署登記${typeLabel}（未確認是否開放公眾時租）`,
        totalSpaces: null
      },
      lastUpdate: null,
      hourlyRateText: null,
      privilegeText: null,
      isCuratedSupplement: true,
      vacancyEval: {
        label: '地政總署登記車場（無即時API）',
        score: 2,
        tone: 'gray',
        mainValue: '登記',
        unitText: typeLabel,
        vacancySortKey: -6,
        rawVacancy: -1,
        vacancyType: 'LANDSD'
      }
    });
  }

  // 整合環保署 (EPD) 全港 1,000+ 個公眾電動車充電站資料：高速空間網格配對現有車場，並補入獨立充電場地
  const evGrid = new Map();
  for (const park of merged) {
    const gk = `${Math.floor(park.latitude * 400)}:${Math.floor(park.longitude * 400)}`;
    if (!evGrid.has(gk)) evGrid.set(gk, []);
    evGrid.get(gk).push(park);
  }
  const normEvName = (s = '') =>
    String(s)
      .toLowerCase()
      .replace(/停車場|商場|大廈|中心|廣場|car\s*park|\s|[()（）·・\-]/gi, '');

  let epdStandaloneCount = 0;
  for (const evRow of EPD_EV_STATIONS) {
    const [evId, evName, evDist, evAddr, evLat, evLon, stdCnt, medCnt, fastCnt] = evRow;
    if (!Number.isFinite(evLat) || !Number.isFinite(evLon)) continue;
    const totalEv = (stdCnt || 0) + (medCnt || 0) + (fastCnt || 0);
    const gx = Math.floor(evLat * 400);
    const gy = Math.floor(evLon * 400);
    const evNorm = normEvName(evName);

    let bestPark = null;
    let bestDistKm = 999;
    for (let dx = -1; dx <= 1; dx += 1) {
      for (let dy = -1; dy <= 1; dy += 1) {
        const bucket = evGrid.get(`${gx + dx}:${gy + dy}`);
        if (!bucket) continue;
        for (const cand of bucket) {
          const dKm = calculateHaversineKm(evLat, evLon, cand.latitude, cand.longitude);
          if (dKm <= 0.095 && dKm < bestDistKm) {
            bestPark = cand;
            bestDistKm = dKm;
          } else if (dKm <= 0.24 && dKm < bestDistKm && evNorm.length >= 2) {
            const candNorm = normEvName(cand.name);
            if (candNorm.length >= 2 && (candNorm.includes(evNorm) || evNorm.includes(candNorm))) {
              bestPark = cand;
              bestDistKm = dKm;
            }
          }
        }
      }
    }

    if (bestPark) {
      if (bestPark.hasLockedEvOverride) {
        bestPark.hasEvCharging = true;
      } else {
        const prev = bestPark.evChargerInfo || { std: 0, med: 0, fast: 0, total: 0 };
        bestPark.evChargerInfo = {
          std: prev.std + (stdCnt || 0),
          med: prev.med + (medCnt || 0),
          fast: prev.fast + (fastCnt || 0),
          total: prev.total + totalEv
        };
        bestPark.hasEvCharging = true;
      }
      if (bestPark.extraDetails && bestPark.evChargerInfo) {
        bestPark.extraDetails.evSpaces = Math.max(
          bestPark.extraDetails.evSpaces || 0,
          bestPark.evChargerInfo.total
        );
      }
    } else {
      epdStandaloneCount += 1;
      const chargerParts = [
        fastCnt > 0 ? `快充 ${fastCnt}` : null,
        medCnt > 0 ? `中速 ${medCnt}` : null,
        stdCnt > 0 ? `標準 ${stdCnt}` : null
      ].filter(Boolean);
      merged.push({
        parkId: evId,
        name: /停車場|充電/.test(evName) ? evName : `${evName}（公眾充電車場）`,
        aliases: [evName],
        district: evDist || '',
        displayAddress: evAddr || evDist || '',
        latitude: evLat,
        longitude: evLon,
        openingStatus: 'OPEN',
        openingHoursText: '公眾充電站',
        heightLimit: null,
        isOpenAirHeight: false,
        totalSpaces: null,
        isEpdEvSite: true,
        hasEvCharging: true,
        evChargerInfo: { std: stdCnt || 0, med: medCnt || 0, fast: fastCnt || 0, total: totalEv },
        extraDetails: {
          nature: '環保署登記公眾電動車充電車場',
          evSpaces: totalEv,
          totalSpaces: null
        },
        lastUpdate: null,
        hourlyRateText: null,
        privilegeText: `設有公眾電動車充電器：${chargerParts.join(' · ') || `${totalEv} 個`}`,
        isCuratedSupplement: true,
        vacancyEval: {
          label: `公眾充電站（${chargerParts.join(' / ')}）`,
          score: 8,
          tone: 'teal',
          mainValue: `${totalEv}充`,
          unitText: '充電樁',
          vacancySortKey: -4,
          rawVacancy: -1,
          vacancyType: 'EV_SITE'
        }
      });
    }
  }

  for (const p of merged) {
    if (
      !p.hasEvCharging &&
      (p.extraDetails?.evSpaces > 0 ||
        /充電|Tesla|Supercharger|EV\s*充/i.test(`${p.privilegeText || ''} ${p.hourlyRateText || ''}`))
    ) {
      p.hasEvCharging = true;
    }
  }

  return {
    carparks: merged,
    govCount: merged.length - supplementedCount - landsdCount - epdStandaloneCount,
    supplementedCount,
    landsdCount,
    epdStandaloneCount,
    totalInfoCount: infoResults.length,
    totalVacancyCount: vacancyResults.length,
    syncedAt: new Date()
  };
}

/**
 * 香港地政總署官方 HK1980 方格網座標 (Easting x, Northing y) → WGS-84 經緯度精確轉換
 * 依據地政總署測繪處 SMO/LN/2 大地測量基準公式（全港實測誤差 < 1.8 米）
 */
export function hk80ToWgs84(easting, northing) {
  const E = Number(easting);
  const N = Number(northing);
  if (
    !Number.isFinite(E) ||
    !Number.isFinite(N) ||
    E < 790000 ||
    E > 875000 ||
    N < 790000 ||
    N > 860000
  ) {
    return null;
  }

  const N0 = 819069.8;
  const E0 = 836694.05;
  const k0 = 1.0;
  const lat0 = ((22 + 18 / 60 + 43.68 / 3600) * Math.PI) / 180;
  const lon0 = ((114 + 10 / 60 + 42.8 / 3600) * Math.PI) / 180;
  const a = 6378388.0;
  const f = 1 / 297.0;
  const e2 = 2 * f - f * f;
  const e4 = e2 * e2;
  const e6 = e4 * e2;

  const A0 = 1 - e2 / 4 - (3 * e4) / 64 - (5 * e6) / 256;
  const A2 = (3 / 8) * (e2 + e4 / 4 + (15 * e6) / 128);
  const A4 = (15 / 256) * (e4 + (3 * e6) / 4);
  const A6 = (35 * e6) / 3072;

  const meridianArc = (phi) =>
    a *
    (A0 * phi -
      A2 * Math.sin(2 * phi) +
      A4 * Math.sin(4 * phi) -
      A6 * Math.sin(6 * phi));

  const M0 = meridianArc(lat0);
  const Mp = (N - N0 + M0) / k0;

  let phiP = Mp / (a * A0);
  for (let i = 0; i < 6; i += 1) {
    const fVal = meridianArc(phiP) - Mp;
    const fpVal =
      a *
      (A0 -
        2 * A2 * Math.cos(2 * phiP) +
        4 * A4 * Math.cos(4 * phiP) -
        6 * A6 * Math.cos(6 * phiP));
    phiP -= fVal / fpVal;
  }

  const sinP = Math.sin(phiP);
  const cosP = Math.cos(phiP);
  const tanP = Math.tan(phiP);
  const nuP = a / Math.sqrt(1 - e2 * sinP * sinP);
  const rhoP = (a * (1 - e2)) / Math.pow(1 - e2 * sinP * sinP, 1.5);
  const psiP = nuP / rhoP;

  const dE = E - E0;
  const x = dE / (k0 * nuP);

  const latHk80 =
    phiP -
    (tanP / (k0 * rhoP)) *
      ((dE * x) / 2) *
      (1 -
        ((x * x) / 12) *
          (5 + 3 * tanP * tanP + psiP - 9 * psiP * tanP * tanP));

  const lonHk80 =
    lon0 +
    (x / cosP) *
      (1 -
        ((x * x) / 6) * (psiP + 2 * tanP * tanP) +
        (Math.pow(x, 4) / 120) *
          (-4 * Math.pow(psiP, 3) * (1 - 6 * tanP * tanP) +
            psiP * psiP * (9 - 68 * tanP * tanP) +
            72 * psiP * tanP * tanP +
            24 * Math.pow(tanP, 4)));

  const lat = (latHk80 * 180) / Math.PI - 5.5 / 3600;
  const lon = (lonHk80 * 180) / Math.PI + 8.8 / 3600;

  if (lat < 22.13 || lat > 22.58 || lon < 113.8 || lon > 114.46) {
    return null;
  }
  return { lat: Number(lat.toFixed(6)), lon: Number(lon.toFixed(6)) };
}

/**
 * 香港車主高頻俗稱／食街／市集／熱點速查字典
 * 解決俗稱或省略區名（例如直接搜「東大街」、「女人街」、「波鞋街」、「花墟」、「果欄」、「太安樓」）嘅秒速精準定位
 */
const HK_COLLOQUIAL_PLACES = [
  {
    name: '筲箕灣東大街',
    aliases: ['東大街', '筲箕灣東大街', 'main street east', 'shau kei wan main street east'],
    district: '東區',
    tag: '熱門食街',
    displayName: '香港島東區筲箕灣東大街（著名食街・設路邊咪錶及東威／寶文街車場）',
    lat: 22.27768,
    lon: 114.2301
  },
  {
    name: '旺角女人街（通菜街）',
    aliases: ['女人街', '旺角女人街', '通菜街女人街', 'ladies market'],
    district: '油尖旺區',
    tag: '熱門街區',
    displayName: '九龍旺角通菜街（亞皆老街至登打士街段）',
    lat: 22.3188,
    lon: 114.1706
  },
  {
    name: '旺角波鞋街（花園街）',
    aliases: ['波鞋街', '花園街波鞋街', 'sneaker street'],
    district: '油尖旺區',
    tag: '熱門街區',
    displayName: '九龍旺角花園街南段（山東街至亞皆老街）',
    lat: 22.3193,
    lon: 114.1714
  },
  {
    name: '旺角金魚街（通菜街北）',
    aliases: ['金魚街', '通菜街北', 'goldfish market'],
    district: '油尖旺區',
    tag: '熱門街區',
    displayName: '九龍旺角通菜街北段（旺角道至水渠道）',
    lat: 22.3223,
    lon: 114.1699
  },
  {
    name: '太子花墟（花墟道）',
    aliases: ['花墟', '旺角花墟', '太子花墟', '花墟道', 'flower market'],
    district: '油尖旺區',
    tag: '熱門街區',
    displayName: '九龍太子花墟道（設花墟道／園藝街路邊咪錶及大球場附近錶位）',
    lat: 22.3256,
    lon: 114.1722
  },
  {
    name: '油麻地果欄',
    aliases: ['果欄', '油麻地果欄'],
    district: '油尖旺區',
    tag: '熱門地標',
    displayName: '九龍油麻地石龍街／新填地街／窩打老道交界',
    lat: 22.313,
    lon: 114.1678
  },
  {
    name: '油麻地廟街（男人街）',
    aliases: ['廟街', '男人街', 'temple street'],
    district: '油尖旺區',
    tag: '熱門街區',
    displayName: '九龍油麻地／佐敦廟街夜市（鄰近油麻地多層停車場）',
    lat: 22.3095,
    lon: 114.17
  },
  {
    name: '深水埗鴨寮街／黃金高登',
    aliases: ['鴨寮街', '深水埗黃金', '黃金電腦商場', '高登電腦中心', '高登黃金'],
    district: '深水埗區',
    tag: '熱門街區',
    displayName: '九龍深水埗鴨寮街及福華街黃金電腦商場一帶',
    lat: 22.3315,
    lon: 114.1618
  },
  {
    name: '九龍城食街（福佬村道／衙前圍道）',
    aliases: ['九龍城食街', '小曼谷', '福佬村道', '侯王道', '獅子石道'],
    district: '九龍城區',
    tag: '熱門食街',
    displayName: '九龍城衙前圍道、福佬村道及侯王道泰菜潮州菜食街（密集路邊咪錶區）',
    lat: 22.3292,
    lon: 114.1886
  },
  {
    name: '大角咀埃華街／大全街食街',
    aliases: ['埃華街', '大全街'],
    district: '油尖旺區',
    tag: '熱門食街',
    displayName: '九龍大角咀埃華街及大全街食肆群（設多段路邊咪錶及鄰近港灣豪庭／匯豐中心）',
    lat: 22.3208,
    lon: 114.1628
  },
  {
    name: '紅磡崇潔街食街',
    aliases: ['崇潔街'],
    district: '九龍城區',
    tag: '熱門食街',
    displayName: '九龍紅磡崇潔街日韓串燒食街',
    lat: 22.3118,
    lon: 114.1879
  },
  {
    name: '尖沙咀厚福街／諾士佛臺',
    aliases: ['厚福街', '諾士佛臺', 'knutsford terrace'],
    district: '油尖旺區',
    tag: '熱門食街',
    displayName: '九龍尖沙咀金馬倫道厚福街及天文臺道諾士佛臺',
    lat: 22.2998,
    lon: 114.1738
  },
  {
    name: '銅鑼灣登龍街／渣甸街食街',
    aliases: ['登龍街', '渣甸街'],
    district: '灣仔區',
    tag: '熱門食街',
    displayName: '香港島銅鑼灣登龍街拉麵食街（鄰近時代廣場及禮頓中心車場）',
    lat: 22.2793,
    lon: 114.1825
  },
  {
    name: '中環蘭桂坊',
    aliases: ['蘭桂坊', 'lkf', 'lan kwai fong'],
    district: '中西區',
    tag: '熱門街區',
    displayName: '香港島中環德己立街蘭桂坊（鄰近中央廣場／新世界大廈車場）',
    lat: 22.2809,
    lon: 114.1555
  },
  {
    name: '中環蘇豪區 SoHo（歌賦街／伊利近街）',
    aliases: ['蘇豪', '蘇豪區', 'soho', '歌賦街', '伊利近街', '士丹頓街'],
    district: '中西區',
    tag: '熱門街區',
    displayName: '香港島中環荷李活道、歌賦街及士丹頓街一帶（鄰近聚賢居／PMQ）',
    lat: 22.2827,
    lon: 114.1526
  },
  {
    name: '西灣河太安樓（夜市掃街）',
    aliases: ['太安樓', '西灣河太安樓'],
    district: '東區',
    tag: '熱門食街',
    displayName: '香港島西灣河筲箕灣道57-87號太安樓（鄰近鯉景灣／港島東體育館車場）',
    lat: 22.2827,
    lon: 114.2218
  },
  {
    name: '荃灣路德圍／大壩街食街',
    aliases: ['路德圍', '大壩街'],
    district: '荃灣區',
    tag: '熱門食街',
    displayName: '新界荃灣大壩街及路德圍食街（鄰近荃灣廣場／荃灣多層停車場）',
    lat: 22.3721,
    lon: 114.1136
  },
  {
    name: '荃灣享和街',
    aliases: ['享和街'],
    district: '荃灣區',
    tag: '熱門街區',
    displayName: '新界荃灣享和街（設路邊咪錶及鄰近荃灣廣場）',
    lat: 22.3736,
    lon: 114.113
  },
  {
    name: '屯門三聖海鮮街',
    aliases: ['三聖', '三聖邨', '三聖海鮮街'],
    district: '屯門區',
    tag: '海鮮熱點',
    displayName: '新界屯門三聖街三聖海鮮市場（設三聖商場／麒麟徑車場及路邊錶位）',
    lat: 22.3812,
    lon: 113.9788
  },
  {
    name: '油塘鯉魚門海鮮街（三家村）',
    aliases: ['鯉魚門', '三家村', '鯉魚門海鮮街'],
    district: '觀塘區',
    tag: '海鮮熱點',
    displayName: '九龍油塘崇信街／鯉魚門徑三家村渡輪碼頭及市政大廈旁',
    lat: 22.2907,
    lon: 114.2374
  },
  {
    name: '赤柱大街／赤柱市集',
    aliases: ['赤柱大街', '赤柱市集', 'stanley main street', 'stanley market'],
    district: '南區',
    tag: '郊遊熱點',
    displayName: '香港島南區赤柱大街及赤柱市集（鄰近赤柱廣場／赤柱灘道咪錶場）',
    lat: 22.2182,
    lon: 114.2124
  },
  {
    name: '西貢市中心／海鮮街（萬年街）',
    aliases: ['西貢大街', '西貢市中心', '西貢海鮮街', '西貢碼頭', '萬年街'],
    district: '西貢區',
    tag: '郊遊熱點',
    displayName: '新界西貢海傍廣場、萬年街及親民街一帶',
    lat: 22.3816,
    lon: 114.2734
  },
  {
    name: '大埔大美督（大尾篤）',
    aliases: ['大尾篤', '大美督', 'tai mei tuk'],
    district: '大埔區',
    tag: '郊遊熱點',
    displayName: '新界大埔汀角路大美督龍尾灘、單車徑及主壩入口',
    lat: 22.4735,
    lon: 114.2345
  }
];

const NOISY_GOV_POI_REGEX =
  /自動心臟除顫器|智郵站|公廁|垃圾收集站|變壓站|電力支站|污水泵房|抽水站|電線桿|街燈|回收機構及收集點|Wi-Fi\.HK|已登記的WiFi|熱點位置/i;

const locationSearchCache = new Map();
const LOCATION_CACHE_TTL_MS = 10 * 60 * 1000;

function normalizeSearchKey(str = '') {
  return String(str)
    .toLowerCase()
    .replace(/第([一二三四五六七八九十\d]+)期/g, '$1期')
    .replace(/1期/g, '一期')
    .replace(/2期/g, '二期')
    .replace(/3期/g, '三期')
    .replace(/4期/g, '四期')
    .replace(/5期/g, '五期')
    .replace(/\s+/g, '')
    .replace(/[()（）\-·.,，、/／|]/g, '');
}

function cleanGovText(str = '') {
  return String(str || '')
    .replace(/\|/g, ' / ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function scoreLocationCandidate(cand, cleanQuery, qNorm) {
  const nameNorm = normalizeSearchKey(cand.name);
  const addrNorm = normalizeSearchKey(cand.displayName);
  const aliasNorms = (cand.aliases || []).map(normalizeSearchKey);

  let score = cand.basePriority || 0;

  if (nameNorm === qNorm || aliasNorms.includes(qNorm)) {
    score += 1000;
  } else if (
    nameNorm.replace(/停車場$/, '') === qNorm ||
    nameNorm.endsWith(qNorm)
  ) {
    // 例如搜「東大街」命中「筲箕灣東大街」、搜「時代廣場」命中「屯門時代廣場」/「時代廣場停車場」
    score += 910;
  } else if (
    nameNorm.startsWith(qNorm) ||
    aliasNorms.some((a) => a.startsWith(qNorm) || a.endsWith(qNorm))
  ) {
    score += 830;
  } else if (nameNorm.includes(qNorm)) {
    score += 730;
  } else if (aliasNorms.some((a) => a.includes(qNorm))) {
    score += 650;
  } else if (addrNorm.includes(qNorm)) {
    score += 540;
  } else {
    // 支援帶門牌範圍查詢（例如搜「東大街 59號」命中「筲箕灣東大街59-99號 東威大廈」）
    const numMatch = cleanQuery.match(/^(.+?)\s*(\d+[a-zA-Z]?)\s*號?$/);
    const streetBaseNorm = numMatch ? normalizeSearchKey(numMatch[1]) : '';
    const houseNum = numMatch ? numMatch[2].toLowerCase() : '';
    const combinedRaw = `${cand.name || ''} ${cand.displayName || ''} ${(cand.aliases || []).join(' ')}`.toLowerCase();
    if (
      streetBaseNorm.length >= 2 &&
      (nameNorm.includes(streetBaseNorm) || addrNorm.includes(streetBaseNorm)) &&
      combinedRaw.includes(houseNum)
    ) {
      score += 790;
    } else {
      // 無連續詞組命中（例如 OSM 拆單字亂配「大埔東昌街」），大幅降權
      score -= 400;
    }
  }

  // 名稱愈精煉（街道／大廈主體優於大廈內某間小商戶或樓層室號），排名愈前
  const extraLen = Math.max(0, nameNorm.length - qNorm.length);
  score -= Math.min(85, extraLen * 4);

  if (!/\d/.test(cleanQuery) && /\d+室|\d+樓|地下[a-z0-9]|\(別稱\)/i.test(cand.name)) {
    score -= 120;
  }

  return score;
}

async function queryLandsDeptLocations(cleanQuery) {
  const hasDigits = /\d/.test(cleanQuery);
  const qNorm = normalizeSearchKey(cleanQuery);
  const url = `${HK_GEODATA_SEARCH_URL}?q=${encodeURIComponent(cleanQuery)}`;
  // 不帶任何自訂 Header，觸發瀏覽器 0-preflight CORS Simple Request (ACAO: *)
  const data = await fetchJsonWithTimeout(url, {}, 4200);
  if (!Array.isArray(data)) return [];

  const out = [];
  for (let idx = 0; idx < Math.min(data.length, 28); idx += 1) {
    const item = data[idx];
    const coords = hk80ToWgs84(item?.x, item?.y);
    if (!coords) continue;

    const rawNameZh = cleanGovText(item.nameZH);
    const rawAddrZh = cleanGovText(item.addressZH);
    const rawNameEn = cleanGovText(item.nameEN);
    const district = cleanGovText(item.districtZH);

    if (
      NOISY_GOV_POI_REGEX.test(rawNameZh) &&
      !NOISY_GOV_POI_REGEX.test(cleanQuery)
    ) {
      continue;
    }

    // 無名稱純門牌記錄（如「筲箕灣東大街 37號」）：僅於查詢帶門牌號碼或尚無同名街道時保留
    if (!rawNameZh && !rawNameEn) {
      if (!rawAddrZh) continue;
      if (!hasDigits && out.length >= 2) continue;
    }

    const primaryName = (rawNameZh || rawAddrZh || rawNameEn || cleanQuery)
      .replace(/\s*\(別稱\)\s*/g, '')
      .trim();
    if (!primaryName) continue;

    const subtitleParts = [];
    if (district) subtitleParts.push(district);
    if (rawAddrZh && rawAddrZh !== primaryName) subtitleParts.push(rawAddrZh);
    if (rawNameEn && rawNameEn.toLowerCase() !== primaryName.toLowerCase()) {
      subtitleParts.push(rawNameEn);
    }

    const isPureStreet = !rawAddrZh && Boolean(rawNameZh);
    out.push({
      name: primaryName,
      aliases: [rawNameEn].filter(Boolean),
      displayName: subtitleParts.join(' · ') || '香港地政總署官方地理資料庫',
      district,
      tag: isPureStreet ? '香港街道' : hasDigits && !rawNameZh ? '門牌地址' : '官方地標',
      lat: coords.lat,
      lon: coords.lon,
      source: 'landsd',
      basePriority: Math.max(40, 120 - idx * 3) + (normalizeSearchKey(primaryName).includes(qNorm) ? 35 : 0)
    });
  }
  return out;
}

async function queryOgdcAlsLocations(cleanQuery) {
  const hasDigits = /\d/.test(cleanQuery);
  const minScore = hasDigits ? 48 : 62;
  const url = `${HK_ALS_SEARCH_URL}?q=${encodeURIComponent(cleanQuery)}&n=5`;
  const data = await fetchJsonWithTimeout(
    url,
    { headers: { Accept: 'application/json' } },
    4200
  );
  const arr = Array.isArray(data?.SuggestedAddress) ? data.SuggestedAddress : [];
  const out = [];

  for (let idx = 0; idx < arr.length; idx += 1) {
    const entry = arr[idx];
    const valScore = Number(entry?.ValidationInformation?.Score ?? 0);
    if (valScore < minScore) continue;

    const prem = entry?.Address?.PremisesAddress || {};
    const geo = prem.GeospatialInformation || {};
    const lat = Number(geo.Latitude);
    const lon = Number(geo.Longitude);
    if (
      !Number.isFinite(lat) ||
      !Number.isFinite(lon) ||
      lat < 22.13 ||
      lat > 22.58 ||
      lon < 113.8 ||
      lon > 114.46
    ) {
      continue;
    }

    const chi = prem.ChiPremisesAddress || {};
    const district = cleanGovText(chi?.ChiDistrict?.DcDistrict);
    const locName = cleanGovText(chi?.ChiStreet?.LocationName);
    const streetName = cleanGovText(chi?.ChiStreet?.StreetName);
    const bldgNoFrom = cleanGovText(chi?.ChiStreet?.BuildingNoFrom);
    const bldgNoTo = cleanGovText(chi?.ChiStreet?.BuildingNoTo);
    const estateName = cleanGovText(chi?.ChiEstate?.EstateName);
    const bldgName = cleanGovText(chi?.BuildingName);

    if (
      NOISY_GOV_POI_REGEX.test(`${bldgName} ${estateName}`) &&
      !NOISY_GOV_POI_REGEX.test(cleanQuery)
    ) {
      continue;
    }

    const noText = bldgNoFrom
      ? `${bldgNoFrom}${bldgNoTo && bldgNoTo !== bldgNoFrom ? `-${bldgNoTo}` : ''}號`
      : '';
    const streetAddr = `${locName}${streetName}${noText}`;
    const primaryName = hasDigits
      ? [streetAddr, bldgName].filter(Boolean).join(' ')
      : bldgName || estateName || streetAddr;
    if (!primaryName) continue;

    const subtitleParts = [district, streetAddr, estateName]
      .filter((p) => p && p !== primaryName);

    out.push({
      name: primaryName,
      aliases: [streetName, streetAddr, estateName, bldgName].filter(Boolean),
      displayName: subtitleParts.join(' · ') || '香港政府地址搜尋服務',
      district,
      tag: hasDigits ? '精準門牌' : '大廈地址',
      lat,
      lon,
      source: 'als',
      basePriority: (hasDigits ? 130 : 55) + Math.round(valScore * 0.4) - idx * 4
    });
  }

  return out;
}

async function queryNominatimLocations(cleanQuery) {
  const params = new URLSearchParams({
    format: 'jsonv2',
    q: cleanQuery,
    countrycodes: 'hk,cn',
    viewbox: '113.81,22.57,114.45,22.14',
    bounded: '1',
    'accept-language': 'zh-HK,zh-TW,zh,en',
    limit: '6',
    addressdetails: '1'
  });

  const data = await fetchJsonWithTimeout(
    `${NOMINATIM_SEARCH_URL}?${params.toString()}`,
    {},
    4200
  );
  if (!Array.isArray(data)) return [];

  const hasCjk = /[\u4e00-\u9fff]/.test(cleanQuery);
  const qNorm = normalizeSearchKey(cleanQuery);

  return data
    .filter((item) => {
      const lat = Number(item.lat);
      const lon = Number(item.lon);
      if (
        !Number.isFinite(lat) ||
        !Number.isFinite(lon) ||
        lat < 22.13 ||
        lat > 22.58 ||
        lon < 113.8 ||
        lon > 114.46
      ) {
        return false;
      }
      // 杜絕 Nominatim 將中文拆成單字亂配（如搜「東大街」出「大埔東昌街康體大樓」）
      if (hasCjk && qNorm.length >= 2) {
        const hayNorm = normalizeSearchKey(`${item.name || ''} ${item.display_name || ''}`);
        if (!hayNorm.includes(qNorm)) {
          return false;
        }
      }
      return true;
    })
    .map((item, idx) => {
      const primaryName =
        item.name ||
        (item.display_name ? item.display_name.split(',')[0].trim() : cleanQuery);
      const addr = item.address || {};
      const district = addr.city_district || addr.county || addr.suburb || '';
      return {
        name: primaryName,
        aliases: [],
        displayName: item.display_name || primaryName,
        district,
        tag: '地圖地標',
        lat: Number(item.lat),
        lon: Number(item.lon),
        source: 'nominatim',
        basePriority: Math.max(15, 50 - idx * 5)
      };
    });
}

async function queryPhotonLocations(cleanQuery) {
  const params = new URLSearchParams({
    q: cleanQuery,
    lat: '22.3193',
    lon: '114.1694',
    bbox: '113.80,22.13,114.46,22.58',
    limit: '6'
  });

  const data = await fetchJsonWithTimeout(
    `${PHOTON_SEARCH_URL}?${params.toString()}`,
    {},
    3800
  );
  const features = Array.isArray(data?.features) ? data.features : [];
  if (features.length === 0) return [];

  const hasCjk = /[\u4e00-\u9fff]/.test(cleanQuery);
  const qNorm = normalizeSearchKey(cleanQuery);

  return features
    .filter((feat) => {
      const coords = feat?.geometry?.coordinates;
      if (!Array.isArray(coords) || coords.length < 2) return false;
      const lon = Number(coords[0]);
      const lat = Number(coords[1]);
      if (
        !Number.isFinite(lat) ||
        !Number.isFinite(lon) ||
        lat < 22.13 ||
        lat > 22.58 ||
        lon < 113.8 ||
        lon > 114.46
      ) {
        return false;
      }
      const props = feat.properties || {};
      const hay = `${props.name || ''} ${props.street || ''} ${props.district || ''}`;
      if (hasCjk && qNorm.length >= 2) {
        if (!normalizeSearchKey(hay).includes(qNorm)) {
          return false;
        }
      }
      return Boolean(props.name || props.street);
    })
    .map((feat, idx) => {
      const [lon, lat] = feat.geometry.coordinates;
      const props = feat.properties || {};
      const primaryName = String(props.name || props.street || cleanQuery).trim();
      const addrBits = [
        props.district || props.county || '',
        props.street || '',
        props.housenumber || ''
      ].filter(Boolean);
      return {
        name: primaryName,
        aliases: [],
        displayName: addrBits.join(' · ') || primaryName,
        district: props.district || props.county || '',
        tag: props.osm_key === 'amenity' || props.osm_key === 'shop' ? '商戶地標' : '地圖地標',
        lat: Number(lat),
        lon: Number(lon),
        source: 'photon',
        basePriority: Math.max(12, 46 - idx * 5)
      };
    });
}

/**
 * 多引擎香港智能地點、街道、門牌、俗稱及停車場搜尋
 * 同步整合：
 * 1. 直接貼上座標或 Google Maps 連結（自動提取 WGS-84 經緯度）
 * 2. 香港車主熱門食街／市集俗稱庫（如「東大街」→ 筲箕灣東大街、「女人街」、「波鞋街」、「花墟」）
 * 3. 本機精準多期／多入口車場庫 + 政府即時車場庫 + 地政總署 717 登記場 + 環保署 EV 充電站 + 全港 1,100+ 路邊咪錶街道索引
 * 4. 香港地政總署官方 GeoInfo Map API (map.gov.hk，HK1980 Grid → WGS-84 亞米級轉換)
 * 5. 香港政府資訊科技總監辦公室 ALS 地址查詢 API (als.gov.hk，精準門牌大廈)
 * 6. OpenStreetMap Nominatim + Photon 雙模糊地標搜尋引擎（加入中文連續詞組過濾，徹底杜絕拆單字亂配）
 */
export async function searchHongKongLocations(
  query,
  { localCarparks = [] } = {}
) {
  const cleanQuery = String(query || '').trim();
  if (!cleanQuery) return [];

  const qLower = cleanQuery.toLowerCase();
  const qNorm = normalizeSearchKey(cleanQuery);
  if (!qNorm) return [];

  // 0. 支援直接貼上經緯度座標或 Google Maps 連結（例如 "22.2777, 114.2301" 或 ".../@22.281,114.185,17z" 或 "!3d22.281!4d114.185"）
  const coordMatch =
    cleanQuery.match(/^\s*(22\.\d{3,8})\s*[,，\s]\s*(11[34]\.\d{3,8})\s*$/) ||
    cleanQuery.match(/!3d(22\.\d{3,8})!4d(11[34]\.\d{3,8})/) ||
    cleanQuery.match(/@(22\.\d{3,8}),(11[34]\.\d{3,8})/) ||
    cleanQuery.match(/[?&](?:q|query|ll|destination)=(22\.\d{3,8}),(11[34]\.\d{3,8})/);
  if (coordMatch) {
    const lat = Number(coordMatch[1]);
    const lon = Number(coordMatch[2]);
    return [
      {
        name: `座標定位 (${lat.toFixed(4)}, ${lon.toFixed(4)})`,
        displayName: '已自動解析經緯度／地圖連結座標',
        district: '自訂座標',
        tag: '經緯度',
        lat,
        lon
      }
    ];
  }

  // 1. 若用戶搜尋「港島」/「港島區」/「香港島」，直接返回港島 8 大核心泊車分區供點選
  if (
    ['港島', '港島區', '香港島', 'hk island', 'hong kong island'].includes(qLower)
  ) {
    return HK_ISLAND_HUB_CANDIDATES.slice(0, 8);
  }

  // 快取命中檢查（令即時打字預覽與按「搜尋」零延遲銜接）
  const cacheKey = qNorm;
  const cached = locationSearchCache.get(cacheKey);
  if (cached && Date.now() - cached.at < LOCATION_CACHE_TTL_MS) {
    return cached.results;
  }

  const candidates = [];

  // 2A. 配對香港俗稱／熱門食街／市集速查字典
  for (const spot of HK_COLLOQUIAL_PLACES) {
    const spotNameNorm = normalizeSearchKey(spot.name);
    const spotAliases = (spot.aliases || []).map(normalizeSearchKey);
    if (
      spotNameNorm.includes(qNorm) ||
      spotAliases.some((a) => a === qNorm || (qNorm.length >= 2 && a.includes(qNorm)))
    ) {
      candidates.push({
        name: spot.name,
        aliases: spot.aliases,
        displayName: spot.displayName,
        district: spot.district,
        tag: spot.tag || '熱門街區',
        lat: spot.lat,
        lon: spot.lon,
        source: 'colloquial',
        basePriority: 195
      });
    }
  }

  // 2B. 配對本機精細拆分之多期／南北／港島／酒店／醫院獨立車場（保留實測車道閘口座標優勢）
  const allCurated = [
    ...CURATED_HK_HOTEL_CARPARKS,
    ...CURATED_HK_ISLAND_CARPARKS,
    ...MTR_STATION_CARPARKS,
    ...CURATED_HK_MALL_CARPARKS,
    ...CURATED_HK_EXTRA_CARPARKS
  ];

  const curatedMatches = allCurated.filter((item) => {
    const nameNorm = normalizeSearchKey(item.name);
    if (nameNorm.includes(qNorm)) return true;
    return (item.aliases || []).some((a) => {
      const aNorm = normalizeSearchKey(a);
      return aNorm === qNorm || (qNorm.length >= 2 && aNorm.includes(qNorm));
    });
  });

  for (const m of curatedMatches) {
    const isExactPhaseOrPark =
      normalizeSearchKey(m.name) === qNorm ||
      normalizeSearchKey(m.name.replace(/停車場$/, '')) === qNorm ||
      (m.aliases || []).some((a) => normalizeSearchKey(a) === qNorm);

    candidates.push({
      name: m.name,
      aliases: m.aliases || [],
      displayName: m.displayAddress || '',
      district: m.district || '',
      tag: '停車場',
      lat: m.latitude,
      lon: m.longitude,
      source: 'curated',
      basePriority: isExactPhaseOrPark ? 220 : 145
    });
  }

  // 若明確直指唯一特定期數／酒店／獨立車場（例如「奧海城一期」、「圓方南」、「半島酒店」），零延遲直接返回該車道入口
  if (
    curatedMatches.length === 1 &&
    candidates.filter((c) => c.source === 'colloquial').length === 0
  ) {
    const only = curatedMatches[0];
    const onlyCoreNorm = normalizeSearchKey(only.name.replace(/停車場$/, ''));
    const hasSpecificPhaseOrSuffix =
      /停車場|[一二三四五12345]期|北|南|酒店|醫院|機場|碼頭|站/.test(cleanQuery) ||
      only.splitFromGovMatch ||
      only.parkId.startsWith('hotel-');

    if (
      hasSpecificPhaseOrSuffix &&
      (onlyCoreNorm === qNorm ||
        normalizeSearchKey(only.name) === qNorm ||
        (only.aliases || []).some((a) => normalizeSearchKey(a) === qNorm))
    ) {
      const directResult = [
        {
          name: only.name,
          displayName: only.displayAddress,
          district: only.district || '',
          tag: '停車場',
          lat: only.latitude,
          lon: only.longitude
        }
      ];
      locationSearchCache.set(cacheKey, { at: Date.now(), results: directResult });
      return directResult;
    }
  }

  // 2C. 配對政府即時車場庫（如「西九龍政府合署」、「筲箕灣停車場」、「天星碼頭」）及全港路邊咪錶街道
  const parkPool =
    Array.isArray(localCarparks) && localCarparks.length > 0
      ? localCarparks
      : Array.isArray(cachedInfoList)
        ? cachedInfoList.map((info) => ({
            name: info.name || '',
            displayAddress: info.displayAddress || '',
            district: info.district || '',
            latitude: Number(info.latitude),
            longitude: Number(info.longitude),
            isCuratedSupplement: false
          }))
        : [];

  for (const p of parkPool) {
    if (p.isStreetMeter || p.isToiletPoi) continue;
    if (p.isCuratedSupplement && !p.isLandsdRegistry && !p.isEpdEvSite) continue;
    if (!Number.isFinite(p.latitude) || !Number.isFinite(p.longitude)) continue;
    const pNameNorm = normalizeSearchKey(p.name);
    const pAddrNorm = normalizeSearchKey(p.displayAddress);
    const aliasHit =
      Array.isArray(p.aliases) &&
      p.aliases.some((a) => normalizeSearchKey(a).includes(qNorm));
    if (
      pNameNorm.includes(qNorm) ||
      aliasHit ||
      (qNorm.length >= 3 && pAddrNorm.includes(qNorm))
    ) {
      const isSecondaryPoi = Boolean(p.isLandsdRegistry || p.isEpdEvSite);
      candidates.push({
        name: p.name,
        aliases: p.aliases || [],
        displayName:
          p.displayAddress ||
          p.district ||
          (p.isEpdEvSite ? '公眾電動車充電車場' : '政府即時空位停車場'),
        district: p.district || '',
        tag: p.isEpdEvSite ? 'EV充電場' : p.isLandsdRegistry ? '登記車場' : '即時車場',
        lat: p.latitude,
        lon: p.longitude,
        source: isSecondaryPoi ? 'local_registry' : 'gov_carpark',
        basePriority: isSecondaryPoi
          ? pNameNorm.includes(qNorm) || aliasHit
            ? 122
            : 80
          : pNameNorm.includes(qNorm)
            ? 150
            : 95
      });
    }
  }

  const meterMatches = searchLoadedMeterStreets(cleanQuery);
  for (const ms of meterMatches) {
    candidates.push({
      ...ms,
      aliases: [ms.name],
      source: 'meter_street',
      basePriority: 140
    });
  }

  // 3. 並行查詢香港地政總署 GeoInfo Map + 政府 ALS 地址庫 + OSM Nominatim + Photon 模糊商戶地標
  const [landsSettled, alsSettled, nomSettled, photonSettled] = await Promise.allSettled([
    queryLandsDeptLocations(cleanQuery),
    queryOgdcAlsLocations(cleanQuery),
    queryNominatimLocations(cleanQuery),
    queryPhotonLocations(cleanQuery)
  ]);

  if (landsSettled.status === 'fulfilled') {
    candidates.push(...landsSettled.value);
  }
  if (alsSettled.status === 'fulfilled') {
    candidates.push(...alsSettled.value);
  }
  if (nomSettled.status === 'fulfilled') {
    candidates.push(...nomSettled.value);
  }
  if (photonSettled.status === 'fulfilled') {
    candidates.push(...photonSettled.value);
  }

  // 4. 相關度評分、排序及空間同名去重
  const scored = candidates
    .map((c) => ({
      ...c,
      _score: scoreLocationCandidate(c, cleanQuery, qNorm)
    }))
    .filter((c) => c._score > 0)
    .sort((a, b) => b._score - a._score);

  const hasDigits = /\d/.test(cleanQuery);
  const deduped = [];
  for (const cand of scored) {
    const candNameNorm = normalizeSearchKey(cand.name);
    const candAliasHit = (cand.aliases || []).some((a) =>
      normalizeSearchKey(a).includes(qNorm)
    );
    const candCore = normalizeSearchKey(cand.name.replace(/停車場|（.*?）|\(.*?\)/g, ''));

    const isDup = deduped.some((ex) => {
      const distKm = calculateHaversineKm(cand.lat, cand.lon, ex.lat, ex.lon);
      const exCore = normalizeSearchKey(ex.name.replace(/停車場|（.*?）|\(.*?\)/g, ''));

      // 若已有精準命中街道本體（例如「筲箕灣東大街」），過濾同一條街 480m 內僅因地址包含該街名而附帶出現嘅零散單幢住宅／小商戶（保留停車場）
      if (
        !hasDigits &&
        cand.source === 'landsd' &&
        cand.tag !== '停車場' &&
        !candNameNorm.includes(qNorm) &&
        !candAliasHit &&
        ex._score >= 900 &&
        distKm <= 0.48
      ) {
        return true;
      }

      // 保留已精準校正車道閘口嘅 curated 多期車場（如奧海城一／二／三期、圓方北／南），吸收 350m 內同名商場中心點
      if (
        ex.source === 'curated' &&
        cand.source !== 'curated' &&
        distKm <= 0.35 &&
        candCore &&
        exCore &&
        (exCore.includes(candCore) || candCore.includes(exCore))
      ) {
        return true;
      }

      // 同一街道／地標 220m 內同名（如俗稱庫「筲箕灣東大街」、咪錶街段「筲箕灣東大街」與地政總署「筲箕灣東大街」）合併為最高分一項
      if (
        distKm <= 0.22 &&
        candCore &&
        exCore &&
        (candCore === exCore ||
          (candCore.length >= 3 && exCore.length >= 3 && (exCore.includes(candCore) || candCore.includes(exCore))))
      ) {
        // 但切勿合併不同期數／南北翼（例如一期 vs 二期、北 vs 南、一座 vs 二座）
        const phaseRegex = /([一二三四五六123456]期|[一二三123]座|北|南|東翼|西翼)/;
        const candPhase = cand.name.match(phaseRegex)?.[0] || '';
        const exPhase = ex.name.match(phaseRegex)?.[0] || '';
        if (candPhase && exPhase && candPhase !== exPhase) {
          return false;
        }
        return true;
      }

      return false;
    });

    if (!isDup) {
      deduped.push(cand);
    }
    if (deduped.length >= 7) break;
  }

  const finalResults = deduped.map(({ name, displayName, district, tag, lat, lon }) => ({
    name,
    displayName,
    district: district || '',
    tag: tag || '',
    lat,
    lon
  }));

  if (finalResults.length > 0) {
    locationSearchCache.set(cacheKey, { at: Date.now(), results: finalResults });
  }

  return finalResults;
}
