/* 账本 Ledger — 极简 service worker
   - HTML 走 network-first：Vercel 一更新，app 立刻是新版（联网时不会卡旧版）；
     每次联网打开都顺手更新缓存，离线时打开的就是最近一次用过的版本，而不是安装那天的旧版
   - 静态库/图标走 cache-first：启动更快、可离线加载界面外壳
   - /api/*（汇率、AI）和跨域请求（Supabase 同步）完全不拦截：缓存汇率会让外币一直按旧汇率入账 */
const CACHE = 'ledger-shell-v5';
const ASSETS = [
  './index.html',
  './supabase.min.js',
  './chart.min.js'
];

self.addEventListener('install', e => {
  e.waitUntil(
    caches.open(CACHE).then(c => c.addAll(ASSETS.map(u => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  // 只处理同源 GET 的静态文件；接口和跨域请求放行，绝不缓存
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/')) return;

  // HTML / 导航：network-first，离线再回退缓存
  if (e.request.mode === 'navigate' || url.pathname.endsWith('/') || url.pathname.endsWith('.html')) {
    e.respondWith(
      fetch(e.request).then(resp => {
        if (resp.ok && (url.pathname.endsWith('/') || url.pathname.endsWith('/index.html'))) {
          const cp = resp.clone();
          e.waitUntil(caches.open(CACHE).then(c => c.put('./index.html', cp)));
        }
        return resp;
      }).catch(() => caches.match('./index.html').then(r => r || caches.match(e.request)))
    );
    return;
  }

  // 其它静态资源：cache-first，缺失则取网络并回填缓存
  e.respondWith(
    caches.match(e.request).then(r => r || fetch(e.request).then(resp => {
      if (resp.ok) {
        const cp = resp.clone();
        caches.open(CACHE).then(c => c.put(e.request, cp));
      }
      return resp;
    }))
  );
});
