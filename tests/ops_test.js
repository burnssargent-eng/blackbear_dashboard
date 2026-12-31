// Shadow operations site: the shared code in ops-common.js against the
// committed jamaal_routes.json and oil_projections.json. The shadow copy must
// start as an exact copy of the source site's routes, assign like its Assign
// button (no duplicates on a route), name routes by id, and keep new customers
// on ids the source site can never use.

process.chdir(require("path").join(__dirname, ".."));

const fs = require("fs");

const memory = {};
const window = {
  localStorage: {
    getItem: k => (k in memory ? memory[k] : null),
    setItem: (k, v) => { memory[k] = String(v); },
  },
  confirm: () => true,
};

const code = ["dashboard-utils.js", "route-utils.js", "ops-common.js"]
  .map(f => fs.readFileSync(f, "utf8")).join("\n");
const api = new Function("window", "let opsDb = null;\n" + code + `
  return { setPerson: name => { opsDb = name ? { person: { name } } : null; }, freshStore, loadStore, saveStore, storeStops, assignToRoute, opsRouteList, OPS_ROUTE_NAMES,
    addShadowCustomer, createRoute, renameRoute, clearRoute, removeRoute, restoreRoute, OPS_ROUTE_ORDER, storeRoutesByCustomer, buildIndex, opsNavHtml, OPS_NAV, opsView, OPS_TAB_ICONS, opsBottomBarHeight,
    OPS_VIEWS, OPS_NAV_BY_KEY, opsViewRole, opsPageAllowed, opsPageSearchable, opsMapsUrl, opsCallList, opsShowProjections, opsShowDays, opsRoutesGoOnly, opsShowEmptyRoutes,
    recordCollection, todaysCollection, toteRoute, stopFinished, reorderStops, liveRouteTotals, routeSummary, recordTheft, theftGallonsText,
    recordOilLeft, todaysOilLeft, clearOilLeft, collectionLines, daysBracketHtml,
    resolveTownInput, VT_TOWNS, OUT_OF_STATE_TOWNS, TOWN_ALIASES, SPLIT_TOWNS, TOWN_CHOICES,
    stopFiguresHtml, projectionBadgeText, daysPast75,
    typedEntry, codeText, sourceCodeText, entryText, isCodeQty, CLOSING_QTY, todaysDrop, recordDrop, clearDrop, siteCodeText, openReplace, recordReplace, clearReplace, clearTodaysEntry,
    routeTasks, addTask, setTaskDone, setTaskRemoved, taskCarriedLabel, taskTitle, todayIso, localDay,
    routeNote, routeNoteFrom, saveRouteNote, removeRouteNote, dropRouteNotes, putTaskBack, settleRouteNotes, clearRoute };`)(window);

let fails = 0;
const ok = (cond, msg) => {
  if (!cond) { fails++; console.log("  FAIL " + msg); } else console.log("  ok   " + msg);
};

const snap = JSON.parse(fs.readFileSync("jamaal_routes.json", "utf8"));

// ── Regions: a customer with no projection row is placed by its town (Sarge, 2026-12-29) ──
{
  const R = new Function("window", code + "\nreturn { opsTownRegion, opsRegionsOf, resolveTownInput, VT_TOWNS };")({});
  const proj = JSON.parse(fs.readFileSync("oil_projections.json", "utf8"));
  const at = t => R.opsTownRegion(proj, R.resolveTownInput(t).town);
  ok(at("Woodstock") === "Central South" && at("Quechee") === "Central South" && at("Barre") === "Central"
    && at("Hanover, NH") === "Route 2 East/Route 5" && at("Berlin, NH") === "Route 2 East/Route 5" && at("Berlin") === "Central",
    "a new customer's town gives its region, villages and out of state too");
  ok(R.VT_TOWNS.every(t => proj.region_order.includes(R.opsTownRegion(proj, t))) && at("Boston, MA") === proj.region_order[proj.region_order.length - 1],
    "every town has a region, the catch-all when no other");
  ok(R.opsTownRegion({}, "Woodstock") === "", "a file from before the export: none, no crash");
  const off = proj.customers.filter(c => (c.regions || []).length
    && [...c.regions].sort().join() !== [...R.opsRegionsOf(proj, c, null, c.town)].sort().join());
  ok(!off.length, `customers with a projection row keep exactly its regions ${off.slice(0, 3).map(c => c.id)}`);
  ok(R.opsRegionsOf(proj, null, { site_region: "South", site_themes: null }, "Woodstock").join() === "South,South/Ski Combined",
    "a region set by hand beats the town's");
}

// ── Assign: a town's customers by name, ones added on the site in their place (Sarge, 2026-12-29) ──
{
  const page = fs.readFileSync("ops-assign.html", "utf8");
  const byName = new Function(page.slice(page.indexOf("function byName(")).split(/\n}\n/)[0] + "\n}\nreturn byName;")();
  const towns = {};
  JSON.parse(fs.readFileSync("jamaal_routes.json", "utf8")).assign_list.forEach(a => (towns[a.city] = towns[a.city] || []).push(a));
  const moved = Object.keys(towns).filter(t => towns[t].some((a, k) => k && byName(towns[t][k - 1], a) > 0));
  ok(!moved.length, `the source site's own order within a town stands ${moved}`);
  const w = [...towns.Woodstock, { name: "The Barn at Peacefield" }].sort(byName).map(a => a.name);
  ok(w.indexOf("The Barn at Peacefield") === w.indexOf("White Cottage") - 1, "a customer added on the site sits by name, not last");
  ok(/searchRank\(q, b\.name\) \|\| byName\(a, b\)/.test(page), "the Town view sorts by it");
}

// ── Add Customer's Town pick-list ──
{
  const geo = JSON.parse(fs.readFileSync("vermont_towns.geojson", "utf8"));
  const official = [...new Set(geo.features.map(f => f.properties.TOWNNAMEMC))].sort();
  ok(JSON.stringify([...api.VT_TOWNS].sort()) === JSON.stringify(official),
    `pick-list towns equal the GeoJSON's ${official.length} official names`);
  const strays = [...Object.values(api.TOWN_ALIASES), ...Object.values(api.SPLIT_TOWNS).flat()]
    .filter(t => !api.VT_TOWNS.includes(t));
  ok(!strays.length, `every alias and split resolves to an official town ${strays.join(", ")}`);
  const r = t => api.resolveTownInput(t);
  ok(r("  burlington ").town === "Burlington", "case and spacing forgiven");
  ok(r("St. Johnsbury").town === "Saint Johnsbury", '"St." reads as Saint');
  ok(r("White River Junction").town === "Hartford" && /Hartford/.test(r("White River Junction").note),
    "a village resolves to its town, with a note");
  ok(r("barre").town === "Barre" && r("Barre Town").town === "Barre Town", "Barre accepted as one name; City/Town still accepted");
  ok(api.TOWN_CHOICES.includes("Barre") && !api.TOWN_CHOICES.includes("Barre City"), "suggestions offer one Barre");
  ok(/Rutland City or Rutland Town/.test(r("Rutland").error || ""), "Rutland still asks City or Town");
  ok(r("berlin, nh").town === "Berlin, NH", "out of state kept as Place, ST");
  ok(r("Middlebury, VT").town === "Middlebury", '", VT" is dropped');
  ok(!!r("").error && !!r("Narnia").error, "blank and unknown towns are refused");
}
const payload = JSON.parse(fs.readFileSync("oil_projections.json", "utf8"));
const byId = api.buildIndex(payload.customers);

// ── Will-call / limited-data estimates show like a projection, labelled in grey ──
{
  const limited = payload.customers.find(c => c.section === "limited data" && c.projected_gal !== null);
  const ranked1 = payload.customers.find(c => c.section === "ranked" && c.projected_gal !== null);
  const figs = api.stopFiguresHtml(limited, limited.capacity);
  ok(figs.includes(`(~${Math.round(limited.projected_gal).toLocaleString()} gal / `) &&
    figs.includes('<span class="ops-muted">limited data</span>') && !/est\./.test(figs),
    `a limited-data stop reads (~gal / cap) with "limited data" in grey (${limited.name})`);
  ok(/ · limited data$/.test(api.projectionBadgeText(limited)), "its list badge ends with · limited data");
  ok(!/ops-muted/.test(api.stopFiguresHtml(ranked1, ranked1.capacity)), "a ranked stop has no grey label");
}

// ── The snapshot has what the shadow site needs ──
ok(Array.isArray(snap.assign_list) && snap.assign_list.length > 100, `assign list present (${snap.assign_list.length} rows)`);
ok(Array.isArray(snap.route_names) && snap.route_names.length > 0, `route names present (${snap.route_names.length})`);

// ── A fresh copy is the source site's routes, stop for stop ──
const store = api.freshStore(snap);
ok(snap.routes.every(r => api.storeStops(store, r.route_id).map(s => s.assignment_id).join() ===
  r.stops.map(s => s.assignment_id).join()), "fresh copy keeps every route's stops in the site's order");
ok(store.base === snap.scraped_at && store.collections.length === 0 && store.my === null,
  "fresh copy records its source time and starts with no entries");

// ── Route list ──
const list = api.opsRouteList(snap);
ok(new Set(list.map(r => r.route_id)).size === list.length, "each route id is listed once");
snap.routes.filter(r => !(r.route_id in api.OPS_ROUTE_NAMES)).forEach(r => {
  const entry = list.find(x => x.route_id === r.route_id);
  ok(entry && entry.name === r.name, `route ${r.route_id} is named as Today's Routes names it (${r.name})`);
});
// Our own route names (Jim, 2026-11-30): route 4 is Stowe/Waterbury whatever the source site
// calls it, and its source-site names stay findable.
{
  const named = { ...snap, routes: [{ route_id: 4, name: "Stowe/Wtbry/MRV", stops: [] }],
    route_names: [{ route_id: 4, name: "MamaBear" }, { route_id: 1, name: "Falcor" }] };
  const r4 = api.opsRouteList(named).find(r => r.route_id === 4);
  ok(r4.name === "Stowe/Waterbury", `route 4 is named Stowe/Waterbury (got ${r4.name})`);
  ok(r4.aliases.includes("Stowe/Wtbry/MRV") && r4.aliases.includes("MamaBear"),
    `route 4 keeps the source site's names as aliases (${r4.aliases.join(", ")})`);
  ok(api.opsRouteList(named).find(r => r.route_id === 1).name === "Falcor", "other routes keep the source site's name");
  const py = fs.readFileSync("supabase_sync.py", "utf8").match(/^ROUTE_NAMES = (\{.*\})$/m);
  ok(py && JSON.stringify(Object.fromEntries(Object.entries(api.OPS_ROUTE_NAMES))) ===
    JSON.stringify(JSON.parse(py[1].replace(/(\d+):/g, '"$1":'))),
    "supabase_sync.py ROUTE_NAMES matches ops-common.js OPS_ROUTE_NAMES");
}
const dupIds = snap.route_names.map(r => r.route_id).filter((id, i, a) => a.indexOf(id) !== i);
dupIds.forEach(id => ok(list.find(x => x.route_id === id).aliases.length > 0,
  `route ${id}, listed twice in the dropdown, keeps its other name as an alias`));

// ── Assigning ──
const route = snap.routes[0].route_id;
const before = api.storeStops(store, route).length;
const already = api.storeStops(store, route)[0];
const fresh = snap.assign_list.find(c => !snap.routes.some(r => r.stops.some(s => s.customer_id === c.customer_id)));
const n = api.assignToRoute(store, route, [already, fresh], true);
ok(n === 1 && api.storeStops(store, route).length === before + 1, "assign skips a customer already on the route");
const last = api.storeStops(store, route).slice(-1)[0];
ok(last.customer_id === fresh.customer_id && last.must_get && last.assignment_id < 0,
  "a new stop goes last, keeps Must Get, and gets a negative assignment id");
ok(snap.routes[0].stops.length === before, "assigning never changes the loaded snapshot");

const c = api.addShadowCustomer(store, { name: "  Test Diner ", city: "Barre", capacity: "150", periodicity: "30" });
ok(c.periodicity === null, "Periodicity is never typed: worked out from pickups");
ok(c.customer_id < 0 && c.name === "Test Diner" && c.capacity === 150 && c.periodicity === null,
  "an added customer gets a negative id and tidy fields");
ok(store.nextId < last.assignment_id && store.nextId < c.customer_id, "ids are never reused");

const c2 = api.addShadowCustomer(store, { name: "Test Annex", address: " 12 Main St ", city: "Barre",
  phone: "802-555-0100", notes: "back door", shared_with: String(c.customer_id) });
ok(c2.address === "12 Main St" && c2.phone === "802-555-0100" && c2.notes === "back door" &&
  c2.shared_with === c.customer_id, "an added customer keeps address, phone, notes and its shared barrel");

// ── New Route… ──
const made = api.createRoute(store);
api.assignToRoute(store, made, [fresh], false);
api.renameRoute(store, made, "  Barre loop ");
api.renameRoute(store, made, "   ");
const withNew = api.opsRouteList(snap, store);
ok(made < 0 && withNew.slice(-1)[0].route_id === made && withNew.slice(-1)[0].name === "Barre loop" &&
  withNew.slice(-1)[0].shadow, "a new route gets a negative id, comes last, and keeps its name over a blank rename");
ok(api.opsRouteList(snap).length === withNew.length - 1, "without the copy, the list is the source site's routes only");
// A source-site route renamed on the site (Sarge, 2026-12-01): its own name, the source site's an
// alias; a blank name, or the source site's own, takes it back.
const srcName = api.opsRouteList(snap).find(r => r.route_id === route).name;
api.renameRoute(store, route, "  Morning loop ", srcName);
const renamed = api.opsRouteList(snap, store).find(r => r.route_id === route);
ok(renamed.name === "Morning loop" && renamed.aliases.includes(srcName),
  `a source-site route takes a name given on the site, its own kept as an alias (${renamed.aliases.join(", ")})`);
api.renameRoute(store, route, srcName, srcName);
ok(!(route in store.routeNames) && api.opsRouteList(snap, store).find(r => r.route_id === route).name === srcName,
  "renaming it back to the source site's name clears the site's");
api.renameRoute(store, route, "X", srcName); api.renameRoute(store, route, "  ", srcName);
ok(!(route in store.routeNames), "a blank name takes a source-site route back to its own");

// Clear route: every stop off, Undo is the caller's copy; Remove route only for a site route.
{
  const s = api.loadStore(snap);
  // A route with two stops or more, whichever the day's data puts first: the first route had one
  // on 2026-12-01 and Undo could only bring one back.
  const r0 = snap.routes.find(r => r.stops.length >= 2).route_id;
  const had = api.storeStops(s, r0).length;
  const was = api.clearRoute(s, r0);
  ok(had > 0 && was.length === had && api.storeStops(s, r0).length === 0, `Clear route takes all ${had} stops off`);
  ok(api.removeRoute(s, r0) === null, "a source-site route cannot be removed");
  const made2 = api.createRoute(s, "MRV");
  api.assignToRoute(s, made2, was.slice(0, 2), false);
  s.my = { routeId: made2 };
  const undo = api.removeRoute(s, made2);
  ok(undo && !api.opsRouteList(snap, s).some(r => r.route_id === made2) && api.storeStops(s, made2).length === 0 && s.my === null,
    "Remove route hides a site route, takes its stops off and drops it as My Route");
  api.restoreRoute(s, undo);
  const back = s.newRoutes.find(r => r.route_id === made2);
  ok(back && back.restored && back.name === "MRV" && api.storeStops(s, made2).length === 2, "Undo brings the route and its stops back");
}

// The dropdown order (Sarge, 2026-12-01, option C): by area, no headings; MRV by name; the rest last.
{
  const ids = snap.route_names.map(r => r.route_id);
  const s = api.loadStore(snap);
  const mrv = api.createRoute(s, "MRV"), later = api.createRoute(s, "Barre loop");
  const order = api.opsRouteList(snap, s).map(r => r.route_id);
  const want = api.OPS_ROUTE_ORDER.filter(x => typeof x === "number" && ids.includes(x));
  ok(JSON.stringify(order.filter(x => want.includes(x))) === JSON.stringify(want), "source-site routes follow OPS_ROUTE_ORDER");
  ok(order.indexOf(mrv) === order.indexOf(4) + 1, "MRV (made on the site) sits after Stowe/Waterbury, by its name");
  ok(order[order.length - 1] === later, "a route made later goes at the end");
  ok(order[0] === 14 && new Set(order).size === order.length, "Central (14) first, each route once");
}

// Route names are the Assign region filter's (Jim, 2026-12-20): same names, same order, then the totes.
{
  const html = fs.readFileSync("ops-assign.html", "utf8");
  const filter = JSON.parse(html.match(/const ASSIGN_REGION_ORDER = (\[[\s\S]*?\]);/)[1].replace(/,\s*\]/, "]"));
  const routeNames = { 10: "Route 7", 1: "Falcor", ...api.OPS_ROUTE_NAMES };
  const names = api.OPS_ROUTE_ORDER.map(x => typeof x === "number" ? routeNames[x] : x);
  const want = filter.filter(r => r !== "South/Ski Combined").concat(["Drop tote", "Pickup tote", "Swap tote"]);
  ok(JSON.stringify(names) === JSON.stringify(want),
    `the route order is the region filter's, then the totes (${names.join(", ")})`);
  // HOT LIST (8) and E. Rt. 9/NH (13) are hidden while empty, and show with a stop.
  const empty = { routes: [], route_names: [{ route_id: 8, name: "HOT LIST" }, { route_id: 13, name: "E. Rt. 9/NH" },
    { route_id: 3, name: "Northeast" }] };
  const ids = api.opsRouteList(empty).map(r => r.route_id);
  ok(!ids.includes(8) && !ids.includes(13) && ids.includes(3), "HOT LIST and E. Rt. 9/NH are hidden while empty");
  const loaded = { ...empty, routes: [{ route_id: 8, name: "HOT LIST", stops: [{ customer_id: 1 }] }] };
  ok(api.opsRouteList(loaded).some(r => r.route_id === 8), "a hidden route with a stop still shows");
  ok(api.opsRouteList(empty).find(r => r.route_id === 3).aliases.includes("Northeast"),
    "a renamed route keeps the source site's name as an alias (search finds it)");
}

const on = api.storeRoutesByCustomer(store, list, byId);
ok((on.get(fresh.customer_id) || []).includes(list.find(r => r.route_id === route).name),
  "the on-route lookup sees the shadow copy, not the snapshot");

// ── Saving ──
api.saveStore(store);
const back = api.loadStore(snap);
ok(back.routes[route].length === before + 1 && back.added.length === 2 && back.newRoutes.length === 1,
  "the copy survives a reload");
memory["bbb-ops-shadow-v1"] = "{not json";
ok(api.loadStore(snap).routes[route].length === before, "a broken saved copy falls back to a fresh one");

// ── Nav ──
const nav = api.opsNavHtml("assign");
["Assign Routes", "My Route", "Calendar", "Dashboard", "Projections", "Historical Totals", "Regions",
  "Years", "Customers", "Schmutz"].forEach(label => ok(nav.includes(label), `nav has ${label}`));
ok(nav.includes('href="ops-calendar.html"'), "Calendar is linked");
ok(!/Lucy/i.test(nav), "nav leaves out Ms. Lucy");
ok(nav.includes('href="ops-time.html"') && />Time Clock</.test(nav), "Time Clock is linked (Sarge, 2026-12-29)");
ok(nav.includes('href="ops-outgoing.html"'), "Outgoing is linked");
ok(nav.includes('href="ops-inactive.html"') && />Inactive</.test(nav), "Inactive is linked, named Inactive");
ok(nav.includes("data-ops-search-open") && nav.includes("data-ops-menu"), "the header has search, the bar has More");
ok(!nav.includes("ops-hdr-menu"), "no ☰ in the header: More is the bar's last tab (Sarge, 2026-12-15)");
ok(/ops-hdr-tab active" aria-current="page"><span class="ops-hdr-long">Assign Routes/.test(nav),
  "the current page is marked in the header's tabs (a computer)");

// ── The bottom tab bar and More (Sarge and Jim, 2026-12-15) ──
{
  const barOf = h => h.slice(h.indexOf('class="ops-tabbar'));
  const tabHrefs = h => [...barOf(h).matchAll(/class="ops-tab[^"]*" ?[^>]*?href="([^"]+)"|href="([^"]+)" class="ops-tab[ "]/g)].map(m => m[1] || m[2]);
  const moreOf = h => h.slice(h.indexOf('id="ops-menu"'), h.indexOf("</div>", h.indexOf('class="ops-more-views"') + 1) + 6);
  const tileHrefs = h => [...moreOf(h).matchAll(/class="ops-more-tile[^"]*"\s*href="([^"]+)"/g)].map(m => m[1]);
  const office = api.opsNavHtml("assign", "office"), admin = api.opsNavHtml("myroute", "admin");
  ok(JSON.stringify(tabHrefs(office)) === JSON.stringify(["ops-assign.html", "ops-myroute.html", "ops-calendar.html", "projections.html"]),
    "office (Jim, Erin): Assign, My Route, Calendar, Projections");
  ok(JSON.stringify(tabHrefs(admin)) === JSON.stringify(["ops-myroute.html", "ops-assign.html", "ops-calendar.html"]),
    "admin (Sarge): My Route, Assign, Calendar");
  ok(/ops-tab ops-tab-more[^"]*" data-ops-menu[^]*<span>More<\/span>/.test(barOf(office)) && barOf(office).includes("ops-tabbar-5"),
    "office: More is the fifth tab, the bar's words one size smaller");
  ok(JSON.stringify(tileHrefs(office)) === JSON.stringify(["ops-outgoing.html", "ops-time.html", "index.html", "region.html", "year.html",
    "customers.html", "ops-inactive.html", "schmootz.html", "about.html"]), "office: More's tiles in Jim's order, Historical's three as tiles");
  ok(JSON.stringify(tileHrefs(admin)) === JSON.stringify(["ops-outgoing.html", "ops-time.html", "ops-inactive.html", "index.html", "projections.html",
    "region.html", "year.html", "customers.html", "schmootz.html", "about.html"]), "admin: More's tiles in the menu's order");
  ok(!/data-ops-menu-group|ops-menu-group|▸/.test(moreOf(office)), "More opens nothing inside itself: no dropdown to move a row");
  ok(/ops-tab-more active/.test(api.opsNavHtml("inactive", "office")) && /ops-more-tile active"\s*href="ops-inactive\.html"/.test(api.opsNavHtml("inactive", "office")),
    "on Inactive, More is blue and its tile marked");
  ok(!/ops-tab-more active/.test(office) && !/ops-tab-more active/.test(api.opsNavHtml("projections", "office")),
    "on one of the tabs, More is not marked");
  const sj = api.opsNavHtml("assign", "manager");
  ok(JSON.stringify(tabHrefs(sj)) === JSON.stringify(tabHrefs(office)) && JSON.stringify(tileHrefs(sj)) === JSON.stringify(tileHrefs(office)),
    "SJ: Jim's tabs and Jim's More tiles (Jim, 2026-12-22)");
  for (const [role, want] of [["driver", ["ops-myroute.html", "ops-outgoing.html", "ops-time.html", "index.html"]],
    ["driver_basic", ["ops-myroute.html", "ops-outgoing.html", "ops-time.html", "index.html"]]]) {
    const h = api.opsNavHtml("myroute", role);
    ok(JSON.stringify(tabHrefs(h)) === JSON.stringify(want) && !h.includes("ops-tab-more") && h.includes("ops-tabbar-5") === (want.length >= 5),
      `${role}: ${want.join(", ")} in the bar, no More`);
    ok(!/<svg[^>]*><\/svg>/.test(barOf(h)), `${role}: every tab has its icon`);
  }
  ok(typeof api.opsBottomBarHeight === "function", "My Route's drag scrolls above the bar (opsBottomBarHeight)");

  // The dashboard pages' copy (dash-search.js) matches OPS_VIEWS, OPS_NAV and the icons.
  const dash = fs.readFileSync("dash-search.js", "utf8");
  const lit = name => new Function(`return ${dash.match(new RegExp(`const ${name} = (\\{[^]*?\\});\\n`))[1]}`)();
  const tabSets = lit("TAB_SETS"), moreSets = lit("MORE_SETS"), tabHref = lit("TAB_HREF"), icons = lit("TAB_ICONS"), items = lit("MORE_ITEMS");
  for (const role of Object.keys(api.OPS_VIEWS)) {
    const v = api.opsView(role);
    ok(JSON.stringify(tabSets[role]) === JSON.stringify(v.tabs), `dash-search.js: ${role}'s tabs match OPS_VIEWS`);
    ok(JSON.stringify(moreSets[role] || null) === JSON.stringify(v.more), `dash-search.js: ${role}'s More matches OPS_VIEWS`);
  }
  const byKey = api.OPS_NAV_BY_KEY;
  ok(Object.entries(tabHref).every(([k, [label, href]]) => byKey.get(k).href === href && (byKey.get(k).short || byKey.get(k).label) === label),
    "dash-search.js: the tabs' names and pages match OPS_NAV");
  ok(Object.entries(items).every(([k, [label, href, subs]]) => subs
    ? JSON.stringify(subs) === JSON.stringify(byKey.get(k).children.map(c => [c.label, c.href]))
    : byKey.get(k).href === href && byKey.get(k).label === label), "dash-search.js: More's pages match OPS_NAV");
  ok(JSON.stringify(icons) === JSON.stringify(api.OPS_TAB_ICONS), "dash-search.js: the icons match ops-common.js");
  ok(/if \(file === FRAME \|\|/.test(dash) && /const FRAME = "search-frame\.html"/.test(dash), "dash-search.js: no bar inside the search frame (search-frame.html loads it)");
  const css = fs.readFileSync("ops.css", "utf8");
  ok(/\.ops-assign-bar \{ bottom: var\(--ops-lift\)/.test(css) && /\.ops-undo, html\.ops-tabbar-on \.ops-hold-note \{ bottom: calc\(var\(--ops-lift\)/.test(css),
    "the bars pinned to the foot ride above the tab bar");
  ok(/html\.ops-typing \.ops-tabbar/.test(css) && /html\.dash-typing \.dash-tabbar/.test(fs.readFileSync("dash-search.css", "utf8")),
    "while typing on a phone the bar steps aside, on both kinds of page");
}
ok(/logo-hdr\.png" width="210" height="150"/.test(nav), "the header logo is the small copy, its size fixed");

// ── Views by role (Sarge and Jim, 2026-12-15; OPS_VIEWS) ──
{
  const tabsOf = html => [...html.matchAll(/class="ops-hdr-tab[^"]*"/g)].length;
  const office = api.opsNavHtml("myroute", "office");
  ok(office.includes("data-ops-menu") && tabsOf(office) === 4, "office: four tabs and More");
  for (const [role, n, not] of [["driver", 4, /ops-assign\.html|ops-calendar|Projections|Inactive|Schmutz|region\.html|year\.html|about\.html|customers\.html/],
    ["driver_basic", 4, /ops-assign\.html|ops-calendar|Projections|Inactive|Schmutz|region\.html|year\.html|about\.html|customers\.html/]]) {
    const h = api.opsNavHtml("myroute", role);
    ok(tabsOf(h) === n && h.includes("data-ops-search-open"), `${role}: ${n} tabs and search`);
    ok(!h.includes("data-ops-menu") && !h.includes('id="ops-menu"') && !not.test(h), `${role}: no menu and no other links`);
    ok(!h.includes("ops-preview") && !h.includes("data-ops-view-as"), `${role}: no View as, no preview strip`);
  }
  ok(api.opsNavHtml("myroute").includes("data-ops-menu"), "a device that does not know the role draws the office header");
  memory["bbb-gate-role"] = "driver";
  ok(!api.opsNavHtml("myroute").includes("data-ops-menu"), "the role kept on the device picks the driver header, no flash");
  delete memory["bbb-gate-role"];
  memory["bbb-ops-shared-cache-v1"] = JSON.stringify({ user_id: "u", person: { name: "SJ", role: "manager" }, store: {} });
  ok(api.opsViewRole() === "manager", "before that, the device's copy of the rows says the role");
  delete memory["bbb-ops-shared-cache-v1"];

  // View as: Sarge and Jim only; the preview strip with Exit; a driver cannot preview anything.
  memory["bbb-gate-role"] = "office";
  ok(/data-ops-view-as="manager"[^]*SJ[^]*data-ops-view-as="driver"[^]*Patrick[^]*data-ops-view-as="driver_basic"[^]*Greg/.test(api.opsNavHtml("myroute")),
    "office: View as SJ, Patrick and Greg in the menu");
  memory["bbb-gate-role"] = "manager";
  ok(!api.opsNavHtml("myroute").includes("data-ops-view-as"), "SJ has More but no View as (Sarge, 2026-12-22)");
  memory["bbb-gate-role"] = "office";
  memory["bbb-view-as"] = "driver";
  const pv = api.opsNavHtml("myroute");
  ok(api.opsViewRole() === "driver" && !pv.includes("data-ops-menu") && /Viewing as\s*<b>Patrick<\/b>[^]*data-ops-view-as=""/.test(pv),
    "previewing Patrick: his header, and a strip saying so with Exit");
  ok(!api.opsShowProjections() && !api.opsPageAllowed("ops-assign.html") && api.opsPageAllowed("ops-outgoing.html?x=1"),
    "previewing Patrick follows his rules: no projections, no Assign");
  memory["bbb-gate-role"] = "driver";
  ok(api.opsViewRole() === "driver" && !api.opsNavHtml("myroute").includes("ops-preview"), "a driver's own view never shows the strip");
  memory["bbb-view-as"] = "manager";
  ok(api.opsViewRole() === "driver", "a driver cannot switch to another view");
  memory["bbb-gate-role"] = "admin";
  ok(api.opsViewRole() === "manager" && api.opsShowProjections() === false && api.opsPageAllowed("projections.html"),
    "previewing SJ: no projections, every page still opens");
  delete memory["bbb-view-as"]; delete memory["bbb-gate-role"];

  // Pages: the drivers' lists are the same in site-gate.js, which sends them away from any other page.
  const gate = fs.readFileSync("site-gate.js", "utf8");
  const g = new Function("window", gate.replace(/^gateKeepToAllowedPages\(\);$/m, "") + "\nreturn { gateViewRole, GATE_PAGES, GATE_NAV, gateNavHtml, gatePageAllowed };")(window);
  const gateView = g.gateViewRole;
  for (const [role, v] of Object.entries(api.OPS_VIEWS)) {
    ok(JSON.stringify(g.GATE_PAGES[role] || null) === JSON.stringify(v.pages), `site-gate.js's pages for ${role} match OPS_VIEWS`);
  }
  for (const role of ["driver", "driver_basic"]) {
    ok(JSON.stringify(g.GATE_NAV[role]) === JSON.stringify(api.OPS_VIEWS[role].tabs.map(k => [k, api.OPS_NAV_BY_KEY.get(k).label, api.OPS_NAV_BY_KEY.get(k).href])),
      `the dashboard pages' top links for ${role} are the same as the tabs`);
    memory["bbb-gate-role"] = role;
    ok(/index\.html" class="active"/.test(g.gateNavHtml("dashboard")) && !/customers|region|year|projections|about|schmootz/.test(g.gateNavHtml("dashboard")),
      `${role}'s dashboard nav: no other dashboard pages`);
    ok(!g.gatePageAllowed("former.html") && g.gatePageAllowed("town.html"), `${role}: year.html leaves former customers as text`);
  }
  for (const role of ["admin", "office", "manager"]) { memory["bbb-gate-role"] = role; ok(g.gateNavHtml("dashboard") === "", `${role}: the full dashboard nav`); }
  delete memory["bbb-gate-role"];
  for (const [real, as] of [["office", "driver"], ["admin", "manager"], ["driver", "manager"], ["manager", "driver"], ["office", "driver_basic"], ["driver_basic", "manager"], ["office", null], [null, "driver"]]) {
    if (real) memory["bbb-gate-role"] = real; else delete memory["bbb-gate-role"];
    if (as) memory["bbb-view-as"] = as; else delete memory["bbb-view-as"];
    const opsSide = real ? api.opsViewRole() : null;
    ok(gateView() === opsSide, `site-gate and ops-common agree on the view for ${real} viewing as ${as}`);
  }
  delete memory["bbb-view-as"]; delete memory["bbb-gate-role"];
  for (const page of ["projections.html", "schmootz.html", "about.html", "ops-assign.html", "ops-calendar.html", "ops-inactive.html", "planner.html"]) {
    ok(!api.opsPageAllowed(page, "driver") && !api.opsPageAllowed(page, "driver_basic") && api.opsPageAllowed(page, "manager"),
      `${page}: closed to both drivers, open to SJ`);
  }
  for (const role of ["driver", "driver_basic"]) {
    for (const page of ["region.html?region=Central", "year.html", "town.html?town=Barre"]) {
      ok(api.opsPageAllowed(page, role) && !api.opsPageSearchable(page, role) && api.opsPageSearchable(page, "manager"),
        `${page}: ${role} by a link only, never by search`);
    }
    for (const page of ["customers.html", "former.html"]) ok(!api.opsPageAllowed(page, role), `${page}: closed to ${role}`);
    ok(api.opsPageSearchable("index.html", role), `${role}'s search finds Dashboard`);
  }

  // Maps and Call ▾ by view (Jim, 2026-12-22).
  for (const [role, host] of [["admin", "www.google.com"], ["office", "www.google.com"], ["manager", "maps.apple.com"],
    ["driver", "www.google.com"], ["driver_basic", "www.google.com"]]) {
    const url = new URL(api.opsMapsUrl("1 Main St, Barre & Co", role));
    ok(url.host === host && [...url.searchParams.values()].includes("1 Main St, Barre & Co"), `${role}: directions open ${host}`);
  }
  ok(api.opsMapsUrl("", "driver") === null, "no address, no maps link");
  const phones = ["Jim", "SJ", "Sarge", "Patrick", "Greg", "Towing"].map(name => ({ name, phone: "+18025550100" }));
  for (const [role, want] of [["manager", "Jim,Patrick,Greg,Towing"], ["driver", "SJ,Jim,Patrick,Greg,Towing"], ["driver_basic", "SJ,Jim,Patrick,Towing"],
    ["office", "SJ,Jim,Patrick,Greg,Towing"], ["admin", "SJ,Jim,Patrick,Greg"]]) {
    ok(api.opsCallList(phones, role).map(p => p.name).join() === want, `${role}: Call is ${want}`);
  }
  ok(api.opsCallList(phones.slice(0, 2), "driver").length === 2, "a name with no number yet is left out of Call");
  for (const f of ["ops-myroute.html", "ops-customer.html"]) {
    ok(!/google\.com\/maps|maps\.apple/.test(fs.readFileSync(f, "utf8")), `${f}: every maps link goes through opsMapsUrl`);
  }
  ok(api.OPS_VIEWS.manager.stats === "actuals" && !api.OPS_VIEWS.driver.stats && !api.OPS_VIEWS.driver_basic.stats,
    "Stats: SJ's has averages only, the drivers have none");
  // Every page loads site-gate.js, so the redirect covers them all.
  for (const f of fs.readdirSync(".").filter(f => f.endsWith(".html") && !f.startsWith("ops-myroute-phone"))) {
    const h = fs.readFileSync(f, "utf8");
    if (/<script[^>]+src="(ops-common|dashboard-utils)\.js/.test(h)) ok(/src="site-gate\.js/.test(h), `${f} loads site-gate.js`);
  }

  // Search: a driver finds only the driver's own tabs' pages; SJ finds everything.
  const search = fs.readFileSync("ops-search.js", "utf8");
  ok(/OPS_SEARCH_PAGES\.filter\(p => opsPageSearchable\(p\.href\)\)/.test(search) && /opsSearchPlaces\(customers, d\.index\)\.filter\(p => opsPageSearchable\(p\.href\)\)/.test(search) &&
    /OPS_SEARCH_ACTIONS\.filter\(a => \(!a\.href \|\| opsPageAllowed\(a\.href\)\)\s+&& !\(a\.act === "newroute" && opsRoutesGoOnly\(\)\)\)/.test(search),
    "search lists only the pages and actions the view may open (no New route for a driver, who cannot name or fill one)");

  // Projections hidden: "(300)", no ~gallons, no colour, no [days].
  const row = api.buildIndex(JSON.parse(fs.readFileSync("oil_projections.json", "utf8")).customers);
  const proj = [...row.values()].find(r => r.days_until_75 !== null && r.days_until_75 !== undefined && r.projected_gal);
  const full = api.stopFiguresHtml(proj, 300);
  memory["bbb-gate-role"] = "driver";
  const plain = api.stopFiguresHtml(proj, 300);
  ok(full.includes("~") && !plain.includes("~") && !plain.includes("ops-fill") && />\(300\)<\/span>$/.test(plain) && !plain.includes("ops-days"),
    "driver: stop figures are (capacity) alone, no projected gallons, no days");
  memory["bbb-gate-role"] = "manager";
  ok(api.stopFiguresHtml(proj, 300) === plain, "SJ: the same");
  // The [days]: Sarge and Jim only (Sarge, 2026-12-30). Erin shares Jim's role, so by name.
  for (const [role, name, as, want] of [["admin", "Sarge", null, true], ["office", "Jim", null, true], ["office", "Erin", null, false],
    ["office", null, null, false], ["manager", "SJ", null, false], ["driver", "Patrick", null, false], ["driver_basic", "Greg", null, false],
    ["admin", "Sarge", "manager", false], ["office", "Jim", "driver", false]]) {
    memory["bbb-gate-role"] = role; api.setPerson(name);
    if (as) memory["bbb-view-as"] = as; else delete memory["bbb-view-as"];
    const figs = api.stopFiguresHtml(proj, 300);
    ok(api.opsShowDays() === want && figs.includes("ops-days") === want && (as || !["admin", "office"].includes(role) || figs.includes("~")),
      `${name || "name not known"} (${role}${as ? `, viewing as ${as}` : ""}): days ${want ? "shown" : "hidden"}`);
  }
  delete memory["bbb-view-as"]; delete memory["bbb-gate-role"]; api.setPerson(null);
  for (const f of ["ops-myroute.html", "ops-assign.html", "ops-search.js", "ops-customer.html"]) {
    ok(fs.readFileSync(f, "utf8").includes("opsShowProjections()"), `${f} checks opsShowProjections() before a projected figure`);
  }
  // The drivers' route list (Sarge, 2026-12-29): a bar opens the active route; nothing on it sets or changes a route.
  {
    const page = fs.readFileSync("ops-myroute.html", "utf8");
    const fn = name => { const at = page.indexOf(`function ${name}(`); return page.slice(at, page.indexOf("\n}\n", at) + 2); };
    const go = new Function("escapeHtml", "crewHtml", "routeDot", `${fn("routeGoHtml")}; return routeGoHtml;`)(
      t => String(t), () => "<i>Patrick</i>", id => `[dot ${id}]`);
    const bar = go({ route_id: 14, name: "Central" }, "11 stops · ~700 gal");
    ok(/^<button[^>]*data-act="set" data-route="14"/.test(bar) && bar.includes("11 stops · ~700 gal") && bar.includes("Patrick"),
      "a driver's route bar: total and crew, the whole bar opening the active route");
    ok(!/›|Go|<details|<select|route-menu|data-drag|data-add-search/.test(bar), "with no unfolding, pickers, menu or stops to move");
    ok(bar.includes("[dot 14]Central"), "the waiting-note dot goes by the title");
    for (const [role, want] of [["driver", true], ["driver_basic", true], ["manager", false], ["office", false], ["admin", false]]) {
      memory["bbb-gate-role"] = role;
      ok(api.opsRoutesGoOnly() === want, `${role}: route list ${want ? "only opens the active route" : "unfolds as before"}`);
      const empties = role === "admin" || role === "office";
      ok(api.opsShowEmptyRoutes() === empties, `${role}: routes with no stops are ${empties ? "listed" : "left out"}`);
    }
    delete memory["bbb-gate-role"];
  }
  // My Route's route totals show in every view; the stops' own estimates do not (Sarge, 2026-12-23).
  const mr = fs.readFileSync("ops-myroute.html", "utf8");
  const body = name => { const at = mr.indexOf(`function ${name}(`); return mr.slice(at, mr.indexOf("\n}\n", at)); };
  for (const name of ["routeTotalHtml", "routeHtml", "renderDriver"]) {
    ok(/formatWhole\((live|totals)\.projected\)/.test(body(name)) && !body(name).includes("opsShowProjections"),
      `${name}: the route's projected total shows in every view`);
  }
  ok(body("addMatchesHtml").includes("opsShowProjections()"), "Add stop's matches keep a stop's estimate to the views that have it");
}

// ── My Route's list leaves out finished stops; the active route keeps them (Sarge, 2026-12-30) ──
{
  const c = (id, name = `C${id}`) => ({ customer_id: id, name, capacity: 100, must_get: false });
  const s = { routes: { 4: [1, 2, 3, 4, 5].map(n => c(n)), 7: [c(1)], 9: [c(1)], 15: [c(1), c(2)], "-5": [c(1), c(2)] },
    newRoutes: [{ route_id: -5, name: "Swap tote" }], collections: [], tasks: [], added: [], oilLeft: [], trucks: {}, drivers: {}, nextId: -50, my: { routeId: 4 } };
  const on = (r, id) => api.stopFinished(s, r, id);
  ok(!on(4, 1), "a stop with nothing logged is still to do");
  api.recordCollection(s, c(1), 50);
  ok(on(4, 1) && on(7, 1), "gallons finish it on every oil route it is on");
  ok(!on(9, 1) && !on(15, 1) && !on(-5, 1), "an oil pickup does not finish a tote route's job there");
  ok(s.routes[4].length === 5, "a finished stop is still on its route, for the active route");
  api.clearTodaysEntry(s, 1);
  ok(!on(4, 1), "Edit / Undo of the entry puts it back on the list");
  api.recordCollection(s, c(1), 1);
  ok(on(4, 1), "an Empty finishes it");
  api.clearTodaysEntry(s, 1);
  api.recordTheft(s, c(1), 0, "");
  ok(on(4, 1), "a theft finishes it");
  s.collections[0].date = "2026-01-01";
  ok(!on(4, 1), "an entry of an earlier day does not");
  s.collections = [];
  api.recordCollection(s, c(1), 2, { active: true });
  ok(on(4, 1) && !on(7, 1), "a sign-up call logged on the active route finishes the stop there");
  s.collections = [];
  api.recordTheft(s, c(2), 2, "");
  ok(on(4, 2), "a theft of 2 gallons is no sign-up call");
  s.collections = [];
  api.recordCollection(s, c(3), 2);   // typed in search, with route 4 set as My Route
  ok(!on(4, 3) && s.collections[0].route_id === null, "one typed elsewhere does not, and carries no route");
  api.recordCollection(s, c(3), 1);
  ok(on(4, 3) && s.collections[0].route_id === 4, "corrected to Empty, it finishes the stop and takes its route");
  s.my = { routeId: 4 };
  // Put on after today's entry: for the next visit, so still to do; and assigning a finished stop again puts it on afresh.
  s.collections = [];
  api.recordCollection(s, c(1), 50);
  const early = new Date(Date.now() - 60000).toISOString(), late = new Date(Date.now() + 60000).toISOString();
  s.routes[4][0].on_at = early; s.routes[7][0].on_at = late;
  ok(on(4, 1) && !on(7, 1), "only an entry made after the stop went on the route finishes it");
  s.collections[0].at = new Date(Date.now() - 1000).toISOString();
  ok(api.assignToRoute(s, 4, [c(1)], false) === 1 && !on(4, 1) && s.routes[4].length === 5 && s.routes[4][4].customer_id === 1,
    "assigning a finished stop again puts it back to do, at the end, once");
  ok(api.assignToRoute(s, 4, [c(1)], false) === 0, "one still to do is skipped as before");
  api.clearTodaysEntry(s, 1);
  api.recordCollection(s, c(1), 55, { active: true });
  ok(!on(4, 1), "correcting today's entry with Edit does not finish the stop put on since");
  s.routes[4] = [1, 2, 3, 4, 5].map(n => c(n)); s.routes[7] = [c(1)];
  s.collections = [];
  api.recordOilLeft(s, c(2), 40);
  ok(!on(4, 2), "Oil Left alone leaves it to do");
  api.recordDrop(s, c(2), 4);
  ok(!on(4, 2) && on(15, 2) && on(-5, 2), "a barrel drop finishes Drop tote and Swap tote, not the oil stop");
  s.tasks.push({ client_id: "x", kind: "barrel_replace", route_id: -5, customer_id: 2, done_at: null, removed_at: null });
  ok(!on(-5, 2), "a Replace still open keeps it on Swap tote");
  s.tasks = [];
  api.recordReplace(s, c(2)); api.clearReplace(s, 2);
  ok(s.routes["-5"].some(x => x.customer_id === 2), "Undo of Replace leaves a finished stop that was on Swap tote before");
  s.my = { routeId: 9 };
  api.recordCollection(s, c(1), 1);
  ok(on(9, 1), "an entry made on Pickup tote finishes it there");

  // Reordering what is left: finished stops keep their places and none is lost.
  const ids = list => list.map(x => x.customer_id).join();
  const five = s.routes[4];
  ok(ids(api.reorderStops(five, [5, 1, 3])) === "5,2,1,4,3", "reordering 1, 3, 5 leaves 2 and 4 in place");
  ok(ids(api.reorderStops(five, [3, 99, 1])) === "3,2,1,4,5", "a stop taken off meanwhile is skipped");
  ok(ids(five) === "1,2,3,4,5", "the route given is not changed in place");

  // The page's own list, with its route's stops 1 and 3 logged.
  const mr = fs.readFileSync("ops-myroute.html", "utf8");
  const fn = name => { const at = mr.indexOf(`function ${name}(`); return mr.slice(at, mr.indexOf("\n}\n", at) + 3); };
  const page = new Function("window", code + `
    let store, ticked = null, lastMoved = null, naming = null, routeMenu = null, openRoutes = new Set([4]), addSearch = {}, removed = null, routeUndo = null, openDetails = null, footBar = null;
    let data = { index: new Map(), snap: { assign_list: [] } }, UNDO_MS = 1, tasksReady = true;
    const noteDot = () => "", routeDot = () => "", routeNoteHtml = () => "", routeNoteEdit = null, listTasksHtml = () => "", render = () => {}, undoExpired = () => {};
    ${["stopLabelHtml", "stopCardsHtml", "tidyTicks", "addMatchesHtml", "routeTotalHtml", "crewHtml", "driverNames", "pickHtml", "routeGoHtml", "routeHtml", "routeMenuHtml", "addSearchHtml", "onAct"].map(fn).join("\n")}
    return { set: v => { store = v; }, routeHtml, onAct, addMatchesHtml, search: v => { addSearch[4] = v; }, tick: v => { ticked = v; tidyTicks(); return ticked; }, stop: () => clearTimeout(removed && removed.timer) };`)(window);
  s.collections = []; s.my = { routeId: 4 };
  api.recordCollection(s, c(1), 50); api.recordCollection(s, c(3), 1);
  s.my = null;
  page.set(s);
  const route = { route_id: 4, name: "Stowe/Waterbury" };
  const html = page.routeHtml(route);
  ok([...html.matchAll(/data-drag="(\d)"[^>]*data-cid="(\d)"/g)].map(m => m[1] + ":" + m[2]).join() === "0:2,1:4,2:5", "the list shows only the stops left");
  ok(html.includes("3 of 5 left") && html.includes("2 done today"), "its heading says how many are left");
  ok(!page.tick({ route: 4, ids: new Set([1]) }) && page.tick({ route: 4, ids: new Set([1, 2]) }).ids.size === 1, "a ticked stop logged meanwhile is unticked");
  s.added = [{ customer_id: 1, name: "C1" }, { customer_id: 2, name: "C2" }];
  page.search("C1");
  ok(/data-id="1"/.test(page.addMatchesHtml(4)) && /done today, add again/.test(page.addMatchesHtml(4)), "searching a finished stop offers it again");
  page.search("C2");
  ok(/No match/.test(page.addMatchesHtml(4)), "one still to do is not offered twice");
  page.onAct({ dataset: { act: "remove", route: "4", id: "4" } });
  ok(ids(s.routes[4]) === "1,2,3,5", "Remove takes off the stop shown, not the one at its line number");
  page.onAct({ dataset: { act: "unremove" } });
  page.stop();
  ok(ids(s.routes[4]) === "1,2,3,4,5", "Undo puts it back in its own place");
  s.my = { routeId: 4 };
  [2, 4, 5].forEach(n => api.recordCollection(s, c(n), 10));
  s.my = null;
  const done = page.routeHtml(route);
  ok(html.includes("~50 gal") && /All 5 done · 80 gal/.test(done) && done.includes("Total 80 gal") && !done.includes("~"),
    "the ~ goes once every stop is done: the total is no longer an estimate");
  ok(done.includes("All 5 done") && !done.includes("data-drag") && !/data-act="set"[^>]*disabled/.test(done) && !done.includes("No stops."),
    "a finished route stays listed, with no stops, and still opens");
  ok(/const count = r => storeStops\(store, r\.route_id\)\.length/.test(fn("renderList")), "a finished route is never filed under Routes with no stops");
  ok(!/stopFinished/.test(fn("renderDriver")), "the active route hides nothing");
}

// ── Dashboard nav (dashboard-utils.js navHtml) ──
{
  const dnav = new Function("window", code + "\nreturn navHtml;")(window)("region", 2026, "Central");
  const top = dnav.replace(/<span\s+class="nav-group-menu"[^]*?<\/span><\/span>/, "");
  ok((top.match(/<a /g) || []).length === 5 && /Historical/.test(top) && /Ops<\/a><a href="about.html">About<\/a>$/.test(top),
    "dashboard nav: five links and Historical, About last");
  ok(/nav-group-btn active[^]*class="nav-group-menu" hidden><a href="region\.html\?region=Central" class="active">Regions/.test(dnav),
    "Historical holds Regions, Years and Customers, marked when one of them is open");
  ok(/<a href="ops-myroute\.html" class="nav-ops">Ops<\/a>/.test(dnav) &&
    /<a href="ops-myroute\.html" class="nav-ops">Ops<\/a>/.test(fs.readFileSync("index.html", "utf8")),
    "Ops opens My Route, from every dashboard page and the homepage");
}

// ── Search (ops-search.js) ──
{
  const doc = { getElementById: () => null, activeElement: null };
  const searchCode = code + "\n" + fs.readFileSync("ops-search.js", "utf8");
  const s = new Function("window", "document", searchCode + `
    return { opsSearchResults, opsInactiveAccounts, opsMatchTier, opsNorm, opsSearchRouteOptions, opsSearchAssign,
      opsSearchPick, opsRecentIds, opsSearchListHtml, state: () => opsSearch, freshStore, loadStore, saveStore, storeStops, buildIndex,
      opsRouteList };`)(window, doc);
  const hist = JSON.parse(fs.readFileSync("customer_history.json", "utf8"));
  const proj = JSON.parse(fs.readFileSync("oil_projections.json", "utf8"));
  const index = s.buildIndex(proj.customers);
  const d = { snap, index, hist, urgency: new Map(proj.customers.filter(c => c.section === "ranked").map((c, i) => [c.id, i])) };
  const store = s.freshStore(snap);
  const assignIds = new Set(snap.assign_list.map(a => a.customer_id));
  const roster = JSON.parse(fs.readFileSync("oil_collections.json", "utf8")).customers;
  const inactive = s.opsInactiveAccounts(hist, assignIds, store);
  const expected = roster.filter(c => !assignIds.has(c.customer_id)).length;
  ok(inactive.length === expected, `Inactive lists every roster account off the Assign list (${inactive.length} of ${expected})`);
  ok(inactive.every(r => r.name && "ended" in r), "each inactive account has a name and how it ended");
  // Jim, 2026-12-15: an old account of a business still collected elsewhere showed the
  // business's recent pickup and "Unclassified", so it read as active.
  const carriedOn = inactive.filter(r => r.next);
  ok(carriedOn.length > 0 && carriedOn.every(r => (r.ended === "moved" || r.ended === "continued") && !assignIds.has(r.id)),
    `an old account of a continuing business shows its own ending and successor (${carriedOn.length})`);
  const eraLast = new Map();
  hist.eras.forEach(e => { if ((e.last_pickup || "") > (eraLast.get(e.customer_id) || "")) eraLast.set(e.customer_id, e.last_pickup); });
  ok(inactive.every(r => !r.last || !eraLast.has(r.id) || r.last <= eraLast.get(r.id)),
    "an inactive account's last pickup is its own, never a later account's");

  ok(s.opsNorm("Ken’s Pizza-Shelburne") === "kens pizza shelburne", "search ignores case, accents and punctuation");
  ok(s.opsMatchTier("pizza", ["Pizza Hut Berlin"]) === 0 && s.opsMatchTier("hut", ["Pizza Hut Berlin"]) === 1 &&
    s.opsMatchTier("zza", ["Pizza Hut Berlin"]) === 2 && s.opsMatchTier("berlin", ["Pho"], ["Berlin"]) === 3,
    "tiers: name starts, a word starts, anywhere, the town");
  ok(s.opsMatchTier("hardwik", ["Hardwick House of Pizza"]) === null &&
    s.opsMatchTier("hardwik", ["Hardwick House of Pizza"], [], { typos: true }) === 4,
    "one typo is forgiven only when asked for");
  ok(s.opsMatchTier("hrd", ["Hardwick"], [], { typos: true }) === null, "no typos under 4 letters");

  const first = snap.assign_list.find(a => a.name && d.index.get(a.customer_id));
  const byId = s.opsSearchResults(String(first.customer_id), d, store);
  ok(byId.customers[0] && byId.customers[0].id === first.customer_id, "a customer number finds that customer first");
  const pizza = s.opsSearchResults("pizza", d, store);
  ok(pizza.customers.length > 0 && !pizza.typos, "a plain search finds customers, no typos");
  const east = s.opsSearchResults("east", d, store).customers;
  const tierOf = c => s.opsMatchTier("east", [c.name], [c.town]);
  ok(east.every((c, i) => i === 0 || tierOf(east[i - 1]) < tierOf(c) || east[i - 1].active >= c.active),
    "within a tier, active customers come before inactive ones");
  const cal = s.opsSearchResults("cal", d, store);
  ok(cal.pages.map(p => p.label).join() === "Calendar", "pages match from a word's start (cal is not in historical)");
  ok(s.opsSearchResults("calender", d, store).typos && s.opsSearchResults("calender", d, store).pages[0].label === "Calendar",
    "a misspelt page is a close match");
  ok(s.opsSearchResults("schmootz", d, store).pages[0].label === "Schmutz", "an alias finds its page");
  const withPeople = { ...d, people: [{ name: "Jim", role: "Owner", phone: "+18025550100" },
    { name: "Patrick", role: "Driver", phone: "+18025550102" }] };
  ok(s.opsSearchResults("jim", withPeople, store).people.map(p => p.name).join() === "Jim", "people are found by name");
  ok(s.opsSearchResults("driver", withPeople, store).people.length === 0, "not by role");
  const someRoute = snap.route_names.find(r => r.name.length > 4);
  ok(s.opsSearchResults(someRoute.name.slice(0, 4), d, store).routes.length > 0, "route names are found");

  // + : the route set as My Route is offered first, and Assign puts the stop at the end.
  const st = s.state();
  st.data = d;
  const target = snap.routes.find(r => r.stops.length > 1);
  const saved = s.freshStore(snap);
  saved.my = { routeId: target.route_id };
  s.saveStore(saved);
  const loose = snap.assign_list.find(a => a.name && !snap.routes.some(r => r.stops.some(x => x.customer_id === a.customer_id)));
  s.opsSearchPick(loose.customer_id);
  ok(st.route === String(target.route_id), "the bar starts on the route set as My Route");
  const html = s.opsSearchRouteOptions(s.opsRouteList(snap, s.loadStore(snap)), s.loadStore(snap));
  ok(html.indexOf('label="My Route"') > -1 && html.indexOf('label="My Route"') < html.indexOf('label="Other routes"') &&
    html.indexOf("+ Add Route") > html.indexOf('label="Other routes"') && html.includes("+ Task"),
    "My Route first, then the other routes, then + Add Route and + Task");
  const before = s.storeStops(s.loadStore(snap), target.route_id).length;
  st.must = true;
  s.opsSearchAssign();
  const after = s.storeStops(s.loadStore(snap), target.route_id);
  ok(after.length === before + 1 && after[after.length - 1].customer_id === loose.customer_id && after[after.length - 1].must_get,
    "Assign adds the customer at the end of the chosen route, with Must get");
  ok(/Added .* \(stop \d+\)/.test(st.flash) && s.opsRecentIds()[0] === loose.customer_id, "it says so, and the customer is recent");
  {
    const key = "bbb-ops-search-recent";
    const kept = memory[key];
    const day = 24 * 60 * 60 * 1000;
    memory[key] = JSON.stringify([{ id: 7, t: Date.now() - day + 60000 }, { id: 8, t: Date.now() - day - 60000 }, 9]);
    ok(s.opsRecentIds().join() === "7", "a recent customer drops off a day after it was last used; an old plain id is dropped");
    memory[key] = kept;
  }
  {
    // The first 30 customers, then Show all (Sarge, 2026-12-14): "a" matched 706 and drew them all per keystroke.
    st.q = "a";
    st.showAll = false;
    const all = s.opsSearchResults("a", d, s.loadStore(snap)).customers.length;
    const capped = s.opsSearchListHtml();
    ok(all > 30 && (capped.match(/data-s-row=/g) || []).length === 30 && /data-s-more>Show all [\d,]+ customers</.test(capped) &&
      capped.includes(`Customers · ${all}`), `a query lists its first 30 customers of ${all}, then Show all; the heading keeps the count`);
    st.showAll = true;
    ok((s.opsSearchListHtml().match(/data-s-row=/g) || []).length === all && !s.opsSearchListHtml().includes("data-s-more"),
      "Show all lists every one");
    const some = s.opsSearchResults("a", d, s.loadStore(snap)).customers.find(c => c.active);
    st.picked = some.id;
    st.showAll = false;
    ok((s.opsSearchListHtml().match(/data-s-row=/g) || []).length === 30, "with a + bar open the list stays unrolled behind it");
    st.picked = null;
    st.q = "";
    st.showAll = false;
    const typing = fs.readFileSync("ops-search.js", "utf8").match(/input\.addEventListener\("input", \(\) => \{[^]*?\n  \}\);/)[0];
    ok(/opsSearch\.picked = null/.test(typing) && /showAll = false/.test(typing),
      "typing in the box closes an open + bar, and starts a fresh 30");
  }
  s.opsSearchPick(loose.customer_id);
  s.opsSearchAssign();
  ok(s.storeStops(s.loadStore(snap), target.route_id).length === before + 1 && /already on/.test(st.flash),
    "adding it again changes nothing");
  const onNow = s.opsSearchResults(loose.name, d, s.loadStore(snap)).customers.find(c => c.id === loose.customer_id);
  ok(!!onNow, "it is still found");
}

// ── Calendar ──
const calHtml = fs.readFileSync("ops-calendar.html", "utf8");
const calScript = calHtml.slice(calHtml.indexOf("<script>\n/*") + 8, calHtml.lastIndexOf("</script>"))
  .replace(/\n\s*init\(\);\s*$/, "\n");
const cal = new Function("window", "document", code + "\n" + calScript + `
  opsStoreSince = () => "2026-10-31";
  return { signOut() { opsDb = null; }, loadOlder(d, rows) { opsSiteDay = async () => rows; return loadOlderDay(d); }, dayGallons, indexCollections, opsPickupRecords, parseNonPickups, set(b) { byDay = b; }, monthTotal, shiftMonth, gridHtml,
    shiftAnchor, anchorLabel, monthOptions, setStore(s) { store = s; }, dayGroups, dayHtml,
    setDay(d, rows, codes, siteRows, drivers, sn) {
      byDay = rows.length ? new Map([[d, { gallons: rows.reduce((s, r) => s + r.gallons, 0), rows }]]) : new Map();
      codesByDay = new Map([[d, codes]]); store = { collections: siteRows.map(c => ({ date: d, ...c })) };
      snap = sn; opsDb = { person: {}, rows: { drivers, routes: [] } }; } };`)(
  window, { getElementById: () => ({}) });
// A record keeps the source site's name; the roster has the site's (a customer renamed on its page).
const collFile = JSON.parse(fs.readFileSync("oil_collections.json", "utf8"));
const rosterName = new Map(collFile.customers.map(c => [c.customer_id, c.name]));
const coll = collFile.records.map(r => ({ ...r, name: rosterName.get(r.customer_id) || r.name }));
const days = cal.indexCollections(coll);
// The Ops pages read the compact ops_pickups.json (ops-instant, 2026-11-30): the same days, totals and names.
{
  const fromOps = cal.indexCollections(cal.opsPickupRecords(JSON.parse(fs.readFileSync("ops_pickups.json", "utf8"))));
  const norm = m => JSON.stringify([...m.entries()].sort((a, b) => a[0].localeCompare(b[0]))
    .map(([d, v]) => [d, v.gallons, v.rows.map(r => [r.customer_id, r.name, r.gallons]).sort()]));
  ok(norm(fromOps) === norm(days), `ops_pickups.json gives the Calendar the same ${days.size} days as oil_collections.json`);
}
cal.set(days);
const someDay = coll[coll.length - 1].date;
const handSum = coll.filter(r => r.date === someDay).reduce((s, r) => s + r.gallons, 0);
ok(days.get(someDay).gallons === handSum, `a day's total is the sum of its pickups (${someDay}: ${handSum})`);
ok(coll.every(r => r.gallons >= 4), "calendar totals hold no 0-3 codes");
const ym = someDay.slice(0, 7);
ok(cal.monthTotal(ym) === coll.filter(r => r.month === ym).reduce((s, r) => s + r.gallons, 0),
  `month total matches the records for ${ym}`);
ok(cal.shiftAnchor("2026-10-18", -1) === "2026-09-18" && cal.anchorLabel(cal.shiftAnchor("2026-10-18", 1)) === "11-18-26",
  "month buttons step a month on the same day, labelled like the source site (11-18-26)");
ok(cal.shiftAnchor("2026-03-31", -1) === "2026-02-28", "a day past the month's end becomes its last day");
const opts = cal.monthOptions("2026-10");
const firstMonth = [...days.keys()].sort()[0].slice(0, 7);
ok(opts[0] === "2026-10" && opts[1] === "2026-09" && opts[12] === "2025-10" && opts[opts.length - 1] === firstMonth,
  `month picker runs newest first, back to the first month of data (${firstMonth})`);
ok(cal.shiftMonth("2026-01", -1) === "2025-12" && cal.shiftMonth("2026-12", 1) === "2027-01",
  "month buttons cross year ends");
const codes = cal.parseNonPickups(fs.readFileSync("oil_non_pickups.csv", "utf8"));
ok([...codes.values()].flat().every(c => (c.qty >= 0 && c.qty <= 3) || c.qty === 7), "every listed code is 0-3 or a closing 7");
const cells = (cal.gridHtml("2026-02").match(/class="cal-day(?!s)/g) || []).length;
ok(cells % 7 === 0 && cells >= 28, "a month grid fills whole weeks");
{
  // A day whose only entry is a code entered on the site (here a Closing) still opens.
  const empty = ["2026-02-01", "2026-02-07", "2026-02-08", "2026-02-14"].find(d => !days.get(d) && !codes.has(d));
  cal.setStore({ collections: [{ customer_id: 1, name: "X", date: empty, gallons: 7 }] });
  ok(empty && new RegExp(`data-day="${empty}"`).test(cal.gridHtml("2026-02")),
    "a day with only a site-entered code can be opened");
  cal.setStore(null);
}
{
  // A day by route and driver (Sarge, 2026-12-29).
  const D = "2026-12-28", sn = { routes: [], route_names: [{ route_id: 4, name: "MamaBear" }, { route_id: 14, name: "C" }] };
  const J = (customer_id, name, gallons) => ({ customer_id, name, gallons });
  const S = (customer_id, name, gallons, route_id, more = {}) => ({ customer_id, name, gallons, route_id, ...more });
  const shape = () => JSON.stringify(cal.dayGroups(D).map(g => [g.route, g.gallons, g.lines.map(l => `${l.name}:${l.text}`)]));
  // The nightly file has yesterday's version: Cedar since corrected 10 -> 160, Zinnia deleted, Fir added.
  cal.setDay(D, [J(1, "Alder", 30), J(2, "Birch", 70), J(3, "Cedar", 10), J(4, "Zinnia", 50), J(5, "Dogwood", 20)],
    [{ customer_id: 6, qty: 1 }, { customer_id: 7, qty: 0 }],
    [S(5, "Dogwood", 20, 14), S(3, "Cedar", 160, 4), S(2, "Birch", 70, 4), S(1, "Alder", 3, 4, { extra: true }), S(1, "Alder", 30, 4),
      S(6, "Elm", 1, 4), S(8, "Fir", 40, 4), S(9, "Hazel", 25, null)],
    [{ route_id: 4, day: D, driver: "Greg" }, { route_id: 14, day: "2026-12-20", driver: "Jim" }], sn);
  const got = cal.dayGroups(D);
  ok(got.map(g => g.route).join() === "14,4,", "the route entered first is first; pickups with no route are last");
  ok(got[1].lines.map(l => l.id).join() === "3,2,1,6,8", "a route's lines are in the order entered, not A to Z");
  ok(shape().includes("Alder:30 · Barrel dropped") && !shape().includes('"Alder:Barrel'), "a barrel dropped at a stop with a pickup is on that stop's line");
  ok(got[1].gallons === 160 + 70 + 30 + 40, "codes and barrels are in no total");
  ok(!shape().includes("Zinnia") && shape().includes("Cedar:160"), "a pickup deleted or corrected since the nightly shows as it stands now");
  const html = cal.dayHtml(D);
  ok(html.includes("Stowe/Waterbury · Greg</h4>") && html.includes("Central</h4>") && html.includes("Other pickups</h4>"),
    "headers carry the route and the driver picked that day; an earlier day's driver is not carried");
  ok(html.includes("Day total: 345 gal</div>") && !/only (on|in) this/.test(html), "the day's total is live, with no \"only on this site\" note");
  ok((html.match(/Total: [\d,]+ gal/g) || []).join() === "Total: 20 gal,Total: 300 gal,Total: 25 gal", "each route has its total");
  const grid = cal.gridHtml("2026-12");
  ok((grid.match(/cal-event/g) || []).length === 1 && grid.includes('<div class="cal-event cal-green">345</div>') && !grid.includes("cal-yellow"),
    "the grid has one green box a day, the same figure as the day's list");
  ok(cal.monthTotal("2026-12") === 345, "the month's total is its green boxes added up");
  cal.setDay(D, [], [], [S(2, "Birch", 70, 4), S(1, "Alder", 30, 4)], [], sn);
  ok(cal.dayHtml(D).includes("Day total: 100 gal") && cal.gridHtml("2026-12").includes('cal-green">100<'), "today, before the nightly, is green already");
  // A day the store does not hold is the nightly file's.
  const OLD = "2026-10-20";
  cal.setDay(OLD, [J(2, "Birch", 70), J(1, "Alder", 30)], [], [], [], sn);
  const plain = cal.dayHtml(OLD);
  ok(!plain.includes("cal-route") && plain.indexOf("Alder") < plain.indexOf("Birch") && plain.includes(">Total: 100 gal") && cal.dayGallons(OLD) === 100,
    "a day with no routes is the plain A to Z list");
  cal.signOut();
  // The committed days: every pickup once, and the day's own total.
  cal.set(days);
  cal.setStore(null);
  ok([...days.keys()].slice(-200).every(d => { const g = cal.dayGroups(d); return g.reduce((s, x) => s + x.gallons, 0) === days.get(d).gallons; }),
    "grouping never changes a day's gallons");
}

// ── A pickup's route (Jim, 2026-12-30: "No route recorded") ──
{
  const at = new Function("window", "document", code + "\n return { recordCollection, recordDrop };")(window, { getElementById: () => ({}) });
  const stop = id => ({ customer_id: id, assignment_id: null });
  const st = () => ({ my: { routeId: 7 }, collections: [], tasks: [], newRoutes: [{ route_id: -5, name: "Swap tote" }],
    routes: { 7: [stop(1), stop(5)], 4: [stop(2), stop(3), stop(5)], 14: [stop(3)], 15: [stop(4)], "-5": [stop(2)] } });
  const routeOf = id => { const s = st(); at.recordCollection(s, { customer_id: id, name: "x" }, 50); return s.collections[0].route_id; };
  ok(routeOf(1) === 7 && routeOf(5) === 7, "a stop on My Route takes My Route");
  ok(routeOf(2) === 4, "a stop on another route takes that route, whatever page it was typed on; a tote route does not count beside it");
  ok(routeOf(4) === 15 && routeOf(3) === null && routeOf(9) === null, "its only route is a tote route: that one; two routes, or none: not guessed");
  const s = st(); at.recordDrop(s, { customer_id: 2, name: "x" }, null);
  ok(s.collections[0].route_id === 4, "a barrel drop likewise");
}

// ── Outgoing ──
const outHtml = fs.readFileSync("ops-outgoing.html", "utf8");
const outScript = outHtml.slice(outHtml.indexOf("<script>\n/*") + 8, outHtml.lastIndexOf("</script>"))
  .replace(/\n\s*init\(\);\s*$/, "\n");
const outApi = new Function("window", "document", code + "\n" + outScript + `
  return { setStore(s) { store = s; }, dayHtml, tanksHtml, tankPct, tankTyped, edit(d) { tankDraft = d; }, set(o) { outgoing = o; }, monthSummary, runLabels, gridHtml, TRUCKS };`)(
  window, { getElementById: () => ({}) });
const outData = JSON.parse(fs.readFileSync("outgoing.json", "utf8"));
outApi.set(outData);
const histKeys = new Set(Object.values(outData.days).flatMap(d => Object.keys(d.stillage)));
ok([...histKeys].every(k => outApi.TRUCKS.some(t => t.key === k)), `every truck in the log is a known truck (${[...histKeys].join(", ")})`);
ok(Object.values(outData.days).every(d => d.schmutz.every(g => g > 0)), "every Schmutz entry is a positive volume");
const outMonth = Object.keys(outData.days).sort().pop().slice(0, 7);
const handRuns = Object.entries(outData.days).filter(([d]) => d.startsWith(outMonth))
  .reduce((n, [, v]) => n + Object.values(v.stillage).reduce((a, b) => a + b, 0), 0);
const sum = outApi.monthSummary(outMonth);
ok(Object.values(sum.runs).reduce((a, b) => a + b, 0) === handRuns, `month run count matches the log (${outMonth}: ${handRuns})`);
ok(outApi.runLabels({ babybird: 1, mammabear: 2 }).join(" ") === "MB (2) BB (1)",
  "run labels follow the source site's style, in truck order");
ok(outApi.TRUCKS.find(t => t.key === "newbiedoo").name === "Cub", "the new truck is Cub (key newbiedoo)");
ok(outApi.TRUCKS.find(t => t.key === "newbiedoo").abbr === "Cub", "Cub is written Cub, never CU, where trucks are shortened");
{
  // route_trucks' check must allow every truck the dropdown offers, or a choice is refused.
  const schema = fs.readFileSync("db/schema.sql", "utf8");
  const checks = [...schema.matchAll(/route_trucks_truck_check\s+check \(truck in \(([^)]*)\)\)/g)];
  const allowed = checks.length ? checks[checks.length - 1][1] : "";
  const missing = outApi.TRUCKS.filter(t => !allowed.includes(`'${t.key}'`)).map(t => t.key);
  ok(checks.length && !missing.length, `route_trucks' check allows every truck${missing.length ? ` (missing: ${missing})` : ""}`);
}
{
  // One log, all green: a run on both sites shows once, and only what this site adds has a Remove.
  const D = "2026-12-11", e = (id, more) => ({ id, date: D, ...more });
  outApi.set({ days: { [D]: { stillage: { mammabear: 1, babybird: 1 }, schmutz: [600] } } });
  outApi.setStore({ outgoing: [e("a", { kind: "stillage", truck: "mammabear" }), e("b", { kind: "stillage", truck: "mammabear" }),
    e("c", { kind: "schmutz", gallons: 600 }), e("d", { kind: "schmutz", gallons: 500 })] });
  const grid = outApi.gridHtml("2026-12"), m = outApi.monthSummary("2026-12"), list = outApi.dayHtml(D);
  ok((grid.match(/cal-green[^"]*">[^<]+/g) || []).map(x => x.replace(/^[^>]*>/, "")).join() === "MB (2),BB (1),600,500" && !grid.includes("cal-yellow"),
    "Outgoing's grid is one green log, a run in both once");
  ok(m.runs.mammabear === 2 && m.runs.babybird === 1 && m.schmutz === 1100, "Outgoing's month total matches its grid");
  ok((list.match(/data-remove="(\w)"/g) || []).join() === 'data-remove="b",data-remove="d"', "only an entry the source site lacks can be removed");
  outApi.set(outData);
  outApi.setStore(null);
}
{
  // Barr Hill Tanks: the newest reading shows, runs after it are listed and never subtracted.
  const at = (h) => new Date(Date.now() - h * 3600000).toISOString();
  outApi.setStore({ outgoing: [], tanks: [] });
  ok(/No reading yet/.test(outApi.tanksHtml()) && !/History/.test(outApi.tanksHtml()), "no tank reading yet says so");
  outApi.setStore({ tanks: [{ at: at(5), big: 65, small: 40, by: "Jim" }, { at: at(60), big: 90, small: 75, by: "<b>" }],
    outgoing: [{ kind: "stillage", truck: "mackdaddy", at: at(3) }, { kind: "stillage", truck: "babybird", at: at(9) }, { kind: "stillage", truck: "babybird" }] });
  const t = outApi.tanksHtml();
  ok(/65%/.test(t) && /40%/.test(t) && /Since then: 1 Mack Daddy run</.test(t), "the newest reading shows, with only the runs logged after it");
  ok(/65% · ~1,650 gal/.test(t) && /40% · ~800 gal/.test(t) && /Total ~2,450 gal · 54% full/.test(t), "gallons and the total follow the tank sizes (2,500 and 2,000)");
  outApi.setStore({ tanks: [{ at: at(1), big: 0, small: 0, by: "" }], outgoing: [] });
  ok(/Total ~0 gal · 0% full/.test(outApi.tanksHtml()), "two empty tanks still show a total");
  {
    const type = (name, v) => outApi.tankTyped({ big: "", bigGal: "", small: "10", smallGal: "200" }, name, v);
    ok(type("big", "65").bigGal === "1650" && type("bigGal", "1250").big === "50" && type("smallGal", "1250").small === "63",
      "typing % fills in gallons, and gallons the %");
    ok(type("bigGal", "").big === "" && type("bigGal", "2600").big === "" && type("big", "").bigGal === "" && type("big", "5").small === "10",
      "a blank or too-large box blanks its partner; the other tank is left alone");
    ok([["big", 2500], ["small", 2000]].every(([k, size]) => Array.from({ length: size / 50 + 1 }, (_, i) => i * 50)
      .every(g => type(k, type(`${k}Gal`, String(g))[k])[`${k}Gal`] === String(g))), "gallons typed to the nearest 50 show back as typed");
  }
  outApi.edit({ big: '7"', bigGal: "", small: "", smallGal: "" });
  ok(/value="7&quot;"/.test(outApi.tanksHtml()), "a redraw keeps what is typed in the open form");
  ok(/data-tank="cancel"/.test(outApi.tanksHtml()) && !/data-tank="edit"/.test(outApi.tanksHtml()), "an open form can be closed without saving");
  outApi.edit(null);
  ok(outApi.tankPct("0") === 0 && outApi.tankPct("100") === 100 && [" ", "101", "-1", "x"].every(x => outApi.tankPct(x) === null),
    "a level is 0 to 100, never blank");
  outApi.setStore(null);
}
const outCells = (outApi.gridHtml(outMonth).match(/class="cal-day(?!s)/g) || []).length;
ok(outCells % 7 === 0, "the outgoing report grid fills whole weeks");

// ── Customer details and gallons entered ──
// customer_details.json is written from the shared database and never
// committed (step 6), so a fresh clone has none: the checks below then skip.
const det = fs.existsSync("customer_details.json")
  ? JSON.parse(fs.readFileSync("customer_details.json", "utf8")).customers : null;
if (det) {
const placed = Object.values(det).filter(d => d.lat != null);
ok(placed.every(d => d.lat > 42 && d.lat < 45.5 && d.lon > -74.5 && d.lon < -70.5),
  `every map position is in the region (${placed.length} placed)`);
ok(Object.values(det).every(d => !/\(?\b\d{3}\)?[\s.-]*\d{3}[\s.-]*\d{4}\b/.test(`${d.address} ${d.notes || ""}`)),
  "no phone numbers in customer addresses or notes");
ok(Object.values(det).every(d => !/\b(pass\s*code|passcode|pass|code|combo|pin|keypad|alarm)\s*(#|:|is)?\s*[\w-]*\d/i.test(d.notes || "")),
  "no door or lock codes in customer notes");
ok(snap.assign_list.every(a => String(a.customer_id) in det), "every Assign Routes customer has a details entry");
}
const s2 = api.freshStore(snap);
const r0 = snap.routes[0];
s2.my = { routeId: r0.route_id };
const first = r0.stops[0];
api.recordCollection(s2, { customer_id: first.customer_id, name: first.name }, 75);
api.recordCollection(s2, { customer_id: first.customer_id, name: first.name }, 80);
const today = s2.collections.filter(c => c.customer_id === first.customer_id);
ok(today.length === 1 && today[0].gallons === 80 && today[0].assignment_id === first.assignment_id,
  "a second entry the same day replaces the first, tied to the My Route stop");
api.recordCollection(s2, { customer_id: -999, name: "Off route" }, 1);
ok(api.todaysCollection(s2, -999).assignment_id === null, "an entry for a customer off My Route is kept, untied");

// ── Live route totals: a collected stop counts its actual gallons ──
{
  const pc = payload.customers;
  const ranked2 = pc.filter(c => c.section === "ranked" && !c.members && c.projected_gal > 5).slice(0, 2);
  const shared2 = pc.find(c => c.section === "ranked" && c.members && c.members.length > 1);
  const heldOut = pc.find(c => c.section !== "ranked" && c.projected_gal === null);
  const st = c => ({ customer_id: c.id, name: c.name });
  const stops = [st(ranked2[0]), st(ranked2[1]), ...shared2.members.map(m => ({ customer_id: m.id, name: m.name })), st(heldOut)];
  const lines = api.routeSummary(stops, byId).lines;
  const y = ranked2[0].projected_gal, z = ranked2[1].projected_gal + shared2.projected_gal;
  const s3 = api.freshStore(snap);
  const close2 = (a, b) => Math.abs(a - b) < 1e-6;
  ok(close2(api.liveRouteTotals(lines, s3).projected, y + z), "before any collection the route reads y + z");
  api.recordCollection(s3, st(ranked2[0]), 120);
  let t = api.liveRouteTotals(lines, s3);
  ok(close2(t.projected, 120 + z) && t.collected === 120 && t.done === 1, "collecting x from the stop projected at y makes it x + z");
  api.recordCollection(s3, st(ranked2[0]), 1);
  ok(close2(api.liveRouteTotals(lines, s3).projected, z), "an Empty counts 0 in place of its projection");
  api.recordCollection(s3, { customer_id: shared2.members[1].id, name: "member" }, 40);
  t = api.liveRouteTotals(lines, s3);
  ok(close2(t.projected, ranked2[1].projected_gal + 40), "collecting one member of a shared barrel replaces the barrel's projection once");
  api.recordCollection(s3, st(heldOut), 75);
  ok(close2(api.liveRouteTotals(lines, s3).projected, ranked2[1].projected_gal + 40 + 75),
    "a held-out stop adds its actual gallons once collected");
}

// ── A theft is a collection in red, and keeps every version it was saved as ──
{
  const pc = payload.customers;
  const [a, b] = pc.filter(c => c.section === "ranked" && !c.members && c.projected_gal > 5).slice(0, 2);
  const st = c => ({ customer_id: c.id, name: c.name });
  const lines = api.routeSummary([st(a), st(b)], byId).lines;
  const s4 = api.freshStore(snap);
  const first = api.recordTheft(s4, st(a), 15, "Stolen 10/12, lock on barrel", new Date("2026-10-21T14:00:00Z"));
  let t = api.liveRouteTotals(lines, s4);
  ok(t.collected === 15 && t.done === 1, "gallons left after a theft count as collected, and the stop is done");
  ok(api.theftGallonsText(first) === "Theft · 15 gal", "a theft reads \"Theft · 15 gal\"");
  api.recordTheft(s4, st(a), 0, "", new Date("2026-10-21T15:00:00Z"));
  const e = api.todaysCollection(s4, a.id);
  ok(s4.collections.filter(c => c.customer_id === a.id).length === 1, "an edited theft is still one entry");
  ok(e.gallons === 0 && e.theft.note === "" && api.theftGallonsText(e) === "Theft · empty",
    "an edit replaces the shown gallons and note; 0 reads \"empty\"");
  ok(e.theft.versions.length === 2 && e.theft.versions[0].gallons === 15
    && e.theft.versions[0].note === "Stolen 10/12, lock on barrel" && e.theft.recorded_at === "2026-10-21T14:00:00.000Z",
    "the first account and its time survive the edit");
  ok(api.liveRouteTotals(lines, s4).collected === 0, "an emptied barrel counts 0, like an Empty");
  // Corrected later in the day: the same entry, on the route it was logged on, and the day's other entry stays.
  e.client_id = "t-1"; e.route_id = 14;
  s4.collections.unshift({ ...e, theft: undefined, client_id: "p-1", gallons: 40 });
  api.recordTheft(s4, st(a), 5, "Plate read");
  const mine = s4.collections.filter(c => c.customer_id === a.id), th = mine.find(c => c.theft);
  ok(mine.length === 2 && mine.some(c => c.client_id === "p-1" && c.gallons === 40), "correcting a theft leaves another phone's pickup that day alone");
  ok(th.client_id === "t-1" && th.route_id === 14 && th.gallons === 5 && th.theft.note === "Plate read" && th.theft.versions.length === 3,
    "it keeps its id and route");
  s4.collections = s4.collections.filter(c => c.client_id !== "p-1");
  api.recordCollection(s4, st(b), 90);
  ok(!api.todaysCollection(s4, b.id).theft, "an ordinary collection carries no theft mark");
}

// ── Oil Left is a reading, never a collection ──
{
  const pc = payload.customers;
  const [a, b] = pc.filter(c => c.section === "ranked" && !c.members && c.projected_gal > 5).slice(0, 2);
  const st = c => ({ customer_id: c.id, name: c.name });
  const lines = api.routeSummary([st(a), st(b)], byId).lines;
  const s5 = api.freshStore(snap);
  const before = api.liveRouteTotals(lines, s5);
  api.recordOilLeft(s5, st(b), 120);
  let t = api.liveRouteTotals(lines, s5);
  ok(t.collected === 0 && t.done === 0 && t.projected === before.projected,
    "Oil Left at a skipped stop collects nothing, marks nothing done and leaves the route total alone");
  api.recordCollection(s5, st(a), 40);
  api.recordOilLeft(s5, st(a), 35);
  t = api.liveRouteTotals(lines, s5);
  ok(t.collected === 40 && t.done === 1 && s5.collections.length === 1,
    "after a part pickup only the 40 collected counts; the 35 left is not a pickup");
  ok(api.todaysOilLeft(s5, a.id).gallons === 35 && s5.oilLeft.length === 2, "each stop keeps its own Oil Left");
  api.clearOilLeft(s5, a.id);
  ok(!api.todaysOilLeft(s5, a.id) && api.todaysCollection(s5, a.id).gallons === 40, "removing Oil Left keeps the pickup");
}

// ── Full notes stay local ──
{
  const { execFileSync } = require("child_process");
  let ignored = false;
  try { execFileSync("git", ["check-ignore", "-q", "customer_notes.local.json"]); ignored = true; } catch (e) { /* not ignored */ }
  ok(ignored, "customer_notes.local.json (door codes, phones) is gitignored");
  const tracked = execFileSync("git", ["ls-files", "*.local.json"], { encoding: "utf8" }).trim();
  ok(tracked === "", "no *.local.json file is tracked by git");
  const details = execFileSync("git", ["ls-files", "customer_details.json"], { encoding: "utf8" }).trim();
  ok(details === "", "customer_details.json (addresses, notes) is not tracked by git");
}

// ── Collections tab: this site's entries stand in for the source site's on their day ──
{
  const history = [
    { date: "2026-10-14", gallons: 48 }, { date: "2026-10-09", gallons: 1, code: true },
    { date: "2026-09-30", gallons: 55 }, { date: "2026-09-30", gallons: 10 }];
  const site = [{ client_id: "a", date: "2026-10-14", gallons: 50 }, { client_id: "b", date: "2026-10-24", gallons: 2 },
    { client_id: "c", date: "2026-10-09", gallons: 1, theft: true }];
  const lines = api.collectionLines(history, site);
  ok(lines.map(l => l.date).join() === "2026-10-24,2026-10-14,2026-10-09,2026-09-30,2026-09-30", "newest first, one line per pickup");
  ok(lines[1].site && lines[1].gallons === 50 && lines[1].client_id === "a",
    "a day with a site entry shows the site's figure, never both added together");
  ok(lines[0].code && lines[2].code && lines[2].theft, "site 0-3 entries are codes; a theft stays marked");
  ok(lines.filter(l => !l.site).every(l => l.client_id === undefined) && lines.filter(l => !l.site).length === 2,
    "the source site's own pickups carry no id, so they are not editable here");
  ok(api.collectionLines(history, []).length === history.length, "without site entries the list is the source site's");
  // Since the switch the nightly files are the site's own entries: one deleted or moved since is not history.
  {
    const nightly = [{ date: "2026-12-20", gallons: 50 }, { date: "2026-12-01", gallons: 3, code: true }, { date: "2026-10-25", gallons: 60 }];
    const mine = [{ client_id: "a", date: "2026-12-21", gallons: 50 }, { client_id: "b", date: "2026-12-01", gallons: 3, extra: true, swap: true }];
    ok(api.collectionLines(nightly, mine, "2026-10-26").map(l => `${l.date}:${l.gallons}`).join() === "2026-12-21:50,2026-12-01:3,2026-10-25:60",
      "a pickup deleted or moved since the nightly does not come back, and a barrel swap shows once");
    ok(api.collectionLines(nightly, mine).length === 5, "with no complete list of site entries the files still show everything");
  }
}

// ── No page posts to the source site ──
["ops-assign.html", "ops-myroute.html", "ops-calendar.html", "ops-outgoing.html", "ops-time.html", "ops-customer.html", "ops-common.js"].forEach(f => {
  const text = fs.readFileSync(f, "utf8");
  ok(!/<form[^>]+action=|method=["']?post|\.php["'?]?\s*,\s*\{|delete_routes|update_order|add_to_route/i.test(text),
    `${f} never submits to the source site`);
});

// The [days] after a stop's figures is shown capped at ±90; the row keeps the real figure.
memory["bbb-gate-role"] = "admin";
ok(api.daysBracketHtml(28.4).includes("[28]") && api.daysBracketHtml(90).includes("[90]")
   && api.daysBracketHtml(213).includes("[90]") && api.daysBracketHtml(-1661.3).includes("[-90]")
   && api.daysBracketHtml(-89.6).includes("[-90]") && api.daysBracketHtml(null) === "" && api.daysBracketHtml(0).includes("[0]"),
   "[days] shows capped at ±90, nothing without a figure");

// The [n] counts to the 75% pickup point, not to full: negative = days to go, positive = days past.
{
  const toGo = { section: "ranked", projected_gal: 70, capacity: 165, pct_full: 42, days_until_75: 30.6, days_past_full: -76.4 };
  const past = { ...toGo, days_until_75: -12.2, days_past_full: 20 };
  ok(api.daysPast75(toGo) === -30.6 && api.daysPast75(past) === 12.2 && api.daysPast75({}) === null && api.daysPast75(null) === null,
    "daysPast75: negative before 75%, positive after, null without a figure");
  ok(api.stopFiguresHtml(toGo, 165).includes("[-31]") && !api.stopFiguresHtml(toGo, 165).includes("[-76]")
     && api.stopFiguresHtml(past, 165).includes("[12]"), "a stop's [n] is days from 75%, not from full");
}
delete memory["bbb-gate-role"];

// ── Named outcomes, barrel drops and route tasks (Sarge, 2026-11-14) ──
{
  ok([0, 1, 2, 3, 4, 52].map(api.typedEntry).join() === "1,1,2,3,4,52",
    "a typed 0 saves as Empty (1); 2 and 3 stay; 4 and up are gallons");
  ok(api.codeText(1) === "Empty" && api.codeText(2) === "Sign-up call" && api.codeText(3) === "Barrel delivery" && api.codeText(7) === "Closing"
     && !/\d/.test(api.codeText(3)), "codes show by name, never the number");
  ok(api.sourceCodeText(1) === "DNC" && api.codeText(1) === "Empty" && api.sourceCodeText(3) === "Barrel delivery"
     && api.sourceCodeText(7) === "Closing", "a source-site 1 is DNC (Jim, 2026-12-07); a site 1 stays Empty");
  ok(api.entryText(3) === "Barrel delivery" && api.entryText(52) === "52 gal", "an entry reads as a name or gallons");
  ok(api.typedEntry(7) === api.CLOSING_QTY && api.entryText(7) === "Closing" && api.isCodeQty(7) && !api.isCodeQty(6)
     && !api.isCodeQty(8) && !api.isCodeQty(4), "a typed 7 is Closing, a code; 4, 6 and 8 are gallons");
  ok(api.collectionLines([], [{ date: "2026-11-19", gallons: 7, client_id: "x" }])[0].code === true,
    "a site 7 is listed as a code");
  ok(api.collectionLines([{ date: "2026-11-19", gallons: 15 }, { date: "2026-11-19", gallons: 7, code: true },
    { date: "2026-11-18", gallons: 20 }], []).map(l => l.gallons).join() === "7,15,20",
    "a closing 7 lists above the same day's pickup");

  const lines = api.collectionLines(
    [{ date: "2026-10-01", gallons: 0, code: true }, { date: "2026-10-02", gallons: 1, code: true },
     { date: "2026-10-03", gallons: 140 }],
    [{ client_id: "x", date: "2026-10-03", gallons: 3, extra: true }]);
  ok(!lines.some(l => l.date === "2026-10-01"), "a source-site 0 (written on reactivation) is hidden");
  ok(lines.some(l => l.date === "2026-10-03" && l.gallons === 140 && !l.site),
    "a barrel drop beside the day does not hide the source site's pickup that day");

  const s = api.freshStore(snap);
  const r = snap.routes.find(x => x.stops.length >= 2);
  const [a, b] = r.stops;
  s.my = { routeId: r.route_id };
  const drop = api.recordDrop(s, a, r.route_id);
  ok(drop.extra && drop.gallons === 3 && drop.route_id === r.route_id && api.todaysDrop(s, a.customer_id) === drop,
    "Barrel drop records a 3 beside the stop");
  ok(api.todaysCollection(s, a.customer_id) === null, "a drop does not close the stop");
  ok(api.recordDrop(s, a, r.route_id) === drop && s.collections.length === 1, "a second drop the same day is the same entry");
  api.recordCollection(s, a, 120);
  ok(api.todaysCollection(s, a.customer_id).gallons === 120 && api.todaysDrop(s, a.customer_id) === drop,
    "gallons saved after a drop sit beside it");
  api.recordCollection(s, a, 130);
  api.clearTodaysEntry(s, a.customer_id);
  ok(api.todaysCollection(s, a.customer_id) === null && api.todaysDrop(s, a.customer_id) === drop,
    "Edit/Undo of the stop's entry keeps the drop");
  api.recordCollection(s, b, 3);
  ok(api.todaysCollection(s, b.customer_id).gallons === 3 && api.todaysDrop(s, b.customer_id) === null,
    "a typed 3 is the stop's own entry (it closes the stop), not a drop");

  // Barrel > Replace
  {
    const st = api.freshStore(snap);
    const on = (id, c) => api.storeStops(st, id).filter(x => x.customer_id === c.customer_id).length;
    const f = api.recordReplace(st, a);
    const swapId = f.route_id;
    ok(st.newRoutes.length === 1 && st.newRoutes[0].name === "Swap tote" && on(swapId, a) === 1 && on(r.route_id, a) === 1,
      "Replace makes Swap tote if missing, puts the customer on it, and leaves the route being driven alone");
    ok(api.recordReplace(st, a) === f && on(swapId, a) === 1 && api.routeTasks(st, swapId).length === 0,
      "a second Replace is the same one, and it is not in the Tasks block");
    api.recordCollection(st, a, 50);
    ok(api.openReplace(st, a.customer_id) === f, "an oil pickup does not close it");
    const sw = api.recordDrop(st, a, r.route_id, { swap: true });
    ok(sw.gallons === 3 && sw.extra && api.siteCodeText(sw) === "Barrel swapped" && api.siteCodeText(drop) === "Barrel dropped",
      "Swapped is the same entry as Dropped, in its own words");
    ok(!api.openReplace(st, a.customer_id) && f.done_at && on(swapId, a) === 0, "Swapped closes it and takes the stop off Swap tote");
    api.clearDrop(st, sw.client_id);
    ok(api.openReplace(st, a.customer_id) === f && on(swapId, a) === 1, "undoing the swap opens it again, back on Swap tote");
    // Two phones each flagged it before syncing: one Swapped closes both, and its Undo opens both.
    st.tasks.push({ ...f, client_id: "other-phone" });
    const both = api.recordDrop(st, a, r.route_id, { swap: true });
    ok(!api.openReplace(st, a.customer_id) && on(swapId, a) === 0, "two open Replaces: one Swapped closes both");
    api.clearDrop(st, both.client_id);
    ok(st.tasks.filter(t => t.kind === "barrel_replace" && t.customer_id === a.customer_id && !t.done_at).length === 2 && on(swapId, a) === 1,
      "its Undo opens both again, the stop on Swap tote once");
    st.tasks = st.tasks.filter(t => t.client_id !== "other-phone");
    api.recordDrop(st, a, swapId);
    ok(!api.openReplace(st, a.customer_id) && on(swapId, a) === 1, "Dropped closes it too; driving Swap tote itself, the stop stays for the day");
    api.assignToRoute(st, swapId, [b], false);
    api.recordReplace(st, b); api.clearReplace(st, b.customer_id);
    ok(!api.openReplace(st, b.customer_id) && on(swapId, b) === 1, "Undo leaves a stop that was on Swap tote before");
    const c = snap.routes.flatMap(x => x.stops).find(x => ![a, b].some(y => y.customer_id === x.customer_id));
    const g = api.recordReplace(st, c); api.clearReplace(st, c.customer_id);
    ok(g.removed_at && on(swapId, c) === 0 && st.newRoutes.length === 1, "Undo takes off a stop Replace put there");
  }

  // Tasks
  const t1 = api.addTask(s, { routeId: r.route_id, text: "  Load cones " });
  const t2 = api.addTask(s, { routeId: r.route_id, kind: "barrel_drop", customerId: b.customer_id, note: "2 x 55" });
  ok(t1.text === "Load cones" && t1.position === 1 && t2.position === 2 && t2.text === "" && t2.note === "2 x 55",
    "tasks are added in order, words trimmed; a Barrel drop keeps only its note");
  ok(api.taskTitle(t2) === "Barrel drop" && api.routeTasks(s, r.route_id).length === 2
     && api.routeTasks(s, String(r.route_id)).length === 2, "both show on the route");
  const entry = api.setTaskDone(s, t2, true, { name: b.name });
  ok(entry && entry.extra && t2.drop_client_id === entry.client_id && api.todaysDrop(s, b.customer_id) === entry,
    "ticking a Barrel drop task records the delivery");
  api.setTaskDone(s, t2, false);
  ok(!api.todaysDrop(s, b.customer_id) && t2.drop_client_id === null && !t2.done_at, "unticking takes it back");
  api.setTaskDone(s, t2, true, { name: b.name });
  api.clearDrop(s, t2.drop_client_id);
  ok(!t2.done_at && !api.todaysDrop(s, b.customer_id), "undoing the drop on the stop unticks its task");
  const plain = api.setTaskDone(s, t1, true);
  ok(plain === null && s.collections.filter(c => c.extra).length === 1, "a plain task records nothing");

  const today = api.todayIso();
  const old = new Date(Date.now() - 3 * 86400000);
  t1.done_at = old.toISOString();
  ok(!api.routeTasks(s, r.route_id).includes(t1), "a task ticked on an earlier day leaves the list");
  t1.done_at = null;
  t1.day = api.localDay(old.toISOString());
  ok(api.routeTasks(s, r.route_id).includes(t1) && api.taskCarriedLabel(t1, today).length === 3,
    "an unticked task carries over, tagged with the weekday it was written");
  ok(api.taskCarriedLabel(t2, today) === "", "a task written today has no tag");
  api.setTaskRemoved(s, t1.client_id, true);
  ok(!api.routeTasks(s, r.route_id).includes(t1) && s.tasks.includes(t1), "Remove hides a task and keeps its row");
  api.setTaskRemoved(s, t1.client_id, false);
  ok(api.routeTasks(s, r.route_id).includes(t1), "Undo puts it back");
}

// Route note (Sarge, 2026-12-30): a note for a whole route.
{
  const today = api.todayIso();
  const shift = n => { const d = new Date(`${today}T12:00:00`); d.setDate(d.getDate() + n); return api.localDay(d); };
  const stop = id => ({ assignment_id: -id, customer_id: id, name: `C${id}`, capacity: 100, must_get: false });
  const make = () => ({ nextId: -100, newRoutes: [], routes: { 5: [stop(1), stop(2)], 6: [] }, collections: [], tasks: [] });
  const log = (s, id, route = 5) => s.collections.push({ customer_id: id, date: today, gallons: 40, route_id: route, client_id: `c${id}` });
  const s = make();
  const at = min => new Date(Date.now() + min * 60000);   // minutes from now
  const t = api.saveRouteNote(s, 5, "  Back by 2 ", "Jim");
  ok(api.routeNote(s, 5).text === "Back by 2" && api.routeNoteFrom(api.routeNote(s, 5)) === "from Jim" && !api.routeNote(s, 6),
    "a route note shows on its route with who wrote it");
  ok(api.routeTasks(s, 5).length === 0, "a route note is never in the Tasks block");
  ok(!api.routeNote(s, 5, shift(9)).done, "it carries over while nothing is logged");
  log(s, 9, 6);
  ok(!api.routeNote(s, 5).done, "an entry on another route does not count");
  log(s, 1);
  ok(api.routeNote(s, 5).done && api.routeNote(s, 5).text === "Back by 2", "any one stop logged finishes it; the words stay that day");
  ok(api.routeNote(s, 5, shift(1)) === null, "gone the next day, other stops logged or not");
  s.routes[5] = [];
  ok(api.routeNote(s, 5, shift(1)) === null, "also once the logged stop is off the route");
  s.collections.pop();
  ok(!api.routeNote(s, 5).done, "taking the entry back opens it again");
  api.settleRouteNotes(s); log(s, 1); api.settleRouteNotes(s);
  ok(!t.removed_at, "a save the same day leaves it");
  api.settleRouteNotes(s, new Date(`${shift(1)}T12:00:00`));
  ok(!!t.removed_at, "a save the next day takes it off for good, so it cannot return when the entries age out");
  const old = make();
  Object.assign(api.saveRouteNote(old, 5, "Old", "Jim"), { day: shift(-3), created_at: new Date(`${shift(-3)}T12:00:00`).toISOString() });
  ok(/^from Jim, \d+\/\d+$/.test(api.routeNoteFrom(api.routeNote(old, 5))), "an old note shows its day");
  old.collections.push({ customer_id: 1, date: shift(-1), gallons: 40, route_id: 5, client_id: "late", at: at(0).toISOString() });
  ok(!api.routeNote(old, 5).done, "a pickup added today for an earlier day does not clear it");

  // By time: only an entry made after the note was written. The clock is pinned to midday, clear of midnight.
  const noon = m => new Date(new Date(`${today}T12:00:00`).getTime() + m * 60000);
  const put = (st, id, m, more = {}) => st.collections.push({ customer_id: id, date: today, gallons: 40, route_id: 5, client_id: `p${id}${m}`, at: noon(m).toISOString(), ...more });
  const m = make();
  put(m, 1, -60);
  const eve = api.saveRouteNote(m, 5, "Ramp", "Jim", noon(0));
  ok(!api.routeNote(m, 5).done && !api.routeNote(m, 5, shift(1)).done, "written after a run with a stop skipped, it waits for the next run");
  ok(api.saveRouteNote(m, 5, " Ramp ", "SJ", noon(5)) === eve && eve.text === "Jim", "saving the same words changes nothing");
  put(m, 2, 10, { extra: true, gallons: 3 });
  ok(!api.routeNote(m, 5).done, "a barrel drop beside an oil stop is not a stop logged");
  put(m, 2, 20);
  ok(api.routeNote(m, 5).done && api.routeNote(m, 5, shift(1)) === null, "a second run the same day clears it as any other");
  const kept = api.saveRouteNote(m, 5, "Ramp", "Jim", noon(25));
  ok(kept !== eve && eve.removed_at && !api.routeNote(m, 5).done && !!api.routeNote(m, 5, shift(1)), "the same words saved after a stop was logged are kept for the next run");
  const again = api.saveRouteNote(m, 5, "Ramp and jugs", "SJ", noon(30));
  ok(again !== kept && kept.removed_at && again.text === "SJ" && !api.routeNote(m, 5).done, "new words are a new note, waiting for the next entry");
  ok(api.saveRouteNote(m, 5, " ") === null && api.routeNote(m, 5).task === again, "blank words save nothing");
  const two = make();
  const first = { ...api.saveRouteNote(two, 5, "Start north", "Jim", noon(0)) };
  two.tasks = [];
  api.saveRouteNote(two, 5, "North is closed", "SJ", noon(1));
  two.tasks.unshift(first);
  ok(api.routeNote(two, 5).text === "North is closed", "two phones each wrote one: the later shows, whichever the database lists first");
  const later = two.tasks[1];
  api.removeRouteNote(two, later);
  ok(api.routeNote(two, 5) === null, "deleting it does not bring back the older one");
  api.putTaskBack(two, later);
  ok(api.routeNote(two, 5).text === "North is closed" && two.tasks[0].removed_at, "Undo brings back only the one deleted");
  two.tasks[0].removed_at = null; api.removeRouteNote(two, two.tasks[0]);
  ok(api.routeNote(two, 5).text === "North is closed", "deleting an older one leaves a later one");
  const fix = make();
  api.recordCollection(fix, stop(1), 40);
  fix.collections[0].at = at(-60).toISOString();
  api.saveRouteNote(fix, 5, "Next run", "Jim", at(-30));
  api.recordCollection(fix, stop(1), 45);
  ok(!api.routeNote(fix, 5).done, "correcting an entry made before the note does not clear it");
  api.clearTodaysEntry(fix, 1); api.recordCollection(fix, stop(1), 50);
  ok(!api.routeNote(fix, 5).done, "nor does Edit and typing it again");
  const tote = make(); tote.routes[15] = [stop(1)];
  api.saveRouteNote(tote, 15, "Two totes", "Jim", noon(0));
  put(tote, 1, 5, { extra: true, gallons: 3, route_id: 15 });
  ok(api.routeNote(tote, 15).done, "on Drop tote the barrel is the stop");

  const c = make();
  api.saveRouteNote(c, 5, "One", "Jim");
  const back = api.dropRouteNotes(c, 5), stops = api.clearRoute(c, 5);
  ok(api.routeNote(c, 5) === null && back.length === 1, "Clear route takes the note");
  c.routes[5] = stops; back.forEach(x => api.putTaskBack(c, x));
  ok(api.routeNote(c, 5).text === "One", "Undo brings it back");
  c.tasks = []; api.putTaskBack(c, back[0]);
  ok(api.routeNote(c, 5).text === "One", "even when a refresh dropped it meanwhile");
  const page = fs.readFileSync("ops-myroute.html", "utf8");
  ok(page.includes("${routeNoteHtml(route.route_id)}") && page.includes(": routeNoteHtml(id, true)}"),
    "the note swipes off in the list of all routes only, never on the active route");
  ok(/function deletedNoteBar\(task\) \{\s+if \(removed\)[^\n]*removed = null;[^\n]*\s+if \(routeUndo\)[^\n]*routeUndo = null;/.test(page),
    "a deleted note's Undo takes the place of a stop's or a route's");
  ok(/\.ops-swipe-note > \.ops-route-note \{[^}]*touch-action: pan-y/.test(fs.readFileSync("ops.css", "utf8")),
    "sideways moves on a note are the page's, as on a stop, so the browser never takes the swipe");
  ok(/gone = d\.taskId \? task :/.test(page) && /route-note-delete": \{[^]{0,300}routeNoteEdit\.route === routeId\) \{ routeNoteEdit = null;/.test(page),
    "Delete takes only the note the form opened, and a swipe leaves another route's form open");
  ok(/opsKeyboardLift\(\(\) => document\.getElementById\("route-note-text"\)\)/.test(page), "the note's box is kept above a phone's keyboard");
  const saver = page.slice(page.indexOf('case "route-note-save"'), page.indexOf('case "rename"'));
  ok(/t\.client_id === e\.id/.test(saver) && /words === e\.was && !\(words && now && now\.done\)/.test(saver), "Save acts on the note the form opened");
  const sql = fs.readFileSync("db/schema.sql", "utf8");
  ok(/route_tasks_kind_check\s+check \(kind in \([^)]*'route_note'\)\)/.test(sql), "the database allows a route note");
}

// Calendar, past the store's 60 days: an empty answer means every entry was deleted; no answer keeps the file's.
(async () => {
  const OLDER = "2026-10-28", sn = { routes: [], route_names: [] };
  cal.setDay(OLDER, [{ customer_id: 2, name: "Birch", gallons: 70 }], [], [], [], sn);
  await cal.loadOlder(OLDER, null);
  ok(cal.dayGallons(OLDER) === 70, "an older day that cannot be read stays as the nightly file has it");
  await cal.loadOlder(OLDER, []);
  ok(cal.dayGallons(OLDER) === 0, "an older day whose only pickup was deleted shows none");
})().catch(err => ok(false, `older days: ${err.message}`)).then(() => {
  console.log(fails ? `${fails} FAILED` : "all shadow site checks passed");
  process.exit(fails ? 1 : 0);
});
