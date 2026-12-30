/* DeuxCer Offline-First PWA Service Worker
 * Precaches the full app shell, IBM Plex fonts, icons, and SQLite-WASM binary
 * so cold launch in Airplane Mode boots straight into Live Mode with 0 network.
 */

const CACHE_PREFIX = "deuxcer-shell-";
const DEFAULT_CACHE = `${CACHE_PREFIX}v1`;
let activeCacheName = null;

async function readCachedManifestName() {
  try {
    const keys = await caches.keys();
    const shellKeys = keys.filter((k) => k.startsWith(CACHE_PREFIX));
    for (const key of shellKeys) {
      const cache = await caches.open(key);
      const hit = await cache.match("/precache-manifest.json");
      if (hit && hit.ok) {
        const manifest = await hit.json();
        if (typeof manifest?.version === "string" && manifest.version.length > 0) {
          return `${CACHE_PREFIX}${manifest.version}`;
        }
      }
    }
  } catch {
    // Ignore cache read failures
  }
  return null;
}

async function resolvePrecacheManifest() {
  try {
    const res = await fetch("/precache-manifest.json", { cache: "no-store" });
    if (!res.ok) {
      return {
        cacheName: DEFAULT_CACHE,
        urls: ["/", "/index.html", "/manifest.webmanifest"],
        resolved: false,
        rawResponse: null,
      };
    }
    const cloneForCache = res.clone();
    const manifest = await res.json();
    const version =
      typeof manifest?.version === "string" && manifest.version.length > 0
        ? manifest.version
        : "v1";
    const urls = Array.isArray(manifest?.urls) ? manifest.urls : ["/", "/index.html"];
    return {
      cacheName: `${CACHE_PREFIX}${version}`,
      urls,
      resolved: true,
      rawResponse: cloneForCache,
    };
  } catch {
    const cachedName = await readCachedManifestName();
    return {
      cacheName: cachedName || DEFAULT_CACHE,
      urls: ["/", "/index.html", "/manifest.webmanifest"],
      resolved: Boolean(cachedName),
      rawResponse: null,
    };
  }
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const { cacheName, urls, rawResponse } = await resolvePrecacheManifest();
      activeCacheName = cacheName;
      const cache = await caches.open(cacheName);
      if (rawResponse) {
        try {
          await cache.put("/precache-manifest.json", rawResponse);
        } catch {
          // Best-effort manifest cache
        }
      }
      // Add assets individually so a single optional miss never aborts precaching
      await Promise.all(
        urls.map(async (url) => {
          try {
            const req = new Request(url, { cache: "reload" });
            const res = await fetch(req);
            if (res.ok) {
              await cache.put(url, res);
            }
          } catch {
            // Skip unreachable asset during install
          }
        }),
      );
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      let keepCacheName = activeCacheName;
      if (!keepCacheName) {
        const { cacheName, resolved } = await resolvePrecacheManifest();
        if (resolved) {
          keepCacheName = cacheName;
          activeCacheName = cacheName;
        }
      }
      // Only prune older caches when the active versioned cache name is known;
      // if activation happens offline without manifest metadata, keep existing caches intact.
      if (keepCacheName) {
        const keys = await caches.keys();
        await Promise.all(
          keys
            .filter((k) => k.startsWith(CACHE_PREFIX) && k !== keepCacheName)
            .map((k) => caches.delete(k)),
        );
      }
      await self.clients.claim();
    })(),
  );
});

async function matchAnyDeuxCerCache(requestOrUrl) {
  if (activeCacheName) {
    try {
      const active = await caches.open(activeCacheName);
      const hit = await active.match(requestOrUrl, { ignoreSearch: false });
      if (hit) return hit;
    } catch {
      // Fall through to scanning remaining shell caches
    }
  }
  const keys = await caches.keys();
  const shellKeys = keys.filter((k) => k.startsWith(CACHE_PREFIX));
  for (const key of shellKeys) {
    if (key === activeCacheName) continue;
    const cache = await caches.open(key);
    const hit = await cache.match(requestOrUrl, { ignoreSearch: false });
    if (hit) return hit;
  }
  return null;
}

async function putInActiveCache(request, response) {
  if (activeCacheName) {
    const cache = await caches.open(activeCacheName);
    await cache.put(request, response);
    return;
  }
  const keys = await caches.keys();
  const shellKeys = keys.filter((k) => k.startsWith(CACHE_PREFIX));
  const cacheName = shellKeys[shellKeys.length - 1] || DEFAULT_CACHE;
  const cache = await caches.open(cacheName);
  await cache.put(request, response);
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // Never intercept API calls — offline handling is managed by localEngine (OPFS)
  if (url.pathname.startsWith("/api/")) return;

  // Navigation requests: network-first with immediate fallback to cached app shell
  if (req.mode === "navigate") {
    event.respondWith(
      (async () => {
        try {
          const networkRes = await fetch(req);
          if (networkRes && networkRes.ok) {
            void putInActiveCache("/index.html", networkRes.clone());
            return networkRes;
          }
        } catch {
          // Offline — serve cached app shell immediately
        }
        const cachedIndex =
          (await matchAnyDeuxCerCache("/index.html")) ||
          (await matchAnyDeuxCerCache("/"));
        if (cachedIndex) return cachedIndex;
        return new Response("Offline — DeuxCer app shell is not cached yet.", {
          status: 503,
          headers: { "Content-Type": "text/plain; charset=utf-8" },
        });
      })(),
    );
    return;
  }

  // Static app shell assets (JS, CSS, IBM Plex fonts, SQLite-WASM, icons, manifest):
  // cache-first for 0ms cold launch in Airplane Mode, with network fill fallback.
  event.respondWith(
    (async () => {
      const cached =
        (await matchAnyDeuxCerCache(req)) ||
        (await matchAnyDeuxCerCache(url.pathname));
      if (cached) return cached;

      try {
        const networkRes = await fetch(req);
        if (networkRes && networkRes.ok) {
          void putInActiveCache(req, networkRes.clone());
        }
        return networkRes;
      } catch {
        return new Response("", { status: 504 });
      }
    })(),
  );
});
