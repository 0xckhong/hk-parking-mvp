/**
 * 香港大型活動／演唱會／展覽爆場預警與外圍逃生車場引擎 (js/eventAlerts.js)
 *
 * 三層情報互補（$0/月，全自動運作）：
 * 1. 官方場館節目排期：讀取 parking-stats/events_schedule.json（由 GitHub Actions 定時從康文署官方 Open Data 解析紅館／伊館／文化中心排期）
 * 2. 運輸署特別交通即時掃描：掃描 specialtrafficnews.xml 內涉及啟德體育園、紅館、西九、會展、大球場、亞博、馬場嘅特別交通／封路／散場安排
 * 3. 實時異常爆場雷達：比對場館周邊 1.2km 內實時停車場空位與 30 分鐘歷史平均空位，若集體暴跌或多個核心場同時報滿／極緊張，自動亮起異常爆場警告！
 */

import { GITHUB_STATS_BASE_URL } from './config.js';
import { calculateHaversineKm } from './scoring.js';

const EVENTS_CACHE_TTL_MS = 20 * 60 * 1000;
let cachedScheduleEvents = [];
let cachedScheduleAtMs = 0;

export const HK_MAJOR_EVENT_VENUES = [
  {
    key: 'hk_coliseum',
    name: '紅館（香港體育館）',
    shortName: '紅館',
    lat: 22.3019,
    lon: 114.182,
    radiusKm: 1.2,
    tdKeywords: ['香港體育館', '紅館', '暢運道'],
    tdRequireEventHint: false,
    congestionTip: '紅磡站及置富都會於開騷前 1 小時及散場極易滿座塞死，建議提早入場或改泊外圍場。',
    escapeOptions: [
      { label: '黃埔天地（步程/1站）', destLabel: '黃埔天地', lat: 22.3046, lon: 114.1897 },
      { label: '紅磡海逸坊（2.4m闊場）', destLabel: '紅磡海逸坊停車場', lat: 22.30919, lon: 114.1914 },
      { label: '尖東帝國／康宏（避紅磡站）', destLabel: '尖東帝國中心', lat: 22.2977, lon: 114.1782 }
    ]
  },
  {
    key: 'kai_tak_sports_park',
    name: '啟德體育園（主場館／體藝館）',
    shortName: '啟德體育園',
    lat: 22.321,
    lon: 114.1972,
    radiusKm: 1.35,
    tdKeywords: ['啟德體育園', '啟德主場館', '啟德體藝館', '承啟道', '宋皇臺道'],
    tdRequireEventHint: false,
    congestionTip: '啟德有大型演出／賽事時承啟道封路或嚴重擠塞，主場館、體藝館及 AIRSIDE 極易排長龍。',
    escapeOptions: [
      { label: '新蒲崗 Mikiki（步行~10分）', destLabel: 'Mikiki 新蒲崗', lat: 22.3337, lon: 114.1966 },
      { label: '九龍灣 MegaBox（避啟德塞）', destLabel: 'MegaBox 九龍灣', lat: 22.3198, lon: 114.2089 },
      { label: '九龍灣德福（搭1站地鐵）', destLabel: '德福廣場', lat: 22.3228, lon: 114.2134 }
    ]
  },
  {
    key: 'west_kowloon',
    name: '西九文化區／圓方（AXA Wonderland・藝術公園）',
    shortName: '西九／圓方',
    lat: 22.3016,
    lon: 114.1588,
    radiusKm: 1.25,
    tdKeywords: ['西九文化區', '西九藝術公園', '戲曲中心', '博物館道', '柯士甸道西', '竹翠公園', '圓方'],
    tdRequireEventHint: true,
    congestionTip: '西九有大型音樂節／Show 時，西九藝術公園、M+ 及圓方南場經常爆滿並於博物館道倒灌排隊。',
    escapeOptions: [
      { label: '高鐵西九龍站（495位大倉）', destLabel: '高鐵西九龍站停車場', lat: 22.3038, lon: 114.1644 },
      { label: '渡船角／柯士甸外圍', destLabel: '佐敦渡船角', lat: 22.3068, lon: 114.167 },
      { label: '奧海城（車程5分避塞）', destLabel: '奧海城二期', lat: 22.3152, lon: 114.1624 }
    ]
  },
  {
    key: 'hkcec',
    name: '香港會議展覽中心（灣仔北）',
    shortName: '灣仔會展',
    lat: 22.2832,
    lon: 114.1731,
    radiusKm: 1.1,
    tdKeywords: ['會議展覽中心', '會展', '博覽道'],
    tdRequireEventHint: true,
    congestionTip: '大型展覽期間港灣道及博覽道極易水洩不通，會展兩個車場常於上午已滿座。',
    escapeOptions: [
      { label: '灣仔鷹君中心（天橋直連）', destLabel: '鷹君中心', lat: 22.2809, lon: 114.1749 },
      { label: '合和商場（避港灣道塞車）', destLabel: '合和商場', lat: 22.2745, lon: 114.1718 },
      { label: '金鐘太古廣場（步行/1站）', destLabel: '太古廣場', lat: 22.2775, lon: 114.1653 }
    ]
  },
  {
    key: 'hk_stadium',
    name: '香港大球場（掃桿埔）',
    shortName: '香港大球場',
    lat: 22.2729,
    lon: 114.1885,
    radiusKm: 1.1,
    tdKeywords: ['香港大球場', '大球場', '加路連山道', '東院道', '棉花路'],
    tdRequireEventHint: false,
    congestionTip: '大球場賽事／大型活動期間加路連山道及禮頓道全面封路改道，切勿硬闖銅鑼灣核心。',
    escapeOptions: [
      { label: '天后／炮台山外圍', destLabel: '天后', lat: 22.283, lon: 114.1924 },
      { label: '灣仔合和商場（避銅鑼灣）', destLabel: '合和商場', lat: 22.2745, lon: 114.1718 }
    ]
  },
  {
    key: 'asiaworld_expo',
    name: '亞洲國際博覽館（亞博）',
    shortName: '亞博',
    lat: 22.3218,
    lon: 113.9429,
    radiusKm: 1.8,
    tdKeywords: ['亞洲國際博覽館', '博覽館', '航天城'],
    tdRequireEventHint: false,
    congestionTip: '亞博大型演唱會／展覽時航天城及機場 1 號停車場極易爆滿，散場車龍可達 45 分鐘。',
    escapeOptions: [
      { label: '東薈城 P2/P3（1000+位轉S1）', destLabel: '東薈城名店倉', lat: 22.29, lon: 113.9414 },
      { label: '機場四號停車場（有蓋多層）', destLabel: '香港國際機場四號停車場', lat: 22.3155, lon: 113.9378 }
    ]
  },
  {
    key: 'happy_valley_race',
    name: '跑馬地馬場（快活谷夜馬）',
    shortName: '跑馬地馬場',
    lat: 22.2743,
    lon: 114.18,
    radiusKm: 1.0,
    tdKeywords: ['跑馬地馬場', '快活谷', '黃泥涌道', '夜馬'],
    tdRequireEventHint: false,
    congestionTip: '跑馬地夜馬（一般逢星期三晚）黃泥涌道及摩理臣山道實施封路改道，馬場車場亦停開。',
    escapeOptions: [
      { label: '灣仔合和商場（避黃泥涌道）', destLabel: '合和商場', lat: 22.2745, lon: 114.1718 },
      { label: '銅鑼灣利園三期', destLabel: '利園三期', lat: 22.2784, lon: 114.1859 }
    ]
  },
  {
    key: 'shatin_racecourse',
    name: '沙田馬場',
    shortName: '沙田馬場',
    lat: 22.4,
    lon: 114.2055,
    radiusKm: 1.2,
    tdKeywords: ['沙田馬場', '馬場', '彭福公園'],
    tdRequireEventHint: true,
    congestionTip: '沙田賽馬日大埔公路及沙田馬場周邊交通極為繁忙，彭福公園停車場不對外開放。',
    escapeOptions: [
      { label: '科學園 P1–P4（極多空位）', destLabel: '香港科學園', lat: 22.4265, lon: 114.2112 },
      { label: '置富第一城（避大埔公路）', destLabel: '置富第一城', lat: 22.3863, lon: 114.204 }
    ]
  },
  {
    key: 'qe_stadium',
    name: '伊利沙伯體育館（灣仔伊館）',
    shortName: '伊館',
    lat: 22.2752,
    lon: 114.179,
    radiusKm: 0.9,
    tdKeywords: ['伊利沙伯體育館', '伊館'],
    tdRequireEventHint: false,
    congestionTip: '伊館有大型演出時愛群道及摩理臣山道車位非常緊張，建議泊往灣仔皇后大道東一帶。',
    escapeOptions: [
      { label: '合和商場（步行~6分）', destLabel: '合和商場', lat: 22.2745, lon: 114.1718 },
      { label: '利東街停車場', destLabel: '灣仔利東街', lat: 22.2759, lon: 114.1719 }
    ]
  },
  {
    key: 'hk_cultural_centre',
    name: '香港文化中心（尖沙咀海旁）',
    shortName: '香港文化中心',
    lat: 22.2939,
    lon: 114.1704,
    radiusKm: 0.9,
    tdKeywords: ['香港文化中心', '梳士巴利道'],
    tdRequireEventHint: true,
    congestionTip: '文化中心晚間有大型演出時，梳士巴利道及海港城南端車龍較長。',
    escapeOptions: [
      { label: 'H Zentre（中間道）', destLabel: 'H Zentre', lat: 22.2953, lon: 114.1733 },
      { label: 'K11 Art Mall / 美麗華', destLabel: 'K11 Art Mall', lat: 22.2977, lon: 114.1736 }
    ]
  }
];

function getHktDateIso(offsetDays = 0) {
  const nowHkt = new Date(Date.now() + 8 * 60 * 60 * 1000 + offsetDays * 86400 * 1000);
  return nowHkt.toISOString().slice(0, 10);
}

function getTargetDateIsoForMode(arrivalMode, etaDayOfWeek) {
  const todayIso = getHktDateIso(0);
  if (arrivalMode !== 'scheduled') return todayIso;
  const nowHkt = new Date(Date.now() + 8 * 60 * 60 * 1000);
  const curDow = nowHkt.getUTCDay();
  const diff = (Number(etaDayOfWeek) - curDow + 7) % 7;
  return getHktDateIso(diff);
}

/**
 * 從 GitHub `parking-stats` 分支載入官方大型場館演出排期表 (events_schedule.json)
 */
export async function fetchVenueEventsSchedule({ force = false } = {}) {
  if (!force && cachedScheduleAtMs > 0 && Date.now() - cachedScheduleAtMs < EVENTS_CACHE_TTL_MS) {
    return cachedScheduleEvents;
  }
  if (!GITHUB_STATS_BASE_URL) return [];

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const bucket = Math.floor(Date.now() / (10 * 60 * 1000));
    const res = await fetch(
      `${GITHUB_STATS_BASE_URL.replace(/\/+$/, '')}/events_schedule.json?t=${bucket}`,
      { signal: controller.signal }
    );
    if (!res.ok) return cachedScheduleEvents;
    const data = await res.json();
    if (Array.isArray(data?.events)) {
      cachedScheduleEvents = data.events;
      cachedScheduleAtMs = Date.now();
    }
    return cachedScheduleEvents;
  } catch {
    return cachedScheduleEvents;
  } finally {
    clearTimeout(timer);
  }
}

function detectTdEventMessagesForVenue(venue, tdAlerts = []) {
  if (!Array.isArray(tdAlerts) || tdAlerts.length === 0) return [];
  const eventHintRegex = /活動|演出|演唱會|音樂|賽事|球賽|展覽|賽馬|特別交通|封路|人潮|散場|人流|管制/;
  return tdAlerts.filter((a) => {
    const text = `${a?.title || ''} ${a?.body || ''}`;
    const kwHit = venue.tdKeywords.some((kw) => text.includes(kw));
    if (!kwHit) return false;
    if (venue.tdRequireEventHint) {
      return eventHintRegex.test(text);
    }
    return true;
  });
}

function detectLiveParkingAnomalyForVenue(venue, carparks = [], predictionsMap = new Map()) {
  if (!Array.isArray(carparks) || carparks.length === 0) return null;
  const liveNearby = carparks.filter((p) => {
    if (!p || p.isStreetMeter || p.isToiletPoi || p.isLandsdRegistry || p.isEpdEvSite) {
      return false;
    }
    const ve = p.vacancyEval;
    if (!ve || ve.vacancyType !== 'A' || typeof ve.rawVacancy !== 'number' || ve.rawVacancy < 0) {
      return false;
    }
    return calculateHaversineKm(venue.lat, venue.lon, p.latitude, p.longitude) <= venue.radiusKm;
  });

  if (liveNearby.length < 2) return null;

  let fullCount = 0;
  let tightCount = 0;
  let totalLiveSpaces = 0;
  let dropCount = 0;
  let comparedCount = 0;
  const squeezedNames = [];

  for (const p of liveNearby) {
    const vac = p.vacancyEval.rawVacancy;
    totalLiveSpaces += vac;
    if (vac === 0) {
      fullCount += 1;
      squeezedNames.push(p.name.replace(/停車場.*$/, ''));
    } else if (vac <= 6) {
      tightCount += 1;
      squeezedNames.push(p.name.replace(/停車場.*$/, ''));
    }

    const pred =
      predictionsMap instanceof Map
        ? predictionsMap.get(p.parkId) ||
          (p.predictionParkId ? predictionsMap.get(p.predictionParkId) : null)
        : null;
    if (pred && pred.avgVacancy >= 20) {
      comparedCount += 1;
      if (vac <= Math.max(5, Math.round(pred.avgVacancy * 0.3))) {
        dropCount += 1;
      }
    }
  }

  const ratioTight = (fullCount + tightCount) / liveNearby.length;
  const severeDrop = comparedCount >= 2 && dropCount >= 2;
  const clusterFull =
    (fullCount >= 2 && ratioTight >= 0.45) ||
    (fullCount + tightCount >= 3 && totalLiveSpaces <= 35);

  if (!severeDrop && !clusterFull) return null;

  return {
    fullCount,
    tightCount,
    liveNearbyCount: liveNearby.length,
    totalLiveSpaces,
    dropCount,
    severeDrop,
    sampleNames: [...new Set(squeezedNames)].slice(0, 3)
  };
}

function checkWednesdayHappyValleyHeuristic(venue, arrivalMode, etaDayOfWeek, etaHourSlot) {
  if (venue.key !== 'happy_valley_race') return null;
  const nowHkt = new Date(Date.now() + 8 * 60 * 60 * 1000);
  const month = nowHkt.getUTCMonth() + 1; // 1..12 (馬季一般為 9 月至翌年 7 月)
  if (month === 8) return null;

  const targetDow = arrivalMode === 'scheduled' ? Number(etaDayOfWeek) : nowHkt.getUTCDay();
  const targetSlot =
    arrivalMode === 'scheduled'
      ? Number(etaHourSlot)
      : nowHkt.getUTCHours() * 2 + (nowHkt.getUTCMinutes() >= 30 ? 1 : 0);

  if (targetDow === 3 && targetSlot >= 34 && targetSlot <= 46) {
    return '逢星期三晚（17:00–23:30）通常係跑馬地夜馬賽馬日，黃泥涌道會封路改道及馬場封場';
  }
  return null;
}

/**
 * 評估某個目的地是否受全港主要場館活動／特別交通／實時異常爆場影響
 */
export function evaluateEventSurgeForDestination({
  destination,
  carparks = [],
  tdAlerts = [],
  predictionsMap = new Map(),
  scheduleEvents = cachedScheduleEvents,
  arrivalMode = 'now',
  etaDayOfWeek = 0,
  etaHourSlot = 28
}) {
  if (!destination || !Number.isFinite(destination.lat) || !Number.isFinite(destination.lon)) {
    return null;
  }

  const targetDateIso = getTargetDateIsoForMode(arrivalMode, etaDayOfWeek);
  const nearbyVenues = HK_MAJOR_EVENT_VENUES.map((v) => ({
    venue: v,
    distKm: calculateHaversineKm(destination.lat, destination.lon, v.lat, v.lon)
  }))
    .filter((x) => x.distKm <= x.venue.radiusKm)
    .sort((a, b) => a.distKm - b.distKm);

  if (nearbyVenues.length === 0) return null;

  let bestAlert = null;

  for (const { venue, distKm } of nearbyVenues) {
    const matchedShows = (Array.isArray(scheduleEvents) ? scheduleEvents : []).filter(
      (ev) => ev?.venueKey === venue.key && Array.isArray(ev.dates) && ev.dates.includes(targetDateIso)
    );
    const matchedTd = arrivalMode === 'now' ? detectTdEventMessagesForVenue(venue, tdAlerts) : [];
    const anomaly =
      arrivalMode === 'now'
        ? detectLiveParkingAnomalyForVenue(venue, carparks, predictionsMap)
        : null;
    const raceHeuristic = checkWednesdayHappyValleyHeuristic(
      venue,
      arrivalMode,
      etaDayOfWeek,
      etaHourSlot
    );

    const reasons = [];
    const badges = [];
    let severityScore = 0;

    if (matchedShows.length > 0) {
      const topShow = matchedShows[0];
      const timeStr = topShow.times?.length ? ` ${topShow.times[0]}` : '';
      reasons.push(`🎤 官方排期：${venue.shortName}「${topShow.title}」(${targetDateIso}${timeStr})`);
      badges.push('官方有Show');
      severityScore += 3;
    }

    if (matchedTd.length > 0) {
      reasons.push(`🚧 運輸署特別交通：${matchedTd[0].title}`);
      badges.push('特別交通管制');
      severityScore += 3;
    }

    if (anomaly) {
      const namesText = anomaly.sampleNames.length > 0 ? `（如 ${anomaly.sampleNames.join('、')}）` : '';
      const anomalyMsg = anomaly.severeDrop
        ? `🔥 實時空位異常暴跌：周邊 ${anomaly.dropCount} 個核心場比平時少超過 70%${namesText}`
        : `🔥 周邊實時集體爆場：${anomaly.liveNearbyCount} 個實時場內有 ${anomaly.fullCount} 個已滿、${anomaly.tightCount} 個極緊張${namesText}`;
      reasons.push(anomalyMsg);
      badges.push('實時異常爆場');
      severityScore += 2;
    }

    if (raceHeuristic && reasons.length === 0) {
      reasons.push(`🏇 ${raceHeuristic}`);
      badges.push('夜馬封路提醒');
      severityScore += 1;
    }

    if (severityScore === 0) continue;

    const candidate = {
      venueKey: venue.key,
      venueName: venue.name,
      shortName: venue.shortName,
      distKm,
      severity: severityScore >= 3 ? 'high' : 'medium',
      severityScore,
      badges,
      reasons,
      headline:
        matchedShows.length > 0
          ? `${venue.shortName}有演出活動・周邊極易爆場`
          : matchedTd.length > 0
            ? `${venue.shortName}實施特別交通／活動管制`
            : anomaly
              ? `${venue.shortName}周邊實時異常爆場（疑似有活動）`
              : `${venue.shortName}活動交通提醒`,
      tip: venue.congestionTip,
      escapeOptions: venue.escapeOptions || []
    };

    if (!bestAlert || candidate.severityScore > bestAlert.severityScore) {
      bestAlert = candidate;
    }
  }

  return bestAlert;
}

/**
 * 掃描全港 10 大活動場館，回傳目前有活動／特別交通／異常爆場嘅地圖警示釘
 */
export function getActiveEventVenueMapPins({
  carparks = [],
  tdAlerts = [],
  predictionsMap = new Map(),
  scheduleEvents = cachedScheduleEvents
}) {
  const todayIso = getHktDateIso(0);
  const pins = [];

  for (const venue of HK_MAJOR_EVENT_VENUES) {
    const matchedShows = (Array.isArray(scheduleEvents) ? scheduleEvents : []).filter(
      (ev) => ev?.venueKey === venue.key && Array.isArray(ev.dates) && ev.dates.includes(todayIso)
    );
    const matchedTd = detectTdEventMessagesForVenue(venue, tdAlerts);
    const anomaly = detectLiveParkingAnomalyForVenue(venue, carparks, predictionsMap);

    if (matchedShows.length === 0 && matchedTd.length === 0 && !anomaly) continue;

    const title = matchedShows[0]
      ? `${venue.shortName}今日有Show：${matchedShows[0].title}`
      : matchedTd[0]
        ? `${venue.shortName}特別交通：${matchedTd[0].title}`
        : `${venue.shortName}周邊實時異常爆場（疑似有大型活動）`;

    pins.push({
      id: `evt-${venue.key}`,
      source: 'event_radar',
      type: 'event',
      badge: matchedShows.length > 0 ? '🎤 場館有Show' : matchedTd.length > 0 ? '🎤 活動管制' : '🔥 異常爆場',
      streetLabel: venue.shortName,
      title,
      body: venue.congestionTip,
      timeText: matchedShows[0]?.times?.[0] ? `今日 ${matchedShows[0].times[0]}` : '實時監測中',
      lat: venue.lat,
      lon: venue.lon
    });
  }

  return pins;
}
