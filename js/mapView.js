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
  buildGoogleMapsUrl
} from './scoring.js';
import { evaluateCarparkDifficulty } from './difficultyData.js';

const MAP_OPEN_STORAGE_KEY = 'hk_parking_map_open_v1';
const MAP_STYLE_STORAGE_KEY = 'hk_parking_map_style_v1';
const MAP_TALL_STORAGE_KEY = 'hk_parking_map_tall_v1';

let mapInstance = null;
let baseLayerGroup = null;
let markersLayerGroup = null;
let destMarker = null;
let radiusCircle = null;
let tapPreviewPopup = null;

const markerByParkId = new Map();

let currentMapState = {
  isOpen: true,
  isTall: loadBoolPref(MAP_TALL_STORAGE_KEY, false),
  mapStyle: loadStylePref(), // 'hk_official' | 'dark'
  tapPickMode: false,
  destination: null,
  radiusKm: 1,
  suppressMovePrompt: false,
  onSelectDestination: null,
  onScrollToCard: null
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
    if (saved === 'hk_official' || saved === 'dark') return saved;
  } catch {
    // Ignore
  }
  return 'dark';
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

function applyTileLayers(styleId) {
  if (!mapInstance || typeof window.L === 'undefined') return;
  const L = window.L;

  if (!baseLayerGroup) {
    baseLayerGroup = L.layerGroup().addTo(mapInstance);
    // 香港地政總署官方 WGS-84 地圖底圖 + 繁體中文地標路名圖層（免 API Key・零水印・最高 Zoom 20）
    L.tileLayer('https://mapapi.geodata.gov.hk/gs/api/v1.0.0/xyz/basemap/wgs84/{z}/{x}/{y}.png', {
      maxZoom: 20,
      attribution: '&copy; 香港地政總署 GeoData Store'
    }).addTo(baseLayerGroup);
    L.tileLayer('https://mapapi.geodata.gov.hk/gs/api/v1.0.0/xyz/label/hk/tc/wgs84/{z}/{x}/{y}.png', {
      maxZoom: 20
    }).addTo(baseLayerGroup);
  }

  const canvasEl = document.getElementById('parkingMapCanvas');
  if (canvasEl) {
    canvasEl.setAttribute('data-map-style', styleId);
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

function buildPinText(park, isTopPick, sortBy = 'smart') {
  const { vacancyEval, feeEval } = park;
  const prefix = isTopPick ? '★ ' : park.isStreetMeter ? '錶 ' : 'P ';
  const raw = vacancyEval?.rawVacancy;

  let vacShort = '開放';
  if (typeof raw === 'number' && raw >= 0 && vacancyEval?.vacancyType === 'A') {
    vacShort = raw === 0 ? '滿' : `${raw}`;
  } else if (vacancyEval?.tone === 'red' || vacancyEval?.tone === 'closed') {
    vacShort = vacancyEval.mainValue === '暫停' ? '停' : '滿';
  } else if (vacancyEval?.mainValue === '代客') {
    vacShort = '代客';
  } else if (vacancyEval?.mainValue === '有位') {
    vacShort = '有位';
  }

  if (sortBy === 'cheapest' && feeEval?.hasKnownFee) {
    const star = isTopPick ? '★ ' : '';
    return `${star}${feeEval.shortPriceText} · ${vacShort}`;
  }

  return `${prefix}${vacShort}`;
}

function getPinToneClass(park, isTopPick) {
  if (isTopPick) return 'hk-pin--top';
  const tone = park.vacancyEval?.tone;
  if (tone === 'red') return 'hk-pin--red';
  if (tone === 'amber') return 'hk-pin--amber';
  if (park.isStreetMeter && tone === 'green') return 'hk-pin--meter';
  if (tone === 'green') return 'hk-pin--green';
  return 'hk-pin--blue';
}

function buildPopupHtml(park, isTopPick, customDifficultyMap = {}) {
  const { vacancyEval } = park;
  const amapUrl = buildAmapUrl(park.latitude, park.longitude, park.name);
  const amapNativeUrl = buildAmapNativeUrl(park.latitude, park.longitude, park.name);
  const amapHref = amapNativeUrl || amapUrl;
  const amapTargetAttrs = amapNativeUrl
    ? `data-amap-web="${escapeHtml(amapUrl)}"`
    : 'target="_blank" rel="noopener noreferrer"';
  const gmapsUrl = buildGoogleMapsUrl(park.latitude, park.longitude);

  const vacDisplay =
    typeof vacancyEval?.rawVacancy === 'number' &&
    vacancyEval.rawVacancy >= 0 &&
    vacancyEval.vacancyType === 'A'
      ? park.totalSpaces
        ? `${vacancyEval.rawVacancy}/${park.totalSpaces} 位`
        : `${vacancyEval.rawVacancy} 位`
      : vacancyEval?.mainValue || '開放';

  const walkText = formatDistanceText(park.walkDistKm ?? park.distKm ?? 0);
  const walkMin = park.walkMinutes ?? Math.max(1, Math.round(((park.distKm || 0) * 1.32) / 0.075));

  const diffInfo = !park.isStreetMeter
    ? evaluateCarparkDifficulty(park, customDifficultyMap)
    : null;

  const metaChips = [
    `步程 ~${walkText} (${walkMin}分鐘)`,
    park.isStreetMeter
      ? '路邊咪錶'
      : park.isValetOnly
        ? '酒店純代客泊車'
        : park.isHotelCarpark
          ? '酒店自駕車場'
          : null,
    !park.isStreetMeter && park.heightLimit
      ? `限高 ${park.heightLimit}m`
      : !park.isStreetMeter && park.isOpenAirHeight
        ? '露天無限高'
        : null,
    diffInfo ? diffInfo.shortLabel || diffInfo.badgeText : null
  ].filter(Boolean);

  const feeSummary = park.hourlyRateText
    ? park.hourlyRateText.slice(0, 56) + (park.hourlyRateText.length > 56 ? '…' : '')
    : park.feeEval?.hasKnownFee
      ? park.feeEval.badgeText
      : park.isStreetMeter
        ? '$4 / 15分鐘（折合 $16/hr）'
        : '';

  const topCrownText =
    isTopPick && park.isCheapestPick
      ? `最平 ${park.feeEval?.shortPriceText || ''}`.trim()
      : '首選';

  return `
    <div class="hk-map-popup">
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
        feeSummary
          ? `<div class="hk-map-popup__fee">💰 ${escapeHtml(feeSummary)}</div>`
          : ''
      }
      <div class="hk-map-popup__actions">
        <a href="${escapeHtml(amapHref)}" ${amapTargetAttrs} class="hk-map-popup__btn hk-map-popup__btn--primary">高德路線</a>
        <a href="${escapeHtml(gmapsUrl)}" target="_blank" rel="noopener noreferrer" class="hk-map-popup__btn hk-map-popup__btn--sec">Google</a>
        <button type="button" data-map-jump-card="${escapeHtml(park.parkId)}" class="hk-map-popup__btn hk-map-popup__btn--sec">詳情 ↓</button>
      </div>
    </div>
  `;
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
    styleBtn.textContent =
      currentMapState.mapStyle === 'hk_official' ? '🌙 夜視圖' : '🇭🇰 街道圖';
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
      : '拖動地圖可「在此區域搵位」，或點擊標記睇即時吉位';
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

  mapInstance.on('moveend', () => {
    updateSearchAreaButtonVisibility();
  });

  mapInstance.on('popupopen', () => {
    updateSearchAreaButtonVisibility();
  });

  mapInstance.on('popupclose', () => {
    updateSearchAreaButtonVisibility();
  });

  // 點擊地圖空白處：若開啟咗「點圖選點」即刻切換目的地；否則彈出輕量「🎯 設此處為目的地搵位」確認氣泡
  mapInstance.on('click', (e) => {
    const { lat, lng } = e.latlng || {};
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;

    if (currentMapState.tapPickMode) {
      currentMapState.tapPickMode = false;
      syncToolbarButtonsUi();
      triggerMapDestinationPick(lat, lng, '地圖選點');
      return;
    }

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
  });

  // 代理氣泡內「詳情 ↓」與「設此處為目的地搵位」按鈕點擊
  container.addEventListener('click', (e) => {
    const jumpBtn = e.target.closest('[data-map-jump-card]');
    if (jumpBtn) {
      const parkId = jumpBtn.getAttribute('data-map-jump-card');
      if (parkId && typeof currentMapState.onScrollToCard === 'function') {
        currentMapState.onScrollToCard(parkId);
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

export function initParkingMap({ destination, radiusKm, onSelectDestination, onScrollToCard }) {
  currentMapState.destination = destination;
  currentMapState.radiusKm = radiusKm || 1;
  currentMapState.onSelectDestination = onSelectDestination;
  currentMapState.onScrollToCard = onScrollToCard;

  syncToolbarButtonsUi();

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
    styleBtn.addEventListener('click', () => {
      currentMapState.mapStyle =
        currentMapState.mapStyle === 'hk_official' ? 'dark' : 'hk_official';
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
  sortBy = 'smart',
  customDifficultyMap = {},
  recenter = false
}) {
  const prevDest = currentMapState.destination;
  const prevRadius = currentMapState.radiusKm;
  currentMapState.destination = destination;
  currentMapState.radiusKm = radiusKm;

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

  // 重新繪製附近停車場及路邊咪錶標記
  markersLayerGroup.clearLayers();
  markerByParkId.clear();

  rankedItems.forEach((park, index) => {
    if (!Number.isFinite(park.latitude) || !Number.isFinite(park.longitude)) return;

    const isTopPick =
      sortBy === 'cheapest'
        ? Boolean(park.isCheapestPick)
        : (sortBy === 'smart' && index === 0 && park.effectiveVacancyScore > 0) ||
          Boolean(park.isTopPick);
    const pinText = buildPinText(park, isTopPick, sortBy);
    const toneClass = getPinToneClass(park, isTopPick);

    const icon = L.divIcon({
      className: 'hk-carpark-icon-wrap',
      html: `<div class="hk-pin ${toneClass}">
               <span class="hk-pin__text">${escapeHtml(pinText)}</span>
             </div>`,
      iconSize: null,
      iconAnchor: [28, 30],
      popupAnchor: [0, -28]
    });

    const marker = L.marker([park.latitude, park.longitude], {
      icon,
      zIndexOffset: isTopPick ? 950 : Math.max(100, 700 - index * 8)
    });

    marker.bindPopup(buildPopupHtml(park, isTopPick, customDifficultyMap), {
      maxWidth: 275,
      minWidth: 225,
      className: 'hk-leaflet-popup'
    });

    marker.addTo(markersLayerGroup);
    markerByParkId.set(park.parkId, marker);
  });

  if (recenter || destChanged || radiusChanged) {
    currentMapState.suppressMovePrompt = true;
    map.setView([destination.lat, destination.lon], radiusKmToZoom(radiusKm), {
      animate: true
    });
    setTimeout(() => {
      map.invalidateSize();
      currentMapState.suppressMovePrompt = false;
      updateSearchAreaButtonVisibility();
    }, 320);
  }
}

export function invalidateParkingMapSize() {
  if (!mapInstance) return;
  setTimeout(() => mapInstance.invalidateSize(), 60);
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
    const marker = markerByParkId.get(parkId);
    if (marker) {
      const latLng = marker.getLatLng();
      currentMapState.suppressMovePrompt = true;
      map.setView(latLng, Math.max(map.getZoom(), 17), { animate: false });
      marker.openPopup();
      setTimeout(() => {
        currentMapState.suppressMovePrompt = false;
        updateSearchAreaButtonVisibility();
      }, 350);
    }
  }, 90);
}
