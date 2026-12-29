/**
 * 香港即時搵位互動地圖搜尋與車場標示引擎 (js/mapView.js)
 *
 * 功能特點（零月費・免 API Key・純原生 WGS-84 無火星座標偏移）：
 * 1. 雙圖資一鍵切換：
 *    - 🇭🇰 港府官方繁體中文街道圖（地政總署 GeoData Store WGS-84 底圖 + 繁中路名地標圖層，最高支援 Zoom 20）
 *    - 🌙 夜視深色車機圖（CartoDB Dark Matter @2x Retina，夜間駕駛低眩光）
 * 2. 即時車位／路邊咪錶彩色膠囊標記：
 *    - 直接喺地圖標示每個車場／咪錶路段嘅即時吉位數（綠＝充足、黃＝緊張、紅＝已滿、青＝咪錶、藍＝商場/港鐵場）及首選皇冠標記
 *    - 點擊標記即開詳情氣泡（顯示吉位、限高、難泊度、步程、時租，並支援一鍵「高德路線預覽」、「Google Maps」或跳至下方卡片）
 * 3. 地圖搜尋（Map Search）雙模式：
 *    - 拖動地圖離開目前目的地後，自動浮現「🔍 在此區域搵位」按鈕（配中心準星），一鍵以地圖中心搜尋附近車場及咪錶
 *    - 支援「📍 點圖選點」模式（或直接點擊地圖空白位置彈出選點確認），隨手點任何街口／大廈即設為新目的地並自動反查香港繁中路名
 */

import {
  calculateHaversineKm,
  formatDistanceText,
  buildAmapUrl,
  buildAmapNativeUrl,
  buildGoogleMapsUrl,
  buildThePointAppUrl,
  evaluateEffectiveHourlyFee
} from './scoring.js';
import { evaluateCarparkDifficulty } from './difficultyData.js';

const MAP_OPEN_STORAGE_KEY = 'hk_parking_map_open_v1';
const MAP_STYLE_STORAGE_KEY = 'hk_parking_map_style_v2';
const MAP_TALL_STORAGE_KEY = 'hk_parking_map_tall_v1';
const MAP_LABEL_MODE_STORAGE_KEY = 'hk_parking_map_label_mode_v1';

let mapInstance = null;
let baseLayerGroup = null;
let markersLayerGroup = null;
let alertsLayerGroup = null;
let destMarker = null;
let radiusCircle = null;
let tapPreviewPopup = null;

const markerByParkId = new Map();
let renderedInteractiveTargets = [];
let lastPopupClosedAtMs = 0;

let currentMapState = {
  isOpen: true,
  isTall: loadBoolPref(MAP_TALL_STORAGE_KEY, false),
  mapStyle: loadStylePref(), // 'modern_light' | 'dark' | 'hk_official'
  labelMode: loadLabelModePref(), // 'vacancy' | 'rate'
  activeCategory: 'all',
  arrivalMode: 'now',
  arrivalSlotLabel: '',
  predictionsMap: new Map(),
  tapPickMode: false,
  destination: null,
  radiusKm: 1,
  allItems: [],
  allItemsById: new Map(),
  activeAlerts: [],
  sortBy: 'smart',
  customDifficultyMap: {},
  feeEvalContext: null,
  feeCache: new Map(),
  pendingViewportRefresh: false,
  suppressMovePrompt: false,
  onSelectDestination: null,
  onScrollToCard: null,
  onStartTimerForPark: null,
  onMarkerSelected: null
};

let reverseGeocodeReqId = 0;

function loadBoolPref(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    if (raw === '0') return false;
    if (raw === '1') return true;
  } catch {
    // Ignore storage errors
  }
  return fallback;
}

function saveBoolPref(key, val) {
  try {
    localStorage.setItem(key, val ? '1' : '0');
  } catch {
    // Ignore
  }
}

function loadStylePref() {
  try {
    const saved = localStorage.getItem(MAP_STYLE_STORAGE_KEY);
    if (saved === 'modern_light' || saved === 'dark' || saved === 'hk_official') {
      return saved;
    }
  } catch {
    // Ignore
  }
  return 'modern_light';
}

function loadLabelModePref() {
  try {
    const saved = localStorage.getItem(MAP_LABEL_MODE_STORAGE_KEY);
    if (saved === 'vacancy' || saved === 'rate') return saved;
  } catch {
    // Ignore
  }
  return 'vacancy';
}

function escapeHtml(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function radiusKmToZoom(radiusKm) {
  if (radiusKm <= 0.65) return 16;
  if (radiusKm <= 1.1) return 15;
  if (radiusKm <= 2.1) return 14;
  return 13;
}

let appliedTileStyleId = null;

function applyTileLayers(styleId) {
  if (!mapInstance || typeof window.L === 'undefined') return;
  const L = window.L;
  const resolvedStyle =
    styleId === 'dark' || styleId === 'hk_official' ? styleId : 'modern_light';

  if (!baseLayerGroup) {
    baseLayerGroup = L.layerGroup().addTo(mapInstance);
  }

  if (appliedTileStyleId !== resolvedStyle) {
    baseLayerGroup.clearLayers();
    appliedTileStyleId = resolvedStyle;

    if (resolvedStyle === 'modern_light') {
      // 現代極簡淺色底圖：Esri World Light Gray（免 Key 零水印、Apple Maps 級簡潔建築街道）+ 香港地政總署官方繁體中文地標圖層（WGS-84 零偏移）
      L.tileLayer(
        'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}',
        {
          maxNativeZoom: 16,
          maxZoom: 20,
          attribution: '&copy; Esri &copy; 香港地政總署'
        }
      ).addTo(baseLayerGroup);
      L.tileLayer(
        'https://mapapi.geodata.gov.hk/gs/api/v1.0.0/xyz/label/hk/tc/wgs84/{z}/{x}/{y}.png',
        {
          maxZoom: 20,
          opacity: 0.96
        }
      ).addTo(baseLayerGroup);
    } else if (resolvedStyle === 'dark') {
      // 真深色車機夜視圖：Esri World Dark Gray（免 Key 零水印、原生深炭灰街道）+ 反白清晰香港繁體中文地標圖層
      L.tileLayer(
        'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}',
        {
          maxNativeZoom: 16,
          maxZoom: 20,
          attribution: '&copy; Esri &copy; 香港地政總署'
        }
      ).addTo(baseLayerGroup);
      L.tileLayer(
        'https://mapapi.geodata.gov.hk/gs/api/v1.0.0/xyz/label/hk/tc/wgs84/{z}/{x}/{y}.png',
        {
          maxZoom: 20,
          opacity: 0.92,
          className: 'hk-dark-label-layer'
        }
      ).addTo(baseLayerGroup);
    } else {
      // 🇭🇰 港府官方詳細街道圖（含精細樓宇輪廓及地段標示）
      L.tileLayer(
        'https://mapapi.geodata.gov.hk/gs/api/v1.0.0/xyz/basemap/wgs84/{z}/{x}/{y}.png',
        {
          maxZoom: 20,
          attribution: '&copy; 香港地政總署 GeoData Store'
        }
      ).addTo(baseLayerGroup);
      L.tileLayer(
        'https://mapapi.geodata.gov.hk/gs/api/v1.0.0/xyz/label/hk/tc/wgs84/{z}/{x}/{y}.png',
        {
          maxZoom: 20
        }
      ).addTo(baseLayerGroup);
    }
  }

  const canvasEl = document.getElementById('parkingMapCanvas');
  if (canvasEl) {
    canvasEl.setAttribute('data-map-style', resolvedStyle);
  }
}

async function reverseGeocodeHkLabel(lat, lon) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4500);
  try {
    const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${encodeURIComponent(
      lat
    )}&lon=${encodeURIComponent(lon)}&zoom=18&accept-language=zh-HK,zh-TW`;
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { Accept: 'application/json' }
    });
    if (!res.ok) return null;
    const data = await res.json();
    const addr = data?.address || {};
    const primary =
      data?.name ||
      addr.amenity ||
      addr.building ||
      addr.mall ||
      addr.shop ||
      addr.tourism ||
      addr.leisure ||
      '';
    const road = addr.road || addr.pedestrian || addr.footway || '';
    const area =
      addr.quarter ||
      addr.neighbourhood ||
      addr.suburb ||
      addr.borough ||
      addr.city_district ||
      '';

    const cleanPrimary = String(primary).split(' ')[0].trim();
    const cleanRoad = String(road).split(' ')[0].trim();
    const cleanArea = String(area).split(' ')[0].trim();

    if (cleanPrimary && cleanRoad && cleanPrimary !== cleanRoad) {
      return `${cleanRoad}・${cleanPrimary}`;
    }
    if (cleanPrimary && cleanArea && cleanPrimary !== cleanArea) {
      return `${cleanArea}・${cleanPrimary}`;
    }
    if (cleanRoad && cleanArea) {
      return `${cleanArea}${cleanRoad}`;
    }
    return cleanPrimary || cleanRoad || cleanArea || null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function triggerMapDestinationPick(lat, lon, sourceLabel = '地圖選點') {
  if (typeof currentMapState.onSelectDestination !== 'function') return;
  const reqId = ++reverseGeocodeReqId;
  const shortFallback = `${sourceLabel} (${lat.toFixed(4)}, ${lon.toFixed(4)})`;

  // 即時切換目的地並重排附近車場／咪錶（零延遲）
  currentMapState.onSelectDestination(
    {
      label: shortFallback,
      lat,
      lon,
      source: 'map',
      isResolvedLabel: false
    },
    false
  );

  // 背景反查香港中文街名／地標名稱並靜默更新標題
  const placeName = await reverseGeocodeHkLabel(lat, lon);
  if (placeName && reqId === reverseGeocodeReqId) {
    currentMapState.onSelectDestination(
      {
        label: placeName,
        lat,
        lon,
        source: 'map',
        isResolvedLabel: true
      },
      true
    );
  }
}

function updateSearchAreaButtonVisibility() {
  const searchBtn = document.getElementById('mapSearchHereBtn');
  const crosshair = document.getElementById('mapCenterCrosshair');
  if (!mapInstance || !searchBtn || !currentMapState.destination) return;

  const center = mapInstance.getCenter();
  const movedKm = calculateHaversineKm(
    center.lat,
    center.lng,
    currentMapState.destination.lat,
    currentMapState.destination.lon
  );

  const hasOpenPopup = Boolean(mapInstance._popup);
  const showPrompt =
    !currentMapState.suppressMovePrompt && !hasOpenPopup && movedKm >= 0.12;
  searchBtn.classList.toggle('hidden', !showPrompt);
  if (crosshair) {
    crosshair.classList.toggle(
      'hidden',
      (!showPrompt && !currentMapState.tapPickMode) || hasOpenPopup
    );
  }
}

function getParkFeeEval(park) {
  if (!park) return null;
  if (park.feeEval) return park.feeEval;
  if (currentMapState.feeCache.has(park.parkId)) {
    return currentMapState.feeCache.get(park.parkId);
  }
  const ctx = currentMapState.feeEvalContext || {};
  const evaluated = evaluateEffectiveHourlyFee(park, {
    dayOfWeek: ctx.dayOfWeek ?? 1,
    hourSlot: ctx.hourSlot ?? 28,
    isScheduled: Boolean(ctx.isScheduled),
    customNote: ctx.customFeeNotes?.[park.parkId] || null,
    liveCachedFee:
      typeof ctx.getCachedFeeFn === 'function' ? ctx.getCachedFeeFn(park.parkId) : null
  });
  currentMapState.feeCache.set(park.parkId, evaluated);
  return evaluated;
}

function getParkPrediction(park) {
  if (!park || !(currentMapState.predictionsMap instanceof Map)) return null;
  const pred =
    currentMapState.predictionsMap.get(park.parkId) ||
    (park.predictionParkId ? currentMapState.predictionsMap.get(park.predictionParkId) : null);
  return pred && pred.sampleCount >= 1 ? pred : null;
}

function getVacancyToneKey(park, isTopPick) {
  if (park.isToiletPoi) {
    return typeof park.nearestMeterM === 'number' && park.nearestMeterM >= 0 && park.nearestMeterM <= 80
      ? 'green'
      : 'toilet';
  }
  if (currentMapState.activeCategory === 'motorcycle' && park.motorcycleInfo) {
    const mTone = park.motorcycleInfo.vacancyEval?.tone;
    if (mTone === 'red' || mTone === 'closed') return 'red';
    if (mTone === 'yellow' || mTone === 'amber') return 'amber';
    if (mTone === 'green' || mTone === 'teal') return 'green';
    return 'moto';
  }
  if (currentMapState.arrivalMode === 'scheduled') {
    const pred = getParkPrediction(park);
    if (pred) {
      if (pred.fullProbPct >= 75 || pred.avgVacancy === 0) return 'red';
      if (pred.fullProbPct >= 40 || pred.avgVacancy <= 5) return 'amber';
      if (isTopPick) return 'top';
      if (park.isStreetMeter) return 'meter';
      return pred.avgVacancy > 15 ? 'green' : 'blue';
    }
  }
  if (isTopPick) return 'top';
  if (park.isEpdEvSite) return 'ev';
  if (park.isLandsdRegistry) return 'gray';
  const tone = park.vacancyEval?.tone;
  if (tone === 'red' || tone === 'closed') return 'red';
  if (tone === 'yellow' || tone === 'amber') return 'amber';
  if (park.isStreetMeter && (tone === 'green' || tone === 'teal')) return 'meter';
  if (tone === 'green' || tone === 'teal') return 'green';
  if (currentMapState.activeCategory === 'ev' && park.hasEvCharging) return 'ev';
  return 'blue';
}

function formatCompactParkName(name = '') {
  const trimmed = String(name).trim();
  const idx = trimmed.search(/[（(]/);
  if (idx >= 4) {
    return trimmed.slice(0, idx).trim();
  }
  return trimmed;
}

function buildVacancyPill(park, isTopPick) {
  if (park.isToiletPoi) {
    if (typeof park.nearestMeterM === 'number' && park.nearestMeterM >= 0 && park.nearestMeterM <= 80) {
      return { text: `${park.nearestMeterM}m有錶`, pillTone: 'green' };
    }
    return { text: '公廁', pillTone: 'toilet' };
  }

  if (currentMapState.activeCategory === 'motorcycle' && park.motorcycleInfo) {
    const mv = park.motorcycleInfo.vacancyEval;
    const mRaw = mv?.rawVacancy;
    if (typeof mRaw === 'number' && mRaw >= 0 && mv?.vacancyType === 'A') {
      return mRaw === 0
        ? { text: '骨位滿', pillTone: 'red' }
        : { text: `${mRaw}骨位`, pillTone: mRaw <= 3 ? 'amber' : 'green' };
    }
    return { text: '設骨位', pillTone: 'moto' };
  }

  if (currentMapState.arrivalMode === 'scheduled') {
    const pred = getParkPrediction(park);
    if (pred) {
      const pTone = getVacancyToneKey(park, isTopPick);
      if (pred.fullProbPct >= 75 || pred.avgVacancy === 0) {
        return { text: '估滿', pillTone: 'red' };
      }
      const unit = park.isStreetMeter ? '錶' : '位';
      return { text: `估${pred.avgVacancy}${unit}`, pillTone: pTone };
    }
  }

  const { vacancyEval } = park;
  const toneKey = getVacancyToneKey(park, isTopPick);
  const raw = vacancyEval?.rawVacancy;

  if (typeof raw === 'number' && raw >= 0 && vacancyEval?.vacancyType === 'A') {
    if (raw === 0) return { text: '已滿', pillTone: 'red' };
    const displayNum = String(vacancyEval.mainValue || '').endsWith('+')
      ? vacancyEval.mainValue
      : String(raw);
    const sharedPrefix = park.sharedVacancyNote === '南北總計' ? '共' : '';
    const suffix =
      currentMapState.activeCategory === 'ev' && park.hasEvCharging
        ? '位⚡'
        : park.isStreetMeter
          ? '錶'
          : '位';
    return {
      text: `${sharedPrefix}${displayNum}${suffix}`,
      pillTone: toneKey
    };
  }
  if (park.isEpdEvSite && park.evChargerInfo?.total) {
    return { text: `⚡${park.evChargerInfo.total}充`, pillTone: 'ev' };
  }
  if (vacancyEval?.tone === 'red' || vacancyEval?.tone === 'closed') {
    return {
      text: vacancyEval.mainValue === '暫停' ? '暫停' : '已滿',
      pillTone: 'red'
    };
  }
  if (vacancyEval?.mainValue === '代客') {
    return { text: '代客', pillTone: 'blue' };
  }
  if (park.isLandsdRegistry) {
    return {
      text: currentMapState.activeCategory === 'ev' && park.evChargerInfo?.total
        ? `⚡${park.evChargerInfo.total}充`
        : '登記',
      pillTone: currentMapState.activeCategory === 'ev' ? 'ev' : 'gray'
    };
  }
  if (vacancyEval?.mainValue === '有位') {
    return { text: '有位', pillTone: isTopPick ? 'top' : 'green' };
  }
  if (vacancyEval?.vacancyType === 'THE_POINT_APP') {
    return {
      text: currentMapState.activeCategory === 'ev' && park.evChargerInfo?.total
        ? `⚡${park.evChargerInfo.total}充`
        : 'TP實時',
      pillTone: currentMapState.activeCategory === 'ev' ? 'ev' : isTopPick ? 'top' : 'green'
    };
  }
  if (currentMapState.activeCategory === 'ev' && park.evChargerInfo?.total) {
    return { text: `⚡${park.evChargerInfo.total}充`, pillTone: 'ev' };
  }
  return { text: '開放', pillTone: isTopPick ? 'top' : 'blue' };
}

function buildRatePill(park) {
  if (park.isToiletPoi) {
    return { text: '免費公廁', pillTone: 'free' };
  }
  if (currentMapState.activeCategory === 'motorcycle' && park.motorcycleInfo?.hourlyRateText) {
    const m = park.motorcycleInfo.hourlyRateText.match(/\$\s*(\d+)/);
    if (m) return { text: `$${m[1]}骨`, pillTone: 'moto' };
  }
  const feeEval = getParkFeeEval(park);
  if (feeEval?.hasKnownFee && feeEval.shortPriceText) {
    return {
      text: feeEval.shortPriceText,
      pillTone: feeEval.isFreePeriod ? 'free' : 'rate'
    };
  }
  if (park.isValetOnly) {
    return { text: '代客', pillTone: 'blue' };
  }
  return null;
}

function getClusterCellPx(zoom) {
  if (zoom <= 11) return 110;
  if (zoom === 12) return 100;
  if (zoom === 13) return 92;
  if (zoom === 14) return 78;
  if (zoom === 15) return 64;
  if (zoom === 16) return 30;
  if (zoom === 17) return 18;
  return 0;
}

function clusterVisibleItems(items, map, zoom) {
  if (!Array.isArray(items) || items.length === 0 || !map || typeof window.L === 'undefined') {
    return { clusters: [], strictVisibleCount: 0 };
  }
  const L = window.L;
  const strictBounds = map.getBounds();
  const paddedBounds = strictBounds.pad(0.28);

  let strictVisibleCount = 0;
  const visible = [];
  for (const item of items) {
    if (!Number.isFinite(item.latitude) || !Number.isFinite(item.longitude)) continue;
    const latLng = [item.latitude, item.longitude];
    if (paddedBounds.contains(latLng)) {
      visible.push(item);
      if (strictBounds.contains(latLng)) {
        strictVisibleCount += 1;
      }
    }
  }

  const cellPx = getClusterCellPx(zoom);
  if (cellPx === 0) {
    // Zoom >= 18: 全部散開顯示，極重疊座標自動圍繞微移免互相遮擋
    const projected = visible.map((item) => ({
      item,
      pt: map.project([item.latitude, item.longitude], zoom)
    }));
    const usedBuckets = new Map();
    const clusters = [];
    for (const entry of projected) {
      const key = `${Math.round(entry.pt.x / 6)}:${Math.round(entry.pt.y / 6)}`;
      const dupIdx = usedBuckets.get(key) || 0;
      usedBuckets.set(key, dupIdx + 1);
      let finalPt = entry.pt;
      if (dupIdx > 0) {
        const angle = (dupIdx * 2 * Math.PI) / 6;
        finalPt = L.point(
          entry.pt.x + Math.cos(angle) * 16,
          entry.pt.y + Math.sin(angle) * 16
        );
      }
      clusters.push({
        latLng: map.unproject(finalPt, zoom),
        items: [entry.item]
      });
    }
    return { clusters, strictVisibleCount };
  }

  const gridBuckets = new Map();
  for (const item of visible) {
    const pt = map.project([item.latitude, item.longitude], zoom);
    const gx = Math.floor(pt.x / cellPx);
    const gy = Math.floor(pt.y / cellPx);
    const key = `${gx}:${gy}`;
    let bucket = gridBuckets.get(key);
    if (!bucket) {
      bucket = { key, sumX: 0, sumY: 0, items: [] };
      gridBuckets.set(key, bucket);
    }
    bucket.sumX += pt.x;
    bucket.sumY += pt.y;
    bucket.items.push(item);
  }

  const rawClusters = Array.from(gridBuckets.values()).map((b) => ({
    key: b.key,
    x: b.sumX / b.items.length,
    y: b.sumY / b.items.length,
    items: b.items
  }));
  rawClusters.sort((a, b) => b.items.length - a.items.length || a.key.localeCompare(b.key));

  const mergeDistPx = cellPx * 0.62;
  const mergedClusters = [];
  for (const bucket of rawClusters) {
    let target = null;
    for (const existing of mergedClusters) {
      if (Math.hypot(existing.x - bucket.x, existing.y - bucket.y) < mergeDistPx) {
        target = existing;
        break;
      }
    }
    if (target) {
      const aLen = target.items.length;
      const bLen = bucket.items.length;
      target.x = (target.x * aLen + bucket.x * bLen) / (aLen + bLen);
      target.y = (target.y * aLen + bucket.y * bLen) / (aLen + bLen);
      target.items.push(...bucket.items);
    } else {
      mergedClusters.push({
        x: bucket.x,
        y: bucket.y,
        items: [...bucket.items]
      });
    }
  }

  return {
    clusters: mergedClusters.map((c) => ({
      latLng: map.unproject(L.point(c.x, c.y), zoom),
      items: c.items
    })),
    strictVisibleCount
  };
}

function buildPopupHtml(park, isTopPick, customDifficultyMap = {}) {
  const { vacancyEval } = park;
  const amapUrl = buildAmapUrl(park.latitude, park.longitude, park.name);
  const amapNativeUrl = buildAmapNativeUrl(
    park.latitude,
    park.longitude,
    park.name,
    undefined,
    park
  );
  const amapHref = amapNativeUrl || amapUrl;
  const amapTargetAttrs = amapNativeUrl
    ? `data-amap-web="${escapeHtml(amapUrl)}"`
    : 'target="_blank" rel="noopener noreferrer"';
  const gmapsUrl = buildGoogleMapsUrl(park.latitude, park.longitude);

  const activeVacEval =
    currentMapState.activeCategory === 'motorcycle' && park.motorcycleInfo?.vacancyEval
      ? park.motorcycleInfo.vacancyEval
      : vacancyEval;

  const vacDisplay = park.isToiletPoi
    ? park.vacancyEval?.label || '公眾洗手間'
    : typeof activeVacEval?.rawVacancy === 'number' &&
        activeVacEval.rawVacancy >= 0 &&
        activeVacEval.vacancyType === 'A'
      ? currentMapState.activeCategory === 'motorcycle'
        ? `${activeVacEval.rawVacancy} 骨位`
        : park.sharedVacancyNote === '南北總計'
          ? `南北共 ${activeVacEval.rawVacancy} 位`
          : park.totalSpaces && !String(activeVacEval.mainValue || '').endsWith('+')
            ? `${activeVacEval.mainValue || activeVacEval.rawVacancy}/${park.totalSpaces} 位`
            : `${activeVacEval.mainValue || activeVacEval.rawVacancy} 位`
      : activeVacEval?.mainValue || '開放';

  const distKm = Number.isFinite(park.distKm)
    ? park.distKm
    : currentMapState.destination
      ? calculateHaversineKm(
          currentMapState.destination.lat,
          currentMapState.destination.lon,
          park.latitude,
          park.longitude
        )
      : 0;
  const walkText = formatDistanceText(park.walkDistKm ?? distKm);
  const walkMin = park.walkMinutes ?? Math.max(1, Math.round((distKm * 1.32) / 0.075));

  const diffInfo = !park.isStreetMeter && !park.isToiletPoi
    ? evaluateCarparkDifficulty(park, customDifficultyMap)
    : null;

  const evSummary = park.evChargerInfo
    ? [
        park.evChargerInfo.fast > 0 ? `快充${park.evChargerInfo.fast}` : null,
        park.evChargerInfo.med > 0 ? `中速${park.evChargerInfo.med}` : null,
        park.evChargerInfo.std > 0 ? `標準${park.evChargerInfo.std}` : null
      ]
        .filter(Boolean)
        .join('/')
    : park.extraDetails?.evSpaces > 0
      ? `EV位${park.extraDetails.evSpaces}`
      : null;

  const mcChip =
    park.motorcycleInfo?.hasMotorcycle && currentMapState.activeCategory !== 'motorcycle'
      ? typeof park.motorcycleInfo.vacancyEval?.rawVacancy === 'number' &&
        park.motorcycleInfo.vacancyEval.rawVacancy >= 0
        ? `骨位 ${park.motorcycleInfo.vacancyEval.rawVacancy}個`
        : '設電單車骨位'
      : null;

  const metaChips = [
    `距離目的地 ~${walkText} (${walkMin}分鐘)`,
    park.isToiletPoi
      ? '公眾洗手間'
      : park.isStreetMeter
        ? '路邊咪錶'
        : park.isValetOnly
          ? '酒店純代客泊車'
          : park.isHotelCarpark
            ? '酒店自駕車場'
            : null,
    !park.isStreetMeter && !park.isToiletPoi && park.heightLimit
      ? `限高 ${park.heightLimit}m`
      : !park.isStreetMeter && !park.isToiletPoi && park.isOpenAirHeight
        ? '露天無限高'
        : null,
    evSummary ? `⚡${evSummary}` : null,
    mcChip ? `🏍️${mcChip}` : null,
    diffInfo ? diffInfo.shortLabel || diffInfo.badgeText : null
  ].filter(Boolean);

  const feeEval = getParkFeeEval(park);
  const feeSummary =
    currentMapState.activeCategory === 'motorcycle' && park.motorcycleInfo?.hourlyRateText
      ? `電單車：${park.motorcycleInfo.hourlyRateText}`
      : park.hourlyRateText
        ? park.hourlyRateText.slice(0, 56) + (park.hourlyRateText.length > 56 ? '…' : '')
        : feeEval?.hasKnownFee
          ? feeEval.badgeText
          : park.isStreetMeter
            ? '$4 / 15分鐘（折合 $16/hr）'
            : '';
  const perkSummary =
    !park.isToiletPoi && park.privilegeText
      ? park.privilegeText.slice(0, 62) + (park.privilegeText.length > 62 ? '…' : '')
      : '';

  const topCrownText =
    isTopPick && park.isCheapestPick
      ? `最平 ${feeEval?.shortPriceText || ''}`.trim()
      : '首選';

  const thirdActionBtn = park.inCurrentList
    ? `<button type="button" data-map-jump-card="${escapeHtml(park.parkId)}" class="hk-map-popup__btn hk-map-popup__btn--sec">詳情 ↓</button>`
    : `<button type="button" data-map-set-dest="${park.latitude},${park.longitude},${escapeHtml(formatCompactParkName(park.name))}" class="hk-map-popup__btn hk-map-popup__btn--sec">🎯 搜呢區</button>`;

  const pred = !park.isToiletPoi ? getParkPrediction(park) : null;
  const predLine = pred
    ? `${currentMapState.arrivalMode === 'scheduled' ? currentMapState.arrivalSlotLabel || '預計時段' : '同日同時段'}：估剩 ${pred.avgVacancy} ${park.isStreetMeter ? '吉錶' : '位'}｜滿座風險 ${pred.fullProbPct}%${pred.sourceNote ? `（${pred.sourceNote}）` : ''}`
    : '';

  const photoHtml = park.photoUrl
    ? `<img src="${escapeHtml(park.photoUrl)}" alt="${escapeHtml(park.name)}" loading="lazy" class="hk-map-popup__photo" onerror="this.remove()" />`
    : '';
  const timerBtn = !park.isToiletPoi
    ? `<button type="button" data-map-start-timer="${escapeHtml(park.parkId)}" class="hk-map-popup__btn hk-map-popup__btn--sec" title="為此車場啟動泊車計時器">⏱️ 計時</button>`
    : thirdActionBtn;

  return `
    <div class="hk-map-popup">
      ${photoHtml}
      <div class="hk-map-popup__head">
        <div class="hk-map-popup__title-wrap">
          ${isTopPick ? `<span class="hk-map-popup__crown">${escapeHtml(topCrownText)}</span>` : ''}
          <span class="hk-map-popup__title">${escapeHtml(park.name)}</span>
        </div>
        <span class="hk-map-popup__vac hk-map-popup__vac--${escapeHtml(
          vacancyEval?.tone || 'blue'
        )}">${escapeHtml(vacDisplay)}</span>
      </div>
      <div class="hk-map-popup__meta">${escapeHtml(metaChips.join(' · '))}</div>
      ${
        predLine
          ? `<div class="hk-map-popup__meta" style="color: ${pred.fullProbPct >= 70 ? '#fda4af' : pred.fullProbPct >= 35 ? '#fcd34d' : '#6ee7b7'}; font-weight: 700;">📈 ${escapeHtml(predLine)}</div>`
          : ''
      }
      ${
        feeSummary
          ? `<div class="hk-map-popup__fee">${park.isToiletPoi ? '🅿️' : '💰'} ${escapeHtml(feeSummary)}</div>`
          : ''
      }
      ${
        perkSummary
          ? `<div class="hk-map-popup__meta" style="color: #7dd3fc">🏷️ ${escapeHtml(perkSummary)}</div>`
          : ''
      }
      ${
        park.isThePointCarpark && vacancyEval?.vacancyType === 'THE_POINT_APP'
          ? `<div class="hk-map-popup__meta"><a href="${escapeHtml(
              buildThePointAppUrl()
            )}" target="_blank" rel="noopener noreferrer" style="color: #5eead4; font-weight: 800; text-decoration: underline;">📱 開 The Point App 查看實時剩位 ↗</a></div>`
          : ''
      }
      <div class="hk-map-popup__actions">
        <a href="${escapeHtml(amapHref)}" ${amapTargetAttrs} class="hk-map-popup__btn hk-map-popup__btn--primary">高德路線</a>
        <a href="${escapeHtml(gmapsUrl)}" target="_blank" rel="noopener noreferrer" class="hk-map-popup__btn hk-map-popup__btn--sec">Google</a>
        ${timerBtn}
      </div>
    </div>
  `;
}

function syncLabelModeUi() {
  const toggleWrap = document.getElementById('mapLabelModeToggle');
  if (toggleWrap) {
    const btns = toggleWrap.querySelectorAll('[data-map-label-mode]');
    btns.forEach((btn) => {
      const mode = btn.getAttribute('data-map-label-mode');
      const isActive = mode === currentMapState.labelMode;
      btn.classList.toggle('is-active', isActive);
      btn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
    });
  }
  const legendHint = document.getElementById('mapLegendModeHint');
  if (legendHint) {
    legendHint.textContent =
      currentMapState.labelMode === 'rate'
        ? '放大睇各場即時時租 · 點標記開路線'
        : '放大睇各場即時空位 · 點標記開路線';
  }
}

function syncViewportBadge(zoom, strictVisibleCount) {
  const badge = document.getElementById('mapViewportBadge');
  if (!badge) return;
  if (!currentMapState.isOpen || strictVisibleCount <= 0) {
    badge.classList.add('hidden');
    return;
  }
  badge.classList.remove('hidden');
  const itemUnit =
    currentMapState.activeCategory === 'meter'
      ? '組錶位'
      : currentMapState.activeCategory === 'toilet'
        ? '個公廁'
        : '場';
  if (zoom <= 13) {
    badge.textContent = `全區 ${strictVisibleCount} ${itemUnit} · 點數字放大`;
  } else if (zoom <= 15) {
    badge.textContent = `視窗 ${strictVisibleCount} ${itemUnit} · 再放大睇名稱`;
  } else {
    const modeTag =
      currentMapState.labelMode === 'rate'
        ? '顯示時租'
        : currentMapState.arrivalMode === 'scheduled'
          ? `預計 ${currentMapState.arrivalSlotLabel || '車位'}`
          : '顯示車位';
    badge.textContent = `視窗 ${strictVisibleCount} ${itemUnit} · ${modeTag}`;
  }
}

function renderViewportClustersAndMarkers() {
  if (
    !mapInstance ||
    !markersLayerGroup ||
    !currentMapState.isOpen ||
    typeof window.L === 'undefined'
  ) {
    return;
  }
  const L = window.L;
  markersLayerGroup.clearLayers();
  markerByParkId.clear();
  renderedInteractiveTargets = [];

  const zoom = mapInstance.getZoom();
  const { clusters, strictVisibleCount } = clusterVisibleItems(
    currentMapState.allItems,
    mapInstance,
    zoom
  );

  syncViewportBadge(zoom, strictVisibleCount);

  for (const cluster of clusters) {
    const count = cluster.items.length;

    // 1. 區域聚類圓圈：多車場聚合，或 Zoom <= 13 時單場亦以精簡數字圓點顯示以免遮擋街道
    if (count >= 2 || (count === 1 && zoom <= 13)) {
      const sizeClass =
        count >= 50
          ? 'hk-cluster--lg'
          : count >= 10
            ? 'hk-cluster--md'
            : 'hk-cluster--sm';
      const meterOnlyClass = cluster.items.every((p) => p.isStreetMeter)
        ? ' hk-cluster--meter'
        : '';

      const icon = L.divIcon({
        className: 'hk-cluster-icon-wrap',
        html: `<div class="hk-cluster ${sizeClass}${meterOnlyClass}" aria-label="區域內有 ${count} 個場地">${count}</div>`,
        iconSize: [0, 0],
        iconAnchor: [0, 0]
      });

      const clusterMarker = L.marker([cluster.latLng.lat, cluster.latLng.lng], {
        icon,
        zIndexOffset: 500 + Math.min(400, count)
      });

      const activateCluster = () => {
        if (!mapInstance) return;
        const curZoom = mapInstance.getZoom();
        if (count === 1) {
          mapInstance.setView(cluster.latLng, Math.max(curZoom + 2, 16), { animate: true });
          return;
        }
        const bounds = L.latLngBounds(
          cluster.items.map((p) => [p.latitude, p.longitude])
        );
        const spanLat = Math.abs(bounds.getNorth() - bounds.getSouth());
        const spanLon = Math.abs(bounds.getEast() - bounds.getWest());
        if ((spanLat < 0.0005 && spanLon < 0.0005) || curZoom >= 16) {
          mapInstance.setView(cluster.latLng, Math.min(18, curZoom + 2), {
            animate: true
          });
          return;
        }
        const boundsZoom = mapInstance.getBoundsZoom(bounds, false, [44, 44]);
        const targetZoom = Math.min(
          18,
          Math.max(curZoom + 1, Math.min(curZoom + 2, boundsZoom))
        );
        mapInstance.setView(bounds.getCenter(), targetZoom, { animate: true });
      };

      clusterMarker.on('click', activateCluster);
      renderedInteractiveTargets.push({
        lat: cluster.latLng.lat,
        lon: cluster.latLng.lng,
        activate: activateCluster
      });

      clusterMarker.addTo(markersLayerGroup);
      continue;
    }

    // 2. 獨立單一車場／咪錶顯示
    const park = cluster.items[0];
    if (!park) continue;

    const isTopPick = Boolean(park._isTopPick);
    const toneKey = getVacancyToneKey(park, isTopPick);
    const circleSymbol = park.isToiletPoi
      ? '🚻'
      : currentMapState.activeCategory === 'motorcycle'
        ? '骨'
        : isTopPick
          ? '★'
          : park.isStreetMeter
            ? '錶'
            : park.isEpdEvSite
              ? '⚡'
              : 'P';

    let icon;
    if (zoom <= 15) {
      // 中等縮放 (Zoom 14-15)：顯示乾淨 P／錶 圓點，保持版面簡潔
      icon = L.divIcon({
        className: 'hk-carpark-icon-wrap',
        html: `<div class="hk-pin-dot hk-pin-dot--${toneKey}">${circleSymbol}</div>`,
        iconSize: [0, 0],
        iconAnchor: [0, 0],
        popupAnchor: [0, -16]
      });
    } else {
      // 放大視角 (Zoom >= 16)：顯示三層式獨立標記（車位/時租膠囊 + P 圓標 + 場名）
      const pill =
        currentMapState.labelMode === 'rate'
          ? buildRatePill(park)
          : buildVacancyPill(park, isTopPick);
      let pillHtml = '';
      if (pill) {
        if (currentMapState.labelMode === 'rate' && pill.pillTone === 'rate') {
          const evBolt = park.hasEvCharging ? '⚡' : '';
          const dotTone =
            toneKey === 'red' || toneKey === 'amber' || toneKey === 'green' || toneKey === 'meter'
              ? toneKey
              : toneKey === 'top'
                ? 'green'
                : 'blue';
          pillHtml = `<span class="hk-pin-pill hk-pin-pill--rate-rich">${evBolt}${escapeHtml(
            pill.text
          )}<span class="hk-pin-status-dot hk-pin-status-dot--${dotTone}"></span></span>`;
        } else {
          pillHtml = `<span class="hk-pin-pill hk-pin-pill--${pill.pillTone}">${escapeHtml(
            pill.text
          )}</span>`;
        }
      }
      const compactName = formatCompactParkName(park.name);

      icon = L.divIcon({
        className: 'hk-carpark-icon-wrap',
        html: `<div class="hk-pin-stack">
                 ${pillHtml}
                 <span class="hk-pin-circle hk-pin-circle--${toneKey}">${circleSymbol}</span>
                 <span class="hk-pin-name">${escapeHtml(compactName)}</span>
               </div>`,
        iconSize: [0, 0],
        iconAnchor: [0, 0],
        popupAnchor: [0, -26]
      });
    }

    const marker = L.marker([park.latitude, park.longitude], {
      icon,
      riseOnHover: true,
      zIndexOffset: isTopPick
        ? 950
        : park.inCurrentList
          ? Math.max(200, 750 - (park._rankIndex || 0) * 6)
          : 120
    });

    marker.bindPopup(
      () => buildPopupHtml(park, isTopPick, currentMapState.customDifficultyMap),
      {
        maxWidth: 275,
        minWidth: 225,
        className: 'hk-leaflet-popup'
      }
    );

    marker.on('click', () => {
      if (typeof currentMapState.onMarkerSelected === 'function') {
        currentMapState.onMarkerSelected(park);
      }
    });

    marker.addTo(markersLayerGroup);
    markerByParkId.set(park.parkId, marker);
    renderedInteractiveTargets.push({
      lat: park.latitude,
      lon: park.longitude,
      activate: () => {
        marker.openPopup();
        if (typeof currentMapState.onMarkerSelected === 'function') {
          currentMapState.onMarkerSelected(park);
        }
      }
    });
  }
}

function syncToolbarButtonsUi() {
  const mapPanel = document.getElementById('mapPanel');
  const toggleMapBtnLabel = document.getElementById('toggleMapBtnLabel');
  const mapCanvas = document.getElementById('parkingMapCanvas');
  const styleBtn = document.getElementById('mapStyleBtn');
  const expandBtn = document.getElementById('mapExpandBtn');
  const tapPickBtn = document.getElementById('mapTapPickBtn');
  const hintText = document.getElementById('mapToolbarHint');

  if (mapPanel) {
    mapPanel.classList.toggle('hidden', !currentMapState.isOpen);
  }
  if (toggleMapBtnLabel) {
    toggleMapBtnLabel.textContent = currentMapState.isOpen ? '收起地圖' : '展開地圖';
  }
  if (mapCanvas) {
    mapCanvas.style.height = currentMapState.isTall
      ? 'clamp(500px, 72dvh, 660px)'
      : 'clamp(360px, 52dvh, 480px)';
  }
  if (styleBtn) {
    const labelByStyle = {
      modern_light: '✨ 清晰圖',
      dark: '🌙 夜視圖',
      hk_official: '🇭🇰 港府圖'
    };
    styleBtn.textContent = labelByStyle[currentMapState.mapStyle] || '✨ 清晰圖';
    styleBtn.title = '點擊循環切換：清晰圖 → 夜視圖 → 港府圖';
  }
  if (expandBtn) {
    expandBtn.textContent = currentMapState.isTall ? '⤡ 標準' : '⤢ 加大';
  }
  if (tapPickBtn) {
    tapPickBtn.className = `px-2 py-1 text-[11px] font-bold border transition ${
      currentMapState.tapPickMode ? 'skin-seg-active' : 'skin-btn-secondary'
    }`;
    tapPickBtn.textContent = currentMapState.tapPickMode ? '🎯 點擊地圖中...' : '📍 點圖選點';
  }
  if (hintText) {
    hintText.textContent = currentMapState.tapPickMode
      ? '請直接點擊地圖上任何街口／大廈設為目的地'
      : '點標記睇即時吉位 · 長按地圖或按「選點」自訂目的地';
  }
}

function ensureMapInstance() {
  if (mapInstance || typeof window.L === 'undefined') return mapInstance;
  const container = document.getElementById('parkingMapCanvas');
  if (!container) return null;

  const L = window.L;
  const initLat = currentMapState.destination?.lat || 22.3049;
  const initLon = currentMapState.destination?.lon || 114.1616;

  mapInstance = L.map(container, {
    center: [initLat, initLon],
    zoom: radiusKmToZoom(currentMapState.radiusKm),
    zoomControl: false,
    tap: true
  });

  L.control.zoom({ position: 'bottomright' }).addTo(mapInstance);
  applyTileLayers(currentMapState.mapStyle);
  markersLayerGroup = L.layerGroup().addTo(mapInstance);
  alertsLayerGroup = L.layerGroup().addTo(mapInstance);

  mapInstance.on('zoomend', () => {
    currentMapState.pendingViewportRefresh = false;
    renderViewportClustersAndMarkers();
    updateSearchAreaButtonVisibility();
  });

  mapInstance.on('moveend', () => {
    updateSearchAreaButtonVisibility();
    if (mapInstance._popup) {
      currentMapState.pendingViewportRefresh = true;
    } else {
      renderViewportClustersAndMarkers();
    }
  });

  mapInstance.on('popupopen', () => {
    updateSearchAreaButtonVisibility();
  });

  mapInstance.on('popupclose', () => {
    lastPopupClosedAtMs = Date.now();
    updateSearchAreaButtonVisibility();
    if (currentMapState.pendingViewportRefresh) {
      currentMapState.pendingViewportRefresh = false;
      renderViewportClustersAndMarkers();
    }
  });

  function openCustomDestinationConfirmPopup(latlng) {
    const { lat, lng } = latlng || {};
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || !mapInstance) return;
    const popupHtml = `
      <div class="hk-map-popup hk-map-popup--pick">
        <div class="hk-map-popup__meta">座標 ${lat.toFixed(4)}, ${lng.toFixed(4)}</div>
        <button
          type="button"
          data-map-confirm-pick="${lat},${lng}"
          class="hk-map-popup__btn hk-map-popup__btn--primary hk-map-popup__btn--full"
        >🎯 設此處為目的地搵位</button>
      </div>
    `;
    tapPreviewPopup = L.popup({ closeButton: true, autoPan: true })
      .setLatLng([lat, lng])
      .setContent(popupHtml)
      .openOn(mapInstance);
  }

  // 點擊地圖：
  // 1) 開啟「📍 選點」模式 → 即時設為新目的地
  // 2) 平時瀏覽模式 → 取消「篤空氣彈目的地框」！改為 28px 拇指磁吸容錯，篤中標記附近直接打開該車場／聚類，篤純空白位不打擾用戶
  mapInstance.on('click', (e) => {
    const { lat, lng } = e.latlng || {};
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;

    if (currentMapState.tapPickMode) {
      currentMapState.tapPickMode = false;
      syncToolbarButtonsUi();
      triggerMapDestinationPick(lat, lng, '地圖選點');
      return;
    }

    // 剛關閉氣泡（用戶點空白處收起氣泡）時不觸發磁吸
    if (Date.now() - lastPopupClosedAtMs < 220) {
      return;
    }

    const tapPt = e.containerPoint || mapInstance.latLngToContainerPoint(e.latlng);
    let nearestTarget = null;
    let nearestPx = 28;
    for (const target of renderedInteractiveTargets) {
      const pt = mapInstance.latLngToContainerPoint([target.lat, target.lon]);
      const distPx = Math.hypot(pt.x - tapPt.x, pt.y - tapPt.y);
      if (distPx < nearestPx) {
        nearestPx = distPx;
        nearestTarget = target;
      }
    }
    if (nearestTarget) {
      nearestTarget.activate();
    }
  });

  // 桌面右鍵或 iPhone 長按地圖 0.5 秒 → 刻意落釘設目的地（對齊 Google Maps / Apple Maps 手感）
  mapInstance.on('contextmenu', (e) => {
    if (e?.latlng) {
      openCustomDestinationConfirmPopup(e.latlng);
    }
  });

  let longPressTimer = null;
  let longPressStartPt = null;
  const cancelLongPress = () => {
    if (longPressTimer) {
      clearTimeout(longPressTimer);
      longPressTimer = null;
    }
    longPressStartPt = null;
  };
  mapInstance.on('movestart zoomstart', cancelLongPress);

  container.addEventListener(
    'touchstart',
    (e) => {
      cancelLongPress();
      if (!e.touches || e.touches.length !== 1) return;
      if (
        e.target &&
        e.target.closest('.leaflet-marker-icon, .leaflet-popup, .map-floating-ctrl, .leaflet-control')
      ) {
        return;
      }
      const touch = e.touches[0];
      longPressStartPt = { x: touch.clientX, y: touch.clientY };
      longPressTimer = setTimeout(() => {
        if (!mapInstance || !longPressStartPt) return;
        const rect = container.getBoundingClientRect();
        const pt = L.point(longPressStartPt.x - rect.left, longPressStartPt.y - rect.top);
        const latlng = mapInstance.containerPointToLatLng(pt);
        cancelLongPress();
        openCustomDestinationConfirmPopup(latlng);
      }, 520);
    },
    { passive: true }
  );

  container.addEventListener(
    'touchmove',
    (e) => {
      if (!longPressStartPt || !e.touches || e.touches.length !== 1) {
        cancelLongPress();
        return;
      }
      const touch = e.touches[0];
      if (
        Math.hypot(touch.clientX - longPressStartPt.x, touch.clientY - longPressStartPt.y) > 10
      ) {
        cancelLongPress();
      }
    },
    { passive: true }
  );
  container.addEventListener('touchend', cancelLongPress, { passive: true });
  container.addEventListener('touchcancel', cancelLongPress, { passive: true });

  // 代理氣泡內「詳情 ↓」與「設此處為目的地搵位」按鈕點擊
  container.addEventListener('click', (e) => {
    const startTimerBtn = e.target.closest('[data-map-start-timer]');
    if (startTimerBtn) {
      const parkId = startTimerBtn.getAttribute('data-map-start-timer');
      if (parkId && typeof currentMapState.onStartTimerForPark === 'function') {
        const park = currentMapState.allItemsById.get(parkId);
        if (park) currentMapState.onStartTimerForPark(park);
      }
      return;
    }

    const jumpBtn = e.target.closest('[data-map-jump-card]');
    if (jumpBtn) {
      const parkId = jumpBtn.getAttribute('data-map-jump-card');
      if (parkId && typeof currentMapState.onScrollToCard === 'function') {
        currentMapState.onScrollToCard(parkId);
      }
      return;
    }

    const setDestBtn = e.target.closest('[data-map-set-dest]');
    if (setDestBtn) {
      const raw = setDestBtn.getAttribute('data-map-set-dest') || '';
      const firstComma = raw.indexOf(',');
      const secondComma = raw.indexOf(',', firstComma + 1);
      if (firstComma !== -1 && secondComma !== -1) {
        const lat = Number(raw.slice(0, firstComma));
        const lon = Number(raw.slice(firstComma + 1, secondComma));
        const label = raw.slice(secondComma + 1).trim();
        if (mapInstance) mapInstance.closePopup();
        if (Number.isFinite(lat) && Number.isFinite(lon) && typeof currentMapState.onSelectDestination === 'function') {
          currentMapState.onSelectDestination(
            {
              label: label || '地圖選點',
              lat,
              lon,
              source: 'map',
              isResolvedLabel: true
            },
            false
          );
        }
      }
      return;
    }

    const pickBtn = e.target.closest('[data-map-confirm-pick]');
    if (pickBtn) {
      const raw = pickBtn.getAttribute('data-map-confirm-pick') || '';
      const [latStr, lonStr] = raw.split(',');
      const lat = Number(latStr);
      const lon = Number(lonStr);
      if (tapPreviewPopup && mapInstance) {
        mapInstance.closePopup(tapPreviewPopup);
        tapPreviewPopup = null;
      }
      if (Number.isFinite(lat) && Number.isFinite(lon)) {
        triggerMapDestinationPick(lat, lon, '地圖選點');
      }
    }
  });

  return mapInstance;
}

export function initParkingMap({
  destination,
  radiusKm,
  onSelectDestination,
  onScrollToCard,
  onStartTimerForPark,
  onMarkerSelected
}) {
  currentMapState.destination = destination;
  currentMapState.radiusKm = radiusKm || 1;
  currentMapState.onSelectDestination = onSelectDestination;
  currentMapState.onScrollToCard = onScrollToCard;
  currentMapState.onStartTimerForPark = onStartTimerForPark || null;
  currentMapState.onMarkerSelected = onMarkerSelected || null;

  syncToolbarButtonsUi();
  syncLabelModeUi();

  const labelModeToggle = document.getElementById('mapLabelModeToggle');
  if (labelModeToggle) {
    labelModeToggle.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-map-label-mode]');
      if (!btn) return;
      const nextMode = btn.getAttribute('data-map-label-mode');
      if (nextMode !== 'vacancy' && nextMode !== 'rate') return;
      if (nextMode === currentMapState.labelMode) return;
      currentMapState.labelMode = nextMode;
      try {
        localStorage.setItem(MAP_LABEL_MODE_STORAGE_KEY, nextMode);
      } catch {
        // Ignore
      }
      syncLabelModeUi();
      renderViewportClustersAndMarkers();
    });
  }

  const toggleMapBtn = document.getElementById('toggleMapBtn');
  if (toggleMapBtn) {
    toggleMapBtn.addEventListener('click', () => {
      currentMapState.isOpen = !currentMapState.isOpen;
      saveBoolPref(MAP_OPEN_STORAGE_KEY, currentMapState.isOpen);
      syncToolbarButtonsUi();
      if (currentMapState.isOpen) {
        ensureMapInstance();
        setTimeout(() => mapInstance?.invalidateSize(), 60);
      }
    });
  }

  const styleBtn = document.getElementById('mapStyleBtn');
  if (styleBtn) {
    const styleCycle = ['modern_light', 'dark', 'hk_official'];
    styleBtn.addEventListener('click', () => {
      const idx = styleCycle.indexOf(currentMapState.mapStyle);
      currentMapState.mapStyle = styleCycle[(idx + 1) % styleCycle.length];
      try {
        localStorage.setItem(MAP_STYLE_STORAGE_KEY, currentMapState.mapStyle);
      } catch {
        // Ignore
      }
      applyTileLayers(currentMapState.mapStyle);
      syncToolbarButtonsUi();
    });
  }

  const expandBtn = document.getElementById('mapExpandBtn');
  if (expandBtn) {
    expandBtn.addEventListener('click', () => {
      currentMapState.isTall = !currentMapState.isTall;
      saveBoolPref(MAP_TALL_STORAGE_KEY, currentMapState.isTall);
      syncToolbarButtonsUi();
      setTimeout(() => mapInstance?.invalidateSize(), 120);
    });
  }

  const tapPickBtn = document.getElementById('mapTapPickBtn');
  if (tapPickBtn) {
    tapPickBtn.addEventListener('click', () => {
      currentMapState.tapPickMode = !currentMapState.tapPickMode;
      syncToolbarButtonsUi();
      updateSearchAreaButtonVisibility();
    });
  }

  const recenterBtn = document.getElementById('mapRecenterBtn');
  if (recenterBtn) {
    recenterBtn.addEventListener('click', () => {
      if (!mapInstance || !currentMapState.destination) return;
      currentMapState.suppressMovePrompt = true;
      mapInstance.setView(
        [currentMapState.destination.lat, currentMapState.destination.lon],
        radiusKmToZoom(currentMapState.radiusKm),
        { animate: true }
      );
      setTimeout(() => {
        currentMapState.suppressMovePrompt = false;
        updateSearchAreaButtonVisibility();
      }, 350);
    });
  }

  const searchHereBtn = document.getElementById('mapSearchHereBtn');
  if (searchHereBtn) {
    searchHereBtn.addEventListener('click', () => {
      if (!mapInstance) return;
      const center = mapInstance.getCenter();
      searchHereBtn.classList.add('hidden');
      triggerMapDestinationPick(center.lat, center.lng, '地圖中心');
    });
  }

  if (currentMapState.isOpen) {
    ensureMapInstance();
    setTimeout(() => mapInstance?.invalidateSize(), 80);
  }

  window.addEventListener('resize', () => {
    mapInstance?.invalidateSize();
  });
}

export function updateParkingMapMarkers({
  destination,
  radiusKm,
  rankedItems = [],
  allItems = null,
  activeCategory = 'all',
  arrivalMode = 'now',
  arrivalSlotLabel = '',
  predictionsMap = null,
  sortBy = 'smart',
  customDifficultyMap = {},
  feeEvalContext = null,
  recenter = false
}) {
  const prevDest = currentMapState.destination;
  const prevRadius = currentMapState.radiusKm;
  currentMapState.destination = destination;
  currentMapState.radiusKm = radiusKm;
  currentMapState.activeCategory = activeCategory || 'all';
  currentMapState.arrivalMode = arrivalMode || 'now';
  currentMapState.arrivalSlotLabel = arrivalSlotLabel || '';
  if (predictionsMap instanceof Map) {
    currentMapState.predictionsMap = predictionsMap;
  }
  currentMapState.sortBy = sortBy;
  currentMapState.customDifficultyMap = customDifficultyMap;
  currentMapState.feeEvalContext = feeEvalContext;
  currentMapState.feeCache.clear();

  const rankedById = new Map();
  rankedItems.forEach((park, index) => {
    if (!park?.parkId) return;
    const isTopPick =
      sortBy === 'cheapest'
        ? Boolean(park.isCheapestPick)
        : (sortBy === 'smart' && index === 0 && park.effectiveVacancyScore > 0) ||
          Boolean(park.isTopPick);
    rankedById.set(park.parkId, {
      ...park,
      inCurrentList: true,
      _rankIndex: index,
      _isTopPick: isTopPick
    });
  });

  const combinedPool = Array.isArray(allItems) && allItems.length > 0 ? allItems : rankedItems;
  const mergedById = new Map();
  for (const item of combinedPool) {
    if (!item?.parkId || mergedById.has(item.parkId)) continue;
    const rankedMatch = rankedById.get(item.parkId);
    if (rankedMatch) {
      mergedById.set(item.parkId, rankedMatch);
    } else {
      mergedById.set(item.parkId, {
        ...item,
        inCurrentList: false,
        _rankIndex: 9999,
        _isTopPick: false
      });
    }
  }
  for (const [parkId, rankedItem] of rankedById.entries()) {
    if (!mergedById.has(parkId)) {
      mergedById.set(parkId, rankedItem);
    }
  }
  currentMapState.allItems = Array.from(mergedById.values());
  currentMapState.allItemsById = mergedById;

  if (!currentMapState.isOpen) return;
  const map = ensureMapInstance();
  if (!map || typeof window.L === 'undefined') return;
  const L = window.L;

  const destChanged =
    !prevDest ||
    Math.abs(prevDest.lat - destination.lat) > 0.00005 ||
    Math.abs(prevDest.lon - destination.lon) > 0.00005;
  const radiusChanged = prevRadius !== radiusKm;

  // 更新目的地靶心標記與搜尋半徑圈
  const destIcon = L.divIcon({
    className: 'hk-dest-icon-wrap',
    html: `<div class="hk-dest-pin" title="${escapeHtml(destination.label)}">
             <span class="hk-dest-pin__pulse"></span>
             <span class="hk-dest-pin__dot">🎯</span>
           </div>`,
    iconSize: [30, 30],
    iconAnchor: [15, 15]
  });

  if (destMarker) {
    destMarker.setLatLng([destination.lat, destination.lon]);
    destMarker.setIcon(destIcon);
  } else {
    destMarker = L.marker([destination.lat, destination.lon], {
      icon: destIcon,
      zIndexOffset: 1200
    }).addTo(map);
  }
  destMarker.bindTooltip(`目的地：${escapeHtml(destination.label)}`, {
    direction: 'top',
    offset: [0, -12]
  });

  if (radiusCircle) {
    radiusCircle.setLatLng([destination.lat, destination.lon]);
    radiusCircle.setRadius(radiusKm * 1000);
  } else {
    radiusCircle = L.circle([destination.lat, destination.lon], {
      radius: radiusKm * 1000,
      color: '#ff6b00',
      weight: 1.5,
      opacity: 0.55,
      dashArray: '5, 6',
      fillColor: '#ff6b00',
      fillOpacity: 0.045,
      interactive: false
    }).addTo(map);
  }

  // 即時渲染目前地圖視窗內的聚類／個別車場標記
  renderViewportClustersAndMarkers();

  if (recenter || destChanged || radiusChanged) {
    currentMapState.suppressMovePrompt = true;
    map.setView([destination.lat, destination.lon], radiusKmToZoom(radiusKm), {
      animate: true
    });
    setTimeout(() => {
      map.invalidateSize();
      renderViewportClustersAndMarkers();
      currentMapState.suppressMovePrompt = false;
      updateSearchAreaButtonVisibility();
    }, 320);
  }
}

export function invalidateParkingMapSize() {
  if (!mapInstance) return;
  setTimeout(() => {
    mapInstance.invalidateSize();
    renderViewportClustersAndMarkers();
  }, 60);
}

export function setParkingMapTileStyle(styleId) {
  if (styleId !== 'modern_light' && styleId !== 'hk_official' && styleId !== 'dark') return;
  currentMapState.mapStyle = styleId;
  try {
    localStorage.setItem(MAP_STYLE_STORAGE_KEY, styleId);
  } catch {
    // Ignore
  }
  applyTileLayers(styleId);
  syncToolbarButtonsUi();
}

export function panMapToCoords(lat, lon, zoom = 16) {
  const map = ensureMapInstance();
  if (!map || !Number.isFinite(lat) || !Number.isFinite(lon)) return;
  setTimeout(() => {
    map.invalidateSize();
    map.setView([lat, lon], zoom, { animate: true });
  }, 70);
}

export function updateMapAlertMarkers(alerts = []) {
  currentMapState.activeAlerts = Array.isArray(alerts) ? alerts : [];
  if (!mapInstance || !alertsLayerGroup || typeof window.L === 'undefined') return;
  const L = window.L;
  alertsLayerGroup.clearLayers();

  for (const a of currentMapState.activeAlerts) {
    if (!Number.isFinite(a.lat) || !Number.isFinite(a.lon)) continue;
    const isTicket = a.type === 'ticket';
    const isEvent = a.type === 'event';
    const pinClass = isEvent
      ? 'hk-alert-pin--event'
      : isTicket
        ? 'hk-alert-pin--ticket'
        : 'hk-alert-pin--road';
    const label = isEvent
      ? a.badge || '🎤 活動爆場'
      : isTicket
        ? '🚨 抄牌'
        : a.type === 'accident'
          ? '💥 意外'
          : '🚧 路況';
    const icon = L.divIcon({
      className: 'hk-cluster-icon-wrap',
      html: `<div class="hk-alert-pin ${pinClass}">${label}</div>`,
      iconSize: [0, 0],
      iconAnchor: [0, 0],
      popupAnchor: [0, -16]
    });

    const marker = L.marker([a.lat, a.lon], {
      icon,
      zIndexOffset: 1100
    });
    const gmapsUrl = buildGoogleMapsUrl(a.lat, a.lon);
    marker.bindPopup(
      `<div class="hk-map-popup">
         <div class="hk-map-popup__head">
           <span class="hk-map-popup__title">${escapeHtml(a.badge)} · ${escapeHtml(a.streetLabel)}</span>
         </div>
         <div class="hk-map-popup__meta">${escapeHtml(a.body || a.title)}</div>
         <div class="hk-map-popup__fee">🕒 ${escapeHtml(a.timeText)}</div>
         <a href="${escapeHtml(gmapsUrl)}" target="_blank" rel="noopener noreferrer" class="hk-map-popup__btn hk-map-popup__btn--sec hk-map-popup__btn--full">Google 地圖查看位置</a>
       </div>`,
      { maxWidth: 270, minWidth: 210, className: 'hk-leaflet-popup' }
    );
    marker.addTo(alertsLayerGroup);
  }
}

export function focusParkOnMap(parkId) {
  if (!parkId) return;
  if (!currentMapState.isOpen) {
    currentMapState.isOpen = true;
    saveBoolPref(MAP_OPEN_STORAGE_KEY, true);
    syncToolbarButtonsUi();
  }
  const map = ensureMapInstance();
  if (!map) return;

  const mapPanel = document.getElementById('mapPanel');
  if (mapPanel) {
    mapPanel.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  setTimeout(() => {
    map.invalidateSize();
    const park = currentMapState.allItemsById.get(parkId);
    if (park && Number.isFinite(park.latitude) && Number.isFinite(park.longitude)) {
      currentMapState.suppressMovePrompt = true;
      map.setView([park.latitude, park.longitude], Math.max(map.getZoom(), 17), {
        animate: false
      });
      renderViewportClustersAndMarkers();
    }
    const marker = markerByParkId.get(parkId);
    if (marker) {
      marker.openPopup();
    }
    setTimeout(() => {
      currentMapState.suppressMovePrompt = false;
      updateSearchAreaButtonVisibility();
    }, 350);
  }, 90);
}
