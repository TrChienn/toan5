const CACHE_VERSION = "on-tap-toan-v20261207-2";
const CORE_SHELL_URLS = [
  "./",
  "./index.html",
  "./style.css?v=20261207-2",
  "./app.js?v=20261207-2",
  "./manifest.webmanifest",
  "./assets/icon.svg",
  "./data/grades.json",
];

const EXTERNAL_ASSET_HOSTS = new Set([
  "cdn.jsdelivr.net",
  "fonts.googleapis.com",
  "fonts.gstatic.com",
]);

function normalizeCacheRequest(request) {
  try {
    const url = new URL(request.url);
    // Chuẩn hóa đường dẫn JSON dữ liệu (bỏ ?v=... động) để đọc được khi offline
    if (url.origin === self.location.origin && /\/data\/.*\.json$/i.test(url.pathname)) {
      url.search = "";
      return new Request(url.toString(), { method: "GET" });
    }
  } catch {
    // Giữ nguyên nếu URL không parse được
  }
  return request;
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_VERSION)
      .then((cache) => cache.addAll(CORE_SHELL_URLS))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key !== CACHE_VERSION)
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (!req || req.method !== "GET") return;

  let url;
  try {
    url = new URL(req.url);
  } catch {
    return;
  }

  // Tuyệt đối không cache các request gửi tới Google Apps Script
  if (url.hostname === "script.google.com" || url.hostname === "script.googleusercontent.com") {
    return;
  }

  // Tài nguyên cùng domain (HTML, CSS, JS, JSON đề, SVG): Network-first + fallback cache
  if (url.origin === self.location.origin) {
    event.respondWith(
      fetch(req)
        .then((networkRes) => {
          if (networkRes && networkRes.ok) {
            const cacheKey = normalizeCacheRequest(req);
            const copy = networkRes.clone();
            caches.open(CACHE_VERSION).then((cache) => cache.put(cacheKey, copy));
          }
          return networkRes;
        })
        .catch(async () => {
          const cache = await caches.open(CACHE_VERSION);
          const normalizedKey = normalizeCacheRequest(req);
          const cached =
            (await cache.match(normalizedKey)) ||
            (await cache.match(req, { ignoreSearch: true }));
          if (cached) return cached;
          if (req.mode === "navigate") {
            const shell = await cache.match("./index.html");
            if (shell) return shell;
          }
          return new Response("Ngoại tuyến và chưa có dữ liệu lưu tạm.", {
            status: 503,
            statusText: "Service Unavailable",
            headers: { "Content-Type": "text/plain; charset=utf-8" },
          });
        }),
    );
    return;
  }

  // CDN KaTeX & Google Fonts: Stale-while-revalidate
  if (EXTERNAL_ASSET_HOSTS.has(url.hostname)) {
    event.respondWith(
      caches.open(CACHE_VERSION).then(async (cache) => {
        const cached = await cache.match(req);
        const networkPromise = fetch(req)
          .then((res) => {
            if (res && res.ok) {
              cache.put(req, res.clone());
            }
            return res;
          })
          .catch(() => null);
        return cached || (await networkPromise) || new Response("", { status: 504 });
      }),
    );
  }
});
