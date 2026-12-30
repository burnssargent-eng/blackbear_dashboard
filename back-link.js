/*
 * "← <page>" under a page's header (Sarge, 2026-12-10; Jim: the installed app has no Back button,
 * so leaving a customer opened from Projections took three taps). It shows ONLY when this page was
 * reached by clicking one of the links listed in BACK_LINKS (Sarge's picklist, 2026-12-10): never
 * from the top menu, never between My Route, Assign Routes and Calendar. It goes back by history, so
 * the page before comes back as it was left (region, search, scroll). Green on the dashboard's dark
 * pages, blue on the Ops pages, underlined like My Route's "← All routes".
 *
 * How: a click on an approved link (or bbBackArm(url) before a scripted jump, as the homepage's map
 * and year chart do) leaves a note in sessionStorage naming the page it goes to and the page it
 * came from; the page it goes to finds the note on load. The note is kept for that page, but used
 * again only while the browser still says it came from the same page (a reload, or a return to it
 * by Back), so a later visit from the menu shows no link.
 *
 * Loaded with a plain <script> right where the link belongs, so the link is in the first paint.
 * Inside the dashboard's search frame (search-frame.html) it only arms the customer links (#27).
 */
/*
 * First, what the header will be, so its place is held. Here because this is the one script that runs
 * before the page's first paint. A dashboard page: its name as last shown at this address (dashboard-utils.js
 * keeps it). An Ops page, for ops.css: Signed in on this device before (site-gate.js
 * keeps the member's id): the green banner's line. Previewing a view (OPS_PREVIEWS): its strip.
 */
(function firstPaint() {
  try {
    const name = document.querySelector(".page-name[data-named]:empty");
    if (name) {
      const at = window.location.pathname.split("/").pop() + window.location.search;
      name.textContent = (JSON.parse(window.localStorage.getItem("bbb-page-names") || "[]").find(([k]) => k === at) || [])[1] || "";
    }
    if (!document.getElementById("nav")) return;
    const kept = k => window.localStorage.getItem(k);
    if (kept("bbb-gate-member")) document.documentElement.classList.add("ops-member");
    if (["admin", "office"].includes(kept("bbb-gate-role")) && ["manager", "driver", "driver_basic"].includes(kept("bbb-view-as"))) {
      document.documentElement.classList.add("ops-previewing");
    }
  } catch (err) { /* storage blocked: no reserved place */ }
})();

(function backLink() {
  if (typeof window === "undefined") return;
  const KEY_ARMED = "bbb-back-armed";       // the note an approved click leaves: { to, from, label }
  const KEY_FOR = "bbb-back-for:";          // + a page's address: the note it arrived with
  // "from>to" by page, from Sarge's picklist; "search>" is a result in the header's search.
  // Never ">former": a business page keeps its own "← All former customers" (Sarge, 2026-12-10).
  const BACK_LINKS = new Set([
    "projections>ops-customer", "projections>about", "projections>town",
    "customers>ops-customer", "customers>town", "customers>year", "customers>region",
    "town>ops-customer",
    "former>ops-customer", "former>town",
    "region>ops-customer", "region>town", "region>year",
    "year>ops-customer", "year>town", "year>customers",
    "index>town", "index>year", "index>region",
    "about>*",
    "ops-myroute>ops-customer", "ops-assign>ops-customer", "ops-calendar>ops-customer",
    "ops-inactive>ops-customer",
    "search>ops-customer",
  ]);
  const PAGE_NAMES = {
    "index": "Dashboard", "projections": "Projections", "region": "Regions", "year": "Years",
    "customers": "Customers", "former": "Former customer", "town": "Town", "schmootz": "Schmutz",
    "about": "About", "planner": "Planner", "ops-myroute": "My Route", "ops-assign": "Assign Routes",
    "ops-calendar": "Calendar", "ops-outgoing": "Outgoing", "ops-time": "Time Clock", "ops-inactive": "Inactive",
    "ops-customer": "Customer",
  };
  const store = {
    get: k => { try { return window.sessionStorage.getItem(k); } catch (err) { return null; } },
    set: (k, v) => { try { window.sessionStorage.setItem(k, v); } catch (err) { /* storage blocked */ } },
    del: k => { try { window.sessionStorage.removeItem(k); } catch (err) { /* storage blocked */ } },
  };
  const noHash = href => String(href).split("#")[0];
  const pageOf = url => ((url.pathname.match(/([^/]*)$/) || [])[1] || "index.html").replace(/\.html$/, "") || "index";

  /** A page's name from its address: the region, town or year it shows when it says. */
  function nameOf(url) {
    const p = url.searchParams;
    const page = pageOf(url);
    if (page === "region" && p.get("region")) return p.get("region");
    if (page === "town" && p.get("town")) return p.get("town");
    if (page === "year" && p.get("year")) return p.get("year");
    return PAGE_NAMES[page] || "";
  }

  const inFrame = window.top !== window;
  let fromWin = window;
  try { if (inFrame) { void window.top.location.href; fromWin = window.top; } } catch (err) { return; }

  /** Leave the note for a jump to url, if this from>to pair is on the list. */
  function arm(url, fromSearch) {
    let to;
    try { to = new URL(url, window.location.href); } catch (err) { return; }
    if (to.origin !== window.location.origin) return;
    if (pageOf(to) === "former" && !to.searchParams.get("b")) to = new URL("customers.html", to);   // redirects there
    if (pageOf(to) === "index") return;   // the Dashboard never shows a back link (Sarge, 2026-12-17)
    const from = new URL(fromWin.location.href);
    if (noHash(to.href) === noHash(from.href)) return;
    const pair = `${fromSearch ? "search" : pageOf(from)}>${pageOf(to)}`;
    if (!BACK_LINKS.has(pair) && !(BACK_LINKS.has(`${pageOf(from)}>*`) && PAGE_NAMES[pageOf(to)])) return;
    store.set(KEY_ARMED, JSON.stringify({
      to: noHash(to.href), from: noHash(from.href), label: fromWin.bbBackLabel || nameOf(from) || "Back" }));
  }
  window.bbBackArm = url => arm(url, false);

  // Capture phase: runs before a page's own handler, which may navigate.
  document.addEventListener("click", e => {
    const a = e.target.closest && e.target.closest("a[href]");
    if (!a || a.target === "_blank") return;
    const fromSearch = !!a.closest(".ops-s-results");
    if (!fromSearch && (inFrame || a.closest("header, nav, #nav, .ops-hdr"))) return;   // the menus
    arm(a.href, fromSearch);
  }, true);

  if (inFrame) return;
  // The Dashboard is home: never "← About" (or anything) above its boxes (Sarge, 2026-12-17).
  // Still loaded there, to arm the links it opens.
  if (pageOf(new URL(window.location.href)) === "index") return;

  // This page: did an approved click bring it here?
  const here = noHash(window.location.href);
  let note = null;
  try { note = JSON.parse(store.get(KEY_ARMED) || "null"); } catch (err) { note = null; }
  if (note && note.to === here) {
    store.del(KEY_ARMED);
    store.set(KEY_FOR + here, JSON.stringify(note));
  } else {
    if (note) store.del(KEY_ARMED);   // a note for a jump that never happened
    try { note = JSON.parse(store.get(KEY_FOR + here) || "null"); } catch (err) { note = null; }
    // Kept for a reload or a return by Back: the browser still says it came from that page.
    if (!note || noHash(document.referrer) !== note.from) return;
  }
  if (window.history.length < 2) return;

  const startHash = window.location.hash;
  const dark = !document.getElementById("nav");                     // the dashboard's pages
  const style = document.createElement("style");
  style.textContent = `
    .bb-back a { display: inline-block; max-width: 100%; white-space: nowrap; overflow: hidden;
      text-overflow: ellipsis; vertical-align: top; text-decoration: underline; }
    .bb-back.bb-dark a { color: #3fb950; }
    .bb-back.container a { color: #0d6efd; }
    .bb-back.bb-dark { padding: 10px 32px 0; max-width: 1400px; margin: 0 auto; box-sizing: border-box; }
    .bb-back ~ .page { padding-top: 8px; }
    @media (max-width: 860px) { .bb-back.bb-dark { padding: 10px 16px 0; } }
    @media (max-width: 520px) { .bb-back.bb-dark { padding: 10px 12px 0; } }
    .bb-back.container { padding-top: 12px; }
    .bb-back.container ~ #page.container { padding-top: 8px !important; }`;
  document.head.appendChild(style);
  const el = document.createElement("div");
  el.className = dark ? "bb-back bb-dark" : "bb-back container";
  const a = document.createElement("a");
  a.href = note.from;
  a.textContent = `← ${note.label}`;
  a.addEventListener("click", e => {
    // A jump within this page (About's contents) made its own history entry: open the page instead.
    if (window.location.hash !== startHash) return;
    e.preventDefault();
    window.history.back();
  });
  el.appendChild(a);
  const at = document.currentScript;
  if (at && at.parentNode) at.parentNode.insertBefore(el, at);
  else document.body.prepend(el);
})();
