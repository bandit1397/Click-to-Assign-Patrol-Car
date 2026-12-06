/* 순찰차 배치 지도 — 오프라인 지원
 * 앱 파일: 네트워크 우선(항상 최신), 통신 불가 시 저장본 사용
 * 지도 타일: 본 적 있는 타일만 저장(일괄 내려받기 없음, OSM 이용정책 준수), 7일 지나면 갱신
 */
const APP_CACHE = 'pcm-app-v5';
const TILE_CACHE = 'pcm-tiles-v1';
const TILE_MAX = 3000;
const TILE_MAX_AGE = 7 * 24 * 3600 * 1000;

const SHELL = [
  './', './index.html', './help.html', './app.js', './style.css', './manifest.json',
  './vendor/leaflet/leaflet.js', './vendor/leaflet/leaflet.css', './vendor/qrcode.js',
  './vendor/leaflet/images/layers.png', './vendor/leaflet/images/layers-2x.png',
  './icons/icon-192.png', './icons/apple-touch-icon.png', './icons/favicon-32.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(APP_CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== APP_CACHE && k !== TILE_CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()));
});

let putCount = 0;
async function trimTiles() {
  const c = await caches.open(TILE_CACHE);
  const keys = await c.keys();
  for (let i = 0; i < keys.length - TILE_MAX; i++) await c.delete(keys[i]);
}

async function tileFetch(req) {
  const c = await caches.open(TILE_CACHE);
  const hit = await c.match(req);
  if (hit) {
    // 교차 출처 응답은 Date 헤더를 읽을 수 없어, 저장 시각을 직접 기록해 둔다.
    const age = Date.now() - Number(hit.headers.get('x-pcm-saved') || 0);
    if (age < TILE_MAX_AGE) return hit;
  }
  try {
    const res = await fetch(req);
    if (res.ok) {
      const body = await res.blob();
      const stamped = new Response(body, {
        status: 200, headers: { 'content-type': res.headers.get('content-type') || 'image/png', 'x-pcm-saved': String(Date.now()) },
      });
      await c.put(req, stamped.clone());
      if (++putCount % 100 === 0) trimTiles();
      return stamped;
    }
    return res;
  } catch (err) {
    if (hit) return hit;
    throw err;
  }
}

async function appFetch(req) {
  const c = await caches.open(APP_CACHE);
  try {
    const res = await fetch(req);
    if (res.ok) c.put(req, res.clone());
    return res;
  } catch (err) {
    const hit = await c.match(req, { ignoreSearch: true });
    if (hit) return hit;
    if (req.mode === 'navigate') {
      const idx = await c.match('./index.html');
      if (idx) return idx;
    }
    throw err;
  }
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.hostname === 'tile.openstreetmap.org') { e.respondWith(tileFetch(req)); return; }
  if (url.origin === self.location.origin) e.respondWith(appFetch(req));
});
