// sw.js —— 轻量静态资源缓存：
// - 重型资产（beagle.glb / three.js 引擎 / 音频）采用「缓存优先 + 后台静默更新」，二次打开几乎秒进；
// - 轻量代码（index.html / style.css / app.bundle.js）采用「网络优先 + 断网缓存兜底」，确保每次发版即时生效。
const CACHE_NAME = 'wash-beagle-v1';

const HEAVY_RE = /\/assets\/(?:beagle\.glb|vendor\/|audio\/)/;
const CODE_RE = /(?:\/$|\/index\.html$|\/assets\/(?:style\.css|app\.bundle\.js)$)/;

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // 1. 重型静态资源：优先瞬时读本地缓存，同时后台检查更新（二次秒开核心）
  if (HEAVY_RE.test(url.pathname)) {
    event.respondWith(
      caches.open(CACHE_NAME).then((cache) =>
        cache.match(req).then((cached) => {
          const netFetch = fetch(req).then((res) => {
            if (res && res.ok) cache.put(req, res.clone());
            return res;
          }).catch(() => cached);
          return cached || netFetch;
        })
      )
    );
    return;
  }

  // 2. HTML / CSS / 打包脚本：优先走网络拿最新版，弱网/断网时回退缓存
  if (CODE_RE.test(url.pathname)) {
    event.respondWith(
      caches.open(CACHE_NAME).then((cache) =>
        fetch(req).then((res) => {
          if (res && res.ok) cache.put(req, res.clone());
          return res;
        }).catch(() => cache.match(req))
      )
    );
  }
});
