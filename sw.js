/*
 * The app's service worker (Ops PWA; Sarge, 2026-11-30). Registered by ops-common.js;
 * its scope is the whole site, so it serves the dashboard pages too.
 *
 * What it does, by request:
 *   - Pages (.html, navigations): network first, fetched past the browser's cache, so a
 *     merge shows on the next open instead of up to 10 minutes later. Offline: the last
 *     copy kept, or a short "offline" page.
 *   - Fingerprinted .css/.js (?v=, asset_versions.py) and the pinned CDN libraries:
 *     cache first. Their URL changes whenever their content does, so a kept copy is never stale.
 *   - Data files (.json, .csv) and an unfingerprinted .css/.js: network first, the last copy
 *     offline. Kept under the path without its ?v=, so one copy per file.
 *   - Images in this repo: cache first.
 *   - Everything else passes straight through, untouched and never stored: the shared
 *     database (Supabase: sign-in, customers, addresses, notes, photos), map tiles, any
 *     POST. Nothing behind the login is ever written to this cache.
 *
 * Changing this file: bump VERSION. The new worker takes over at once and drops the old
 * caches. To retire the app, replace the body with self.registration.unregister().
 */

const VERSION = "ops-pwa-1";
const CACHE = `bb-${VERSION}`;

// Opened offline from the home screen, these must already be here.
const PAGES = [
  "ops-myroute.html", "ops-assign.html", "ops-calendar.html",
  "ops-outgoing.html", "ops-customer.html", "ops-inactive.html",
];
const CDN_HOSTS = ["cdn.jsdelivr.net", "cdnjs.cloudflare.com"];

const OFFLINE_HTML = `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>Offline — Black Bear</title>
<style>body{font-family:system-ui,sans-serif;padding:32px 20px;color:#212529}a{color:#0d6efd}</style></head>
<body><h2>No signal</h2><p>This page hasn't been opened on this phone yet, so there's no copy of it.</p>
<p><a href="ops-myroute.html">Open My Route</a></p></body></html>`;

/** The page's own files and pinned libraries, read from its HTML. */
function assetsOf(html) {
  const out = new Set();
  const re = /\b(?:src|href)="([^"]+\.(?:js|css)(?:\?v=[0-9a-f]+)?)"/g;
  let m;
  while ((m = re.exec(html))) {
    const url = new URL(m[1], self.registration.scope);
    if (url.origin === self.location.origin || CDN_HOSTS.includes(url.hostname)) out.add(url.href);
  }
  return [...out];
}

self.addEventListener("install", event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    // One page failing (a bad signal at install) must not stop the rest.
    await Promise.all(PAGES.map(async page => {
      try {
        const resp = await fetch(page, { cache: "no-cache" });
        if (!resp.ok) return;
        const html = await resp.clone().text();
        await cache.put(page, resp);
        await Promise.all(assetsOf(html).map(async href => {
          if (await cache.match(href)) return;
          try {
            const r = await fetch(href, { mode: new URL(href).origin === self.location.origin ? "same-origin" : "cors" });
            if (r.ok) await cache.put(href, r);
          } catch (e) { /* fetched on first use instead */ }
        }));
      } catch (e) { /* fetched on first use instead */ }
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(k => k.startsWith("bb-") && k !== CACHE).map(k => caches.delete(k)));
    await self.clients.claim();
  })());
});

/** The URL a copy is kept under: no query, so ?v=<time> fetches share one copy. */
function bareKey(url) {
  return url.origin + url.pathname;
}

async function networkFirst(request, key, isPage) {
  const cache = await caches.open(CACHE);
  try {
    // A navigation's own request cannot take options, so ask for its URL afresh.
    let resp = await fetch(request.url, { cache: "no-cache", credentials: "same-origin" });
    // Safari refuses a page the worker hands back with redirects in its history.
    if (isPage && resp.redirected) {
      resp = new Response(await resp.blob(), { status: resp.status, statusText: resp.statusText, headers: resp.headers });
    }
    if (resp.ok) await cache.put(key, resp.clone());
    return resp;
  } catch (err) {
    const kept = await cache.match(key);
    if (kept) return kept;
    if (isPage) return new Response(OFFLINE_HTML, { headers: { "Content-Type": "text/html; charset=utf-8" } });
    throw err;
  }
}

async function cacheFirst(request, dropOtherVersions) {
  const cache = await caches.open(CACHE);
  const kept = await cache.match(request);
  if (kept) return kept;
  const resp = await fetch(request);
  if (resp.ok) {
    if (dropOtherVersions) {
      // The previous fingerprint of the same file is never asked for again.
      const path = new URL(request.url).pathname;
      for (const old of await cache.keys()) {
        const u = new URL(old.url);
        if (u.pathname === path && u.search && old.url !== request.url) await cache.delete(old);
      }
    }
    await cache.put(request, resp.clone());
  }
  return resp;
}

self.addEventListener("fetch", event => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);

  if (url.origin !== self.location.origin) {
    // Only the pinned, versioned libraries; the database, tiles and the rest pass through.
    if (CDN_HOSTS.includes(url.hostname)) event.respondWith(cacheFirst(request, false));
    return;
  }

  const path = url.pathname;
  if (request.mode === "navigate" || path.endsWith(".html") || path.endsWith("/")) {
    event.respondWith(networkFirst(request, bareKey(url), true));
  } else if (/\.(css|js)$/.test(path) && /^\?v=[0-9a-f]+$/.test(url.search)) {
    event.respondWith(cacheFirst(request, true));
  } else if (/\.(json|csv|css|js|webmanifest)$/.test(path)) {
    event.respondWith(networkFirst(request, bareKey(url), false));
  } else if (/\.(png|jpe?g|svg|ico|webp)$/.test(path)) {
    event.respondWith(cacheFirst(request, false));
  }
});
