/*
 * Shared code for the shadow operations site (ops-*.html), loaded after
 * dashboard-utils.js and route-utils.js.
 *
 * The shadow site replays the source site's routing workflow on a COPY of its
 * data. Not signed in, the copy starts from jamaal_routes.json and lives in
 * this browser's storage, and "Reset" starts over from the latest snapshot.
 * Signed in as a team member, the copy is the shared database (ops-db.js),
 * which Sarge and Jim both edit. Nothing here ever reaches the source site.
 */

const OPS_STORAGE_KEY = "bbb-ops-shadow-v1";

// The installable app (Sarge, 2026-11-30): sw.js keeps the pages and their files on the phone,
// so they open with no signal and show a merge on the next open. Https or localhost only.
if (typeof navigator !== "undefined" && navigator.serviceWorker && typeof window !== "undefined" && window.isSecureContext) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("sw.js").catch(err => console.warn("Service worker not registered:", err));
  });
}

// Header nav (Sarge, 2026-11-20: header C; Calendar joined the bar 2026-11-25; order My Route,
// Assign, Calendar since 2026-11-30). Under 1200px: logo, My Route, Assign Routes and Calendar always, equally spaced, then search and a menu
// holding the rest. From 1200px every link is in one row, with a search box at the
// end. The dashboard pages keep their own nav.
const OPS_NAV = [
  { key: "myroute", label: "My Route", href: "ops-myroute.html", always: true },
  { key: "assign", label: "Assign Routes", short: "Assign", href: "ops-assign.html", always: true },
  { key: "calendar", label: "Calendar", href: "ops-calendar.html", always: true },
  { key: "outgoing", label: "Outgoing", href: "ops-outgoing.html", group: "Ops" },
  { key: "time", label: "Time Clock", short: "Clock", href: "ops-time.html", group: "Ops" },
  { key: "inactive", label: "Inactive", href: "ops-inactive.html", group: "Ops" },
  { key: "dashboard", label: "Dashboard", href: "index.html", group: "Analytics" },
  { key: "projections", label: "Projections", href: "projections.html", group: "Analytics" },
  { key: "history", label: "Historical Totals", group: "Analytics", children: [
    { label: "Regions", href: "region.html" },
    { label: "Years", href: "year.html" },
    { label: "Customers", href: "customers.html" },
  ] },
  { key: "schmootz", label: "Schmutz", href: "schmootz.html", group: "Analytics" },
  { key: "about", label: "About", href: "about.html", group: "Analytics" },
];

// Any page a view can have as a tab: the menu's own, and Customers, which the menu keeps under Historical.
const OPS_NAV_BY_KEY = new Map([...OPS_NAV, { key: "customers", label: "Customers", href: "customers.html", icon: "customers.html" }]
  .map(i => [i.key, i]));

const OPS_SEARCH_ICON = `<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"
  stroke-linecap="round" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5"></circle><path d="M15.5 15.5 21 21"></path></svg>`;
const OPS_MENU_ICON = `<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"
  stroke-linecap="round" aria-hidden="true"><path d="M4 6h16M4 12h16M4 18h16"></path></svg>`;

/**
 * The signed-in person's role on this device: 'admin', 'office', 'manager' or 'driver'.
 * site-gate.js and ops-db.js keep it (bbb-gate-role); before either has, the device's copy of
 * the shared rows says it; unknown is 'office'. Read when the header draws, so nobody sees the
 * full menu flash.
 */
function opsDeviceRole() {
  try {
    const kept = window.localStorage.getItem("bbb-gate-role");
    if (kept) return kept;
    const cache = JSON.parse(window.localStorage.getItem("bbb-ops-shared-cache-v1") || "null");
    return (cache && cache.person && cache.person.role) || "office";
  } catch (err) { return "office"; }
}

/**
 * What each role sees (Sarge and Jim, 2026-12-15): a gradual rollout, so the drivers and SJ
 * start with the pages they use every day and no projected gallons per stop. A later rollout (projections
 * on the stop lines, Historicals, ...) is a change to this list, not to the pages.
 *   tabs         the header's links, in order
 *   more         More's tiles (and, from 1200px, the rest of the links in the row); null: no More
 *   projections  projected gallons per stop on the Ops pages (stop lines, Assign's and search's bars, Stats).
 *                My Route's route totals and truck % show in every view (Sarge, 2026-12-23)
 *   stats        the customer page's "Stats" fold: "full", "actuals" (averages and region, nothing
 *                projected) or null
 *   pages        the only pages this role may open (null: all); any other sends it to My Route.
 *                site-gate.js keeps the same lists (GATE_PAGES), checked by tests/ops_test.js.
 *                Search lists only the role's tabs, not every page it may open.
 *   maps         "apple" or "google": where Maps and a customer's address open (opsMapsUrl)
 *   calls        My Route's "Call ▾", in order: names in office_phones ("Towing" is LaRoche Towing).
 *                The person signed in is left out of their own (opsOfficeMine), so Madelyn, on
 *                Patrick's role, has Patrick on hers (Sarge, 2026-12-30)
 * Jim, 2026-12-22: SJ (manager) sees what he sees, a stop's projected gallons only on the Projections
 * page. Patrick is 'driver', Greg 'driver_basic': since 2026-12-29 (Sarge, Jim) the same tabs and pages,
 * two roles only for their Call lists. The Dashboard links on to regions, years and towns, so those
 * open too, but no menu or search lists them (Sarge).
 *   routes       "go": My Route's list is bars that open the active route, with nothing to change
 *                (opsRoutesGoOnly); left out: each route unfolds to its stops, crew and ⋯ menu
 *   days         the [28] beside a stop, days past its pickup point: true, or the names in that role who
 *                see it (Sarge, 2026-12-30: himself and Jim only, so not Erin, who shares Jim's role).
 *                Left out: nobody. The Projections page keeps its own column for whoever opens it
 *   emptyRoutes  true: My Route also lists the routes with no stops (Sarge and Jim only, 2026-12-29)
 */
const OPS_DRIVER_PAGES = ["ops-myroute.html", "ops-outgoing.html", "ops-time.html", "ops-customer.html", "search-frame.html", "index.html", "region.html", "year.html", "town.html"];
const OPS_VIEWS = {
  admin:   { tabs: ["myroute", "assign", "calendar"], emptyRoutes: true, days: true, projections: true, stats: "full", accountLinks: true, pages: null,
             maps: "google", calls: ["SJ", "Jim", "Patrick", "Greg"],
             more: ["outgoing", "time", "inactive", "dashboard", "projections", "history", "schmootz", "about"] },
  // Jim's order (2026-12-14): his tabs, and More's tiles; Erin sees the same.
  office:  { tabs: ["assign", "myroute", "calendar", "projections"], emptyRoutes: true, days: ["Jim"], projections: true, stats: "full", accountLinks: true, pages: null,
             maps: "google", calls: ["SJ", "Jim", "Patrick", "Greg", "Towing"],
             more: ["outgoing", "time", "dashboard", "history", "inactive", "schmootz", "about"] },
  manager: { tabs: ["assign", "myroute", "calendar", "projections"], projections: false, stats: "actuals", accountLinks: true, pages: null,
             maps: "apple", calls: ["Jim", "Patrick", "Greg", "Towing"],
             more: ["outgoing", "time", "dashboard", "history", "inactive", "schmootz", "about"] },
  driver:  { tabs: ["myroute", "outgoing", "time", "dashboard"], routes: "go", projections: false, stats: null, accountLinks: false, pages: OPS_DRIVER_PAGES,
             maps: "google", calls: ["SJ", "Jim", "Patrick", "Greg", "Towing"], more: null },
  driver_basic: { tabs: ["myroute", "outgoing", "time", "dashboard"], routes: "go", projections: false, stats: null, accountLinks: false, pages: OPS_DRIVER_PAGES,
             maps: "google", calls: ["SJ", "Jim", "Patrick", "Towing"], more: null },
};

/**
 * "View as" (Sarge, 2026-12-15): Sarge and Jim see SJ's, Patrick's or Greg's view on their own login,
 * to try it before anyone else does. Kept on the device (bbb-view-as) until Exit; honoured only
 * for an admin or office login. Saves made meanwhile are real saves.
 */
const OPS_VIEW_AS_KEY = "bbb-view-as";
const OPS_PREVIEWS = { manager: "SJ", driver: "Patrick", driver_basic: "Greg" };
function opsPreviewRole(real = opsDeviceRole()) {
  if (real !== "admin" && real !== "office") return null;
  try {
    const as = window.localStorage.getItem(OPS_VIEW_AS_KEY);
    return as && OPS_PREVIEWS[as] ? as : null;
  } catch (err) { return null; }
}

/** The role whose view this device shows: a preview, else the person's own. */
function opsViewRole() {
  const real = opsDeviceRole();
  return opsPreviewRole(real) || real;
}

/** That role's view; an unknown role gets the office's. */
function opsView(role = opsViewRole()) {
  return OPS_VIEWS[role] || OPS_VIEWS.office;
}

/** Whether a stop's projected gallons show on the Ops pages in this view (My Route's route totals always do). */
function opsShowProjections() {
  return opsView().projections;
}

/** Whether the [days] beside a stop show: Sarge and Jim only (Sarge, 2026-12-30). By name inside a shared role; a name not known yet shows none. */
function opsShowDays() {
  const days = opsView().days;
  if (!Array.isArray(days)) return !!days;
  const person = typeof opsDb !== "undefined" && opsDb && opsDb.person;
  return !!person && days.includes(person.name);
}

/** Whether My Route's list only opens the active route (the drivers): no crew pickers, ⋯, dragging or removing (Sarge, 2026-12-29). */
function opsRoutesGoOnly() {
  return opsView().routes === "go";
}

/** Whether My Route lists the routes with no stops: Sarge and Jim only (Sarge, 2026-12-29). */
function opsShowEmptyRoutes() {
  return !!opsView().emptyRoutes;
}

/** Whether this view shows a customer's linked accounts ("Earlier account", "Now on"): the back office only (Sarge, 2026-12-15). */
function opsShowAccountLinks() {
  return !!opsView().accountLinks;
}

/** Whether this view may open a page (a file name like "ops-assign.html", or a link to one). */
function opsPageAllowed(href, role = opsViewRole()) {
  const pages = opsView(role).pages;
  if (!pages) return true;
  const file = String(href || "").split(/[?#]/)[0].split("/").pop() || "index.html";
  return pages.includes(file);
}

/** Whether search lists a page: any for a view with every page, else only the view's own tabs. */
function opsPageSearchable(href, role = opsViewRole()) {
  const view = opsView(role);
  if (!view.pages) return true;
  const file = String(href || "").split(/[?#]/)[0].split("/").pop() || "index.html";
  return view.tabs.some(k => OPS_NAV_BY_KEY.get(k).href === file);
}

/** Directions to an address or "lat,lon", in the view's own maps app (Jim, 2026-12-22). */
function opsMapsUrl(dest, role = opsViewRole()) {
  if (!dest) return null;
  const to = encodeURIComponent(dest);
  return opsView(role).maps === "apple" ? `https://maps.apple.com/?daddr=${to}&dirflg=d`
    : `https://www.google.com/maps/dir/?api=1&destination=${to}`;
}

/** The view's call list, in its order, from the numbers in office_phones; a name with no number is left out. */
function opsCallList(phones, role = opsViewRole()) {
  return opsView(role).calls.map(name => phones.find(p => p.name === name)).filter(Boolean);
}

/** Start or end a preview, then reload so every figure on the page follows it. */
function opsSetPreview(role) {
  try {
    if (role && OPS_PREVIEWS[role]) window.localStorage.setItem(OPS_VIEW_AS_KEY, role);
    else window.localStorage.removeItem(OPS_VIEW_AS_KEY);
  } catch (err) { return; }
  window.location.href = opsPageAllowed(window.location.pathname, role ? role : opsDeviceRole())
    ? window.location.href.split("#")[0] : "ops-myroute.html";
}

let opsNavDrawn = null;   // { current, role } of the header on this page

/** The role checked online differs from the one the header was drawn for: draw it again. */
function opsNavSyncRole(role) {
  if (!opsNavDrawn || !role || typeof document === "undefined") return;
  const view = opsPreviewRole(role) || role;
  if (view === opsNavDrawn.role) return;
  const el = document.getElementById("nav");
  if (el && el.querySelector(".ops-hdr")) el.innerHTML = opsNavHtml(opsNavDrawn.current, view);
}

/* ── The bottom tab bar (Sarge and Jim, 2026-12-15) ──
 * Under 1200px every role's tabs sit in a bar at the foot of the page, icons over words; the header
 * keeps the logo and a search box. Admin and office get More as the bar's last tab: the rest of the
 * menu as tiles, three across, in a card just above the bar (no dropdown inside it, so nothing moves
 * under a finger); More is blue while a page from it is open. From 1200px the header carries every
 * link, as before. The dashboard pages draw the same bar, dark (dash-search.js keeps a copy of these
 * lists and icons; tests/ops_test.js fails when they differ). */
const OPS_TAB_ICONS = {
  myroute: '<path d="M6 21V9a3 3 0 0 1 3-3h6a3 3 0 0 1 3 3v2"/><circle cx="6" cy="21" r="0.6"/><path d="M18 21s-3.5-3.2-3.5-5.6a3.5 3.5 0 0 1 7 0C21.5 17.8 18 21 18 21z"/>',
  assign: '<path d="M4 6h11M4 12h11M4 18h7M18 13v8M14 17h8"/>',
  calendar: '<rect x="3.5" y="5" width="17" height="15.5" rx="2"/><path d="M3.5 10h17M8 3v4M16 3v4"/>',
  outgoing: '<path d="M2.5 16.5V7h11v9.5M13.5 10h4.2l3.3 3.4v3.1"/><circle cx="6.5" cy="17.5" r="1.9"/><circle cx="17" cy="17.5" r="1.9"/>',
  time: '<circle cx="12" cy="13" r="8"/><path d="M12 8.5V13l3 2M9.5 2.5h5"/>',
  projections: '<path d="M3 17l6-6 4 4 8-8M15 7h6v6"/>',
  inactive: '<rect x="3" y="4" width="18" height="5" rx="1"/><path d="M5 9v10a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V9M10 13h4"/>',
  dashboard: '<rect x="3.5" y="3.5" width="7" height="7" rx="1"/><rect x="13.5" y="3.5" width="7" height="7" rx="1"/><rect x="3.5" y="13.5" width="7" height="7" rx="1"/><rect x="13.5" y="13.5" width="7" height="7" rx="1"/>',
  "region.html": '<path d="M12 21s-6-5.4-6-10.2a6 6 0 0 1 12 0C18 15.6 12 21 12 21z"/><circle cx="12" cy="10.5" r="2.2"/>',
  "year.html": '<path d="M5 20V12M10 20V6M15 20v-9M20 20V9M3 20h18"/>',
  "customers.html": '<circle cx="9" cy="8" r="3.2"/><path d="M3 20c0-3.3 2.7-5.5 6-5.5s6 2.2 6 5.5"/><circle cx="17" cy="9" r="2.6"/><path d="M16 14.6c2.8.2 5 2.2 5 5.4"/>',
  schmootz: '<path d="M12 3s6 6.6 6 11a6 6 0 0 1-12 0c0-4.4 6-11 6-11z"/>',
  about: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5v.5"/>',
  viewas: '<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
};
function opsTabIcon(key) {
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"
    stroke-linejoin="round" aria-hidden="true">${OPS_TAB_ICONS[key] || ""}</svg>`;
}

/** More's tiles: each page one tap (Historical's three as tiles of their own), then View as. */
function opsMoreHtml(keys, current, viewAs) {
  const byKey = new Map(OPS_NAV.map(i => [i.key, i]));
  const tiles = keys.map(k => byKey.get(k)).filter(Boolean)
    .flatMap(i => i.children ? i.children.map(c => ({ label: c.label, href: c.href, icon: c.href })) : [{ ...i, icon: i.key }]);
  return `<div class="ops-more-grid">${tiles.map(t => `<a class="ops-more-tile${t.key && t.key === current ? " active" : ""}"
    href="${t.href}"${t.key && t.key === current ? ' aria-current="page"' : ""}>${opsTabIcon(t.icon)}<span>${escapeHtml(t.label)}</span></a>`).join("")}</div>${
    viewAs.length ? `<div class="ops-more-views"><span class="ops-more-views-label">View as</span>${viewAs.map(([r, name]) => `<button type="button"
    class="ops-more-viewas" data-ops-view-as="${r}" aria-label="View as ${escapeHtml(name)}">${opsTabIcon("viewas")}<span>${escapeHtml(name)}</span></button>`).join("")}</div>` : ""}`;
}

/** How much of the window's foot the tab bar covers (0 when it is not shown: a computer, or typing). */
function opsBottomBarHeight() {
  const bar = typeof document !== "undefined" && document.querySelector(".ops-tabbar");
  if (!bar || document.documentElement.classList.contains("ops-typing")) return 0;
  return bar.getBoundingClientRect().height || 0;
}

/**
 * The header, by role (OPS_VIEWS): the role's tabs (the bottom bar on a phone) and search; the
 * office, admin and SJ also get More with every other link; "View as" is the office's and
 * admin's (Sarge, 2026-12-15). The drivers get no More, so the site does not overwhelm them. While previewing, a
 * one-line strip under the header says whose view it is, with Exit.
 */
function opsNavHtml(current, role = opsViewRole()) {
  opsNavDrawn = { current, role };
  const view = opsView(role);
  if (typeof document !== "undefined" && document.documentElement) document.documentElement.classList.add("ops-tabbar-on");
  opsClockMark();
  const real = opsDeviceRole();
  const preview = opsPreviewRole(real) === role ? role : null;
  const canPreview = !preview && (real === "admin" || real === "office") && !!view.more;
  const on = key => (key === current ? ' aria-current="page"' : "");
  const cls = (base, key) => `${base}${key === current ? " active" : ""}`;
  const tabItems = view.tabs.map(k => OPS_NAV_BY_KEY.get(k)).filter(Boolean);
  const tabs = tabItems.map(i =>
    `<a href="${i.href}" class="${cls("ops-hdr-tab", i.key)}"${on(i.key)}>${i.short
      ? `<span class="ops-hdr-long">${escapeHtml(i.label)}</span><span class="ops-hdr-short">${escapeHtml(i.short)}</span>`
      : escapeHtml(i.label)}</a>`).join("");
  const viewAs = Object.entries(OPS_PREVIEWS);
  // The rest, inline from 1200px, in OPS_NAV's order: Ops links, a hairline, the analytics, View as.
  const rest = view.more ? OPS_NAV.filter(i => !view.tabs.includes(i.key)) : [];
  const wide = rest.map((i, k, all) => {
    const sep = k > 0 && all[k - 1].group !== i.group ? `<span class="ops-hdr-sep" aria-hidden="true"></span>` : "";
    if (i.children) {
      return `${sep}<span class="dropdown"><a class="ops-hdr-link dropdown-toggle" href="#" role="button"
        data-bs-toggle="dropdown" aria-expanded="false">${escapeHtml(i.label)}</a>
        <ul class="dropdown-menu">${i.children.map(c =>
          `<li><a class="dropdown-item" href="${c.href}">${escapeHtml(c.label)}</a></li>`).join("")}</ul></span>`;
    }
    return `${sep}<a href="${i.href}" class="${cls("ops-hdr-link", i.key)}"${on(i.key)}>${escapeHtml(i.label)}</a>`;
  }).join("") + (canPreview ? `<span class="ops-hdr-sep" aria-hidden="true"></span><span class="dropdown"><a
      class="ops-hdr-link dropdown-toggle" href="#" role="button" data-bs-toggle="dropdown" aria-expanded="false">View as</a>
      <ul class="dropdown-menu dropdown-menu-end">${viewAs.map(([r, name]) =>
        `<li><button type="button" class="dropdown-item" data-ops-view-as="${r}">${escapeHtml(name)}</button></li>`).join("")}</ul></span>` : "");
  // The bar: the role's tabs, then More (blue while one of its pages is open).
  const moreOn = !!view.more && view.more.includes(current);
  const tabbar = `<div class="ops-tabbar${tabItems.length + (view.more ? 1 : 0) >= 5 ? " ops-tabbar-5" : ""}">${tabItems.map(i =>
    `<a href="${i.href}" class="${cls("ops-tab", i.key)}"${on(i.key)}>${opsTabIcon(i.icon || i.key)}<span>${escapeHtml(i.short || i.label)}</span></a>`).join("")}${view.more
    ? `<button type="button" class="ops-tab ops-tab-more${moreOn ? " active" : ""}" data-ops-menu aria-expanded="false"
      aria-controls="ops-menu">${OPS_MENU_ICON}<span>More</span></button>` : ""}</div>`;
  return `
  <nav class="ops-hdr${view.more ? "" : " ops-hdr-driver"}" aria-label="Main">
    <div class="ops-hdr-bar">
      <a class="ops-hdr-home" href="ops-myroute.html?all" aria-label="My Route, all routes"><img class="ops-hdr-logo"
        src="logo-hdr.png" width="210" height="150" alt="Black Bear Biodiesel" onerror="this.style.visibility='hidden'"></a>
      ${tabs}
      <button type="button" class="ops-hdr-searchbox" data-ops-search-open>${OPS_SEARCH_ICON}<span>Search</span></button>
      ${view.more ? `<span class="ops-hdr-wide">${wide}</span>` : ""}
      <span class="ops-hdr-gap"></span>
      <span class="ops-hdr-btns">
        <button type="button" class="ops-hdr-btn ops-hdr-search" data-ops-search-open aria-label="Search">
          ${OPS_SEARCH_ICON}<span class="ops-hdr-search-text">Search</span></button>
      </span>
    </div>
    ${view.more ? `<div class="ops-more" id="ops-menu" hidden>${opsMoreHtml(view.more, current, canPreview ? viewAs : [])}</div>` : ""}
    ${preview ? `<div class="ops-preview" role="status"><span class="ops-preview-text">Viewing as
      <b>${escapeHtml(OPS_PREVIEWS[preview])}</b> · saves are real</span>
      <button type="button" class="ops-preview-exit" data-ops-view-as="">Exit</button></div>` : ""}
    ${tabbar}
  </nav>`;
}

/**
 * The green dot on the Clock tab while this person is on the clock (Sarge, 2026-12-29), so a
 * forgotten punch out shows on every page. Read from their own shifts as the Time Clock page last
 * kept them on this device (OPS_TIME_KEY, ops-db.js): no signal needed.
 */
function opsClockMark() {
  if (typeof document === "undefined" || !document.documentElement || !document.documentElement.classList.toggle) return;
  let on = false;
  try {
    on = JSON.parse(window.localStorage.getItem("bbb-ops-rows-time-v1") || "{}").rows.some(e => !e.stop_at && !e.removed_at);
  } catch (err) { /* none kept */ }
  document.documentElement.classList.toggle("ops-on-clock", on);
}
if (typeof window !== "undefined" && window.addEventListener) window.addEventListener("pageshow", opsClockMark);

const OPS_TYPING_FIELDS = 'textarea, [contenteditable="true"], input:not([type="checkbox"]):not([type="radio"]):not([type="button"])' +
  ':not([type="submit"]):not([type="reset"]):not([type="range"]):not([type="file"]):not([type="color"]):not([type="hidden"])';

function opsMenuShow(open) {
  const menu = document.getElementById("ops-menu");
  const btn = document.querySelector("[data-ops-menu]");
  if (!menu || !btn) return;
  menu.hidden = !open;
  btn.setAttribute("aria-expanded", String(open));
  btn.classList.toggle("ops-hdr-open", open);
}

if (typeof document !== "undefined" && document.addEventListener) {
  document.addEventListener("click", e => {
    if (!e.target.closest) return;
    if (e.target.closest("[data-ops-menu]")) {
      opsMenuShow(document.getElementById("ops-menu").hidden);
      return;
    }
    const as = e.target.closest("[data-ops-view-as]");
    if (as) { opsSetPreview(as.getAttribute("data-ops-view-as")); return; }
    if (!e.target.closest("#ops-menu")) opsMenuShow(false);
    if (e.target.closest("[data-ops-search-open]") && typeof opsSearchOpen === "function") opsSearchOpen();
  });
  document.addEventListener("keydown", e => { if (e.key === "Escape") opsMenuShow(false); });
  // Typing on a phone: the keyboard covers the foot of the screen, so the tab bar steps aside
  // (html.ops-typing) instead of floating over the field, and the bars it lifted come down.
  const typing = el => !!(el && el.matches && el.matches(OPS_TYPING_FIELDS));
  const coarse = () => !!(window.matchMedia && window.matchMedia("(pointer: coarse)").matches);
  document.addEventListener("focusin", e => {
    if (typing(e.target) && coarse()) { opsMenuShow(false); document.documentElement.classList.add("ops-typing"); }
  });
  document.addEventListener("focusout", () => setTimeout(() => {
    if (!typing(document.activeElement)) document.documentElement.classList.remove("ops-typing");
  }, 0));
}

/* ── Drawing without glitches (Rendering rules, CLAUDE.md) ── */

/**
 * Focus a box without the browser's own scroll. A plain focus() scrolls the page to the box, and
 * for a box in a sticky or fixed bar iPhone Safari aims at where the bar would sit in the page,
 * so the screen dashed up and back ("+ New Route…", 2026-12-01). Scrolls only when the box is
 * really off screen, and never for one in a bar that is always on screen.
 */
function opsFocus(el, { select = false } = {}) {
  if (!el) return;
  el.focus({ preventScroll: true });
  if (select && el.select) el.select();
  for (let p = el; p && p !== document.body; p = p.parentElement) {
    const pos = getComputedStyle(p).position;
    if (pos === "sticky" || pos === "fixed") return;
  }
  const r = el.getBoundingClientRect();
  const h = window.visualViewport ? window.visualViewport.height : window.innerHeight;
  if (r.top < 0) window.scrollBy(0, r.top - 12);
  else if (r.bottom > h) window.scrollBy(0, r.bottom - h + 12);
}

/**
 * A search box whose matches list below it, opened on a phone (Sarge, 2026-12-10: "+ Add stop" near the
 * bottom of the screen had the keyboard cover the box). Why it happened: the box is focused without
 * scrolling (opsFocus), and at that moment the keyboard is not up yet, so the box looked visible;
 * then the keyboard rose over it, and over the matches below it. Near the end of a short page there
 * was also nothing left to scroll by.
 *
 * So, each time the visible height changes while the box is focused (the keyboard rises in steps; its
 * suggestion bar comes and goes), the page moves up JUST enough that the box and ~3 matches sit above
 * the keys: never more, never down, and a box already high enough moves not at all (Sarge: putting it
 * at the very top was too much of a lurch). Where the page ends too soon to move that far, only the
 * missing pixels are added under it (body padding), and they go when the box closes. The matches
 * run on down the page as before, never in a box of their own. A person's own scrolling is left
 * alone. `getBox` finds the box afresh, since a redraw replaces it. The added room goes when the box
 * is gone, or once focus has left it (keyboard's Done) for 600 ms with no finger down: never at once,
 * or a tap on a match (which takes the focus first on Android) could see the page shift before its click.
 */
const OPS_KB_MATCHES = 170;   // ~3 matches under the box (one can take two lines)
let opsKbBox = null, opsKbPad = 0;
function opsKeyboardLift(getBox) {
  if (typeof window === "undefined" || !document.documentElement) return;
  const vv = window.visualViewport;
  const fit = (need = OPS_KB_MATCHES) => {
    const box = opsKbBox && opsKbBox();
    if (!box || !box.isConnected) { opsKeyboardDone(); return; }
    if (document.activeElement !== box) return;
    const over = () => {
      const top = vv ? vv.offsetTop : 0, h = vv ? vv.height : window.innerHeight;
      const r = box.getBoundingClientRect();
      // Up by what the box + 3 matches overhang the keyboard, but the box never past the top.
      return Math.min(r.bottom + need - (top + h), r.top - (top + 10));
    };
    let dy = over();
    if (dy <= 2) return;
    window.scrollBy(0, dy);
    dy = over();
    if (dy > 2) {   // the page ended: add only what is missing
      opsKbPad += Math.ceil(dy);
      document.body.style.paddingBottom = `${opsKbPad}px`;
      window.scrollBy(0, dy);
    }
  };
  const first = !opsKbBox;
  opsKbBox = getBox;
  if (!opsKeyboardLift.watching) {
    opsKeyboardLift.watching = true;
    let down = false, timer = null;
    document.addEventListener("pointerdown", () => { down = true; }, true);
    document.addEventListener("pointerup", () => { down = false; }, true);
    document.addEventListener("pointercancel", () => { down = false; }, true);
    const check = () => {
      timer = null;
      const box = opsKbBox && opsKbBox();
      if (!box) return;
      if (down) { timer = setTimeout(check, 300); return; }
      if (document.activeElement !== box) opsKeyboardDone();
    };
    document.addEventListener("focusout", () => {
      if (!opsKbBox) return;
      clearTimeout(timer);
      timer = setTimeout(check, 600);
    }, true);
  }
  // Now, only enough to show the box itself: the rest waits for the keyboard, so the page moves once.
  fit(vv && vv.height < window.innerHeight - 100 ? OPS_KB_MATCHES : 10);
  if (first && vv) {
    let lastH = vv.height;
    opsKeyboardLift.onResize = () => {
      if (Math.abs(vv.height - lastH) <= 1) return;   // a pan, not the keyboard: leave it
      lastH = vv.height;
      fit();
    };
    vv.addEventListener("resize", opsKeyboardLift.onResize);
  }
}
/** The box is closed: the added room goes. */
function opsKeyboardDone() {
  if (typeof document === "undefined" || !document.documentElement) return;
  opsKbBox = null;
  if (opsKbPad && document.body) document.body.style.paddingBottom = "";
  opsKbPad = 0;
  if (opsKeyboardLift.onResize && window.visualViewport) window.visualViewport.removeEventListener("resize", opsKeyboardLift.onResize);
  opsKeyboardLift.onResize = null;
}

/** True while someone is typing in a box or (a page's opsGestureBusy) holding, dragging or swiping. */
function opsPageBusy() {
  const el = typeof document !== "undefined" && document.activeElement;
  if (el && el.matches && el.matches("input:not([type=checkbox]):not([type=radio]):not([type=button]), textarea, select")) return "typing";
  if (typeof opsGestureBusy === "function" && opsGestureBusy()) return "gesture";
  return "";
}

/**
 * Run a page's full redraw without losing what someone is doing: the box with the cursor gets
 * its focus and cursor back, and every box typed in but not yet saved (a stop's gallons, a theft's
 * note) keeps its text. A box is matched by its id AND the line it sits in (data-pick), so a
 * number never lands on another stop when the order changed. Use it for every redraw nobody
 * asked for: live updates, timers, photos arriving (Rendering rules, CLAUDE.md).
 */
function opsRedraw(draw) {
  if (typeof document === "undefined" || !document.querySelectorAll) return draw();
  // A field is known by its id, or by its form's first class and its name, and by the line it sits in.
  const key = el => {
    const line = el.closest("[data-pick]"), form = el.form || el.closest("form");
    const who = el.id ? `#${el.id}` : `${form ? (form.getAttribute("class") || "").split(" ")[0] : ""}:${el.name}`;
    return `${who}|${line ? line.dataset.pick : ""}`;
  };
  const fields = () => [...document.querySelectorAll("#page input, #page textarea, #page select")]
    .filter(el => (el.id || el.name) && el.type !== "button" && el.type !== "submit" && el.type !== "file");
  const changed = el => (el.type === "checkbox" || el.type === "radio") ? el.checked !== el.defaultChecked
    : el.nodeName === "SELECT" ? el.selectedIndex !== Math.max(0, [...el.options].findIndex(o => o.defaultSelected))
    : el.value !== el.defaultValue;
  const state = el => (el.type === "checkbox" || el.type === "radio") ? el.checked : el.value;
  const act = document.activeElement;
  const had = act && act !== document.body && fields().includes(act)
    ? { key: key(act), start: act.selectionStart, end: act.selectionEnd } : null;
  const kept = new Map();
  fields().forEach(el => { if (changed(el)) kept.set(key(el), state(el)); });
  draw();
  fields().forEach(el => {
    const k = key(el);
    if (!kept.has(k) || changed(el)) return;
    if (el.type === "checkbox" || el.type === "radio") el.checked = kept.get(k); else el.value = kept.get(k);
    // A kept choice shows its own parts (Theft's note box, an entry kind's help line), as a person's would.
    // Only inside a form, whose change handlers only show and hide (a page's own controls act on change).
    if ((el.nodeName === "SELECT" || el.type === "checkbox") && el.form) el.dispatchEvent(new Event("change", { bubbles: true }));
  });
  if (had && !act.isConnected) {
    const el = fields().find(x => key(x) === had.key);
    if (el) {
      el.focus({ preventScroll: true });
      try { el.setSelectionRange(had.start, had.end); } catch (err) { /* a number box has no cursor position */ }
    }
  }
}

/**
 * Draw `html` into `el` by changing only what differs, instead of replacing everything with
 * innerHTML. Elements that stay keep their identity: the box being typed in keeps its focus,
 * cursor and keyboard; a dropdown just used is not swapped under the finger. One element added or
 * removed in a run of siblings (the new route's name box) shifts the rest instead of redrawing them.
 */
function opsPatch(el, html) {
  const tpl = document.createElement("template");
  tpl.innerHTML = html;
  opsPatchChildren(el, tpl.content);
}

function opsPatchSame(a, b) {
  if (a.nodeType !== b.nodeType || a.nodeName !== b.nodeName) return false;
  if (a.nodeType !== 1) return true;
  // Same tag, id and first class: a state class added or dropped ("ops-picked") keeps the element.
  const first = x => (x.getAttribute("class") || "").trim().split(/\s+/)[0];
  return (a.id || "") === (b.id || "") && first(a) === first(b);
}

function opsPatchChildren(parent, next) {
  const want = [...next.childNodes];
  for (let i = 0; i < want.length; i++) {
    const n = want[i];
    let o = parent.childNodes[i];
    if (o && !opsPatchSame(o, n)) {
      // A few nodes put in or taken out (a line and its spacing) shift the rest instead of redrawing them.
      const ahead = k => o.nodeType === 1 && want[i + k] && opsPatchSame(o, want[i + k]);
      const gone = k => n.nodeType === 1 && parent.childNodes[i + k] && opsPatchSame(parent.childNodes[i + k], n);
      const put = [1, 2, 3, 4].find(ahead), took = [1, 2, 3, 4].find(gone);
      if (put && (!took || put <= took)) { parent.insertBefore(n, o); continue; }
      if (took) { for (let k = 0; k < took; k++) parent.removeChild(parent.childNodes[i]); o = parent.childNodes[i]; }
      else { parent.replaceChild(n, o); continue; }
    }
    if (!o) { parent.appendChild(n); continue; }
    if (o.nodeType !== 1) { if (o.nodeValue !== n.nodeValue) o.nodeValue = n.nodeValue; continue; }
    [...o.attributes].forEach(a => { if (!n.hasAttribute(a.name)) o.removeAttribute(a.name); });
    [...n.attributes].forEach(a => { if (o.getAttribute(a.name) !== a.value) o.setAttribute(a.name, a.value); });
    opsPatchChildren(o, n);
    // What a form control shows is its state, not its attributes: set it, except in the box being typed in.
    if (o !== document.activeElement) {
      if (o.nodeName === "INPUT" && (o.type === "checkbox" || o.type === "radio")) o.checked = n.hasAttribute("checked");
      else if (o.nodeName === "INPUT" || o.nodeName === "TEXTAREA") {
        const v = o.nodeName === "TEXTAREA" ? n.textContent : (n.getAttribute("value") || "");
        if (o.value !== v) o.value = v;
      }
    }
    if (o.nodeName === "SELECT") {
      const pick = n.querySelector("option[selected]") || n.querySelector("option");
      if (pick && o.value !== pick.value) o.value = pick.value;
    }
  }
  while (parent.childNodes.length > want.length) parent.removeChild(parent.lastChild);
}

/* ── A tap that opens a page shows at once (Rendering rules, CLAUDE.md) ──
 * Sarge, 2026-12-17: a search row opened its customer with no sign of the tap, then a long wait.
 * iPhone keeps the old page up until the new one has drawn, so the tap must answer itself: the
 * pressed row turns grey and STAYS grey until the page leaves (pagehide), or until the tap turns
 * out to open nothing (opsPressClear), a scroll takes the finger (pointercancel), or a Back
 * returns here (pageshow). 70 ms before the grey, so a scroll that begins on a row never flashes
 * it; a quicker tap greys it on the lift. Add a new kind of row to OPS_PRESS, or mark it
 * data-press; its CSS gets an .ops-pressed look (tests/rendering_rules_test.js checks the list).
 */
const OPS_PRESS = ".ops-s-row[data-s-row], .ops-s-link, [data-press]";
const OPS_PRESS_SKIP = "button, input, select, textarea, label";
let opsPressed = null;
function opsPressClear() {
  if (opsPressed) opsPressed.el.classList.remove("ops-pressed");
  if (opsPressed && opsPressed.timer) clearTimeout(opsPressed.timer);
  opsPressed = null;
}
if (typeof document !== "undefined" && document.addEventListener) {
  document.addEventListener("pointerdown", e => {
    opsPressClear();
    const t = e.target;
    if (!t || !t.closest || e.button > 0) return;
    const el = t.closest(OPS_PRESS);
    if (!el) return;
    const skip = t.closest(OPS_PRESS_SKIP);
    if (skip && el.contains(skip) && skip !== el) return;   // the row's own + or Call: not the row
    const press = { el, timer: null };
    press.timer = setTimeout(() => { press.timer = null; el.classList.add("ops-pressed"); }, 70);
    opsPressed = press;
  }, true);
  document.addEventListener("pointerup", () => {
    if (!opsPressed || !opsPressed.timer) return;
    clearTimeout(opsPressed.timer);
    opsPressed.timer = null;
    opsPressed.el.classList.add("ops-pressed");
  }, true);
  document.addEventListener("pointercancel", opsPressClear, true);
  // The tap is the start of the wait: the next page's ?debug log measures from it.
  document.addEventListener("click", () => {
    if (!opsPressed) return;
    try { window.sessionStorage.setItem("bbb-tap-at", String(Date.now())); } catch (err) { /* storage blocked */ }
  }, true);
  window.addEventListener("pagehide", opsPressClear);
  window.addEventListener("pageshow", opsPressClear);
}

/** In the ?debug log: how far into the page load a stage came, and how long after the tap that opened it. */
function opsPageMark(stage) {
  if (typeof opsLog !== "function" || typeof performance === "undefined") return;
  let tap = NaN;
  try { tap = Number(window.sessionStorage.getItem("bbb-tap-at")); } catch (err) { /* storage blocked */ }
  const since = Number.isFinite(tap) && tap > 0 && Date.now() - tap < 30000 ? `, ${Date.now() - tap} ms after the tap` : "";
  opsLog(`${stage}: ${Math.round(performance.now())} ms into the page${since}`);
}

/* ── Data ───────────────────────────────────────────────── */

/**
 * The two data files every Ops page reads. With `instant` (My Route, Assign) and copies kept by
 * the app's worker, the kept ones at once; GitHub's are fetched behind them and, when they
 * differ, replace them in the same object and the page redraws (opsDbFilesChanged).
 */
const OPS_DATA_FILES = ["oil_projections.json", "jamaal_routes.json"];
async function loadOpsData({ instant = false } = {}) {
  if (typeof opsPrefetchRows === "function") opsPrefetchRows();   // ops-db.js: the database at the same time
  const net = Promise.all(OPS_DATA_FILES.map(f =>
    fetch(`${f}?v=${Date.now()}`).then(resp => {
      if (!resp.ok) throw new Error(`Could not load ${f} (HTTP ${resp.status})`);
      return resp.text();
    })));
  const kept = instant ? await opsKeptFiles(OPS_DATA_FILES) : null;
  if (!kept) return opsBuildData(await net);
  const data = opsBuildData(kept);
  net.then(texts => {
    if (texts.every((t, i) => t === kept[i])) return;
    Object.assign(data, opsBuildData(texts));
    if (typeof opsDbFilesChanged === "function") opsDbFilesChanged(data.snap, data.index);
  }).catch(() => { /* the kept copies stand */ });
  return data;
}

function opsBuildData([projectionsText, snapText]) {
  const projections = JSON.parse(projectionsText);
  const snap = JSON.parse(snapText);
  const index = buildIndex(projections.customers || []);
  index.asOf = projections.as_of || null;   // a status marked since then shows before the nightly says it
  return { projections, snap, index };
}

/**
 * A page's other data files, as texts handed to `apply` (ops-instant, 2026-11-30). With `instant`
 * and every file kept by the app's worker: the kept copies at once, GitHub's behind, and when one
 * differs `apply` runs again and the page redraws (opsDbRedraw). A name ending in "?" is optional:
 * "" when it cannot be had.
 */
async function opsLoadFiles(files, apply, { instant = false } = {}) {
  const names = files.map(f => f.replace(/\?$/, ""));
  const v = Date.now();
  const net = Promise.all(files.map((f, i) => fetch(`${names[i]}?v=${v}`).then(r => {
    if (r.ok) return r.text();
    if (f.endsWith("?")) return "";
    throw new Error(`Could not load ${names[i]} (HTTP ${r.status})`);
  }, err => { if (f.endsWith("?")) return ""; throw err; })));
  const kept = instant ? await opsKeptFiles(names) : null;
  if (!kept) { apply(await net); return; }
  apply(kept);
  net.then(texts => {
    if (texts.every((t, i) => t === kept[i])) return;
    apply(texts);
    if (typeof opsDbRedraw === "function") opsDbRedraw();
  }).catch(() => { /* the kept copies stand */ });
}

/** ops_pickups.json as oil_collections.json's records: { customer_id, name, date, gallons }. */
function opsPickupRecords(ops) {
  const name = new Map((ops.customers || []).map(c => [c.customer_id, c.name]));
  const out = [];
  Object.entries(ops.pickups || {}).forEach(([id, flat]) => {
    const cid = Number(id);
    for (let i = 0; i < flat.length; i += 2) out.push({ customer_id: cid, name: name.get(cid) ?? "", date: flat[i], gallons: flat[i + 1] });
  });
  return out;
}

/** The app worker's kept copies of these files (sw.js keeps each under its bare path), or null. */
async function opsKeptFiles(files) {
  try {
    if (typeof caches === "undefined" || !navigator.serviceWorker || !navigator.serviceWorker.controller) return null;
    const texts = await Promise.all(files.map(f =>
      caches.match(new URL(f, window.location.href).href.split("?")[0]).then(r => (r ? r.text() : null))));
    return texts.every(t => t !== null) ? texts : null;
  } catch (err) { return null; }
}

/**
 * Our own names for source-site routes, whatever the source site calls them (Jim, 2026-11-30:
 * route 4 is "MamaBear" in its Assign dropdown and "Stowe/Wtbry/MRV" on Today's Routes; MRV
 * becomes a route of its own, made on the site). The source site's names stay as aliases, so
 * search still finds them. supabase_sync.py ROUTE_NAMES is the same list, for the database.
 *
 * Every route is named after a region since 2026-12-20 (Jim: the Assign route options are the
 * region filter's, plus Drop tote, Pickup tote and + Add Route). Each source-site route took the
 * region its stops fell in from 18 Oct to 19 Dec 2026 (Sarge picked from that history): Cent VT 2
 * (14) was mostly Central, Central Vt (2) Route 2 East/Route 5, Southwest (11) South; Southeast (12),
 * used once, became Central South. Route 7 (10) and Falcor (1) keep their names; MRV and Route 15
 * are routes made on the site. A name only: the 7am refresh still loads Jamaal's stops by id.
 */
const OPS_ROUTE_NAMES = { 2: "Route 2 East/Route 5", 3: "North-Northeast", 4: "Stowe/Waterbury", 5: "Northwest",
  6: "Outer Burlington", 7: "Burlington/South Burlington", 9: "Pickup tote", 11: "South", 12: "Central South",
  14: "Central", 15: "Drop tote" };

// Who can drive a route (Sarge, 2026-12-07), in the Driver… dropdown's order. route_drivers keeps the
// name as text, so a new driver is one more name here; a saved name not listed still shows.
const OPS_DRIVERS = ["Patrick", "SJ", "Jim", "Greg", "Madelyn"];

/**
 * The route dropdowns' order: the Assign Routes region filter's (ASSIGN_REGION_ORDER, Jim,
 * 2026-12-20), then Drop tote, Pickup tote and Swap tote (made on the site; Sarge, 2026-12-29). Central, Stowe/Waterbury, MRV, Route 15, Route 2
 * East/Route 5, Burlington/South Burlington, Outer Burlington, Northwest, Route 7, Central South,
 * South, North-Northeast, Falcor. A number is a source-site route id; a name is a route made on
 * the site (its id is random), matched by name, so a renamed one drops to the end. A route not
 * listed (one made later) goes at the end.
 */
const OPS_ROUTE_ORDER = [14, 4, "MRV", "Route 15", 2, 7, 6, 5, 10, 12, 11, 3, 1, 15, 9, "Swap tote"];

/**
 * Source-site routes left out of the route dropdowns (Jim, 2026-12-20): no region of their own,
 * and no stop on either from 18 Oct to 19 Dec 2026. HOT LIST (8), E. Rt. 9/NH (13). Hidden only
 * while empty: if the 7am refresh loads Jamaal's stops onto one, it shows, so they are never lost.
 */
const OPS_ROUTE_HIDDEN = [8, 13];

/** A route's place in OPS_ROUTE_ORDER, or the end. */
function opsRouteRank(r) {
  const byId = OPS_ROUTE_ORDER.indexOf(r.route_id);
  if (byId >= 0) return byId;
  const name = String(r.name || "").trim().toLowerCase();
  const byName = OPS_ROUTE_ORDER.findIndex(x => typeof x === "string" && x.toLowerCase() === name);
  return byName >= 0 ? byName : OPS_ROUTE_ORDER.length;
}

/**
 * Every route id once, in the Assign dropdown's order, named as Today's Routes
 * names it where it has stops (the two pages disagree: route 4 is "MamaBear"
 * in the dropdown and "Stowe/Wtbry/MRV" on Today's Routes), or as
 * OPS_ROUTE_NAMES names it. With the shadow copy, the routes made in it
 * ("New Route…") follow, under their own names.
 */
function opsRouteList(snap, store = null) {
  const todays = new Map((snap.routes || []).map(r => [r.route_id, r.name]));
  const seen = new Map();
  (snap.route_names || []).forEach(r => {
    if (seen.has(r.route_id)) {
      seen.get(r.route_id).aliases.push(r.name);
      return;
    }
    seen.set(r.route_id, { route_id: r.route_id, name: todays.get(r.route_id) || r.name,
      aliases: todays.has(r.route_id) && todays.get(r.route_id) !== r.name ? [r.name] : [] });
  });
  // A route with stops but missing from the dropdown still shows.
  (snap.routes || []).forEach(r => {
    if (!seen.has(r.route_id)) seen.set(r.route_id, { route_id: r.route_id, name: r.name, aliases: [] });
  });
  // A name given on the site (routes.site_name, the ⋯ menu's Rename) beats OPS_ROUTE_NAMES,
  // which beats the source site's.
  const siteNames = (store && store.routeNames) || {};
  seen.forEach(r => {
    const ours = siteNames[r.route_id] || OPS_ROUTE_NAMES[r.route_id];
    if (!ours || r.name === ours) return;
    r.aliases = [r.name, ...r.aliases.filter(a => a !== r.name && a !== ours)];
    r.name = ours;
  });
  ((store && store.newRoutes) || []).forEach(r =>
    seen.set(r.route_id, { route_id: r.route_id, name: r.name, aliases: [], shadow: true }));
  // OPS_ROUTE_HIDDEN: out while empty, in the snapshot and in this copy.
  const stopsOn = id => (snap.routes || []).some(r => r.route_id === id && (r.stops || []).length)
    || ((store && store.routes && store.routes[id]) || []).length > 0;
  OPS_ROUTE_HIDDEN.forEach(id => { if (seen.has(id) && !stopsOn(id)) seen.delete(id); });
  // OPS_ROUTE_ORDER; the rest keep the dropdown's order, after it (a stable sort).
  return [...seen.values()].map((r, k) => ({ r, k, rank: opsRouteRank(r) }))
    .sort((a, b) => a.rank - b.rank || a.k - b.k).map(x => x.r);
}

/* ── The shadow copy ────────────────────────────────────── */

function freshStore(snap) {
  const routes = {};
  (snap.routes || []).forEach(r => {
    routes[r.route_id] = r.stops.map(s => ({
      assignment_id: s.assignment_id, customer_id: s.customer_id, name: s.name,
      capacity: s.capacity, must_get: s.must_get,
    }));
  });
  return { v: 1, base: snap.scraped_at, nextId: -1, routes, added: [], collections: [],
    outgoing: [], tanks: [], oilLeft: [], trucks: {}, drivers: {}, my: null, newRoutes: [], routeNames: {}, replaced: {}, tasks: [] };
}

function loadStore(snap) {
  try {
    const saved = JSON.parse(window.localStorage.getItem(OPS_STORAGE_KEY) || "null");
    if (saved && saved.v === 1 && saved.routes) return { outgoing: [], tanks: [], newRoutes: [], routeNames: {}, oilLeft: [], replaced: {}, tasks: [], drivers: {}, ...saved };
  } catch (err) { /* blocked storage: work in memory */ }
  return freshStore(snap);
}

function saveStore(store) {
  // Signed in (ops-db.js): the change goes to the shared database instead.
  if (typeof opsDbSave === "function" && opsDbSave(store)) return;
  try { window.localStorage.setItem(OPS_STORAGE_KEY, JSON.stringify(store)); } catch (err) { /* ignore */ }
}

/** Stops on a route in the shadow copy (an empty list for a route with none). */
function storeStops(store, routeId) {
  return store.routes[routeId] || [];
}

/**
 * Put customers on a route, as the source site's Assign button does. A
 * customer already on that route is skipped, unless its stop there is finished for today: assigning it
 * again is for the next visit, so it goes on afresh, at the end. Returns how many were added.
 * `on_at` is when a stop went on the route (route_stops.updated_at): stopFinished compares it.
 */
function assignToRoute(store, routeId, customers, mustGet) {
  const stops = storeStops(store, routeId).slice();
  const on_at = new Date().toISOString();
  let added = 0;
  customers.forEach(c => {
    const k = stops.findIndex(s => s.customer_id === c.customer_id);
    if (k >= 0) {
      if (!stopFinished(store, routeId, c.customer_id)) return;
      const again = stops.splice(k, 1)[0];
      stops.push({ ...again, must_get: !!mustGet, on_at });
      added++;
      return;
    }
    stops.push({ on_at, assignment_id: store.nextId--, customer_id: c.customer_id, name: c.name,
      capacity: c.capacity ?? null, must_get: !!mustGet });
    added++;
  });
  store.routes[routeId] = stops;
  return added;
}

/** Route names each customer is on in the shadow copy. */
function storeRoutesByCustomer(store, routeList, byId) {
  return routesByCustomer({ routes: routeList.map(r =>
    ({ name: r.name, stops: storeStops(store, r.route_id) })) }, byId);
}

/**
 * A new customer added in the shadow copy; negative ids never clash with the
 * site's. The source site's Add Customer fields, less zip code and
 * Periodicity (worked out from pickups, never typed). The phone
 * stays in this browser's storage: it never reaches the repo or the site.
 * `shared_with` is the customer id whose barrel this one shares;
 * `collected_with` the town whose run picks it up (as on the customer page).
 */
function addShadowCustomer(store, fields) {
  const id = store.nextId--;
  const text = k => String(fields[k] || "").trim();
  const c = { customer_id: id, name: text("name"), address: text("address"), city: text("city"),
    capacity: Number(fields.capacity) || null, periodicity: null,
    phone: text("phone"), notes: text("notes"), shared_with: Number(fields.shared_with) || null,
    collected_with: text("collected_with") || null,
    added: todayIso() };   // Vermont's day, not UTC's (review 2026-12-16)
  store.added.push(c);
  return c;
}

/* ── Taking over from: a place under a new owner gets its own account ── */

/**
 * The new customer `newId` takes over from `old` ({ customer_id, name, capacity }):
 * the old account is marked replaced (inactive for good: the nightly never turns
 * it back on) and the new one takes its place on every route. Returns what
 * undoTakeOver needs. The old account's pickups stay its own history.
 */
function takeOverCustomer(store, old, newC) {
  store.replaced = { ...(store.replaced || {}), [old.customer_id]: newC.customer_id };
  const swapped = [];
  Object.entries(store.routes || {}).forEach(([routeId, stops]) => {
    const i = stops.findIndex(s => s.customer_id === old.customer_id);
    if (i < 0) return;
    const prev = stops[i];
    swapped.push({ routeId, i, stop: prev });
    if (stops.some(s => s.customer_id === newC.customer_id)) stops.splice(i, 1);
    else stops[i] = { ...prev, assignment_id: -Math.abs(newC.customer_id) - i,
      customer_id: newC.customer_id, name: newC.name, capacity: newC.capacity ?? prev.capacity };
  });
  return { old, newId: newC.customer_id, swapped };
}

/** Undo a takeover straight after Add: the old account back, the new one gone. */
function undoTakeOver(store, t) {
  const replaced = { ...(store.replaced || {}) };
  delete replaced[t.old.customer_id];
  store.replaced = replaced;
  t.swapped.slice().reverse().forEach(({ routeId, i, stop }) => {
    const stops = (store.routes[routeId] = (store.routes[routeId] || []).filter(s => s.customer_id !== t.newId));
    if (!stops.some(s => s.customer_id === stop.customer_id)) stops.splice(Math.min(i, stops.length), 0, stop);
  });
  store.added = store.added.filter(c => c.customer_id !== t.newId);
}

/** True when a customer has been taken over by a new account (hidden from lists). */
function isReplaced(store, id) {
  return !!(store && store.replaced && store.replaced[id]);
}

/* ─────────────────────────────────────────────
 * Add Customer's Town pick-list
 * ───────────────────────────────────────────── */

/**
 * Vermont's official towns, exactly as vermont_towns.geojson names them
 * (TOWNNAMEMC): the names the map, the regions and the analytics match on.
 * tests/ops_test.js asserts this list equals the GeoJSON's.
 */
const VT_TOWNS = [
  "Addison", "Albany", "Alburgh", "Andover", "Arlington", "Athens", "Averill", "Avery's Gore",
  "Bakersfield", "Baltimore", "Barnard", "Barnet", "Barre City", "Barre Town", "Barton",
  "Belvidere", "Bennington", "Benson", "Berkshire", "Berlin", "Bethel", "Bloomfield", "Bolton",
  "Bradford", "Braintree", "Brandon", "Brattleboro", "Bridgewater", "Bridport", "Brighton",
  "Bristol", "Brookfield", "Brookline", "Brownington", "Brunswick", "Buels Gore", "Burke",
  "Burlington", "Cabot", "Calais", "Cambridge", "Canaan", "Castleton", "Cavendish", "Charleston",
  "Charlotte", "Chelsea", "Chester", "Chittenden", "Clarendon", "Colchester", "Concord", "Corinth",
  "Cornwall", "Coventry", "Craftsbury", "Danby", "Danville", "Derby", "Dorset", "Dover",
  "Dummerston", "Duxbury", "East Haven", "East Montpelier", "Eden", "Elmore", "Enosburgh", "Essex",
  "Essex Junction", "Fair Haven", "Fairfax", "Fairfield", "Fairlee", "Fayston", "Ferdinand",
  "Ferrisburgh", "Fletcher", "Franklin", "Georgia", "Glastenbury", "Glover", "Goshen", "Grafton",
  "Granby", "Grand Isle", "Granville", "Greensboro", "Groton", "Guildhall", "Guilford", "Halifax",
  "Hancock", "Hardwick", "Hartford", "Hartland", "Highgate", "Hinesburg", "Holland", "Hubbardton",
  "Huntington", "Hyde Park", "Ira", "Irasburg", "Isle La Motte", "Jamaica", "Jay", "Jericho",
  "Johnson", "Killington", "Kirby", "Landgrove", "Leicester", "Lemington", "Lewis", "Lincoln",
  "Londonderry", "Lowell", "Ludlow", "Lunenburg", "Lyndon", "Maidstone", "Manchester", "Marlboro",
  "Marshfield", "Mendon", "Middlebury", "Middlesex", "Middletown Springs", "Milton", "Monkton",
  "Montgomery", "Montpelier", "Moretown", "Morgan", "Morristown", "Mount Holly", "Mount Tabor",
  "New Haven", "Newark", "Newbury", "Newfane", "Newport City", "Newport Town", "North Hero",
  "Northfield", "Norton", "Norwich", "Orange", "Orwell", "Panton", "Pawlet", "Peacham", "Peru",
  "Pittsfield", "Pittsford", "Plainfield", "Plymouth", "Pomfret", "Poultney", "Pownal", "Proctor",
  "Putney", "Randolph", "Reading", "Readsboro", "Richford", "Richmond", "Ripton", "Rochester",
  "Rockingham", "Roxbury", "Royalton", "Rupert", "Rutland City", "Rutland Town", "Ryegate",
  "Saint Albans City", "Saint Albans Town", "Saint George", "Saint Johnsbury", "Salisbury",
  "Sandgate", "Searsburg", "Shaftsbury", "Sharon", "Sheffield", "Shelburne", "Sheldon", "Shoreham",
  "Shrewsbury", "Somerset", "South Burlington", "South Hero", "Springfield", "Stamford",
  "Stannard", "Starksboro", "Stockbridge", "Stowe", "Strafford", "Stratton", "Sudbury",
  "Sunderland", "Sutton", "Swanton", "Thetford", "Tinmouth", "Topsham", "Townshend", "Troy",
  "Tunbridge", "Underhill", "Vergennes", "Vernon", "Vershire", "Victory", "Waitsfield", "Walden",
  "Wallingford", "Waltham", "Wardsboro", "Warner's Grant", "Warren", "Warren's Gore", "Washington",
  "Waterbury", "Waterford", "Waterville", "Weathersfield", "Wells", "West Fairlee", "West Haven",
  "West Rutland", "West Windsor", "Westfield", "Westford", "Westminster", "Westmore", "Weston",
  "Weybridge", "Wheelock", "Whiting", "Whitingham", "Williamstown", "Williston", "Wilmington",
  "Windham", "Windsor", "Winhall", "Winooski", "Wolcott", "Woodbury", "Woodford", "Woodstock",
  "Worcester"
];

/** Out-of-state places customers have been in, as "Place, ST". Any other "Place, ST" is accepted too. */
const OUT_OF_STATE_TOWNS = [
  "Berlin, NH", "Claremont, NH", "Dalton, NH", "Hanover, NH", "Lancaster, NH",
  "Northumberland, NH", "West Lebanon, NH", "Plattsburgh, NY", "Pawtucket, RI",
];

/**
 * Villages, mailing names and old spellings people type, and the official
 * town each lies in. Mirrors the village part of GEO_TOWN_NAME_MAP in
 * oil_scraper.py, plus a few common ones with no customer yet.
 */
const TOWN_ALIASES = {
  "Hinesburgh": "Hinesburg", "Betlin": "Berlin", "Enosburg": "Enosburgh",
  "Enosburg Falls": "Enosburgh", "Enosburgh Falls": "Enosburgh", "Alburg": "Alburgh",
  "Lunenberg": "Lunenburg", "Montgomery Center": "Montgomery", "Craftsbury Common": "Craftsbury",
  "Jericho Center": "Jericho", "Eden Mills": "Eden", "Randolph Center": "Randolph",
  "South Pomfret": "Pomfret", "South Royalton": "Royalton", "Manchester Center": "Manchester",
  "Bolton Valley": "Bolton", "West Dover": "Dover", "Quechee": "Hartford",
  "White River Junction": "Hartford", "WRJ": "Hartford", "Wilder": "Hartford",
  "Morrisville": "Morristown", "West Glover": "Glover", "Jeffersonville": "Cambridge",
  "North Troy": "Troy", "Island Pond": "Brighton", "Wells River": "Newbury",
  "Lyndonville": "Lyndon", "Orleans": "Barton", "East Burke": "Burke",
  "Jacksonville": "Whitingham", "Lower Waterford": "Waterford", "Bellows Falls": "Rockingham",
  "Gilman": "Lunenburg", "Perkinsville": "Weathersfield", "Belmont": "Mount Holly",
  "East Barre": "Barre Town", "Graniteville": "Barre Town", "South Barre": "Barre Town",
  "S. Barre": "Barre Town", "Websterville": "Barre Town", "Underhill Flats": "Underhill",
  "Underhill Center": "Underhill", "Essex Center": "Essex", "Stowe Village": "Stowe",
  "Waterbury Center": "Waterbury", "Proctorsville": "Cavendish", "Saxtons River": "Rockingham",
  "North Bennington": "Bennington", "East Arlington": "Arlington", "Bomoseen": "Castleton",
  "Center Rutland": "West Rutland", "Hyde Park Village": "Hyde Park", "Jonesville": "Richmond",
};

/**
 * "Barre" is accepted as it is (Sarge, 2026-11-02): it lists as one town
 * everywhere (townLabel), and the scraper files a bare "Barre" under Barre
 * City on the map, as it does the source site's. Barre City and Barre Town
 * are still accepted when someone knows which.
 */
const ONE_NAME_TOWNS = ["Barre"];

/** The Town suggestions: official towns, with Barre offered as one name. */
const TOWN_CHOICES = [...ONE_NAME_TOWNS, ...VT_TOWNS.filter(t => !/^Barre (City|Town)$/.test(t))]
  .sort((a, b) => a.localeCompare(b));

/**
 * Town suggestions drawn by the page (Sarge, 2026-11-12), in place of the
 * browser's <datalist>: Chrome drew that popup in the Mac's dark mode, white
 * text on a light list, whatever the page declared. Any input with
 * data-town-suggest gets it: typed letters match the start of a town first,
 * then anywhere in it; tap or Enter picks one (an input and a change event
 * follow, as typing would); Escape or leaving the field closes it.
 */
const TOWN_SUGGEST_MAX = 8;
const townSuggest = { input: null, box: null, items: [], active: -1 };

function townSuggestMatches(text) {
  const q = String(text || "").trim().toLowerCase();
  if (!q) return [];
  const all = [...TOWN_CHOICES, ...(typeof OUT_OF_STATE_TOWNS !== "undefined" ? OUT_OF_STATE_TOWNS : [])];
  const starts = all.filter(t => t.toLowerCase().startsWith(q));
  const inside = all.filter(t => !t.toLowerCase().startsWith(q) && t.toLowerCase().includes(q));
  return [...starts, ...inside].slice(0, TOWN_SUGGEST_MAX);
}

function townSuggestClose() {
  if (townSuggest.box) townSuggest.box.remove();
  Object.assign(townSuggest, { input: null, box: null, items: [], active: -1 });
}

function townSuggestDraw(input) {
  const items = townSuggestMatches(input.value);
  if (!items.length || (items.length === 1 && items[0] === input.value.trim())) { townSuggestClose(); return; }
  if (!townSuggest.box || townSuggest.input !== input) {
    townSuggestClose();
    const box = document.createElement("div");
    box.className = "ops-suggest";
    box.setAttribute("role", "listbox");
    box.addEventListener("pointerdown", e => e.preventDefault());   // keep the field focused
    box.addEventListener("click", e => {
      const el = e.target.closest("[data-suggest]");
      if (el) townSuggestPick(Number(el.dataset.suggest));
    });
    document.body.appendChild(box);
    Object.assign(townSuggest, { input, box });
  }
  townSuggest.items = items;
  townSuggest.active = -1;
  townSuggest.box.innerHTML = items.map((t, k) =>
    `<div class="ops-suggest-item" role="option" data-suggest="${k}">${escapeHtml(t)}</div>`).join("");
  const r = input.getBoundingClientRect();
  Object.assign(townSuggest.box.style, { left: `${r.left + window.scrollX}px`, top: `${r.bottom + window.scrollY + 2}px`,
    width: `${r.width}px` });
}

function townSuggestPick(k) {
  const input = townSuggest.input;
  const town = townSuggest.items[k];
  if (!input || town === undefined) return;
  input.value = town;
  townSuggestClose();
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

// Wired once per page; the test harness loads this file without a document.
if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
  document.addEventListener("input", e => {
    if (e.target.matches && e.target.matches("input[data-town-suggest]") && e.isTrusted) townSuggestDraw(e.target);
  });
  document.addEventListener("keydown", e => {
    if (!townSuggest.box || e.target !== townSuggest.input) return;
    const n = townSuggest.items.length;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const was = townSuggest.active;
      townSuggest.active = e.key === "ArrowDown" ? (was + 1) % n : (was <= 0 ? n - 1 : was - 1);
      [...townSuggest.box.children].forEach((el, k) => el.classList.toggle("ops-suggest-on", k === townSuggest.active));
    } else if (e.key === "Enter" && townSuggest.active >= 0) {
      e.preventDefault();
      townSuggestPick(townSuggest.active);
    } else if (e.key === "Escape") {
      townSuggestClose();
    }
  });
  document.addEventListener("focusout", e => { if (e.target === townSuggest.input) townSuggestClose(); });
  window.addEventListener("resize", townSuggestClose);
}

/** Names that are two towns on the map; the person adding has to say which. */
const SPLIT_TOWNS = {
  "newport": ["Newport City", "Newport Town"],
  "rutland": ["Rutland City", "Rutland Town"],
  "saint albans": ["Saint Albans City", "Saint Albans Town"],
};

/**
 * What a person typed in Town, as the official name to save, or why not:
 * { town, note? } or { error }. Case and spacing are forgiven, "St." reads as
 * "Saint", a village resolves to its town (with a note saying so), and
 * "Place, ST" outside Vermont is kept as an out-of-state place.
 */
function resolveTownInput(text) {
  const raw = String(text || "").trim().replace(/\s+/g, " ");
  if (!raw) return { error: "Pick the customer's town." };
  const out = raw.match(/^(.+?),\s*([A-Za-z]{2})$/);
  if (out && out[2].toUpperCase() !== "VT") {
    const place = out[1].replace(/\b\w/g, ch => ch.toUpperCase());
    return { town: `${place}, ${out[2].toUpperCase()}` };
  }
  const name = (out ? out[1] : raw).replace(/^st\.?\s+/i, "Saint ");
  const key = name.toLowerCase();
  const town = [...ONE_NAME_TOWNS, ...VT_TOWNS].find(t => t.toLowerCase() === key);
  if (town) return { town };
  const alias = Object.keys(TOWN_ALIASES).find(a => a.toLowerCase() === key)
    || Object.keys(TOWN_ALIASES).find(a => a.toLowerCase() === raw.toLowerCase());
  if (alias) return { town: TOWN_ALIASES[alias], note: `Saved as ${TOWN_ALIASES[alias]}, the official town for ${alias}.` };
  if (SPLIT_TOWNS[key]) {
    const [a, b] = SPLIT_TOWNS[key];
    return { error: `${raw} is two towns on the map: pick ${a} or ${b}.` };
  }
  return { error: `"${raw}" is not a Vermont town. Pick one from the list (a village goes under its town), or write "Town, NH" for out of state.` };
}

/**
 * The geographic region of a town, by the scraper's own rules (oil_projections.json's
 * town_regions, from REGION_TOWNS): "Central South" for Woodstock, the catch-all for a town in no
 * region, "" with no town or a file from before the export. "Hanover, NH" is listed bare; a name
 * that is a Vermont town too ("Berlin, NH") is only ever matched whole.
 */
function opsTownRegion(projections, town) {
  const map = projections && projections.town_regions;
  const name = String(town || "").trim();
  if (!map || !name) return "";
  const bare = name.replace(/, [A-Z]{2}$/, "");
  const order = projections.region_order || [];
  return map[name] || (bare !== name && !VT_TOWNS.includes(bare) && map[bare]) || order[order.length - 1] || "";
}

/**
 * A customer's regions on the Ops pages. Its projection row lists them; a customer with no row
 * yet (no pickup: added today) is placed by its town, so it is never in no region (Sarge,
 * 2026-12-29, the Barn at Peacefield). A region or themes set on the customer page (`db`, its
 * database row) count at once, without waiting for the rebuild.
 */
function opsRegionsOf(projections, row, db, town) {
  const themes = ["Ski Slopes", "Summer Snack Stops"];
  const combined = ["South/Ski Combined", "Winter/Summer Combined"];
  const listed = row && row.regions && row.regions.length ? row.regions
    : [opsTownRegion(projections, town)].filter(Boolean);
  const isGeo = r => !themes.includes(r) && !combined.includes(r);
  const geo = db && db.site_region ? [db.site_region] : listed.filter(isGeo);
  const th = db && db.site_themes ? themes.filter(t => db.site_themes.includes(t)) : listed.filter(r => themes.includes(r));
  return [...geo, ...th,
    ...(geo.some(r => r === "South" || r === "Southern Ski Slopes") ? [combined[0]] : []),
    ...(th.length ? [combined[1]] : [])];
}

/** A route made in the shadow copy (Assign Routes' "New Route…"); its id is negative. */
function createRoute(store, name = "New route") {
  const id = store.nextId--;
  store.newRoutes = [...(store.newRoutes || []), { route_id: id, name }];
  store.routes[id] = [];
  return id;
}

/**
 * Rename a route. One made on the site keeps its name in newRoutes (a blank name keeps the old
 * one); a source-site route's goes in routeNames (routes.site_name), and a blank name or the
 * source site's own takes it back to the source site's (Sarge, 2026-12-01).
 */
function renameRoute(store, routeId, name, sourceName = null) {
  const text = String(name || "").trim();
  const r = (store.newRoutes || []).find(x => x.route_id === routeId);
  if (r) { if (text) r.name = text; return; }
  store.routeNames = { ...(store.routeNames || {}) };
  if (!text || text === sourceName) delete store.routeNames[routeId];
  else store.routeNames[routeId] = text;
}

/**
 * Clear route: every stop off it at once (Sarge, 2026-12-01: Jim starts a route from scratch
 * once it is done). Pickups already entered are not touched. Returns the stops, for Undo.
 */
function clearRoute(store, routeId) {
  const was = storeStops(store, routeId).slice();
  store.routes[routeId] = [];
  return was;
}

/**
 * Remove route: only a route made on the site (a source-site route comes back each morning).
 * Its stops come off with it; in the database the route is only hidden (routes.removed_at).
 * Returns what Undo needs, or null.
 */
function removeRoute(store, routeId) {
  const route = (store.newRoutes || []).find(x => x.route_id === routeId);
  if (!route) return null;
  const stops = clearRoute(store, routeId);
  store.newRoutes = store.newRoutes.filter(x => x.route_id !== routeId);
  if (store.my && Number(store.my.routeId) === routeId) store.my = null;
  return { route, stops };
}

/** Undo for removeRoute: the route back (restored: the database clears removed_at) with its stops. */
function restoreRoute(store, undo) {
  if (!undo) return;
  if (!(store.newRoutes || []).some(x => x.route_id === undo.route.route_id)) {
    store.newRoutes = [...(store.newRoutes || []), { ...undo.route, restored: true }];
  }
  store.routes[undo.route.route_id] = undo.stops;
}

/** True when the page is on the shared database (ops-db.js, signed in as a team member). */
function opsShared() {
  return typeof opsDb !== "undefined" && !!(opsDb && opsDb.person);
}

/** Where a change is kept, for the pages' messages. */
function opsWhere() {
  return opsShared() ? "saved for the team" : "this browser only";
}

function todayIso() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** The yellow strip on every shadow page, with the Reset button. */
function shadowBannerHtml(store, snap) {
  const shared = typeof opsDbBannerHtml === "function" ? opsDbBannerHtml() : null;
  if (shared) return shared;
  const changed = store.base !== snap.scraped_at;
  // One line, so it costs a phone screen as little as possible.
  return `<div class="ops-shadow px-3 py-1 d-flex align-items-center gap-2">
    <span class="flex-grow-1"><strong>Shadow copy</strong> · changes stay on this device${changed
      ? ` · <strong>newer routes available</strong>` : ""}</span>
    <button type="button" class="btn btn-sm btn-outline-dark py-0" data-ops-reset
      title="Start again from the source site's routes read ${escapeHtml(new Date(snap.scraped_at).toLocaleString())}">Reset</button>
  </div>`;
}

/** Wire the Reset button; `onReset` re-renders the page. */
function wireShadowReset(container, snap, onReset) {
  if (typeof opsWireSignIn === "function") opsWireSignIn(container);
  container.addEventListener("click", e => {
    if (!e.target.closest || !e.target.closest("[data-ops-reset]")) return;
    if (!window.confirm("Throw away every change in this browser and start again from the source site's routes?")) return;
    const store = freshStore(snap);
    saveStore(store);
    onReset(store);
  });
}

/**
 * Fill level for colour, as on the projections page: full at 100%, due from
 * the 75% pickup point, ok below; "held" for a customer with no projection.
 */
function fillLevel(row) {
  if (!row || row.pct_full === null || row.pct_full === undefined) return "held";
  return row.pct_full >= 100 ? "full" : row.pct_full >= 75 ? "due" : "ok";
}

/** A projection badge coloured by fill level, or "" when there is nothing to show. */
function projectionBadgeHtml(row) {
  const text = row && opsShowProjections() ? projectionBadgeText(row) : "";
  return text ? `<span class="ops-proj ops-fill-${fillLevel(row)}">${escapeHtml(text)}</span>` : "";
}

/**
 * How well a name matches a search, for ordering results: 0 when the name
 * starts with it, 1 when a word in the name does, 2 for any other match.
 */
function searchRank(query, name) {
  const n = (name || "").toLowerCase();
  if (!query) return 0;
  if (n.startsWith(query)) return 0;
  if (n.split(/[^a-z0-9]+/).some(w => w.startsWith(query))) return 1;
  return 2;
}

/**
 * The figures after a customer's name, as the source site's Today's Routes
 * puts "(capacity) [days]" there:
 *   (~87 gal / 300) [28]   projected gallons over capacity, coloured by % full,
 *                          then days past the pickup point (Sarge and Jim only: opsShowDays)
 *   (300) will-call        a customer with no projection: capacity, and why
 * `capacity` is the stop's own when the caller has one.
 */
function stopFiguresHtml(row, capacity) {
  const cap = capacity ?? (row && row.capacity) ?? null;
  const capText = cap === null ? "—" : formatNumber(cap);
  // A view without projections (OPS_VIEWS: SJ and the drivers, 2026-12-15; kept 2026-12-22): "(300)",
  // the capacity plain, nothing else (Jim: start them simple; no [days] since 2026-12-30).
  if (!opsShowProjections()) return `<span class="graytext">(${capText})</span>`;
  const est = stopEstimate(row);
  if (est.kind !== "projected") {
    return `<span class="graytext">(${capText})</span>` +
      (row ? `<span class="ops-fig-more"> <span class="ops-muted">${escapeHtml(row.status || row.section)}</span></span>` : "");
  }
  // A will-call / limited-data estimate carries its section in grey.
  const label = projectionLabel(row);
  return `<span class="ops-proj ops-fill-${fillLevel(row)}">(~${formatWhole(est.gal)} gal / ${capText})</span>` +
    daysBracketHtml(daysPast75(row)) +
    (label ? `<span class="ops-fig-more"> <span class="ops-muted">${escapeHtml(label)}</span></span>` : "");
}

/**
 * The [n] beside a stop: signed days from the 75% pickup point (Sarge, 2026-11-13), "[-31]" = 31
 * days still to reach 75%, "[12]" = 12 days past it. Until then it counted to a FULL barrel
 * (days_past_full), which ran far out for customers whose projection slows near capacity (the
 * Genny, 551: [-76] to full, [-31] to 75%). From the builder's own days_until_75; null without one.
 */
function daysPast75(row) {
  return row && row.days_until_75 !== null && row.days_until_75 !== undefined ? -row.days_until_75 : null;
}

/**
 * " [28]": days past 75% (daysPast75), shown capped at ±90 ("[90]", "[-90]"); nothing when there
 * is no figure, or the viewer is not Sarge or Jim (opsShowDays). Display only: the export, the ranking and every sort keep the real figure.
 */
const DAYS_SHOWN_CAP = 90;
function daysBracketHtml(days) {
  if (days === null || days === undefined || !opsShowDays()) return "";
  const shown = Math.max(-DAYS_SHOWN_CAP, Math.min(DAYS_SHOWN_CAP, Math.round(days)));
  return ` <span class="ops-days">[${shown}]</span>`;
}

/** One stop's projection, for a list line: "76 proj. gal · 77% full". */
function projectionBadgeText(row) {
  const est = stopEstimate(row);
  if (est.kind === "projected") {
    const label = projectionLabel(row);
    return `${formatWhole(est.gal)} proj. gal` + (row.pct_full !== null && row.pct_full !== undefined
      ? ` · ${Math.round(row.pct_full)}% full` : "") + (label ? ` · ${label}` : "");
  }
  if (est.kind === "typical") return row.status || row.section;
  return "";
}

/* ── Month calendars (Calendar and Outgoing) ────────────── */

function shiftMonth(ym, delta) {
  const [y, m] = ym.split("-").map(Number);
  const d = new Date(y, m - 1 + delta, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

function monthLabel(ym) {
  const [y, m] = ym.split("-").map(Number);
  return new Date(y, m - 1, 1).toLocaleDateString("default", { month: "long", year: "numeric" });
}

/**
 * The same day of the month `delta` months away, as the source site's buttons
 * step (09-18-26 | 11-18-26 around Oct 18). A day past the month's end becomes
 * its last day.
 */
function shiftAnchor(date, delta) {
  const [y, m, d] = date.split("-").map(Number);
  const target = new Date(y, m - 1 + delta, 1);
  const last = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
  return `${target.getFullYear()}-${String(target.getMonth() + 1).padStart(2, "0")}-` +
    `${String(Math.min(d, last)).padStart(2, "0")}`;
}

/** "2026-09-18" -> "09-18-26", the source site's button label. */
function anchorLabel(date) {
  return `${date.slice(5, 7)}-${date.slice(8, 10)}-${date.slice(2, 4)}`;
}

/** "YYYY-MM" months from `thisMonth` back to `firstMonth`, newest first. */
function monthsBack(thisMonth, firstMonth) {
  const out = [];
  for (let ym = thisMonth; firstMonth && ym >= firstMonth; ym = shiftMonth(ym, -1)) out.push(ym);
  return out;
}

/**
 * The month bar, centred: the earlier month's green button, the month picker, the later
 * month's button (Sarge, 2026-11-25: the picker between them). Pages handle [data-anchor]
 * clicks and #cal-month-pick changes.
 */
function calendarNavHtml(anchor, months) {
  const prev = shiftAnchor(anchor, -1), next = shiftAnchor(anchor, 1);
  const month = anchor.slice(0, 7);
  return `<div class="cal-nav mb-2">
      <button type="button" class="btn btn-success btn-lg" data-anchor="${prev}">${anchorLabel(prev)}</button>
      <select class="form-select w-auto cal-month-pick" id="cal-month-pick" aria-label="Month">
        ${months.map(ym => `<option value="${ym}"${ym === month ? " selected" : ""}>` +
          `${ym.slice(5, 7)}/${ym.slice(2, 4)}</option>`).join("")}
      </select>
      <button type="button" class="btn btn-success btn-lg" data-anchor="${next}">${anchorLabel(next)}</button>
    </div>`;
}

/**
 * A month grid in the source site's style. `cell(date)` returns
 * { clickable, html } for each day; a clickable day carries data-day.
 */
function calendarGridHtml(ym, selectedDay, cell) {
  const [y, m] = ym.split("-").map(Number);
  const days = new Date(y, m, 0).getDate();
  const lead = new Date(y, m - 1, 1).getDay();
  const prevDays = new Date(y, m - 1, 0).getDate();
  const cells = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map(n => `<div class="cal-name">${n}</div>`);
  for (let i = lead - 1; i >= 0; i--) cells.push(`<div class="cal-day cal-ignore">${prevDays - i}</div>`);
  for (let d = 1; d <= days; d++) {
    const date = `${ym}-${String(d).padStart(2, "0")}`;
    const c = cell(date);
    cells.push(`<div class="cal-day${date === selectedDay ? " cal-selected" : ""}${c.clickable ? " cal-has" : ""}"
        ${c.clickable ? `data-day="${date}" role="button" tabindex="0"` : ""}><span>${d}</span>${c.html}</div>`);
  }
  const tail = (7 - ((lead + days) % 7)) % 7;
  for (let i = 1; i <= tail; i++) cells.push(`<div class="cal-day cal-ignore">${i}</div>`);
  return `<div class="cal-days">${cells.join("")}</div>`;
}

/* ── Gallons entered in the shadow copy ─────────────────── */

/**
 * The stop a pickup belongs to, as { routeId, stop }, or null: the route being driven when the
 * customer is on it, else the one route they are on. Until 2026-12-30 only My Route counted, so a
 * pickup typed in search or on the customer page for any other route was saved with none, and the
 * Calendar split that route in two. A tote route (Drop, Pickup, Swap) counts only when it is the only
 * one; on two routes it is not guessed. db/schema.sql does the same for whatever arrives without one.
 */
function stopForPickup(store, customerId, first = store.my ? store.my.routeId : null) {
  const at = id => ({ routeId: Number(id), stop: storeStops(store, id).find(s => s.customer_id === customerId) });
  if (first !== null && first !== undefined && at(first).stop) return at(first);
  const on = Object.keys(store.routes || {}).map(at).filter(x => x.stop);
  const oil = on.filter(x => !toteRoute(store, x.routeId));
  const pool = oil.length ? oil : on;
  return pool.length === 1 ? pool[0] : null;
}

/**
 * Record today's collection for a customer, as the source site's Add
 * Collection does (it stamps the day of entry). Codes 0-3 are stored as typed.
 * The entry is tied to the customer's stop (stopForPickup), so the Calendar
 * groups it under its route. A second entry the same day replaces the first.
 * A sign-up call (2) keeps a route only when logged on the active route itself (`active`: My Route's own
 * Save; Sarge, 2026-12-30): there it finishes the stop; typed in search or on the customer page it is the
 * office's call, not a visit.
 */
function recordCollection(store, customer, gallons, { active = false } = {}) {
  const today = todayIso();
  const call = gallons === 2 && !active;
  const at = call ? null : stopForPickup(store, customer.customer_id);
  const prev = todaysCollection(store, customer.customer_id);
  clearTodaysEntry(store, customer.customer_id);
  // A re-save keeps the entry's id, so the shared database records an edit.
  // `at`: when it was first logged (the database's entered_at). Edit takes the entry off and the retype puts
  // it back, so a correction keeps the time: a newer one would finish a stop put on since for the next visit.
  const kept = entryTimes()[customer.customer_id];
  store.collections.push({ customer_id: customer.customer_id, name: customer.name, gallons, date: today,
    at: (prev && prev.at) || kept || new Date().toISOString(),
    route_id: at ? at.routeId : (prev && !call ? prev.route_id ?? null : null), assignment_id: at ? at.stop.assignment_id : null,
    ...(prev && prev.client_id ? { client_id: prev.client_id } : {}) });
}

/**
 * Today's entry for a customer (the stop's own: gallons, a code or a theft), or null. A barrel
 * drop saved beside it (`extra`) is not the stop's entry: see todaysDrop.
 */
function todaysCollection(store, customerId) {
  const today = todayIso();
  return store.collections.find(c => c.date === today && c.customer_id === customerId && !c.extra) || null;
}

/** Today's theft for a customer, or null: also when another phone's pickup the same day is listed first. */
function todaysTheft(store, customerId) {
  const today = todayIso();
  return store.collections.find(c => c.date === today && c.customer_id === customerId && !c.extra && c.theft) || null;
}

/** Which tote route this is ("pickup", "drop", "swap"), or null for an oil route. db/schema.sql tells them the same way. */
function toteRoute(store, routeId) {
  const id = Number(routeId);
  if (id === 9) return "pickup";
  if (id === 15) return "drop";
  return (store.newRoutes || []).some(r => r.route_id === id &&
    String(r.name).trim().toLowerCase() === SWAP_ROUTE.toLowerCase()) ? "swap" : null;
}

/**
 * Is this stop finished for today on this route? Then My Route's list of all routes leaves it out; the
 * active route still shows it, to see and edit (Sarge, 2026-12-30). On an oil route any entry of today's
 * finishes it, wherever it was typed (gallons, Empty, a theft, a code); Oil Left alone or a barrel drop
 * beside the stop does not, as in the active route. A sign-up call (2) finishes it only on the route it was logged on (recordCollection).
 * Only an entry made after the stop went on the route counts: one put on later is for the next visit. A tote route is another job at the same customer, so
 * an oil pickup made on another route does not finish it: Drop tote needs a barrel delivered, Swap tote
 * the old barrel's Replace closed, or the entry made on that route. The overnight job `done-stops-clear`
 * (db/schema.sql) takes the same stops off for good: change both together.
 */
function stopFinished(store, routeId, customerId) {
  const stop = storeStops(store, routeId).find(s => s.customer_id === customerId);
  // Without both times (a copy kept from before they were read) the entry counts.
  const since = e => (e && (!stop || !stop.on_at || !e.at || new Date(e.at) > new Date(stop.on_at)) ? e : null);
  const entry = since(todaysCollection(store, customerId)), c = entry && entry.gallons === 2 && !entry.theft
    && Number(entry.route_id) !== Number(routeId) ? null : entry;
  const drop = since(todaysDrop(store, customerId)), tote = toteRoute(store, routeId);
  if (!tote) return !!c;
  const here = !!c && Number(c.route_id) === Number(routeId);
  if (tote === "pickup") return here;
  if (tote === "swap") return !openReplace(store, customerId) && (here || !!drop);
  return here || !!drop || (!!c && c.gallons === 3);
}

/**
 * A route's stops with some of them put in a new order (`ids`, the ones a list shows). A stop not in
 * `ids` keeps its own place, so reordering what is left never moves or drops a finished stop.
 */
function reorderStops(stops, ids) {
  const at = new Map(stops.map(s => [s.customer_id, s]));
  const next = ids.filter(id => at.has(id)), moving = new Set(next);
  let k = 0;
  return stops.map(s => (moving.has(s.customer_id) ? at.get(next[k++]) : s));
}

/**
 * When today's entries taken off on this device were first logged: { customer id: time }, kept for the day
 * (a retype may come after a call, or after the phone reloaded the page).
 */
const ENTRY_TIMES_KEY = "bbb-ops-entry-times";
function entryTimes() {
  try {
    const kept = JSON.parse(window.localStorage.getItem(ENTRY_TIMES_KEY));
    return kept && kept.day === todayIso() ? kept.at : {};
  } catch (err) { return {}; }
}
function keepEntryTime(entry) {
  if (!entry.at || entry.extra || entry.date !== todayIso()) return;
  try {
    window.localStorage.setItem(ENTRY_TIMES_KEY, JSON.stringify({ day: todayIso(),
      at: { ...entryTimes(), [entry.customer_id]: entry.at } }));
  } catch (err) { /* the retype then takes its own time */ }
}

/** Remove today's own entry for a customer (Edit, Undo, a cancelled theft), keeping a barrel drop beside it. */
function clearTodaysEntry(store, customerId, keep = () => false) {
  const today = todayIso();
  const was = todaysCollection(store, customerId);
  if (was && !keep(was)) keepEntryTime(was);
  store.collections = store.collections.filter(c =>
    !(c.date === today && c.customer_id === customerId && !c.extra && !keep(c)));
}

/**
 * What a typed number saves (Sarge, 2026-11-14): 0 and 1 are both Empty (the 1 code, the empty
 * check that restarts the oil clock; a 0 is the source site's own entry and never a person's),
 * 2 a sign-up call, 3 a barrel delivery, 7 closing (CLOSING_QTY); anything else is gallons.
 */
function typedEntry(gallons) {
  return gallons === 0 ? 1 : gallons;
}

/** A new entry id. crypto.randomUUID is missing on an http LAN test page (ops-db.js's opsRandomId covers it). */
function newClientId() {
  if (typeof opsRandomId === "function") return opsRandomId();
  return crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

/* ── Barrel drops ───────────────────────────────────────── */

/**
 * Today's barrel drop at a customer, or null: a 3 (barrel delivery) saved with the Barrel drop
 * button or a ticked Barrel drop task. It sits beside the stop's own entry and never closes the
 * stop (Sarge, 2026-11-14); a 3 typed in the gallons box is the stop's entry instead.
 */
function todaysDrop(store, customerId) {
  const today = todayIso();
  return store.collections.find(c => c.date === today && c.customer_id === customerId && c.extra) || null;
}

/**
 * Record a barrel drop today (once: a second press or task returns the first). Returns the entry.
 * `swap`: the old barrel left with the truck (Barrel > Swapped); the same 3, in other words. Either
 * one closes an open Replace there and takes the stop off Swap tote, unless that is the route being
 * driven: there it stays for the day, and the database takes it off overnight (db/schema.sql).
 */
function recordDrop(store, customer, routeId = null, { swap = false, now = new Date() } = {}) {
  const had = todaysDrop(store, customer.customer_id);
  if (had) return had;
  const at = stopForPickup(store, customer.customer_id, routeId);
  const entry = { customer_id: customer.customer_id, name: customer.name, gallons: 3, date: todayIso(),
    at: now.toISOString(), extra: true, ...(swap ? { swap: true } : {}), route_id: at ? at.routeId : null,
    assignment_id: null, client_id: newClientId() };
  store.collections.push(entry);
  // Every open one: two phones that each flagged it before syncing leave two (2026-12-30).
  for (let replace; (replace = openReplace(store, customer.customer_id));) {
    Object.assign(replace, { done_at: now.toISOString(), drop_client_id: entry.client_id });
    if (String(routeId) !== String(replace.route_id)) takeOffRoute(store, replace.route_id, customer.customer_id);
  }
  return entry;
}

/**
 * Take back a barrel drop by its entry id (Undo, or unticking its task); a task that made it is
 * unticked too, and a Replace it closed is open again, back on Swap tote.
 */
function clearDrop(store, clientId) {
  const entry = store.collections.find(c => c.extra && c.client_id === clientId);
  store.collections = store.collections.filter(c => !(c.extra && c.client_id === clientId));
  (store.tasks || []).forEach(t => {
    if (t.drop_client_id !== clientId) return;
    Object.assign(t, { drop_client_id: null, done_at: null, done_by: null });
    if (t.kind === "barrel_replace" && entry) assignToRoute(store, t.route_id, [entry], false);
  });
}

/** A site entry's code in words: a barrel beside the day says which it was, the rest as codeText. */
function siteCodeText(entry) {
  return entry.extra ? (entry.swap ? "Barrel swapped" : "Barrel dropped") : codeText(entry.gallons);
}

/* ── Replace barrel ─────────────────────────────────────── */

/*
 * Barrel > Replace on My Route (Sarge, 2026-12-29): the barrel there needs replacing. Kept as a
 * route task of its own kind ('barrel_replace') on the Swap tote route, open until a barrel is
 * Dropped or Swapped there (recordDrop) or Undo. The customer goes on that route as a stop, and the
 * Swap tote region (marks.js) lists every open one. Shown at the stop, never in the Tasks block.
 * An oil pickup does not close it: the bad barrel is still there.
 */
const SWAP_ROUTE = "Swap tote";

/** The customer's open Replace, or null. */
function openReplace(store, customerId) {
  return (store.tasks || []).find(t => t.kind === "barrel_replace" && t.customer_id === customerId
    && !t.done_at && !t.removed_at) || null;
}

/** Take one customer off a route. */
function takeOffRoute(store, routeId, customerId) {
  store.routes[routeId] = storeStops(store, routeId).filter(s => s.customer_id !== customerId);
}

/** Flag a barrel for replacing (once) and put the customer at the end of Swap tote, made if missing. */
function recordReplace(store, customer) {
  const had = openReplace(store, customer.customer_id);
  if (had) return had;
  const route = (store.newRoutes || []).find(r => String(r.name).trim().toLowerCase() === SWAP_ROUTE.toLowerCase());
  const routeId = route ? route.route_id : createRoute(store, SWAP_ROUTE);
  const there = storeStops(store, routeId).some(s => s.customer_id === customer.customer_id);
  assignToRoute(store, routeId, [customer], false);
  const task = addTask(store, { routeId, kind: "barrel_replace", customerId: customer.customer_id });
  task.position = there ? 0 : 1;   // 0: the stop was on Swap tote already, so Undo leaves it there
  return task;
}

/** Undo for recordReplace: the flag off, and the stop off Swap tote if Replace put it there. */
function clearReplace(store, customerId) {
  // Two phones can each have flagged it before they synced: every open one goes.
  (store.tasks || []).filter(t => t.kind === "barrel_replace" && t.customer_id === customerId && !t.done_at && !t.removed_at)
    .forEach(task => {
      setTaskRemoved(store, task.client_id, true);
      if (task.position) takeOffRoute(store, task.route_id, customerId);
    });
}

/* ── Route tasks ────────────────────────────────────────── */

/*
 * Checklist rows on a route that are not oil pickups (Sarge, 2026-11-14): "Load cones", "Pick up
 * fittings at Shop", or a Barrel drop at a customer. Shown at the top of My Route, never in a route
 * total. A task is { client_id, route_id, day (written), position, kind ('task' | 'barrel_drop' |
 * 'barrel_replace', which is not listed with them: see Replace barrel), text, customer_id, note, done_at, done_by, drop_client_id, removed_at }: route_tasks in the
 * database (db/schema.sql), store.tasks here. An unticked task carries over until ticked or
 * removed; a ticked one shows until the end of the day it was ticked.
 */

/** "YYYY-MM-DD" in this device's time for a timestamp. */
function localDay(iso) {
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** The tasks showing on a route today, in the order they were added. */
function routeTasks(store, routeId, today = todayIso()) {
  return (store.tasks || []).filter(t => String(t.route_id) === String(routeId) && !t.removed_at && t.kind !== "barrel_replace"
    && !isRouteNote(t) && (!t.done_at || localDay(t.done_at) === today))
    .sort((a, b) => a.position - b.position);
}

/** Add a task to a route; returns it. A Barrel drop needs a customer; a task needs its words. */
function addTask(store, { routeId, kind = "task", text = "", customerId = null, note = "" }) {
  const tasks = store.tasks || (store.tasks = []);
  const mine = tasks.filter(t => String(t.route_id) === String(routeId));
  const task = { client_id: newClientId(), route_id: Number(routeId), day: todayIso(),
    position: mine.reduce((m, t) => Math.max(m, t.position), 0) + 1, kind,
    text: kind === "task" ? String(text).trim() : "", customer_id: customerId ?? null,
    note: String(note || "").trim() || null, done_at: null, done_by: null, drop_client_id: null, removed_at: null };
  tasks.push(task);
  return task;
}

/**
 * Tick or untick a task. A Barrel drop task records the barrel delivery on its customer when
 * ticked (the same entry as the stop's Barrel drop button: one, never two) and takes it back
 * when unticked. Returns the drop entry when one was recorded.
 */
function setTaskDone(store, task, done, { by = null, name = "", now = new Date() } = {}) {
  if (!done && task.drop_client_id) clearDrop(store, task.drop_client_id);
  Object.assign(task, { done_at: done ? now.toISOString() : null, done_by: done ? by : null });
  if (done && task.kind === "barrel_drop" && task.customer_id !== null) {
    const entry = recordDrop(store, { customer_id: task.customer_id, name }, task.route_id);
    task.drop_client_id = entry.client_id;
    return entry;
  }
  return null;
}

/** Remove (removed_at set; Undo clears it) or put back a task. */
function setTaskRemoved(store, clientId, removed, now = new Date()) {
  const task = (store.tasks || []).find(t => t.client_id === clientId);
  if (task) task.removed_at = removed ? now.toISOString() : null;
  return task || null;
}

/** "Wed" (or "Nov 3" a week on) for a task carried over from an earlier day, else "". */
function taskCarriedLabel(task, today = todayIso()) {
  if (!task.day || task.day >= today || task.done_at) return "";
  const d = new Date(`${task.day}T12:00:00`), t = new Date(`${today}T12:00:00`);
  return (t - d) / 86400000 < 7 ? d.toLocaleDateString("en-US", { weekday: "short" })
    : d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

/** A task's words: its text, "Barrel drop" or "Replace barrel". */
function taskTitle(task) {
  return { barrel_drop: "Barrel drop", barrel_replace: "Replace barrel", route_note: "Route note" }[task.kind] || task.text;
}

/* ── Route note ─────────────────────────────────────────── */

/*
 * A note for a whole route, not one stop (Sarge, 2026-12-30): written from the route's ⋯ menu, shown in a
 * purple box at the top of the route. Kept as a route task of its own kind, never in the Tasks block:
 * `note` is its words, `text` who wrote them, `created_at` when: only entries made after it count.
 * One rule for every note (Jim, 2026-12-30): once ANY stop is logged on the route, the note is gone the next
 * day. Until then it carries over. The dot goes with that first entry; the words stay to the end of the day.
 */
function isRouteNote(t) { return t.kind === "route_note"; }

/**
 * The first day an entry was logged on this route AFTER its note was written, or "". By time, not by day: a note
 * written in the evening for the next run is not cleared by the run just driven, skipped stops or not. The entry's
 * own route counts (stopForPickup), so a stop taken off since still does. Not counted: Oil Left alone, a barrel
 * drop beside an oil stop (as stopFinished), and an entry added later for an earlier day.
 */
function routeLoggedDay(store, task) {
  const wrote = task.created_at ? new Date(task.created_at) : new Date(`${task.day}T00:00:00`);
  const from = localDay(wrote), tote = toteRoute(store, task.route_id);
  return (store.collections || []).filter(c => c.route_id != null && Number(c.route_id) === Number(task.route_id)
    && (tote || !c.extra) && c.date >= from && (!c.at || (new Date(c.at) > wrote && localDay(c.at) === c.date)))
    .map(c => c.date).sort()[0] || "";
}

/** The note showing on a route: { task, text, by, done }, the newest if two phones each wrote one; or null. */
function routeNote(store, routeId, today = todayIso()) {
  const shown = (store.tasks || []).filter(t => isRouteNote(t) && !t.removed_at && String(t.route_id) === String(routeId))
    .map(task => {
      const day = routeLoggedDay(store, task);
      return { task, text: task.note || "", by: task.text || "", done: !!day, day };
    }).filter(n => !n.done || n.day >= today);
  const wrote = n => new Date(n.task.created_at || 0);
  return shown.sort((a, b) => a.done - b.done || wrote(b) - wrote(a))[0] || null;
}

/** "from Jim", with the day once a note is older than yesterday: "from Jim, 12/28". */
function routeNoteFrom(n, today = todayIso()) {
  const y = new Date(`${today}T12:00:00`);
  y.setDate(y.getDate() - 1);
  const [, m, d] = n.task.day.split("-");
  const old = n.task.day < localDay(y) ? `${Number(m)}/${Number(d)}` : "";
  return n.by ? `from ${n.by}${old ? `, ${old}` : ""}` : old && `from ${old}`;
}

/**
 * Save a route's note, in place of any other on the route. New words are a new note, written now, so it waits for
 * the next entry; the same words change nothing,
 * unless a stop has been logged since: then they are kept for the next run.
 */
function saveRouteNote(store, routeId, words, by = "", now = new Date()) {
  const note = String(words || "").trim().slice(0, 500), was = routeNote(store, routeId);
  if (!note) return null;
  if (was && was.text === note && !was.done) return was.task;
  dropRouteNotes(store, routeId);
  return Object.assign(addTask(store, { routeId, kind: "route_note" }),
    { note, text: by, day: localDay(now), created_at: now.toISOString() });
}

/**
 * Take one note off its route, with any older one still under it: two phones that each wrote one before syncing
 * leave two, and the one it had replaced must not come back. A later one stays.
 */
function removeRouteNote(store, task) {
  const wrote = t => new Date(t.created_at || 0);
  (store.tasks || []).filter(t => isRouteNote(t) && String(t.route_id) === String(task.route_id) && !t.removed_at
    && (t === task || wrote(t) <= wrote(task))).forEach(t => setTaskRemoved(store, t.client_id, true));
}

/** Clear route takes its note too. Returns copies, for Undo. */
function dropRouteNotes(store, routeId) {
  const gone = (store.tasks || []).filter(t => isRouteNote(t) && String(t.route_id) === String(routeId) && !t.removed_at)
    .map(t => ({ ...t }));
  gone.forEach(t => setTaskRemoved(store, t.client_id, true));
  return gone;
}

/** Undo for a removed task or note: still in the store, or reloaded without it meanwhile. */
function putTaskBack(store, task) {
  if (!setTaskRemoved(store, task.client_id, false)) (store.tasks = store.tasks || []).push({ ...task, removed_at: null });
}

/**
 * On every save (opsDbSave): take off for good a note whose route was logged on an earlier day. It is hidden
 * already; without this it would come back once those entries pass the store's 60 days.
 */
function settleRouteNotes(store, now = new Date()) {
  (store.tasks || []).filter(t => isRouteNote(t) && !t.removed_at).forEach(t => {
    const day = routeLoggedDay(store, t);
    if (day && day < localDay(now)) t.removed_at = now.toISOString();
  });
}

/**
 * Record a theft found at a stop: today's collection (the gallons collected --
 * what was left after the theft, 0 when it was emptied) marked as a theft,
 * with the driver's note.
 * Every save is kept in `versions` with the time it was made, so the first
 * account survives later edits — the record is evidence. `recorded_at` is the
 * first save. The shadow copy has no logins yet, so who recorded it is not known.
 */
function recordTheft(store, customer, gallons, note, now = new Date()) {
  // A theft already in today is corrected where it stands: its id (its photos and videos hang on it), its
  // route and any other entry of the day stay as they are (Report Theft on a saved one, 2026-12-31).
  const same = todaysTheft(store, customer.customer_id);
  if (same) {
    const at = now.toISOString();
    same.gallons = gallons;
    same.theft = { ...same.theft, note, versions: [...(same.theft.versions || []), { at, gallons, note }] };
    return same;
  }
  const prev = todaysCollection(store, customer.customer_id);
  const versions = prev && prev.theft ? prev.theft.versions : [];
  recordCollection(store, customer, gallons, { active: true });   // a theft of 2 gallons is not a sign-up call
  const entry = todaysCollection(store, customer.customer_id);
  const at = now.toISOString();
  entry.theft = { note, recorded_at: versions.length ? versions[0].at : at,
    versions: [...versions, { at, gallons, note }] };
  return entry;
}

/** A theft's figures: "Theft · 15 gal", or "Theft · empty" for 0-3. */
function theftGallonsText(c) {
  return `Theft · ${c.gallons <= 3 ? "empty" : `${formatNumber(c.gallons)} gal`}`;
}

/* ── Oil Left ───────────────────────────────────────────── */

/**
 * Gallons a driver saw left in a barrel and did not collect (Sarge,
 * 2026-10-24): after a part pickup when the truck is filling, or at a stop a
 * full truck checks and skips. Never a collection, so no total counts it.
 * One per customer and day: a second save that day replaces the first. The
 * nightly exports it to oil_left.csv, where the projections start the barrel
 * at what was left.
 */
function recordOilLeft(store, customer, gallons, tags = null) {
  const today = todayIso();
  const routeId = store.my ? Number(store.my.routeId) : null;
  const onRoute = routeId !== null && storeStops(store, routeId).some(s => s.customer_id === customer.customer_id);
  clearOilLeft(store, customer.customer_id);
  store.oilLeft.push({ customer_id: customer.customer_id, date: today, gallons,
    route_id: onRoute ? routeId : null, ...oilLeftTagsOf(tags) });
}

/*
 * Why oil was left (Jim and Sarge, 2026-12-15): Tallow and Ice/Food, two
 * independent switches, either, both or neither. A reading needs gallons or a
 * tag: "60 gal", "60 gal · Tallow", "Tallow · Ice/Food" are all fine. A tag-only
 * reading is shown but never reaches the projections (the nightly export skips
 * blank gallons). Stored as oil_left.tallow / oil_left.ice_food.
 */
const OIL_LEFT_TAGS = { tallow: "Tallow", ice_food: "Ice/Food" };

/** Only the tags that are on, as entry fields: { tallow: true } etc. */
function oilLeftTagsOf(x) {
  const out = {};
  Object.keys(OIL_LEFT_TAGS).forEach(k => { if (x && x[k]) out[k] = true; });
  return out;
}

/** "Tallow · Ice/Food", "" for none. */
function oilLeftTagsText(e) {
  return Object.keys(OIL_LEFT_TAGS).filter(k => e && e[k]).map(k => OIL_LEFT_TAGS[k]).join(" · ");
}

/** The two switches, beside the gallons box. `key` makes their ids unique (opsRedraw keeps a ticked one by id). */
function oilLeftTagsHtml(key, e) {
  return Object.entries(OIL_LEFT_TAGS).map(([k, label]) =>
    `<input type="checkbox" class="btn-check" id="left-tag-${key}-${k}" name="${k}" value="1" data-left-tag="${k}"
      autocomplete="off"${e && e[k] ? " checked" : ""}><label class="btn ops-left-tag" for="left-tag-${key}-${k}">${label}</label>`)
    .join("");
}

/** The switches that are on inside `root`: { tallow: true } etc. */
function oilLeftTagsIn(root) {
  const out = {};
  if (root) root.querySelectorAll("[data-left-tag]:checked").forEach(el => { out[el.dataset.leftTag] = true; });
  return out;
}

/**
 * A typed Oil Left reading: { gallons, tallow?, ice_food? } or null when it cannot be saved.
 * Blank gallons pass only with a tag (gallons null).
 */
function oilLeftEntry(typed, tags) {
  const t = oilLeftTagsOf(tags);
  const raw = String(typed ?? "").trim();
  if (raw === "") return Object.keys(t).length ? { gallons: null, ...t } : null;
  const gallons = parseInt(raw, 10);
  return Number.isFinite(gallons) && gallons >= 0 ? { gallons, ...t } : null;
}

/**
 * No page uses this or oilLeftTagNote since 2026-12-30 (My Route shows marks.js's line), but a phone's
 * kept copy of the older My Route calls both and can be paired with this file: remove them later.
 * The last visit's tags, for the next visit's stop (Sarge, 2026-12-15): the latest tagged
 * reading before today, unless a later visit came after it (an Oil Left reading, a site pickup,
 * or `lastPickup`, the nightly's last pickup day). A pickup the same day (liquid pumped, solid
 * left) does not hide it. Null when there is none.
 */
function oilLeftLastTagged(store, customerId, lastPickup) {
  const today = todayIso();
  const mine = (store.oilLeft || []).filter(e => e.customer_id === customerId && e.date < today);
  const tagged = mine.filter(e => oilLeftTagsText(e)).sort((a, b) => b.date.localeCompare(a.date))[0];
  if (!tagged) return null;
  const after = d => d && d > tagged.date && d < today;
  if (mine.some(e => after(e.date))) return null;
  if ((store.collections || []).some(c => c.customer_id === customerId && !c.extra
      && !isCodeQty(c.gallons) && after(c.date))) return null;
  if (after(lastPickup)) return null;
  return tagged;
}

/** "12/5 · Tallow" */
function oilLeftTagNote(e) {
  const [, m, d] = e.date.split("-");
  return `${Number(m)}/${Number(d)} · ${oilLeftTagsText(e)}`;
}

/** Today's Oil Left for a customer, or null. */
function todaysOilLeft(store, customerId) {
  const today = todayIso();
  return (store.oilLeft || []).find(e => e.date === today && e.customer_id === customerId) || null;
}

function clearOilLeft(store, customerId) {
  const today = todayIso();
  store.oilLeft = (store.oilLeft || []).filter(e => !(e.date === today && e.customer_id === customerId));
}

/** "Oil left: 30 gal", "Oil left: 30 gal · Tallow", "Oil left · Tallow · Ice/Food" */
function oilLeftText(e) {
  const tags = oilLeftTagsText(e);
  return `Oil left${e.gallons == null ? "" : `: ${formatNumber(e.gallons)} gal`}${tags ? ` · ${tags}` : ""}`;
}

/**
 * Addresses, notes (codes included) and map positions, from the shared
 * database (ops-db.js; signed-in team members only), or an empty set. They are
 * never in a published file (step 6, 2026-10-24).
 */
async function loadCustomerDetails({ instant = false } = {}) {
  const shared = typeof opsDbCustomerDetails === "function" ? await opsDbCustomerDetails({ instant }) : null;
  return shared || {};
}

/** Where a phone number or code was cut from a note, a link to it on the source site. */
const CUT_MARK = "[on source site]";
function notesHtml(id, notes) {
  return escapeHtml(notes).split(escapeHtml(CUT_MARK)).join(
    `<a href="https://jammal28.dreamhosters.com/tracking/customer.php?id=${encodeURIComponent(id)}"
       target="_blank" rel="noopener">on Jamaal ›</a>`);
}

/** A numbered red map pin, like the source site's route map. */
function routePinIcon(n, done) {
  return L.divIcon({
    className: "ops-pin",
    html: `<span class="ops-pin-dot${done ? " ops-pin-done" : ""}">${n}</span>`,
    iconSize: [26, 26], iconAnchor: [13, 13],
  });
}

/** Close a map its page has drawn over: a moment later, since one closed in the middle of a zoom throws. */
function opsMapClose(map) {
  if (map) setTimeout(() => map.remove(), 1000);
}

function opsTileLayer() {
  return L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 18, attribution: "&copy; OpenStreetMap contributors",
  });
}

/**
 * A customer's Collections list: the source site's history (`history`, from the
 * nightly files: { date, gallons, code }) and this site's own entries
 * (`siteRows`: { client_id, date, gallons, theft }), newest first. The two
 * record the same pickups (gallons go into both systems), so on a day with a
 * site entry the site's entries stand in for the source site's and are never
 * added to them. Site lines carry `client_id`, which makes them editable.
 *
 * `siteFrom`: the day from which `siteRows` holds every entry. The nightly files are built from this
 * site's own entries since OPS_SITE_RECORD_FROM, so from that day a file's line with no entry behind it
 * is one deleted or moved to another day since the nightly: not listed.
 */
const OPS_SITE_RECORD_FROM = "2026-10-26";   // CUTOVER_SINCE, nightly-update.yml
function collectionLines(history, siteRows, siteFrom = null) {
  if (siteFrom) history = history.filter(h => h.date < siteFrom);
  // A barrel drop beside the day (`extra`) does not stand in for the source site's pickup that day.
  const siteDays = new Set(siteRows.filter(r => !r.extra).map(r => r.date));
  // A source-site 0 is written by the source site itself when a customer is reactivated (Jim,
  // 2026-10-29), not by a person: hidden (Sarge, 2026-11-14). It stays in the files.
  const lines = history.filter(h => !siteDays.has(h.date) && !(h.code && h.gallons === 0))
    .map(h => ({ ...h, site: false }))
    .concat(siteRows.map(r => ({ date: r.date, gallons: r.gallons, code: isCodeQty(r.gallons), site: true,
      client_id: r.client_id, theft: !!r.theft, theft_note: r.theft_note || "", extra: !!r.extra, swap: !!r.swap })));
  // A closing 7 is the day's last entry, so it lists above the day's others (Sarge, 2026-11-20).
  const closing = l => (l.code && l.gallons === CLOSING_QTY ? 0 : 1);
  return lines.sort((a, b) => b.date.localeCompare(a.date) || closing(a) - closing(b));
}

/**
 * A code by its name, never its number (Sarge, 2026-11-14): "Empty", "Sign-up call", "Barrel
 * delivery", and "Closing" for a source-site 7 from 2024-05-01 (Jim, 2026-11-20; oil_scraper.py
 * CLOSING_QTY), which reaches the pages only through oil_non_pickups.csv. The numbers stay
 * underneath (collections.gallons, oil_non_pickups.csv).
 */
const CODE_WORDS = { 0: "Empty", 1: "Empty", 2: "Sign-up call", 3: "Barrel delivery", 7: "Closing" };

/**
 * A typed 7 is Jim's closing entry (2026-11-20), as in Jamaal: saved as 7, shown as "Closing",
 * in no total. So a real 7-gallon pickup cannot be entered as 7. It does not set the customer
 * inactive: that is the customer page's status (a bar says so, with Undo).
 */
const CLOSING_QTY = 7;
const CLOSING_BAR = "7 = Closing.";

/**
 * The customer page with Edit info open at Mark inactive, Since `day` and the Why? boxes showing:
 * where every closing bar's "Mark inactive…" goes (Sarge, 2026-12-10).
 */
function closingHref(id, day) {
  return `ops-customer.html?id=${encodeURIComponent(id)}&inactive=${encodeURIComponent(day || todayIso())}`;
}

/** An entry that is a code, not gallons: 0-3 or a closing 7. */
function isCodeQty(gallons) {
  return gallons <= 3 || gallons === CLOSING_QTY;
}
function codeText(qty) {
  return CODE_WORDS[qty] || String(qty);
}
/**
 * A code from the source site's records (the nightly files, not a site entry). Jamaal's 1 is
 * "DNC", did not collect (Jim, 2026-12-07): anything from empty to ~25% left, or a task done.
 * A 1 entered on this site still means Empty (Oil Left records gallons left).
 */
function sourceCodeText(qty) {
  return qty === 1 ? "DNC" : codeText(qty);
}

/** An entry's figure: "52 gal", or the code's name. */
function entryText(gallons) {
  return isCodeQty(gallons) ? codeText(gallons) : `${formatNumber(gallons)} gal`;
}

/**
 * A route's projected total as the day goes on. A stop collected today counts
 * its actual gallons (0 for an "empty"), every other stop its projection: a
 * route projected at y + z reads x + z once the stop projected at y gives x.
 * A shared barrel counts once, collected if any of its stops is. A held-out
 * stop has no projection, so it adds nothing until collected.
 *   collected  gallons collected today on the route
 *   remaining  projected gallons still to collect (and `remainingHigh`, the
 *              range's high end)
 *   projected / high   collected + remaining, for the totals and the truck bar
 *   done       stops collected today
 */
function liveRouteTotals(lines, store) {
  const key = l => (l.row ? `r${l.row.id}` : `c${l.stop.customer_id}`);
  const collectedKeys = new Set();
  let collected = 0, done = 0;
  lines.forEach(l => {
    const c = todaysCollection(store, l.stop.customer_id);
    if (!c) return;
    done++;
    collected += isCodeQty(c.gallons) ? 0 : c.gallons;
    collectedKeys.add(key(l));
  });
  let remaining = 0, remainingHigh = 0;
  lines.forEach(l => {
    if (l.dupOf !== null || collectedKeys.has(key(l)) || l.est.kind !== "projected") return;
    remaining += l.est.gal;
    remainingHigh += l.est.high ?? l.est.gal;
  });
  return { collected, remaining, remainingHigh, done,
    projected: collected + remaining, high: collected + remainingHigh };
}
