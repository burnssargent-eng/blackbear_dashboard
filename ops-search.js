/*
 * Ops search (Sarge, 2026-11-20): the header's search on every Ops page,
 * loaded after ops-db.js.
 *
 * Finds customers first (an id, then names starting with the text, a word
 * starting with it, the text anywhere, then the town), active before
 * inactive, the most urgent first; then people (office_phones, by name, with
 * their role and a Call menu), routes, places (towns, regions), pages (names
 * plus a few aliases) and actions. One typo is forgiven from
 * the 4th letter, only when nothing matches as typed. An empty box shows the
 * last 5 customers opened or added from here in the past day, on this device.
 *
 * A query lists its first 30 customers, then "Show all N customers" (Sarge, 2026-12-14): one letter
 * matched 706 and drew them all on every keystroke (0.2 s at phone speed). Typing in the box closes an
 * open + bar, gallons typed in it and all (Sarge, 2026-12-14: kept open, it sat below the rows and the
 * keyboard, out of sight). The + bar floats in front of the list at the panel's foot, the list unrolled
 * behind it as before and scrolling under it, its customer kept in view above it; on a phone the panel
 * fits the screen the keyboard leaves, so the box stays at the top and the bar sits just above the
 * keyboard (Sarge, 2026-12-14).
 *
 * Motion (A, 0.15 s; Sarge, 2026-12-14): the panel drops in over the dimming page, its first rows fade
 * in one after another, the + bar rises in, a saved row flashes green, and the panel lifts away on
 * close. None of it with the phone's Reduce Motion on.
 *
 * Each customer has + (add it to a route, with Assign Routes' own bar: the
 * route set as My Route first, Must get, + New Route..., + Task...) and ›
 * (its page). A stop goes at the end of the route, as Assign does it. The
 * change goes through the page's own copy (opsDb.store) and the page redraws
 * through its own onRemote, so My Route shows the new stop at once.
 */

const OPS_RECENT_KEY = "bbb-ops-search-recent";
const OPS_PEOPLE_KEY = "bbb-ops-search-people";   // the last list read, for offline; per signed-in user
const OPS_SEARCH_HINT = "Customer, town, person, or page";
const OPS_SEARCH_NEW_ROUTE = "__new";
const OPS_SEARCH_NEW_TASK = "__task";
const OPS_SEARCH_CAP = 30;          // customers listed before "Show all"
const OPS_SEARCH_MS = 150;          // the motion's length; the rows' and the flash's are set from it in ops.css

// Pages: the nav's, with the words people might type for them.
const OPS_SEARCH_PAGES = [
  { label: "Assign Routes", href: "ops-assign.html", sub: "Ops", aliases: ["routes", "assign"] },
  { label: "My Route", href: "ops-myroute.html", sub: "Ops", aliases: ["todays routes", "driver"] },
  { label: "Calendar", href: "ops-calendar.html", sub: "Ops · pickups by day", aliases: [] },
  { label: "Outgoing", href: "ops-outgoing.html", sub: "Ops · stillage runs", aliases: ["stillage", "gebbie"] },
  { label: "Time Clock", href: "ops-time.html", sub: "Ops · hours", aliases: ["timeclock", "punch in", "punch out", "timesheet", "hours"] },
  { label: "Inactive Accounts", href: "ops-inactive.html", sub: "Ops", aliases: ["inactive", "former", "closed"] },
  { label: "Dashboard", href: "index.html", sub: "Analytics", aliases: ["home", "gallons", "totals"] },
  { label: "Projections", href: "projections.html", sub: "Analytics", aliases: ["projected", "forecast"] },
  { label: "Regions", href: "region.html", sub: "Historical Totals", aliases: ["historical totals"] },
  { label: "Years", href: "year.html", sub: "Historical Totals", aliases: ["yearly", "historical totals"] },
  { label: "Customers", href: "customers.html", sub: "Historical Totals", aliases: ["history", "historical totals", "retention"] },
  { label: "Schmutz", href: "schmootz.html", sub: "Analytics", aliases: ["schmootz", "schmutz"] },
  { label: "About", href: "about.html", sub: "How the site and projections work",
    aliases: ["methodology", "how it works", "model", "help"] },
];
const OPS_SEARCH_ACTIONS = [
  { label: "Add customer", sub: "Assign Routes", href: "ops-assign.html#add", aliases: ["new customer", "sign up"] },
  { label: "New route", sub: "Opens on My Route", act: "newroute", aliases: ["create route"] },
  { label: "Sign out", sub: "This device", act: "signout", aliases: ["log out", "logout"] },
];

let opsSearch = {
  q: "", data: null, loading: null, error: "",
  picked: null,            // customer id whose + was tapped: Assign's bar is open for it
  people: [],              // office_phones: { name, role, phone }, signed in only
  callOpen: null,          // the person whose Call menu is open
  route: "", must: false, flash: "", newName: "",   // newName: "+ New Route…"'s name box
  task: { kind: "task", text: "", note: "", msg: "" },
  // The bar's entry row (Sarge, 2026-12-05): gallons as on the customer page, Oil Left or Theft open in its place.
  entry: null,             // null | "left" | "theft"
  gal: "", leftGal: "", leftTags: {}, theftGal: "", theftNote: "", theftWas: null,   // theftWas: the saved theft as its form opened
  undo: null,              // the last entry's Undo (or "Make it Empty"), run from the flash line
  showAll: false,          // "Show all N customers" tapped for this query
  enterAt: null,           // when this open first drew rows: they fade in from then
  savedId: null, savedAt: 0,   // the row just saved, flashing green
  leaving: null,           // the close's timer while the panel lifts away
};

/** The motion's length: none with Reduce Motion on. */
function opsSearchMs() {
  try { if (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) return 0; } catch (err) { /* */ }
  return OPS_SEARCH_MS;
}

/* ── Matching ───────────────────────────────────────────── */

/** Lower case, no accents or punctuation: "Ken’s Pizza-Shelburne" -> "kens pizza shelburne". */
function opsNorm(text) {
  return String(text || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase()
    .replace(/['’`]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
}

/** At most one letter wrong, missing, extra or swapped between a and b. */
function opsOneEdit(a, b) {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  const ra = a.slice(i + 1), rb = b.slice(i + 1);
  return ra === rb                                   // one swapped letter
    || a.slice(i) === b.slice(i + 1)                 // one missing from a
    || a.slice(i + 1) === b.slice(i)                 // one extra in a
    || (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2));   // two swapped
}

/** True when `token` is one typo away from how `word` starts (a token of 4 letters or more). */
function opsNearWord(token, word) {
  if (token.length < 4) return false;
  return [token.length - 1, token.length, token.length + 1].some(n => n > 0 && word.length >= n - 1 &&
    opsOneEdit(token, word.slice(0, n)));
}

/**
 * How well `query` matches an item: 0 the name starts with it, 1 every word of it
 * starts a word of the name, 2 every word of it is in the name, 3 it needs the
 * other fields (the town) too, 4 one typo in the name, 5 one typo using the town;
 * null when it does not match.
 * `names` are the item's names, `others` its town and a shared barrel's other members.
 */
function opsMatchTier(query, names, others = [], { typos = false } = {}) {
  const q = opsNorm(query);
  if (!q) return null;
  const tokens = q.split(" ");
  const ns = names.map(opsNorm).filter(Boolean);
  const os = others.map(opsNorm).filter(Boolean);
  if (ns.some(n => n.startsWith(q))) return 0;
  const words = ns.flatMap(n => n.split(" "));
  if (tokens.every(t => words.some(w => w.startsWith(t)))) return 1;
  const compact = ns.map(n => n.replace(/ /g, ""));
  if (tokens.every(t => ns.some(n => n.includes(t))) || compact.some(c => c.includes(q.replace(/ /g, "")))) return 2;
  const all = [...ns, ...os];
  const allWords = all.flatMap(n => n.split(" "));
  if (tokens.every(t => all.some(n => n.includes(t)))) return 3;
  if (typos) {
    // One typo in all the words typed: in the name first (4), else using the town (5).
    const oneTypo = ws => {
      let edits = 0;
      const fits = tokens.every(t => {
        if (ws.some(w => w.startsWith(t))) return true;
        if (ws.some(w => opsNearWord(t, w))) { edits++; return true; }
        return false;
      });
      return fits && edits === 1;
    };
    if (oneTypo(words)) return 4;
    if (oneTypo(allWords)) return 5;
  }
  return null;
}

/* ── Data ───────────────────────────────────────────────── */

function opsSearchDb() {
  return typeof opsDb !== "undefined" && opsDb ? opsDb : null;
}

/**
 * The lists search reads: the page's own (with the site's name and town edits)
 * when it has them, else fetched. customer_history.json brings the inactive
 * accounts; without it search still finds the active ones.
 */
function opsSearchLoad() {
  if (opsSearch.data) return Promise.resolve(opsSearch.data);
  if (opsSearch.loading) return opsSearch.loading;
  opsSearch.error = "";   // a failed earlier try (say, offline) is not shown over a new one
  const get = f => fetch(f).then(r => {
    if (!r.ok) throw new Error(`Could not load ${f} (HTTP ${r.status})`);
    return r.json();
  });
  const db = opsSearchDb();
  opsSearch.loading = Promise.all([
    get("oil_projections.json"),
    db && db.snap ? db.snap : get("jamaal_routes.json"),
    get("customer_history.json").catch(() => null),
  ]).then(([projections, snap, hist]) => {
    let index = db && db.index;
    if (!index) {
      index = buildIndex(projections.customers || []);
      index.asOf = projections.as_of || null;
      if (db && db.rows && typeof opsApplySiteEdits === "function") opsApplySiteEdits(snap, index, db.rows.customers);
    }
    opsSearchPeopleFetch().then(list => { opsSearch.people = list; opsSearchDraw(); }, () => {});
    const urgency = new Map((projections.customers || []).filter(c => c.section === "ranked").map((c, i) => [c.id, i]));
    // The page's lists when it has them, read live: fresher files after the first draw
    // (opsDbFilesChanged) replace opsDb.snap and .index, and search must follow.
    opsSearch.data = { hist, urgency, get people() { return opsSearch.people; },
      get snap() { const d = opsSearchDb(); return (d && d.snap) || snap; },
      get index() { const d = opsSearchDb(); return (d && d.index) || index; } };
    return opsSearch.data;
  }).catch(err => { opsSearch.loading = null; opsSearch.error = err.message; throw err; });
  return opsSearch.loading;
}

/**
 * The page's copy of the routes. Every Ops page keeps it in its own top-level
 * `store` (the shared one when signed in, the same object as opsDb.store); a
 * second copy here could be saved over by the page's.
 */
function opsSearchStore() {
  if (typeof store !== "undefined" && store) return store;   // eslint-disable-line no-undef
  const db = opsSearchDb();
  if (db && db.store) return db.store;
  return loadStore(opsSearch.data.snap);
}

/** Save a change and let the page redraw with it, as a change from another device would. */
function opsSearchSave(st) {
  saveStore(st);
  const db = opsSearchDb();
  if (db && db.onRemote) db.onRemote(st);
  else if (typeof render === "function") render();   // eslint-disable-line no-undef
}

/**
 * Accounts not on the source site's Assign list, one line each, from
 * customer_history.json: name, town, last pickup, gallons and how its business
 * ended (the customer page's chip). An account taken over on the site is left
 * out, as the Ops pages hide it.
 */
function opsInactiveAccounts(hist, activeIds, store = null) {
  const lastEra = new Map();
  ((hist && hist.eras) || []).forEach(e => {
    const prev = lastEra.get(e.customer_id);
    if (!prev || e.era > prev.era) lastEra.set(e.customer_id, e);
  });
  const by = new Map();
  ((hist && hist.businesses) || []).forEach(b => (b.customer_ids || []).forEach(id => {
    if (activeIds.has(id) || (store && isReplaced(store, id))) return;
    const prev = by.get(id);
    if (!prev || (b.last_pickup || "") > (prev.last_pickup || "")) by.set(id, b);
  }));
  // Each account shows its OWN last pickup and gallons, never its business's: Friendly
  // Toast's old #314 read "last Nov 4" from the new #1464 and looked active (Jim,
  // 2026-12-15). A business still going elsewhere gives the account's own ending (moved,
  // continued) and the account it went to; an ended business gives how the business ended.
  const own = new Map();
  ((hist && hist.eras) || []).forEach(e => {
    const o = own.get(e.customer_id) || { last: "", gallons: 0 };
    own.set(e.customer_id, { last: (e.last_pickup || "") > o.last ? e.last_pickup : o.last, gallons: o.gallons + (e.gallons || 0) });
  });
  return [...by].map(([id, b]) => {
    const era = lastEra.get(id);
    const mine = own.get(id);
    const row = { id, name: (era && era.account_name) || b.name, town: townLabel(b.town || ""),
      last: mine ? mine.last : b.last_pickup || "", gallons: mine ? mine.gallons : b.gallons || 0,
      ended: b.status === "ended" ? (b.end_reason || "unknown") : "unknown", next: null };
    if (b.status !== "ended" && era && era.ended && era.end_reason) {
      const next = parseInt(String(era.next || "").split("/")[0], 10);
      Object.assign(row, { ended: era.end_reason, next: next > 0 ? next : null });
    }
    return row;
  });
}

/** Marked inactive on the customer page (and no pickup since). */
function opsSearchMarkedInactive(id, row) {
  if (typeof opsSiteStatus !== "function") return false;
  const st = opsSiteStatus(id, (row && row.last_pickup) || "");
  return !!st && st.status === "inactive";
}

/** Every customer search can find: the Assign list, ones added here, then inactive accounts. */
function opsSearchCustomers(d, store) {
  const out = [];
  const activeIds = new Set();
  (d.snap.assign_list || []).forEach(a => {
    if (isReplaced(store, a.customer_id)) return;
    const row = d.index.get(a.customer_id) || null;
    activeIds.add(a.customer_id);
    out.push({ id: a.customer_id, name: a.name || (row && row.name) || `#${a.customer_id}`,
      town: townLabel((row && row.town) || a.city || ""), row, active: true,
      capacity: row && row.capacity != null ? row.capacity : null,
      members: ((row && row.members) || []).map(m => m.name),
      marked: opsSearchMarkedInactive(a.customer_id, row) });
  });
  (store.added || []).filter(c => !isReplaced(store, c.customer_id)).forEach(c => {
    activeIds.add(c.customer_id);
    const row = d.index.get(c.customer_id) || null;
    out.push({ id: c.customer_id, name: c.name, town: townLabel(c.city || ""), row,
      active: true, capacity: c.capacity ?? null, members: [], marked: opsSearchMarkedInactive(c.customer_id, row) });
  });
  opsInactiveAccounts(d.hist, activeIds, store).forEach(c => out.push({ ...c, active: false, row: null,
    capacity: null, members: [], marked: false }));
  return out;
}

/** Customer id -> [{ name, must }] for every route it is on. */
function opsSearchOnRoutes(routes, store) {
  const on = new Map();
  routes.forEach(r => storeStops(store, r.route_id).forEach(s => {
    if (!on.has(s.customer_id)) on.set(s.customer_id, []);
    on.get(s.customer_id).push({ name: r.name, must: !!s.must_get, route_id: r.route_id });
  }));
  return on;
}

/** Towns (with how many active customers) and regions, for Places. */
function opsSearchPlaces(customers, index) {
  const towns = new Map();
  customers.forEach(c => {
    if (!c.town) return;
    towns.set(c.town, (towns.get(c.town) || 0) + (c.active ? 1 : 0));
  });
  const regions = new Set();
  index.forEach(row => (row.regions || []).forEach(r => regions.add(r)));
  return [
    ...[...towns].map(([town, n]) => ({ label: town, sub: `Town · ${n} customer${n === 1 ? "" : "s"}`,
      href: `town.html?town=${encodeURIComponent(town)}` })),
    ...[...regions].sort().concat(["Tallow/Ice", "Theft", "Swap tote"]).map(r => ({ label: r, sub: "Region", href: `region.html?region=${encodeURIComponent(r)}` })),
  ];
}

/**
 * The results for `query`: { customers, routes, places, pages, actions, typos }.
 * Each section in match order; customers then active first, most urgent first.
 * Typos are tried only when nothing matched as typed.
 */
function opsSearchResults(query, d, store) {
  const customers = opsSearchCustomers(d, store);
  const routes = opsRouteList(d.snap, store);
  const idQuery = /^#?\d+$/.test(query.trim()) ? Number(query.trim().replace("#", "")) : null;
  const run = typos => {
    const tierOf = c => (idQuery !== null && c.id === idQuery ? -1
      : opsMatchTier(query, [c.name], [c.town, ...(c.members || [])], { typos }));
    const urg = c => (c.row && d.urgency.has(c.row.id) ? d.urgency.get(c.row.id) : Infinity);
    const cs = customers.map(c => ({ c, t: tierOf(c) })).filter(x => x.t !== null)
      .sort((a, b) => a.t - b.t || (b.c.active - a.c.active) || (a.c.marked - b.c.marked) || urg(a.c) - urg(b.c) ||
        a.c.name.localeCompare(b.c.name)).map(x => x.c);
    // Pages and actions match from the start of a word ("cal" is not in "historical").
    const pick = (list, names, wordsOnly = false) => list.map(x => ({ x, t: opsMatchTier(query, names(x), [], { typos }) }))
      .filter(y => y.t !== null && (!wordsOnly || y.t <= 1 || y.t >= 4)).sort((a, b) => a.t - b.t).map(y => y.x);
    return {
      customers: cs,
      people: pick(d.people || [], p => [p.name]),   // names only (Sarge, 2026-11-25)
      routes: pick(routes, r => [r.name, ...(r.aliases || [])]),
      // A driver finds only the pages on its own tabs, so no towns or regions either (OPS_VIEWS; Jim, 2026-12-22).
      places: pick(opsSearchPlaces(customers, d.index).filter(p => opsPageSearchable(p.href)), p => [p.label]),
      pages: pick(OPS_SEARCH_PAGES.filter(p => opsPageSearchable(p.href)), p => [p.label, ...p.aliases], true),
      actions: pick(OPS_SEARCH_ACTIONS.filter(a => (!a.href || opsPageAllowed(a.href))
        && !(a.act === "newroute" && opsRoutesGoOnly())), a => [a.label, ...a.aliases], true),
    };
  };
  const exact = run(false);
  const found = Object.values(exact).some(list => list.length);
  if (found || opsNorm(query).length < 4) return { ...exact, typos: false };
  return { ...run(true), typos: true };
}

/** Go to a page; from the dashboard's search frame, in the dashboard's window. */
function opsSearchGo(url) {
  if (typeof opsUploadsLeaveOk === "function" && !opsUploadsLeaveOk()) return;   // a video still going up (ops-photos.js)
  try { window.top.location.href = url; } catch (err) { window.location.href = url; }
}

/* ── People ─────────────────────────────────────────────── */

/**
 * The office_phones list (Jim, SJ, ...): name, role and number, read behind the
 * login like My Route's Call menu, the person signed in included. Kept in this
 * browser for offline; nothing without a sign-in. Before the role column exists
 * the roles are blank.
 */
async function opsSearchPeopleFetch() {
  if (typeof opsDbClient === "undefined" || !opsDbClient || typeof opsDbSession === "undefined") return [];
  const session = await opsDbSession;
  if (!session || !session.person) return [];
  const read = cols => opsDbClient.from("office_phones").select(cols).order("position");
  let cached = null;
  try { cached = JSON.parse(window.localStorage.getItem(OPS_PEOPLE_KEY) || "null"); } catch (err) { cached = null; }
  try {
    let res = await read("name,phone,role,position");
    if (res.error) res = await read("name,phone,position");
    if (res.error) throw res.error;
    const list = (res.data || []).map(p => ({ name: p.name, phone: p.phone, role: p.role || "" }));
    try { window.localStorage.setItem(OPS_PEOPLE_KEY, JSON.stringify({ user_id: session.user.id, list })); } catch (err) { /* */ }
    return list;
  } catch (err) {
    return cached && cached.user_id === session.user.id ? cached.list : [];
  }
}

/** "+18025550100" as (802) 555-0100; anything else as stored. */
function opsPhoneText(phone) {
  const d = String(phone || "").replace(/\D/g, "").replace(/^1(?=\d{10}$)/, "");
  return d.length === 10 ? `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` : String(phone || "");
}

const OPS_PHONE_ICON = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"
  stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 3h4l2 5-2.5 1.5a11 11 0 0 0 6 6L16 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 5a2 2 0 0 1 2-2z"></path></svg>`;

/**
 * A person: name, role below; Call ▾ where a customer has + and › (Sarge, 2026-11-25), opening the
 * number and Call. That line sits IN the row, under the name, never floating: the results scroll
 * and clip, so a floating menu under the last row was cut off and the tap fell through to the
 * page behind it (Sarge, 2026-12-10). The link targets the top window: in the dashboard's search
 * frame a tel: link must not be left to the frame.
 */
function opsSearchPersonHtml(p, k, query) {
  const open = opsSearch.callOpen === k;
  const digits = String(p.phone || "").replace(/[^\d+]/g, "");
  return `<div class="ops-s-row ops-s-person">
    <span class="ops-s-text"><span class="ops-s-name">${opsSearchMark(p.name, query)}</span>
      <span class="ops-s-sub">${escapeHtml(p.role || "")}</span></span>
    <span class="ops-s-callwrap">
      <button type="button" class="btn ops-call-btn ops-s-call" data-s-call="${k}" aria-expanded="${open}"
        aria-label="Call ${escapeHtml(p.name)}">${OPS_PHONE_ICON}Call ▾</button>
    </span>
    ${open ? `<div class="ops-call-list ops-s-call-list">
      <span class="ops-s-call-num">${escapeHtml(opsPhoneText(p.phone))}</span>
      <a class="btn ops-call-btn text-nowrap" href="tel:${escapeHtml(digits)}" target="_top">${OPS_PHONE_ICON}Call ${escapeHtml(p.name)}</a>
    </div>` : ""}
  </div>`;
}

/* ── Recent ─────────────────────────────────────────────── */

// A recent customer drops off a day after it was last used (Sarge, 2026-12-14): the list is today's work,
// not one from weeks ago. Kept as [{ id, t }]; the old plain-id lists carry no time and are dropped.
const OPS_RECENT_MS = 24 * 60 * 60 * 1000;

function opsRecentEntries() {
  let list;
  try { list = JSON.parse(window.localStorage.getItem(OPS_RECENT_KEY) || "[]"); } catch (err) { return []; }
  const since = Date.now() - OPS_RECENT_MS;
  return (Array.isArray(list) ? list : []).filter(e => e && Number.isFinite(e.id) && Number.isFinite(e.t) && e.t > since);
}

function opsRecentIds() {
  return opsRecentEntries().map(e => e.id);
}

function opsRecentAdd(id) {
  const list = [{ id, t: Date.now() }, ...opsRecentEntries().filter(e => e.id !== id)].slice(0, 5);
  try { window.localStorage.setItem(OPS_RECENT_KEY, JSON.stringify(list)); } catch (err) { /* storage blocked */ }
}

/* ── Drawing ────────────────────────────────────────────── */

/** `text` with the query's words underlined where they appear. */
function opsSearchMark(text, query) {
  const tokens = opsNorm(query).split(" ").filter(t => t.length > 0);
  let html = "";
  let i = 0;
  const lower = String(text || "").toLowerCase();
  const spots = tokens.map(t => lower.indexOf(t)).map((at, k) => ({ at, len: tokens[k].length }))
    .filter(s => s.at >= 0).sort((a, b) => a.at - b.at);
  spots.forEach(s => {
    if (s.at < i) return;
    html += escapeHtml(text.slice(i, s.at)) + `<mark>${escapeHtml(text.slice(s.at, s.at + s.len))}</mark>`;
    i = s.at + s.len;
  });
  return html + escapeHtml(String(text || "").slice(i));
}

function opsShortDate(iso) {
  if (!iso) return "";
  const d = new Date(`${iso}T12:00:00`);
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
}

/** Today's entry in words: "55 gal", "Empty", "Theft · 15 gal". */
function opsSearchTodayText(today) {
  return today.theft ? theftGallonsText(today) : isCodeQty(today.gallons) ? codeText(today.gallons) : `${formatNumber(today.gallons)} gal`;
}

/**
 * One customer: name, then route chips · town · figures; + and ›. Once something is entered today
 * the figures give way to it, "Today: 55 gal" (Sarge, 2026-12-05).
 */
function opsSearchCustomerHtml(c, on, query) {
  const routes = on.get(c.id) || [];
  const chips = routes.map(r => `<span class="ops-s-rchip">${escapeHtml(r.name)}</span>` +
    (r.must ? ` <span class="ops-s-must">must get</span>` : "")).join(" ");
  const status = !c.active ? `<span class="ops-s-chip">Inactive</span>`
    : c.marked ? `<span class="ops-s-chip">Marked inactive</span>` : "";
  const today = todaysCollection(opsSearchStore(), c.id);
  const figs = today ? `<span class="${today.theft ? "text-danger" : "ops-fill-ok"}">Today: ${escapeHtml(opsSearchTodayText(today))}</span>`
    : c.active ? stopFiguresHtml(c.row, c.capacity)
    : (c.last ? `last pickup ${escapeHtml(opsShortDate(c.last))}` : "no pickups");
  const lead = [chips, status].filter(Boolean).join(" ");
  const sub = `${lead ? `${lead} ` : ""}${c.town ? `${escapeHtml(c.town)} · ` : ""}${figs}`;
  const picked = opsSearch.picked === c.id;
  // Redrawn mid-flash (the results are redrawn whole), it carries on from where it was, not from the start.
  const since = opsSearch.savedId === c.id ? Date.now() - opsSearch.savedAt : Infinity;
  const flash = since < OPS_SEARCH_MS * 4 ? ` ops-s-flash" style="animation-delay:-${since}ms` : "";
  return `<div class="ops-s-row${picked ? " ops-s-picked" : ""}${c.active ? "" : " ops-s-off"}${flash}" data-s-row="${c.id}">
    <span class="ops-s-text"><span class="ops-s-name">${opsSearchMark(c.name, query)}</span>
      <span class="ops-s-sub">${sub}</span></span>
    ${c.active ? `<button type="button" class="ops-s-add${picked ? " ops-s-add-on" : ""}" data-s-add="${c.id}"
      aria-label="Add ${escapeHtml(c.name)} to a route" aria-pressed="${picked}">+</button>`
      : `<span class="ops-s-add-gap"></span>`}
    <a class="btn ops-plain-btn ops-s-page" href="ops-customer.html?id=${c.id}" data-s-page="${c.id}"
      aria-label="Customer page for ${escapeHtml(c.name)}">›</a>
  </div>`;
}

function opsSearchLinkHtml(label, sub, attrs, query) {
  return `<a class="ops-s-link" ${attrs}><span class="ops-s-text"><span class="ops-s-name">${opsSearchMark(label, query)}</span>
    <span class="ops-s-sub">${escapeHtml(sub)}</span></span><span class="btn ops-plain-btn ops-s-page" aria-hidden="true">›</span></a>`;
}

function opsSearchListHtml() {
  const d = opsSearch.data;
  // Nothing while the lists load for an empty box: a "Loading…" row there flashed under the box
  // on every first open (Sarge, 2026-11-30). Once something is typed, say it is coming.
  if (!d) {
    if (opsSearch.error) return `<div class="ops-s-note">${escapeHtml(opsSearch.error)}</div>`;
    return opsNorm(opsSearch.q) ? `<div class="ops-s-note">Loading…</div>` : "";
  }
  const store = opsSearchStore();
  const q = opsSearch.q;
  const on = opsSearchOnRoutes(opsRouteList(d.snap, store), store);
  if (!opsNorm(q)) {
    const all = opsSearchCustomers(d, store);
    const recent = opsRecentIds().map(id => all.find(c => c.id === id)).filter(Boolean);
    return recent.length ? `<div class="ops-s-sec">Recent</div>${recent.map(c => opsSearchCustomerHtml(c, on, "")).join("")}`
      : "";   // the box's placeholder already says what to type
  }
  const r = opsSearchResults(q, d, store);
  if (!["customers", "people", "routes", "places", "pages", "actions"].some(k => r[k].length)) {
    return `<div class="ops-s-note">No matches for “${escapeHtml(q)}”.</div>`;
  }
  const sec =(title, list, draw) => (list.length ? `<div class="ops-s-sec">${title}</div>${list.map(draw).join("")}` : "");
  const html = [
    r.typos ? `<div class="ops-s-note">Nothing spelled “${escapeHtml(q)}”. Close matches:</div>` : "",
    sec(`Customers · ${r.customers.length}`, opsSearch.showAll ? r.customers : r.customers.slice(0, OPS_SEARCH_CAP),
      c => opsSearchCustomerHtml(c, on, q)),
    !opsSearch.showAll && r.customers.length > OPS_SEARCH_CAP
      ? `<button type="button" class="ops-s-more" data-s-more>Show all ${formatNumber(r.customers.length)} customers</button>` : "",
    sec("People", r.people, p => opsSearchPersonHtml(p, d.people.indexOf(p), q)),
    sec("Routes", r.routes, rt => {
      const n = storeStops(store, rt.route_id).length;
      return opsSearchLinkHtml(rt.name, `${n ? `${n} stop${n === 1 ? "" : "s"}` : "empty"} · opens on My Route`,
        `href="ops-myroute.html?route=${rt.route_id}"`, q);
    }),
    sec("Places", r.places, p => opsSearchLinkHtml(p.label, p.sub, `href="${p.href}"`, q)),
    sec("Pages", r.pages, p => opsSearchLinkHtml(p.label, p.sub, `href="${p.href}"`, q)),
    sec("Actions", r.actions, a => opsSearchLinkHtml(a.label, a.sub,
      a.href ? `href="${a.href}"` : `href="#" data-s-act="${a.act}"`, q)),
  ].join("");
  return html;
}

/** The route dropdown: the route set as My Route first, then the rest, then New Route and Task. */
function opsSearchRouteOptions(routes, store) {
  const mine = store.my ? routes.find(r => String(r.route_id) === String(store.my.routeId)) : null;
  const opt = r => `<option value="${r.route_id}"${String(r.route_id) === String(opsSearch.route) ? " selected" : ""}>${escapeHtml(r.name)}</option>`;
  return `<option value="">Assign to route…</option>
    ${mine ? `<optgroup label="My Route">${opt(mine)}</optgroup>` : ""}
    <optgroup label="${mine ? "Other routes" : "Routes"}">${routes.filter(r => r !== mine).map(opt).join("")}</optgroup>
    <option value="${OPS_SEARCH_NEW_ROUTE}"${opsSearch.route === OPS_SEARCH_NEW_ROUTE ? " selected" : ""}>+ Add Route…</option>
    ${typeof addTask === "function" ? `<option value="${OPS_SEARCH_NEW_TASK}"${opsSearch.route === OPS_SEARCH_NEW_TASK ? " selected" : ""}>+ Task…</option>` : ""}`;
}

/** Assign Routes' bar for the customer whose + was tapped. */
function opsSearchBarHtml() {
  const flash = opsSearch.flash ? `<div class="${opsSearch.flashWarn ? "ops-s-warn" : "text-success"}">${opsSearch.flash}</div>` : "";
  const d = opsSearch.data;
  if (opsSearch.picked === null || !d) return flash ? `<div class="ops-assign-bar ops-s-bar">${flash}</div>` : "";
  const store = opsSearchStore();
  const c = opsSearchCustomers(d, store).find(x => x.id === opsSearch.picked);
  if (!c) return "";
  const routes = opsRouteList(d.snap, store);
  const stop = { customer_id: c.id, name: c.name, capacity: c.capacity };
  const sel = routeSummary([stop], d.index).totals;
  const route = opsSearch.route;
  let line = "";
  if (route === OPS_SEARCH_NEW_ROUTE) {
    line = `<div class="ops-assign-route">New route: 1 stop${opsShowProjections() ? ` · ~${formatWhole(sel.projected)} gal` : ""}</div>`;
  } else if (route && route !== OPS_SEARCH_NEW_TASK) {
    const current = storeStops(store, route);
    const merged = current.some(s => s.customer_id === c.id) ? current : [...current, stop];
    const after = routeSummary(merged, d.index).totals;
    // No projected gallons, and so no truck %, where the view hides projections (OPS_VIEWS).
    const fill = opsShowProjections() ? truckFill(after, store.trucks && store.trucks[route]) : null;
    const count = merged.length === current.length ? `${current.length}` : `${current.length} → ${merged.length}`;
    line = `<div class="ops-assign-route${fill && fill.pct > 100 ? " text-danger" : ""}">${count} stop${merged.length === 1 ? "" : "s"}` +
      (opsShowProjections() ? ` · ~${formatWhole(after.projected)} gal` : "") +
      `${fill ? ` · ${Math.round(fill.pct)}% ${escapeHtml(fill.truck.abbr)}` : ""}` +
      `${merged.length === current.length ? " · already on it" : ""}
      ${fill ? `<div class="progress"><div class="progress-bar ${fill.level === "full" ? "bg-danger" : fill.level === "due" ? "bg-warning" : "bg-success"}"
        style="width:${Math.min(100, fill.pct)}%"></div></div>` : ""}</div>`;
  }
  const t = opsSearch.task;
  const drop = t.kind === "barrel_drop";
  const task = route !== OPS_SEARCH_NEW_TASK ? "" : `<div class="ops-assign-task">
      <div class="btn-group ops-task-kind" role="group" aria-label="Kind">
        <button type="button" class="btn ${drop ? "btn-outline-primary" : "btn-primary"}" data-s-kind="task">Task</button>
        <button type="button" class="btn ${drop ? "btn-primary" : "btn-outline-primary"}" data-s-kind="barrel_drop">Barrel drop</button>
      </div>
      <label for="ops-s-task-route" class="ops-note-label">Task on route</label>
      <select id="ops-s-task-route" class="form-select">${opsSearchTaskRouteOptions(routes, store)}</select>
      ${drop ? "" : `<label for="ops-s-task-text" class="ops-note-label">Task</label>
        <input class="form-control" id="ops-s-task-text" maxlength="200" placeholder="Task" value="${escapeHtml(t.text)}">`}
      <label for="ops-s-task-note" class="ops-note-label">Note <span class="text-muted fw-normal">(optional)</span></label>
      <input class="form-control" id="ops-s-task-note" maxlength="500" placeholder="Note (optional)" value="${escapeHtml(t.note)}">
      <div class="ops-muted">At ${escapeHtml(c.name)}.</div>
      ${t.msg ? `<div class="text-danger small">${escapeHtml(t.msg)}</div>` : ""}
    </div>`;
  const label = route === OPS_SEARCH_NEW_TASK ? "Add task" : "Assign";
  const isNew = route === OPS_SEARCH_NEW_ROUTE;
  return `<div class="ops-assign-bar ops-s-bar">
    ${flash}
    <div class="ops-assign-sel">
      <div class="flex-grow-1"><strong>${escapeHtml(c.name)}</strong></div>
    </div>
    ${opsSearchEntryHtml(c, store)}
    <div class="ops-s-divider"></div>
    ${line}${task}
    <div class="ops-assign-row${isNew ? " ops-assign-new" : ""}${route === OPS_SEARCH_NEW_TASK ? " ops-assign-taskrow" : ""}">
      <select id="ops-s-route" class="form-select" aria-label="Assign to route">${opsSearchRouteOptions(routes, store)}</select>
      ${isNew ? `<input type="text" class="form-control ops-assign-name" id="ops-s-new-name" maxlength="40"
        placeholder="Route name" aria-label="New route name" autocomplete="off" enterkeyhint="done"
        value="${escapeHtml(opsSearch.newName || "")}">` : ""}
      ${route === OPS_SEARCH_NEW_TASK ? "" : `<label class="ops-assign-must"><input type="checkbox" class="form-check-input" id="ops-s-must"
        ${opsSearch.must ? "checked" : ""}> Must get</label>`}
      <button type="button" class="btn btn-primary" data-s-assign ${route ? "" : "disabled"}>${label}</button>
    </div>
  </div>`;
}

/**
 * Today's pickup for the picked customer, as the customer page's Home row (Sarge, 2026-12-05):
 * gallons, green Save, Oil Left, red Theft; Oil Left and Theft open their forms in its place.
 * Always today: another day, and edits, are on the customer page's Collections tab.
 * Theft always shows (Sarge, 2026-12-31), and opens today's theft filled in when there is one; a theft after
 * a pickup replaces that day's entry (one per customer and day).
 */
function opsSearchEntryHtml(c, store) {
  const today = todaysCollection(store, c.id);
  const left = typeof todaysOilLeft === "function" ? todaysOilLeft(store, c.id) : null;
  const done = [
    today ? opsSearchTodayText(today) : "",
    left ? `${left.gallons == null ? "oil" : `${formatNumber(left.gallons)} gal`} left`
      + `${oilLeftTagsText(left) ? ` (${oilLeftTagsText(left)})` : ""}` : "",
  ].filter(Boolean).join(" · ");
  const status = done ? `<div class="ops-s-today${today && today.theft ? " text-danger" : ""}">Today: ${escapeHtml(done)}</div>` : "";
  const leftReady = typeof recordOilLeft === "function";
  if (opsSearch.entry === "left" && leftReady) {
    // Gallons and the two tags on one row, Save and Cancel under them (Sarge, 2026-12-15).
    return `${status}<form class="ops-s-left" id="ops-s-left-form" autocomplete="off">
      <div class="ops-s-entry ops-left-row">
        <input type="number" inputmode="numeric" min="0" id="ops-s-left-gal" class="form-control" placeholder="gal left"
          aria-label="Oil Left: gallons left in the barrel" value="${escapeHtml(opsSearch.leftGal)}">
        ${oilLeftTagsHtml("s", opsSearch.leftTags)}
      </div>
      <div class="ops-s-entry">
        <button class="btn btn-primary">Save</button>
        <button type="button" class="btn ops-plain-btn" data-s-entry-cancel>Cancel</button>
      </div>
    </form>`;
  }
  if (opsSearch.entry === "theft") {
    return `${status}<form class="ops-s-entry" id="ops-s-theft-form" autocomplete="off">
      <input type="number" inputmode="numeric" min="0" id="ops-s-theft-gal" class="form-control" placeholder="Theft: gal collected"
        aria-label="Theft: gallons collected" value="${escapeHtml(opsSearch.theftGal)}">
      <button class="btn btn-danger">Save</button>
      <button type="button" class="btn ops-plain-btn" data-s-entry-cancel>Cancel</button>
    </form>
    <textarea id="ops-s-theft-note" class="form-control ops-s-note-box" rows="2" maxlength="500" placeholder="Note (optional)"
      aria-label="Theft note">${escapeHtml(opsSearch.theftNote)}</textarea>`;
  }
  return `${status}<form class="ops-s-entry" id="ops-s-gal-form" autocomplete="off">
    <input type="number" inputmode="numeric" min="0" id="ops-s-gal" class="form-control" placeholder="# of gallons"
      aria-label="Gallons collected today" value="${escapeHtml(opsSearch.gal)}">
    <button class="btn btn-success">Save</button>
    ${leftReady ? `<button type="button" class="btn btn-outline-primary" data-s-left-open>Oil Left</button>` : ""}
    <button type="button" class="btn btn-danger" data-s-theft-open>Theft</button>
  </form>`;
}

/**
 * Save today's pickup, Oil Left or theft for the picked customer: the customer page's records
 * (recordCollection, recordOilLeft, recordTheft) and its bars (a 2 asks "Did you mean 1?", a 7
 * says what Closing does). The bar closes; the flash line keeps an Undo that puts back what was there.
 */
function opsSearchLog(kind) {
  const d = opsSearch.data;
  const store = opsSearchStore();
  const c = d && opsSearchCustomers(d, store).find(x => x.id === opsSearch.picked);
  if (!c) return;
  const cust = { customer_id: c.id, name: c.name };
  const raw = kind === "left" ? opsSearch.leftGal : kind === "theft" ? opsSearch.theftGal : opsSearch.gal;
  const leftEntry = kind === "left" ? oilLeftEntry(raw, opsSearch.leftTags) : null;
  if (kind === "left" && !leftEntry) return;   // blank gallons need a tag
  const typed = kind === "left" ? leftEntry.gallons : String(raw).trim() === "" && kind === "theft" ? 0 : parseInt(raw, 10);
  if (kind !== "left" && (!Number.isFinite(typed) || typed < 0)) return;
  const clone = x => (x ? JSON.parse(JSON.stringify(x)) : null);
  const prev = clone(todaysCollection(store, c.id));
  const prevLeft = typeof todaysOilLeft === "function" ? clone(todaysOilLeft(store, c.id)) : null;
  // Undo acts on the store as it is when tapped, never this one: a refresh from another
  // phone swaps in a new store object, and a change to this one would save nothing (review 2026-12-16).
  const putBack = st => { clearTodaysEntry(st, c.id); if (prev) st.collections.push(prev); };
  let text, label = "Undo", run = putBack;
  if (kind === "left") {
    recordOilLeft(store, cust, typed, leftEntry);
    text = `${oilLeftText(leftEntry).replace(/^Oil left/, "Oil Left")} · ${c.name}`;
    run = st => { clearOilLeft(st, c.id); if (prevLeft) st.oilLeft.push(prevLeft); };
  } else if (kind === "theft") {
    // What was not touched here saves as it stands now: another phone may have changed it since the form opened.
    const old = todaysTheft(store, c.id), was = old && opsSearch.theftWas, before = clone(old);
    const gal = was && opsSearch.theftGal === was.gal ? old.gallons : typed;
    const note = was && opsSearch.theftNote === was.note ? old.theft.note || "" : String(opsSearch.theftNote || "").trim();
    recordTheft(store, cust, gal, note);
    text = `Theft · ${gal <= 3 ? "empty" : `${formatNumber(gal)} gal`} · ${c.name}`;
    if (before) run = st => {   // back to what it said, the day's other entries untouched
      const k = st.collections.findIndex(x => (before.client_id ? x.client_id === before.client_id : x === old));
      if (k >= 0) st.collections[k] = before; else st.collections.push(before);
    };
  } else {
    const g = typedEntry(typed);   // 0 and 1 save as Empty, 3 a barrel delivery
    recordCollection(store, cust, g);
    text = `Saved ${isCodeQty(g) ? codeText(g) : `${formatNumber(g)} gal`} · ${c.name}`;
    if (typed === 2) {
      text = "2 = sign-up call. Did you mean 1 (empty)?";
      label = "Make it Empty";
      run = st => recordCollection(st, cust, 1);
    } else if (typed === CLOSING_QTY) {
      text = CLOSING_BAR;
    }
  }
  opsSearchSave(store);
  opsRecentAdd(c.id);
  opsSearch.savedId = c.id;
  opsSearch.savedAt = Date.now();
  opsSearch.undo = run;
  opsSearch.flashWarn = typed === 2 && kind === "pickup" || typed === CLOSING_QTY && kind === "pickup";
  opsSearch.flash = `<span class="ops-s-logged">${escapeHtml(text)}</span>
    ${typed === CLOSING_QTY && kind === "pickup" ? `<button type="button" class="btn btn-link p-0 ms-2 ops-s-undo"
      data-s-inactive="${c.id}">Mark inactive…</button>` : ""}
    <button type="button" class="btn btn-link p-0 ms-2 ops-s-undo" data-s-undo>${label}</button>`;
  opsSearch.picked = null;
  opsSearch.entry = null;
  opsSearch.gal = opsSearch.leftGal = opsSearch.theftGal = opsSearch.theftNote = "";
  opsSearch.leftTags = {};
  if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
  opsSearchDraw();
  opsSearchShowRow(c.id);
}

function opsSearchTaskRouteOptions(routes, store) {
  const mine = store.my ? String(store.my.routeId) : "";
  const chosen = opsSearch.task.route ?? mine;
  return `<option value="">Task on route…</option>` + routes.map(r =>
    `<option value="${r.route_id}"${String(r.route_id) === String(chosen) ? " selected" : ""}>${escapeHtml(r.name)}</option>`).join("");
}

/* ── The panel ──────────────────────────────────────────── */

function opsSearchEl() {
  let el = document.getElementById("ops-search");
  if (el) return el;
  el = document.createElement("div");
  el.id = "ops-search";
  el.className = "ops-search";
  el.hidden = true;
  el.innerHTML = `<div class="ops-s-panel" role="dialog" aria-label="Search">
      <div class="ops-s-top">
        <button type="button" class="ops-s-back" data-s-close aria-label="Close search"><svg width="22" height="22" viewBox="0 0 24 24"
          fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M15 5 8 12l7 7"></path></svg></button>
        <input type="search" id="ops-s-q" class="form-control" placeholder="${OPS_SEARCH_HINT}" aria-label="Search"
          autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="search">
      </div>
      <div class="ops-s-results" id="ops-s-results"></div>
      <div id="ops-s-bar"></div>
    </div>`;
  document.body.appendChild(el);
  opsSearchWire(el);
  if (typeof ResizeObserver === "function") new ResizeObserver(opsSearchBarRoom).observe(el.querySelector("#ops-s-bar"));
  return el;
}

function opsSearchDraw() {
  const el = document.getElementById("ops-search");
  if (!el || el.hidden) return;
  const res = el.querySelector("#ops-s-results");
  res.innerHTML = opsSearchListHtml();
  // The first rows of an open fade in one after another. Every keystroke redraws them, so a redraw
  // inside that time carries on (--ops-s-el: how far in), and after it nothing fades.
  if (opsSearch.enterAt === null && res.children.length) opsSearch.enterAt = Date.now();
  const since = opsSearch.enterAt === null ? 0 : Date.now() - opsSearch.enterAt;
  const entering = opsSearchMs() > 0 && opsSearch.enterAt !== null && since < OPS_SEARCH_MS * 4;
  res.classList.toggle("ops-s-enter", entering);
  if (entering) res.style.setProperty("--ops-s-el", `${since}ms`);
  opsSearchDrawBar();
}

function opsSearchDrawBar() {
  const el = document.getElementById("ops-search");
  if (!el) return;
  opsPatch(el.querySelector("#ops-s-bar"), opsSearchBarHtml());   // the dropdown just used and the name box stay put
  opsSearchFit();        // 55% with a bar, 75% without
  opsSearch.barMeasured = false;
  opsSearchBarRoom();
}

/**
 * On a phone the panel never follows the keyboard (Sarge, 2026-12-14): at most 75% of the screen (some
 * page shows below, a tap there closes), its search box at the top; with the keyboard up and no + bar, no
 * taller than what shows, so the list never runs under it. A + bar opens at the panel's foot, where the
 * list is cut off, over the last rows (the rows above it grey out, still scrollable). Tapping its gallons
 * box lets iPhone slide the view up to centre the box above the keyboard, and back down after: Sarge's
 * call (2026-12-15) over a shorter panel that kept the box above the middle of the screen so nothing
 * moved. Nothing here follows that slide (each correction landed a tenth of a second late and jolted the
 * panel), and the panel's size is left alone while the keyboard moves. The share is of the tallest the
 * screen has been while open, so Safari's toolbar shrinking never resizes it. From 1200px the panel
 * hangs under the header; the dashboard's frame is sized by the dashboard (dash-search.js).
 */
const OPS_SEARCH_SHARE = 0.75;

function opsSearchFit() {
  const el = document.getElementById("ops-search");
  if (!el || el.hidden) return;
  const panel = el.querySelector(".ops-s-panel");
  el.style.top = "";
  if (window.parent !== window || window.innerWidth >= 1200) { panel.style.maxHeight = ""; return; }
  opsSearch.tallest = Math.max(opsSearch.tallest || 0, window.innerHeight);
  const vv = window.visualViewport;
  let most = opsSearch.tallest * OPS_SEARCH_SHARE;
  if (opsSearch.picked === null && vv) most = Math.min(most, vv.height);
  panel.style.maxHeight = `${Math.round(most)}px`;
}

let opsSearchFitWait = null;
/** The keyboard moves over a quarter second, firing many events: act once, when they stop. */
function opsSearchFitSoon() {
  clearTimeout(opsSearchFitWait);
  opsSearchFitWait = setTimeout(() => {
    if (opsSearch.picked === null) opsSearchFit();   // with a bar open, the panel stays as it was
  }, 150);
}
if (typeof window !== "undefined" && window.visualViewport) {
  window.visualViewport.addEventListener("resize", opsSearchFitSoon);
  window.visualViewport.addEventListener("scroll", opsSearchFitSoon);
}

/**
 * The + bar floats over the list's foot (ops.css): the list ends that far above the panel's foot, so its
 * last row clears the bar, and a row scrolled into view lands above the bar, not under it. The bar's
 * full height, not the height it has while it unfolds, so the list moves once, not with each frame.
 * While a bar is open the other rows grey out (still scrollable); its own customer stays as it is.
 */
function opsSearchBarRoom() {
  const el = document.getElementById("ops-search");
  if (!el) return;
  const inner = el.querySelector("#ops-s-bar > .ops-s-bar");
  const res = el.querySelector("#ops-s-results");
  res.classList.toggle("ops-s-picking", opsSearch.picked !== null);
  const unfolding = inner && inner.getAnimations && inner.getAnimations().some(x => x.playState === "running");
  if (unfolding && opsSearch.barMeasured) return;
  let h = 0;
  if (inner) {
    inner.style.animation = "none";
    h = inner.offsetHeight;
    inner.style.animation = "";
  }
  opsSearch.barMeasured = !!inner;
  const px = h ? `${h}px` : "";
  if (res.style.paddingBottom !== px) { res.style.paddingBottom = px; res.style.scrollPaddingBottom = px; }
}

/**
 * Scroll the list (only the list: scrolling the page would start iPhone's own scroll) so this customer
 * shows above the + bar, in one step: after Save or Assign, at its flash, and on tapping its +.
 */
function opsSearchShowRow(id) {
  const el = document.getElementById("ops-search");
  const res = el && el.querySelector("#ops-s-results");
  const row = res && res.querySelector(`[data-s-row="${id}"]`);
  if (!row) return;
  const room = parseFloat(res.style.paddingBottom) || 0;
  const top = row.offsetTop - res.offsetTop, bottom = top + row.offsetHeight;
  const seeTo = res.scrollTop + res.clientHeight - room;
  if (top < res.scrollTop) res.scrollTop = top;
  else if (bottom > seeTo) res.scrollTop = bottom - (res.clientHeight - room);
}

/**
 * Hold the page still while search is open on a phone (Sarge, 2026-12-14): iPhone scrolls a long page
 * (My Route, Assign) when a box is tapped, even one in the search panel over it, so tapping the gallons
 * box slid the view up a row and the search box out of sight. Pinned (fixed at its scroll), the page
 * has nothing to scroll; on close it is put back where it was.
 */
function opsSearchHoldPage(on) {
  const b = document.body;
  if (on) {
    if (b.dataset.sHeldAt !== undefined || window.parent !== window || window.innerWidth >= 1200) return;
    const y = window.scrollY || 0;
    b.dataset.sHeldAt = String(y);
    Object.assign(b.style, { position: "fixed", top: `-${y}px`, left: "0", right: "0" });
  } else if (b.dataset.sHeldAt !== undefined) {
    const y = Number(b.dataset.sHeldAt) || 0;
    delete b.dataset.sHeldAt;
    Object.assign(b.style, { position: "", top: "", left: "", right: "" });
    window.scrollTo({ top: y, behavior: "instant" });   // Bootstrap makes scrolling smooth: no visible scroll back
  }
}

/** Opened again while it lifts away: stay open. */
function opsSearchStopLeaving(el) {
  if (opsSearch.leaving) { clearTimeout(opsSearch.leaving); opsSearch.leaving = null; }
  el.classList.remove("ops-s-leaving");
}

function opsSearchOpen() {
  opsSearchHoldPage(true);   // first, before anything moves the page
  const el = opsSearchEl();
  if (typeof opsMenuShow === "function") opsMenuShow(false);
  opsSearchStopLeaving(el);
  opsSearch.enterAt = null;
  opsSearch.tallest = 0;   // measured afresh each open (the phone may have turned)
  el.hidden = false;
  document.body.classList.add("ops-s-open");
  opsSearch.flash = "";
  const input = el.querySelector("#ops-s-q");
  input.value = opsSearch.q;
  opsSearchFit();
  opsFocus(input, { select: true });
  opsSearchDraw();
  opsSearchLoad().then(opsSearchDraw, opsSearchDraw);
}

function opsSearchClose() {
  const el = document.getElementById("ops-search");
  if (!el || el.hidden || opsSearch.leaving) return;
  opsSearch.picked = null;
  opsSearch.flash = "";
  // In the dashboard's search frame (search-frame.html): the dashboard fades the frame out and hides it.
  if (window.parent && window.parent !== window) window.parent.postMessage({ type: "dash-search-close" }, window.location.origin);
  const done = () => {
    opsSearch.leaving = null;
    el.classList.remove("ops-s-leaving");
    el.hidden = true;
    document.body.classList.remove("ops-s-open");
    opsSearchHoldPage(false);
  };
  const ms = opsSearchMs();
  if (!ms) { done(); return; }
  el.classList.add("ops-s-leaving");   // the panel lifts away, then hides
  opsSearch.leaving = setTimeout(done, ms);
}

function opsSearchPick(id) {
  const store = opsSearchStore();
  const routes = opsRouteList(opsSearch.data.snap, store);
  const mine = store.my && routes.find(r => String(r.route_id) === String(store.my.routeId));
  opsSearch.picked = opsSearch.picked === id ? null : id;
  opsSearch.route = mine ? String(mine.route_id) : "";
  opsSearch.must = false;
  opsSearch.flash = "";
  opsSearch.task = { kind: "task", text: "", note: "", msg: "", route: mine ? String(mine.route_id) : "" };
  opsSearch.entry = null;
  opsSearch.undo = null;
  opsSearch.gal = opsSearch.leftGal = opsSearch.theftGal = opsSearch.theftNote = "";
  opsSearch.leftTags = {};
  // The keyboard would cover the bar.
  if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
  opsSearchDraw();
  if (opsSearch.picked !== null) opsSearchShowRow(opsSearch.picked);   // once, in one step, above the bar
}

/** Assign (or Create, or Add task) for the picked customer. */
function opsSearchAssign() {
  const d = opsSearch.data;
  const store = opsSearchStore();
  const c = opsSearchCustomers(d, store).find(x => x.id === opsSearch.picked);
  if (!c) return;
  const stop = { customer_id: c.id, name: c.name, capacity: c.capacity };
  const routes = opsRouteList(d.snap, store);
  const route = opsSearch.route;
  if (route === OPS_SEARCH_NEW_ROUTE) {
    // Named in the bar, as on Assign Routes (Sarge, 2026-12-01); blank: "New route".
    const name = String(opsSearch.newName || "").trim() || "New route";
    const id = createRoute(store, name);
    assignToRoute(store, id, [stop], opsSearch.must);
    opsSearchSave(store);
    opsSearch.newName = "";
    opsSearch.flash = `Added ${escapeHtml(c.name)} to ${escapeHtml(name)}. <a href="ops-myroute.html">Open My Route</a>`;
    opsSearch.flashWarn = false;
    opsRecentAdd(c.id);
    opsSearch.picked = null;
    opsSearchDraw();
    opsSearchShowRow(c.id);
    return;
  }
  if (route === OPS_SEARCH_NEW_TASK) {
    const t = opsSearch.task;
    t.msg = !t.route ? "Pick the route for the task." : t.kind === "task" && !t.text.trim() ? "Type the task." : "";
    if (t.msg) { opsSearchDrawBar(); return; }
    addTask(store, { routeId: Number(t.route), kind: t.kind, text: t.text, customerId: c.id, note: t.note });
    opsSearchSave(store);
    const name = (routes.find(r => String(r.route_id) === String(t.route)) || {}).name || "the route";
    opsSearch.flash = `Task added to ${escapeHtml(name)}. <a href="ops-myroute.html">Open My Route</a>`;
  } else {
    const n = assignToRoute(store, Number(route), [stop], opsSearch.must);
    opsSearchSave(store);
    const name = (routes.find(r => String(r.route_id) === String(route)) || {}).name || "the route";
    opsSearch.flash = n
      ? `Added ${escapeHtml(c.name)} to ${escapeHtml(name)} (stop ${storeStops(store, route).length}). <a href="ops-myroute.html">Open My Route</a>`
      : `${escapeHtml(c.name)} is already on ${escapeHtml(name)}.`;
  }
  opsRecentAdd(c.id);
  opsSearch.flashWarn = false;
  opsSearch.picked = null;
  opsSearchDraw();
  opsSearchShowRow(c.id);
}

function opsSearchWire(el) {
  const input = el.querySelector("#ops-s-q");
  input.addEventListener("input", () => {
    // The first letter turns the recent customers into results: they unroll again (Sarge, 2026-12-15).
    if (!opsNorm(opsSearch.q) && opsNorm(input.value)) opsSearch.enterAt = null;
    opsSearch.q = input.value;
    opsSearch.showAll = false;
    opsSearch.picked = null;   // gallons typed in the + bar go with it (Sarge, 2026-12-14)
    opsSearch.flash = "";
    opsSearchDraw();
  });
  input.addEventListener("keydown", e => { if (e.key === "Enter") input.blur(); });
  el.addEventListener("keydown", e => {
    if (e.key === "Escape") opsSearchClose();
    if (e.key === "Enter" && e.target.id === "ops-s-new-name") { e.preventDefault(); e.target.blur(); }
  });
  el.addEventListener("click", e => {
    if (!e.target.closest) return;
    if (e.target === el || e.target.closest("[data-s-close]")) {
      // ‹ starts the next search blank (Sarge, 2026-12-15); a tap outside or Escape keeps what was typed.
      if (e.target.closest(".ops-s-back")) {
        opsSearch.q = "";
        opsSearch.showAll = false;
        el.querySelector("#ops-s-q").value = "";
      }
      opsSearchClose();
      return;
    }
    const call = e.target.closest("[data-s-call]");
    if (call) {
      const k = Number(call.dataset.sCall);
      opsSearch.callOpen = opsSearch.callOpen === k ? null : k;
      opsSearchDraw();
      // The last row's Call line may open below the visible results: bring it into view.
      const line = el.querySelector(".ops-s-call-list");
      if (line && line.scrollIntoView) line.scrollIntoView({ block: "nearest" });
      return;
    }
    if (opsSearch.callOpen !== null && !e.target.closest(".ops-call-list")) { opsSearch.callOpen = null; opsSearchDraw(); }
    if (e.target.closest("[data-s-more]")) { opsSearch.showAll = true; opsSearchDraw(); return; }
    const add = e.target.closest("[data-s-add]");
    if (add) { opsSearchPick(Number(add.dataset.sAdd)); return; }
    const page = e.target.closest("[data-s-page]");
    if (page) { opsRecentAdd(Number(page.dataset.sPage)); return; }   // the link carries on
    // A tap anywhere else on a customer's row opens its page, as its › does (Sarge, 2026-12-17). With a
    // + bar open it only closes the bar first, so a tap never throws away half-typed gallons.
    const row = e.target.closest("[data-s-row]");
    if (row && !e.target.closest("a, button, input, select, label")) {
      if (opsSearch.picked !== null) { opsPressClear(); opsSearchPick(opsSearch.picked); return; }
      const link = row.querySelector("[data-s-page]");
      if (link) link.click();   // the link's own path: recents, the back-link note, the top window
      return;
    }
    const act = e.target.closest("[data-s-act]");
    if (act) {
      e.preventDefault();
      if (act.dataset.sAct === "signout") {
        const btn = document.querySelector("[data-ops-signout]");
        if (btn) btn.click();
        else if (typeof opsDbClient !== "undefined" && opsDbClient) {   // the dashboard's frame: no banner
          opsDbClient.auth.signOut().then(() => { if (typeof gateRemember === "function") gateRemember(null); window.top.location.reload(); });
        }
      } else if (act.dataset.sAct === "newroute") {
        if (typeof opsUploadsLeaveOk === "function" && !opsUploadsLeaveOk()) return;   // before the route is made
        const store = opsSearchStore();
        const id = createRoute(store);
        saveStore(store);
        opsSearchGo(`ops-myroute.html?new=${id}`);
      }
      return;
    }
    // Its own attribute: on data-s-close it was caught above and only closed search.
    const inactive = e.target.closest("[data-s-inactive]");
    if (inactive) { opsSearchGo(closingHref(Number(inactive.dataset.sInactive))); return; }
    if (e.target.closest("[data-s-undo]")) {
      const run = opsSearch.undo;
      opsSearch.undo = null;
      opsSearch.flash = "";
      if (run) { const st = opsSearchStore(); run(st); opsSearchSave(st); }
      opsSearchDraw();
      return;
    }
    if (e.target.closest("[data-s-left-open]")) { opsSearch.entry = "left"; opsSearchDrawBar(); return; }
    if (e.target.closest("[data-s-theft-open]")) {
      const was = todaysTheft(opsSearchStore(), opsSearch.picked);   // saving corrects it: never from a blank form
      opsSearch.theftGal = was ? String(was.gallons) : "";
      opsSearch.theftNote = was ? was.theft.note || "" : "";
      opsSearch.theftWas = was ? { gal: opsSearch.theftGal, note: opsSearch.theftNote } : null;
      opsSearch.entry = "theft";
      opsSearchDrawBar();
      return;
    }
    if (e.target.closest("[data-s-entry-cancel]")) { opsSearch.entry = null; opsSearchDrawBar(); return; }
    const kind = e.target.closest("[data-s-kind]");
    if (kind) { opsSearch.task.kind = kind.dataset.sKind; opsSearch.task.msg = ""; opsSearchDrawBar(); return; }
    if (e.target.closest("[data-s-assign]")) opsSearchAssign();
  });
  el.addEventListener("change", e => {
    if (e.target.id === "ops-s-route") {
      opsSearch.route = e.target.value; opsSearch.task.msg = "";
      opsSearchDrawBar();
      // "+ New Route…": the name box shows unfocused, as on Assign Routes (iPhone's picker).
    }
    if (e.target.id === "ops-s-must") opsSearch.must = e.target.checked;
    if (e.target.matches && e.target.matches("[data-left-tag]")) {
      opsSearch.leftTags = { ...opsSearch.leftTags, [e.target.dataset.leftTag]: e.target.checked };
    }
    if (e.target.id === "ops-s-task-route") opsSearch.task.route = e.target.value;
  });
  el.addEventListener("input", e => {
    if (e.target.id === "ops-s-new-name") opsSearch.newName = e.target.value;
    if (e.target.id === "ops-s-task-text") opsSearch.task.text = e.target.value;
    if (e.target.id === "ops-s-task-note") opsSearch.task.note = e.target.value;
    if (e.target.id === "ops-s-gal") opsSearch.gal = e.target.value;
    if (e.target.id === "ops-s-left-gal") opsSearch.leftGal = e.target.value;
    if (e.target.id === "ops-s-theft-gal") opsSearch.theftGal = e.target.value;
    if (e.target.id === "ops-s-theft-note") opsSearch.theftNote = e.target.value;
  });
  el.addEventListener("submit", e => {
    e.preventDefault();
    const id = e.target.id;
    if (id === "ops-s-gal-form") opsSearchLog("pickup");
    else if (id === "ops-s-left-form") opsSearchLog("left");
    else if (id === "ops-s-theft-form") opsSearchLog("theft");
  });
}

// From 1200px the panel sits under the header: a click elsewhere on the page closes it.
if (typeof document !== "undefined" && document.addEventListener) {
  document.addEventListener("click", e => {
    const el = document.getElementById("ops-search");
    if (!el || el.hidden || !e.target.closest) return;
    if (e.target.closest("#ops-search") || e.target.closest("[data-ops-search-open]")) return;
    if (!document.body.contains(e.target)) return;   // a row redrawn under the click
    opsSearchClose();
  });
}

/*
 * Search's lists, read in the background once the page has drawn (Sarge, 2026-12-15): read only on the
 * first open, they arrived after the panel had dropped in, so the recent customers popped in late and the
 * panel jumped taller under them. Read 1.5 s after the page's own load, when the phone is idle, they are
 * there at the first open: the recent rows unroll with the panel. The dashboard's frame does the same
 * (search-frame.html).
 */
if (typeof window !== "undefined" && typeof document !== "undefined" && window.parent === window && window.addEventListener) {
  const opsSearchPreload = () => setTimeout(() => {
    const idle = window.requestIdleCallback || (f => f());
    idle(() => { if (!opsSearch.data) opsSearchLoad().catch(() => {}); });
  }, 1500);
  if (document.readyState === "complete") opsSearchPreload();
  else window.addEventListener("load", opsSearchPreload, { once: true });
}
