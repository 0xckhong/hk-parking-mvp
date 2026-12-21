import {
  RADIUS_OPTIONS,
  DEFAULT_RADIUS_KM,
  SORT_OPTIONS,
  VENUE_TYPE_OPTIONS,
  MAP_CATEGORY_PILLS,
  VEHICLE_PROFILE_OPTIONS,
  WEEKDAY_OPTIONS,
  HALF_HOUR_OPTIONS,
  FEATURE_FLAGS
} from './config.js';
import {
  loadFavorites,
  addFavorite,
  removeFavorite,
  restoreDefaultFavorites,
  loadLastDestination,
  saveLastDestination,
  loadCustomFeeNotes,
  saveCustomFeeNote,
  loadCustomDifficultyMap,
  saveCustomDifficulty,
  saveLocalSupabaseConfig,
  loadVehicleProfile,
  saveVehicleProfile,
  loadOnlyWithVacancy,
  saveOnlyWithVacancy
} from './storage.js';
import {
  filterAndSortCarparks,
  formatDistanceText,
  calculateHaversineKm,
  evaluateEffectiveHourlyFee,
  buildAmapUrl,
  buildAmapNativeUrl,
  buildGoogleMapsUrl
} from './scoring.js';
import {
  fetchMergedCarparks,
  searchHongKongLocations,
  getAllPublicToiletItems
} from './api.js';
import { HK_ISLAND_HUB_CANDIDATES } from './hkIslandData.js';
import {
  getCurrentHktDayAndSlot,
  formatDayAndSlotLabel,
  validateFrontendAnonKey,
  getActiveSupabaseConfig,
  clearPredictionCache,
  fetchSlotPredictions
} from './predictions.js';
import {
  fetchBatchWalkingRoutes,
  buildGoogleWalkingUrl
} from './walking.js';
import {
  getCachedLiveFeeResult,
  lookupLiveParkingFee
} from './liveFeeLookup.js';
import {
  AI_QUICK_PROMPTS,
  loadLocalAiConfig,
  saveLocalAiConfig,
  requestParkingStrategyAnalysis
} from './aiAdvisor.js';
import { fetchNearbyMeteredClusters } from './meters.js';
import { discoverNearbyOsmCarparks } from './osmCarparks.js';
import {
  initParkingMap,
  updateParkingMapMarkers,
  focusParkOnMap,
  invalidateParkingMapSize,
  setParkingMapTileStyle,
  panMapToCoords,
  updateMapAlertMarkers
} from './mapView.js';
import {
  ALERT_CATEGORY_TABS,
  fetchTdSpecialTrafficNews,
  loadDriverAlerts,
  addDriverAlert,
  removeDriverAlert,
  getActiveMapAlerts,
  buildWhatsAppAlertShareUrl
} from './alerts.js';
import {
  fetchVenueEventsSchedule,
  evaluateEventSurgeForDestination,
  getActiveEventVenueMapPins
} from './eventAlerts.js';
import {
  toggleCantoneseVoiceInput,
  stopCantoneseVoiceInput,
  speakCantoneseText,
  stopVoiceSpeaking
} from './voiceAi.js';
import { ICONS } from './icons.js';
import {
  SKINS_REGISTRY,
  getSkinMeta,
  loadSavedSkinId,
  applySkinToDocument,
  cycleNextSkin
} from './skins.js';

const initialHkt = getCurrentHktDayAndSlot();

const state = {
  carparks: [],
  streetMeters: [],
  metersLoading: false,
  venueType: 'all', // 'all' | 'carpark' | 'meter'
  activeTab: 'map', // 'home' | 'map' | 'ai' | 'alerts' | 'settings'
  activeCategory: 'all', // 'all' | 'carpark' | 'meter' | 'perk' | 'ev' | 'night' | 'motorcycle' | 'toilet'
  onlyWithVacancy: loadOnlyWithVacancy(),
  vehicleProfile: loadVehicleProfile(),
  perkSearchQuery: '',
  tdAlerts: [],
  driverAlerts: loadDriverAlerts(),
  scheduleEvents: [],
  activeEventAlert: null,
  dismissedEventKey: '',
  alertsLoading: false,
  alertFilter: 'all',
  voiceTriggeredSpeak: false,
  syncedAt: null,
  isSyncing: false,
  activeSkinId: loadSavedSkinId(),
  skinDrawerOpen: false,
  destination: loadLastDestination(),
  favorites: loadFavorites(),
  customFeeNotes: loadCustomFeeNotes(),
  customDifficultyMap: loadCustomDifficultyMap(),
  editingFeeParkId: null,
  radiusKm: DEFAULT_RADIUS_KM,
  sortBy: 'smart',
  searchCandidates: [],
  // Phase 2: 預計到達時間及歷史預測狀態
  arrivalMode: 'now', // 'now' | 'scheduled'
  etaDayOfWeek: initialHkt.dayOfWeek,
  etaHourSlot: 28, // 預設 14:00 方便一鍵查看日間高峰預測
  predictionsMap: new Map(),
  predictionStatus: 'unconfigured',
  predictionLoading: false,
  // 卡片內嵌按需即查時租/優惠狀態（免跳出 App）
  expandedFeeParkIds: new Set(),
  loadingFeeParkIds: new Set(),
  // 地圖優先排版與按需列表／抽屜狀態
  listOpen: false,
  quickHubOpen: false,
  filtersOpen: false,
  lastCountSummary: '',
  lastTotalCount: 0,
  // Phase 3: AI 泊車策略與自然語言問答狀態
  aiPanelOpen: false,
  aiLoading: false,
  aiResult: null,
  aiActivePromptId: 'overall',
  aiQuestion: ''
};

// DOM References
const els = {
  syncDot: document.getElementById('syncDot'),
  syncStatusText: document.getElementById('syncStatusText'),
  skinToggleBtn: document.getElementById('skinToggleBtn'),
  skinCurrentLabel: document.getElementById('skinCurrentLabel'),
  skinHeaderCycleBtn: document.getElementById('skinHeaderCycleBtn'),
  skinPickerDrawer: document.getElementById('skinPickerDrawer'),
  skinQuickCycleBtn: document.getElementById('skinQuickCycleBtn'),
  skinGridContainer: document.getElementById('skinGridContainer'),
  refreshBtn: document.getElementById('refreshBtn'),
  refreshIcon: document.getElementById('refreshIcon'),
  refreshBtnLabel: document.getElementById('refreshBtnLabel'),

  searchForm: document.getElementById('searchForm'),
  searchInput: document.getElementById('searchInput'),
  clearSearchBtn: document.getElementById('clearSearchBtn'),
  searchSubmitBtn: document.getElementById('searchSubmitBtn'),
  searchCandidatesBox: document.getElementById('searchCandidatesBox'),
  locationFeedback: document.getElementById('locationFeedback'),

  gpsBtn: document.getElementById('gpsBtn'),
  gpsBtnText: document.getElementById('gpsBtnText'),
  openSaveFavBtn: document.getElementById('openSaveFavBtn'),
  toggleQuickHubBtn: document.getElementById('toggleQuickHubBtn'),
  quickHubDrawer: document.getElementById('quickHubDrawer'),
  toggleFiltersBtn: document.getElementById('toggleFiltersBtn'),
  toggleFiltersBtnLabel: document.getElementById('toggleFiltersBtnLabel'),
  filtersDrawer: document.getElementById('filtersDrawer'),
  saveFavForm: document.getElementById('saveFavForm'),
  saveFavCoords: document.getElementById('saveFavCoords'),
  favAliasInput: document.getElementById('favAliasInput'),
  cancelSaveFavBtn: document.getElementById('cancelSaveFavBtn'),

  favoritesContainer: document.getElementById('favoritesContainer'),
  hkIslandZonesContainer: document.getElementById('hkIslandZonesContainer'),
  restorePresetsBtn: document.getElementById('restorePresetsBtn'),
  activeDestName: document.getElementById('activeDestName'),
  activeDestCoords: document.getElementById('activeDestCoords'),

  etaNowBtn: document.getElementById('etaNowBtn'),
  etaScheduledBtn: document.getElementById('etaScheduledBtn'),
  etaPickerPanel: document.getElementById('etaPickerPanel'),
  etaActiveSlotLabel: document.getElementById('etaActiveSlotLabel'),
  etaWeekdayTabs: document.getElementById('etaWeekdayTabs'),
  etaTimeSelect: document.getElementById('etaTimeSelect'),
  etaQuickSlots: document.getElementById('etaQuickSlots'),

  openSupabaseCfgBtn: document.getElementById('openSupabaseCfgBtn'),
  supabaseCfgForm: document.getElementById('supabaseCfgForm'),
  supabaseCfgStatusBadge: document.getElementById('supabaseCfgStatusBadge'),
  supabaseUrlInput: document.getElementById('supabaseUrlInput'),
  supabaseAnonKeyInput: document.getElementById('supabaseAnonKeyInput'),
  supabaseCfgAlert: document.getElementById('supabaseCfgAlert'),
  clearSupabaseCfgBtn: document.getElementById('clearSupabaseCfgBtn'),
  closeSupabaseCfgBtn: document.getElementById('closeSupabaseCfgBtn'),

  venueTypeTabs: document.getElementById('venueTypeTabs'),
  radiusTabs: document.getElementById('radiusTabs'),
  sortTabs: document.getElementById('sortTabs'),
  resultSummaryText: document.getElementById('resultSummaryText'),
  activeFilterSummary: document.getElementById('activeFilterSummary'),
  toggleListBtn: document.getElementById('toggleListBtn'),
  toggleListBtnLabel: document.getElementById('toggleListBtnLabel'),
  toggleListChevron: document.getElementById('toggleListChevron'),
  mapEmptyOverlay: document.getElementById('mapEmptyOverlay'),
  mapEmptyText: document.getElementById('mapEmptyText'),
  mapExpandRadiusBtn: document.getElementById('mapExpandRadiusBtn'),
  aiAnalyzeBtn: document.getElementById('aiAnalyzeBtn'),
  aiAnalyzeBtnText: document.getElementById('aiAnalyzeBtnText'),
  aiAdvisorPanel: document.getElementById('aiAdvisorPanel'),
  aiDifficultyBadge: document.getElementById('aiDifficultyBadge'),
  aiQuickPrompts: document.getElementById('aiQuickPrompts'),
  aiSummaryText: document.getElementById('aiSummaryText'),
  aiAskForm: document.getElementById('aiAskForm'),
  aiQuestionInput: document.getElementById('aiQuestionInput'),
  aiAskSubmitBtn: document.getElementById('aiAskSubmitBtn'),
  toggleAiKeyCfgBtn: document.getElementById('toggleAiKeyCfgBtn'),
  aiKeyCfgForm: document.getElementById('aiKeyCfgForm'),
  aiProviderSelect: document.getElementById('aiProviderSelect'),
  aiModelInput: document.getElementById('aiModelInput'),
  aiApiKeyInput: document.getElementById('aiApiKeyInput'),
  clearAiKeyBtn: document.getElementById('clearAiKeyBtn'),
  aiProviderText: document.getElementById('aiProviderText'),
  closeAiPanelBtn: document.getElementById('closeAiPanelBtn'),
  refreshAiBtn: document.getElementById('refreshAiBtn'),
  apiErrorBox: document.getElementById('apiErrorBox'),
  apiErrorMessage: document.getElementById('apiErrorMessage'),
  retryApiBtn: document.getElementById('retryApiBtn'),
  carparkListSection: document.getElementById('carparkListSection'),
  listSectionHeading: document.getElementById('listSectionHeading'),
  closeListBtn: document.getElementById('closeListBtn'),
  carparkList: document.getElementById('carparkList'),

  // 5-Tab Navigation & Upgraded Driver Modules
  bottomTabNav: document.getElementById('bottomTabNav'),
  alertsNavBadge: document.getElementById('alertsNavBadge'),
  mapCategoryPills: document.getElementById('mapCategoryPills'),
  mapVacancyOnlyBtn: document.getElementById('mapVacancyOnlyBtn'),
  eventSurgeBanner: document.getElementById('eventSurgeBanner'),
  homeDestTitle: document.getElementById('homeDestTitle'),
  homeJumpSearchBtn: document.getElementById('homeJumpSearchBtn'),
  homeVoiceAiHero: document.getElementById('homeVoiceAiHero'),
  homeUtilityGrid: document.getElementById('homeUtilityGrid'),
  homeNearbyCarousel: document.getElementById('homeNearbyCarousel'),
  homeViewAllMapBtn: document.getElementById('homeViewAllMapBtn'),
  homePerksSection: document.getElementById('homePerksSection'),
  homePerksOnMapBtn: document.getElementById('homePerksOnMapBtn'),
  perkSearchInput: document.getElementById('perkSearchInput'),
  homePerksList: document.getElementById('homePerksList'),

  aiVoiceBtn: document.getElementById('aiVoiceBtn'),
  aiVoiceBtnIcon: document.getElementById('aiVoiceBtnIcon'),
  aiVoiceBtnLabel: document.getElementById('aiVoiceBtnLabel'),
  aiSpeakBtn: document.getElementById('aiSpeakBtn'),
  aiVoiceStatus: document.getElementById('aiVoiceStatus'),

  refreshAlertsBtn: document.getElementById('refreshAlertsBtn'),
  openTicketReportBtn: document.getElementById('openTicketReportBtn'),
  openRoadReportBtn: document.getElementById('openRoadReportBtn'),
  driverReportForm: document.getElementById('driverReportForm'),
  driverReportHeading: document.getElementById('driverReportHeading'),
  cancelReportBtn: document.getElementById('cancelReportBtn'),
  reportTypeSelect: document.getElementById('reportTypeSelect'),
  reportStreetInput: document.getElementById('reportStreetInput'),
  reportNoteInput: document.getElementById('reportNoteInput'),
  alertCategoryTabs: document.getElementById('alertCategoryTabs'),
  alertsFeedList: document.getElementById('alertsFeedList'),
  vehicleProfileTabs: document.getElementById('vehicleProfileTabs')
};

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatTimeHHMMSS(date) {
  if (!(date instanceof Date)) return '--:--:--';
  return date.toLocaleTimeString('zh-HK', {
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit'
  });
}

function formatShortUpdate(rawStr) {
  if (!rawStr) return null;
  // 資料一線通 lastupdate 格式一般為 "2026-12-13 00:20:05"
  const parts = String(rawStr).trim().split(' ');
  if (parts.length >= 2) {
    return parts[1].slice(0, 5);
  }
  return null;
}

function getBadgeClasses(tone) {
  switch (tone) {
    case 'green':
      return {
        badge: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/50',
        number: 'text-emerald-400'
      };
    case 'blue':
      return {
        badge: 'bg-sky-500/20 text-sky-300 border-sky-500/50',
        number: 'text-sky-400'
      };
    case 'teal':
      return {
        badge: 'bg-teal-500/20 text-teal-300 border-teal-500/50',
        number: 'text-teal-300'
      };
    case 'yellow':
      return {
        badge: 'bg-amber-500/20 text-amber-300 border-amber-500/50',
        number: 'text-amber-400'
      };
    case 'red':
      return {
        badge: 'bg-rose-500/20 text-rose-300 border-rose-500/50',
        number: 'text-rose-400'
      };
    case 'closed':
      return {
        badge: 'bg-slate-900 text-slate-500 border-slate-800',
        number: 'text-slate-500'
      };
    case 'gray':
    case 'neutral':
    default:
      return {
        badge: 'bg-slate-800 text-slate-300 border-slate-700',
        number: 'text-slate-300'
      };
  }
}

function showFeedback(message, isError = false) {
  if (!message) {
    els.locationFeedback.classList.add('hidden');
    return;
  }
  els.locationFeedback.textContent = message;
  els.locationFeedback.className = `text-xs px-3 py-2 skin-subbox ${
    isError
      ? 'border-rose-500/50 text-rose-200'
      : 'border-emerald-500/40 text-emerald-200'
  }`;
  els.locationFeedback.classList.remove('hidden');
}

function renderSkinSwitcher() {
  const activeSkin = getSkinMeta(state.activeSkinId);
  if (els.skinCurrentLabel) {
    els.skinCurrentLabel.textContent = activeSkin.name;
  }
  if (!els.skinGridContainer) return;

  els.skinGridContainer.innerHTML = SKINS_REGISTRY.map((skin) => {
    const isActive = skin.id === activeSkin.id;
    return `
      <button
        type="button"
        data-select-skin="${escapeHtml(skin.id)}"
        class="text-left p-2.5 transition flex items-start gap-2.5 ${
          isActive ? 'skin-subbox ring-1' : 'skin-subbox opacity-80 hover:opacity-100'
        }"
        style="${
          isActive
            ? 'border-color: var(--skin-accent); box-shadow: 0 0 0 1px var(--skin-accent); background: var(--skin-accent-soft);'
            : ''
        }"
      >
        <span
          class="w-7 h-7 shrink-0 mt-0.5 flex items-center justify-center rounded-md"
          style="background: ${escapeHtml(skin.previewBg)}; border: 1.5px solid ${escapeHtml(skin.previewBorder)};"
        >
          <span class="w-2.5 h-2.5 rounded-full" style="background: ${escapeHtml(skin.previewAccent)};"></span>
        </span>
        <span class="min-w-0 flex-1 block">
          <span class="flex items-center justify-between gap-1">
            <span class="text-[10px] font-bold tracking-wider text-slate-400 skin-num">${escapeHtml(skin.codeTag || skin.id.toUpperCase())}</span>
            ${
              isActive
                ? `<span class="text-[10px] font-extrabold px-1.5 py-0.2 skin-top-pill skin-num">ON</span>`
                : ''
            }
          </span>
          <span class="block text-xs font-extrabold text-white truncate mt-0.5">${escapeHtml(skin.name)}</span>
          <span class="block text-[11px] text-slate-400 truncate">${escapeHtml(skin.subtitle)}</span>
        </span>
      </button>
    `;
  }).join('');
}

function getRawCategoryPool() {
  switch (state.activeCategory) {
    case 'carpark':
      return state.carparks;
    case 'meter':
      return state.streetMeters;
    case 'perk':
      return state.carparks.filter(
        (p) => Boolean(p.privilegeText && !p.isEpdEvSite && !p.isLandsdRegistry)
      );
    case 'ev':
      return state.carparks.filter(
        (p) => Boolean(p.hasEvCharging || p.evChargerInfo || p.extraDetails?.evSpaces > 0)
      );
    case 'night':
      return [
        ...state.streetMeters.filter((m) => m.meterOperatingCode !== 'H'),
        ...state.carparks.filter((p) =>
          /夜泊|夜間|\$1[0-6]\/hr/i.test(p.hourlyRateText || '')
        )
      ];
    case 'motorcycle':
      return state.carparks.filter((p) => Boolean(p.motorcycleInfo?.hasMotorcycle));
    case 'toilet':
      return getAllPublicToiletItems();
    case 'all':
    default:
      return [...state.carparks, ...state.streetMeters];
  }
}

function hasLiveVacancyData(park) {
  if (!park) return false;
  if (park.isToiletPoi) return true;
  if (state.activeCategory === 'motorcycle') {
    const mv = park.motorcycleInfo?.vacancyEval;
    return Boolean(
      mv &&
      mv.vacancyType === 'A' &&
      typeof mv.rawVacancy === 'number' &&
      mv.rawVacancy >= 0
    );
  }
  if (park.isLandsdRegistry || park.isEpdEvSite) return false;
  const ve = park.vacancyEval;
  if (ve) {
    if (ve.vacancyType === 'A' && typeof ve.rawVacancy === 'number' && ve.rawVacancy >= 0) {
      return true;
    }
    if (ve.vacancyType === 'B' && typeof ve.rawVacancy === 'number' && ve.rawVacancy >= 0) {
      return true;
    }
  }
  if (state.arrivalMode === 'scheduled') {
    const pred =
      state.predictionsMap.get(park.parkId) ||
      (park.predictionParkId ? state.predictionsMap.get(park.predictionParkId) : null);
    if (pred && pred.sampleCount >= 1) return true;
  }
  return false;
}

function getActiveCandidatePool() {
  const rawPool = getRawCategoryPool();
  if (!state.onlyWithVacancy || state.activeCategory === 'toilet') {
    return rawPool;
  }
  return rawPool.filter(hasLiveVacancyData);
}

function renderVacancyOnlyBtnUi() {
  if (!els.mapVacancyOnlyBtn) return;
  const active = Boolean(state.onlyWithVacancy);
  els.mapVacancyOnlyBtn.setAttribute('aria-pressed', active ? 'true' : 'false');
  els.mapVacancyOnlyBtn.className = `shrink-0 px-2 py-1 text-[11px] font-bold border transition whitespace-nowrap ${
    active ? 'skin-seg-active' : 'skin-btn-secondary'
  }`;
  els.mapVacancyOnlyBtn.textContent = active ? '✅ 僅有空位' : '👁️ 僅有空位';
}

function updateHeaderSyncSummary() {
  if (!state.syncedAt) return;
  const meterSuffix =
    FEATURE_FLAGS.enableStreetMeters && state.streetMeters.length > 0
      ? ` + ${state.streetMeters.length} 組錶位`
      : '';
  els.syncStatusText.textContent = `已同步 ${formatTimeHHMMSS(state.syncedAt)} · 全港 ${state.carparks.length} 場${meterSuffix}`;
}

function renderListToggleUi() {
  if (els.carparkListSection) {
    els.carparkListSection.classList.toggle('hidden', !state.listOpen);
  }
  if (els.toggleListBtn) {
    els.toggleListBtn.setAttribute('aria-expanded', state.listOpen ? 'true' : 'false');
    els.toggleListBtn.className = `${
      state.listOpen ? 'skin-btn-secondary' : 'skin-btn-primary'
    } flex-1 min-h-[44px] px-4 text-sm font-extrabold flex items-center justify-center gap-2 active:scale-[0.98] transition`;
  }
  if (els.toggleListBtnLabel) {
    if (state.lastCountSummary) {
      els.toggleListBtnLabel.textContent = state.listOpen
        ? `收起列表（${state.lastCountSummary}）`
        : `展開列表（${state.lastCountSummary}）`;
    } else {
      els.toggleListBtnLabel.textContent = state.listOpen ? '收起列表' : '展開停車場列表';
    }
  }
  if (els.toggleListChevron) {
    els.toggleListChevron.textContent = state.listOpen ? '▲' : '▾';
  }
}

function setListOpen(isOpen, { scroll = false } = {}) {
  state.listOpen = Boolean(isOpen);
  renderListToggleUi();
  if (state.listOpen && scroll && els.carparkListSection) {
    requestAnimationFrame(() => {
      els.carparkListSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  }
}

function renderDrawerStates() {
  if (els.quickHubDrawer) {
    els.quickHubDrawer.classList.toggle('hidden', !state.quickHubOpen);
  }
  if (els.toggleQuickHubBtn) {
    els.toggleQuickHubBtn.setAttribute('aria-expanded', state.quickHubOpen ? 'true' : 'false');
    els.toggleQuickHubBtn.className = `${
      state.quickHubOpen ? 'skin-seg-active font-extrabold' : 'skin-btn-secondary font-bold'
    } min-h-[38px] px-1.5 text-[11px] flex items-center justify-center gap-1 active:scale-[0.98] transition whitespace-nowrap`;
    els.toggleQuickHubBtn.innerHTML = `<span>${state.quickHubOpen ? '常用分區 ▲' : '常用分區 ▾'}</span>`;
  }

  if (els.filtersDrawer) {
    els.filtersDrawer.classList.toggle('hidden', !state.filtersOpen);
  }
  const hasCustomFilter =
    state.radiusKm !== DEFAULT_RADIUS_KM ||
    state.sortBy !== 'smart' ||
    state.arrivalMode === 'scheduled';

  if (els.toggleFiltersBtn) {
    els.toggleFiltersBtn.setAttribute('aria-expanded', state.filtersOpen ? 'true' : 'false');
    els.toggleFiltersBtn.className = `${
      state.filtersOpen ? 'skin-seg-active font-extrabold' : 'skin-btn-secondary font-bold'
    } min-h-[38px] px-1.5 text-[11px] flex items-center justify-center gap-1 active:scale-[0.98] transition whitespace-nowrap`;
  }
  if (els.toggleFiltersBtnLabel) {
    els.toggleFiltersBtnLabel.textContent = hasCustomFilter ? '篩選 ●' : '篩選';
  }

  if (els.activeFilterSummary) {
    const radiusLabel =
      RADIUS_OPTIONS.find((r) => r.km === state.radiusKm)?.label ||
      `${state.radiusKm}公里`;
    const sortLabel =
      SORT_OPTIONS.find((s) => s.id === state.sortBy)?.label || '綜合推薦';
    const etaPart =
      state.arrivalMode === 'scheduled'
        ? ` · ${formatDayAndSlotLabel(state.etaDayOfWeek, state.etaHourSlot)}`
        : '';
    const vacPart =
      state.onlyWithVacancy && state.activeCategory !== 'toilet'
        ? ' · 僅有空位'
        : '';
    els.activeFilterSummary.textContent = `${radiusLabel} · ${sortLabel}${etaPart}${vacPart}`;
  }
}

function selectSkin(skinId) {
  const prevSkin = getSkinMeta(state.activeSkinId);
  const skin = applySkinToDocument(skinId);
  state.activeSkinId = skin.id;
  if (skin.isLight) {
    setParkingMapTileStyle('modern_light');
  } else if (prevSkin?.isLight) {
    setParkingMapTileStyle('dark');
  }
  renderSkinSwitcher();
  renderMapCategoryPills();
  renderVacancyOnlyBtnUi();
  renderVehicleProfileTabs();
  renderFavorites();
  renderHkIslandZoneChips();
  renderControlTabs();
  renderEtaControls();
  renderAiQuickPrompts();
  renderCarparkCards();
  renderAlertsTab();
}

function switchAppTab(tabId) {
  const validTabs = ['home', 'map', 'ai', 'alerts', 'settings'];
  const target = validTabs.includes(tabId) ? tabId : 'map';
  state.activeTab = target;

  document.querySelectorAll('[data-tab-panel]').forEach((panel) => {
    const pid = panel.getAttribute('data-tab-panel');
    panel.classList.toggle('hidden', pid !== target);
  });

  if (els.bottomTabNav) {
    els.bottomTabNav.querySelectorAll('[data-switch-tab]').forEach((btn) => {
      const bid = btn.getAttribute('data-switch-tab');
      const active = bid === target;
      btn.classList.toggle('is-active', active);
      if (active) {
        btn.setAttribute('aria-current', 'page');
      } else {
        btn.removeAttribute('aria-current');
      }
    });
  }

  if (target === 'map') {
    invalidateParkingMapSize();
  } else if (target === 'home') {
    renderHomeDashboard();
  } else if (target === 'ai') {
    state.aiPanelOpen = true;
    els.aiAdvisorPanel?.classList.remove('hidden');
    if (!state.aiResult && !state.aiLoading) {
      runAiStrategyAnalysis(state.aiQuestion);
    }
  } else if (target === 'alerts') {
    renderAlertsTab();
    if (state.tdAlerts.length === 0 && !state.alertsLoading) {
      refreshTrafficAndDriverAlerts();
    }
  } else if (target === 'settings') {
    renderSkinSwitcher();
    renderVehicleProfileTabs();
  }
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function setActiveCategory(catId, { jumpToMap = false } = {}) {
  const exists = MAP_CATEGORY_PILLS.some((c) => c.id === catId);
  state.activeCategory = exists ? catId : 'all';
  state.venueType =
    catId === 'carpark' ? 'carpark' : catId === 'meter' ? 'meter' : 'all';

  if (
    (catId === 'meter' || catId === 'night' || catId === 'all') &&
    FEATURE_FLAGS.enableStreetMeters &&
    state.streetMeters.length === 0 &&
    !state.metersLoading
  ) {
    refreshNearbyStreetMeters();
  }

  renderMapCategoryPills();
  renderControlTabs();
  renderCarparkCards();
  if (jumpToMap && state.activeTab !== 'map') {
    switchAppTab('map');
  }
}

function renderMapCategoryPills() {
  if (!els.mapCategoryPills) return;
  els.mapCategoryPills.innerHTML = MAP_CATEGORY_PILLS.map((cat) => {
    const active = state.activeCategory === cat.id;
    return `
      <button
        type="button"
        role="tab"
        aria-selected="${active ? 'true' : 'false'}"
        data-map-cat="${escapeHtml(cat.id)}"
        class="map-cat-pill ${active ? 'is-active' : ''}"
      >
        <span>${cat.icon}</span>
        <span>${escapeHtml(cat.label)}</span>
      </button>
    `;
  }).join('');
}

function renderVehicleProfileTabs() {
  if (!els.vehicleProfileTabs) return;
  els.vehicleProfileTabs.innerHTML = VEHICLE_PROFILE_OPTIONS.map((opt) => {
    const active = state.vehicleProfile === opt.id;
    return `
      <button
        type="button"
        data-vehicle-profile="${escapeHtml(opt.id)}"
        class="min-h-[42px] px-3 text-xs border transition text-left flex items-center justify-between ${
          active ? 'skin-seg-active font-extrabold' : 'skin-seg-idle font-bold'
        }"
      >
        <span>${escapeHtml(opt.label)}</span>
        ${active ? '<span class="text-[10px]">✓</span>' : ''}
      </button>
    `;
  }).join('');
}

function renderHomeDashboard() {
  if (els.homeDestTitle) {
    els.homeDestTitle.textContent = state.destination.label;
  }
  if (!els.homeNearbyCarousel || !els.homePerksList) return;

  const { dayOfWeek, hourSlot } = getTargetPredictionDayAndSlot();
  const isScheduled = state.arrivalMode === 'scheduled';

  // 1. 附近精選車場橫向滑動卡（首 8 個車場）
  const nearbyRanked = filterAndSortCarparks(
    state.carparks,
    state.destination.lat,
    state.destination.lon,
    Math.max(state.radiusKm, 1.5),
    'smart',
    state.destination.label,
    {
      arrivalMode: state.arrivalMode,
      dayOfWeek,
      hourSlot,
      predictionsMap: state.predictionsMap,
      customDifficultyMap: state.customDifficultyMap,
      customFeeNotes: state.customFeeNotes,
      getCachedFeeFn: getCachedLiveFeeResult
    }
  ).slice(0, 8);

  if (nearbyRanked.length === 0) {
    els.homeNearbyCarousel.innerHTML = `
      <div class="skin-subbox p-3 text-xs text-slate-400 w-full">正在同步附近停車場資料...</div>
    `;
  } else {
    els.homeNearbyCarousel.innerHTML = nearbyRanked
      .map((p) => {
        const distTxt = formatDistanceText(p.walkDistKm ?? p.distKm ?? 0);
        const priceTxt = p.feeEval?.hasKnownFee
          ? `${p.feeEval.shortPriceText} 每小時`
          : p.hourlyRateText
            ? p.hourlyRateText.slice(0, 14)
            : '時租參考現場';
        const vacEval = p.vacancyEval || {};
        const vacStyles = getBadgeClasses(vacEval.tone);
        const vacShort =
          vacEval.vacancyType === 'A' && vacEval.rawVacancy >= 0
            ? vacEval.rawVacancy === 0
              ? '已滿'
              : `${vacEval.rawVacancy}位`
            : vacEval.mainValue || '開放';
        return `
          <button
            type="button"
            data-home-focus-park="${escapeHtml(p.parkId)}"
            class="home-nearby-card skin-card p-3 text-left space-y-1.5 active:scale-[0.98] transition"
          >
            <div class="flex items-start justify-between gap-1.5">
              <span class="text-xs font-extrabold text-white truncate flex-1">${escapeHtml(p.name)}</span>
              <span class="skin-chip px-1.5 py-0.5 border text-[10px] font-bold shrink-0 ${vacStyles.badge}">${escapeHtml(vacShort)}</span>
            </div>
            <div class="text-[11px] text-slate-400 skin-num">${escapeHtml(distTxt)} · ${escapeHtml(p.difficultyEval?.shortLabel || '標準車位')}</div>
            <div class="text-sm font-black text-emerald-400 skin-num">${escapeHtml(priceTxt)}</div>
          </button>
        `;
      })
      .join('');
  }

  // 2. 商場免泊及泊車轉乘優惠速查（支援關鍵字過濾）
  const q = state.perkSearchQuery.trim().toLowerCase();
  const perkParks = state.carparks
    .filter((p) => p.privilegeText && !p.isEpdEvSite && !p.isLandsdRegistry)
    .map((p) => ({
      park: p,
      distKm: calculateHaversineKm(
        state.destination.lat,
        state.destination.lon,
        p.latitude,
        p.longitude
      )
    }))
    .filter(({ park }) => {
      if (!q) return true;
      return `${park.name} ${park.district} ${park.privilegeText} ${(park.aliases || []).join(' ')}`
        .toLowerCase()
        .includes(q);
    })
    .sort((a, b) => a.distKm - b.distKm)
    .slice(0, q ? 20 : 8);

  if (perkParks.length === 0) {
    els.homePerksList.innerHTML = `<div class="text-xs text-slate-400 py-2">找不到相符商場免泊優惠，請試其他商場名或關鍵字。</div>`;
  } else {
    els.homePerksList.innerHTML = perkParks
      .map(({ park, distKm }) => {
        const fee = evaluateEffectiveHourlyFee(park, {
          dayOfWeek,
          hourSlot,
          isScheduled,
          customNote: state.customFeeNotes?.[park.parkId] || null,
          liveCachedFee: getCachedLiveFeeResult(park.parkId)
        });
        const vac = park.vacancyEval;
        const vacTag =
          vac?.vacancyType === 'A' && vac.rawVacancy >= 0
            ? vac.rawVacancy === 0
              ? '已滿'
              : `現有 ${vac.rawVacancy} 位`
            : vac?.mainValue || '開放';
        return `
          <button
            type="button"
            data-home-focus-park="${escapeHtml(park.parkId)}"
            class="skin-subbox w-full p-2.5 text-left space-y-1 hover:border-sky-400/50 transition block"
          >
            <div class="flex items-center justify-between gap-2">
              <span class="text-xs font-extrabold text-white truncate">${escapeHtml(park.name)}</span>
              <span class="text-[11px] font-bold text-emerald-300 shrink-0 skin-num">${escapeHtml(vacTag)}${fee.hasKnownFee ? ` · ${escapeHtml(fee.shortPriceText)}/hr` : ''}</span>
            </div>
            <div class="text-[11px] text-amber-200/95 leading-snug line-clamp-2">🏷️ ${escapeHtml(park.privilegeText)}</div>
            <div class="text-[10px] text-slate-400 skin-num">${escapeHtml(park.district || '香港')} · 距離 ${escapeHtml(formatDistanceText(distKm))} · 點擊於地圖開啟 ›</div>
          </button>
        `;
      })
      .join('');
  }
}

function getCombinedAlerts() {
  return [...state.driverAlerts, ...state.tdAlerts];
}

function renderEventSurgeBanner() {
  if (!els.eventSurgeBanner) return;
  const alert = evaluateEventSurgeForDestination({
    destination: state.destination,
    carparks: state.carparks,
    tdAlerts: state.tdAlerts,
    predictionsMap: state.predictionsMap,
    scheduleEvents: state.scheduleEvents,
    arrivalMode: state.arrivalMode,
    etaDayOfWeek: state.etaDayOfWeek,
    etaHourSlot: state.etaHourSlot
  });
  state.activeEventAlert = alert;

  const dismissToken = alert
    ? `${alert.venueKey}:${state.destination.lat.toFixed(3)},${state.destination.lon.toFixed(3)}`
    : '';
  if (!alert || state.dismissedEventKey === dismissToken) {
    els.eventSurgeBanner.classList.add('hidden');
    els.eventSurgeBanner.innerHTML = '';
    return;
  }

  const badgesHtml = (alert.badges || [])
    .map(
      (b) =>
        `<span class="px-1.5 py-0.5 rounded-full text-[10px] font-extrabold bg-amber-500/25 border border-amber-300/40">${escapeHtml(b)}</span>`
    )
    .join('');

  const reasonsHtml = (alert.reasons || [])
    .slice(0, 2)
    .map((r) => `<div class="text-[11px] leading-snug opacity-95">${escapeHtml(r)}</div>`)
    .join('');

  const escapeBtnsHtml = (alert.escapeOptions || [])
    .map(
      (opt, idx) => `
        <button
          type="button"
          data-event-escape-idx="${idx}"
          class="event-escape-chip"
        >🛡️ ${escapeHtml(opt.label)}</button>
      `
    )
    .join('');

  els.eventSurgeBanner.innerHTML = `
    <div class="flex items-start justify-between gap-2">
      <div class="min-w-0 space-y-1">
        <div class="flex items-center gap-1.5 flex-wrap">
          <span class="text-xs font-black tracking-tight">🎤 ${escapeHtml(alert.headline)}</span>
          ${badgesHtml}
        </div>
        ${reasonsHtml}
        <div class="text-[11px] opacity-85 leading-snug">${escapeHtml(alert.tip)}</div>
      </div>
      <button
        type="button"
        data-dismiss-event-banner="${escapeHtml(dismissToken)}"
        class="shrink-0 px-1.5 py-0.5 rounded text-xs font-bold opacity-80 hover:opacity-100"
        aria-label="收起活動爆場提示"
      >✕</button>
    </div>
    ${
      escapeBtnsHtml
        ? `<div class="flex items-center gap-1.5 flex-wrap pt-0.5">
             <span class="text-[10px] font-bold opacity-80 shrink-0">一鍵避塞：</span>
             ${escapeBtnsHtml}
           </div>`
        : ''
    }
  `;
  els.eventSurgeBanner.classList.remove('hidden');
}

function syncAlertsBadgeAndMapPins() {
  const combined = getCombinedAlerts();
  const eventMapPins = getActiveEventVenueMapPins({
    carparks: state.carparks,
    tdAlerts: state.tdAlerts,
    predictionsMap: state.predictionsMap,
    scheduleEvents: state.scheduleEvents
  });
  const activeMapAlerts = [...eventMapPins, ...getActiveMapAlerts(combined)];
  updateMapAlertMarkers(activeMapAlerts);

  if (els.alertsNavBadge) {
    const count = combined.length + eventMapPins.length;
    els.alertsNavBadge.textContent = count > 9 ? '9+' : String(count);
    els.alertsNavBadge.classList.toggle('hidden', count === 0);
  }
}

async function refreshTrafficAndDriverAlerts({ force = false } = {}) {
  state.driverAlerts = loadDriverAlerts();
  state.alertsLoading = true;
  if (state.activeTab === 'alerts') renderAlertsTab();

  const [tdList, schedList] = await Promise.all([
    fetchTdSpecialTrafficNews({ force }),
    fetchVenueEventsSchedule({ force })
  ]);
  state.tdAlerts = tdList;
  state.scheduleEvents = schedList;
  state.alertsLoading = false;
  syncAlertsBadgeAndMapPins();
  renderEventSurgeBanner();
  if (state.activeTab === 'alerts') renderAlertsTab();
}

function renderAlertsTab() {
  if (!els.alertCategoryTabs || !els.alertsFeedList) return;

  els.alertCategoryTabs.innerHTML = ALERT_CATEGORY_TABS.map((t) => {
    const active = state.alertFilter === t.id;
    return `
      <button
        type="button"
        data-alert-cat="${escapeHtml(t.id)}"
        class="shrink-0 px-3 py-1.5 rounded-full text-xs font-extrabold border transition ${
          active ? 'skin-seg-active' : 'skin-seg-idle'
        }"
      >${escapeHtml(t.label)}</button>
    `;
  }).join('');

  const all = getCombinedAlerts().filter((a) =>
    state.alertFilter === 'all' ? true : a.type === state.alertFilter
  );

  if (state.alertsLoading && all.length === 0) {
    els.alertsFeedList.innerHTML = `<div class="skin-card p-4 text-xs text-slate-400">正在同步運輸署特別交通消息...</div>`;
    return;
  }

  if (all.length === 0) {
    els.alertsFeedList.innerHTML = `
      <div class="skin-card p-5 text-center space-y-1.5">
        <div class="text-sm font-extrabold text-slate-200">此分類暫時無通報紀錄</div>
        <div class="text-xs text-slate-400">如發現附近有抄牌或突發封路，可按上方「🚨 抄牌報料」即時插釘提醒。</div>
      </div>
    `;
    return;
  }

  els.alertsFeedList.innerHTML = all
    .map((a) => {
      const toneCls =
        a.tone === 'red'
          ? 'bg-rose-500/20 text-rose-300 border-rose-500/40'
          : a.tone === 'amber'
            ? 'bg-amber-500/20 text-amber-300 border-amber-500/40'
            : 'bg-sky-500/20 text-sky-300 border-sky-500/40';
      const waUrl = buildWhatsAppAlertShareUrl(a);
      const hasCoords = Number.isFinite(a.lat) && Number.isFinite(a.lon);

      return `
        <article class="skin-card p-3.5 space-y-2">
          <div class="flex items-center justify-between gap-2">
            <span class="px-2 py-0.5 rounded-full text-[11px] font-extrabold border ${toneCls}">${escapeHtml(a.badge)}</span>
            <span class="text-[11px] text-slate-400 skin-num">${escapeHtml(a.timeText)}</span>
          </div>
          <div class="text-sm font-extrabold text-white leading-snug whitespace-pre-line">${escapeHtml(a.body || a.title)}</div>
          <div class="flex items-center justify-between gap-2 pt-1 text-xs">
            <span class="text-slate-400 truncate">📍 ${escapeHtml(a.streetLabel)}</span>
            <div class="shrink-0 flex items-center gap-1.5">
              ${
                hasCoords
                  ? `<button type="button" data-alert-locate="${a.lat},${a.lon}" class="skin-btn-secondary px-2.5 py-1 text-[11px] font-bold">地圖定位</button>`
                  : ''
              }
              <a href="${escapeHtml(waUrl)}" target="_blank" rel="noopener noreferrer" class="skin-btn-secondary px-2.5 py-1 text-[11px] font-bold text-emerald-300">轉發車友</a>
              ${
                a.source === 'driver'
                  ? `<button type="button" data-alert-delete="${escapeHtml(a.id)}" class="skin-btn-secondary px-2 py-1 text-[11px] text-slate-400 hover:text-rose-300">刪除</button>`
                  : ''
              }
            </div>
          </div>
        </article>
      `;
    })
    .join('');
}

function triggerCantoneseVoicePrompt() {
  toggleCantoneseVoiceInput({
    onStart: () => {
      if (els.aiVoiceBtnIcon) els.aiVoiceBtnIcon.textContent = '🔴';
      if (els.aiVoiceBtnLabel) els.aiVoiceBtnLabel.textContent = '正在聆聽廣東話... 再按停止';
      if (els.aiVoiceStatus) {
        els.aiVoiceStatus.textContent = '請直接講出你嘅泊車問題（例如：附近邊個場最平又有充電位？）';
      }
    },
    onInterim: (interimText) => {
      if (els.aiQuestionInput) els.aiQuestionInput.value = interimText;
      if (els.aiVoiceStatus) els.aiVoiceStatus.textContent = `識別中：「${interimText}」`;
    },
    onFinal: (finalText) => {
      if (els.aiQuestionInput) els.aiQuestionInput.value = finalText;
      if (els.aiVoiceStatus) els.aiVoiceStatus.textContent = `已識別廣東話：「${finalText}」· 正在分析並語音回覆...`;
      state.aiActivePromptId = 'custom';
      state.voiceTriggeredSpeak = true;
      runAiStrategyAnalysis(finalText);
    },
    onError: (errMsg) => {
      if (els.aiVoiceStatus) els.aiVoiceStatus.textContent = errMsg;
    },
    onEnd: () => {
      if (els.aiVoiceBtnIcon) els.aiVoiceBtnIcon.textContent = '🎙️';
      if (els.aiVoiceBtnLabel) els.aiVoiceBtnLabel.textContent = '按一下講廣東話問位（免費）';
    }
  });
}

function setDestination({ label, lat, lon, source = 'manual' }, promptSaveHint = false) {
  state.destination = {
    label,
    lat: Number(lat),
    lon: Number(lon),
    source
  };
  saveLastDestination(state.destination);
  renderActiveDestination();
  renderFavorites();
  renderHkIslandZoneChips();
  renderCarparkCards();
  refreshVisiblePredictions();
  refreshNearbyStreetMeters();
  refreshVisibleWalkingRoutes();
  refreshOsmSupplementalCarparks();
  if (state.aiPanelOpen) {
    runAiStrategyAnalysis(state.aiQuestion);
  }

  if (promptSaveHint) {
    showFeedback(`已切換至「${label}」，可按「收藏此目的地」自訂別名保存。`);
  }
}

function renderActiveDestination() {
  const { label, lat, lon } = state.destination;
  els.activeDestName.textContent = label;
  els.activeDestCoords.textContent = `${lat.toFixed(4)}, ${lon.toFixed(4)}`;
  if (els.homeDestTitle) els.homeDestTitle.textContent = label;
  if (els.reportStreetInput && !els.reportStreetInput.value) {
    els.reportStreetInput.value = label;
  }
}

function renderHkIslandZoneChips() {
  if (!els.hkIslandZonesContainer) return;
  const shortLabels = [
    { label: '中環 (ifc一二期/置地)', hubIdx: 1 },
    { label: '銅鑼灣 (希慎/利園1-3期)', hubIdx: 0 },
    { label: '金鐘／灣仔會展', hubIdx: 2 },
    { label: '太古／太古坊', hubIdx: 3 },
    { label: '北角 (北角匯1-3期)', hubIdx: 4 },
    { label: '上環／西環', hubIdx: 5 },
    { label: '黃竹坑／香港仔／數碼港', hubIdx: 6 },
    { label: '赤柱／淺水灣', hubIdx: 7 }
  ];

  els.hkIslandZonesContainer.innerHTML = '';
  shortLabels.forEach((item) => {
    const hub = HK_ISLAND_HUB_CANDIDATES[item.hubIdx];
    if (!hub) return;
    const isActive =
      Math.abs(hub.lat - state.destination.lat) < 0.0005 &&
      Math.abs(hub.lon - state.destination.lon) < 0.0005;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `skin-chip shrink-0 px-2.5 py-1.5 text-xs border transition ${
      isActive ? 'skin-seg-active font-extrabold' : 'skin-seg-idle font-semibold'
    }`;
    btn.textContent = item.label;
    btn.addEventListener('click', () => {
      showFeedback('');
      els.searchCandidatesBox.classList.add('hidden');
      state.quickHubOpen = false;
      renderDrawerStates();
      setDestination({
        label: item.label.split(' ')[0],
        lat: hub.lat,
        lon: hub.lon,
        source: 'hk-island-zone'
      });
    });
    els.hkIslandZonesContainer.appendChild(btn);
  });
}

function renderFavorites() {
  const favs = state.favorites;
  els.favoritesContainer.innerHTML = '';

  if (favs.length === 0) {
    els.restorePresetsBtn.classList.remove('hidden');
    els.favoritesContainer.innerHTML =
      '<span class="text-xs text-slate-500">尚未收藏常用地點，搜尋或定位後可按「收藏此目的地」。</span>';
    return;
  }

  els.restorePresetsBtn.classList.add('hidden');

  favs.forEach((fav, idx) => {
    const isActive =
      Math.abs(fav.lat - state.destination.lat) < 0.0002 &&
      Math.abs(fav.lon - state.destination.lon) < 0.0002 &&
      fav.alias === state.destination.label;

    const chip = document.createElement('div');
    chip.className = 'skin-subbox skin-chip inline-flex items-center text-xs font-semibold transition';
    if (isActive) {
      chip.style.background = 'var(--skin-accent-soft)';
      chip.style.borderColor = 'var(--skin-accent-border)';
      chip.style.color = '#ffffff';
    }

    const selectBtn = document.createElement('button');
    selectBtn.type = 'button';
    selectBtn.className = 'pl-2.5 pr-1.5 py-1.5 text-left truncate max-w-[190px]';
    selectBtn.textContent = fav.alias;
    selectBtn.addEventListener('click', () => {
      showFeedback('');
      els.searchCandidatesBox.classList.add('hidden');
      state.quickHubOpen = false;
      renderDrawerStates();
      setDestination({
        label: fav.alias,
        lat: fav.lat,
        lon: fav.lon,
        source: 'favorite'
      });
    });

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className =
      'pr-2 pl-1 py-1.5 text-slate-500 hover:text-rose-400 transition';
    delBtn.setAttribute('aria-label', `刪除收藏 ${fav.alias}`);
    delBtn.textContent = '✕';
    delBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      state.favorites = removeFavorite(idx);
      renderFavorites();
    });

    chip.appendChild(selectBtn);
    chip.appendChild(delBtn);
    els.favoritesContainer.appendChild(chip);
  });
}

function renderControlTabs() {
  // Venue type buttons (全部車位 / 停車場 / 路邊咪錶)
  if (els.venueTypeTabs) {
    els.venueTypeTabs.innerHTML = '';
    VENUE_TYPE_OPTIONS.forEach((opt) => {
      const active = state.venueType === opt.id;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `min-h-[38px] text-xs border transition inline-flex items-center justify-center gap-1 ${
        active ? 'skin-seg-active font-extrabold' : 'skin-seg-idle font-bold'
      }`;
      btn.innerHTML =
        opt.id === 'meter'
          ? `${ICONS.meter}<span>${escapeHtml(opt.label)}</span>`
          : `<span>${escapeHtml(opt.label)}</span>`;
      btn.addEventListener('click', () => {
        state.venueType = opt.id;
        renderControlTabs();
        renderCarparkCards();
        refreshVisibleWalkingRoutes();
        if (state.aiPanelOpen) {
          runAiStrategyAnalysis(state.aiQuestion);
        }
      });
      els.venueTypeTabs.appendChild(btn);
    });
  }

  // Radius buttons
  els.radiusTabs.innerHTML = '';
  RADIUS_OPTIONS.forEach((opt) => {
    const active = state.radiusKm === opt.km;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `min-h-[38px] text-xs border transition skin-num ${
      active ? 'skin-seg-active font-extrabold' : 'skin-seg-idle font-bold'
    }`;
    btn.textContent = opt.label;
    btn.addEventListener('click', () => {
      state.radiusKm = opt.km;
      renderControlTabs();
      renderCarparkCards();
      refreshVisiblePredictions();
      refreshNearbyStreetMeters();
      refreshVisibleWalkingRoutes();
    });
    els.radiusTabs.appendChild(btn);
  });

  // Sort buttons
  els.sortTabs.innerHTML = '';
  SORT_OPTIONS.forEach((opt) => {
    const active = state.sortBy === opt.id;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `min-h-[38px] px-1 text-xs border transition whitespace-nowrap ${
      active ? 'skin-seg-active font-extrabold' : 'skin-seg-idle font-bold'
    }`;
    btn.textContent = opt.label;
    btn.addEventListener('click', () => {
      state.sortBy = opt.id;
      renderControlTabs();
      renderCarparkCards();
    });
    els.sortTabs.appendChild(btn);
  });
}

function getTargetPredictionDayAndSlot() {
  if (state.arrivalMode === 'scheduled') {
    return {
      dayOfWeek: state.etaDayOfWeek,
      hourSlot: state.etaHourSlot
    };
  }
  return getCurrentHktDayAndSlot();
}

function renderEtaControls() {
  const isNow = state.arrivalMode === 'now';

  els.etaNowBtn.innerHTML = `${ICONS.bolt}<span>而家即時</span>`;
  els.etaNowBtn.className = `min-h-[38px] px-2 text-xs border transition inline-flex items-center justify-center gap-1.5 ${
    isNow ? 'skin-seg-active font-extrabold' : 'skin-seg-idle font-bold'
  }`;

  const schedText = formatDayAndSlotLabel(state.etaDayOfWeek, state.etaHourSlot);
  els.etaScheduledBtn.innerHTML = `${ICONS.calendar}<span class="truncate">${escapeHtml(
    isNow ? '預計到達時段' : schedText
  )}</span>`;
  els.etaScheduledBtn.className = `min-h-[38px] px-2 text-xs border transition inline-flex items-center justify-center gap-1.5 ${
    !isNow ? 'skin-seg-active font-extrabold' : 'skin-seg-idle font-bold'
  }`;

  els.etaPickerPanel.classList.toggle('hidden', isNow);
  els.etaActiveSlotLabel.textContent = schedText;

  // Render weekday 7-grid
  els.etaWeekdayTabs.innerHTML = '';
  WEEKDAY_OPTIONS.forEach((wk) => {
    const active = state.etaDayOfWeek === wk.value;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `min-h-[34px] text-xs border transition ${
      active ? 'skin-seg-active font-extrabold' : 'skin-seg-idle font-bold'
    }`;
    btn.textContent = wk.short.replace('周', '');
    btn.setAttribute('aria-label', wk.label);
    btn.addEventListener('click', () => {
      state.etaDayOfWeek = wk.value;
      renderEtaControls();
      renderCarparkCards();
      refreshVisiblePredictions();
    });
    els.etaWeekdayTabs.appendChild(btn);
  });

  // Populate 48 half-hour options once
  if (els.etaTimeSelect.options.length === 0) {
    HALF_HOUR_OPTIONS.forEach((opt) => {
      const optionEl = document.createElement('option');
      optionEl.value = String(opt.slot);
      optionEl.textContent = opt.label;
      els.etaTimeSelect.appendChild(optionEl);
    });
  }
  els.etaTimeSelect.value = String(state.etaHourSlot);

  // Render quick peak time pills (10:00, 12:30, 14:00, 18:30, 20:30)
  const quickPresets = [
    { slot: 20, label: '10:00' },
    { slot: 25, label: '12:30' },
    { slot: 28, label: '14:00' },
    { slot: 37, label: '18:30' },
    { slot: 41, label: '20:30' }
  ];
  els.etaQuickSlots.innerHTML = '';
  quickPresets.forEach((qp) => {
    const active = state.etaHourSlot === qp.slot;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `shrink-0 px-2.5 min-h-[34px] text-xs border transition skin-num ${
      active ? 'skin-seg-active font-extrabold' : 'skin-seg-idle font-semibold'
    }`;
    btn.textContent = qp.label;
    btn.addEventListener('click', () => {
      state.etaHourSlot = qp.slot;
      renderEtaControls();
      renderCarparkCards();
      refreshVisiblePredictions();
    });
    els.etaQuickSlots.appendChild(btn);
  });

  // Update gear icon badge color based on GitHub Auto-Stats / Supabase connection status
  const { url, anonKey } = getActiveSupabaseConfig();
  const configured = Boolean(url && anonKey);
  const githubAutoActive = state.predictionStatus === 'github_auto';
  els.openSupabaseCfgBtn.className = `shrink-0 min-h-[38px] px-2.5 text-xs transition flex items-center justify-center ${
    state.predictionStatus === 'security_blocked'
      ? 'skin-subbox border-rose-500/60 text-rose-300'
      : configured || githubAutoActive
        ? 'skin-subbox border-emerald-500/50 text-emerald-300'
        : 'skin-seg-idle text-slate-400 hover:text-slate-200'
  }`;
  els.supabaseCfgStatusBadge.textContent =
    state.predictionStatus === 'security_blocked'
      ? '金鑰安全攔截'
      : configured
        ? '已連接自建 Supabase'
        : 'GitHub 自動統計運行中';
}

async function refreshVisiblePredictions() {
  const combinedPool = [...state.carparks, ...state.streetMeters];
  if (combinedPool.length === 0) return;

  const { dayOfWeek, hourSlot } = getTargetPredictionDayAndSlot();
  const { url, anonKey } = getActiveSupabaseConfig();
  const useGithubAllHk = !(url && anonKey);

  // 使用 GitHub 滾動統計分支時為純記憶體查表，一次過為全港車場（連同圓方官方南北場獨立 ID 與後備 ID）計算預測
  const targetIds = useGithubAllHk
    ? [
        ...new Set(
          combinedPool
            .filter((p) => !p.isCuratedSupplement || p.predictionParkId)
            .flatMap((p) =>
              p.predictionParkId && p.predictionParkId !== p.parkId
                ? [p.parkId, p.predictionParkId]
                : [p.parkId]
            )
        )
      ]
    : [
        ...new Set(
          filterAndSortCarparks(
            combinedPool,
            state.destination.lat,
            state.destination.lon,
            Math.max(state.radiusKm, 3.5),
            'distance',
            state.destination.label
          ).flatMap((p) =>
            p.predictionParkId && p.predictionParkId !== p.parkId
              ? [p.parkId, p.predictionParkId]
              : [p.parkId]
          )
        )
      ];

  state.predictionLoading = true;
  const res = await fetchSlotPredictions(targetIds, dayOfWeek, hourSlot);
  state.predictionLoading = false;
  state.predictionStatus = res.status;
  state.predictionsMap = res.predictionsMap;

  renderEtaControls();
  renderCarparkCards();
}

let walkingReqSeq = 0;
async function refreshVisibleWalkingRoutes() {
  const pool = getActiveCandidatePool();
  if (pool.length === 0) return;

  const seq = ++walkingReqSeq;
  const { lat, lon, label } = state.destination;

  const targetDaySlot = getTargetPredictionDayAndSlot();
  const nearbyCandidates = filterAndSortCarparks(
    pool,
    lat,
    lon,
    state.radiusKm,
    state.sortBy,
    label,
    {
      arrivalMode: state.arrivalMode,
      dayOfWeek: targetDaySlot.dayOfWeek,
      hourSlot: targetDaySlot.hourSlot,
      predictionsMap: state.predictionsMap,
      customDifficultyMap: state.customDifficultyMap,
      customFeeNotes: state.customFeeNotes,
      getCachedFeeFn: getCachedLiveFeeResult
    }
  );

  const updated = await fetchBatchWalkingRoutes(lat, lon, nearbyCandidates, 25);
  if (updated && seq === walkingReqSeq) {
    renderCarparkCards();
  }
}

let meterReqSeq = 0;
async function refreshNearbyStreetMeters({ forceRefresh = false } = {}) {
  if (!FEATURE_FLAGS.enableStreetMeters) return;
  const seq = ++meterReqSeq;
  state.metersLoading = true;
  if (state.venueType === 'meter' && state.streetMeters.length === 0) {
    renderCarparkCards();
  }

  try {
    const clusters = await fetchNearbyMeteredClusters(
      state.destination.lat,
      state.destination.lon,
      Math.max(state.radiusKm, 2.0),
      { enabled: true, forceRefresh }
    );
    if (seq !== meterReqSeq) return;
    state.streetMeters = clusters;
    state.metersLoading = false;
    updateHeaderSyncSummary();
    renderCarparkCards();
    refreshVisiblePredictions();
    refreshVisibleWalkingRoutes();
  } catch (err) {
    console.warn('拉取新式路邊咪錶 CSV 略過:', err);
    if (seq === meterReqSeq) {
      state.metersLoading = false;
      renderCarparkCards();
    }
  }
}

let osmReqSeq = 0;
async function refreshOsmSupplementalCarparks() {
  if (state.carparks.length === 0) return;
  const seq = ++osmReqSeq;
  const { lat, lon } = state.destination;

  const extraOsmParks = await discoverNearbyOsmCarparks(lat, lon, state.carparks);
  if (extraOsmParks.length > 0) {
    state.carparks = [...state.carparks, ...extraOsmParks];
    updateHeaderSyncSummary();
    if (seq === osmReqSeq) {
      renderCarparkCards();
      refreshVisibleWalkingRoutes();
    }
  }
}

function buildInlineLiveFeeDrawerHtml(park, feeSearchUrl) {
  const isExpanded = state.expandedFeeParkIds.has(park.parkId);
  if (!isExpanded) return '';

  const isLoading = state.loadingFeeParkIds.has(park.parkId);
  const liveData = getCachedLiveFeeResult(park.parkId);
  const extra = park.extraDetails || {};

  const officialChips = [];
  if (extra.nature) officialChips.push(escapeHtml(extra.nature));
  if (extra.totalSpaces) officialChips.push(`共 ${extra.totalSpaces} 車位`);
  if (extra.evSpaces) officialChips.push(`EV充電 ${extra.evSpaces} 位`);
  if (extra.graceMinutes) officialChips.push(`寬限 ${extra.graceMinutes} 分鐘`);
  if (extra.monthlyRateText) officialChips.push(escapeHtml(extra.monthlyRateText));
  if (extra.contactNo) officialChips.push(`TEL ${escapeHtml(extra.contactNo)}`);

  const officialSection =
    officialChips.length > 0 || extra.paymentText
      ? `<div class="space-y-1.5 pb-2 border-b border-white/10">
           ${
             officialChips.length > 0
               ? `<div class="flex flex-wrap gap-1 text-[11px] text-slate-300">
                    ${officialChips
                      .map(
                        (c) =>
                          `<span class="skin-chip px-2 py-0.5 skin-subbox skin-num">${c}</span>`
                      )
                      .join('')}
                  </div>`
               : ''
           }
           ${
             extra.paymentText
               ? `<div class="text-[11px] text-slate-300"><span class="text-slate-400">付款方式：</span>${escapeHtml(
                   extra.paymentText
                 )}</div>`
               : ''
           }
         </div>`
      : '';

  let webSnippetsSection = '';
  if (isLoading) {
    webSnippetsSection = `
      <div class="py-2 flex items-center gap-2 text-sky-300 animate-pulse">
        ${ICONS.bolt}
        <span>正在即時檢索網上最新時租及泊車優惠（免跳出 App）...</span>
      </div>
    `;
  } else if (liveData && Array.isArray(liveData.snippets) && liveData.snippets.length > 0) {
    webSnippetsSection = `
      <div class="space-y-1.5">
        <div class="flex items-center justify-between text-[11px] font-semibold" style="color: var(--skin-accent)">
          <span>即時網上收費摘要（${escapeHtml(liveData.sourceLabel || '最新')}）</span>
          <span class="text-slate-500 font-normal skin-num">${escapeHtml(liveData.fetchedAtText || '')}</span>
        </div>
        <ul class="space-y-1 text-[11px] text-slate-200 leading-relaxed">
          ${liveData.snippets
            .map(
              (line) =>
                `<li class="pl-2 border-l-2 break-words" style="border-color: var(--skin-accent)">${escapeHtml(line)}</li>`
            )
            .join('')}
        </ul>
        <div class="flex items-center justify-between gap-2 pt-1">
          <button
            type="button"
            data-apply-live-fee="${escapeHtml(park.parkId)}"
            class="skin-btn-secondary px-2.5 py-1 text-[11px] font-semibold"
          >帶入備註編輯保存</button>
          <div class="flex items-center gap-2.5 text-[11px]">
            <button
              type="button"
              data-refresh-live-fee="${escapeHtml(park.parkId)}"
              class="hover:underline font-semibold"
              style="color: var(--skin-accent)"
            >重抓 ↻</button>
            <a
              href="${escapeHtml(extra.officialWebsite || feeSearchUrl)}"
              target="_blank"
              rel="noopener noreferrer"
              class="text-slate-400 hover:text-slate-200"
            >原頁 ↗</a>
          </div>
        </div>
      </div>
    `;
  } else {
    webSnippetsSection = `
      <div class="flex items-center justify-between gap-2 text-[11px] text-slate-400 pt-0.5">
        <span>暫未檢索到額外網上收費文字摘要，可按右側重新抓取或手動備註。</span>
        <div class="shrink-0 flex items-center gap-2">
          <button
            type="button"
            data-refresh-live-fee="${escapeHtml(park.parkId)}"
            class="hover:underline font-semibold"
            style="color: var(--skin-accent)"
          >重試 ↻</button>
          <a
            href="${escapeHtml(extra.officialWebsite || feeSearchUrl)}"
            target="_blank"
            rel="noopener noreferrer"
            class="text-slate-400 hover:text-slate-200"
          >網頁 ↗</a>
        </div>
      </div>
    `;
  }

  let difficultyReviewsSection = '';
  if (!isLoading && liveData) {
    const reviews = Array.isArray(liveData.difficultyReviews)
      ? liveData.difficultyReviews
      : [];
    if (reviews.length > 0) {
      difficultyReviewsSection = `
        <div class="space-y-1 pt-1.5 border-t border-white/10">
          <div class="text-[11px] text-amber-300 font-semibold flex items-center gap-1.5">${ICONS.steer}<span>網上車主闊窄／斜路實測短評</span></div>
          <ul class="space-y-1 text-[11px] text-slate-200 leading-relaxed">
            ${reviews
              .map(
                (r) =>
                  `<li class="pl-2 border-l-2 border-amber-500/50 break-words">${escapeHtml(r)}</li>`
              )
              .join('')}
          </ul>
        </div>
      `;
    } else {
      const hasPresetWarn =
        park.difficultyEval &&
        ['hell', 'hard', 'caution'].includes(park.difficultyEval.level);
      difficultyReviewsSection = `
        <div class="pt-1.5 border-t border-white/10 text-[11px] text-slate-400 flex items-center gap-1.5">
          ${ICONS.steer}
          <span>${
            hasPresetWarn
              ? '已載入上方車主社群／物理規格難泊提示，你亦可於下方自訂標記'
              : '網上車主負評檢索：暫未見「地獄／刮鈴」嚴重投訴紀錄'
          }</span>
        </div>
      `;
    }
  }

  const userDiffLevel = state.customDifficultyMap?.[park.parkId]?.level || '';
  const diffRatingControls = `
    <div class="pt-1.5 border-t border-white/10 flex items-center justify-between gap-1.5 flex-wrap">
      <span class="text-[11px] text-slate-400 inline-flex items-center gap-1">${ICONS.steer}<span>自評難泊度：</span></span>
      <div class="flex items-center gap-1 flex-wrap">
        ${[
          { id: 'easy', label: '好泊', dot: 'bg-emerald-400' },
          { id: 'normal', label: '一般', dot: 'bg-slate-400' },
          { id: 'hard', label: '偏窄', dot: 'bg-orange-400' },
          { id: 'hell', label: '地獄', dot: 'bg-rose-500' }
        ]
          .map((opt) => {
            const active = userDiffLevel === opt.id;
            return `<button
              type="button"
              data-rate-diff="${escapeHtml(park.parkId)}"
              data-diff-level="${active ? 'reset' : opt.id}"
              class="skin-chip inline-flex items-center gap-1 px-2 py-0.5 text-[11px] transition ${
                active
                  ? 'skin-seg-active font-extrabold'
                  : 'skin-seg-idle'
              }"
            ><span class="w-1.5 h-1.5 rounded-full ${opt.dot}"></span><span>${opt.label}</span></button>`;
          })
          .join('')}
      </div>
    </div>
  `;

  return `
    <div class="mt-2 pt-2 border-t border-white/10 space-y-2">
      ${officialSection}
      ${webSnippetsSection}
      ${difficultyReviewsSection}
      ${diffRatingControls}
    </div>
  `;
}

async function triggerCardLiveFeeLookup(parkId, { forceRefresh = false } = {}) {
  const park = state.carparks.find((p) => p.parkId === parkId);
  if (!park) return;

  if (!forceRefresh && state.expandedFeeParkIds.has(parkId) && !state.loadingFeeParkIds.has(parkId)) {
    state.expandedFeeParkIds.delete(parkId);
    renderCarparkCards();
    return;
  }

  state.expandedFeeParkIds.add(parkId);

  const cached = !forceRefresh ? getCachedLiveFeeResult(parkId) : null;
  if (cached) {
    renderCarparkCards();
    return;
  }

  state.loadingFeeParkIds.add(parkId);
  renderCarparkCards();

  try {
    await lookupLiveParkingFee(park, { forceRefresh });
  } finally {
    state.loadingFeeParkIds.delete(parkId);
    renderCarparkCards();
  }
}

function renderAiQuickPrompts() {
  if (!els.aiQuickPrompts) return;
  els.aiQuickPrompts.innerHTML = AI_QUICK_PROMPTS.map((qp) => {
    const active = state.aiActivePromptId === qp.id;
    return `
      <button
        type="button"
        data-ai-prompt="${escapeHtml(qp.id)}"
        class="skin-chip shrink-0 px-2.5 py-1 text-[11px] border transition ${
          active ? 'skin-seg-active font-extrabold' : 'skin-seg-idle font-semibold'
        }"
      >${escapeHtml(qp.label)}</button>
    `;
  }).join('');
}

async function runAiStrategyAnalysis(customQuestion = undefined) {
  if (!FEATURE_FLAGS.enableAiAdvisor) return;
  if (customQuestion !== undefined) {
    state.aiQuestion = String(customQuestion || '').trim();
  }
  state.aiPanelOpen = true;
  state.aiLoading = true;
  els.aiAdvisorPanel.classList.remove('hidden');
  renderAiQuickPrompts();
  els.aiSummaryText.textContent = '正在綜合即時空位、路邊雷達咪錶、步程及時租優惠分析最佳策略...';
  els.aiDifficultyBadge.textContent = '分析中';
  els.aiDifficultyBadge.className =
    'skin-chip px-2 py-0.5 text-[11px] font-bold bg-slate-800 text-slate-300';

  if (FEATURE_FLAGS.enableStreetMeters && state.streetMeters.length === 0 && !state.metersLoading) {
    await refreshNearbyStreetMeters();
  }

  const { dayOfWeek, hourSlot } = getTargetPredictionDayAndSlot();
  const arrivalLabel =
    state.arrivalMode === 'scheduled'
      ? `預計 ${formatDayAndSlotLabel(dayOfWeek, hourSlot)}`
      : '而家即時';

  const ranked = filterAndSortCarparks(
    getActiveCandidatePool(),
    state.destination.lat,
    state.destination.lon,
    state.radiusKm,
    state.sortBy,
    state.destination.label,
    {
      arrivalMode: state.arrivalMode,
      dayOfWeek,
      hourSlot,
      predictionsMap: state.predictionsMap,
      customDifficultyMap: state.customDifficultyMap,
      customFeeNotes: state.customFeeNotes,
      getCachedFeeFn: getCachedLiveFeeResult
    }
  );

  const res = await requestParkingStrategyAnalysis({
    destination: state.destination.label,
    arrivalLabel,
    rankedCarparks: ranked,
    question: state.aiQuestion,
    eventAlert: state.activeEventAlert
  });

  state.aiLoading = false;
  state.aiResult = res;

  const badgeTone = getBadgeClasses(res.difficultyTone || 'blue').badge;
  els.aiDifficultyBadge.textContent = res.difficultyBadge || '策略建議';
  els.aiDifficultyBadge.className = `skin-chip px-2 py-0.5 border text-[11px] font-bold ${badgeTone}`;
  els.aiSummaryText.textContent = res.summary;
  els.aiProviderText.textContent = res.providerLabel || '';
  if (state.voiceTriggeredSpeak && res.summary) {
    state.voiceTriggeredSpeak = false;
    speakCantoneseText(res.summary);
  }
}

function buildPredictionBannerHtml(park) {
  const { dayOfWeek, hourSlot } = getTargetPredictionDayAndSlot();
  const slotContextText =
    state.arrivalMode === 'scheduled'
      ? `往績（${formatDayAndSlotLabel(dayOfWeek, hourSlot)}）`
      : '往績同日同時段';

  const pred =
    state.predictionsMap.get(park.parkId) ||
    (park.predictionParkId ? state.predictionsMap.get(park.predictionParkId) : null);
  const unitWord = park.isStreetMeter ? '個吉錶' : '位';
  const riskWord = park.isStreetMeter ? '全滿風險' : '滿座風險';

  if (pred && pred.sampleCount >= 1) {
    let toneClasses = 'bg-emerald-950/45 border-emerald-500/35 text-emerald-200';
    let riskBadgeClasses = 'text-emerald-300 font-extrabold skin-num';
    if (pred.fullProbPct >= 70) {
      toneClasses = 'bg-rose-950/50 border-rose-500/40 text-rose-200';
      riskBadgeClasses = 'text-rose-300 font-extrabold skin-num';
    } else if (pred.fullProbPct >= 35) {
      toneClasses = 'bg-amber-950/45 border-amber-500/40 text-amber-200';
      riskBadgeClasses = 'text-amber-300 font-extrabold skin-num';
    }

    const verbWord = pred.isEstimated ? '預計剩' : '平均剩';
    const noteBadge = pred.sourceNote
      ? `${pred.sourceNote} · ${pred.sampleCount}次`
      : `${pred.sampleCount} 次紀錄`;

    return `
      <div class="skin-subbox ${toneClasses} px-3 py-2 flex items-center justify-between gap-2 text-xs">
        <span class="leading-snug inline-flex items-center gap-1.5 flex-wrap">
          ${ICONS.trend}
          <span>${escapeHtml(slotContextText)}：${verbWord} <strong class="skin-num">${pred.avgVacancy}</strong> ${unitWord}｜${riskWord} <span class="${riskBadgeClasses}">${pred.fullProbPct}%</span></span>
        </span>
        <span class="shrink-0 text-[10px] opacity-80 skin-num">${escapeHtml(noteBadge)}</span>
      </div>
    `;
  }

  return `
    <div class="skin-subbox px-3 py-2 flex items-center justify-between gap-2 text-xs text-slate-400">
      <span class="inline-flex items-center gap-1.5">${ICONS.trend}<span>${escapeHtml(slotContextText)}：歷史數據收集中</span></span>
      ${
        state.arrivalMode === 'scheduled'
          ? `<span class="shrink-0 text-[10px] font-semibold" style="color: var(--skin-accent)">預測模式</span>`
          : ''
      }
    </div>
  `;
}

function renderSkeletonCards() {
  els.carparkList.innerHTML = Array.from({ length: 3 })
    .map(
      () => `
      <div class="skin-card p-4 animate-pulse space-y-3">
        <div class="flex justify-between gap-3">
          <div class="space-y-2 flex-1">
            <div class="h-5 bg-white/10 rounded w-3/4"></div>
            <div class="h-3.5 bg-white/5 rounded w-1/2"></div>
          </div>
          <div class="w-20 h-12 bg-white/10 rounded-lg"></div>
        </div>
        <div class="grid grid-cols-2 gap-2.5 pt-2">
          <div class="h-11 bg-white/10 rounded-lg"></div>
          <div class="h-11 bg-white/10 rounded-lg"></div>
        </div>
      </div>`
    )
    .join('');
}

function renderCarparkCards() {
  const pool = getActiveCandidatePool();
  if (
    pool.length === 0 &&
    (state.isSyncing || (state.venueType === 'meter' && state.metersLoading))
  ) {
    if (state.venueType === 'meter' && state.metersLoading) {
      updateParkingMapMarkers({
        destination: state.destination,
        radiusKm: state.radiusKm,
        rankedItems: [],
        allItems: [],
        activeCategory: state.activeCategory,
        arrivalMode: state.arrivalMode,
        predictionsMap: state.predictionsMap,
        sortBy: state.sortBy,
        customDifficultyMap: state.customDifficultyMap
      });
      if (els.mapEmptyOverlay) {
        els.mapEmptyOverlay.classList.remove('hidden');
        if (els.mapEmptyText) {
          els.mapEmptyText.textContent = '正在載入全港 17,000+ 路邊雷達錶位...';
        }
        if (els.mapExpandRadiusBtn) {
          els.mapExpandRadiusBtn.classList.add('hidden');
        }
      }
    }
    renderSkeletonCards();
    return;
  }

  if (state.carparks.length === 0 && state.streetMeters.length === 0) {
    els.resultSummaryText.textContent = '暫無車場資料';
    els.carparkList.innerHTML = '';
    return;
  }

  const activeSkin = getSkinMeta(state.activeSkinId);
  const { dayOfWeek, hourSlot } = getTargetPredictionDayAndSlot();
  const ranked = filterAndSortCarparks(
    pool,
    state.destination.lat,
    state.destination.lon,
    state.radiusKm,
    state.sortBy,
    state.destination.label,
    {
      arrivalMode: state.arrivalMode,
      dayOfWeek,
      hourSlot,
      predictionsMap: state.predictionsMap,
      customDifficultyMap: state.customDifficultyMap,
      customFeeNotes: state.customFeeNotes,
      getCachedFeeFn: getCachedLiveFeeResult
    }
  );

  const radiusLabel =
    RADIUS_OPTIONS.find((r) => r.km === state.radiusKm)?.label ||
    `${state.radiusKm}公里`;

  const modeHint =
    state.arrivalMode === 'scheduled'
      ? ` · 預計 ${formatDayAndSlotLabel(state.etaDayOfWeek, state.etaHourSlot)}`
      : '';

  const carparkCount = ranked.filter((p) => !p.isStreetMeter && !p.isToiletPoi).length;
  const meterCount = ranked.filter((p) => p.isStreetMeter).length;
  const toiletCount = ranked.filter((p) => p.isToiletPoi).length;
  const catSummaryMap = {
    perk: `${carparkCount} 個免泊優惠車場`,
    ev: `${carparkCount} 個 EV 充電車場`,
    night: `${carparkCount} 個夜泊平場 + ${meterCount} 組免錶路段`,
    motorcycle: `${carparkCount} 個電單車骨位車場`,
    toilet: `${toiletCount} 個司機公廁`
  };
  const countSummary =
    catSummaryMap[state.activeCategory] ||
    (state.activeCategory === 'meter'
      ? `${meterCount} 組路邊咪錶路段`
      : state.activeCategory === 'carpark' || meterCount === 0
        ? `${carparkCount} 個停車場`
        : `${carparkCount} 個車場 + ${meterCount} 組路邊咪錶`);

  const rawPoolCount = getRawCategoryPool().length;
  const hiddenNoVacCount =
    state.onlyWithVacancy && state.activeCategory !== 'toilet'
      ? Math.max(0, rawPoolCount - pool.length)
      : 0;

  els.resultSummaryText.textContent = `${radiusLabel}內找到 ${countSummary}${modeHint}`;
  state.lastCountSummary = countSummary;
  state.lastTotalCount = ranked.length;
  renderListToggleUi();
  renderDrawerStates();
  renderEventSurgeBanner();
  syncAlertsBadgeAndMapPins();

  // 同步更新互動地圖上嘅目的地靶心、半徑圈與所有車場／咪錶／公廁／骨位標記
  updateParkingMapMarkers({
    destination: state.destination,
    radiusKm: state.radiusKm,
    rankedItems: ranked,
    allItems: pool,
    activeCategory: state.activeCategory,
    arrivalMode: state.arrivalMode,
    arrivalSlotLabel: formatDayAndSlotLabel(dayOfWeek, hourSlot),
    predictionsMap: state.predictionsMap,
    sortBy: state.sortBy,
    customDifficultyMap: state.customDifficultyMap,
    feeEvalContext: {
      dayOfWeek,
      hourSlot,
      isScheduled: state.arrivalMode === 'scheduled',
      customFeeNotes: state.customFeeNotes,
      getCachedFeeFn: getCachedLiveFeeResult
    }
  });

  if (ranked.length === 0) {
    const nextRadius = RADIUS_OPTIONS.find((r) => r.km > state.radiusKm);
    const isMeterWithAllHkLoaded =
      state.activeCategory === 'meter' && state.streetMeters.length > 0;
    const isMeterFetchEmpty =
      state.activeCategory === 'meter' && state.streetMeters.length === 0 && !state.metersLoading;
    if (els.mapEmptyOverlay && !state.isSyncing) {
      // 全港錶位已載入時，唔再用遮罩阻住地圖操作，方便用戶直接拖圖睇其他區錶位
      if (isMeterWithAllHkLoaded && !nextRadius) {
        els.mapEmptyOverlay.classList.add('hidden');
      } else {
        els.mapEmptyOverlay.classList.remove('hidden');
        if (els.mapEmptyText) {
          els.mapEmptyText.textContent = isMeterFetchEmpty
            ? '暫未能載入運輸署路邊錶位，請重試'
            : isMeterWithAllHkLoaded
              ? `目的地 ${radiusLabel} 內暫無路邊錶位（拖圖可睇全港錶位）`
              : `附近 ${radiusLabel} 內暫無收錄車位`;
        }
        if (els.mapExpandRadiusBtn) {
          if (isMeterFetchEmpty) {
            els.mapExpandRadiusBtn.textContent = '重新載入錶位';
            els.mapExpandRadiusBtn.dataset.nextRadius = 'retry_meters';
            els.mapExpandRadiusBtn.classList.remove('hidden');
          } else if (state.onlyWithVacancy && hiddenNoVacCount > 0 && !nextRadius) {
            els.mapExpandRadiusBtn.textContent = '顯示全部場地';
            els.mapExpandRadiusBtn.dataset.nextRadius = 'show_all_carparks';
            els.mapExpandRadiusBtn.classList.remove('hidden');
          } else if (nextRadius) {
            els.mapExpandRadiusBtn.textContent = `擴大至 ${nextRadius.label}`;
            els.mapExpandRadiusBtn.dataset.nextRadius = String(nextRadius.km);
            els.mapExpandRadiusBtn.classList.remove('hidden');
          } else {
            els.mapExpandRadiusBtn.classList.add('hidden');
          }
        }
      }
    }
    els.carparkList.innerHTML = `
      <div class="skin-card p-6 text-center space-y-3">
        <div class="inline-flex items-center justify-center w-10 h-10 skin-top-pill font-black text-lg skin-num">P</div>
        <div class="text-base font-bold text-slate-200">附近 ${escapeHtml(radiusLabel)} 內暫無收錄停車場</div>
        <p class="text-xs text-slate-400">可嘗試擴大搜尋範圍或切換其他目的地。</p>
        ${
          nextRadius
            ? `<button id="expandRadiusBtn" type="button" class="skin-btn-primary mt-2 px-4 py-2.5 text-sm font-extrabold">
                 擴大至 ${escapeHtml(nextRadius.label)} 搜尋
               </button>`
            : ''
        }
      </div>
    `;
    const expandBtn = document.getElementById('expandRadiusBtn');
    if (expandBtn && nextRadius) {
      expandBtn.addEventListener('click', () => {
        state.radiusKm = nextRadius.km;
        renderControlTabs();
        renderCarparkCards();
        refreshNearbyStreetMeters();
      });
    }
    return;
  }

  if (els.mapEmptyOverlay) {
    els.mapEmptyOverlay.classList.add('hidden');
  }

  const html = ranked
    .map((park, index) => {
      const { vacancyEval } = park;
      const styles = getBadgeClasses(vacancyEval.tone);
      const showCheapestTopPick =
        state.sortBy === 'cheapest' && Boolean(park.isCheapestPick);
      const showTopRecommendation =
        state.sortBy === 'cheapest'
          ? false
          : (state.sortBy === 'smart' && index === 0 && park.effectiveVacancyScore > 0) ||
            park.isTopPick;

      const amapUrl = buildAmapUrl(park.latitude, park.longitude, park.name);
      const amapNativeUrl = buildAmapNativeUrl(park.latitude, park.longitude, park.name);
      const amapHref = amapNativeUrl || amapUrl;
      const amapTargetAttrs = amapNativeUrl
        ? `data-amap-web="${escapeHtml(amapUrl)}"`
        : 'target="_blank" rel="noopener noreferrer"';
      const gmapsUrl = buildGoogleMapsUrl(park.latitude, park.longitude);
      const walkPreviewUrl = buildGoogleWalkingUrl(
        park.latitude,
        park.longitude,
        state.destination.lat,
        state.destination.lon
      );
      const straightDistText = formatDistanceText(park.distKm);
      const walkDistText = formatDistanceText(park.walkDistKm);
      const walkBadgeText = park.isExactWalkRoute
        ? `步程 ${walkDistText} · 約 ${park.walkMinutes} 分鐘 ↗`
        : `估算步程 ~${walkDistText} · 約 ${park.walkMinutes} 分鐘 ↗`;
      const updateHHMM = formatShortUpdate(park.lastUpdate);

      let heightTag = '';
      if (park.heightLimit) {
        heightTag = `<span class="skin-chip skin-subbox inline-flex items-center gap-1 px-2 py-0.5 text-slate-300 skin-num">${ICONS.height}<span>限高 ${park.heightLimit}m</span></span>`;
      } else if (park.isOpenAirHeight) {
        heightTag = `<span class="skin-chip skin-subbox inline-flex items-center gap-1 px-2 py-0.5 text-slate-300">${ICONS.height}<span>無限高</span></span>`;
      }

      const hoursTag = park.openingHoursText
        ? `<span class="skin-chip skin-subbox inline-flex items-center gap-1 px-2 py-0.5 text-slate-300 skin-num">${ICONS.clock}<span>${escapeHtml(
            park.openingHoursText
          )}</span></span>`
        : '';

      const diffEval = park.difficultyEval || {
        level: 'normal',
        badgeText: '標準車位',
        dotColor: 'bg-slate-400',
        chipClass: 'bg-slate-900 border-slate-700/80 text-slate-300',
        note: ''
      };
      const difficultyTag = `
        <button
          type="button"
          data-lookup-fee="${escapeHtml(park.parkId)}"
          title="點擊查看車主難泊度短評或自訂標記"
          class="skin-chip inline-flex items-center gap-1.5 px-2 py-0.5 border ${diffEval.chipClass} transition hover:brightness-110"
        >
          <span class="w-1.5 h-1.5 rounded-full shrink-0 ${diffEval.dotColor || 'bg-slate-400'}"></span>
          <span>${escapeHtml(diffEval.badgeText)}</span>
        </button>
      `;

      const difficultyNoteBanner = diffEval.note
        ? `<div class="skin-subbox px-3 py-1.5 text-xs flex items-start gap-1.5 ${
            diffEval.level === 'hell'
              ? 'bg-rose-950/60 border-rose-500/50 text-rose-200'
              : diffEval.level === 'hard'
                ? 'bg-orange-950/50 border-orange-500/40 text-orange-200'
                : diffEval.level === 'caution'
                  ? 'bg-amber-950/40 border-amber-500/35 text-amber-200'
                  : 'bg-emerald-950/35 border-emerald-500/30 text-emerald-200/90'
          }">
             <span class="mt-0.5 shrink-0">${ICONS.steer}</span>
             <span>${escapeHtml(diffEval.note)}</span>
           </div>`
        : '';

      const feeSearchUrl = `https://www.google.com/search?q=${encodeURIComponent(
        `${park.name} 時租 泊車優惠`
      )}`;

      const customNote = state.customFeeNotes[park.parkId] || null;
      const liveCachedForCap = getCachedLiveFeeResult(park.parkId);
      const effectiveTotalSpaces =
        customNote?.totalSpaces ||
        park.totalSpaces ||
        park.extraDetails?.totalSpaces ||
        liveCachedForCap?.detectedTotalSpaces ||
        null;

      const effectiveHourly =
        customNote?.hourlyRateText || park.hourlyRateText || '';
      const effectivePrivilege =
        customNote?.privilegeText || park.privilegeText || '';
      const isEditingFee = state.editingFeeParkId === park.parkId;

      const feeEditorForm = isEditingFee
        ? `<form data-fee-form="${escapeHtml(
            park.parkId
          )}" class="mt-2 pt-2 border-t border-white/10 space-y-2">
             <div class="flex gap-2">
               <input
                 type="text"
                 name="hourlyInput"
                 value="${escapeHtml(effectiveHourly)}"
                 placeholder="自訂時租備註（如：平日 $20/hr｜夜泊 $90）"
                 class="skin-input flex-1 min-h-[38px] px-2.5 text-slate-100 text-xs"
               />
               <input
                 type="number"
                 name="totalSpacesInput"
                 min="1"
                 max="9999"
                 value="${effectiveTotalSpaces ? escapeHtml(effectiveTotalSpaces) : ''}"
                 placeholder="總車位(如200)"
                 class="skin-input skin-num w-28 min-h-[38px] px-2.5 text-slate-100 text-xs"
               />
             </div>
             <input
               type="text"
               name="privilegeInput"
               value="${escapeHtml(effectivePrivilege)}"
               placeholder="自訂泊車優惠備註（如：滿 $200 免 2 小時）"
               class="skin-input w-full min-h-[38px] px-2.5 text-slate-100 text-xs"
             />
             <div class="flex items-center justify-end gap-2">
               <button type="button" data-cancel-fee="${escapeHtml(
                 park.parkId
               )}" class="skin-btn-secondary px-2.5 py-1.5 text-xs">取消</button>
               <button type="submit" class="skin-btn-primary px-3 py-1.5 font-extrabold text-xs">儲存備註</button>
             </div>
           </form>`
        : '';

      const isFeeExpanded = state.expandedFeeParkIds.has(park.parkId);
      const inlineLiveDrawer = buildInlineLiveFeeDrawerHtml(park, feeSearchUrl);

      const feeAndPrivilegeBlock = park.isStreetMeter
        ? `<div class="skin-subbox px-3 py-2.5 space-y-1.5 text-xs">
             <div class="text-slate-200 leading-relaxed flex items-start gap-1.5">
               <span class="mt-0.5 text-cyan-400 shrink-0">${ICONS.fee}</span>
               <span><strong class="text-cyan-300">錶費：</strong>${escapeHtml(
                 effectiveHourly
               )}</span>
             </div>
             <div class="text-slate-300 leading-relaxed border-t border-white/10 pt-1.5 flex items-start gap-1.5">
               <span class="mt-0.5 text-emerald-400 shrink-0">${ICONS.meter}</span>
               <span><strong class="text-emerald-300">入錶易：</strong>${escapeHtml(
                 effectivePrivilege
               )}</span>
             </div>
           </div>`
        : effectiveHourly || effectivePrivilege
          ? `<div class="skin-subbox px-3 py-2.5 space-y-1.5 text-xs">
               <div class="flex items-start justify-between gap-2">
                 <div class="text-slate-200 leading-relaxed flex items-start gap-1.5 min-w-0">
                   <span class="mt-0.5 text-amber-400 shrink-0">${ICONS.fee}</span>
                   <span><strong class="text-amber-300">時租：</strong>${escapeHtml(
                     effectiveHourly || '未標示標準時租'
                   )}${
                     customNote
                       ? ' <span class="text-[10px] text-amber-400/80">(自訂)</span>'
                       : ''
                   }</span>
                 </div>
                 <div class="shrink-0 flex items-center gap-2">
                   <button
                     type="button"
                     data-edit-fee="${escapeHtml(park.parkId)}"
                     class="inline-flex items-center gap-1 text-[11px] text-slate-400 hover:text-amber-300"
                   >${ICONS.edit}<span>備註</span></button>
                   <button
                     type="button"
                     data-lookup-fee="${escapeHtml(park.parkId)}"
                     class="inline-flex items-center gap-1 text-[11px] font-bold hover:brightness-110"
                     style="color: var(--skin-accent)"
                   >${isFeeExpanded ? '收起 ▲' : `${ICONS.bolt}<span>即查詳情</span>`}</button>
                 </div>
               </div>
               ${
                 effectivePrivilege
                   ? `<div class="text-slate-300 leading-relaxed border-t border-white/10 pt-1.5 flex items-start gap-1.5">
                        <span class="mt-0.5 text-emerald-400 shrink-0">${ICONS.gift}</span>
                        <span><strong class="text-emerald-300">優惠：</strong>${escapeHtml(
                          effectivePrivilege
                        )}</span>
                      </div>`
                   : ''
               }
               ${inlineLiveDrawer}
               ${feeEditorForm}
             </div>`
          : `<div class="skin-subbox px-3 py-2 text-xs">
               <div class="flex items-center justify-between gap-2">
                 <span class="text-slate-400 inline-flex items-center gap-1.5">${ICONS.fee}<span>按需即查時租、優惠及車場詳情</span></span>
                 <div class="shrink-0 flex items-center gap-2">
                   <button
                     type="button"
                     data-edit-fee="${escapeHtml(park.parkId)}"
                     class="inline-flex items-center gap-1 text-[11px] text-slate-400 hover:text-amber-300 font-medium"
                   >${ICONS.edit}<span>備註</span></button>
                   <button
                     type="button"
                     data-lookup-fee="${escapeHtml(park.parkId)}"
                     class="skin-btn-secondary inline-flex items-center gap-1 px-2.5 py-1 font-bold transition"
                     style="border-color: var(--skin-accent-border); color: var(--skin-accent)"
                   >${isFeeExpanded ? '收起 ▲' : `${ICONS.bolt}<span>即查時租/優惠</span>`}</button>
                 </div>
               </div>
               ${inlineLiveDrawer}
               ${feeEditorForm}
             </div>`;

      return `
        <article id="park-card-${escapeHtml(park.parkId)}" class="skin-card ${showTopRecommendation || showCheapestTopPick ? 'skin-card--top' : ''} p-4 space-y-3">
          ${
            showTopRecommendation || showCheapestTopPick || park.isDestinationMatch
              ? `<div class="flex items-center justify-between gap-2 flex-wrap">
                   <div class="flex items-center gap-1.5 flex-wrap">
                     ${
                       showCheapestTopPick
                         ? `<span class="skin-top-pill inline-flex items-center gap-1 px-2.5 py-0.5 text-xs font-extrabold tracking-wide">
                              ${ICONS.fee}<span class="skin-num">最平首選 · ${escapeHtml(
                                park.feeEval?.isFreePeriod
                                  ? '免入錶 $0'
                                  : `$${park.feeEval?.hourlyHkd}/hr`
                              )}</span>
                            </span>`
                         : showTopRecommendation
                           ? `<span class="skin-top-pill inline-flex items-center gap-1 px-2.5 py-0.5 text-xs font-extrabold tracking-wide">
                                ${
                                  activeSkin.id === 'industrial'
                                    ? '<span class="skin-num">01 //</span><span>首選推薦</span>'
                                    : `${ICONS.crown}<span>首選推薦</span>`
                                }
                              </span>`
                           : ''
                     }
                     ${
                       park.isDestinationMatch
                         ? `<span class="skin-chip inline-flex items-center gap-1 px-2.5 py-0.5 bg-amber-400/15 border border-amber-400/50 text-amber-300 text-xs font-bold">
                              ${ICONS.target}<span>目的地本場</span>
                            </span>`
                         : ''
                     }
                   </div>
                   <span class="text-[11px] font-semibold" style="color: var(--skin-accent)">${
                     showCheapestTopPick
                       ? '範圍內現時可泊收費最抵'
                       : park.isDestinationMatch
                         ? '直達目的地車場'
                         : '綜合評分最高 · 車位與步程最平衡'
                   }</span>
                 </div>`
              : ''
          }

          <div class="flex items-start justify-between gap-3">
            <div class="min-w-0 flex-1 space-y-1">
              <div class="flex items-center gap-1.5 flex-wrap">
                ${
                  park.district
                    ? `<span class="skin-chip skin-subbox px-1.5 py-0.5 text-slate-300 text-[11px] font-semibold">${escapeHtml(park.district)}</span>`
                    : ''
                }
                ${
                  park.isStreetMeter
                    ? `<span class="skin-chip inline-flex items-center gap-1 px-2 py-0.5 bg-cyan-500/15 border border-cyan-400/50 text-cyan-200 text-[11px] font-bold">${ICONS.meter}<span>新式咪錶 · 雷達實時</span></span>`
                    : park.isValetOnly
                      ? `<span class="skin-chip inline-flex items-center gap-1 px-2 py-0.5 bg-amber-500/15 border border-amber-400/50 text-amber-200 text-[11px] font-bold">${ICONS.hotel}<span>酒店純代客泊車</span></span>`
                      : park.isHotelCarpark
                        ? `<span class="skin-chip inline-flex items-center gap-1 px-2 py-0.5 bg-violet-500/15 border border-violet-400/50 text-violet-200 text-[11px] font-bold">${ICONS.hotel}<span>酒店車場 · 可自駕</span></span>`
                        : park.isHospitalCarpark
                          ? `<span class="skin-chip inline-flex items-center gap-1 px-2 py-0.5 bg-emerald-500/15 border border-emerald-400/50 text-emerald-200 text-[11px] font-bold">${ICONS.hospital}<span>醫院訪客場</span></span>`
                          : park.isMtrParkAndRide
                          ? `<span class="skin-chip inline-flex items-center gap-1 px-2 py-0.5 bg-rose-500/15 border border-rose-400/50 text-rose-200 text-[11px] font-bold">${ICONS.train}<span>泊車轉乘${park.mtrStation ? ` · ${escapeHtml(park.mtrStation)}` : ''}</span></span>`
                          : park.mtrStation
                            ? `<span class="skin-chip skin-subbox inline-flex items-center gap-1 px-1.5 py-0.5 text-sky-300 text-[11px] font-semibold">${ICONS.train}<span>${escapeHtml(park.mtrStation)}</span></span>`
                            : ''
                }
                <h2 class="text-base font-extrabold text-white leading-snug break-words">${escapeHtml(park.name)}</h2>
              </div>
              ${
                park.displayAddress
                  ? `<p class="text-xs text-slate-400 leading-relaxed line-clamp-2">${escapeHtml(park.displayAddress)}</p>`
                  : ''
              }
            </div>

            <!-- 右側即時車位 / 總車位儀錶讀數（如 50/200 位） -->
            <div class="shrink-0 text-right flex flex-col items-end skin-vac-box">
              ${(() => {
                const isNumericCount =
                  vacancyEval.tone !== 'closed' &&
                  vacancyEval.vacancyType === 'A' &&
                  typeof vacancyEval.rawVacancy === 'number' &&
                  vacancyEval.rawVacancy >= 0;
                const hasValidRatio =
                  isNumericCount &&
                  effectiveTotalSpaces &&
                  effectiveTotalSpaces >= vacancyEval.rawVacancy;

                if (hasValidRatio) {
                  const pct = Math.min(
                    100,
                    Math.max(
                      0,
                      Math.round((vacancyEval.rawVacancy / effectiveTotalSpaces) * 100)
                    )
                  );
                  const barColor =
                    vacancyEval.tone === 'green'
                      ? 'bg-emerald-400'
                      : vacancyEval.tone === 'blue'
                        ? 'bg-sky-400'
                        : vacancyEval.tone === 'yellow'
                          ? 'bg-amber-400'
                          : 'bg-rose-500';

                  let gaugeHtml = '';
                  if (activeSkin.gaugeStyle === 'segments') {
                    const filledCells =
                      vacancyEval.rawVacancy === 0
                        ? 0
                        : Math.max(1, Math.min(10, Math.round(pct / 10)));
                    const cells = Array.from({ length: 10 }, (_, idx) => {
                      const lit = idx < filledCells;
                      return `<span class="tacho-cell ${lit ? barColor : ''}"></span>`;
                    }).join('');
                    gaugeHtml = `<div class="tacho-grid mt-1.5" aria-hidden="true">${cells}</div>`;
                  } else {
                    gaugeHtml = `
                      <div class="w-20 h-1.5 rounded-full bg-white/10 overflow-hidden mt-1.5">
                        <div class="h-full rounded-full ${barColor}" style="width: ${pct}%"></div>
                      </div>
                    `;
                  }

                  return `
                    <div class="flex items-baseline gap-0.5 skin-num">
                      <span class="text-2xl font-black tracking-tight leading-none ${styles.number}">${escapeHtml(
                        vacancyEval.mainValue
                      )}</span>
                      <span class="text-sm font-bold text-slate-400">/${effectiveTotalSpaces}</span>
                      <span class="text-[11px] font-semibold text-slate-400 ml-0.5">位</span>
                    </div>
                    ${gaugeHtml}
                  `;
                }

                const fallbackUnit =
                  !isNumericCount && effectiveTotalSpaces
                    ? `共 ${effectiveTotalSpaces} 位`
                    : vacancyEval.unitText;

                return `
                  <div class="flex items-baseline gap-1 skin-num">
                    <span class="text-2xl font-black tracking-tight leading-none ${styles.number}">${escapeHtml(
                      vacancyEval.mainValue
                    )}</span>
                    ${
                      fallbackUnit
                        ? `<span class="text-xs font-semibold text-slate-400">${escapeHtml(
                            fallbackUnit
                          )}</span>`
                        : ''
                    }
                  </div>
                `;
              })()}
              <span class="skin-chip mt-1.5 inline-block px-2 py-0.5 border text-[11px] font-bold ${styles.badge}">
                ${escapeHtml(
                  park.sharedVacancyNote
                    ? `${park.sharedVacancyNote} · ${vacancyEval.label}`
                    : vacancyEval.label
                )}
              </span>
            </div>
          </div>

          <!-- 步行路線距離與時間、直線距離、難泊度、開放時間、限高資訊列 -->
          <div class="flex flex-wrap items-center gap-1.5 text-xs">
            <a
              href="${escapeHtml(walkPreviewUrl)}"
              target="_blank"
              rel="noopener noreferrer"
              title="點擊於 Google Maps 預覽步行路線"
              class="skin-chip inline-flex items-center gap-1 px-2 py-0.5 ${
                park.isExactWalkRoute
                  ? 'bg-emerald-950/60 border-emerald-500/40 text-emerald-200 hover:border-emerald-400'
                  : 'skin-subbox text-slate-200 hover:border-slate-500'
              } border font-semibold transition"
            >
              ${ICONS.walk}
              <span class="skin-num">${escapeHtml(walkBadgeText)}</span>
            </a>
            <button
              type="button"
              data-focus-map="${escapeHtml(park.parkId)}"
              title="喺上方互動地圖定位此車場並展開氣泡"
              class="skin-chip skin-subbox inline-flex items-center gap-1 px-2 py-0.5 text-slate-300 hover:border-sky-400/60 hover:text-sky-200 transition"
            >
              ${ICONS.pin}
              <span class="skin-num">直線 ${escapeHtml(straightDistText)} · 地圖</span>
            </button>
            ${
              park.feeEval?.hasKnownFee
                ? `<span class="skin-chip inline-flex items-center gap-1 px-2 py-0.5 border font-bold skin-num ${
                    park.feeEval.isFreePeriod
                      ? 'bg-emerald-500/20 border-emerald-400/60 text-emerald-200'
                      : state.sortBy === 'cheapest'
                        ? 'bg-amber-500/15 border-amber-400/55 text-amber-200'
                        : 'skin-subbox text-amber-200/90'
                  }">${ICONS.fee}<span>${escapeHtml(park.feeEval.badgeText)}</span></span>`
                : state.sortBy === 'cheapest' && !park.isStreetMeter
                  ? `<button type="button" data-lookup-fee="${escapeHtml(
                      park.parkId
                    )}" class="skin-chip skin-subbox inline-flex items-center gap-1 px-2 py-0.5 text-slate-400 hover:text-amber-200 hover:border-amber-400/50 transition">${
                      ICONS.fee
                    }<span>未標示時租 · 即查 ↻</span></button>`
                  : ''
            }
            ${difficultyTag}
            ${hoursTag}
            ${heightTag}
            ${
              state.vehicleProfile === 'suv' && park.heightLimit && park.heightLimit < 1.9
                ? `<span class="skin-chip px-2 py-0.5 border border-rose-500/70 bg-rose-500/20 text-rose-200 font-extrabold">⛔ 矮過 1.9m 七人車慎入</span>`
                : ''
            }
            ${
              park.evChargerInfo?.total
                ? `<span class="skin-chip px-2 py-0.5 border border-teal-500/50 bg-teal-500/15 text-teal-300 font-bold skin-num">⚡ ${
                    [
                      park.evChargerInfo.fast > 0 ? `快充${park.evChargerInfo.fast}` : null,
                      park.evChargerInfo.med > 0 ? `中速${park.evChargerInfo.med}` : null,
                      park.evChargerInfo.std > 0 ? `標準${park.evChargerInfo.std}` : null
                    ]
                      .filter(Boolean)
                      .join(' · ') || `充電 ${park.evChargerInfo.total}`
                  }</span>`
                : ''
            }
            ${
              park.motorcycleInfo?.hasMotorcycle
                ? `<span class="skin-chip px-2 py-0.5 border border-purple-500/50 bg-purple-500/15 text-purple-300 font-bold skin-num">🏍️ ${
                    typeof park.motorcycleInfo.vacancyEval?.rawVacancy === 'number' &&
                    park.motorcycleInfo.vacancyEval.rawVacancy >= 0
                      ? `骨位 ${park.motorcycleInfo.vacancyEval.rawVacancy} 個`
                      : '設電單車骨位'
                  }</span>`
                : ''
            }
            ${
              updateHHMM
                ? `<span class="ml-auto text-[11px] text-slate-500 skin-num">更新 ${escapeHtml(updateHHMM)}</span>`
                : ''
            }
          </div>

          ${difficultyNoteBanner}

          <!-- Phase 2/3 歷史往績平均剩餘車位／路段吉錶與滿座風險提示 -->
          ${buildPredictionBannerHtml(park)}

          <!-- 時租收費與免費泊車優惠 -->
          ${feeAndPrivilegeBlock}

          <!-- 雙地圖並排一鍵導航按鈕 -->
          <div class="grid grid-cols-2 gap-2.5 pt-0.5">
            <a
              href="${escapeHtml(amapHref)}"
              ${amapTargetAttrs}
              class="skin-btn-primary min-h-[46px] px-3 font-extrabold text-sm flex items-center justify-center gap-2 active:scale-[0.98] transition"
            >
              ${ICONS.navArrow}
              <span>高德車道導航</span>
            </a>

            <a
              href="${escapeHtml(gmapsUrl)}"
              target="_blank"
              rel="noopener noreferrer"
              class="skin-btn-secondary min-h-[46px] px-3 font-bold text-sm flex items-center justify-center gap-2 active:scale-[0.98] transition"
            >
              ${ICONS.mapPin}
              <span>Google Maps</span>
            </a>
          </div>
        </article>
      `;
    })
    .join('');

  els.carparkList.innerHTML = html;
  if (state.activeTab === 'home') {
    renderHomeDashboard();
  }
}

async function syncParkingData({ forceRefreshInfo = false } = {}) {
  if (state.isSyncing) return;
  state.isSyncing = true;

  els.apiErrorBox.classList.add('hidden');
  els.refreshBtn.disabled = true;
  els.refreshIcon.classList.add('animate-spin');
  els.refreshBtnLabel.textContent = '同步中';
  els.syncDot.className = 'inline-block w-2 h-2 rounded-full bg-amber-400 animate-pulse';
  els.syncStatusText.textContent = '正在拉取資料一線通即時空位...';

  if (state.carparks.length === 0) {
    renderSkeletonCards();
  }

  try {
    const { carparks, syncedAt } = await fetchMergedCarparks({ forceRefreshInfo });
    state.carparks = carparks;
    state.syncedAt = syncedAt;

    els.syncDot.className = 'inline-block w-2 h-2 rounded-full bg-emerald-400';
    updateHeaderSyncSummary();
    if (forceRefreshInfo) {
      clearPredictionCache();
    }
    renderCarparkCards();
    refreshVisiblePredictions();
    refreshNearbyStreetMeters({ forceRefresh: forceRefreshInfo });
    refreshVisibleWalkingRoutes();
    refreshOsmSupplementalCarparks();
  } catch (err) {
    console.error('拉取政府停車場 API 失敗:', err);
    els.syncDot.className = 'inline-block w-2 h-2 rounded-full bg-rose-500';
    els.syncStatusText.textContent = '同步失敗，請檢查網絡後重試';
    els.apiErrorMessage.textContent = `連線錯誤（${err?.message || '未知錯誤'}）。請確認網絡暢通並點擊重試。`;
    els.apiErrorBox.classList.remove('hidden');
    if (state.carparks.length === 0) {
      els.carparkList.innerHTML = '';
      els.resultSummaryText.textContent = '無法載入停車場資料';
    }
  } finally {
    state.isSyncing = false;
    els.refreshBtn.disabled = false;
    els.refreshIcon.classList.remove('animate-spin');
    els.refreshBtnLabel.textContent = '刷新';
  }
}

function renderSearchCandidates(candidates, { isLivePreview = false } = {}) {
  state.searchCandidates = candidates;
  if (!candidates || candidates.length === 0) {
    els.searchCandidatesBox.classList.add('hidden');
    els.searchCandidatesBox.innerHTML = '';
    return;
  }

  els.searchCandidatesBox.innerHTML = `
    <div class="px-3 py-1.5 bg-slate-900/90 text-[11px] text-emerald-300 font-semibold flex items-center justify-between gap-2">
      <span>${isLivePreview ? '即時建議地點（點選即鎖定目的地）：' : '找到相符香港地點，請點選確認：'}</span>
      <span class="text-[10px] text-slate-400 skin-num">${candidates.length} 項</span>
    </div>
  `;

  candidates.forEach((cand) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className =
      'w-full px-3.5 py-2.5 text-left hover:bg-slate-900/80 active:bg-slate-800 transition block';
    const districtPill = cand.district
      ? `<span class="shrink-0 px-1.5 py-0.5 rounded text-[10px] font-bold bg-slate-800 text-slate-200 border border-slate-700">${escapeHtml(cand.district)}</span>`
      : '';
    const tagPill = cand.tag
      ? `<span class="shrink-0 px-1.5 py-0.5 rounded text-[10px] font-bold bg-emerald-950/70 text-emerald-300 border border-emerald-500/30">${escapeHtml(cand.tag)}</span>`
      : '';
    btn.innerHTML = `
      <div class="flex items-center justify-between gap-2">
        <div class="text-sm font-bold text-slate-100 truncate">${escapeHtml(cand.name)}</div>
        <div class="flex items-center gap-1 shrink-0">${districtPill}${tagPill}</div>
      </div>
      <div class="text-xs text-slate-400 truncate mt-0.5">${escapeHtml(cand.displayName)}</div>
    `;
    btn.addEventListener('click', () => {
      if (liveTypeaheadTimer) {
        clearTimeout(liveTypeaheadTimer);
        liveTypeaheadTimer = null;
      }
      liveSearchSeq += 1;
      els.searchInput.value = cand.name;
      els.clearSearchBtn.classList.remove('hidden');
      els.searchCandidatesBox.classList.add('hidden');
      setDestination(
        {
          label: cand.name,
          lat: cand.lat,
          lon: cand.lon,
          source: 'search'
        },
        true
      );
    });
    els.searchCandidatesBox.appendChild(btn);
  });

  els.searchCandidatesBox.classList.remove('hidden');
}

let liveTypeaheadTimer = null;
let liveSearchSeq = 0;

function triggerLiveTypeaheadSearch(rawValue) {
  if (liveTypeaheadTimer) {
    clearTimeout(liveTypeaheadTimer);
    liveTypeaheadTimer = null;
  }

  const query = String(rawValue || '').trim();
  const hasCjk = /[\u4e00-\u9fff]/.test(query);
  const minLen = hasCjk ? 2 : 3;

  if (query.length < minLen) {
    liveSearchSeq += 1;
    els.searchCandidatesBox.classList.add('hidden');
    return;
  }

  const seq = ++liveSearchSeq;
  liveTypeaheadTimer = setTimeout(async () => {
    try {
      const results = await searchHongKongLocations(query, {
        localCarparks: state.carparks
      });
      if (seq !== liveSearchSeq) return;
      if (els.searchInput.value.trim() !== query) return;
      if (results.length > 0) {
        renderSearchCandidates(results, { isLivePreview: true });
      } else {
        els.searchCandidatesBox.classList.add('hidden');
      }
    } catch {
      // 打字預覽靜默忽略網絡瞬斷，待正式按「搜尋」再提示
    }
  }, 260);
}

async function handlePlaceSearch(e) {
  e.preventDefault();
  if (liveTypeaheadTimer) {
    clearTimeout(liveTypeaheadTimer);
    liveTypeaheadTimer = null;
  }
  const seq = ++liveSearchSeq;
  const query = els.searchInput.value.trim();
  if (!query) return;

  els.searchSubmitBtn.disabled = true;
  els.searchSubmitBtn.textContent = '搜尋中';
  els.searchCandidatesBox.classList.add('hidden');
  showFeedback('');

  try {
    const results = await searchHongKongLocations(query, {
      localCarparks: state.carparks
    });
    if (seq !== liveSearchSeq) return;
    if (results.length === 0) {
      showFeedback(
        `找不到「${query}」，建議試下輸入街道／屋苑／商場名稱（如：東大街、駿業街、太安樓），或直接喺地圖點選位置。`,
        true
      );
      return;
    }

    if (results.length === 1) {
      const only = results[0];
      setDestination(
        {
          label: only.name || query,
          lat: only.lat,
          lon: only.lon,
          source: 'search'
        },
        true
      );
    } else {
      renderSearchCandidates(results, { isLivePreview: false });
    }
  } catch (err) {
    console.error('香港地點搜尋失敗:', err);
    showFeedback('地點搜尋暫時無法連線，請稍後再試或直接拖動地圖選點。', true);
  } finally {
    els.searchSubmitBtn.disabled = false;
    els.searchSubmitBtn.textContent = '搜尋';
  }
}

function handleGpsLocate() {
  if (!navigator.geolocation) {
    showFeedback('此瀏覽器不支援 GPS 定位功能。', true);
    return;
  }

  els.gpsBtn.disabled = true;
  els.gpsBtnText.textContent = '定位中...';
  els.searchCandidatesBox.classList.add('hidden');
  showFeedback('');

  navigator.geolocation.getCurrentPosition(
    (pos) => {
      els.gpsBtn.disabled = false;
      els.gpsBtnText.textContent = 'GPS 定位';
      const { latitude, longitude, accuracy } = pos.coords;
      const accMeters = accuracy ? `（誤差約 ${Math.round(accuracy)}m）` : '';
      setDestination({
        label: '我現時位置',
        lat: latitude,
        lon: longitude,
        source: 'gps'
      });
      showFeedback(`已鎖定現時 GPS 位置${accMeters}，如需保存可按「收藏」。`);
    },
    (err) => {
      els.gpsBtn.disabled = false;
      els.gpsBtnText.textContent = 'GPS 定位';
      const reason =
        err.code === 1
          ? '請允許瀏覽器存取位置權限'
          : err.code === 3
            ? 'GPS 定位逾時，請移至接收較佳位置再試'
            : '無法取得目前 GPS 位置';
      showFeedback(`定位失敗：${reason}。`, true);
    },
    {
      enableHighAccuracy: true,
      timeout: 10000,
      maximumAge: 15000
    }
  );
}

function bindEvents() {
  // 一鍵換 Skin：打開 4 款視覺主題面板 + 一鍵秒轉下一款
  if (els.skinToggleBtn) {
    els.skinToggleBtn.addEventListener('click', () => {
      switchAppTab(state.activeTab === 'settings' ? 'map' : 'settings');
    });
  }

  if (els.skinHeaderCycleBtn) {
    els.skinHeaderCycleBtn.addEventListener('click', () => {
      selectSkin(cycleNextSkin(state.activeSkinId));
    });
  }

  if (els.skinQuickCycleBtn) {
    els.skinQuickCycleBtn.addEventListener('click', () => {
      selectSkin(cycleNextSkin(state.activeSkinId));
    });
  }

  if (els.skinGridContainer) {
    els.skinGridContainer.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-select-skin]');
      if (!btn) return;
      const targetId = btn.getAttribute('data-select-skin');
      if (targetId) {
        selectSkin(targetId);
      }
    });
  }

  els.refreshBtn.addEventListener('click', () =>
    syncParkingData({ forceRefreshInfo: true })
  );
  els.retryApiBtn.addEventListener('click', () =>
    syncParkingData({ forceRefreshInfo: true })
  );

  els.searchForm.addEventListener('submit', handlePlaceSearch);

  els.searchInput.addEventListener('input', () => {
    const val = els.searchInput.value;
    const hasText = val.trim().length > 0;
    els.clearSearchBtn.classList.toggle('hidden', !hasText);
    showFeedback('');
    triggerLiveTypeaheadSearch(val);
  });

  els.clearSearchBtn.addEventListener('click', () => {
    if (liveTypeaheadTimer) {
      clearTimeout(liveTypeaheadTimer);
      liveTypeaheadTimer = null;
    }
    liveSearchSeq += 1;
    els.searchInput.value = '';
    els.clearSearchBtn.classList.add('hidden');
    els.searchCandidatesBox.classList.add('hidden');
    showFeedback('');
    els.searchInput.focus();
  });

  els.gpsBtn.addEventListener('click', handleGpsLocate);

  // 地圖優先排版：常用分區／篩選抽屜、按需展開列表與地圖空狀態擴大搜尋
  if (els.toggleQuickHubBtn) {
    els.toggleQuickHubBtn.addEventListener('click', () => {
      state.quickHubOpen = !state.quickHubOpen;
      if (state.quickHubOpen) state.filtersOpen = false;
      renderDrawerStates();
      invalidateParkingMapSize();
    });
  }

  if (els.toggleFiltersBtn) {
    els.toggleFiltersBtn.addEventListener('click', () => {
      state.filtersOpen = !state.filtersOpen;
      if (state.filtersOpen) state.quickHubOpen = false;
      renderDrawerStates();
      invalidateParkingMapSize();
    });
  }

  if (els.toggleListBtn) {
    els.toggleListBtn.addEventListener('click', () => {
      setListOpen(!state.listOpen, { scroll: !state.listOpen });
    });
  }

  if (els.closeListBtn) {
    els.closeListBtn.addEventListener('click', () => {
      setListOpen(false);
      document.getElementById('mapPanel')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
  }

  if (els.mapExpandRadiusBtn) {
    els.mapExpandRadiusBtn.addEventListener('click', () => {
      if (els.mapExpandRadiusBtn.dataset.nextRadius === 'retry_meters') {
        refreshNearbyStreetMeters({ forceRefresh: true });
        return;
      }
      if (els.mapExpandRadiusBtn.dataset.nextRadius === 'show_all_carparks') {
        state.onlyWithVacancy = saveOnlyWithVacancy(false);
        renderVacancyOnlyBtnUi();
        renderCarparkCards();
        return;
      }
      const nextKm = Number(els.mapExpandRadiusBtn.dataset.nextRadius);
      if (!Number.isFinite(nextKm)) return;
      state.radiusKm = nextKm;
      renderControlTabs();
      renderCarparkCards();
      refreshVisiblePredictions();
      refreshNearbyStreetMeters();
      refreshVisibleWalkingRoutes();
    });
  }

  // 收藏目的地表單開關與提交
  els.openSaveFavBtn.addEventListener('click', () => {
    const isHidden = els.saveFavForm.classList.contains('hidden');
    if (isHidden) {
      state.quickHubOpen = true;
      state.filtersOpen = false;
      renderDrawerStates();
      invalidateParkingMapSize();
      els.favAliasInput.value =
        state.destination.label === '我現時位置' ? '' : state.destination.label;
      els.saveFavCoords.textContent = `${state.destination.lat.toFixed(4)}, ${state.destination.lon.toFixed(4)}`;
      els.saveFavForm.classList.remove('hidden');
      els.favAliasInput.focus();
      els.favAliasInput.select();
    } else {
      els.saveFavForm.classList.add('hidden');
    }
  });

  els.cancelSaveFavBtn.addEventListener('click', () => {
    els.saveFavForm.classList.add('hidden');
  });

  els.saveFavForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const alias = els.favAliasInput.value.trim();
    if (!alias) {
      els.favAliasInput.focus();
      return;
    }
    state.favorites = addFavorite({
      alias,
      lat: state.destination.lat,
      lon: state.destination.lon
    });
    state.destination.label = alias;
    saveLastDestination(state.destination);
    els.saveFavForm.classList.add('hidden');
    renderActiveDestination();
    renderFavorites();
    showFeedback(`已將「${alias}」加入常用目的地快捷鍵！`);
  });

  els.restorePresetsBtn.addEventListener('click', () => {
    state.favorites = restoreDefaultFavorites();
    renderFavorites();
    showFeedback('已還原預設常用目的地快捷鍵。');
  });

  // Phase 2: 預計到達時間切換與選擇器事件
  els.etaNowBtn.addEventListener('click', () => {
    if (state.arrivalMode === 'now') return;
    state.arrivalMode = 'now';
    renderEtaControls();
    renderCarparkCards();
    refreshVisiblePredictions();
    refreshVisibleWalkingRoutes();
    refreshOsmSupplementalCarparks();
  });

  els.etaScheduledBtn.addEventListener('click', () => {
    if (state.arrivalMode !== 'scheduled') {
      state.arrivalMode = 'scheduled';
      renderEtaControls();
      renderCarparkCards();
      refreshVisiblePredictions();
    } else {
      els.etaPickerPanel.classList.toggle('hidden');
    }
  });

  els.etaTimeSelect.addEventListener('change', () => {
    state.etaHourSlot = Number(els.etaTimeSelect.value);
    renderEtaControls();
    renderCarparkCards();
    refreshVisiblePredictions();
    refreshVisibleWalkingRoutes();
    refreshOsmSupplementalCarparks();
  });

  // Supabase 唯讀預測庫設定抽屜事件
  els.openSupabaseCfgBtn.addEventListener('click', () => {
    const isHidden = els.supabaseCfgForm.classList.contains('hidden');
    if (isHidden) {
      const cfg = getActiveSupabaseConfig();
      els.supabaseUrlInput.value = cfg.url;
      els.supabaseAnonKeyInput.value = cfg.anonKey;
      els.supabaseCfgAlert.classList.add('hidden');
      els.supabaseCfgForm.classList.remove('hidden');
    } else {
      els.supabaseCfgForm.classList.add('hidden');
    }
  });

  els.closeSupabaseCfgBtn.addEventListener('click', () => {
    els.supabaseCfgForm.classList.add('hidden');
  });

  els.clearSupabaseCfgBtn.addEventListener('click', () => {
    saveLocalSupabaseConfig({ url: '', anonKey: '' });
    clearPredictionCache();
    els.supabaseUrlInput.value = '';
    els.supabaseAnonKeyInput.value = '';
    state.predictionsMap = new Map();
    state.predictionStatus = 'unconfigured';
    els.supabaseCfgForm.classList.add('hidden');
    renderEtaControls();
    renderCarparkCards();
  });

  els.supabaseCfgForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const url = els.supabaseUrlInput.value.trim();
    const anonKey = els.supabaseAnonKeyInput.value.trim();

    if (anonKey) {
      const check = validateFrontendAnonKey(anonKey);
      if (!check.valid && check.isForbiddenSecret) {
        els.supabaseCfgAlert.textContent = check.reason;
        els.supabaseCfgAlert.className =
          'px-2.5 py-1.5 rounded-lg text-[11px] bg-rose-950/70 border border-rose-500/60 text-rose-200 font-semibold';
        els.supabaseCfgAlert.classList.remove('hidden');
        return;
      }
    }

    saveLocalSupabaseConfig({ url, anonKey });
    clearPredictionCache();
    els.supabaseCfgForm.classList.add('hidden');
    await refreshVisiblePredictions();
  });

  // Phase 3: AI 綜合泊車難度、策略分析、廣東話語音問答事件
  els.aiAnalyzeBtn.addEventListener('click', () => {
    switchAppTab('ai');
    runAiStrategyAnalysis(state.aiQuestion);
  });

  els.closeAiPanelBtn.addEventListener('click', () => {
    stopCantoneseVoiceInput();
    stopVoiceSpeaking();
    switchAppTab('map');
  });

  if (els.aiVoiceBtn) {
    els.aiVoiceBtn.addEventListener('click', () => {
      triggerCantoneseVoicePrompt();
    });
  }

  if (els.aiSpeakBtn) {
    els.aiSpeakBtn.addEventListener('click', () => {
      const txt = state.aiResult?.summary || els.aiSummaryText?.textContent || '';
      speakCantoneseText(txt);
    });
  }

  // 底部 5 分頁導航列切換
  if (els.bottomTabNav) {
    els.bottomTabNav.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-switch-tab]');
      if (!btn) return;
      switchAppTab(btn.getAttribute('data-switch-tab'));
    });
  }

  if (els.eventSurgeBanner) {
    els.eventSurgeBanner.addEventListener('click', (e) => {
      const dismissBtn = e.target.closest('[data-dismiss-event-banner]');
      if (dismissBtn) {
        state.dismissedEventKey = dismissBtn.getAttribute('data-dismiss-event-banner') || '';
        els.eventSurgeBanner.classList.add('hidden');
        return;
      }
      const escBtn = e.target.closest('[data-event-escape-idx]');
      if (escBtn && state.activeEventAlert?.escapeOptions) {
        const idx = Number(escBtn.getAttribute('data-event-escape-idx'));
        const opt = state.activeEventAlert.escapeOptions[idx];
        if (opt && Number.isFinite(opt.lat) && Number.isFinite(opt.lon)) {
          setDestination(
            {
              label: opt.destLabel || opt.label,
              lat: opt.lat,
              lon: opt.lon,
              source: 'event_escape'
            },
            true
          );
          showFeedback(`🛡️ 已切換至避塞替補區「${opt.destLabel || opt.label}」搵空位！`);
        }
      }
    });
  }

  // 地圖 8 大分類膠囊切換
  if (els.mapVacancyOnlyBtn) {
    els.mapVacancyOnlyBtn.addEventListener('click', () => {
      state.onlyWithVacancy = saveOnlyWithVacancy(!state.onlyWithVacancy);
      renderVacancyOnlyBtnUi();
      renderCarparkCards();
      if (state.onlyWithVacancy) {
        const rawCnt = getRawCategoryPool().length;
        const keptCnt = getActiveCandidatePool().length;
        const hiddenCnt = Math.max(0, rawCnt - keptCnt);
        showFeedback(`已篩走 ${hiddenCnt} 個無即時空位資料嘅場地，地圖更清晰。`);
      } else {
        showFeedback('已恢復顯示全部停車場（包括無即時空位資料嘅登記場／商場）。');
      }
    });
  }

  if (els.mapCategoryPills) {
    els.mapCategoryPills.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-map-cat]');
      if (!btn) return;
      setActiveCategory(btn.getAttribute('data-map-cat'));
    });
  }

  // 首頁 8 宮格、語音 AI Hero、附近橫滑卡及商場免泊專區事件
  if (els.homeJumpSearchBtn) {
    els.homeJumpSearchBtn.addEventListener('click', () => {
      switchAppTab('map');
      setTimeout(() => els.searchInput?.focus(), 120);
    });
  }

  if (els.homeVoiceAiHero) {
    els.homeVoiceAiHero.addEventListener('click', () => {
      switchAppTab('ai');
      setTimeout(() => triggerCantoneseVoicePrompt(), 160);
    });
  }

  if (els.homeViewAllMapBtn) {
    els.homeViewAllMapBtn.addEventListener('click', () => {
      setActiveCategory('carpark', { jumpToMap: true });
    });
  }

  if (els.homePerksOnMapBtn) {
    els.homePerksOnMapBtn.addEventListener('click', () => {
      setActiveCategory('perk', { jumpToMap: true });
    });
  }

  if (els.homeUtilityGrid) {
    els.homeUtilityGrid.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-home-action]');
      if (!btn) return;
      const act = btn.getAttribute('data-home-action') || '';
      if (act.startsWith('cat:')) {
        setActiveCategory(act.slice(4), { jumpToMap: true });
      } else if (act.startsWith('tab:')) {
        switchAppTab(act.slice(4));
      } else if (act === 'scroll-perks') {
        els.homePerksSection?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    });
  }

  const handleHomeParkCardTap = (e) => {
    const card = e.target.closest('[data-home-focus-park]');
    if (!card) return;
    const parkId = card.getAttribute('data-home-focus-park');
    if (!parkId) return;
    if (state.activeCategory === 'toilet' || state.activeCategory === 'meter') {
      setActiveCategory('all');
    }
    switchAppTab('map');
    setTimeout(() => focusParkOnMap(parkId), 120);
  };
  els.homeNearbyCarousel?.addEventListener('click', handleHomeParkCardTap);
  els.homePerksList?.addEventListener('click', handleHomeParkCardTap);

  if (els.perkSearchInput) {
    els.perkSearchInput.addEventListener('input', () => {
      state.perkSearchQuery = els.perkSearchInput.value;
      renderHomeDashboard();
    });
  }

  // 即時通報分頁（抄牌報料 / 道路報料 / 運輸署特別交通消息）
  const openReportDrawer = (defaultType) => {
    if (!els.driverReportForm) return;
    els.reportTypeSelect.value = defaultType;
    els.reportStreetInput.value = state.destination.label || '';
    els.reportNoteInput.value = '';
    if (els.driverReportHeading) {
      els.driverReportHeading.textContent =
        defaultType === 'ticket'
          ? '🚨 新增抄牌報料（將於地圖插釘提醒）'
          : '🚧 新增道路／排隊報料（將於地圖插釘提醒）';
    }
    els.driverReportForm.classList.remove('hidden');
    els.reportNoteInput.focus();
  };

  els.openTicketReportBtn?.addEventListener('click', () => openReportDrawer('ticket'));
  els.openRoadReportBtn?.addEventListener('click', () => openReportDrawer('accident'));
  els.cancelReportBtn?.addEventListener('click', () => {
    els.driverReportForm?.classList.add('hidden');
  });
  els.refreshAlertsBtn?.addEventListener('click', () => {
    refreshTrafficAndDriverAlerts({ force: true });
  });

  els.driverReportForm?.addEventListener('submit', (e) => {
    e.preventDefault();
    addDriverAlert({
      type: els.reportTypeSelect.value,
      streetLabel: els.reportStreetInput.value.trim() || state.destination.label,
      lat: state.destination.lat,
      lon: state.destination.lon,
      note: els.reportNoteInput.value.trim()
    });
    state.driverAlerts = loadDriverAlerts();
    els.driverReportForm.classList.add('hidden');
    syncAlertsBadgeAndMapPins();
    renderAlertsTab();
  });

  els.alertCategoryTabs?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-alert-cat]');
    if (!btn) return;
    state.alertFilter = btn.getAttribute('data-alert-cat') || 'all';
    renderAlertsTab();
  });

  els.alertsFeedList?.addEventListener('click', (e) => {
    const locBtn = e.target.closest('[data-alert-locate]');
    if (locBtn) {
      const [latStr, lonStr] = (locBtn.getAttribute('data-alert-locate') || '').split(',');
      const lat = Number(latStr);
      const lon = Number(lonStr);
      if (Number.isFinite(lat) && Number.isFinite(lon)) {
        switchAppTab('map');
        panMapToCoords(lat, lon, 16);
      }
      return;
    }
    const delBtn = e.target.closest('[data-alert-delete]');
    if (delBtn) {
      const id = delBtn.getAttribute('data-alert-delete');
      state.driverAlerts = removeDriverAlert(id);
      syncAlertsBadgeAndMapPins();
      renderAlertsTab();
    }
  });

  // 設定分頁：座駕車型選擇
  els.vehicleProfileTabs?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-vehicle-profile]');
    if (!btn) return;
    const nextProf = saveVehicleProfile(btn.getAttribute('data-vehicle-profile'));
    state.vehicleProfile = nextProf;
    renderVehicleProfileTabs();
    if (nextProf === 'ev') {
      setActiveCategory('ev');
    } else if (nextProf === 'motorcycle') {
      setActiveCategory('motorcycle');
    } else {
      renderCarparkCards();
    }
  });

  els.refreshAiBtn.addEventListener('click', () => {
    runAiStrategyAnalysis(state.aiQuestion);
  });

  if (els.aiQuickPrompts) {
    els.aiQuickPrompts.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-ai-prompt]');
      if (!btn) return;
      const pid = btn.getAttribute('data-ai-prompt');
      const found = AI_QUICK_PROMPTS.find((p) => p.id === pid);
      if (!found) return;
      state.aiActivePromptId = found.id;
      if (els.aiQuestionInput) {
        els.aiQuestionInput.value = found.question;
      }
      runAiStrategyAnalysis(found.question);
    });
  }

  if (els.aiAskForm) {
    els.aiAskForm.addEventListener('submit', (e) => {
      e.preventDefault();
      const q = els.aiQuestionInput?.value?.trim() || '';
      state.aiActivePromptId = q ? 'custom' : 'overall';
      runAiStrategyAnalysis(q);
    });
  }

  if (els.toggleAiKeyCfgBtn && els.aiKeyCfgForm) {
    els.toggleAiKeyCfgBtn.addEventListener('click', () => {
      const hidden = els.aiKeyCfgForm.classList.contains('hidden');
      if (hidden) {
        const cfg = loadLocalAiConfig();
        els.aiProviderSelect.value = cfg.provider;
        els.aiModelInput.value = cfg.model;
        els.aiApiKeyInput.value = cfg.apiKey;
        els.aiKeyCfgForm.classList.remove('hidden');
      } else {
        els.aiKeyCfgForm.classList.add('hidden');
      }
    });

    els.aiKeyCfgForm.addEventListener('submit', (e) => {
      e.preventDefault();
      saveLocalAiConfig({
        provider: els.aiProviderSelect.value,
        model: els.aiModelInput.value,
        apiKey: els.aiApiKeyInput.value
      });
      els.aiKeyCfgForm.classList.add('hidden');
      runAiStrategyAnalysis(state.aiQuestion);
    });

    els.clearAiKeyBtn?.addEventListener('click', () => {
      saveLocalAiConfig({ provider: 'openrouter', apiKey: '', model: '' });
      els.aiApiKeyInput.value = '';
      els.aiKeyCfgForm.classList.add('hidden');
      runAiStrategyAnalysis(state.aiQuestion);
    });
  }

  // 車場卡片內嵌「⚡ 即查時租/優惠」與「✏️ 自訂時租/優惠備註」事件代理
  els.carparkList.addEventListener('click', (e) => {
    const rateDiffBtn = e.target.closest('[data-rate-diff]');
    if (rateDiffBtn) {
      const parkId = rateDiffBtn.getAttribute('data-rate-diff');
      const level = rateDiffBtn.getAttribute('data-diff-level');
      state.customDifficultyMap = saveCustomDifficulty(parkId, level);
      renderCarparkCards();
      if (state.aiPanelOpen) {
        runAiStrategyAnalysis();
      }
      return;
    }

    const lookupBtn = e.target.closest('[data-lookup-fee]');
    if (lookupBtn) {
      const parkId = lookupBtn.getAttribute('data-lookup-fee');
      triggerCardLiveFeeLookup(parkId);
      return;
    }

    const refreshLiveBtn = e.target.closest('[data-refresh-live-fee]');
    if (refreshLiveBtn) {
      const parkId = refreshLiveBtn.getAttribute('data-refresh-live-fee');
      triggerCardLiveFeeLookup(parkId, { forceRefresh: true });
      return;
    }

    const applyLiveBtn = e.target.closest('[data-apply-live-fee]');
    if (applyLiveBtn) {
      const parkId = applyLiveBtn.getAttribute('data-apply-live-fee');
      const liveData = getCachedLiveFeeResult(parkId);
      if (liveData) {
        const park = state.carparks.find((p) => p.parkId === parkId);
        const existingNote = state.customFeeNotes[parkId];
        state.customFeeNotes = saveCustomFeeNote(parkId, {
          hourlyRateText:
            liveData.suggestedHourly ||
            existingNote?.hourlyRateText ||
            park?.hourlyRateText ||
            liveData.snippets?.[0]?.slice(0, 48) ||
            '',
          privilegeText:
            liveData.suggestedPrivilege ||
            existingNote?.privilegeText ||
            park?.privilegeText ||
            ''
        });
      }
      state.editingFeeParkId = parkId;
      renderCarparkCards();
      return;
    }

    const editBtn = e.target.closest('[data-edit-fee]');
    if (editBtn) {
      const parkId = editBtn.getAttribute('data-edit-fee');
      state.editingFeeParkId = state.editingFeeParkId === parkId ? null : parkId;
      renderCarparkCards();
      return;
    }
    const cancelBtn = e.target.closest('[data-cancel-fee]');
    if (cancelBtn) {
      state.editingFeeParkId = null;
      renderCarparkCards();
      return;
    }
    const focusMapBtn = e.target.closest('[data-focus-map]');
    if (focusMapBtn) {
      const parkId = focusMapBtn.getAttribute('data-focus-map');
      focusParkOnMap(parkId);
    }
  });

  els.carparkList.addEventListener('submit', (e) => {
    const feeForm = e.target.closest('[data-fee-form]');
    if (!feeForm) return;
    e.preventDefault();
    const parkId = feeForm.getAttribute('data-fee-form');
    const hourlyVal = feeForm.elements.hourlyInput?.value || '';
    const privVal = feeForm.elements.privilegeInput?.value || '';
    const spacesVal = feeForm.elements.totalSpacesInput?.value || '';
    state.customFeeNotes = saveCustomFeeNote(parkId, {
      hourlyRateText: hourlyVal,
      privilegeText: privVal,
      totalSpaces: spacesVal
    });
    state.editingFeeParkId = null;
    renderCarparkCards();
  });
}

function registerServiceWorker() {
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js').catch((err) => {
        console.warn('Service Worker 註冊略過:', err);
      });
    });
  }
}

function handleMapDestinationPick(destPayload, onlyUpdateLabel = false) {
  if (onlyUpdateLabel) {
    if (
      Math.abs(state.destination.lat - Number(destPayload.lat)) < 0.00005 &&
      Math.abs(state.destination.lon - Number(destPayload.lon)) < 0.00005
    ) {
      state.destination = {
        ...state.destination,
        label: destPayload.label
      };
      saveLastDestination(state.destination);
      renderActiveDestination();
      showFeedback(`已於地圖鎖定目的地「${destPayload.label}」，可按「收藏此目的地」保存。`);
    }
    return;
  }
  els.searchCandidatesBox.classList.add('hidden');
  setDestination(
    {
      label: destPayload.label,
      lat: destPayload.lat,
      lon: destPayload.lon,
      source: 'map'
    },
    true
  );
}

function scrollToCarparkCard(parkId) {
  if (!parkId) return;
  if (state.activeTab !== 'map') {
    switchAppTab('map');
  }
  if (!state.listOpen) {
    setListOpen(true, { scroll: false });
  }
  requestAnimationFrame(() => {
    const cardEl = document.getElementById(`park-card-${parkId}`);
    if (!cardEl) return;
    cardEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
    cardEl.classList.remove('card-map-flash');
    void cardEl.offsetWidth;
    cardEl.classList.add('card-map-flash');
  });
}

function initApp() {
  const bootSkin = applySkinToDocument(state.activeSkinId);
  renderSkinSwitcher();
  renderMapCategoryPills();
  renderVacancyOnlyBtnUi();
  renderVehicleProfileTabs();
  renderActiveDestination();
  renderFavorites();
  renderHkIslandZoneChips();
  renderEtaControls();
  renderControlTabs();
  renderAiQuickPrompts();
  renderDrawerStates();
  renderListToggleUi();
  initParkingMap({
    destination: state.destination,
    radiusKm: state.radiusKm,
    onSelectDestination: handleMapDestinationPick,
    onScrollToCard: scrollToCarparkCard
  });
  if (bootSkin.isLight) {
    setParkingMapTileStyle('modern_light');
  }
  bindEvents();
  registerServiceWorker();
  syncParkingData();
  refreshTrafficAndDriverAlerts();
}

initApp();
