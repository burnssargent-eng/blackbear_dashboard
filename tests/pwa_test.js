// The Ops app (sw.js, ops.webmanifest). Runs the real sw.js against stubs and checks:
//  - nothing from the shared database (Supabase), map tiles or any POST is answered or stored
//    by the worker: what is behind the login never lands in the phone's app cache;
//  - pages, data, fingerprinted files and the pinned CDN libraries are;
//  - its PAGES list is every Ops page, and each Ops page links the manifest and icon;
//  - the manifest's icons exist.
const fs = require("fs");
const { execFileSync } = require("child_process");

let fails = 0, checks = 0;
const ok = (c, m) => { checks++; if (!c) { fails++; console.log("FAIL " + m); } };

const handlers = {};
const self = {
  location: new URL("https://example.github.io/blackbear_dashboard/sw.js"),
  registration: { scope: "https://example.github.io/blackbear_dashboard/" },
  addEventListener: (type, fn) => { handlers[type] = fn; },
  skipWaiting: () => Promise.resolve(),
  clients: { claim: () => Promise.resolve() },
};
const src = fs.readFileSync("sw.js", "utf8");
const PAGES = new Function("self", "caches", "fetch", `${src}\nreturn PAGES;`)(self, {}, () => Promise.reject(new Error("no network")));

/** Did the worker answer this request (respondWith), or let it pass through? */
function answered(url, method = "GET", mode = "cors") {
  let hit = false;
  handlers.fetch({ request: { url, method, mode }, respondWith: p => { hit = true; if (p && p.catch) p.catch(() => {}); } });
  return hit;
}

const base = self.registration.scope;
ok(!answered("https://abcd.supabase.co/rest/v1/customers?select=*"), "the database's REST calls pass through");
ok(!answered("https://abcd.supabase.co/auth/v1/token?grant_type=password", "POST"), "sign-in passes through");
ok(!answered("https://abcd.supabase.co/storage/v1/object/sign/photos/x.jpg"), "photos pass through");
ok(!answered("https://tile.openstreetmap.org/12/1/2.png"), "map tiles pass through");
ok(!answered(`${base}ops-myroute.html`, "POST"), "a POST passes through");
ok(answered(`${base}ops-myroute.html`, "GET", "navigate"), "a page is answered");
ok(answered(`${base}ops.css?v=de184ff3`), "a fingerprinted file is answered");
ok(answered(`${base}oil_data.json?v=123`), "a data file is answered");
ok(answered("https://cdn.jsdelivr.net/npm/bootstrap@5.1.0/dist/css/bootstrap.min.css"), "a pinned library is answered");

const opsPages = execFileSync("git", ["ls-files", "ops-*.html"], { encoding: "utf8" }).split("\n").filter(Boolean).sort();
ok(JSON.stringify([...PAGES].sort()) === JSON.stringify(opsPages),
  `sw.js PAGES is every Ops page: has ${PAGES.join(", ")}; Ops pages are ${opsPages.join(", ")}`);
for (const page of opsPages) {
  const html = fs.readFileSync(page, "utf8");
  ok(html.includes('<link rel="manifest" href="ops.webmanifest">'), `${page} links ops.webmanifest`);
  ok(html.includes('<link rel="apple-touch-icon" href="apple-touch-icon.png">'), `${page} links the iPhone icon`);
}
ok(/serviceWorker\.register\("sw\.js"\)/.test(fs.readFileSync("ops-common.js", "utf8")), "ops-common.js registers sw.js");

const manifest = JSON.parse(fs.readFileSync("ops.webmanifest", "utf8"));
ok(fs.existsSync(manifest.start_url), `start_url ${manifest.start_url} exists`);
for (const icon of manifest.icons) ok(fs.existsSync(icon.src), `icon ${icon.src} exists`);
ok(fs.existsSync("apple-touch-icon.png"), "apple-touch-icon.png exists");

// A changed page replaces the kept one only once every file it links is kept: swapped in first,
// a phone losing signal before the new files arrived opened the page offline without its scripts.
(async () => {
  const store = new Map();
  const cache = {
    match: async k => (store.has(String(k)) ? store.get(String(k)).clone() : undefined),
    put: async (k, r) => { store.set(String(k), r); },
    keys: async () => [...store.keys()].map(url => ({ url })),
    delete: async k => store.delete(String(k.url || k)),
  };
  let assetUp = false;
  const page = `${self.registration.scope}ops-myroute.html`;
  const asset = `${self.registration.scope}ops.css?v=bbbbbbbb`;
  const fakeFetch = async url => {
    if (String(url) === page) return new Response('<link href="ops.css?v=bbbbbbbb">new', { status: 200 });
    if (String(url) === asset && assetUp) return new Response("css", { status: 200 });
    throw new Error("no signal");
  };
  const sw = new Function("self", "caches", "fetch", `${src}\nreturn { fetchPage };`)(self, {}, fakeFetch);
  await cache.put(page, new Response("old", { status: 200 }));
  const first = await sw.fetchPage(cache, page);
  ok(first === null && (await (await cache.match(page)).text()) === "old",
    "a new page whose file could not be fetched leaves the old page kept");
  assetUp = true;
  const second = await sw.fetchPage(cache, page);
  ok(second !== null && (await (await cache.match(page)).text()).endsWith("new") && (await cache.match(asset)),
    "once its file is kept, the new page replaces the old");

  // An empty file is never kept, and an empty kept copy is never served (2026-12-14: a Pages
  // deploy served files empty, and phones kept those copies after the site was fixed).
  const js = `${self.registration.scope}ops-db.js?v=cccccccc`;
  let body = "";
  const sw2 = new Function("self", "caches", "fetch", `${src}\nreturn { cacheFirst, fetchPage };`)(
    self, { open: async () => cache }, async url => {
      if (String(url) === js) return new Response(body, { status: 200 });
      if (String(url) === page) return new Response(body, { status: 200 });
      throw new Error("no signal");
    });
  await sw2.cacheFirst(js);
  ok(!store.has(js), "an empty file is not kept");
  store.set(js, new Response("", { status: 200 }));
  body = "const opsOpenStore = 1;";
  const served = await sw2.cacheFirst(js);
  ok((await served.text()) === body && (await (await cache.match(js)).text()) === body,
    "a kept empty copy is fetched again and replaced");
  body = "";
  const before = await (await cache.match(page)).text();
  ok((await sw2.fetchPage(cache, page)) === null && (await (await cache.match(page)).text()) === before,
    "an empty page does not replace the kept one");

  // A new version keeps what it did not fetch itself: the data files, or the app cannot open with no signal.
  {
    const made = new Map();
    const box = () => {
      const m = new Map(), k = x => String(x.url || x);
      return { match: async x => (m.has(k(x)) ? m.get(k(x)).clone() : undefined), put: async (x, r) => { m.set(k(x), r); },
        keys: async () => [...m.keys()].map(url => ({ url })), delete: async x => m.delete(k(x)) };
    };
    const all = { open: async n => { if (!made.has(n)) made.set(n, box()); return made.get(n); },
      keys: async () => [...made.keys()], delete: async n => made.delete(n) };
    const on = {};
    const me = { ...self, addEventListener: (type, fn) => { on[type] = fn; }, clients: { claim: async () => {} } };
    const now = new Function("self", "caches", "fetch", `${src}\nreturn CACHE;`)(me, all, async () => { throw new Error("no signal"); });
    const data = `${self.registration.scope}oil_projections.json`;
    await (await all.open("bb-ops-pwa-0")).put(data, new Response("{}", { status: 200 }));
    await (await all.open("bb-ops-pwa-0")).put(page, new Response("old page", { status: 200 }));
    await (await all.open(now)).put(page, new Response("new page", { status: 200 }));
    let done;
    on.activate({ waitUntil: p => { done = p; } });
    await done;
    const cacheNow = await all.open(now);
    ok(made.size === 1 && (await cacheNow.match(data)) && (await (await cacheNow.match(page)).text()) === "new page",
      "a new app version brings the kept data files along and keeps its own newer pages");
  }

  if (fails) { console.log(`${fails} FAILED`); process.exit(1); }
  console.log(`all ${checks} app checks passed`);
})();
