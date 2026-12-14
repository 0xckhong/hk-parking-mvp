import {
  DATA_GOV_INFO_URL,
  TD_BASIC_INFO_URL,
  DATA_GOV_VACANCY_URL,
  NOMINATIM_SEARCH_URL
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

/**
 * 拉取並以 park_Id 合併政府「車場基本資料」、「私家車即時空位」及香港熱門商場收費優惠庫
 */
export async function fetchMergedCarparks({ forceRefreshInfo = false } = {}) {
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

  const [infoData, vacancyData, tdRemarkMap] = await Promise.all([
    infoPromise,
    vacancyPromise,
    tdBasicPromise
  ]);

  const infoResults = Array.isArray(infoData?.results) ? infoData.results : [];
  const vacancyResults = Array.isArray(vacancyData?.results) ? vacancyData.results : [];

  if (infoResults.length > 0) {
    cachedInfoList = infoResults;
  }

  // 以 park_Id 建立即時空位索引
  const vacancyMap = new Map();
  for (const item of vacancyResults) {
    if (!item?.park_Id) continue;
    const pcRecord =
      Array.isArray(item.privateCar) && item.privateCar.length > 0
        ? item.privateCar[0]
        : null;
    vacancyMap.set(String(item.park_Id), pcRecord);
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
    const openingStatus = info.opening_status || null;
    const vacancyEval = evaluatePrivateCarVacancy(openingStatus, pcRecord);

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

    merged.push({
      parkId,
      name: parkName,
      aliases: [],
      displayAddress: info.displayAddress || '',
      district: info.district || '',
      latitude: lat,
      longitude: lon,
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
      isCuratedSupplement: false,
      vacancyEval
    });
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
      const expandedRecords = splitItems.map((sub) => ({
        ...baseGov,
        parkId: `${baseGov.parkId}-${sub.splitIdSuffix || sub.parkId}`,
        predictionParkId: baseGov.parkId,
        sharedVacancyNote: sub.sharedVacancyNote || null,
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
        totalSpaces: baseGov.totalSpaces || sub.totalSpaces || null,
        extraDetails: {
          ...(baseGov.extraDetails || {}),
          totalSpaces: baseGov.totalSpaces || sub.totalSpaces || null
        },
        hourlyRateText: baseGov.hourlyRateText || sub.hourlyRateText || null,
        privilegeText: baseGov.privilegeText || sub.privilegeText || null
      }));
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
        }
        if (!matchedGovPark.totalSpaces && mall.totalSpaces) {
          matchedGovPark.totalSpaces = mall.totalSpaces;
          if (matchedGovPark.extraDetails) {
            matchedGovPark.extraDetails.totalSpaces = mall.totalSpaces;
          }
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
      merged.push({
        parkId: mall.parkId,
        name: mall.name,
        aliases: mall.aliases || [],
        mtrStation: mall.mtrStation || null,
        isMtrParkAndRide: isPnR,
        isHotelCarpark: isHotel,
        isValetOnly: isValet,
        isHospitalCarpark: isHospital,
        displayAddress: mall.displayAddress,
        district: mall.district,
        latitude: mall.latitude,
        longitude: mall.longitude,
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
                  : isMtr
                    ? '港鐵站車場（無政府API）'
                    : '商場／地標車場（無即時API）',
          score: isValet ? 3 : isPnR ? 10 : 5,
          tone: isValet ? 'teal' : isPnR ? 'teal' : 'gray',
          mainValue: isValet ? '代客' : '開放',
          unitText: isValet
            ? '禮賓部'
            : isHotel
              ? '酒店場'
              : isHospital
                ? '醫院場'
                : isPnR
                  ? '泊車轉乘'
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
                  : 'MALL'
        }
      });
    }
  }

  return {
    carparks: merged,
    govCount: merged.length - supplementedCount,
    supplementedCount,
    totalInfoCount: infoResults.length,
    totalVacancyCount: vacancyResults.length,
    syncedAt: new Date()
  };
}

/**
 * OpenStreetMap Nominatim 免費香港地點搜尋
 * 避坑修正：OSM Nominatim 將香港歸入 CN-HK（country_code="cn"），單傳 countrycodes=hk 會返回空陣列 []！
 * 因此改用 countrycodes=hk,cn 配合香港全境經緯度邊界 viewbox + bounded=1 精準鎖定香港範圍。
 */
export async function searchHongKongLocations(query) {
  const cleanQuery = String(query || '').trim();
  if (!cleanQuery) return [];

  const qLower = cleanQuery.toLowerCase();

  // 1. 若用戶搜尋「港島」/「港島區」/「香港島」，直接返回港島 8 大核心泊車分區供點選（避免 OSM 定位去郊野公園山頂導致 0 車場）
  if (
    ['港島', '港島區', '香港島', 'hk island', 'hong kong island'].includes(qLower)
  ) {
    return HK_ISLAND_HUB_CANDIDATES.slice(0, 8);
  }

  // 2. 優先檢查是否搜尋本機精細拆分嘅多期／南北／港島／酒店獨立車場（如「半島酒店」、「瑰麗」、「利園」、「會展」、「ifc」、「圓方南」等）
  const allCurated = [
    ...CURATED_HK_HOTEL_CARPARKS,
    ...CURATED_HK_ISLAND_CARPARKS,
    ...MTR_STATION_CARPARKS,
    ...CURATED_HK_MALL_CARPARKS,
    ...CURATED_HK_EXTRA_CARPARKS
  ];
  const curatedMatches = allCurated.filter((item) => {
    const nameLow = item.name.toLowerCase();
    if (nameLow.includes(qLower)) return true;
    return (item.aliases || []).some((a) => {
      const aLow = a.toLowerCase();
      return aLow === qLower || (qLower.length >= 2 && aLow.includes(qLower));
    });
  });

  if (
    curatedMatches.length === 1 &&
    (curatedMatches[0].splitFromGovMatch ||
      curatedMatches[0].parkId.startsWith('hki-') ||
      curatedMatches[0].parkId.startsWith('hotel-') ||
      curatedMatches[0].parkId.startsWith('extra-') ||
      curatedMatches[0].name.toLowerCase().includes(qLower) ||
      (curatedMatches[0].aliases || []).some((a) => a.toLowerCase() === qLower))
  ) {
    const m = curatedMatches[0];
    return [
      {
        name: m.name,
        displayName: m.displayAddress,
        lat: m.latitude,
        lon: m.longitude
      }
    ];
  }

  if (curatedMatches.length >= 2 && curatedMatches.length <= 5) {
    return curatedMatches.map((m) => ({
      name: m.name,
      displayName: m.displayAddress,
      lat: m.latitude,
      lon: m.longitude
    }));
  }

  const params = new URLSearchParams({
    format: 'jsonv2',
    q: cleanQuery,
    countrycodes: 'hk,cn',
    viewbox: '113.81,22.57,114.45,22.14',
    bounded: '1',
    'accept-language': 'zh-HK,zh-TW,zh,en',
    limit: '3',
    addressdetails: '1'
  });

  const data = await fetchJsonWithTimeout(`${NOMINATIM_SEARCH_URL}?${params.toString()}`);
  if (!Array.isArray(data)) return [];

  return data
    .filter((item) => {
      const lat = Number(item.lat);
      const lon = Number(item.lon);
      return (
        Number.isFinite(lat) &&
        Number.isFinite(lon) &&
        lat >= 22.13 &&
        lat <= 22.58 &&
        lon >= 113.8 &&
        lon <= 114.46
      );
    })
    .map((item) => {
      const primaryName =
        item.name ||
        (item.display_name ? item.display_name.split(',')[0].trim() : cleanQuery);
      return {
        name: primaryName,
        displayName: item.display_name || primaryName,
        lat: Number(item.lat),
        lon: Number(item.lon)
      };
    });
}
