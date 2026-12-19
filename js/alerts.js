/**
 * 香港即時道路及抄牌通報引擎 (js/alerts.js)
 *
 * 雙引擎設計（徹底解決同類泊車 App 無人報料時成版空白嘅冷啟動問題）：
 * 1. 官方實時交通引擎：瀏覽器直連香港運輸署「特別交通消息」開放數據 XML (`CORS=*`，免後端、$0/月)，
 *    自動解析全港最新交通意外、封路、壞車及擠塞消息，並自動定位香港 18 區／主要幹道座標。
 * 2. 車主即時報料引擎：支援一鍵提交「🚨 抄牌報料（咖啡仔／交通警）」、「💥 交通意外」、「🚧 臨時封路」或「🅿️ 車場排長龍」，
 *    即時插釘到主地圖（4 小時內有效高亮），並提供一鍵產生 WhatsApp 車友群組通報訊息連地圖定位。
 */

import { TD_SPECIAL_TRAFFIC_XML_URL } from './config.js';
import { buildGoogleMapsUrl } from './scoring.js';

const DRIVER_ALERTS_KEY = 'hk_parking_driver_alerts_v1';
const TD_CACHE_TTL_MS = 2 * 60 * 1000;

let cachedTdAlerts = null;
let cachedTdAtMs = 0;

export const ALERT_CATEGORY_TABS = [
  { id: 'all', label: '全部' },
  { id: 'ticket', label: '🚨 抄牌' },
  { id: 'accident', label: '💥 交通意外' },
  { id: 'closure', label: '🚧 封路/擠塞' },
  { id: 'queue', label: '🅿️ 車場排隊' }
];

const HK_ROAD_AND_AREA_COORDS = [
  { kw: ['紅磡海底隧道', '紅隧'], lat: 22.3028, lon: 114.1812, area: '紅磡海底隧道' },
  { kw: ['東區海底隧道', '東隧'], lat: 22.2974, lon: 114.2336, area: '東區海底隧道' },
  { kw: ['西區海底隧道', '西隧'], lat: 22.2983, lon: 114.1544, area: '西區海底隧道' },
  { kw: ['獅子山隧道', '獅隧'], lat: 22.3532, lon: 114.1782, area: '獅子山隧道' },
  { kw: ['大老山隧道'], lat: 22.3586, lon: 114.2121, area: '大老山隧道' },
  { kw: ['城門隧道'], lat: 22.3792, lon: 114.1419, area: '城門隧道' },
  { kw: ['將軍澳隧道'], lat: 22.3177, lon: 114.2485, area: '將軍澳隧道' },
  { kw: ['香港仔隧道'], lat: 22.2602, lon: 114.1781, area: '香港仔隧道' },
  { kw: ['吐露港公路'], lat: 22.4351, lon: 114.1952, area: '吐露港公路' },
  { kw: ['屯門公路'], lat: 22.3724, lon: 114.0415, area: '屯門公路' },
  { kw: ['龍翔道'], lat: 22.3418, lon: 114.1842, area: '龍翔道' },
  { kw: ['觀塘繞道', '觀塘道'], lat: 22.3145, lon: 114.2211, area: '觀塘' },
  { kw: ['東區走廊'], lat: 22.2908, lon: 114.2055, area: '東區走廊' },
  { kw: ['告士打道'], lat: 22.2797, lon: 114.1768, area: '灣仔告士打道' },
  { kw: ['加士居道', '公主道'], lat: 22.3095, lon: 114.1755, area: '油麻地/何文田' },
  { kw: ['呈祥道'], lat: 22.3408, lon: 114.1518, area: '呈祥道' },
  { kw: ['北大嶼山公路', '青馬大橋'], lat: 22.3447, lon: 114.0598, area: '青嶼幹線' },
  { kw: ['高鐵', '西九龍站', '柯士甸'], lat: 22.3036, lon: 114.1651, area: '西九龍' },
  { kw: ['旺角', '彌敦道', '亞皆老街'], lat: 22.3193, lon: 114.1694, area: '旺角' },
  { kw: ['尖沙咀', '梳士巴利道', '廣東道'], lat: 22.2974, lon: 114.1722, area: '尖沙咀' },
  { kw: ['銅鑼灣', '軒尼詩道'], lat: 22.2801, lon: 114.1839, area: '銅鑼灣' },
  { kw: ['中環', '金鐘', '夏慤道'], lat: 22.2816, lon: 114.1619, area: '中環/金鐘' },
  { kw: ['沙田', '大涌橋路', '沙田路'], lat: 22.3826, lon: 114.1899, area: '沙田' },
  { kw: ['荃灣', '青山公路'], lat: 22.3718, lon: 114.1139, area: '荃灣' },
  { kw: ['元朗', '博愛交匯處'], lat: 22.4445, lon: 114.0322, area: '元朗' },
  { kw: ['大埔', '粉嶺公路', '上水'], lat: 22.4755, lon: 114.1492, area: '大埔/北區' },
  { kw: ['將軍澳', '環保大道', '寶琳'], lat: 22.3075, lon: 114.2598, area: '將軍澳' },
  { kw: ['深水埗', '長沙灣', '荔枝角'], lat: 22.3352, lon: 114.1525, area: '深水埗/荔枝角' }
];

function inferCoordsFromTrafficText(text = '') {
  for (const entry of HK_ROAD_AND_AREA_COORDS) {
    for (const k of entry.kw) {
      if (text.includes(k)) {
        return { lat: entry.lat, lon: entry.lon, area: entry.area };
      }
    }
  }
  return null;
}

function classifyTdTrafficMessage(text = '') {
  if (/交通意外|意外|壞車|碰撞|翻側/.test(text)) {
    return { type: 'accident', badge: '交通意外', tone: 'amber' };
  }
  if (/封閉|封路|改道|擠塞|車龍|繁忙|暫停/.test(text)) {
    return { type: 'closure', badge: '封路 / 路況', tone: 'blue' };
  }
  return { type: 'closure', badge: '特別交通消息', tone: 'blue' };
}

export async function fetchTdSpecialTrafficNews({ force = false } = {}) {
  if (!force && cachedTdAlerts && Date.now() - cachedTdAtMs < TD_CACHE_TTL_MS) {
    return cachedTdAlerts;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const res = await fetch(TD_SPECIAL_TRAFFIC_XML_URL, { signal: controller.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const xmlText = await res.text();
    const doc = new DOMParser().parseFromString(xmlText, 'application/xml');
    const nodes = Array.from(doc.querySelectorAll('message'));

    const parsed = nodes
      .map((node, idx) => {
        const msgId = node.querySelector('msgID')?.textContent?.trim() || `td-${idx}`;
        const chinText = (
          node.querySelector('ChinText')?.textContent ||
          node.querySelector('ChinShort')?.textContent ||
          ''
        )
          .replace(/\r/g, '')
          .replace(/\n{3,}/g, '\n\n')
          .trim();
        if (!chinText) return null;

        const refDate = (node.querySelector('ReferenceDate')?.textContent || '').trim();
        const cls = classifyTdTrafficMessage(chinText);
        const geo = inferCoordsFromTrafficText(chinText);
        const firstLine = chinText.split('\n')[0].slice(0, 44);

        return {
          id: `td-${msgId}`,
          source: 'td_official',
          type: cls.type,
          badge: `運輸署 · ${cls.badge}`,
          tone: cls.tone,
          title: firstLine,
          body: chinText,
          streetLabel: geo?.area || '全港交通消息',
          timeText: refDate || '剛剛更新',
          lat: geo?.lat ?? null,
          lon: geo?.lon ?? null,
          createdAtMs: Date.now() - idx * 1000
        };
      })
      .filter(Boolean);

    cachedTdAlerts = parsed;
    cachedTdAtMs = Date.now();
    return parsed;
  } catch (err) {
    console.warn('拉取運輸署特別交通消息失敗:', err);
    return cachedTdAlerts || [];
  } finally {
    clearTimeout(timer);
  }
}

export function loadDriverAlerts() {
  try {
    const raw = localStorage.getItem(DRIVER_ALERTS_KEY);
    if (!raw) return [];
    const list = JSON.parse(raw);
    if (!Array.isArray(list)) return [];
    const cutoffMs = Date.now() - 48 * 60 * 60 * 1000; // 保留最近 48 小時報料
    return list.filter((x) => x && typeof x.id === 'string' && Number(x.createdAtMs) > cutoffMs);
  } catch {
    return [];
  }
}

function saveDriverAlerts(list) {
  try {
    localStorage.setItem(DRIVER_ALERTS_KEY, JSON.stringify(list.slice(0, 60)));
  } catch {
    // Ignore storage quota
  }
}

export function addDriverAlert({ type = 'ticket', streetLabel = '', lat, lon, note = '' }) {
  const typeMeta = {
    ticket: { badge: '抄牌報料', defaultTitle: '附近有人通報抄牌活動（留意違泊）', tone: 'red' },
    accident: { badge: '交通意外', defaultTitle: '車主通報交通意外／壞車阻路', tone: 'amber' },
    closure: { badge: '臨時封路', defaultTitle: '車主通報封路／嚴重擠塞', tone: 'blue' },
    queue: { badge: '車場排隊', defaultTitle: '車主通報停車場入口排長龍', tone: 'amber' }
  };
  const meta = typeMeta[type] || typeMeta.ticket;
  const now = new Date();
  const hhmm = now.toLocaleTimeString('zh-HK', { hour12: false, hour: '2-digit', minute: '2-digit' });
  const mmdd = `${now.getMonth() + 1}月${now.getDate()}日 ${hhmm}`;

  const cleanNote = String(note || '').trim();
  const cleanStreet = String(streetLabel || '香港路段').trim();
  const alertItem = {
    id: `usr-${Date.now().toString(36)}`,
    source: 'driver',
    type,
    badge: meta.badge,
    tone: meta.tone,
    title: cleanNote || meta.defaultTitle,
    body: cleanNote ? `${meta.defaultTitle}：${cleanNote}` : meta.defaultTitle,
    streetLabel: cleanStreet,
    timeText: mmdd,
    lat: Number.isFinite(Number(lat)) ? Number(lat) : null,
    lon: Number.isFinite(Number(lon)) ? Number(lon) : null,
    createdAtMs: Date.now()
  };

  const current = loadDriverAlerts();
  current.unshift(alertItem);
  saveDriverAlerts(current);
  return alertItem;
}

export function removeDriverAlert(alertId) {
  const next = loadDriverAlerts().filter((a) => a.id !== alertId);
  saveDriverAlerts(next);
  return next;
}

/**
 * 取出最近 4 小時內有座標嘅車主報料／交通意外，直接插釘到主地圖提醒司機
 */
export function getActiveMapAlerts(combinedAlerts = []) {
  const activeCutoff = Date.now() - 4 * 60 * 60 * 1000;
  return combinedAlerts.filter(
    (a) =>
      Number.isFinite(a.lat) &&
      Number.isFinite(a.lon) &&
      (a.source === 'driver' ? a.createdAtMs >= activeCutoff : a.type === 'accident')
  );
}

export function buildWhatsAppAlertShareUrl(alert) {
  const mapUrl =
    Number.isFinite(alert.lat) && Number.isFinite(alert.lon)
      ? buildGoogleMapsUrl(alert.lat, alert.lon)
      : 'https://0xckhong.github.io/hk-parking-mvp/';
  const emoji = alert.type === 'ticket' ? '🚨' : alert.type === 'accident' ? '💥' : '🚧';
  const msg = `${emoji} 【${alert.badge}】${alert.streetLabel}\n${alert.title}\n🕒 ${alert.timeText}\n📍 位置：${mapUrl}`;
  return `https://wa.me/?text=${encodeURIComponent(msg)}`;
}
