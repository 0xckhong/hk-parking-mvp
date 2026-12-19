/**
 * Phase 3 正式版：香港運輸署「資料一線通」全港新式路邊咪錶即時空位模組 (js/meters.js)
 *
 * 官方免 API Key 開放數據源：
 * 1. 全港路邊咪錶分佈及 WGS-84 經緯度靜態表 (CSV)：
 *    https://resource.data.one.gov.hk/td/psiparkingspaces/spaceinfo/parkingspaces.csv
 * 2. 新式咪錶毫米波雷達即時佔用狀態 (CSV，每分鐘更新，`V` = Vacant 空置 / `O` = Occupied 已佔用)：
 *    https://resource.data.one.gov.hk/td/psiparkingspaces/occupancystatus/occupancystatus.csv
 *
 * 核心技術特點：
 * - 靜態錶位空間索引於整個 Session 只下載並解析一次（自動處理雙引號逗號及前置 Metadata 行，僅保留私家車可用錶位）。
 * - 即時雷達佔用 CSV 支援 60 秒新鮮度快取及隨頂部「刷新」按鈕強制重拉。
 * - 按「街道 + 路段」智能聚合成路邊咪錶群組卡片，並自動將導航座標鎖定至「離目的地最近嘅空置錶柱」！
 */

import { calculateHaversineKm } from './scoring.js';

export const HK_STREET_METER_ENDPOINTS = {
  spaceInfoCsv:
    'https://resource.data.one.gov.hk/td/psiparkingspaces/spaceinfo/parkingspaces.csv',
  realTimeOccupancyCsv:
    'https://resource.data.one.gov.hk/td/psiparkingspaces/occupancystatus/occupancystatus.csv'
};

let cachedStaticClusters = null;
let staticClustersPromise = null;

let cachedOccupancyMap = null;
let cachedOccupancyAtMs = 0;
const OCCUPANCY_TTL_MS = 60 * 1000;

/**
 * 與後端 Python `scripts/collect_vacancy.py` 100% 位元級一致之 FNV-1a 32-bit 路段群組 ID
 */
export function buildMeterClusterId(district, street, sectionOrSub) {
  const raw = `${String(district || '').trim()}|${String(street || '').trim()}|${String(sectionOrSub || '').trim()}`;
  let h = 2166136261;
  for (const ch of raw) {
    h ^= ch.codePointAt(0);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return `meter-${h.toString(16).padStart(8, '0')}`;
}

const OPERATING_PERIOD_MAP = {
  D: '每日 08:00–24:00（假期 10:00–22:00）',
  A: '一至六 08:00–24:00（周日及假期免入錶）',
  B: '一至六 08:00–20:00（周日及假期免入錶）',
  C: '每日 08:00–20:00',
  E: '每日 10:00–22:00',
  F: '每日 07:00–24:00',
  H: '24小時營運收費'
};

/**
 * 支援 RFC-4180 雙引號轉義嘅輕量 CSV 單行分割器
 */
function splitCsvLine(line) {
  const cols = [];
  let cur = '';
  let inQuotes = false;
  const len = line.length;

  for (let i = 0; i < len; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      cols.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  cols.push(cur.trim());
  return cols;
}

async function fetchTextWithTimeout(url, timeoutMs = 25000, retries = 2) {
  let lastErr = null;
  for (let attempt = 1; attempt <= retries; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, { signal: controller.signal });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      return await res.text();
    } catch (err) {
      lastErr = err;
      if (attempt < retries) {
        await new Promise((resolve) => setTimeout(resolve, 600 * attempt));
      }
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr || new Error('拉取咪錶數據失敗');
}

/**
 * 解析全港路邊咪錶靜態空間表 (parkingspaces.csv)
 * 只保留私家車可停泊之錶位 (VehicleType = 'A' 所有車輛 / 'P' 私家車)
 */
export function parseMeterSpaceInfoCsv(csvText) {
  if (!csvText || typeof csvText !== 'string') return [];

  const cleanText = csvText.replace(/^\uFEFF/, '');
  const lines = cleanText.split(/\r?\n/);

  let headerIdx = -1;
  let colMap = {};

  // 自動尋找包含 ParkingSpaceId 與 Latitude 嘅標題行（跳過可能存在嘅前置描述行）
  for (let i = 0; i < Math.min(15, lines.length); i += 1) {
    if (/parkingspaceid/i.test(lines[i]) && /latitude/i.test(lines[i])) {
      headerIdx = i;
      const headers = splitCsvLine(lines[i]);
      headers.forEach((h, idx) => {
        colMap[h.replace(/^\uFEFF/, '').trim().toLowerCase()] = idx;
      });
      break;
    }
  }

  if (headerIdx === -1) return [];

  const idxSpaceId = colMap.parkingspaceid;
  const idxPoleId = colMap.poleid;
  const idxDistrictTc = colMap.district_tc ?? colMap.district;
  const idxSubDistrictTc = colMap.subdistrict_tc ?? colMap.subdistrict;
  const idxStreetTc = colMap.street_tc ?? colMap.street;
  const idxSectionTc = colMap.sectionofstreet_tc ?? colMap.sectionofstreet;
  const idxLat = colMap.latitude;
  const idxLon = colMap.longitude;
  const idxVeh = colMap.vehicletype;
  const idxLpp = colMap.longestparkingperiod ?? colMap.lpp;
  const idxOp = colMap.operatingperiod;
  const idxTimeUnit = colMap.timeunit;
  const idxPayUnit = colMap.paymentunit;

  const spaces = [];
  for (let i = headerIdx + 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line || line.length < 10) continue;

    const cols = splitCsvLine(line);
    const spaceId = cols[idxSpaceId] || '';
    if (!spaceId) continue;

    // 過濾貨車(G)、旅遊巴(C/B)、電單車(M) 專用錶位，只保留私家車可泊錶位 (A / P)
    const vehType = (cols[idxVeh] || 'A').toUpperCase();
    if (vehType && vehType !== 'A' && vehType !== 'P') {
      continue;
    }

    const lat = Number(cols[idxLat]);
    const lon = Number(cols[idxLon]);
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

    spaces.push({
      spaceId,
      poleId: cols[idxPoleId] || '',
      district: cols[idxDistrictTc] || '',
      subDistrict: cols[idxSubDistrictTc] || '',
      street: cols[idxStreetTc] || '路邊咪錶',
      section: cols[idxSectionTc] || '',
      lat,
      lon,
      lppMinutes: Number(cols[idxLpp]) || null,
      operatingCode: (cols[idxOp] || '').toUpperCase(),
      timeUnitMins: Number(cols[idxTimeUnit]) || 15,
      paymentUnitHkd: Number(cols[idxPayUnit]) || 2
    });
  }

  return spaces;
}

/**
 * 解析運輸署新式咪錶毫米波雷達即時佔用 CSV
 * 欄位：ParkingSpaceId, ParkingMeterStatus ('O'=運作中 / 'NA'=暫停), OccupancyStatus ('V'=空置 / 'O'=佔用), OccupancyDateChanged
 */
export function parseMeterOccupancyCsv(csvText) {
  const map = new Map();
  if (!csvText || typeof csvText !== 'string') return map;

  const cleanText = csvText.replace(/^\uFEFF/, '');
  const lines = cleanText.split(/\r?\n/);

  let startIdx = 0;
  for (let i = 0; i < Math.min(10, lines.length); i += 1) {
    if (/parkingspaceid/i.test(lines[i])) {
      startIdx = i + 1;
      break;
    }
  }

  for (let i = startIdx; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line) continue;
    const cols = line.split(',');
    if (cols.length < 3) continue;

    const spaceId = cols[0].trim();
    if (!spaceId) continue;
    const meterStatus = cols[1].trim().toUpperCase();
    const occStatus = cols[2].trim().toUpperCase();
    const rawUpdated = (cols[3] || '').trim();

    // 運輸署規格：ParkingMeterStatus 'N' = Normal (正常運作), 'NU' = Not for Use
    // OccupancyStatus 'V' = Vacant (空置吉錶), 'O' = Occupied (已佔用)
    const isNormal = meterStatus === 'N' || (meterStatus !== 'NU' && meterStatus !== 'NA' && meterStatus !== '');
    map.set(spaceId, {
      isOperating: isNormal && (occStatus === 'V' || occStatus === 'O'),
      isVacant: isNormal && occStatus === 'V',
      isOccupied: isNormal && occStatus === 'O',
      updatedAt: normalizeMeterTimestamp(rawUpdated)
    });
  }
  return map;
}

function normalizeMeterTimestamp(rawStr) {
  if (!rawStr) return null;
  // 運輸署格式常見為 "13/12/2026 10:25:12 PM" 或 "2026-12-13 22:25:12"
  const stdMatch = rawStr.match(/(\d{1,2}):(\d{2})(?::\d{2})?\s*(AM|PM)?/i);
  if (!stdMatch) return null;
  let hh = Number(stdMatch[1]);
  const mm = stdMatch[2];
  const ampm = (stdMatch[3] || '').toUpperCase();
  if (ampm === 'PM' && hh < 12) hh += 12;
  if (ampm === 'AM' && hh === 12) hh = 0;
  return `2026-01-01 ${String(hh).padStart(2, '0')}:${mm}:00`;
}

function buildStaticMeterClusters(spaces) {
  const clusterMap = new Map();
  for (const sp of spaces) {
    const cid = buildMeterClusterId(sp.district, sp.street, sp.section || sp.subDistrict);
    let cl = clusterMap.get(cid);
    if (!cl) {
      cl = {
        clusterId: cid,
        district: sp.district,
        subDistrict: sp.subDistrict,
        street: sp.street,
        section: sp.section,
        lppMinutes: sp.lppMinutes,
        operatingCode: sp.operatingCode,
        timeUnitMins: sp.timeUnitMins,
        paymentUnitHkd: sp.paymentUnitHkd,
        latSum: 0,
        lonSum: 0,
        spaces: []
      };
      clusterMap.set(cid, cl);
    }
    cl.latSum += sp.lat;
    cl.lonSum += sp.lon;
    cl.spaces.push(sp);
  }

  const list = [];
  for (const cl of clusterMap.values()) {
    const count = cl.spaces.length;
    list.push({
      ...cl,
      totalSpaces: count,
      centerLat: cl.latSum / count,
      centerLon: cl.lonSum / count
    });
  }
  return list;
}

async function ensureStaticMeterClustersLoaded() {
  if (cachedStaticClusters) return cachedStaticClusters;
  if (!staticClustersPromise) {
    staticClustersPromise = fetchTextWithTimeout(
      HK_STREET_METER_ENDPOINTS.spaceInfoCsv,
      28000,
      2
    )
      .then((csv) => {
        const parsedSpaces = parseMeterSpaceInfoCsv(csv);
        const clusters = buildStaticMeterClusters(parsedSpaces);
        if (clusters.length > 0) {
          cachedStaticClusters = clusters;
        }
        return clusters;
      })
      .finally(() => {
        staticClustersPromise = null;
      });
  }
  return staticClustersPromise;
}

async function ensureLiveOccupancyLoaded({ forceRefresh = false } = {}) {
  const now = Date.now();
  if (
    !forceRefresh &&
    cachedOccupancyMap &&
    now - cachedOccupancyAtMs < OCCUPANCY_TTL_MS
  ) {
    return cachedOccupancyMap;
  }

  const csv = await fetchTextWithTimeout(
    `${HK_STREET_METER_ENDPOINTS.realTimeOccupancyCsv}?t=${Math.floor(now / 30000)}`,
    18000,
    2
  );
  const parsed = parseMeterOccupancyCsv(csv);
  if (parsed.size > 0) {
    cachedOccupancyMap = parsed;
    cachedOccupancyAtMs = now;
  }
  return parsed;
}

function evaluateStreetMeterVacancy(vacantCount, activeRadarCount, totalSpaces) {
  if (activeRadarCount === 0) {
    return {
      label: '路邊咪錶（未回傳雷達）',
      score: 4,
      tone: 'gray',
      mainValue: `${totalSpaces}`,
      unitText: '錶位',
      vacancySortKey: -4,
      rawVacancy: -1,
      vacancyType: 'B'
    };
  }

  if (vacantCount === 0) {
    return {
      label: '咪錶全滿',
      score: -45,
      tone: 'red',
      mainValue: '0',
      unitText: '錶位',
      vacancySortKey: 0,
      rawVacancy: 0,
      vacancyType: 'A'
    };
  }

  if (vacantCount <= 2) {
    return {
      label: '咪錶極緊張（手快有）',
      score: 10,
      tone: 'yellow',
      mainValue: String(vacantCount),
      unitText: '吉錶',
      vacancySortKey: vacantCount,
      rawVacancy: vacantCount,
      vacancyType: 'A'
    };
  }

  if (vacantCount <= 6) {
    return {
      label: '有吉錶位',
      score: 26,
      tone: 'blue',
      mainValue: String(vacantCount),
      unitText: '吉錶',
      vacancySortKey: vacantCount,
      rawVacancy: vacantCount,
      vacancyType: 'A'
    };
  }

  return {
    label: '咪錶充裕（平泊首選）',
    score: 36,
    tone: 'green',
    mainValue: String(vacantCount),
    unitText: '吉錶',
    vacancySortKey: vacantCount,
    rawVacancy: vacantCount,
    vacancyType: 'A'
  };
}

/**
 * 載入全港 18 區所有新式路邊咪錶路段（約 1,100+ 組，覆蓋 17,000+ 雷達錶位），
 * 讓用戶無論拖動地圖到港九新界任何區域都能即時顯示錶位標記，同時在目的地附近鎖定「最近吉錶柱」座標。
 */
export async function fetchNearbyMeteredClusters(
  destLat,
  destLon,
  radiusKm,
  { enabled = true, forceRefresh = false, includeAllHk = true } = {}
) {
  if (!enabled) return [];

  const [staticClusters, occMap] = await Promise.all([
    ensureStaticMeterClustersLoaded(),
    ensureLiveOccupancyLoaded({ forceRefresh }).catch(() => cachedOccupancyMap || new Map())
  ]);

  if (!Array.isArray(staticClusters) || staticClusters.length === 0) return [];

  const hasValidDest = Number.isFinite(destLat) && Number.isFinite(destLon);
  const searchRadiusKm = Math.min(Math.max(Number(radiusKm) || 1.0, 0.6), 3.5);
  const nearLatDelta = 3.8 / 110.5;
  const nearLonDelta = 3.8 / 102.0;

  const clusters = [];

  for (const grp of staticClusters) {
    const isNearDest =
      hasValidDest &&
      Math.abs(grp.centerLat - destLat) <= nearLatDelta &&
      Math.abs(grp.centerLon - destLon) <= nearLonDelta;

    if (!includeAllHk && !isNearDest) {
      continue;
    }

    let activeRadarCount = 0;
    let vacantCount = 0;
    let nearestVacant = null;
    let nearestAny = null;
    let firstVacant = null;
    let latestUpdate = null;

    for (const sp of grp.spaces) {
      let dKm = null;
      if (isNearDest) {
        dKm = calculateHaversineKm(destLat, destLon, sp.lat, sp.lon);
        if (!nearestAny || dKm < nearestAny.dKm) {
          nearestAny = { lat: sp.lat, lon: sp.lon, poleId: sp.poleId, dKm };
        }
      }

      const occ = occMap.get(sp.spaceId);
      if (occ && occ.isOperating) {
        activeRadarCount += 1;
        if (occ.updatedAt) latestUpdate = occ.updatedAt;
        if (occ.isVacant) {
          vacantCount += 1;
          if (!firstVacant) {
            firstVacant = {
              lat: sp.lat,
              lon: sp.lon,
              poleId: sp.poleId,
              spaceId: sp.spaceId
            };
          }
          if (isNearDest && (!nearestVacant || dKm < nearestVacant.dKm)) {
            nearestVacant = {
              lat: sp.lat,
              lon: sp.lon,
              poleId: sp.poleId,
              spaceId: sp.spaceId,
              dKm
            };
          }
        }
      }
    }

    const targetNav = isNearDest
      ? nearestVacant ||
        nearestAny || {
          lat: grp.centerLat,
          lon: grp.centerLon,
          poleId: '',
          dKm: calculateHaversineKm(destLat, destLon, grp.centerLat, grp.centerLon)
        }
      : firstVacant || {
          lat: grp.centerLat,
          lon: grp.centerLon,
          poleId: grp.spaces[0]?.poleId || ''
        };

    if (!includeAllHk && typeof targetNav.dKm === 'number' && targetNav.dKm > searchRadiusKm) {
      continue;
    }

    const hourlyEquivalent = Math.round((60 / grp.timeUnitMins) * grp.paymentUnitHkd);
    const maxHoursText = grp.lppMinutes
      ? grp.lppMinutes >= 60
        ? `最長泊 ${grp.lppMinutes / 60} 小時`
        : `最長泊 ${grp.lppMinutes} 分鐘`
      : '新式路邊咪錶';

    const opHoursText =
      OPERATING_PERIOD_MAP[grp.operatingCode] || '08:00–24:00（入錶易支援遙距續錶）';

    const sectionClean = grp.section && grp.section !== grp.street ? grp.section : '';
    const cardName = sectionClean
      ? `${grp.street}咪錶（${sectionClean}）`
      : `${grp.street}路邊咪錶${grp.subDistrict ? `（${grp.subDistrict}）` : ''}`;

    const nearestHint = targetNav.poleId && vacantCount > 0
      ? `｜吉錶柱 #${targetNav.poleId}`
      : '';

    const vacancyEval = evaluateStreetMeterVacancy(
      vacantCount,
      activeRadarCount,
      grp.totalSpaces
    );

    clusters.push({
      parkId: grp.clusterId,
      isStreetMeter: true,
      name: cardName,
      aliases: [grp.street, grp.section].filter(Boolean),
      displayAddress: `${grp.district ? `${grp.district}` : ''}${grp.subDistrict ? ` · ${grp.subDistrict}` : ''} · ${grp.street}${sectionClean ? `（${sectionClean}）` : ''}（共 ${grp.totalSpaces} 個新式雷達錶位${nearestHint}）`,
      district: grp.district || '路邊咪錶',
      latitude: targetNav.lat,
      longitude: targetNav.lon,
      openingStatus: 'OPEN',
      openingHoursText: opHoursText,
      heightLimit: null,
      isOpenAirHeight: true,
      totalSpaces: grp.totalSpaces,
      lastUpdate: latestUpdate,
      meterHourlyHkd: hourlyEquivalent,
      meterOperatingCode: grp.operatingCode,
      hourlyRateText: `路邊咪錶 $${grp.paymentUnitHkd} / ${grp.timeUnitMins}分鐘（折合 $${hourlyEquivalent}/hr）｜${maxHoursText}`,
      privilegeText: '支援「入錶易 HKeMeter」App 八達通／轉數快／信用卡繳費及遙距續錶；夜間或指定公眾假期收費時段外免費泊車',
      extraDetails: {
        nature: '運輸署新式路邊咪錶',
        carparkType: 'on-street-meter',
        totalSpaces: grp.totalSpaces,
        paymentText: '入錶易 App · 八達通 · Visa/Master · 轉數快 FPS'
      },
      vacancyEval
    });
  }

  return clusters;
}

/**
 * 供地點搜尋引擎即時檢索已載入記憶體嘅全港路邊咪錶街道（非阻塞同步查詢）
 */
export function searchLoadedMeterStreets(query) {
  if (!Array.isArray(cachedStaticClusters) || cachedStaticClusters.length === 0) {
    return [];
  }
  const clean = String(query || '').trim().toLowerCase();
  if (clean.length < 2) return [];

  const streetGroups = new Map();
  for (const grp of cachedStaticClusters) {
    const street = String(grp.street || '').trim();
    if (!street || street === '路邊咪錶') continue;
    const hay = `${grp.district || ''} ${grp.subDistrict || ''} ${street} ${grp.section || ''}`.toLowerCase();
    if (!hay.includes(clean)) continue;

    const key = `${grp.district || ''}|${street}`;
    let agg = streetGroups.get(key);
    if (!agg) {
      agg = {
        district: grp.district || '',
        subDistrict: grp.subDistrict || '',
        street,
        totalSpaces: 0,
        latWeight: 0,
        lonWeight: 0
      };
      streetGroups.set(key, agg);
    }
    agg.totalSpaces += grp.totalSpaces;
    agg.latWeight += grp.centerLat * grp.totalSpaces;
    agg.lonWeight += grp.centerLon * grp.totalSpaces;
  }

  const matches = [];
  for (const agg of streetGroups.values()) {
    if (agg.totalSpaces <= 0) continue;
    matches.push({
      name: agg.street,
      displayName: `${agg.district}${agg.subDistrict ? ` · ${agg.subDistrict}` : ''}（設 ${agg.totalSpaces} 個新式路邊咪錶位）`,
      district: agg.district,
      tag: '咪錶路段',
      totalSpaces: agg.totalSpaces,
      lat: agg.latWeight / agg.totalSpaces,
      lon: agg.lonWeight / agg.totalSpaces
    });
  }

  matches.sort((a, b) => {
    const aExact = a.name.toLowerCase().includes(clean) ? 1 : 0;
    const bExact = b.name.toLowerCase().includes(clean) ? 1 : 0;
    if (aExact !== bExact) return bExact - aExact;
    return b.totalSpaces - a.totalSpaces;
  });

  return matches.slice(0, 4);
}
