// sw.js — 只缓存应用外壳，源数据/图片/视频一律走网络
// 策略：同源代码文件一律「网络优先」，失败才回退缓存。
// 这样发版后最多刷新一次就生效，不会像 cache-first 那样卡在旧版本。
const CACHE = 'oh-site-v13';
const VER = '?v=13';
const SHELL = [
  './', './index.html', './css/style.css' + VER,
  './js/app.js' + VER, './js/db.js' + VER, './js/net.js' + VER, './js/match.js' + VER,
  './js/sniff.js' + VER, './js/source.js' + VER, './js/cms.js' + VER, './js/eso.js' + VER, './js/api.js' + VER, './js/hls.min.js',
  './manifest.webmanifest', './icon.svg'
];

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE)
      // cache:'reload' 绕过 HTTP 缓存，避免装进一份旧的
      .then((c) => Promise.all(SHELL.map((u) =>
        fetch(new Request(u, { cache: 'reload' }))
          .then((r) => (r && r.ok ? c.put(u, r) : null))
          .catch(() => null)
      )))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;   // 跨域（图片/接口/视频）不接管

  // 同源：网络优先，失败回退缓存
  e.respondWith(
    fetch(req).then((r) => {
      if (r && r.ok) {
        const copy = r.clone();
        caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {});
      }
      return r;
    }).catch(() => caches.match(req).then((hit) => hit || caches.match('./index.html')))
  );
});
