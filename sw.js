/*
 * The app's service worker (Ops PWA; Sarge, 2026-11-30). Registered by ops-common.js;
 * its scope is the whole site, so it serves the dashboard pages too.
 *
 * What it does, by request:
 *   - Pages (.html, navigations): the kept copy at once, refreshed in the background
 *     (ops-perf, Sarge 2026-11-30: waiting on GitHub for every open cost 0.1-5 s). So a merge
 *     shows on the SECOND open. When a refresh finds a page changed, every kept page and
 *     the files it links are refreshed too, and files no kept page links are dropped, so a
 *     kept page always finds its own fingerprinted files. Not kept yet: the network, or a
 *     short "offline" page.
 *   - Fingerprinted .css/.js (?v=, asset_versions.py) and the pinned CDN libraries:
 *     cache first. Their URL changes whenever their content does, so a kept copy is never stale.
 *   - Data files (.json, .csv) and an unfingerprinted .css/.js: the network, given
 *     DATA_WAIT_MS; slower than that (or offline), the last copy, while the network answer
 *     still lands in the cache for the next open. Asked for without its ?v= (so the browser
 *     revalidates with its ETag) and kept under that path, so one copy per file.
 *   - Images in this repo: cache first.
 *   - Everything else passes straight through, untouched and never stored: the shared
 *     database (Supabase: sign-in, customers, addresses, notes, photos), map tiles, any
 *     POST. Nothing behind the login is ever written to this cache.
 *
 * An empty body is never kept, and a kept empty copy is never served (2026-12-14: a GitHub
 * Pages deploy served several files empty for half an hour, and phones kept those copies, so
 * the app stayed blank after the site was fixed).
 *
 * Changing this file: bump VERSION. The new worker takes over at once and drops the old
 * caches. To retire the app, replace the body with self.registration.unregister().
 */

const VERSION = "ops-pwa-7";
const DATA_WAIT_MS = 1000;   // how long a data file waits for GitHub before the kept copy
const CACHE = `bb-${VERSION}`;

// Opened offline from the home screen, these must already be here.
const PAGES = [
  "ops-myroute.html", "ops-assign.html", "ops-calendar.html",
  "ops-outgoing.html", "ops-customer.html", "ops-inactive.html", "ops-time.html",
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

/** Whether a response is worth keeping: ok, with a body (an empty 200 is a broken deploy). */
async function keepable(resp) {
  if (!resp || !resp.ok) return false;
  try { return (await resp.clone().blob()).size > 0; } catch (e) { return false; }
}

/** A kept copy, or null when there is none or it is empty. */
async function keptCopy(cache, key) {
  const kept = await cache.match(key);
  return kept && (await keepable(kept)) ? kept : null;
}

/** A response the cache and the page can both use (Safari refuses a page with redirects in its history). */
function plain(text, resp) {
  return new Response(text, { status: resp.status, statusText: resp.statusText, headers: resp.headers });
}

/**
 * Fetch a page afresh and keep it, with its files; its text, or null (not ok, no network,
 * or a file it links could not be kept). The new page replaces the kept one only once every
 * file it links is kept: a page swapped in first, with the signal lost before its new
 * fingerprinted files arrived, opened offline with none of its scripts.
 */
async function fetchPage(cache, key) {
  try {
    const resp = await fetch(key, { cache: "no-cache", credentials: "same-origin" });
    if (!resp.ok) return null;
    const text = await resp.text();
    if (!text) return null;
    if (!(await keepAssets(cache, text))) return null;
    await cache.put(key, plain(text, resp));
    return text;
  } catch (e) { return null; }
}

/** Every file a page links, kept if not already. True when all of them are kept. */
async function keepAssets(cache, html) {
  const kept = await Promise.all(assetsOf(html).map(async href => {
    if (await keptCopy(cache, href)) return true;
    try {
      const r = await fetch(href, { mode: new URL(href).origin === self.location.origin ? "same-origin" : "cors" });
      if (!(await keepable(r))) return false;
      await cache.put(href, r);
      return true;
    } catch (e) { return false; }   // fetched on first use instead
  }));
  return kept.every(Boolean);
}

const isPageKey = u => /\.html$|\/$/.test(new URL(u).pathname);
const pageKeyOf = page => new URL(page, self.registration.scope).href;

/**
 * After a deploy: every kept page (and the app's own) afresh with its files, then
 * the fingerprinted files no kept page links any more are dropped.
 */
async function refreshAllPages(cache) {
  const kept = (await cache.keys()).map(r => r.url).filter(isPageKey);
  const keys = [...new Set([...PAGES.map(pageKeyOf), ...kept])];
  await Promise.all(keys.map(key => fetchPage(cache, key)));   // each with its files, or left as it was
  const linked = new Set();
  for (const req of await cache.keys()) {
    if (!isPageKey(req.url)) continue;
    const resp = await cache.match(req);
    if (resp) assetsOf(await resp.text()).forEach(h => linked.add(h));
  }
  for (const req of await cache.keys()) {
    const u = new URL(req.url);
    if (u.origin === self.location.origin && /^\?v=[0-9a-f]+$/.test(u.search) && !linked.has(req.url)) await cache.delete(req);
  }
}

self.addEventListener("install", event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    // One page failing (a bad signal at install) must not stop the rest.
    await Promise.all(PAGES.map(page => fetchPage(cache, pageKeyOf(page))));
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    const old = (await caches.keys()).filter(k => k.startsWith("bb-") && k !== CACHE);
    const cache = await caches.open(CACHE);
    // What the new version did not fetch (the data files; a page the signal dropped) comes along: deleting it
    // left the app unable to open with no signal until every file had been read again.
    for (const name of old) {
      const from = await caches.open(name);
      for (const req of await from.keys()) {
        if (await keptCopy(cache, req)) continue;
        const resp = await keptCopy(from, req);
        if (resp) await cache.put(req, resp);
      }
    }
    await Promise.all(old.map(k => caches.delete(k)));
    await self.clients.claim();
  })());
});

/** The URL a copy is kept under: no query, so ?v=<time> fetches share one copy. */
function bareKey(url) {
  return url.origin + url.pathname;
}

/** A page: the kept copy at once, refreshed behind it; see the top of this file. */
async function pageResponse(event, key) {
  const cache = await caches.open(CACHE);
  const kept = await keptCopy(cache, key);
  if (kept) {
    event.waitUntil((async () => {
      const before = await kept.clone().text();
      const after = await fetchPage(cache, key);
      if (after !== null && after !== before) await refreshAllPages(cache);
    })());
    return kept;
  }
  try {
    const resp = await fetch(key, { cache: "no-cache", credentials: "same-origin" });
    if (!resp.ok) return resp;
    const html = await resp.text();
    if (html) event.waitUntil(cache.put(key, plain(html, resp)).then(() => keepAssets(cache, html)));
    return plain(html, resp);
  } catch (e) {
    return new Response(OFFLINE_HTML, { headers: { "Content-Type": "text/html; charset=utf-8" } });
  }
}

/** A data file: the network if it answers within DATA_WAIT_MS, else the kept copy. */
async function dataResponse(event, key) {
  const cache = await caches.open(CACHE);
  const kept = await keptCopy(cache, key);
  const net = fetch(key, { cache: "no-cache", credentials: "same-origin" }).then(resp => {
    // Handed to the page as soon as it starts; stored behind it, unless empty.
    const copy = resp.clone();
    event.waitUntil(keepable(copy).then(keep => (keep ? cache.put(key, copy) : null)));
    return resp;
  });
  if (!kept) return net;
  event.waitUntil(net.catch(() => null));
  const late = new Promise(resolve => setTimeout(() => resolve(kept), DATA_WAIT_MS));
  // An empty answer loses to the kept copy too, not just an error (review 2026-12-16).
  return Promise.race([net.then(async r => ((await keepable(r)) ? r : kept), () => kept), late]);
}

async function cacheFirst(request) {
  const cache = await caches.open(CACHE);
  const kept = await keptCopy(cache, request);
  if (kept) return kept;
  const resp = await fetch(request);
  if (await keepable(resp)) await cache.put(request, resp.clone());
  return resp;
}

self.addEventListener("fetch", event => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);

  if (url.origin !== self.location.origin) {
    // Only the pinned, versioned libraries; the database, tiles and the rest pass through.
    if (CDN_HOSTS.includes(url.hostname)) event.respondWith(cacheFirst(request));
    return;
  }

  const path = url.pathname;
  if (request.mode === "navigate" || path.endsWith(".html") || path.endsWith("/")) {
    event.respondWith(pageResponse(event, bareKey(url)));
  } else if (/\.(css|js)$/.test(path) && /^\?v=[0-9a-f]+$/.test(url.search)) {
    event.respondWith(cacheFirst(request));
  } else if (/\.(json|csv|css|js|webmanifest)$/.test(path)) {
    event.respondWith(dataResponse(event, bareKey(url)));
  } else if (/\.(png|jpe?g|svg|ico|webp)$/.test(path)) {
    event.respondWith(cacheFirst(request));
  }
});
