export const DATA_GOV_INFO_URL =
  'https://api.data.gov.hk/v1/carpark-info-vacancy?data=info&lang=zh_TW';

export const TD_BASIC_INFO_URL =
  'https://resource.data.one.gov.hk/td/carpark/basic_info_all.json';

export const DATA_GOV_VACANCY_URL =
  'https://api.data.gov.hk/v1/carpark-info-vacancy?data=vacancy&lang=zh_TW';

export const TD_SPECIAL_TRAFFIC_XML_URL =
  'https://resource.data.one.gov.hk/td/tc/specialtrafficnews.xml';

export const NOMINATIM_SEARCH_URL =
  'https://nominatim.openstreetmap.org/search';

export const PHOTON_SEARCH_URL =
  'https://photon.komoot.io/api/';

export const HK_GEODATA_SEARCH_URL =
  'https://www.map.gov.hk/gs/api/v1.0.0/locationSearch';

export const HK_ALS_SEARCH_URL =
  'https://www.als.gov.hk/lookup';

/**
 * 純 GitHub 零資料庫自動滾動統計分支（方案 B 預設啟用，免 API Key）
 * GitHub Actions 每 30 分鐘自動將各星期及時段嘅平均吉位與滿座機率更新至獨立 `parking-stats` 分支。
 */
export const GITHUB_STATS_BASE_URL =
  'https://raw.githubusercontent.com/0xckhong/hk-parking-mvp/parking-stats';

/**
 * Supabase 前端公開唯讀設定（選配雙軌兼容：如有填寫則優先查詢 Supabase RPC，留空則自動讀取上方 GitHub 統計庫）
 * ⚠️ 安全規範：此處只可填入唯讀嘅 SUPABASE_ANON_KEY（配合 RLS SELECT only），
 * 絕不可填入 SUPABASE_SERVICE_ROLE_KEY！
 */
export const SUPABASE_PUBLIC_CONFIG = {
  url: '',
  anonKey: ''
};

/**
 * Phase 3 正式版功能開關
 * - enableAiAdvisor: 啟用香港區可用 AI 泊車難度、策略分析及自然語言問答顧問（支援後端 /api/analyze 串接 Vertex AI asia-east2 或 OpenRouter/DeepSeek，亦支援前端自選 OpenRouter 及內置廣東話策略引擎）
 * - enableStreetMeters: 啟用運輸署資料一線通「全港 18,000+ 新式路邊咪錶毫米波雷達即時空位」（見 js/meters.js）
 */
export const FEATURE_FLAGS = {
  enableAiAdvisor: true,
  enableStreetMeters: true
};

export const VENUE_TYPE_OPTIONS = [
  { id: 'all', label: '全部車位' },
  { id: 'carpark', label: '停車場' },
  { id: 'meter', label: '路邊咪錶' }
];

export const MAP_CATEGORY_PILLS = [
  { id: 'all', label: '全部', icon: '🅿️' },
  { id: 'carpark', label: '停車場', icon: '🏢' },
  { id: 'meter', label: '錶位', icon: '📍' },
  { id: 'perk', label: '優惠', icon: '🏷️' },
  { id: 'ev', label: '充電', icon: '⚡' },
  { id: 'night', label: '泊街/夜泊', icon: '🌙' },
  { id: 'motorcycle', label: '骨位', icon: '🏍️' },
  { id: 'toilet', label: '廁所', icon: '🚻' }
];

export const VEHICLE_PROFILE_OPTIONS = [
  { id: 'car', label: '私家車 (標準)', minHeightM: 0 },
  { id: 'suv', label: '七人車 / SUV (≥1.9m)', minHeightM: 1.9 },
  { id: 'ev', label: '電動車 EV', minHeightM: 0 },
  { id: 'motorcycle', label: '電單車 (骨位)', minHeightM: 0 }
];

export const DEFAULT_FAVORITES = [
  { alias: '石硤尾 JCCAC', lat: 22.3346, lon: 114.1656 },
  { alias: '銅鑼灣時代廣場', lat: 22.2783, lon: 114.1822 },
  { alias: '尖沙咀海港城', lat: 22.2951, lon: 114.1688 }
];

export const RADIUS_OPTIONS = [
  { label: '600米', km: 0.6 },
  { label: '1公里', km: 1.0 },
  { label: '2公里', km: 2.0 },
  { label: '3.5公里', km: 3.5 }
];

export const DEFAULT_RADIUS_KM = 1.0;

export const SORT_OPTIONS = [
  { id: 'smart', label: '綜合推薦' },
  { id: 'distance', label: '最近距離' },
  { id: 'vacancy', label: '最多吉位' },
  { id: 'cheapest', label: '最平收費' }
];

export const WEEKDAY_OPTIONS = [
  { value: 0, label: '星期日', short: '周日' },
  { value: 1, label: '星期一', short: '周一' },
  { value: 2, label: '星期二', short: '周二' },
  { value: 3, label: '星期三', short: '周三' },
  { value: 4, label: '星期四', short: '周四' },
  { value: 5, label: '星期五', short: '周五' },
  { value: 6, label: '星期六', short: '周六' }
];

export const HALF_HOUR_OPTIONS = Array.from({ length: 48 }, (_, slot) => {
  const hh = String(Math.floor(slot / 2)).padStart(2, '0');
  const mm = slot % 2 === 0 ? '00' : '30';
  return { slot, label: `${hh}:${mm}` };
});
