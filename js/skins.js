/**
 * 可擴展多主題 Skin 註冊中心 (js/skins.js)
 *
 * 💡 日後自己新增第 5 款 Skin 只需兩步：
 * 1. 喺下方 `SKINS_REGISTRY` 陣列新增一個物件（設定 `id`, `name`, `subtitle`, `themeColor`, `gaugeStyle`, `previewBg`, `previewAccent`）。
 * 2. 喺 `css/skins.css` 加入 `[data-skin="你嘅id"] { --bg-canvas: ...; }` 覆寫 CSS Variables，即刻自動出現喺一鍵換 Skin 選單！
 */

const ACTIVE_SKIN_KEY = 'hk_parking_active_skin_v1';

export const SKINS_REGISTRY = [
  {
    id: 'cockpit',
    name: 'GT Cockpit',
    subtitle: '跑車夜視儀錶艙',
    codeTag: 'OLED // 01',
    themeColor: '#060608',
    gaugeStyle: 'segments', // 10格轉數錶分段刻度
    previewBg: '#09090c',
    previewBorder: '#ff6b00',
    previewAccent: '#ff6b00'
  },
  {
    id: 'roadsign',
    name: 'HK Roadsign',
    subtitle: '香港高架綠路牌',
    codeTag: 'TD-HK // 02',
    themeColor: '#004d2e',
    gaugeStyle: 'segments',
    previewBg: '#005c37',
    previewBorder: '#ffffff',
    previewAccent: '#00ff88'
  },
  {
    id: 'liquid',
    name: 'Liquid Glass',
    subtitle: 'CarPlay 液態玻璃',
    codeTag: 'GLASS // 03',
    themeColor: '#0a0f1e',
    gaugeStyle: 'smooth', // 流體膠囊進度條
    previewBg: 'linear-gradient(135deg, #16203a, #0b1020)',
    previewBorder: '#7dd3fc',
    previewAccent: '#38bdf8'
  },
  {
    id: 'industrial',
    name: 'Dot-Matrix',
    subtitle: '點陣機械工業風',
    codeTag: 'TE-OS // 04',
    themeColor: '#101113',
    gaugeStyle: 'segments',
    previewBg: '#141518',
    previewBorder: '#f4f4f0',
    previewAccent: '#ff3b00'
  },
  {
    id: 'daylight',
    name: 'Daylight Clean',
    subtitle: '清爽白晝高對比',
    codeTag: 'LIGHT // 05',
    isLight: true,
    themeColor: '#f1f5f9',
    gaugeStyle: 'smooth',
    previewBg: 'linear-gradient(135deg, #ffffff, #e2e8f0)',
    previewBorder: '#0284c7',
    previewAccent: '#0284c7'
  }
];

export const DEFAULT_SKIN_ID = 'cockpit';

export function getSkinMeta(skinId) {
  return (
    SKINS_REGISTRY.find((s) => s.id === skinId) ||
    SKINS_REGISTRY.find((s) => s.id === DEFAULT_SKIN_ID) ||
    SKINS_REGISTRY[0]
  );
}

export function loadSavedSkinId() {
  try {
    const saved = localStorage.getItem(ACTIVE_SKIN_KEY);
    if (saved && SKINS_REGISTRY.some((s) => s.id === saved)) {
      return saved;
    }
  } catch {
    // Fallback
  }
  return DEFAULT_SKIN_ID;
}

export function applySkinToDocument(skinId) {
  const skin = getSkinMeta(skinId);
  document.documentElement.setAttribute('data-skin', skin.id);

  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) {
    metaTheme.setAttribute('content', skin.themeColor);
  }

  try {
    localStorage.setItem(ACTIVE_SKIN_KEY, skin.id);
  } catch {
    // Ignore quota errors
  }

  return skin;
}

export function cycleNextSkin(currentSkinId) {
  const idx = SKINS_REGISTRY.findIndex((s) => s.id === currentSkinId);
  const nextIdx = idx >= 0 ? (idx + 1) % SKINS_REGISTRY.length : 0;
  return SKINS_REGISTRY[nextIdx].id;
}
