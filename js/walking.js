/**
 * 香港行人步程精準計算模組 (js/walking.js)
 *
 * 解決痛點：
 * 單純用直線 Haversine 距離 × 13 分鐘（如 JCCAC 至長沙灣政府合署直線 613m → 誤算為 8 分鐘）
 * 忽略咗香港密集街區轉彎、橫過主幹道天橋/隧道（如大埔道）、斜路及交通燈等候時間（Google Maps 實測約 880-920m / 12 分鐘）。
 *
 * 雙層精準機制（$0 免 API Key）：
 * 1. 即時本地估算（無網絡延遲後備）：採用香港市區街網繞行係數 (Circuity Factor ≈ 1.40) + 市區含燈位有效步速 (~4.35 km/h = 13.8 min/km)。
 * 2. 實測行人路網矩陣（OSRM OpenStreetMap Footpath Profile）：背景批次拉取真實行人天橋、斑馬線與行人路網距離及時間，自動無縫更新卡片。
 */

const OSM_FOOT_TABLE_BASE =
  'https://routing.openstreetmap.de/routed-foot/table/v1/foot';

// 香港市區行人有效步速（含多層車場出地面、深水埗/旺角密集紅綠燈等候、過大埔道天橋/隧道及微斜，對齊 Google Maps 香港實測步程：約 3.9 km/h ≈ 15.5 分鐘/實際路網公里）
const HK_URBAN_PACE_MIN_PER_ACTUAL_KM = 15.5;

// 香港密集格狀街網平均繞行係數（直線 → 實際街道距離）
export const HK_URBAN_DETOUR_FACTOR = 1.32;

// 快取每個目的地座標對應各 parkId 嘅真實行人路網結果：{ walkDistKm, walkMinutes, isExactRoute: true }
const walkingRouteCache = new Map();

function makeCacheKey(destLat, destLon, parkId) {
  return `${Number(destLat).toFixed(4)},${Number(destLon).toFixed(4)}|${parkId}`;
}

/**
 * 本地香港市區步程估算（喺路網 API 返回前或離線時即時使用）
 */
export function estimateUrbanWalkingFromStraightKm(straightDistKm) {
  const d = Math.max(0, Number(straightDistKm) || 0);

  // 80米內屬於目的地直達本場或緊貼建築，繞行極少
  if (d <= 0.08) {
    const walkDistKm = d * 1.12;
    return {
      walkDistKm,
      walkMinutes: Math.max(1, Math.round(walkDistKm * HK_URBAN_PACE_MIN_PER_ACTUAL_KM)),
      isExactRoute: false
    };
  }

  // 80米至 250米過馬路過街口過渡區（1.25 -> 1.40 平滑過渡）
  const detour =
    d < 0.25 ? 1.22 + ((d - 0.08) / 0.17) * (HK_URBAN_DETOUR_FACTOR - 1.22) : HK_URBAN_DETOUR_FACTOR;

  const walkDistKm = d * detour;
  const walkMinutes = Math.max(
    1,
    Math.round(walkDistKm * HK_URBAN_PACE_MIN_PER_ACTUAL_KM)
  );

  return {
    walkDistKm,
    walkMinutes,
    isExactRoute: false
  };
}

export function getCachedWalkingRoute(destLat, destLon, parkId) {
  return walkingRouteCache.get(makeCacheKey(destLat, destLon, parkId)) || null;
}

/**
 * 向 OpenStreetMap 行人專用路由伺服器 (routed-foot) 批次查詢目的地至附近車場嘅真實行人路網距離與時間
 */
export async function fetchBatchWalkingRoutes(destLat, destLon, parks, maxBatch = 25) {
  if (!Array.isArray(parks) || parks.length === 0) return false;

  const missing = parks
    .filter((p) => !getCachedWalkingRoute(destLat, destLon, p.parkId))
    .slice(0, maxBatch);

  if (missing.length === 0) return false;

  // OSRM table API 坐標次序為 lon,lat；index 0 為目的地，1..N 為各停車場
  const coordsList = [
    `${Number(destLon).toFixed(6)},${Number(destLat).toFixed(6)}`,
    ...missing.map(
      (p) => `${Number(p.longitude).toFixed(6)},${Number(p.latitude).toFixed(6)}`
    )
  ];

  // 同時查 sources=0 (目的地->車場) 及 destinations=0 (車場->目的地)，行人雙向基本相同，取 destinations=0 代表泊車後行去目的地！
  const url = `${OSM_FOOT_TABLE_BASE}/${coordsList.join(
    ';'
  )}?destinations=0&annotations=distance,duration`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 7000);

  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) return false;

    const data = await res.json();
    if (data?.code !== 'Ok' || !Array.isArray(data.distances) || !Array.isArray(data.durations)) {
      return false;
    }

    let updatedAny = false;
    // data.distances 係 [[0], [d1], [d2], ...]，其中 index i+1 係第 i 個車場行去 index 0 (目的地) 嘅真實米數
    for (let i = 0; i < missing.length; i += 1) {
      const park = missing[i];
      const distMeters = data.distances[i + 1]?.[0];
      const durSeconds = data.durations[i + 1]?.[0];

      if (
        typeof distMeters === 'number' &&
        Number.isFinite(distMeters) &&
        distMeters >= 0
      ) {
        const walkDistKm = distMeters / 1000;
        const osrmRawMins =
          typeof durSeconds === 'number' && Number.isFinite(durSeconds)
            ? durSeconds / 60
            : 0;
        // OSRM 預設純平路無紅綠燈步速較快 (5km/h)，結合香港市區燈位/天橋步速校正 (13.5 min/km)，若路網含樓梯斜坡令 osrmRawMins 更長則取較長者
        const calibratedMins = Math.max(
          1,
          Math.round(Math.max(osrmRawMins, walkDistKm * HK_URBAN_PACE_MIN_PER_ACTUAL_KM))
        );

        walkingRouteCache.set(makeCacheKey(destLat, destLon, park.parkId), {
          walkDistKm,
          walkMinutes: calibratedMins,
          isExactRoute: true
        });
        updatedAny = true;
      }
    }

    return updatedAny;
  } catch (err) {
    console.warn('OSM 行人路網查詢略過，維持香港街網估算值:', err?.message || err);
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 產生由停車場步行往目的地嘅 Google Maps 行人導航連結（方便預覽天橋/街景步程）
 */
export function buildGoogleWalkingUrl(parkLat, parkLon, destLat, destLon) {
  return `https://www.google.com/maps/dir/?api=1&origin=${parkLat},${parkLon}&destination=${destLat},${destLon}&travelmode=walking`;
}
