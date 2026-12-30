/*
 * Shared helpers for the Black Bear Bio detail pages.
 *
 * Plain browser script — no modules, no build step, no dependencies beyond
 * Chart.js where a page draws charts. Loaded with a normal <script> tag.
 *
 * index.html does NOT use this file. The homepage keeps its own self-contained
 * code so nothing here can change how it behaves.
 */

/* ─────────────────────────────────────────────
 * Data loading
 * ───────────────────────────────────────────── */

/**
 * Load the small summary file.
 *
 * Always cache-busted with a fresh timestamp: it is under 1 MB and must never
 * be stale, because the nightly job rewrites this exact URL.
 */
async function loadOilData() {
  const resp = await fetch(`oil_data.json?v=${Date.now()}`);
  if (!resp.ok) {
    throw new Error(`Could not load oil_data.json (HTTP ${resp.status})`);
  }
  return resp.json();
}

/**
 * Load the per-record detail file (about 5 MB).
 *
 * Cache-busted with last_updated rather than a timestamp on purpose. That value
 * only changes when the scraper regenerates the data, so moving between pages
 * reuses the browser's cached copy instead of re-downloading 5 MB every time,
 * while a nightly update still produces a new URL and is picked up at once.
 */
let _collectionsPayload = null;

/**
 * Each record takes its customer's display name and town from the roster.
 * Name: a record keeps the source site's, so a customer renamed on the
 * customer page showed the old one in these pages' lists (2026-12-29).
 * Town: the official town, else an out-of-state place such as "Berlin, NH",
 * else the site's city. A record's raw `city` can be the site's wrong
 * "Burlington", which is what a table showed for out-of-state customers.
 */
function recordsFromRoster(payload) {
  const roster = new Map((payload.customers || []).map(c => [c.customer_id, c]));
  (payload.records || []).forEach(r => {
    const c = roster.get(r.customer_id) || {};
    r.name = c.name || r.name;
    r.town = c.town || r.geo_town || r.city || "";
  });
  return payload;
}

/** Fetches the detail file once and reuses it for every accessor below. */
async function loadCollectionsPayload(data) {
  if (_collectionsPayload) return _collectionsPayload;

  const file = (data && data.collections_file) || "oil_collections.json";
  const version = encodeURIComponent((data && data.last_updated) || Date.now());

  const resp = await fetch(`${file}?v=${version}`);
  if (!resp.ok) {
    throw new Error(`Could not load ${file} (HTTP ${resp.status})`);
  }

  _collectionsPayload = await resp.json();

  recordsFromRoster(_collectionsPayload);
  return _collectionsPayload;
}

async function loadCollections(data) {
  const payload = await loadCollectionsPayload(data);
  return payload.records || [];
}

/**
 * Per-customer lifecycle, computed in oil_scraper.py so the website cannot
 * drift from the Excel report. Each entry carries first/last QUALIFYING pickup,
 * source-site status, and lost_year / lost_reason when applicable.
 */
async function loadCustomerLifecycle(data) {
  const payload = await loadCollectionsPayload(data);
  return payload.customers || [];
}

/* ─────────────────────────────────────────────
 * Customer eras (customer_history.json, built by oil_scraper.py from
 * customer_eras.csv). An era is one business's time at one account; a
 * business is eras chained by a move or a duplicate account. Only accounts in
 * the registry have eras in the file: every other account is one era, the
 * whole account, and historyIndex() fills those in from the lifecycle roster.
 * ───────────────────────────────────────────── */

async function loadCustomerHistory(data) {
  const version = encodeURIComponent((data && data.last_updated) || Date.now());
  const resp = await fetch(`customer_history.json?v=${version}`);
  if (!resp.ok) throw new Error(`Could not load customer_history.json (HTTP ${resp.status})`);
  return resp.json();
}

const END_REASON_LABELS = {
  lost: "Lost", dropped: "Dropped", idle: "Idle", closed: "Closed", changed_hands: "Changed hands", moved: "Moved",
  continued: "Continued", non_recurring: "One-off", other: "Other", unknown: "Unclassified", current: "Current"
};

/** Plain words for each ending, for a footnote or a tooltip. */
const END_REASON_HELP = {
  lost: "still in business and stopped using us",
  dropped: "we closed the account; not their choice, so not churn",
  idle: "still ours, barrel out, but too little oil to collect; not churn",
  closed: "closed, and no customer of ours has the site",
  changed_hands: "a successor took the site and is our customer",
  moved: "moved somewhere we do not collect",
  unknown: "ended (inactive or dormant) and not yet classified",
  non_recurring: "an event or one-off, left out of every count",
  other: "something else (see the note); counted as unclassified"
};

function endReasonBadge(reason) {
  const key = reason || "current";
  return `<span class="status-badge end-${key}" title="${escapeHtml(END_REASON_HELP[key] || "")}">` +
    `${escapeHtml(END_REASON_LABELS[key] || key)}</span>`;
}

/**
 * Lookups over the history file: eras (key -> era, every account included),
 * byAccount (customer_id -> its eras in order), businesses (id -> business)
 * and businessOfEra (era key -> business).
 */
function historyIndex(hist, lifecycle) {
  const eras = new Map();
  const byAccount = new Map();
  for (const e of (hist && hist.eras) || []) {
    eras.set(e.key, e);
    if (!byAccount.has(e.customer_id)) byAccount.set(e.customer_id, []);
    byAccount.get(e.customer_id).push(e);
  }
  for (const c of lifecycle || []) {
    if (byAccount.has(c.customer_id)) continue;
    const ended = c.lost_reason !== null && c.lost_reason !== undefined;
    const e = {
      key: `${c.customer_id}/1`, customer_id: c.customer_id, era: 1, eras_on_account: 1,
      business: c.name, account_name: c.name, town: c.town || c.city || "",
      window_start: null, window_end: null,
      first_pickup: c.first_qualifying_pickup, last_pickup: c.last_qualifying_pickup,
      pickups: c.pickups, gallons: c.gallons, ended, end_reason: ended ? "unknown" : null,
      next: null, site_next: null, business_next: null, note: "", source: "", registered: false
    };
    eras.set(e.key, e);
    byAccount.set(c.customer_id, [e]);
  }
  for (const list of byAccount.values()) list.sort((a, b) => a.era - b.era);
  const businesses = new Map();
  const businessOfEra = new Map();
  for (const b of (hist && hist.businesses) || []) {
    businesses.set(b.id, b);
    for (const k of b.eras) businessOfEra.set(k, b);
  }
  return { eras, byAccount, businesses, businessOfEra };
}

/** This era's pickups: its account's records inside its date window. */
function eraRecords(era, records) {
  return records.filter(r => r.customer_id === era.customer_id &&
    (!era.window_start || r.date >= era.window_start) &&
    (!era.window_end || r.date <= era.window_end));
}

/** "2016–2019", "2016", or "2023–now". */
function eraYears(first, last, current) {
  if (!first) return "no pickups yet";
  const a = first.slice(0, 4);
  if (current) return `${a}–now`;
  const b = (last || first).slice(0, 4);
  return a === b ? a : `${a}–${b}`;
}

/**
 * One account's eras as a bar over time (each era from its first to its last
 * pickup, so an empty building shows as a gap) and a list beneath it.
 * `link(era)` gives each era's name markup (a link, or plain text).
 */
function siteTimelineHtml(accountEras, link, today) {
  const served = accountEras.filter(e => e.first_pickup);
  if (!served.length) return "";
  const now = today || new Date().toISOString().slice(0, 10);
  const end = e => (e.ended ? e.last_pickup : now);
  const t = d => new Date(`${d}T00:00:00Z`).getTime();
  const lo = t(served[0].first_pickup);
  const hi = Math.max(...served.map(e => t(end(e))));
  const span = Math.max(hi - lo, 1);
  const pct = v => Math.max(0, Math.min(100, v));
  const segs = served.map((e, i) => {
    const left = pct(((t(e.first_pickup) - lo) / span) * 100);
    const width = Math.max(pct(((t(end(e)) - t(e.first_pickup)) / span) * 100), 1.2);
    return `<span class="site-tl-seg site-tl-${e.ended ? e.end_reason : "current"}${i % 2 ? " site-tl-alt" : ""}"
      style="left:${left.toFixed(2)}%;width:${width.toFixed(2)}%" title="${escapeHtml(e.business)}"></span>`;
  }).join("");
  const years = [served[0].first_pickup.slice(0, 4), (served.some(e => !e.ended) ? "now" : end(served[served.length - 1]).slice(0, 4))];
  return `<div class="site-timeline">
    <div class="site-tl-bar">${segs}</div>
    <div class="site-tl-axis"><span>${years[0]}</span><span>${years[1]}</span></div>
    <ol class="site-tl-list">${accountEras.map(e => `
      <li><span class="site-tl-dot site-tl-${e.ended ? e.end_reason : "current"}"></span>
        <span class="site-tl-name">${link(e)}</span>
        <span class="site-tl-meta">${eraYears(e.first_pickup, e.last_pickup, !e.ended)}
          · ${formatNumber(e.gallons)} gal · ${endReasonBadge(e.ended ? e.end_reason : null)}</span></li>`).join("")}
    </ol></div>`;
}

/* ─────────────────────────────────────────────
 * Formatting
 *
 * Everything user-facing goes through these, so a missing or malformed value
 * renders as "0" or "—" instead of NaN, undefined or null.
 * ───────────────────────────────────────────── */

function formatNumber(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n.toLocaleString() : "0";
}

function formatGallons(value) {
  return `${formatNumber(value)} gal`;
}

/** "2026-06-13" -> "Jun 13, 2026". Returns an em dash for anything unusable. */
function formatDate(value) {
  if (!value) return "—";

  const text = String(value).slice(0, 10);
  const parts = text.split("-");
  if (parts.length !== 3) return "—";

  const date = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
  if (isNaN(date.getTime())) return "—";

  return date.toLocaleDateString("default", {
    month: "short",
    day: "numeric",
    year: "numeric"
  });
}

/** "2026-06" -> "Jun 2026". */
function formatMonth(value) {
  if (!value) return "—";

  const parts = String(value).split("-");
  if (parts.length < 2) return String(value);

  const date = new Date(Number(parts[0]), Number(parts[1]) - 1);
  if (isNaN(date.getTime())) return String(value);

  return date.toLocaleDateString("default", { month: "short", year: "numeric" });
}

/** Escape text before putting it in innerHTML. Customer names contain quotes. */
/**
 * Town names as people say them. Vermont splits Barre into a City and a Town,
 * two shapes on the map and two names in the data; everywhere a town is LISTED
 * or LABELLED they read as one "Barre" (Erin and Jim, 2026-11-01). The map and
 * the region config keep the two official names; only labels merge.
 */
const TOWN_LABELS = { "Barre City": "Barre", "Barre Town": "Barre" };

function townLabel(name) {
  return TOWN_LABELS[name] || name || "";
}

/** True when two town names list as the same town (case-insensitive). */
function sameTownLabel(a, b) {
  return townLabel(a).toLowerCase() === townLabel(b).toLowerCase()
    || String(a || "").toLowerCase() === String(b || "").toLowerCase();
}

function escapeHtml(value) {
  return String(value == null ? "" : value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * A customer's name linked to its page (ops-customer.html). Inside a
 * .data-table it reads like the town links: white, green and underlined on
 * hover. Without an id the name stays plain text.
 */
function customerLink(id, name) {
  const text = escapeHtml(name);
  if (id === null || id === undefined || id === "") return text;
  return `<a href="ops-customer.html?id=${encodeURIComponent(id)}">${text}</a>`;
}

/** The town labels that have a town page (any pickup on record), from oil_data.json. */
const knownTownsCache = new WeakMap();
function knownTowns(data) {
  if (!data || typeof data !== "object") return new Set();
  if (!knownTownsCache.has(data)) {
    knownTownsCache.set(data, new Set((data.monthly_by_town || [])
      .map(r => townLabel(r.geo_town).toLowerCase()).filter(Boolean)));
  }
  return knownTownsCache.get(data);
}

/**
 * A town as a link to its town page, like the town columns of the customer tables
 * (Sarge, 2026-12-10). Plain text when the town has no page: an out-of-state place,
 * a raw city, a blank. `data` is oil_data.json.
 */
function townLinkHtml(town, data, blank = "—") {
  const label = townLabel(town);
  if (!label) return escapeHtml(blank);
  if (!knownTowns(data).has(label.toLowerCase())) return escapeHtml(label);
  return `<a href="town.html?town=${encodeURIComponent(label)}">${escapeHtml(label)}</a>`;
}

/** A region as a link to its region page; plain text for a name region.html does not know. */
function regionLinkHtml(region, data) {
  const known = (data && data.region_names) || [];
  const catchAll = data && data.other_region;
  if (!region || !(known.includes(region) || region === catchAll)) return escapeHtml(region || "");
  return `<a href="region.html?region=${encodeURIComponent(region)}">${escapeHtml(region)}</a>`;
}

/* ─────────────────────────────────────────────
 * URL parameters
 * ───────────────────────────────────────────── */

/** Read a query-string value, already decoded. Returns "" when absent. */
function getUrlParam(name) {
  const params = new URLSearchParams(window.location.search);
  const value = params.get(name);
  return value == null ? "" : value.trim();
}

/* ─────────────────────────────────────────────
 * Aggregation
 * ───────────────────────────────────────────── */

function sumGallons(rows) {
  return (rows || []).reduce((total, row) => total + (Number(row.gallons) || 0), 0);
}

/**
 * Sum a numeric field grouped by an arbitrary key.
 * Returns a plain object of key -> total.
 */
function groupSum(rows, keyFn, valueField) {
  const field = valueField || "gallons";
  const totals = {};

  (rows || []).forEach(row => {
    const key = keyFn(row);
    if (key === undefined || key === null || key === "") return;
    totals[key] = (totals[key] || 0) + (Number(row[field]) || 0);
  });

  return totals;
}

/** Sorted [[key, total], ...], largest first. */
function sortedEntries(totals) {
  return Object.entries(totals).sort((a, b) => b[1] - a[1]);
}

/**
 * Roll collection records up to one row per customer.
 *
 * geo_town and is_active are constant per customer in this dataset, so the
 * first record's values are taken as the customer's town and status.
 */
function aggregateCustomers(records) {
  const byId = new Map();

  (records || []).forEach(row => {
    let entry = byId.get(row.customer_id);

    if (!entry) {
      entry = {
        customer_id: row.customer_id,
        name: row.name,
        geo_town: row.geo_town || "",
        city: row.city || "",
        town: row.town || "",
        county: row.county || "",
        is_active: row.is_active === undefined ? null : row.is_active,
        gallons: 0,
        pickups: 0,
        first: row.date,
        last: row.date
      };
      byId.set(row.customer_id, entry);
    }

    entry.gallons += Number(row.gallons) || 0;
    entry.pickups += 1;
    if (row.date < entry.first) entry.first = row.date;
    if (row.date > entry.last) entry.last = row.date;
  });

  return Array.from(byId.values());
}

/* ─────────────────────────────────────────────
 * Customer status
 *
 * Status comes from the source site's active/inactive customer lists and is
 * NEVER inferred from how recently a customer had a pickup. A customer with no
 * pickup in years may still be active on the source site, and vice versa.
 * ───────────────────────────────────────────── */

function customerStatusLabel(isActive) {
  if (isActive === true) return { text: "Active", cls: "status-active" };
  if (isActive === false) return { text: "Inactive", cls: "status-inactive" };
  return { text: "Unknown", cls: "status-unknown" };
}

/** Renders the badge markup for a status. */
function statusBadge(isActive) {
  const status = customerStatusLabel(isActive);
  return `<span class="status-badge ${status.cls}">${status.text}</span>`;
}

/** Active first, then Unknown, then Inactive. */
function statusRank(isActive) {
  if (isActive === true) return 0;
  if (isActive === false) return 2;
  return 1;
}

/**
 * Sort customers into status groups, then by gallons descending inside each.
 * Returns a new array; the input is not modified.
 */
function sortCustomersByStatusThenGallons(customers) {
  return (customers || []).slice().sort((a, b) => {
    const rank = statusRank(a.is_active) - statusRank(b.is_active);
    if (rank !== 0) return rank;
    return b.gallons - a.gallons;
  });
}

/** Straight gallons descending, regardless of status. */
function sortCustomersByGallons(customers) {
  return (customers || []).slice().sort((a, b) => b.gallons - a.gallons);
}

/* ─────────────────────────────────────────────
 * Time period modes
 *
 * The same five definitions the homepage map uses, so a period means the same
 * thing everywhere on the site.
 * ───────────────────────────────────────────── */

/*
 * Used by customers.html and by the Top Producing Customers list on region.html.
 * The homepage keeps its own hardcoded <option> list and its own periodLabel(),
 * so nothing here affects the map.
 *
 * `picker` says which secondary control the mode needs:
 *   "month" — a specific month, or a month-to-date cutoff
 *   "year"  — a whole calendar year
 *   null    — no date selection at all
 */
const VIEW_MODES = [
  { value: "month", label: "Monthly", picker: "month" },
  { value: "ytd", label: "Year to Date", picker: "month" },
  { value: "year", label: "Yearly", picker: "year" },
  { value: "alltime_todate", label: "All Time To Date", picker: "month" },
  { value: "alltime", label: "All Time", picker: null }
];

/** Which secondary control a mode needs: "month", "year" or null. */
function pickerForMode(mode) {
  const entry = VIEW_MODES.find(m => m.value === mode);
  return entry ? entry.picker : "month";
}

/**
 * Show only the date control the selected period actually needs, and return the
 * picker kind. Monthly, Year to Date and All Time To Date need a month; Yearly
 * needs a whole calendar year; All Time needs neither.
 *
 * `els` carries the four elements: { monthSelect, monthLabel, yearSelect,
 * yearLabel }. Any of them may be missing, so a page with only one picker can
 * still call this.
 */
function applyPeriodPickers(mode, els) {
  const picker = pickerForMode(mode);
  const parts = els || {};

  const show = (el, on) => {
    if (el) el.style.display = on ? "" : "none";
  };

  show(parts.monthSelect, picker === "month");
  show(parts.monthLabel, picker === "month");
  show(parts.yearSelect, picker === "year");
  show(parts.yearLabel, picker === "year");

  return picker;
}

/**
 * Which months a mode covers, relative to a selected "YYYY-MM".
 * months must be a sorted array of every month present in the data.
 */
function getMonthsForMode(mode, months, selected) {
  if (!months || !months.length) return [];
  if (!selected) selected = months[months.length - 1];

  const year = selected.slice(0, 4);

  switch (mode) {
    case "month":
      return [selected];
    case "ytd":
      return months.filter(m => m.slice(0, 4) === year && m <= selected);
    case "year":
      return months.filter(m => m.slice(0, 4) === year);
    case "alltime_todate":
      return months.filter(m => m <= selected);
    case "alltime":
      return months.slice();
    default:
      return [selected];
  }
}

/** Human-readable description of the selected period. */
function periodLabel(mode, months, selected) {
  if (!months || !months.length) return "—";
  if (!selected) selected = months[months.length - 1];

  const year = selected.slice(0, 4);

  switch (mode) {
    case "month":
      return formatMonth(selected);
    case "ytd":
      return selected.slice(5) === "01"
        ? `Jan ${year}`
        : `Jan–${formatMonth(selected).split(" ")[0]} ${year}`;
    case "year":
      return year;
    case "alltime_todate":
      return `Through ${formatMonth(selected)}`;
    case "alltime":
      return `All Time (${months[0].slice(0, 4)}–${months[months.length - 1].slice(0, 4)})`;
    default:
      return formatMonth(selected);
  }
}

/* ─────────────────────────────────────────────
 * Charts — same dark palette as the homepage
 * ───────────────────────────────────────────── */

const CHART_GREEN = "#3fb950";
const CHART_GRID = "#21262d";
const CHART_TICK = "#8b949e";

function chartDefaults() {
  return {
    responsive: true,
    maintainAspectRatio: false,
    plugins: {
      legend: { display: false },
      tooltip: {
        // Exact gallons on hover, comma-formatted.
        callbacks: {
          label: ctx => formatGallons(ctx.parsed.y != null ? ctx.parsed.y : ctx.parsed.x)
        }
      }
    },
    scales: {
      x: { ticks: { color: CHART_TICK, maxTicksLimit: 12 }, grid: { color: CHART_GRID } },
      y: { ticks: { color: CHART_TICK }, grid: { color: CHART_GRID } }
    }
  };
}

function lineChartConfig(labels, values) {
  return {
    type: "line",
    data: {
      labels,
      datasets: [{
        data: values,
        borderColor: CHART_GREEN,
        backgroundColor: "rgba(63, 185, 80, 0.15)",
        borderWidth: 2,
        pointRadius: 0,
        fill: true,
        tension: 0.25
      }]
    },
    options: chartDefaults()
  };
}

function barChartConfig(labels, values, horizontal) {
  const options = chartDefaults();
  if (horizontal) options.indexAxis = "y";

  return {
    type: "bar",
    data: { labels, datasets: [{ data: values, backgroundColor: CHART_GREEN }] },
    options
  };
}

/* ─────────────────────────────────────────────
 * Page states
 * ───────────────────────────────────────────── */

/**
 * Replace a container's contents with a loading / error / no-data message.
 * kind is "loading", "error" or "empty".
 */
function renderState(el, kind, message, detail) {
  if (!el) return;

  const extra = detail ? `<div class="state-detail">${escapeHtml(detail)}</div>` : "";

  el.innerHTML = `
    <div class="page-state state-${kind}">
      <div class="state-message">${escapeHtml(message)}</div>
      ${extra}
      <a class="state-link" href="index.html">← Back to the dashboard</a>
    </div>
  `;
}

/* ─────────────────────────────────────────────
 * Navigation
 * ───────────────────────────────────────────── */

/**
 * Build the shared header nav. `current` marks the active link.
 * latestYear and defaultRegion come from the loaded data so the links always
 * point somewhere real rather than a hardcoded value.
 */
function navHtml(current, latestYear, defaultRegion) {
  // A driver's own few links in place of all of them (site-gate.js; Jim, 2026-12-22).
  const own = typeof gateNavHtml === "function" ? gateNavHtml(current) : "";
  if (own) return own;
  const year = latestYear || new Date().getFullYear();
  const region = defaultRegion || "Burlington/South Burlington";

  // Regions, Years and Customers sit under "Historical ▸" (Sarge, 2026-11-25), which opens
  // them below it; dash-search.js opens and closes it (and lists them in its phone menu).
  const historical = [
    { key: "region", href: `region.html?region=${encodeURIComponent(region)}`, label: "Regions" },
    { key: "year", href: `year.html?year=${encodeURIComponent(year)}`, label: "Years" },
    { key: "customers", href: "customers.html", label: "Customers" },
  ];
  const link = l => `<a href="${l.href}"${l.key === current ? ' class="active"' : ""}>${l.label}</a>`;
  const histOn = historical.some(l => l.key === current);
  return [
    link({ key: "dashboard", href: "index.html", label: "Dashboard" }),
    link({ key: "projections", href: "projections.html", label: "Projections" }),
    `<span class="nav-group"><button type="button" class="nav-group-btn${histOn ? " active" : ""}" data-nav-group
      aria-expanded="false">Historical<span class="nav-arrow" aria-hidden="true">▸</span></button><span
      class="nav-group-menu" hidden>${historical.map(link).join("")}</span></span>`,
    link({ key: "schmootz", href: "schmootz.html", label: "Schmutz" }),
    `<a href="ops-myroute.html" class="nav-ops${current === "ops" ? " active" : ""}">Ops</a>`,
    link({ key: "about", href: "about.html", label: "About" }),
  ].join("");
}

/** Fill the #main-nav element on a detail page. */
function renderNav(current, data) {
  const el = document.getElementById("main-nav");
  if (!el) return;

  let latestYear = null;
  let defaultRegion = null;

  if (data) {
    if (Array.isArray(data.yearly_totals) && data.yearly_totals.length) {
      latestYear = Math.max(...data.yearly_totals.map(r => Number(r.year) || 0));
    }
    if (Array.isArray(data.region_names) && data.region_names.length) {
      defaultRegion = data.region_names[0];
    }
  }

  el.innerHTML = navHtml(current, latestYear, defaultRegion);
}

/** Shows "Updated Tue 15 Dec, 9:43 PM" in the header, matching the homepage. */
function renderLastUpdated(data) {
  const el = document.getElementById("last-updated");
  if (!el || !data || !data.last_updated) return;
  el.textContent = "Updated " + (d => d.toLocaleDateString("en-US", { weekday: "short" }) + " " + d.getDate() + " " + d.toLocaleDateString("en-US", { month: "short" }) + ", " + d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }))(new Date(data.last_updated));
}

/** Sets the centered page name in the detail-page header. */
function renderPageName(text) {
  const el = document.getElementById("page-name");
  if (el) el.textContent = text || "";
  pageNamesKept(text || "");
}

/**
 * Keep this address's page name on the device: back-link.js puts it back before the next first paint. A
 * long region name takes two lines on a phone, and the page under it dropped when it arrived (Sarge, 2026-12-30).
 */
function pageNamesKept(text) {
  try {
    const at = window.location.pathname.split("/").pop() + window.location.search;
    const kept = JSON.parse(window.localStorage.getItem("bbb-page-names") || "[]");
    window.localStorage.setItem("bbb-page-names", JSON.stringify([[at, text], ...kept.filter(([k]) => k !== at)].slice(0, 60)));
  } catch (err) { /* storage blocked, or a test */ }
}

/* ─────────────────────────────────────────────
 * Shared footnote wording
 * ───────────────────────────────────────────── */

/**
 * Renders the shared top-producing-customers table.
 *
 * `rows` are customer objects from loadCustomerLifecycle (or any object with
 * the same field names). `columns` selects which optional columns to show, so
 * the customers, year and region pages can share one implementation.
 */
/* ─────────────────────────────────────────────
 * Sortable tables (projections and customers pages)
 *
 * A column is { key, label, text?, value?, cls? }. `value(row)` gives the sort
 * value; a column without one (the "#" column) restores the page's default
 * order. Text columns start A to Z, every other column starts high to low, and
 * a repeat click flips the direction.
 * ───────────────────────────────────────────── */

/**
 * The sort after a heading click, as { key, dir }. `key: null` means the
 * page's default order.
 */
function nextSortState(columns, current, key) {
  const column = columns.find(col => col.key === key);
  if (!column || !column.value) return { key: null, dir: "desc" };
  if (current.key === key) {
    return { key, dir: current.dir === "asc" ? "desc" : "asc" };
  }
  return { key, dir: column.text ? "asc" : "desc" };
}

/**
 * Rows in the chosen order. A stable sort over the incoming order, so ties keep
 * the page's default ranking; missing values sort last in either direction.
 */
function sortRowsBy(rows, columns, sort) {
  const column = columns.find(col => col.key === sort.key);
  if (!column || !column.value) return rows.slice();
  const sign = sort.dir === "asc" ? 1 : -1;
  const missing = v => v === null || v === undefined || v === "" ||
    (typeof v === "number" && !Number.isFinite(v));
  return rows.slice().sort((a, b) => {
    const va = column.value(a), vb = column.value(b);
    if (missing(va) || missing(vb)) return missing(va) - missing(vb);
    if (column.text) return sign * String(va).localeCompare(String(vb));
    return sign * (va < vb ? -1 : va > vb ? 1 : 0);
  });
}

/** Header cells with a sort button each; ▲/▼ on the active column. */
function sortableHeadHtml(columns, sort) {
  return columns.map(col => {
    const active = col.key === sort.key || (!col.value && sort.key === null);
    const arrow = col.key === sort.key ? (sort.dir === "asc" ? "▲" : "▼") : "";
    return `<th${col.cls ? ` class="${col.cls}"` : ""}>` +
      `<button type="button" class="col-sort${active ? " col-sorted" : ""}" ` +
      `data-sort="${col.key}">${escapeHtml(col.label)}` +
      `<span class="col-sort-arrow">${arrow}</span></button></th>`;
  }).join("");
}

/** True when `query` (already lower-cased) is empty or appears in any name. */
function matchesNameSearch(query, names) {
  if (!query) return true;
  return names.some(n => (n || "").toLowerCase().includes(query));
}

/* ─────────────────────────────────────────────
 * Expandable customer lists
 * ───────────────────────────────────────────── */

const CUSTOMER_ROWS_COLLAPSED = 50;
const CUSTOMER_ROWS_EXPANDED = 250;

/**
 * Render a customer list capped at 50 rows, expandable to 250 and then to all.
 *
 * Each page keeps its own columns and any status group headers by supplying its
 * own `renderFn`; only the slicing, the button wording and the open/closed
 * state are shared, so the lists behave identically without being forced onto
 * one table builder.
 *
 *   container  element to fill (its contents are replaced)
 *   rows       the FULL list, already sorted by the caller — order is preserved
 *   renderFn   (subset) => HTML string for that subset
 *   limits     optional {collapsed, expanded}; defaults to 50 / 250. An
 *              expanded limit of Infinity skips the middle step.
 *
 * State lives on the container (dataset.expanded: "false", "true" for the
 * expanded limit, "all"), so two lists on one page cannot interfere. No button
 * is shown when the list already fits in the collapsed limit. While expanded
 * with rows still hidden, "Show all N" sits beside "Show top <collapsed>".
 */
function renderExpandableCustomerList(container, rows, renderFn, limits) {
  if (!container) return;

  const collapsedLimit = (limits && limits.collapsed) || CUSTOMER_ROWS_COLLAPSED;
  const expandedLimit = (limits && limits.expanded) || CUSTOMER_ROWS_EXPANDED;
  const all = rows || [];
  const state = container.dataset.expanded === "all" ? "all"
    : (container.dataset.expanded === "true" ? "true" : "false");
  const limit = state === "all" ? Infinity
    : (state === "true" ? expandedLimit : collapsedLimit);
  const shown = all.slice(0, limit);

  container.innerHTML = renderFn(shown);

  if (all.length <= collapsedLimit) return;

  // Each button is [label, the state it moves to]. Collapsed: one step up
  // ("Show all N" when everything fits in it). Otherwise "Show all N" while rows
  // are still hidden, and always a way back to the collapsed list.
  const showAll = [`Show all ${formatNumber(all.length)}`, "all"];
  const buttons = state === "false"
    ? [all.length <= expandedLimit ? showAll
        : [`Show top ${formatNumber(expandedLimit)}`, "true"]]
    : [...(shown.length < all.length ? [showAll] : []),
       [`Show top ${formatNumber(collapsedLimit)}`, "false"]];

  const footer = document.createElement("div");
  footer.className = "list-more";
  footer.innerHTML = buttons.map(([label, to]) =>
      `<button type="button" data-expand="${to}">${escapeHtml(label)}</button>`).join("") +
    `<span class="list-count">Showing ${formatNumber(shown.length)} ` +
    `of ${formatNumber(all.length)}</span>`;

  buttons.forEach(([, to]) => {
    footer.querySelector(`[data-expand="${to}"]`).addEventListener("click", () => {
      container.dataset.expanded = to;
      renderExpandableCustomerList(container, all, renderFn, limits);
    });
  });

  container.appendChild(footer);
}


function customerTableHtml(rows, options) {
  const opts = options || {};
  const showTown = opts.town !== false;
  const showCounty = opts.county === true;
  const showDates = opts.dates === true;

  const head = [
    '<th class="rank">#</th>',
    "<th>Customer</th>",
    showTown ? "<th>Town</th>" : "",
    showCounty ? "<th>County</th>" : "",
    '<th class="num">Total Gallons</th>',
    '<th class="num">Pickups</th>',
    showDates ? "<th>First Qualifying Pickup</th>" : "",
    showDates ? "<th>Last Qualifying Pickup</th>" : "",
    "<th>Status</th>",
  ].join("");

  const body = rows.map((c, i) => {
    const town = c.geo_town
      ? `<a href="town.html?town=${encodeURIComponent(townLabel(c.geo_town))}">${escapeHtml(townLabel(c.geo_town))}</a>`
      : escapeHtml(c.town || c.city || "—");

    return `
      <tr>
        <td class="rank">${i + 1}</td>
        <td>${customerLink(c.customer_id, c.name)}</td>
        ${showTown ? `<td>${town}</td>` : ""}
        ${showCounty ? `<td>${escapeHtml(c.county || "—")}</td>` : ""}
        <td class="gal">${formatNumber(c.gallons)}</td>
        <td class="num">${formatNumber(c.pickups)}</td>
        ${showDates ? `<td>${formatDate(c.first_qualifying_pickup || c.first)}</td>` : ""}
        ${showDates ? `<td>${formatDate(c.last_qualifying_pickup || c.last)}</td>` : ""}
        <td>${statusBadge(c.is_active)}</td>
      </tr>`;
  }).join("");

  return `
    <div class="table-wrap">
      <table class="data-table">
        <thead><tr>${head}</tr></thead>
        <tbody>${body}</tbody>
      </table>
    </div>`;
}
