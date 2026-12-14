/**
 * OpenStreetMap Overpass 動態香港停車場自動補漏引擎 (js/osmCarparks.js)
 *
 * 目的：
 * 政府 data.gov.hk 只收錄自願參與即時空位計劃嘅 ~590 個車場。
 * 除咗 mallData.js 已內置全港近 60 個主要商場外，當用戶搜尋任何地區（如冷門商場、商廈、工廈、醫院周邊），
 * 本模組會自動向免費免 Key 嘅 OpenStreetMap Overpass API 查詢附近有命名嘅公眾／訪客停車場，
 * 經嚴格座標與名稱去重後無縫併入列表，同樣支援「實測步程」、「⚡ 即查時租/優惠」及「雙地圖一鍵導航」！
 */

import { NOMINATIM_SEARCH_URL } from './config.js';
import { calculateHaversineKm } from './scoring.js';

const OVERPASS_ENDPOINTS = [
  'https://overpass.kumi.systems/api/interpreter',
  'https://overpass-api.de/api/interpreter'
];

// 以約 1.1km 網格快取已探索區域，避免重複請求
const queriedGridSet = new Set();
const discoveredOsmMap = new Map();

function normalizeParkCoreName(name = '') {
  return String(name)
    .toLowerCase()
    .replace(/第([一二三四五六七八九十\d]+)期/g, '$1期')
    .replace(/1期/g, '一期')
    .replace(/2期/g, '二期')
    .replace(/3期/g, '三期')
    .replace(/4期/g, '四期')
    .replace(/5期/g, '五期')
    .replace(/停車場|多層|時租|商場|car\s*park|carpark|parking|\s+|[()（）\-·.]/gi, '')
    .trim();
}

function parseOsmMaxHeight(raw = '') {
  if (!raw) return null;
  const m = String(raw).match(/(\d+(?:\.\d+)?)/);
  if (!m) return null;
  const val = Number(m[1]);
  return Number.isFinite(val) && val >= 1.4 && val <= 6.0 ? val : null;
}

/**
 * 極速通道 (~250ms)：利用 Nominatim viewbox 邊界搜尋目的地附近 1.2km 內有命名嘅「停車場」
 */
async function queryNominatimNearbyCarparks(lat, lon, timeoutMs = 5000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    // 約 ±1.2km 經緯度邊界 (left, top, right, bottom)
    const dLat = 0.011;
    const dLon = 0.012;
    const viewbox = `${(lon - dLon).toFixed(5)},${(lat + dLat).toFixed(5)},${(
      lon + dLon
    ).toFixed(5)},${(lat - dLat).toFixed(5)}`;

    const params = new URLSearchParams({
      format: 'jsonv2',
      q: '停車場',
      countrycodes: 'hk,cn',
      viewbox,
      bounded: '1',
      'accept-language': 'zh-HK,zh-TW,zh',
      limit: '15',
      addressdetails: '1'
    });

    const res = await fetch(`${NOMINATIM_SEARCH_URL}?${params.toString()}`, {
      signal: controller.signal
    });
    if (!res.ok) return [];
    const arr = await res.json();
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

async function queryOverpass(query, timeoutMs = 6500) {
  for (const endpoint of OVERPASS_ENDPOINTS) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const body = `data=${encodeURIComponent(query)}`;
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8'
        },
        body,
        signal: controller.signal
      });
      if (res.ok) {
        return await res.json();
      }
    } catch {
      // Try backup mirror
    } finally {
      clearTimeout(timer);
    }
  }
  return null;
}

/**
 * 動態發現目的地附近未被政府 API 及商場庫收錄嘅命名公眾／訪客停車場
 * @returns {Promise<Array>} 新增且不重複嘅車場物件陣列
 */
export async function discoverNearbyOsmCarparks(destLat, destLon, existingCarparks = []) {
  const lat = Number(destLat);
  const lon = Number(destLon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return [];

  const gridKey = `${lat.toFixed(2)},${lon.toFixed(2)}`;
  if (!queriedGridSet.has(gridKey)) {
    queriedGridSet.add(gridKey);

    // 1. 先跑極速 Nominatim 邊界「停車場」搜尋 (~250ms 穩定返回)
    const nomItems = await queryNominatimNearbyCarparks(lat, lon);
    for (const item of nomItems) {
      const elLat = Number(item?.lat);
      const elLon = Number(item?.lon);
      if (!Number.isFinite(elLat) || !Number.isFinite(elLon)) continue;

      const rawName = String(
        item.name || (item.display_name ? item.display_name.split(',')[0] : '')
      ).trim();
      if (!rawName || rawName.length < 2 || rawName === '停車場') continue;
      if (/單車|電單車|巴士|小巴|貨櫃/.test(rawName)) continue;

      const displayName = /停車場|泊車|car\s*park|parking/i.test(rawName)
        ? rawName
        : `${rawName}停車場`;
      const nomId = `osm-nom-${item.place_id || `${elLat.toFixed(5)}-${elLon.toFixed(5)}`}`;
      if (discoveredOsmMap.has(nomId)) continue;

      const addrObj = item.address || {};
      const district = addrObj.city_district || addrObj.suburb || addrObj.county || '';
      const roadAddr = [addrObj.road, addrObj.house_number].filter(Boolean).join('');

      discoveredOsmMap.set(nomId, {
        parkId: nomId,
        name: displayName,
        aliases: [rawName],
        displayAddress: roadAddr || item.display_name?.split(',').slice(0, 3).join(', ') || '',
        district,
        latitude: elLat,
        longitude: elLon,
        openingStatus: 'OPEN',
        openingHoursText: null,
        heightLimit: null,
        isOpenAirHeight: false,
        totalSpaces: null,
        lastUpdate: null,
        hourlyRateText: null,
        privilegeText: null,
        extraDetails: {
          carparkType: 'multi-storey',
          totalSpaces: null
        },
        isCuratedSupplement: true,
        isOsmDiscovered: true,
        vacancyEval: {
          label: '地圖收錄（無即時API）',
          score: 4,
          tone: 'gray',
          mainValue: '開放',
          unitText: '地圖場',
          vacancySortKey: -6,
          rawVacancy: -1,
          vacancyType: 'OSM'
        }
      });
    }

    // 2. 如 Nominatim 未找到額外結果，再後備嘗試輕量 Overpass 節點查詢
    const overpassQl = `[out:json][timeout:4];(node["amenity"="parking"]["name"](around:1000,${lat.toFixed(5)},${lon.toFixed(5)});way["amenity"="parking"]["name"](around:1000,${lat.toFixed(5)},${lon.toFixed(5)}););out center tags;`;

    const data = nomItems.length >= 3 ? null : await queryOverpass(overpassQl, 4500);
    const elements = Array.isArray(data?.elements) ? data.elements : [];

    for (const el of elements) {
      const tags = el?.tags || {};
      const access = String(tags.access || '').toLowerCase();
      // 過濾純私人屋苑住戶專用／員工專用不對外車場（保留 customers / public / yes / 未限制）
      if (['private', 'no', 'staff', 'residents', 'military', 'permit'].includes(access)) {
        continue;
      }

      const elLat = Number(el.lat ?? el.center?.lat);
      const elLon = Number(el.lon ?? el.center?.lon);
      if (!Number.isFinite(elLat) || !Number.isFinite(elLon)) continue;

      const rawName =
        tags['name:zh-Hant'] ||
        tags['name:zh-HK'] ||
        tags['name:zh'] ||
        tags.name ||
        '';
      const cleanName = String(rawName).trim();
      if (!cleanName || cleanName.length < 2) continue;
      // 排除單車／電單車／巴士總站專用場
      if (/單車|電單車|巴士總站|小巴|貨櫃/.test(cleanName)) continue;

      const displayName = /停車場|泊車|car\s*park|parking/i.test(cleanName)
        ? cleanName
        : `${cleanName}停車場`;

      const osmId = `osm-${el.type}-${el.id}`;
      if (discoveredOsmMap.has(osmId)) continue;

      const capNum = Number(tags.capacity);
      const totalSpaces =
        Number.isFinite(capNum) && capNum >= 5 && capNum <= 5000
          ? Math.round(capNum)
          : null;
      const heightLimit = parseOsmMaxHeight(tags.maxheight);
      const isSurface = String(tags.parking || '').toLowerCase() === 'surface';
      const openingHoursText =
        tags.opening_hours === '24/7' ? '24小時開放' : null;
      const streetAddr = [tags['addr:district'], tags['addr:street'], tags['addr:housenumber']]
        .filter(Boolean)
        .join('');

      discoveredOsmMap.set(osmId, {
        parkId: osmId,
        name: displayName,
        aliases: [cleanName],
        displayAddress: streetAddr || tags['addr:full'] || '',
        district: tags['addr:district'] || '',
        latitude: elLat,
        longitude: elLon,
        openingStatus: 'OPEN',
        openingHoursText,
        heightLimit,
        isOpenAirHeight: isSurface,
        totalSpaces,
        lastUpdate: null,
        hourlyRateText: null,
        privilegeText: null,
        extraDetails: {
          carparkType: isSurface ? 'off-street' : 'multi-storey',
          totalSpaces
        },
        isCuratedSupplement: true,
        isOsmDiscovered: true,
        vacancyEval: {
          label: '地圖收錄（無即時API）',
          score: 4,
          tone: 'gray',
          mainValue: '開放',
          unitText: totalSpaces ? `共 ${totalSpaces} 位` : '地圖場',
          vacancySortKey: -6,
          rawVacancy: -1,
          vacancyType: 'OSM'
        }
      });
    }
  }

  // 與現有政府 API + 商場庫車場進行嚴格座標及名稱去重
  const existingIds = new Set(existingCarparks.map((p) => p.parkId));
  const newlyAdded = [];

  for (const cand of discoveredOsmMap.values()) {
    if (existingIds.has(cand.parkId)) continue;

    const candCore = normalizeParkCoreName(cand.name);
    const isDuplicate = existingCarparks.some((ex) => {
      const dKm = calculateHaversineKm(
        cand.latitude,
        cand.longitude,
        ex.latitude,
        ex.longitude
      );
      // 95米內任何已收錄車場視為同一車場（避免同一大廈重複出兩張卡）
      if (dKm <= 0.095) return true;
      if (dKm <= 0.35 && candCore.length >= 2) {
        const exCore = normalizeParkCoreName(ex.name);
        if (
          exCore &&
          (exCore.includes(candCore) || candCore.includes(exCore))
        ) {
          return true;
        }
      }
      return false;
    });

    if (!isDuplicate) {
      existingIds.add(cand.parkId);
      newlyAdded.push(cand);
    }
  }

  return newlyAdded;
}
