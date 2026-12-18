// ALL Fiction 스튜디오 서비스 워커: 앱 화면을 저장해 두고 설치(PWA)를 가능하게 함
// 새 버전을 올리면 VERSION 을 바꿔 주세요 (js/app.js 의 WEB_VERSION 과 같게)
const VERSION = '0.8.3';
const CACHE = 'af-shell-' + VERSION;
const SHELL = [
  './', 'index.html', 'style.css', 'manifest.webmanifest', 'privacy.html',
  'js/app.js', 'js/lock.js', 'js/config.js', 'js/drive.js', 'js/gemini.js', 'js/mdx.js', 'js/prosody.js', 'js/worker.js', 'js/timbre.js',
  'icons/icon-192.png', 'icons/icon-512.png',
];
self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k.startsWith('af-shell-') && k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});
// 같은 주소의 화면 파일만: 네트워크 먼저, 안 되면 저장본. Google·Gemini·모델 파일은 건드리지 않음
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.includes('/vendor/') || url.pathname.includes('/models/')) return;
  e.respondWith(
    // no-cache: 브라우저 HTTP 캐시(최대 10분)에 남은 옛 버전 대신 항상 서버에 새 버전이 있는지 물어봄
    fetch(e.request, { cache: 'no-cache' }).then((res) => {
      if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); }
      return res;
    }).catch(() => caches.match(e.request, { ignoreSearch: true }).then((r) => r || caches.match('index.html'))),
  );
});
