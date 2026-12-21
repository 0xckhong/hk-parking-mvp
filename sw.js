const CACHE_NAME = 'hk-parking-shell-v63';
const APP_SHELL = [
  './',
  './index.html',
  './manifest.json',
  './css/skins.css',
  './icons/apple-touch-icon.png',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './js/config.js',
  './js/icons.js',
  './js/skins.js',
  './js/mtrData.js',
  './js/hkIslandData.js',
  './js/mallData.js',
  './js/hotelData.js',
  './js/hkExtraCarparksData.js',
  './js/igeocomCarparksData.js',
  './js/driverPoisData.js',
  './js/difficultyData.js',
  './js/storage.js',
  './js/walking.js',
  './js/scoring.js',
  './js/predictions.js',
  './js/liveFeeLookup.js',
  './js/aiAdvisor.js',
  './js/alerts.js',
  './js/eventAlerts.js',
  './js/parkingTimer.js',
  './js/voiceAi.js',
  './js/meters.js',
  './js/osmCarparks.js',
  './js/mapView.js',
  './js/api.js',
  './js/app.js'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);

  // Never cache live parking API, geocoding, footpath routing, Jina reader, or serverless/Supabase calls
  if (
    url.hostname.includes('data.gov.hk') ||
    url.hostname.includes('one.gov.hk') ||
    url.hostname.includes('geodata.gov.hk') ||
    url.hostname.includes('map.gov.hk') ||
    url.hostname.includes('als.gov.hk') ||
    url.hostname.includes('unpkg.com') ||
    url.hostname.includes('openstreetmap.org') ||
    url.hostname.includes('openstreetmap.de') ||
    url.hostname.includes('arcgisonline.com') ||
    url.hostname.includes('photon.komoot.io') ||
    url.hostname.includes('overpass-api.de') ||
    url.hostname.includes('kumi.systems') ||
    url.hostname.includes('jina.ai') ||
    url.hostname.includes('githubusercontent.com') ||
    url.hostname.includes('elementshk.com') ||
    url.hostname.includes('festivalwalk.com.hk') ||
    url.hostname.includes('openrouter.ai') ||
    url.hostname.includes('deepseek.com') ||
    url.hostname.includes('supabase.co') ||
    url.pathname.includes('/api/')
  ) {
    return;
  }

  // Network-first (bypassing stale HTTP heuristic cache) with offline cache fallback
  if (event.request.method === 'GET' && url.origin === self.location.origin) {
    event.respondWith(
      fetch(event.request, { cache: 'no-cache' })
        .then((res) => {
          const clone = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone));
          return res;
        })
        .catch(() => caches.match(event.request))
    );
  }
});
