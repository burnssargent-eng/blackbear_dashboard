// Shared database (ops-db.js): what a save sends, with no network. The pages
// edit the store as before; saveStore compares it with the copy last sent, so
// every page action must turn into exactly the writes the database needs, and
// a store built from database rows must read back as the same routes.

process.chdir(require("path").join(__dirname, ".."));

const fs = require("fs");

const memory = {};
const window = {
  localStorage: {
    getItem: k => (k in memory ? memory[k] : null),
    setItem: (k, v) => { memory[k] = String(v); },
    removeItem: k => { delete memory[k]; },
  },
  confirm: () => true,
  // No supabase library: the page stays on this browser's copy.
};

const code = ["dashboard-utils.js", "route-utils.js", "ops-common.js", "site-gate.js", "ops-db.js"]
  .map(f => fs.readFileSync(f, "utf8")).join("\n");
const api = new Function("window", "const document = { getElementById: () => null };\n" + code + `
  return { opsOfficePhones, opsOfficeMine, gateCardHtml, setDb: v => { opsDb = v; }, getDb: () => opsDb, opsFlush, freshStore, saveStore, loadStore, assignToRoute, moveStop, removeStop, recordCollection, recordTheft,
    recordOilLeft, clearOilLeft, todaysOilLeft, oilLeftText, oilLeftEntry, oilLeftLastTagged, oilLeftTagNote, addShadowCustomer, createRoute, renameRoute, clearRoute, removeRoute, restoreRoute, todaysCollection, todayIso, opsDiff, opsSameShared, opsSharedPart,
    opsEnsureClientIds, opsStoreFromRows, opsDbAvailable, opsShared, opsWhere, shadowBannerHtml, OPS_STORAGE_KEY,
    opsTodayNote, opsTodayLabel, opsNoteDotHtml, opsSaveNotes, opsDayBefore, opsCollectedWith, opsCollectedWithText, opsSaveCollectedWith,
    takeOverCustomer, undoTakeOver, isReplaced, opsPredecessors,
    opsApplySiteEdits, opsSaveCustomer, opsPhoneStored, opsCustomerDbRow, opsSiteStatus, opsSaveStatus,
    opsRetryFailed, opsDismissFailed, opsFailedLabel, opsFailedPanelHtml, opsStatusText, opsDbBannerHtml, OPS_FAILED_KEY,
    addTask, setTaskDone, setTaskRemoved, recordDrop, recordReplace, opsTaskRow, saveRouteNote, routeNote,
    opsRefresh, opsCatchUp, opsPageShown, opsCacheStore, opsDbSave, opsListen, opsFetchRows, opsReadChanges, OPS_QUEUE_KEY, OPS_CACHE_KEY,
    opsSplitQueue, opsKeepQueue, opsQueueOps, opsSendHeld, opsHeldHtml };`)(window);

let fails = 0;
const ok = (cond, msg) => {
  if (!cond) { fails++; console.log("  FAIL " + msg); } else console.log("  ok   " + msg);
};

// ── Call ▾ leaves out whoever's view it is: the person signed in, or the one previewed (Sarge, 2026-12-31) ──
{
  const list = ["Jim", "SJ", "Patrick", "Greg"].map(name => ({ name }));
  const names = me => api.opsOfficeMine(list, me).map(p => p.name).join();
  memory["bbb-gate-role"] = "office";
  ok(names("Jim") === "SJ,Patrick,Greg", "Jim is not on his own Call list");
  memory["bbb-view-as"] = "driver";
  ok(names("Jim") === "Jim,SJ,Greg", "viewing as Patrick: Jim is on the list, Patrick is not");
  delete memory["bbb-view-as"]; delete memory["bbb-gate-role"];
}

// ── A pickup delete with no id, left on a phone by a page from before 2026-12-15 ──
{
  const idless = { t: "pickup-delete", client_id: null }, real = { t: "pickup-delete", client_id: "c1" };
  const other = { t: "left-delete", customer_id: 5, day: "2026-12-29" };
  memory[api.OPS_FAILED_KEY] = JSON.stringify([idless, real, other].map(op => ({ op, at: "2026-12-29T23:58:00Z", reason: "x" })));
  memory[api.OPS_QUEUE_KEY] = JSON.stringify([idless, real, other]);
  ok(api.opsReadChanges(api.OPS_FAILED_KEY).map(f => f.op.t).join() === "pickup-delete,left-delete" &&
    api.opsReadChanges(api.OPS_FAILED_KEY)[0].op.client_id === "c1", "a refused delete with no id is dropped; every other refused change is kept");
  ok(api.opsReadChanges(api.OPS_QUEUE_KEY).length === 2, "and it is dropped from the unsent changes too");
  delete memory[api.OPS_FAILED_KEY];
  delete memory[api.OPS_QUEUE_KEY];
  ok(api.opsReadChanges(api.OPS_FAILED_KEY).length === 0, "nothing kept on the device reads as no changes");
}

// ── Taps wait while the page shows the device's copy (opsHoldTaps) ──
{
  const handlers = {};
  const fakeDoc = { getElementById: () => null, querySelector: () => null, querySelectorAll: () => [], documentElement: { classList: { add() {}, remove() {}, toggle() {} } }, createElement: () => ({ setAttribute() {} }), body: { appendChild() {} },
    addEventListener: (type, fn) => { (handlers[type] = handlers[type] || []).push(fn); } };
  const hold = new Function("window", "document", code + "\nreturn { setDb: v => { opsDb = v; }, opsHoldTaps };")(
    { ...window, addEventListener() {} }, fakeDoc);
  hold.opsHoldTaps();
  // A tap target that sits inside the elements `inside` names (matched by selector text).
  const tap = inside => {
    const t = { closest: sel => (sel.split(",").some(s => inside.includes(s.trim())) ? t : null) };
    let held = false;
    handlers.click.forEach(fn => fn({ type: "click", target: t, preventDefault() { held = true; }, stopPropagation() {} }));
    return held;
  };
  const searchAdd = ["#ops-search [data-s-assign]", "button"];
  const searchNewRoute = ["#ops-search [data-s-act='newroute']"];
  const searchOpen = ["a[href]:not([href^='#'])"];
  const pageButton = ["#page, #banner", "#page", "button"];
  hold.setDb({ stale: true });
  ok(tap(searchAdd) && tap(searchNewRoute), "while updating, search's Add and + New Route wait");
  ok(!tap(searchOpen), "while updating, search still opens a customer");
  ok(tap(pageButton), "while updating, a page button waits");
  hold.setDb({ stale: false });
  ok(!tap(searchAdd) && !tap(pageButton), "once updated, nothing waits");
}

const snap = JSON.parse(fs.readFileSync("jamaal_routes.json", "utf8"));
const route = snap.routes.find(r => r.stops.length >= 3);
const rid = route.route_id;
let n = 0;
const makeId = () => `cid-${++n}`;
const today = api.todayIso();
const send = (before, store) => {
  api.opsEnsureClientIds(store, makeId);
  return api.opsDiff(before, api.opsSharedPart(store), { today, projectedFor: () => 42 });
};

// ── Not signed in: nothing changes ──
ok(!api.opsDbAvailable(), "without the library the database is off");
ok(!api.opsShared() && api.opsWhere() === "this browser only", "pages say 'this browser only'");
const local = api.freshStore(snap);
api.saveStore(local);
ok(memory[api.OPS_STORAGE_KEY] !== undefined, "saveStore still keeps this browser's copy");
ok(!api.shadowBannerHtml(local, snap).includes("Sign in"), "without the library the page falls back to this browser's copy");

// ── Sign-in screen: email and password, no emailed link ──
const gate = api.gateCardHtml(null);
ok(/type="email"[^>]*autocomplete="username"/.test(gate) && /type="password"[^>]*autocomplete="current-password"/.test(gate),
  "the sign-in screen asks for email and password, in a form password managers fill");
ok(!/link/i.test(gate), "no emailed link");
const notListed = api.gateCardHtml({ user: { email: "x@example.com" }, person: null });
ok(notListed.includes("not on the team list") && notListed.includes("data-gate-signout") && !notListed.includes("password"),
  "signed in but not on the team list: told so, with Sign out");

// ── Mixed versions after a deploy: a saved older page can load this ops-db.js
// without site-gate.js (Safari did, 2026-10-24), and a new page can load an
// older ops-db.js. Neither may crash. ──
{
  const fakeSupabase = { createClient: () => { throw new Error("no client without site-gate.js"); } };
  const w = { ...window, supabase: fakeSupabase };
  const lone = ["dashboard-utils.js", "route-utils.js", "ops-common.js", "ops-db.js"].map(f => fs.readFileSync(f, "utf8")).join("\n");
  let res = null, err = null;
  try {
    res = new Function("window", "const document = { getElementById: () => null };\n" + lone +
      "\nreturn { client: opsDbClient, available: opsDbAvailable() };")(w);
  } catch (e) { err = e; }
  ok(!err && res.client === null && !res.available,
    "ops-db.js without site-gate.js stays on the browser copy instead of failing" + (err ? ` (${err.message})` : ""));
  const session = {};
  let reloads = 0;
  const stale = { ...w, location: { reload: () => { reloads++; } },
    sessionStorage: { getItem: k => session[k] || null, setItem: (k, v) => { session[k] = v; }, removeItem: k => { delete session[k]; } } };
  const run = () => new Function("window", "const document = { getElementById: () => null };\n" + lone)(stale);
  run(); run();
  ok(reloads === 1, "a saved older page reloads itself once to fetch the current page, never in a loop");
  let older = null;
  try { older = require("child_process").execSync("git show 5e414a7:ops-db.js", { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }); } catch (e) { /* shallow clone */ }
  if (older) {
    let clash = null;
    try { new Function("window", fs.readFileSync("site-gate.js", "utf8") + "\n" + older); } catch (e) { clash = e; }
    ok(!clash, "site-gate.js declares nothing an older ops-db.js also declares" + (clash ? ` (${clash.message})` : ""));
  }
}

// ── A store from the database reads as the same routes ──
const customers = snap.assign_list.map(a => ({ id: a.customer_id, name: a.name, capacity: 100 }));
route.stops.forEach(s => { if (!customers.some(c => c.id === s.customer_id)) customers.push({ id: s.customer_id, name: s.name }); });
let dbId = 0;
const rows = {
  routes: snap.route_names.map(r => ({ id: r.route_id, name: r.name })).concat([{ id: -7, name: "Made on site" }]),
  stops: route.stops.map((s, k) => ({ id: ++dbId, route_id: rid, customer_id: s.customer_id, position: k + 1,
    must_get: s.must_get, jamaal_assignment_id: s.assignment_id })),
  customers: customers.concat([{ id: -9, name: "Site customer", city: "Stowe", capacity: 55, created_on: "2026-10-24" }]),
  collections: [{ customer_id: route.stops[0].customer_id, picked_on: today, gallons: 60, route_id: rid,
    client_id: "c-old", theft: true, theft_note: "lock cut", entered_at: "2026-10-24T13:00:00Z" }],
  outgoing: [{ client_id: "o-old", day: today, kind: "stillage", truck: "mammabear", gallons: null }],
  trucks: [{ route_id: rid, day: "2026-10-20", truck: "babybird" }, { route_id: rid, day: "2026-10-23", truck: "mackdaddy" }],
  drivers: [{ route_id: rid, day: "2026-10-23", driver: "Patrick" }, { route_id: rid, day: "2026-10-20", driver: "SJ" }],
  oilLeft: [{ customer_id: route.stops[2].customer_id, checked_on: today, gallons_left: 30, route_id: rid }],
};
const shared = api.opsStoreFromRows(rows, snap, { my: { routeId: rid } });
ok(shared.routes[rid].map(s => s.customer_id).join() === route.stops.map(s => s.customer_id).join(),
  "stops come back in position order");
ok(shared.routes[rid].map(s => s.assignment_id).join() === route.stops.map(s => s.assignment_id).join(),
  "source-site stops keep their assignment ids");
ok(shared.newRoutes.length === 1 && shared.newRoutes[0].route_id === -7, "routes made on the site come back as new routes");
ok(shared.added.length === 1 && shared.added[0].customer_id === -9 && shared.added[0].city === "Stowe",
  "customers made on the site come back as added customers");
ok(shared.trucks[rid] === "Mack Daddy", "a route's truck is its latest choice");
ok(shared.drivers[rid] === "Patrick", "a route's driver is its latest choice");
ok(shared.collections[0].theft && shared.collections[0].theft.note === "lock cut", "a theft comes back with its note");
ok(shared.outgoing[0].truck === "mammabear" && shared.outgoing[0].gallons === undefined, "a stillage run comes back");
ok(shared.my.routeId === rid, "My Route stays the device's own");
ok(api.todaysOilLeft(shared, route.stops[2].customer_id).gallons === 30 && shared.collections.length === 1,
  "Oil Left comes back as its own entry, not a pickup");
ok(api.opsStoreFromRows({ ...rows, oilLeft: undefined }, snap).oilLeft.length === 0,
  "before the oil_left table exists the store still loads, with no Oil Left");
ok(shared.nextId < -1000000000 && shared.nextId > -2147483648, "new ids start at a random point, inside the column's range");

// ── A pickup put in the database without a client_id (2026-12-15) ──
// 39 such rows turned into "39 new pickups + 1 delete" on every open, so each open inserted them again.
{
  const bare = d => ({ customer_id: route.stops[0].customer_id, picked_on: d, gallons: 50, route_id: null,
    client_id: null, theft: false });
  const base = api.opsStoreFromRows({ ...rows, collections: rows.collections.concat([bare("2026-12-08"), bare("2026-12-10")]) }, snap);
  const prev = api.opsSharedPart(base);
  const ops = send(prev, base);
  ok(!ops.some(o => /^pickup/.test(o.t)), "a pickup with no id in the database sends nothing when the page saves");
  ok(base.collections.filter(c => c.noId).every(c => !c.client_id), "and keeps no made-up id");
}

// ── Route tasks and barrel drops (Sarge, 2026-11-14) ──
{
  const base = api.opsStoreFromRows({ ...rows, collections: rows.collections.concat([{ customer_id: route.stops[1].customer_id,
    picked_on: today, gallons: 3, route_id: rid, client_id: "c-drop", theft: false, extra: true }]),
    tasks: [{ client_id: "t-old", route_id: rid, day: today, position: 1, kind: "task", text: "Load cones",
      customer_id: null, note: null, done_at: null, done_by: null, drop_client_id: null, removed_at: null }] }, snap);
  ok(base.collections.find(c => c.client_id === "c-drop").extra === true
     && !base.collections.find(c => c.client_id === "c-old").extra, "a barrel drop comes back marked extra");
  ok(base.tasks.length === 1 && base.tasks[0].text === "Load cones", "tasks come back from their rows");
  ok(api.opsStoreFromRows(rows, snap).tasks.length === 0, "before the route_tasks table exists the store loads with none");
  const prev = api.opsSharedPart(base);
  const next = api.opsSharedPart(base);
  const t = api.addTask(next, { routeId: rid, kind: "barrel_drop", customerId: route.stops[2].customer_id });
  api.setTaskDone(next, t, true, { name: "x" });
  api.setTaskRemoved(next, "t-old", true);
  let ops = api.opsDiff(prev, next, { today });
  const kinds = ops.map(o => o.t);
  ok(kinds.join() === "pickup-new,task-set,task-set", `a ticked drop task sends its pickup, then the tasks (${kinds.join()})`);
  const pick = ops[0].row;
  ok(pick.extra === true && pick.gallons === 3 && pick.client_id === t.drop_client_id, "the drop is sent as an extra 3");
  ok(ops.find(o => o.t === "task-set" && o.row.client_id === "t-old").row.removed_at, "Remove sends removed_at, never a delete");
  {
    const st = api.opsSharedPart(base);
    st.nextId = -5;
    const who = route.stops.find(x => !st.collections.some(c => c.customer_id === x.customer_id));
    api.recordReplace(st, who);
    const sent = api.opsDiff(prev, st, { today });
    ok(sent.map(o => o.t).join() === "route-new,route-stops,task-set" && sent[2].row.kind === "barrel_replace",
      `Replace sends the route, its stop, then the flag (${sent.map(o => o.t).join()})`);
    const mid = JSON.parse(JSON.stringify(st));
    api.recordDrop(st, who, rid, { swap: true });
    const after = api.opsDiff(mid, st, { today });
    ok(after.find(o => o.t === "pickup-new").row.swap === true && after.find(o => o.t === "task-set").row.done_at
      && after.find(o => o.t === "route-stops").remove.includes(who.customer_id), "Swapped sends the swap, closes the flag and takes the stop off");
    ok(!("swap" in pick), "a plain drop is sent without `swap`");
  }
  const plainPick = api.opsDiff(api.opsSharedPart(api.freshStore(snap)), (() => {
    const st = api.freshStore(snap); api.recordCollection(st, route.stops[0], 80); api.opsEnsureClientIds(st, makeId); return api.opsSharedPart(st);
  })(), { today })[0].row;
  ok(!("extra" in plainPick), "an ordinary pickup is sent without `extra`, so it saves before the column exists");
  const gone = api.opsSharedPart(base);
  gone.tasks = [];
  ok(api.opsDiff(prev, gone, { today }).length === 0, "a task dropping out of the load sends nothing");
}

// ── Taking over from: the old account replaced, the new one on its routes ──
{
  const st = api.opsStoreFromRows({ ...rows, customers: rows.customers.concat([
    { id: -20, name: "Old site account", city: "Stowe", replaced_by: -21 },
    { id: -21, name: "New site account", city: "Stowe", collected_with_town: "Waterbury" }]) }, snap);
  ok(st.replaced["-20"] === -21 && api.isReplaced(st, -20) && !api.isReplaced(st, -21),
    "a replaced customer comes back marked, and its new account does not");
  ok(st.added.find(c => c.customer_id === -21).collected_with === "Waterbury", "an added customer keeps its Collected with town");

  const before = api.opsSharedPart(shared);
  const work = JSON.parse(JSON.stringify(shared));
  const old = route.stops[1];
  const newC = api.addShadowCustomer(work, { name: "New owner", city: "Stowe", capacity: "", collected_with: "Waterbury" });
  const t = api.takeOverCustomer(work, { customer_id: old.customer_id, name: old.name, capacity: old.capacity }, newC);
  const ids = work.routes[rid].map(s => s.customer_id);
  ok(ids[1] === newC.customer_id && !ids.includes(old.customer_id) && ids.length === route.stops.length,
    "the new account takes the old one's place on its route, same position");
  const ops = api.opsDiff(before, api.opsSharedPart(work), { today });
  const at = type => ops.findIndex(o => o.t === type);
  ok(ops[at("customer")].row.collected_with_town === "Waterbury" && ops[at("customer")].row.periodicity_days === null,
    "the new customer is sent with its Collected with town and no Periodicity");
  ok(at("customer") < at("replace") && at("replace") < at("route-stops")
     && ops[at("replace")].id === old.customer_id && ops[at("replace")].by === newC.customer_id,
    "writes: new customer, then the old one marked replaced, then the route's stops");
  const stopOp = ops.find(o => o.t === "route-stops");
  const swapped = stopOp.set.find(x => x.customer_id === newC.customer_id);
  ok(swapped && swapped.position === 2 && swapped.jamaal_assignment_id === null && stopOp.added.includes(newC.customer_id)
     && stopOp.remove.join() === String(old.customer_id) && stopOp.set.length === 1,
    "the swap sends only the old stop off and the new one on, as a site stop in its place");

  const afterAdd = api.opsSharedPart(work);
  api.undoTakeOver(work, t);
  ok(work.routes[rid].map(s => s.customer_id).join() === route.stops.map(s => s.customer_id).join()
     && !api.isReplaced(work, old.customer_id) && !work.added.some(c => c.customer_id === newC.customer_id),
    "Undo puts the old account back on its route and removes the new one");
  const undoOps = api.opsDiff(afterAdd, api.opsSharedPart(work), { today });
  const u = type => undoOps.findIndex(o => o.t === type);
  ok(u("unreplace") >= 0 && u("unreplace") < u("route-stops") && u("route-stops") < u("customer-delete")
     && undoOps[u("customer-delete")].id === newC.customer_id,
    "Undo writes: old account active again, stops back, then the new customer deleted");

  // A site customer taken over is sent inactive if it is ever re-sent.
  const w2 = JSON.parse(JSON.stringify(st));
  const b2 = api.opsSharedPart(w2);
  w2.added.find(c => c.customer_id === -20).notes = "edited";
  const o2 = api.opsDiff(b2, api.opsSharedPart(w2), { today });
  ok(o2.length === 1 && o2[0].row.id === -20 && o2[0].row.active === false, "an edit never turns a replaced site customer back on");

  api.setDb({ rows: { customers: [{ id: 5, replaced_by: 6 }, { id: 6, replaced_by: 7 }, { id: 7 }] } });
  ok(api.opsPredecessors(7).join() === "6,5" && api.opsPredecessors(5).length === 0,
    "an account's predecessors follow a chain of takeovers");
  api.setDb(null);
}

// ── Page actions -> writes ──
const synced = api.opsSharedPart(shared);
ok(send(synced, shared).length === 0, "an untouched store sends nothing");

let s = JSON.parse(JSON.stringify(shared));
s.routes[rid] = api.moveStop(s.routes[rid], 0, 2);
let ops = send(synced, s);
ok(ops.length === 1 && ops[0].t === "route-stops" && ops[0].route_id === rid, "a reorder sends that route's stops once");
ok(ops[0].remove.length === 0 && ops[0].added.length === 0, "a reorder removes and adds nothing");
ok(ops[0].set.length === 3 && ops[0].set.find(x => x.customer_id === route.stops[0].customer_id).position === 3,
  "only the moved stops are sent, at their new positions");
ok(ops[0].set.every(x => x.jamaal_assignment_id > 0), "source-site stops keep their assignment ids");

s = JSON.parse(JSON.stringify(shared));
const extra = snap.assign_list.find(a => !route.stops.some(x => x.customer_id === a.customer_id));
api.assignToRoute(s, rid, [{ customer_id: extra.customer_id, name: extra.name, capacity: 50 }], true);
ops = send(synced, s);
const added = ops[0].set.find(x => x.customer_id === extra.customer_id);
ok(ops.length === 1 && added && added.must_get && added.jamaal_assignment_id === null && ops[0].set.length === 1
   && ops[0].added.join() === String(extra.customer_id) && !ops[0].remove.length, "Assign sends just the new Must Get stop");

s = JSON.parse(JSON.stringify(shared));
s.routes[rid] = api.removeStop(s.routes[rid], 1);
ops = send(synced, s);
ok(ops.length === 1 && ops[0].remove.join() === String(route.stops[1].customer_id) && !ops[0].added.length
   && ops[0].set.every(x => x.position < route.stops.findIndex(r => r.customer_id === x.customer_id) + 1),
  "removing a stop sends that stop off, and moves the later ones up");

s = JSON.parse(JSON.stringify(shared));
const stop = s.routes[rid][1];
api.recordCollection(s, stop, 75);
ops = send(synced, s);
ok(ops.length === 1 && ops[0].t === "pickup-new" && ops[0].row.gallons === 75 && ops[0].row.picked_on === today &&
  ops[0].row.projected_gal === 42 && ops[0].row.client_id === s.collections[1].client_id, "Save sends one new pickup, projection frozen");
const afterSave = api.opsSharedPart(s);
api.recordCollection(s, stop, 80);
ops = send(afterSave, s);
ok(ops.length === 1 && ops[0].t === "pickup-edit" && ops[0].values.gallons === 80, "saving again the same day is an edit, not a new pickup");
const afterEdit = api.opsSharedPart(s);
{
  // The customer page's edit form on a pickup the store holds: gallons and date.
  const t = JSON.parse(JSON.stringify(s));
  const c = t.collections.find(x => x.customer_id === stop.customer_id);
  c.gallons = 64;
  c.date = "2026-10-01";
  const edit = send(afterEdit, t);
  ok(edit.length === 1 && edit[0].t === "pickup-edit" && edit[0].client_id === c.client_id &&
    edit[0].values.gallons === 64 && edit[0].values.picked_on === "2026-10-01",
    "the customer page's Update on a pickup is one edit, with its new gallons and date");
}
s.collections = s.collections.filter(c => c.customer_id !== stop.customer_id);   // My Route's Undo
ops = send(afterEdit, s);
ok(ops.length === 1 && ops[0].t === "pickup-delete" && ops[0].client_id === afterSave.collections[1].client_id,
  "Undo deletes the pickup");

s = JSON.parse(JSON.stringify(shared));
api.recordTheft(s, s.routes[rid][1], 0, "barrel empty, lid off", new Date());
ops = send(synced, s);
ok(ops.length === 1 && ops[0].t === "pickup-new" && ops[0].row.theft === true && ops[0].row.theft_note === "barrel empty, lid off",
  "a theft is a pickup with the theft flag and note");
const firstTheft = api.opsSharedPart(s);
api.recordTheft(s, s.routes[rid][1], 5, "barrel empty, lid off; 5 gal left", new Date());
ops = send(firstTheft, s);
ok(ops.length === 1 && ops[0].t === "pickup-edit" && ops[0].values.gallons === 5, "editing a theft is an edit (the history keeps the first)");

s = JSON.parse(JSON.stringify(shared));
s.my = { routeId: rid };
const part = s.routes[rid][1];
api.recordCollection(s, part, 40);
send(synced, s);   // the pickup goes first, with its id
const afterPart = api.opsSharedPart(s);
api.recordOilLeft(s, part, 35);
ops = send(afterPart, s);
ok(ops.length === 1 && ops[0].t === "left-set" && ops[0].row.gallons_left === 35 && ops[0].row.checked_on === today &&
  ops[0].row.route_id === rid && ops[0].row.customer_id === part.customer_id,
  "Oil Left after a part pickup sends one oil_left row and leaves the pickup alone");
ok(api.todaysCollection(s, part.customer_id).gallons === 40 && api.oilLeftText(api.todaysOilLeft(s, part.customer_id)) === "Oil left: 35 gal",
  "the pickup still reads 40 collected; the 35 left is shown apart");
const afterLeft = api.opsSharedPart(s);
api.recordOilLeft(s, part, 20);
ops = send(afterLeft, s);
ok(ops.length === 1 && ops[0].t === "left-set" && ops[0].row.gallons_left === 20 && s.oilLeft.length === 2,
  "a second Oil Left the same day replaces the first");
api.clearOilLeft(s, part.customer_id);
ops = send(afterLeft, s);
ok(ops.length === 1 && ops[0].t === "left-delete" && ops[0].customer_id === part.customer_id && ops[0].day === today,
  "Remove deletes that day's Oil Left");
s = JSON.parse(JSON.stringify(shared));
api.recordOilLeft(s, { customer_id: extra.customer_id, name: extra.name }, 0);
ops = send(synced, s);
ok(ops.length === 1 && ops[0].row.gallons_left === 0 && ops[0].row.route_id === null,
  "0 left is recorded; a customer not on My Route has no route");
const browser = api.freshStore(snap);
api.recordOilLeft(browser, { customer_id: extra.customer_id, name: extra.name }, 12);
ok(browser.oilLeft.length === 1 && browser.collections.length === 0, "the browser copy keeps Oil Left too, outside collections");

// Oil Left's Tallow and Ice/Food (2026-12-15): independent tags; with one, the gallons may be blank.
const J = x => JSON.stringify(x);
ok(J(api.oilLeftEntry("", {})) === "null" && J(api.oilLeftEntry("-3", { tallow: true })) === "null",
  "blank gallons with no tag, or negative gallons, cannot be saved");
ok(J(api.oilLeftEntry(" ", { ice_food: true })) === '{"gallons":null,"ice_food":true}' &&
  J(api.oilLeftEntry("", { tallow: true, ice_food: true })) === '{"gallons":null,"tallow":true,"ice_food":true}' &&
  J(api.oilLeftEntry("60", { tallow: true, ice_food: false })) === '{"gallons":60,"tallow":true}' &&
  J(api.oilLeftEntry("0", null)) === '{"gallons":0}',
  "every mix saves: gallons alone, gallons + tags, one tag, both tags");
ok(api.oilLeftText({ gallons: 60, tallow: true }) === "Oil left: 60 gal · Tallow" &&
  api.oilLeftText({ gallons: null, tallow: true, ice_food: true }) === "Oil left · Tallow · Ice/Food",
  "the note names the tags, and leaves out gallons nobody typed");
s = JSON.parse(JSON.stringify(shared));
const xc = { customer_id: extra.customer_id, name: extra.name };
const afterPlain = api.opsSharedPart(s);
api.recordOilLeft(s, xc, 25);
ops = send(afterPlain, s);
ok(ops.length === 1 && !("tallow" in ops[0].row) && !("ice_food" in ops[0].row),
  "a reading with no tags sends no tag columns (saves before the schema adds them)");
const afterNoTag = api.opsSharedPart(s);
api.recordOilLeft(s, xc, null, { tallow: true, ice_food: true });
ops = send(afterNoTag, s);
ok(ops.length === 1 && ops[0].row.gallons_left === null && ops[0].row.tallow === true && ops[0].row.ice_food === true,
  "Tallow + Ice/Food with no gallons sends a blank gallons and both tags");
const afterBoth = api.opsSharedPart(s);
api.recordOilLeft(s, xc, 40, { ice_food: true });
ops = send(afterBoth, s);
ok(ops.length === 1 && ops[0].row.gallons_left === 40 && ops[0].row.tallow === false && ops[0].row.ice_food === true,
  "taking a tag off clears it in the database");
const fromRows = api.opsStoreFromRows({ ...rows, oilLeft: [
  { customer_id: extra.customer_id, checked_on: today, gallons_left: null, route_id: null, tallow: true, ice_food: false }] }, snap);
ok(fromRows.oilLeft[0].tallow === true && !("ice_food" in fromRows.oilLeft[0]) && fromRows.oilLeft[0].gallons === null,
  "a reading read back from the database keeps its tags");
// The last visit's tags show on the next visit ("12/5 · Tallow").
{
  const day = n => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);
  const st = { oilLeft: [{ customer_id: 9, date: day(10), gallons: 30, tallow: true }], collections: [] };
  const t = api.oilLeftLastTagged(st, 9, day(10));
  ok(t && api.oilLeftTagNote(t) === `${Number(day(10).slice(5, 7))}/${Number(day(10).slice(8))} · Tallow`,
    "a tagged visit shows on the next stop as month/day · tag, even with a pickup the same day");
  ok(api.oilLeftLastTagged(st, 9, day(5)) === null, "a later pickup (nightly) hides it");
  ok(api.oilLeftLastTagged({ ...st, collections: [{ customer_id: 9, date: day(4), gallons: 50 }] }, 9, null) === null,
    "a later site pickup hides it");
  ok(api.oilLeftLastTagged({ ...st, collections: [{ customer_id: 9, date: day(4), gallons: 1 }] }, 9, null) !== null,
    "an Empty (a code, not a pickup) leaves it showing");
  ok(api.oilLeftLastTagged({ ...st, oilLeft: st.oilLeft.concat([{ customer_id: 9, date: day(3), gallons: 20 }]) }, 9, null) === null,
    "a later untagged Oil Left reading hides it");
  ok(api.oilLeftLastTagged({ oilLeft: [{ customer_id: 9, date: api.todayIso(), tallow: true, gallons: null }], collections: [] }, 9, null) === null,
    "today's own reading is not the last visit's");
}

s = JSON.parse(JSON.stringify(shared));
s.trucks[rid] = "Cub";
ops = send(synced, s);
ok(ops.length === 1 && ops[0].t === "truck" && ops[0].truck === "newbiedoo" && ops[0].day === today, "a truck choice is today's, by key");
s.trucks[rid] = "";
ok(send(synced, s)[0].t === "truck-clear", "clearing the truck clears today's choice");
s = JSON.parse(JSON.stringify(shared));
s.drivers[rid] = "Greg";
ops = send(synced, s);
ok(ops.length === 1 && ops[0].t === "driver" && ops[0].driver === "Greg" && ops[0].day === today, "a driver choice is today's, by name");
s.drivers[rid] = "";
ok(send(synced, s)[0].t === "driver-clear", "clearing the driver clears today's choice");
s = JSON.parse(JSON.stringify(shared));
s.trucks[rid] = "Tundy";
ops = send(synced, s);
ok(ops.length === 1 && ops[0].truck === "tundy", "Tundy saves by its key");

s = JSON.parse(JSON.stringify(shared));
s.outgoing.push({ id: s.nextId--, date: today, kind: "schmutz", gallons: 300 });
ops = send(synced, s);
ok(ops.length === 1 && ops[0].t === "outgoing-new" && ops[0].row.gallons === 300 && ops[0].row.truck === null, "Schmutz logs one outgoing row");
s.outgoing = s.outgoing.filter(e => e.client_id !== "o-old");
ops = send(synced, s);
ok(ops.some(o => o.t === "outgoing-delete" && o.client_id === "o-old"), "removing a logged run deletes it");

{
  // Barr Hill's tanks: a reading is one added row, and its echo (the database's time format, a run's
  // own entered_at) is not a change that redraws the page.
  const at = "2026-12-30T15:00:00.123Z";
  s = JSON.parse(JSON.stringify(shared));
  s.tanks.push({ at, big: 65, small: 40, by: "Jim" });
  s.outgoing.push({ id: s.nextId--, date: today, at, kind: "stillage", truck: "babybird" });
  ops = send(synced, s);
  const tank = ops.find(o => o.t === "tank-new"), run = ops.find(o => o.t === "outgoing-new");
  ok(ops.length === 2 && tank.row.read_at === at && tank.row.big_pct === 65 && tank.row.small_pct === 40 && !("entered_by" in tank.row),
    "a tank reading sends one row, with its own time");
  ok(run.row.entered_at === at, "a run is sent with the time it was logged, so one sent late is not \"since\" a later reading");
  const back = api.opsStoreFromRows({ ...rows,
    outgoing: rows.outgoing.concat([{ ...run.row, entered_at: "2026-12-30T15:00:00.123+00:00" }]),
    tanks: [{ ...tank.row, read_at: "2026-12-30T15:00:00.123+00:00", people: { name: "Jim" } }] }, snap, {});
  ok(back.tanks[0].at === at && back.tanks[0].by === "Jim" && api.opsSameShared(api.opsSharedPart(s), api.opsSharedPart(back)),
    "read back, the reading and the run are the same data");
  const fast = api.opsStoreFromRows({ ...rows, tanks: [{ ...tank.row, read_at: "2027-03-01T00:00:00Z", entered_at: "2026-12-30T15:00:00Z", people: null }] }, snap, {});
  ok(fast.tanks[0].at === "2026-12-30T15:00:00.000Z" && fast.tanks[0].by === "", "a phone with a fast clock never pins its reading to the top");
  back.tanks[0].big = 70;
  ok(!api.opsSameShared(api.opsSharedPart(s), api.opsSharedPart(back)), "a different level is a change");
  ok(shared.tanks.length === 0, "before the tank_levels table exists the store still loads");
}

s = JSON.parse(JSON.stringify(shared));
const rNew = api.createRoute(s);
const cNew = api.addShadowCustomer(s, { name: "Pancake Hut", city: "Barre", capacity: "60", phone: "555" });
api.assignToRoute(s, rNew, [cNew], false);
api.renameRoute(s, rNew, "Barre run");
ops = send(synced, s);
const order = ops.map(o => o.t);
ok(order.indexOf("route-new") < order.indexOf("route-stops") && order.indexOf("customer") < order.indexOf("route-stops"),
  "a new route and customer go before the stop that points at them");
ok(ops.find(o => o.t === "route-new").name === "Barre run" && ops.find(o => o.t === "customer").row.phone === "555",
  "the route's name and the customer's phone go with them");
ok(rNew < -1000000000 && cNew.customer_id < -1000000000, "ids made on the device are far from the source site's");

// Route edits from the ⋯ menu (Sarge, 2026-12-01).
{
  const fromDb = api.opsStoreFromRows({ ...rows, routes: rows.routes.concat([{ id: -8, name: "Gone", removed_at: "2026-12-01T12:00:00Z" }])
    .map(r => (r.id === rid ? { ...r, site_name: "Our name" } : r)) }, snap);
  ok(fromDb.routeNames[rid] === "Our name" && !fromDb.newRoutes.some(r => r.route_id === -8) && fromDb.newRoutes.some(r => r.route_id === -7),
    "the database's site_name and removed_at reach the store: the name kept, a removed route hidden");
  const base = api.opsSharedPart(shared);
  let w = JSON.parse(JSON.stringify(shared));
  api.renameRoute(w, rid, "Morning loop", "source name");
  let o = send(base, w);
  ok(o.some(x => x.t === "route-site-name" && x.id === rid && x.name === "Morning loop") && !o.some(x => x.t === "route-name"),
    "renaming a source-site route sends site_name, never its name");
  api.renameRoute(w, rid, "", "source name");
  o = send(base, w);
  ok(!o.some(x => x.t === "route-site-name"), "renaming it straight back sends nothing");
  w = JSON.parse(JSON.stringify(shared));
  api.clearRoute(w, rid);
  o = send(base, w);
  ok(o.length === 1 && o[0].t === "route-stops" && o[0].route_id === rid && o[0].set.length === 0
     && o[0].remove.length === route.stops.length, "Clear route takes off the stops this device knew of");
  w = JSON.parse(JSON.stringify(shared));
  const undo = api.removeRoute(w, -7);
  o = send(base, w);
  ok(o.some(x => x.t === "route-remove" && x.id === -7) && !o.some(x => x.t === "route-new"), "Remove route marks the site route removed");
  const afterRemove = api.opsSharedPart(w);
  api.restoreRoute(w, undo);
  o = send(afterRemove, w);
  ok(o.some(x => x.t === "route-new" && x.id === -7 && x.restored), "Undo sends the route back with restored (removed_at cleared)");
  ok(api.opsFailedLabel({ t: "route-site-name", name: "X" }) === "Route name · X" &&
    api.opsFailedLabel({ t: "route-remove", id: -7 }) === "Route removed · route -7", "a refused rename or removal has a label");
}

// ── Sending the queue (opsFlush with a stand-in database) ──
(async () => {
  let online = true, refuse = false;
  const sent = [];
  const call = (table, kind) => ({
    abortSignal: () => {
      const req = { eq: () => req, not: () => req,
        then: (done, fail) => Promise.resolve(!online
          ? { error: { message: "TypeError: Load failed" }, status: 0 }
          : refuse ? { error: { message: 'new row violates check constraint "collections_gallons_check"' }, status: 400 }
          : (sent.push(`${kind} ${table}`), { error: null, status: 201 })).then(done, fail) };
      return req;
    },
  });
  const client = { from: t => ({ upsert: () => call(t, "upsert"), update: () => call(t, "update"), delete: () => call(t, "delete") }) };
  const truckOp = { t: "truck", route_id: rid, day: today, truck: "babybird" };
  api.setDb({ client, person: { name: "Test" }, user: { id: "u" }, queue: [], failed: [], offline: false,
    flushing: null, refreshWanted: false, onRemote: null });
  const db = api.getDb();

  await api.opsFlush();   // nothing to send, as when a page opens
  ok(db.flushing === null, "an empty flush leaves nothing marked as running");
  db.queue.push(truckOp);
  await api.opsFlush();
  ok(sent.length === 1 && db.queue.length === 0, "a save after an empty flush is sent (the 2026-10-24 bug)");

  online = false;
  db.queue.push({ ...truckOp, truck: "mammabear" });
  await api.opsFlush();
  ok(db.queue.length === 1 && db.offline && db.flushing === null, "offline: the change waits in the queue");
  online = true;
  await api.opsFlush();
  ok(db.queue.length === 0 && !db.offline && sent.length === 2, "back online: the next flush sends it");

  // A change the database refuses is kept on the device, not only in the open page (2026-11-14).
  db.rows = { customers: [{ id: 4242, name: "Test <Diner>" }] };
  const pickupOp = { t: "pickup-new", row: { customer_id: 4242, picked_on: "2026-11-13", gallons: 40, client_id: "p-1" } };
  refuse = true;
  db.queue.push(pickupOp, { ...truckOp, truck: "cub" });
  await api.opsFlush();
  const stored = JSON.parse(memory[api.OPS_FAILED_KEY] || "[]");
  ok(db.queue.length === 0 && db.failed.length === 2 && !db.offline,
    "refused: each change is set aside and the queue moves on (not treated as offline)");
  ok(stored.length === 2 && stored[0].op.row.client_id === "p-1" && /check constraint/.test(stored[0].reason) && stored[0].at,
    "refused changes are stored on the device with when and why, so a reload keeps them");
  ok((fs.readFileSync("ops-db.js", "utf8").match(/failed: opsReadChanges\(OPS_FAILED_KEY\)/g) || []).length === 2,
    "a page opening reads the stored refused changes back");
  ok(api.opsStatusText() === "up to date", "no warning in the banner, and it never claims they saved");
  ok(api.opsFailedLabel(pickupOp) === "Pickup · Test <Diner> · 11/13 · 40 gal", "a refused pickup reads as who, day and gallons");
  const panel = api.opsFailedPanelHtml();
  ok(panel.includes("Test &lt;Diner&gt;") && !panel.includes("<Diner>") && /data-ops-failed-retry="1"/.test(panel)
     && /data-ops-failed-dismiss="0"/.test(panel) && panel.includes("check constraint"),
    "Review lists each with its reason, Try again and Dismiss, names escaped");
  ok(/id="ops-failed-review"[^>]*hidden/.test(api.opsDbBannerHtml()) && !api.opsDbBannerHtml().includes("ops-sync-wait"),
    "Review stays hidden: a refused change interrupts nobody (Sarge, 2026-12-30)");

  refuse = false;
  const before = sent.length;
  await api.opsRetryFailed(0);
  ok(sent.length === before + 1 && sent[sent.length - 1] === "upsert collections" && db.failed.length === 1
     && JSON.parse(memory[api.OPS_FAILED_KEY]).length === 1, "Try again sends it, and it leaves the stored list");
  refuse = true;
  await api.opsRetryFailed(0);
  ok(db.failed.length === 1 && JSON.parse(memory[api.OPS_FAILED_KEY]).length === 1,
    "refused again: it is set aside again, never lost");
  online = false; refuse = false;
  await api.opsRetryFailed(0);
  ok(db.failed.length === 0 && db.queue.length === 1 && db.offline, "Try again with no signal waits in the queue like any save");
  online = true;
  await api.opsFlush();
  refuse = true;
  db.queue.push({ ...truckOp, truck: "babybird" });
  await api.opsFlush();
  api.opsDismissFailed(0);
  ok(db.failed.length === 0 && memory[api.OPS_FAILED_KEY] === "[]" && api.opsStatusText() === "all saved"
     && api.opsFailedPanelHtml() === "" && /id="ops-failed-review"[^>]*hidden/.test(api.opsDbBannerHtml()),
    "Dismiss drops it from the device; the banner reads all saved and hides Review");
  refuse = false;
  {
    const src = fs.readFileSync("ops-db.js", "utf8"), out = src.slice(src.indexOf('closest("[data-ops-signout]")'));
    const cleared = out.slice(0, out.indexOf("removeItem"));
    ok(/OPS_CACHE_KEY/.test(cleared) && !/OPS_QUEUE_KEY|OPS_FAILED_KEY/.test(cleared),
      "Sign out clears this person's copies but never an unsent or refused change");
  }

  // One change the server keeps failing on must not hold up the ones behind it (2026-12-30).
  {
    let up = true, reads = 0, signal = true, throws = false;
    const went = [];
    const answer = row => ({ abortSignal: () => {
      if (row.truck === "bad" && throws) throw new TypeError("broken change");
      return Promise.resolve(!signal ? { error: { message: "Load failed" }, status: 0 }
        : !up || row.truck === "bad" ? { error: { message: "server error" }, status: 500 } : (went.push(row.truck), { error: null, status: 201 }));
    } });
    const fake = { from: () => ({ upsert: answer, update: answer, delete: answer,
      select: () => ({ limit: () => { reads++; return Promise.resolve(up ? { data: [], error: null } : { data: null, error: { message: "down" } }); } }) }) };
    const op = truck => ({ ...truckOp, truck });
    const start = queue => { api.setDb({ client: fake, person: { name: "Test" }, user: { id: "u" }, queue, failed: [], offline: false,
      flushing: null, refreshWanted: false, onRemote: null, synced: {} }); return api.getDb(); };
    // The truck name goes through as typed: opsSend sends op.truck.
    let q = start([op("bad"), op("cub")]);
    for (let i = 0; i < 4; i++) await api.opsFlush();
    ok(q.queue.length === 2 && q.failed.length === 0 && JSON.parse(memory[api.OPS_QUEUE_KEY])[0].tries === 4,
      "a server error is tried again, the count kept on the device");
    await api.opsFlush();
    ok(q.queue.length === 0 && q.failed.length === 1 && went.join() === "cub" && !q.offline,
      "the fifth time, with the database answering, it is set aside and the next change goes");
    q = start([op("bad"), op("cub")]);
    throws = true;
    for (let i = 0; i < 5; i++) await api.opsFlush();
    ok(q.queue.length === 0 && q.failed.length === 1, "so is a change that breaks the sending code itself");
    q = start([op("cub")]);
    up = false;
    for (let i = 0; i < 8; i++) await api.opsFlush();
    ok(q.queue.length === 1 && q.failed.length === 0, "an outage drops nothing, however many tries");
    up = true; signal = false; reads = 0;
    q = start([op("cub")]);
    for (let i = 0; i < 8; i++) await api.opsFlush();
    ok(q.queue.length === 1 && q.failed.length === 0 && reads === 0, "no signal drops nothing either");
    memory[api.OPS_QUEUE_KEY] = '[null,{},5,{"t":"left-delete"}]';
    ok(api.opsReadChanges(api.OPS_QUEUE_KEY).length === 1, "junk in the kept queue is skipped, so the page still opens");
    memory[api.OPS_QUEUE_KEY] = '{"a":1}';
    ok(api.opsReadChanges(api.OPS_QUEUE_KEY).length === 0, "a kept queue that is not a list reads as empty");
    delete memory[api.OPS_QUEUE_KEY];
  }

  // Today's note stays, with its dot, until the stop is logged (Jim, 2026-12-30), also on a page left open.
  const RealDate = Date;
  const at = iso => { global.Date = class extends RealDate { constructor(...a) { super(...(a.length ? a : [iso])); } }; };
  const notesSent = [];
  const table = name => ({
    update: row => ({ eq: (_, id) => { notesSent.push(["update", name, id, row]); return { error: null }; } }),
    upsert: row => { notesSent.push(["upsert", name, row]); return { error: null }; },
    delete: () => ({ eq: (_, id) => ({ in: (_, days) => { notesSent.push(["delete", name, id, days.join()]); return { error: null }; } }) }),
  });
  const log = (date, extra) => api.getDb().store.collections.push({ customer_id: 7, date, gallons: 1, ...(extra ? { extra } : {}) });
  const flag = () => api.opsNoteDotHtml(7).includes("ops-note-dot");
  api.setDb({ client: { from: table }, store: { collections: [] }, index: new Map(),
    rows: { customers: [{ id: 7, notes: "gate code" }], dailyNotes: [{ customer_id: 7, day: "2026-12-20", note: "long gone" }] } });
  at("2027-01-04T21:30:00");   // Jim, Monday night
  ok(api.opsTodayNote(7) === "" && !flag(), "a note that cleared under the old two-day rule does not come back");
  log("2027-01-03");
  await api.opsSaveNotes(7, { notes: "gate code", today: " drop a barrel by the door " }, { notes: "gate code", today: "" });
  ok(notesSent.length === 1 && notesSent[0][0] === "upsert" && notesSent[0][2].day === "2027-01-04" && notesSent[0][2].note === "drop a barrel by the door",
     "Today's note is saved for today, trimmed; an unchanged Notes is not sent and nothing is deleted");
  ok(api.opsTodayNote(7) === "drop a barrel by the door" && flag() && api.opsTodayLabel(7) === "Today", "it shows with its dot; an earlier pickup does not clear it");
  at("2027-01-09T10:00:00");
  ok(flag() && api.opsTodayLabel(7) === "Today (from 1/4)", "still there days later, saying since when");
  ok(api.opsNoteDotHtml([5, 7]).includes("ops-note-dot") && api.opsNoteDotHtml([5, 6]) === "" && api.opsNoteDotHtml([]) === "",
    "a route has the dot when any of its stops has a waiting note, and none otherwise");
  log("2027-01-09", true);
  ok(flag(), "a barrel drop beside the stop's entry does not clear it");
  log("2027-01-09");
  ok(!flag() && api.opsTodayNote(7) === "drop a barrel by the door", "logging the stop, even Empty, takes the dot off; the words stay that day");
  ok(api.opsNoteDotHtml([5, 7]) === "", "and off its route");
  notesSent.length = 0;
  await api.opsSaveNotes(7, { notes: "gate code", today: "both barrels full" }, { notes: "gate code", today: "drop a barrel by the door" });
  ok(notesSent[0][2].day === "2027-01-10" && notesSent[1][0] === "delete" && notesSent[1][3] === "2027-01-04" && flag(),
     "a note written after the stop is logged is for the next visit, and replaces the old one");
  at("2027-01-10T10:00:00");
  ok(flag() && api.opsTodayNote(7) === "both barrels full", "and that day's pickup does not clear it overnight");
  notesSent.length = 0;
  await api.opsSaveNotes(7, { notes: "gate code 1234", today: "" }, { notes: "gate code", today: "both barrels full" });
  ok(notesSent.length === 2 && notesSent[0][0] === "update" && notesSent[1][0] === "delete" && notesSent[1][3] === "2027-01-10"
     && api.opsTodayNote(7) === "" && !flag(), "emptying it deletes it; Notes goes on the customer");
  await api.opsSaveNotes(7, { notes: "", today: "bring a lid" }, { notes: "", today: "" });
  log("2027-01-10");
  at("2027-01-11T00:01:00");
  ok(api.opsTodayNote(7) === "", "the day after it is logged the words go too");
  api.getDb().store.collections = [];
  at("2027-06-01T10:00:00");
  global.Date.now = () => new RealDate("2027-06-01T10:00:00").getTime();
  api.getDb().index = new Map([[7, { last_pickup: "2027-02-01" }]]);
  ok(api.opsTodayNote(7) === "", "a pickup older than the store's 60 days still clears it");
  ok(api.opsDayBefore("2026-03-01") === "2026-02-28" && api.opsDayBefore("2027-01-01") === "2026-12-31"
     && api.opsDayBefore("2026-11-02") === "2026-11-01", "the day before crosses month and year ends");
  global.Date = RealDate;

  // A customer added on the site (Sarge, 2026-12-29): its notes edit too, and the store's own copy of
  // the customer follows, or the next Edit info save would send the old notes back.
  {
    const mine = () => ({ customer_id: -5, name: "The Barn", city: "Woodstock", notes: "old", phone: "" });
    const store = { ...api.freshStore({ routes: [] }), shared: true, added: [mine()] };
    notesSent.length = 0;
    api.setDb({ client: { from: table }, queue: [], store, synced: api.opsSharedPart(store),
      rows: { customers: [{ id: -5, notes: "old" }], dailyNotes: [] } });
    await api.opsSaveNotes(-5, { notes: "new gate", today: "" }, { notes: "old", today: "" });
    ok(notesSent.length === 1 && notesSent[0][2] === -5 && notesSent[0][3].notes === "new gate", "a site-added customer's notes save");
    const diff = () => api.opsDiff(api.getDb().synced, api.opsSharedPart(store), { today: "2026-12-29" });
    ok(diff().length === 0, "and queue nothing more");
    store.added[0].phone = "802";
    ok(diff().length === 1 && diff()[0].row.notes === "new gate", "a later Edit info save keeps the new notes");
    notesSent.length = 0;
    api.getDb().queue = [{ t: "customer", row: { id: -5, notes: "old" } }];
    api.getDb().flushing = Promise.resolve();
    const err = await api.opsSaveNotes(-5, { notes: "newer", today: "" }, { notes: "new gate", today: "" }).catch(e => e);
    ok(err instanceof Error && /still being sent/.test(err.message) && !notesSent.length,
      "while the customer itself waits to be sent, the save says so instead of being lost");
    // Everything else on the page saves on its row too (the Barn at Peacefield, 2026-12-29).
    api.getDb().queue = [];
    const was = { name: "The Barn", town: "Woodstock", capacity: null, address: "", phone: "802", collected_with: "", region: "", themes: [], model: "", season: "" };
    await api.opsSaveCustomer(-5, { ...was, name: "The Barn 2", town: "Pomfret", capacity: 110, address: "1 A St",
      region: "Central", themes: ["Ski Slopes"], model: "will_call" }, was);
    const sent = notesSent[notesSent.length - 1][3];
    ok(sent.name === "The Barn 2" && sent.city === "Pomfret" && sent.capacity === 110 && sent.loc === null
      && sent.site_region === "Central" && sent.site_themes[0] === "Ski Slopes" && sent.site_model === "will_call"
      && !("site_name" in sent) && !("site_town" in sent) && !("site_capacity" in sent),
      "a site-added customer saves region, themes and type like any other, and its own name, town and capacity");
    ok(store.added[0].name === "The Barn 2" && store.added[0].city === "Pomfret" && diff().length === 0
      && api.opsCustomerDbRow(-5).site_region === "Central", "the page's copies follow and nothing is sent twice");
    await api.opsSaveStatus(-5, "inactive", "2026-12-29");
    ok(api.opsSiteStatus(-5).status === "inactive", "and it can be marked inactive");
    store.added.push({ customer_id: -6, name: "Just Added", city: "Barre" });
    const fresh = api.opsCustomerDbRow(-6);
    ok(fresh && fresh.name === "Just Added" && "site_model" in fresh && api.opsCustomerDbRow(-7) === null,
      "one not read back yet still has a row, so its page offers every field");
    // The guard: no page may offer a site-added customer (negative id) less than the rest.
    const second = /\b(?:id|customer_id) *(?:>=?|<=) *0\b/;
    ["ops-customer.html", "ops-assign.html", "ops-inactive.html", "ops-search.js"].forEach(f => {
      const bad = fs.readFileSync(f, "utf8").split("\n").filter(l => second.test(l) && !/siteHistory/.test(l));
      ok(!bad.length, `${f} holds nothing back from a customer added on the site ${bad[0] || ""}`);
    });
    const page = fs.readFileSync("ops-customer.html", "utf8");
    ok((page.match(/data-notes-edit>/g) || []).length === 2 && !/customer_id > 0[^`]*`<button[^`]*data-notes-edit/.test(page),
      "the customer page offers ✎ Edit on Notes whoever added the customer");
  }

  // Collected with: a one-off town's customer picked up on another town's run.
  notesSent.length = 0;
  api.setDb({ client: { from: table }, rows: { customers: [
    { id: 1496, city: "New Haven", collected_with_town: "Middlebury" }, { id: 8, city: "Barre", collected_with_town: null }] } });
  const cw = api.opsCollectedWith(1496);
  ok(cw && cw.town === "New Haven" && cw.with === "Middlebury" && api.opsCollectedWithText(cw) === "New Haven · w/ Middlebury"
     && api.opsCollectedWith(8) === null && api.opsCollectedWith(9) === null,
     "collected with: \"New Haven · w/ Middlebury\" for a marked customer, nothing for the rest");
  ok(api.opsCollectedWithText({ town: "", with: "Middlebury" }) === "w/ Middlebury", "no town of its own: just w/ Middlebury");
  await api.opsSaveCollectedWith(1496, "  ");
  ok(notesSent[0][0] === "update" && notesSent[0][2] === 1496 && notesSent[0][3].collected_with_town === null
     && api.opsCollectedWith(1496) === null, "clearing it stores null and the marker goes");

  // Customer page edits: name, town, capacity beat the source site's; address and phone in place.
  ok(api.opsPhoneStored("(802) 555-0123") === "+18025550123" && api.opsPhoneStored("1-802-555-0123") === "+18025550123"
     && api.opsPhoneStored("ext 12") === "ext 12" && api.opsPhoneStored(" ") === "", "phones are stored +1XXXXXXXXXX, others as typed");
  const editSnap = { assign_list: [{ customer_id: 50, name: "Old Name", city: "Burlington" }, { customer_id: 51, name: "Other", city: "Barre" }],
    routes: [{ route_id: 1, stops: [{ customer_id: 50, name: "Old Name" }] }] };
  const editIndex = new Map([[50, { id: 50, name: "Old Name", town: "Burlington" }], [51, { id: 51, name: "Other", town: "Barre City" }]]);
  const editRows = [{ id: 50, name: "Old Name", city: "Burlington", capacity: 55, address: "1 A St", phone: null,
    site_name: "New Name", site_town: "Winooski", site_capacity: null, collected_with_town: null }, { id: 51, name: "Other", city: "Barre" }];
  api.opsApplySiteEdits(editSnap, editIndex, editRows);
  ok(editSnap.assign_list[0].name === "New Name" && editSnap.assign_list[0].city === "Winooski" && editSnap.routes[0].stops[0].name === "New Name"
     && editIndex.get(50).town === "Winooski" && editIndex.get(51).town === "Barre City" && editSnap.assign_list[1].city === "Barre",
     "site name and town show on the Assign list, routes and projection rows; others untouched");
  editRows[0].site_name = null;
  api.opsApplySiteEdits(editSnap, editIndex, editRows);
  ok(editSnap.assign_list[0].name === "Old Name" && editIndex.get(50).name === "Old Name", "clearing an edit brings back the source site's name");
  const st = api.opsStoreFromRows({ routes: [{ id: 1, name: "R" }], stops: [{ id: 9, route_id: 1, customer_id: 50, position: 1, must_get: false }],
    customers: [{ ...editRows[0], site_name: "New Name", site_capacity: 70 }], collections: [], outgoing: [], trucks: [] }, editSnap);
  ok(st.routes[1][0].name === "New Name" && st.routes[1][0].capacity === 70, "route stops carry the site's name and capacity");

  notesSent.length = 0;
  api.setDb({ client: { from: table }, rows: { customers: editRows.map(r => ({ ...r, site_name: "New Name" })) }, snap: editSnap, index: editIndex });
  const opened = { name: "New Name", town: "Winooski", capacity: 55, address: "1 A St", phone: "", collected_with: "" };
  await api.opsSaveCustomer(50, { ...opened }, opened);
  ok(notesSent.length === 0, "an untouched Save sends nothing (an official town the nightly set is never cleared)");
  await api.opsSaveCustomer(50, { ...opened, name: "Old Name", capacity: 60, address: "2 B St", phone: "802 555 0123" }, opened);
  const edSent = notesSent[0] && notesSent[0][3];
  ok(edSent && edSent.site_name === null && edSent.site_capacity === 60 && !("site_town" in edSent) && edSent.address === "2 B St" && edSent.loc === null
     && edSent.phone === "+18025550123" && edSent.phone_source === "site",
     "the source site's own name clears the edit; a new capacity is kept; an address empties the pin; phone stored as site");
  ok(api.opsCustomerDbRow(50).site_capacity === 60 && editSnap.assign_list[0].name === "Old Name", "the page's copy follows the save");
  notesSent.length = 0;
  await api.opsSaveCustomer(50, { ...opened, town: "Burlington" }, opened);
  ok(notesSent[0][3].site_town === null, "picking the source site's city clears the town edit");

  // Status and region from the customer page.
  notesSent.length = 0;
  const stIndex = new Map([[60, { id: 60, name: "S", town: "Stowe", section: "ranked", status: "50/50 default",
    projected_gal: 40, range_low: 30, range_high: 50, days_past_full: -3, days_until_75: 2, pct_full: 72, last_pickup: "2026-10-01" }]]);
  stIndex.asOf = "2026-11-02";
  const stSnap = { assign_list: [{ customer_id: 60, name: "S", city: "Stowe" }], routes: [] };
  api.setDb({ client: { from: table }, rows: { customers: [{ id: 60, name: "S", city: "Stowe", site_status: null }] },
    snap: stSnap, index: stIndex });
  ok(api.opsSiteStatus(60, "2026-10-01") === null, "no status: open");
  await api.opsSaveStatus(60, "inactive", "2026-11-02");
  ok(notesSent[0][3].site_status === "inactive" && notesSent[0][3].site_status_since === "2026-11-02"
     && api.opsSiteStatus(60, "2026-10-01").status === "inactive", "marking inactive saves the status and its day");
  ok(stIndex.get(60).projected_gal === null && stIndex.get(60).days_until_75 === null && stIndex.get(60).section === "inactive",
     "marked since the projections were built, the row drops its projection at once");
  ok(api.opsSiteStatus(60, "2026-11-03") === null, "a pickup after its day ends it");
  await api.opsSaveStatus(60, null, null);
  ok(notesSent[1][3].site_status === null && stIndex.get(60).projected_gal === 40 && stIndex.get(60).days_until_75 === 2 && stIndex.get(60).section === "ranked",
     "reopened: the status clears and the row's projection comes back");
  stIndex.asOf = "2026-11-05";
  await api.opsSaveStatus(60, "closed_season", "2026-11-02");
  ok(stIndex.get(60).projected_gal === 40, "once the nightly has built after the day, its row is trusted as it is");
  notesSent.length = 0;
  const regOpened = { name: "S", town: "Stowe", capacity: null, address: "", phone: "", collected_with: "", region: "", themes: ["Ski Slopes"] };
  await api.opsSaveCustomer(60, { ...regOpened, region: "Central", themes: [] }, regOpened);
  ok(notesSent[0][3].site_region === "Central" && Array.isArray(notesSent[0][3].site_themes) && notesSent[0][3].site_themes.length === 0,
     "Change region and unticking a theme send site_region and an explicit empty theme list");

  // ── My Route's Call ▾: office numbers live only in the database, read by members ──
  ok(Array.isArray(await api.opsOfficePhones()) && (await api.opsOfficePhones()).length === 0,
    "signed out (no database), Call ▾ has no numbers and does not show");
  {
    const schema = fs.readFileSync("db/schema.sql", "utf8");
    const block = schema.slice(schema.indexOf("create table if not exists public.office_phones"));
    ok(/enable row level security/.test(block) && /for select to authenticated\s+using \(\(select public\.is_member\(\)\)\)/.test(block)
       && /revoke all on public\.office_phones from anon, authenticated;\s*grant select on public\.office_phones to authenticated;/.test(block),
      "office_phones: members read it, nobody writes it from the site, the public key sees nothing");
  }
  {
    const schema = fs.readFileSync("db/schema.sql", "utf8");
    const membersOnly = schema.match(/foreach t in array array\[([^\]]+)\] loop\s+execute format\('drop policy if exists "members only"/);
    ok(/alter table public\.route_tasks\s+enable row level security/.test(schema) && membersOnly && /'route_tasks'/.test(membersOnly[1])
       && /public\.daily_notes, public\.route_tasks from anon/.test(schema),
      "route_tasks: row-level security, members only, nothing for the public key");
    ok(!/route_tasks/.test(fs.readFileSync("supabase_sync.py", "utf8")),
      "the nightly and the 7am route reset never touch route_tasks");
  }

  await raceTests();

  console.log(fails ? `\n${fails} FAILURE(S)` : "\nALL CHECKS PASSED");
  process.exit(fails ? 1 : 0);
})();

// ── Remote redraws never undo a local write (the My Route save glitch, 2026-12-01) ──
// A refresh reads the database; if a local write lands after that read began, the rows it brings
// back are older than the page. Drawing them reverted the save (the stop went back to uncollected
// at the top of the list, then turned green when the write's own echo arrived).
async function raceTests() {
  const { fakeSupabase, wait } = require("./lib/fake_supabase");
  const stops = route.stops.slice(0, 3);
  const baseTables = () => ({
    routes: [{ id: rid, name: route.name || "R", sort: 1 }],
    route_stops: stops.map((s, k) => ({ id: k + 1, route_id: rid, customer_id: s.customer_id, position: k + 1,
      must_get: false, jamaal_assignment_id: s.assignment_id })),
    customers: stops.map(s => ({ id: s.customer_id, name: s.name, capacity: 100 })),
    collections: [], outgoing: [], route_trucks: [], oil_left: [], daily_notes: [], route_tasks: [],
  });
  // A page open on My Route, signed in, with what it drew recorded.
  const openPage = async (fake, extra = {}) => {
    api.setDb({ client: fake.client, person: { name: "Test" }, user: { id: "u" }, snap, index: new Map(),
      queue: [], failed: [], offline: false, flushing: null, refreshWanted: false, onRemote: null, rows: null });
    const db = api.getDb();
    db.rows = await api.opsFetchRows();
    db.store = api.opsStoreFromRows(db.rows, snap, { my: { routeId: rid } });
    db.synced = api.opsSharedPart(db.store);
    const draws = [];
    db.onRemote = s => draws.push(JSON.parse(JSON.stringify(s)));
    Object.assign(db, extra);
    return { db, draws };
  };
  const has = (s, id) => !!api.todaysCollection(s, id);
  const settle = () => wait(1200);   // past any follow-up refresh and echo

  // 1. A refresh already reading when Save is tapped (one waiting for the gallons box to blur).
  {
    const fake = fakeSupabase(baseTables());
    const { db, draws } = await openPage(fake);
    fake.timing.readMs = 300;
    fake.timing.writeMs = 40;
    const refresh = api.opsRefresh();   // reads now, answers at 300 ms
    await wait(20);
    const page = db.store;              // Save: the stop goes green on the page at once
    const stop = page.routes[rid][0];
    api.recordCollection(page, stop, 52);
    api.saveStore(page);
    await refresh;
    await settle();
    const readAt = Math.min(...fake.log.filter(l => l.startsWith("read collections")).slice(-2).map(l => Number(l.split("@")[1])));
    const wroteAt = Number((fake.log.find(l => l.startsWith("write upsert collections")) || "@NaN").split("@")[1]);
    ok(fake.tables.collections.length === 1 && wroteAt < 300, "race set up: the pickup was written while the refresh was still reading");
    ok(draws.every(s => has(s, stop.customer_id)), "a refresh that began reading before Save never redraws the stop as uncollected"
      + (draws.some(s => !has(s, stop.customer_id)) ? ` (draw ${draws.findIndex(s => !has(s, stop.customer_id)) + 1} of ${draws.length} lost it)` : ""));
    ok(has(db.store, stop.customer_id), "the page's store still holds the pickup afterwards");
    void readAt;
  }

  // 2. The same race through the live channel: another phone's change arrives as Save is tapped.
  {
    const fake = fakeSupabase(baseTables(), { echoMs: 0 });
    const { db, draws } = await openPage(fake);
    api.opsListen();
    fake.timing.readMs = 300;
    fake.timing.writeMs = 40;
    await fake.client.from("route_trucks").upsert({ route_id: rid, day: today, truck: "newbiedoo" }, { onConflict: "route_id,day" });
    await wait(720);                    // the echo's refresh has started reading
    const page = db.store;
    const stop = page.routes[rid][1];
    api.recordCollection(page, stop, 61);
    api.saveStore(page);
    await settle();
    ok(draws.length > 0 && draws.every(s => has(s, stop.customer_id)),
      "a live update landing during a Save never redraws without the pickup");
    ok(draws.length > 0 && draws[draws.length - 1].trucks[rid] === "Cub" && has(draws[draws.length - 1], stop.customer_id),
      "the other phone's change still arrives, with the pickup");
  }

  // 3. Two refreshes overlap: the older read must not land over the newer one.
  {
    const fake = fakeSupabase(baseTables());
    const { db, draws } = await openPage(fake);
    fake.timing.readMs = 300;
    const slow = api.opsRefresh();      // reads the old state, answers at 300 ms
    await wait(10);
    fake.tables.route_trucks.push({ route_id: rid, day: today, truck: "newbiedoo" });   // another phone
    fake.timing.readMs = 30;
    const quick = api.opsRefresh();
    await Promise.all([slow, quick]);
    await settle();
    ok(draws.length > 0 && draws[draws.length - 1].trucks[rid] === "Cub" && db.store.trucks[rid] === "Cub",
      "an older read answering last never puts back what a newer one showed");
  }

  // 4. Writes sent straight to the database (not through the queue) are covered too: Today's note.
  {
    const fake = fakeSupabase(baseTables());
    const { db } = await openPage(fake);
    fake.timing.readMs = 300;
    fake.timing.writeMs = 40;
    const id = stops[0].customer_id;
    const refresh = api.opsRefresh();
    await wait(20);
    await api.opsSaveNotes(id, { notes: "", today: "two barrels" }, { notes: "", today: "" });
    await refresh;
    await settle();
    ok(fake.tables.daily_notes.length === 1, "race set up: today's note was written during the refresh");
    ok(api.opsTodayNote(id) === "two barrels", "a refresh that began before a note was saved does not wipe it");
    void db;
  }

  // 5. A save's own echo redraws nothing: a whole-page redraw a second after Save could land on a
  // swipe, a hold or a box being opened, and it changed nothing anyone could see.
  {
    const fake = fakeSupabase(baseTables(), { echoMs: 0, writeMs: 40, readMs: 60 });
    const { db, draws } = await openPage(fake);
    api.opsListen();
    const page = db.store;
    api.recordCollection(page, page.routes[rid][2], 45);
    api.saveStore(page);
    await settle();
    ok(fake.tables.collections.length === 1 && fake.log.filter(l => l.startsWith("read collections")).length >= 2,
      "the echo's refresh ran and read the pickup back");
    ok(draws.length === 0, `its own echo does not redraw the page (${draws.length} redraw(s))`);
  }

  // 7. An address, note or phone changed on another device redraws the page; nothing changed, no redraw.
  {
    const fake = fakeSupabase(baseTables());
    const { draws } = await openPage(fake);
    await api.opsRefresh();
    ok(draws.length === 0, "a refresh with nothing new redraws nothing");
    const id = stops[0].customer_id;
    for (const [field, value] of [["address", "12 New St"], ["notes", "gate on left"], ["phone", "802-555-0199"]]) {
      fake.tables.customers.find(c => c.id === id)[field] = value;
      const before = draws.length;
      await api.opsRefresh();
      ok(draws.length === before + 1, `another device's ${field} edit alone redraws the page`);
    }
  }

  // 8. An edit to a pickup deleted on another device is set aside, not counted as saved.
  {
    const fake = fakeSupabase({ ...baseTables(), collections: [{ id: 1, client_id: "kept", customer_id: stops[0].customer_id,
      picked_on: today, gallons: 40, source: "site" }] });
    const { db } = await openPage(fake);
    db.queue.push({ t: "pickup-edit", client_id: "gone", values: { gallons: 55 } },
                  { t: "pickup-edit", client_id: "kept", values: { gallons: 45 } });
    await api.opsFlush();
    ok(db.failed.length === 1 && db.failed[0].op.client_id === "gone" && /deleted/.test(db.failed[0].reason),
      "an edit that changed no row is set aside with its reason");
    ok(fake.tables.collections[0].gallons === 45 && db.queue.length === 0, "an edit to a pickup still there saves");
    await settle();   // the refresh a refused change asks for

    // A new pickup the database refuses leaves the page showing what the database holds.
    const page = await openPage(fake);
    page.db.store.collections.push({ customer_id: stops[1].customer_id, name: "x", gallons: 30, date: today, route_id: null, client_id: "no" });
    page.db.synced = api.opsSharedPart(page.db.store);
    page.db.queue.push({ t: "not-a-change" });   // refused
    await api.opsFlush();
    await settle();
    ok(page.db.failed.length === 1 && page.draws.length === 1 && !page.db.store.collections.some(c => c.client_id === "no"),
      "after a refused change the page redraws from the database, so the stop is open again");
  }

  // 9. Two devices on one route: a save sends what THIS device changed, never the whole list.
  {
    const onRoute = fake => fake.tables.route_stops.filter(r => r.route_id === rid).map(r => r.customer_id);
    const other = snap.assign_list.filter(a => !stops.some(x => x.customer_id === a.customer_id)).slice(0, 2);
    const theirs = { route_id: rid, customer_id: other[0].customer_id, position: 4, must_get: false, jamaal_assignment_id: null };
    const mine = { customer_id: other[1].customer_id, name: other[1].name, capacity: 50 };

    // Dispatch adds a stop after this phone loaded; the phone then adds its own.
    let fake = fakeSupabase(baseTables());
    let { db } = await openPage(fake);
    fake.tables.route_stops.push({ id: 99, ...theirs });
    api.assignToRoute(db.store, rid, [mine], false);
    api.saveStore(db.store);
    await settle();
    ok(onRoute(fake).includes(theirs.customer_id) && onRoute(fake).includes(mine.customer_id) && onRoute(fake).length === 5,
      "a stop added on another device survives this phone's add");

    // The phone reorders and clears; dispatch's stop, unknown to it, stays.
    fake = fakeSupabase(baseTables());
    ({ db } = await openPage(fake));
    fake.tables.route_stops.push({ id: 99, ...theirs });
    db.store.routes[rid] = api.moveStop(db.store.routes[rid], 0, 2);
    api.saveStore(db.store);
    await settle();
    ok(onRoute(fake).length === 4 && onRoute(fake).includes(theirs.customer_id), "a reorder keeps another device's stop");
    api.clearRoute(db.store, rid);
    api.saveStore(db.store);
    await settle();
    ok(onRoute(fake).join() === String(theirs.customer_id), "Clear route takes off only the stops this phone knew of");

    // A stop removed on another device is not put back by this phone's reorder.
    fake = fakeSupabase(baseTables());
    ({ db } = await openPage(fake));
    const gone = stops[0].customer_id;
    fake.tables.route_stops = fake.tables.route_stops.filter(r => r.customer_id !== gone);
    db.store.routes[rid] = api.moveStop(db.store.routes[rid], 0, 2);
    api.saveStore(db.store);
    await settle();
    ok(!onRoute(fake).includes(gone) && onRoute(fake).length === 2, "a reorder never puts back a stop removed elsewhere");

    // When a stop went on its route is kept: through Clear and Undo, through a move, and not overwritten by an
    // older time (My Route's finished stops and the 12:05am job compare it with the pickup).
    fake = fakeSupabase(baseTables());
    fake.tables.route_stops.forEach(r => { r.updated_at = "2026-12-01T12:00:00+00:00"; });
    ({ db } = await openPage(fake));
    const times = () => fake.tables.route_stops.filter(r => r.route_id === rid).map(r => new Date(r.updated_at).toISOString().slice(0, 10)).join();
    const was = api.clearRoute(db.store, rid);
    api.saveStore(db.store);
    await settle();
    ok(onRoute(fake).length === 0, "cleared");
    db.store.routes[rid] = was;
    api.saveStore(db.store);
    await settle();
    ok(onRoute(fake).length === 3 && times() === "2026-12-01,2026-12-01,2026-12-01", "Undo of Clear route puts the stops back with the day they went on");
    fake.tables.route_stops[0].updated_at = "2026-12-05T12:00:00+00:00";   // put on afresh by another phone
    db.store.routes[rid] = api.moveStop(db.store.routes[rid], 0, 2);
    api.assignToRoute(db.store, rid, [mine], false);
    api.saveStore(db.store);
    await settle();
    ok(onRoute(fake).length === 4 && fake.tables.route_stops[0].updated_at.startsWith("2026-12-05")
      && fake.tables.route_stops.every(r => r.updated_at), "a move beside an added stop sends no older time, and leaves none blank");

    // A finished stop assigned again is written even when another phone (or the 12:05am job) has taken it off.
    fake = fakeSupabase(baseTables());
    ({ db } = await openPage(fake));
    const x = stops[0];
    api.recordCollection(db.store, x, 50);
    const logged = api.todaysCollection(db.store, x.customer_id).at;
    api.saveStore(db.store);
    await settle();
    ok(fake.tables.collections[0].entered_at === logged, "a pickup is sent with the time it was logged");
    fake.tables.route_stops = fake.tables.route_stops.filter(r => r.customer_id !== x.customer_id);
    ok(api.assignToRoute(db.store, rid, [x], false) === 1, "a finished stop can be assigned again");
    api.saveStore(db.store);
    await settle();
    ok(onRoute(fake).includes(x.customer_id), "assigning it again puts it back on, though its row had gone");

    // A whole-route change queued by a page from before this fix is still sent as it was.
    fake = fakeSupabase(baseTables());
    ({ db } = await openPage(fake));
    db.queue.push({ t: "stops", route_id: rid, stops: [{ customer_id: stops[2].customer_id, position: 1, must_get: false,
      jamaal_assignment_id: null }] });
    await api.opsFlush();
    ok(onRoute(fake).join() === String(stops[2].customer_id) && !db.failed.length, "an old queued whole-route change still sends");
  }

  // 5b. One request with no answer is not an empty table; "no such column" still falls back.
  for (const [status, empties] of [[0, false], [503, false], [400, true]]) {
    const fake = fakeSupabase({ ...baseTables(), route_drivers: [{ route_id: rid, day: today, driver: "Greg" }] });
    const { db, draws } = await openPage(fake);
    const from = fake.client.from;
    fake.client.from = name => {
      const t = from(name);
      if (name !== "route_drivers") return t;
      return { ...t, select: (...a) => { const q = t.select(...a);
        q.range = () => Promise.resolve({ data: null, error: { message: "x" }, status }); return q; } };
    };
    await api.opsRefresh();
    await settle();
    ok(empties ? !db.store.drivers[rid] : db.store.drivers[rid] === "Greg" && db.offline && !draws.length,
      empties ? "a table the database lacks still reads as empty" : `a read with no answer (${status}) keeps the page's copy, as offline`);
    fake.client.from = from;
    if (!empties) {   // the signal is back, with nothing queued and nothing new
      await api.opsCatchUp();
      ok(db.offline === false, "a page that went offline with nothing to send recovers by itself");
    }
  }

  // 5c. Places with a gap in the database: a stop added at the end stays at the end.
  {
    const fake = fakeSupabase(baseTables());
    fake.tables.route_stops.forEach((s, k) => { s.position = [1, 5, 9][k]; });
    const { db } = await openPage(fake);
    const extra = snap.assign_list.find(a => !stops.some(s => s.customer_id === a.customer_id));
    api.assignToRoute(db.store, rid, [extra], false);
    api.saveStore(db.store);
    await settle();
    const placed = fake.tables.route_stops.filter(s => s.route_id === rid).sort((a, b) => a.position - b.position).map(s => s.customer_id);
    ok(placed.join() === [...stops.map(s => s.customer_id), extra.customer_id].join(), "a stop added to a route with gaps lands last");
  }

  // 5d. Back to a page the phone kept whole: reloaded only when this device's copies moved on.
  {
    const fake = fakeSupabase(baseTables());
    const { db } = await openPage(fake);
    let reloads = 0;
    window.location = { reload: () => { reloads++; } };
    db.user = { id: "u1" };
    api.opsCacheStore(db.store);
    memory[api.OPS_QUEUE_KEY] = "[]";
    api.opsPageShown({ persisted: false });
    api.opsPageShown({ persisted: true });
    ok(reloads === 0, "Back to a page nothing has changed since: it returns as it was left");
    memory[api.OPS_QUEUE_KEY] = JSON.stringify([{ t: "pickup-new", row: { client_id: "z" } }]);
    api.opsPageShown({ persisted: true });
    ok(reloads === 1, "Back after a save on another page: loaded afresh, so its next save cannot drop that one");
    memory[api.OPS_QUEUE_KEY] = "[]";
  }

  // 5e. The login lapsed with no signal to renew it: still signed in, offline. Signed out: the card.
  for (const kept of [true, false]) {
    const mem = kept ? { "sb-x-auth-token": JSON.stringify({ user: { id: "u1" } }) } : {};
    const w = { localStorage: { getItem: k => (k in mem ? mem[k] : null), setItem: (k, v) => { mem[k] = String(v); }, removeItem: k => { delete mem[k]; },
        key: i => Object.keys(mem)[i], get length() { return Object.keys(mem).length; } },
      supabase: { createClient: () => ({ auth: { getSession: async () => ({ data: { session: null }, error: { name: "AuthRetryableFetchError" } }) } }) } };
    const key = new Function("window", "document", code + "\nreturn OPS_CACHE_KEY;")(window, { getElementById: () => null });
    mem[key] = JSON.stringify({ user_id: "u1", person: { name: "Greg", role: "driver_basic" }, store: {} });
    const s = await new Function("window", "document", code + "\nreturn opsDbSession;")(w, { getElementById: () => null });
    ok(kept ? s && s.offline && s.person.name === "Greg" && s.user.id === "u1" : s === null,
      kept ? "no signal to renew a lapsed login: the driver keeps working offline" : "no login on the device: the sign-in card");
  }

  // 5f. A cleared driver or truck stays cleared, over an earlier day's choice.
  for (const blanks of [true, false]) {   // false: a database whose check still refuses a blank
    const old = [{ route_id: rid, day: "2026-12-01", driver: "Greg" }], oldTruck = [{ route_id: rid, day: "2026-12-01", truck: "mammabear" }];
    const fake = fakeSupabase({ ...baseTables(), route_drivers: old, route_trucks: oldTruck });
    const from = fake.client.from;
    if (!blanks) fake.client.from = name => ({ ...from(name), upsert: (row, o) => (row.driver === "" || row.truck === ""
      ? { abortSignal: () => Promise.resolve({ error: { code: "23514", message: "violates check constraint" }, status: 400 }) } : from(name).upsert(row, o)) });
    const { db } = await openPage(fake);
    ok(db.store.drivers[rid] === "Greg" && db.store.trucks[rid] === "Mamma Bear", "an earlier day's driver and truck carry over");
    db.store.drivers[rid] = ""; db.store.trucks[rid] = "";
    api.saveStore(db.store);
    await settle();
    await api.opsRefresh();
    ok(blanks ? !db.store.drivers[rid] && !db.store.trucks[rid] : db.store.drivers[rid] === "Greg" && !db.failed.length && !db.queue.length,
      blanks ? "cleared, they stay cleared after a fresh read" : "a database from before the change takes the clear as it did, refusing nothing");
    if (blanks) {
      db.store.drivers[rid] = "Patrick";
      api.saveStore(db.store);
      await settle();
      ok(fake.tables.route_drivers.filter(d => d.day === today).map(d => d.driver).join() === "Patrick", "and a new pick the same day takes the blank's place");
    }
  }

  // 5g. Unsent changes belong to the person who made them.
  {
    const Q = api.OPS_QUEUE_KEY, C = api.OPS_CACHE_KEY;
    const pickup = (id, by) => ({ t: "pickup-new", row: { client_id: id, customer_id: 1, picked_on: today, gallons: 50 }, ...(by ? { by } : {}) });
    const shift = by => ({ t: "time-edit", client_id: "shift", values: { stop_at: "x" }, by });
    const pat = { id: "pat", name: "Patrick" }, greg = { id: "greg", name: "Greg" };
    const kept = () => JSON.parse(memory[Q]);
    const signIn = async (who, fake) => {
      const split = api.opsSplitQueue({ id: who.id }, { name: who.name });
      const page = await openPage(fake, { user: { id: who.id }, person: { name: who.name }, ...split });
      return page.db;
    };
    const ids = fake => fake.tables.collections.map(c => c.client_id).join();

    memory[Q] = JSON.stringify([pickup("a", pat), shift(pat), pickup("b", greg)]);
    let fake = fakeSupabase({ ...baseTables(), time_entries: [{ client_id: "shift", user_id: "pat" }] });
    let db = await signIn(greg, fake);
    await api.opsFlush();
    ok(ids(fake) === "b" && kept().map(o => o.by.id).join() === "pat,pat", "Greg signed in: Greg's pickup goes, Patrick's changes stay on the phone");
    ok(/1 unsent from Patrick/.test(api.opsHeldHtml()) && /1 time clock change from Patrick/.test(api.opsHeldHtml())
      && api.opsHeldHtml().length && api.opsDbBannerHtml().includes("data-ops-held-send"), "the banner says whose they are, with Send now");
    ok(api.opsStatusText() === "all saved", "and they do not count as Greg's unsent changes");
    api.opsQueueOps([pickup("c")]);
    ok(kept().map(o => o.by.name).join() === "Patrick,Patrick,Greg", "a new save is Greg's, and writing it keeps Patrick's");
    await api.opsFlush();
    await api.opsSendHeld();
    ok(ids(fake) === "b,c,a" && kept().length === 1 && kept()[0].t === "time-edit" && !/data-ops-held-send/.test(api.opsHeldHtml()),
      "Send now sends the pickup under Greg; Patrick's shift still waits");
    ok(!fake.tables.collections.some(c => "by" in c), "the name stays on the phone: it is never sent as a column");
    db = await signIn(pat, fake);
    await api.opsFlush();
    ok(fake.tables.time_entries[0].stop_at === "x" && kept().length === 0 && api.opsHeldHtml() === "", "Patrick signs in again: the shift goes by itself");

    // Offline: Send now loses nothing.
    memory[Q] = JSON.stringify([pickup("d", pat)]);
    fake = fakeSupabase(baseTables());
    db = await signIn(greg, fake);
    const from = fake.client.from;
    fake.client.from = () => ({ upsert: () => ({ abortSignal: () => Promise.resolve({ error: { message: "Load failed" }, status: 0 }) }) });
    await api.opsSendHeld();
    ok(db.queue.length === 1 && kept().length === 1 && kept()[0].row.client_id === "d", "Send now with no signal: it waits, still on the phone");
    fake.client.from = from;

    // A queue from before names were kept: the last person this phone knew, else whoever is signed in.
    memory[Q] = JSON.stringify([pickup("e")]);
    memory[C] = JSON.stringify({ user_id: "pat", person: { name: "Patrick" }, store: {} });
    let split = api.opsSplitQueue({ id: "greg" }, { name: "Greg" });
    ok(split.held.length === 1 && split.held[0].by.name === "Patrick" && kept()[0].by.id === "pat", "an old unnamed change goes to the last person the phone knew, named on the phone at once");
    delete memory[C];
    ok(api.opsSplitQueue({ id: "greg" }, { name: "Greg" }).held.length === 1, "and stays theirs once that copy is gone");
    memory[Q] = JSON.stringify([pickup("f")]);
    split = api.opsSplitQueue({ id: "greg" }, { name: "Greg" });
    ok(split.queue.length === 1 && !split.held.length, "with nobody remembered it is sent as before");

    // Someone else signed in from another tab: this page's changes must not go under that name.
    memory[Q] = JSON.stringify([pickup("g", pat)]);
    fake = fakeSupabase(baseTables());
    db = await signIn(pat, fake);
    memory["sb-x-auth-token"] = JSON.stringify({ user: { id: "greg" } });
    window.localStorage.key = i => Object.keys(memory)[i];
    Object.defineProperty(window.localStorage, "length", { configurable: true, get: () => Object.keys(memory).length });
    await api.opsFlush();
    ok(!fake.tables.collections.length && kept().length === 1, "a page left open after another sign-in sends nothing under the new name");
    delete memory["sb-x-auth-token"];
    memory[Q] = "[]";
  }

  // 5g-2. A route note over the wire: written, read back, cleared by an entry, with no change left to send.
  {
    memory[api.OPS_QUEUE_KEY] = "[]";
    const fake = fakeSupabase(baseTables());
    const { db } = await openPage(fake);
    const n = api.saveRouteNote(db.store, rid, "Back by 2", "Jim");
    api.saveStore(db.store);
    await settle();
    const row = fake.tables.route_tasks[0];
    ok(row && row.kind === "route_note" && row.created_at === n.created_at, "a route note is saved with the time it was written");
    row.created_at = row.created_at.replace("Z", "+00:00");   // as the database gives it back
    const read = api.opsStoreFromRows(await api.opsFetchRows(), snap);
    ok(!api.opsDiff(api.opsSharedPart(db.store), api.opsSharedPart(read), { today: api.todayIso() }).length, "read back it is no change to send");
    await wait(5);
    api.recordCollection(db.store, db.store.routes[rid][0], 40);
    api.saveStore(db.store);
    ok(api.routeNote(db.store, rid).done, "the next stop saved puts its dot out");
    await settle();
    ok(fake.tables.collections.length === 1 && fake.tables.collections[0].entered_at > row.created_at, "the pickup carries its own time, after the note's");
  }

  // 5h. The database's side (db/schema.sql), as text; run for real by hand when it changes.
  {
    const sql = fs.readFileSync("db/schema.sql", "utf8");
    const job = sql.slice(sql.indexOf("cron.schedule('swap-tote-clear'")).split("$cron$")[1];
    ok(/::date\s+< \(now\(\)/.test(job) && /s\.updated_at < t\.done_at/.test(job), "the 3am job clears any earlier swap, never a stop put on after it");
    const done = sql.slice(sql.indexOf("cron.schedule('done-stops-clear'")).split("$cron$")[1];
    ok(/c\.picked_on < \(now\(\)/.test(done) && /c\.entered_at > s\.updated_at/.test(done) && /c\.source = 'site'/.test(done)
      && /c\.gallons <> 2 or c\.theft or c\.route_id = s\.route_id/.test(done) && /new\.gallons <> 2 or new\.theft/.test(sql) && /insert into public\.activity_log/.test(done), "the 12:05am job takes off only stops logged on an earlier day, after they went on the route");
    ok(sql.includes("cron.schedule('done-stops-clear', '5 4,5,7,8 * * *'") && /'America\/New_York'\) in \(0, 3\)\s/.test(done),
      "it runs just after midnight Vermont time, summer and winter: the page's own rule stops hiding them at midnight; again at 3:05am for late sends");
    ok(/s\.route_id = 9 /.test(done) && /s\.route_id = 15 /.test(done) && /'swap tote'/.test(done) && /else not c\.extra end/.test(done),
      "it treats the tote routes as stopFinished does, and a barrel drop never clears an oil stop");
    const trig = sql.slice(sql.indexOf("create trigger customers_edit_rebuild"), sql.indexOf("execute function public.dispatch_edit_rebuild"));
    ok(/new\.id < 0 and \(old\.name, old\.city, old\.capacity\)/.test(trig) && /name, city, capacity\s+on public/.test(trig),
      "an edit to a site-added customer's own name, town or capacity starts the rebuild");
    ok(/'tundy', ''\)\)/.test(sql) && /route_drivers_driver_check\s+check \(char_length\(driver\) <= 40\)/.test(sql), "a blank truck and driver are allowed");
  }

  // 6. Every remote-redraw path goes through the one guard.
  {
    const src = fs.readFileSync("ops-db.js", "utf8");
    const body = name => { const at = src.indexOf(`function ${name}(`); return src.slice(at, src.indexOf("\n}\n", at)); };
    ok(/opsFreshRead\(\)/.test(body("opsRefresh")) && /opsFreshRead\(\)|opsReadIsStale\(/.test(body("opsInstantFinish")),
      "opsRefresh and opsInstantFinish both check that no local write landed since their read began");
    ok((body("opsInstantFinish").match(/opsStartSync\(\)/g) || []).length === 2, "a page opened with unsent changes starts syncing too");
    ["opsSaveNotes", "opsSaveCollectedWith", "opsSaveStatus", "opsSaveCustomer", "opsSaveCapacity", "opsContactsSave"]
      .forEach(fn => ok(/opsDirectWrite\(/.test(body(fn)), `${fn} marks its write, so a refresh reading meanwhile is dropped`));
  }
}
