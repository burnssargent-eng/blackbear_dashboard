/*
 * The shared database for the shadow pages (Supabase; db/schema.sql). Loaded
 * after ops-common.js, with the supabase-js library before it.
 *
 * Signed in and on the team list (`people`), a page's store comes from the
 * database instead of this browser, and every saveStore() sends what changed:
 * the store is compared with the copy last sent, so the pages edit it exactly
 * as before. Changes wait in a queue kept on the device until they are sent,
 * so a save in a dead zone goes out once there is signal, under the name of the
 * person who made it (opsSplitQueue). Changes made by
 * anyone else arrive live and the page redraws.
 *
 * Not signed in, a page shows only the sign-in screen (email and password;
 * a device stays signed in until Sign out). Only if the library cannot load
 * does a page fall back to this browser's own copy, as before.
 *
 * Kept on the device: the queue, the last changes the database refused (no
 * warning: the page goes on and shows what the database holds; Sarge,
 * 2026-12-30. ?debug on the address lists them, with Review), the last copy loaded (to open offline), and which route is My
 * Route (each phone drives its own).
 */

// The project address and key come from site-gate.js, loaded just before.
// A browser can pair a saved older page (no site-gate.js) with this file for a
// few minutes after a deploy: then the page stays on this browser's copy for
// that one load instead of failing.
const opsGateLoaded = typeof gateShow === "function";
// A saved older page (it loads the library but not site-gate.js) reloads
// once, which fetches the current page; the flag stops a reload loop.
(function opsReloadStalePage() {
  if (typeof window === "undefined" || !window.location || !window.sessionStorage) return;
  try {
    if (opsGateLoaded) { window.sessionStorage.removeItem("bbb-stale-reload"); return; }
    if (!window.supabase || window.sessionStorage.getItem("bbb-stale-reload")) return;
    window.sessionStorage.setItem("bbb-stale-reload", "1");
    window.location.reload();
  } catch (err) { /* storage blocked: stay on the browser copy */ }
})();
const OPS_DB_URL = opsGateLoaded ? GATE_DB_URL : "";
const OPS_DB_KEY = opsGateLoaded ? GATE_DB_KEY : "";
const OPS_QUEUE_KEY = "bbb-ops-queue-v1";
const OPS_CACHE_KEY = "bbb-ops-shared-cache-v1";
// The last rows read from the database (customers with addresses and notes, today's notes, ...),
// so a page can draw before the database answers (ops-instant, Sarge 2026-11-30). This device's
// own storage, for the signed-in member only; Sign out removes it with the rest.
const OPS_ROWS_KEY = "bbb-ops-rows-v1";
// Changes the database refused, as { op, at, reason }. Kept on the device like
// the queue (Sarge, 2026-11-14): until then they lived only in the open page,
// so a reload lost the pickup for good.
const OPS_FAILED_KEY = "bbb-ops-failed-v1";
// This person's last time clock rows (ops-time.html), so the page opens with no signal. The name starts
// like OPS_ROWS_KEY's, so site-gate.js's sign-out clears it too.
const OPS_TIME_KEY = "bbb-ops-rows-time-v1";
// What a page reads from the database after it has drawn (a stop's photos, a customer's other phones,
// why accounts ended), as last read, so the first draw has them and nothing jumps when they land
// (Sarge, 2026-12-30). Named like OPS_ROWS_KEY for the same reason as above.
const OPS_LATE_KEY = "bbb-ops-rows-late-v1";
const OPS_LATE_IDS = 300;             // customers kept per part, the latest ones
const OPS_LATE_MAX_CHARS = 300000;    // the unsent queue always has room (OPS_ROWS_MAX_CHARS)
const OPS_COLLECTION_DAYS = 60;   // how far back pickups are loaded
// Today notes stay until the stop is logged from this day on; older ones cleared after two days, and must not come back.
const OPS_NOTES_SINCE = "2026-12-29";
const OPS_STUCK_TRIES = 5;
const OPS_SEND_MS = 15000;        // one write gives up after this and is retried

let opsDb = null;   // set once signed in as a team member: { client, user, person, ... }

/* ── Comparing the store with what was last sent (no network: tested) ── */

const opsClone = x => JSON.parse(JSON.stringify(x));

/**
 * Whether two shared parts hold the same data, as the database keeps it. A pickup saved here
 * carries its stop's assignment id and the name shown; read back it has neither, and its time (`at`) is the server's. Without this,
 * every save's own echo redrew the whole page a second later.
 */
function opsSameShared(a, b) {
  const plain = p => JSON.stringify({ ...p, collections: (p.collections || []).map(({ at, ...c }) => ({ ...c, name: null, assignment_id: null }))
    .sort((x, y) => String(x.client_id).localeCompare(String(y.client_id))),
    // Neither a run's time nor a reading's name counts as a change.
    outgoing: (p.outgoing || []).map(e => [e.client_id, e.date, e.kind, e.truck || null, e.gallons ?? null]),
    tanks: (p.tanks || []).map(t => [t.client_id, t.at, t.big, t.small]) });
  return plain(a) === plain(b);
}

/** The parts of a store that live in the database. */
function opsSharedPart(store) {
  return opsClone({ routes: store.routes || {}, newRoutes: store.newRoutes || [], routeNames: store.routeNames || {},
    added: store.added || [],
    collections: store.collections || [], outgoing: store.outgoing || [], tanks: store.tanks || [], oilLeft: store.oilLeft || [],
    trucks: store.trucks || {}, drivers: store.drivers || {}, replaced: store.replaced || {}, tasks: store.tasks || [] });
}

/**
 * A random id. crypto.randomUUID exists only on secure pages (https, localhost),
 * so a phone testing over the LAN (http://10.x...) builds one from random bytes.
 */
function opsRandomId() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = Array.from(b, x => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** Give each new pickup and outgoing entry the id that makes a resent save land once. */
function opsEnsureClientIds(store, makeId) {
  // A pickup read from the database without an id (`noId`: put in by hand, not by a page) keeps
  // none: a made-up id turned it into a "new" pickup, sent again on every open (2026-12-15).
  (store.collections || []).forEach(c => { if (!c.client_id && !c.noId) c.client_id = makeId(); });
  (store.outgoing || []).forEach(e => { if (!e.client_id) e.client_id = makeId(); });
  (store.tanks || []).forEach(t => { if (!t.client_id) t.client_id = makeId(); });
  (store.tasks || []).forEach(t => { if (!t.client_id) t.client_id = makeId(); });
}

/** A task as its route_tasks row (db/schema.sql). */
function opsTaskRow(t) {
  return { client_id: t.client_id, route_id: t.route_id, day: t.day, position: t.position, kind: t.kind,
    text: t.text || "", customer_id: t.customer_id ?? null, note: t.note || null, done_at: t.done_at || null,
    done_by: t.done_by || null, drop_client_id: t.drop_client_id || null, removed_at: t.removed_at || null,
    // When a route's note was written, one format from either side: entries after it clear it (routeLoggedDay).
    ...(t.kind === "route_note" && t.created_at ? { created_at: new Date(t.created_at).toISOString() } : {}) };
}
const OPS_TASK_COLS = "client_id,route_id,day,position,kind,text,customer_id,note,done_at,done_by,drop_client_id,removed_at,created_at";

/** A customer added on the site, as a `customers` row. */
function opsCustomerRow(c) {
  return { id: c.customer_id, name: c.name, address: c.address || null, city: c.city || null,
    capacity: c.capacity ?? null, periodicity_days: c.periodicity ?? null, phone: c.phone || null,
    notes: c.notes || null, shared_with: c.shared_with || null,
    collected_with_town: c.collected_with || null, active: true };
}

/**
 * The writes that turn `prev` into `next`, in an order the database accepts
 * (routes and customers before the stops and pickups that point at them).
 * `projectedFor(customerId)` freezes the projection on a new pickup.
 */
function opsDiff(prev, next, { today, projectedFor = () => null, gaps = () => false }) {
  const ops = [];
  const prevRoutes = new Map((prev.newRoutes || []).map(r => [r.route_id, r]));
  (next.newRoutes || []).forEach(r => {
    const p = prevRoutes.get(r.route_id);
    // `restored`: Undo straight after Remove route, so the database clears removed_at.
    if (!p) ops.push({ t: "route-new", id: r.route_id, name: r.name, ...(r.restored ? { restored: true } : {}) });
    else if (p.name !== r.name) ops.push({ t: "route-name", id: r.route_id, name: r.name });
  });
  // Remove route (the ⋯ menu): hidden, never deleted (routes.removed_at), after its stops are off.
  const nextRouteIds = new Set((next.newRoutes || []).map(r => r.route_id));
  const removedRoutes = [...prevRoutes.keys()].filter(id => !nextRouteIds.has(id));
  // A source-site route's own name on the site (routes.site_name); null takes it back to the source site's.
  const prevNames = prev.routeNames || {}, nextNames = next.routeNames || {};
  new Set([...Object.keys(prevNames), ...Object.keys(nextNames)]).forEach(id => {
    if ((prevNames[id] || null) !== (nextNames[id] || null)) {
      ops.push({ t: "route-site-name", id: Number(id), name: nextNames[id] || null });
    }
  });

  // A customer added on the site and since taken over is sent inactive, so an
  // edit never turns it back on.
  const nextReplaced = next.replaced || {}, prevReplaced = prev.replaced || {};
  const row = c => ({ ...opsCustomerRow(c), active: !nextReplaced[c.customer_id] });
  const prevAdded = new Map((prev.added || []).map(c => [c.customer_id, c]));
  const nextAdded = new Set();
  (next.added || []).forEach(c => {
    nextAdded.add(c.customer_id);
    const p = prevAdded.get(c.customer_id);
    if (!p || JSON.stringify(opsCustomerRow(p)) !== JSON.stringify(opsCustomerRow(c))) {
      ops.push({ t: "customer", row: row(c) });
    }
  });

  // Taking over from: after the new customer exists, before the stops that name it.
  Object.entries(nextReplaced).forEach(([old, by]) => {
    if (prevReplaced[old] !== by) ops.push({ t: "replace", id: Number(old), by });
  });
  Object.entries(prevReplaced).forEach(([old, by]) => {
    if (!(old in nextReplaced)) ops.push({ t: "unreplace", id: Number(old), by });
  });

  // A route's stops go as what THIS device changed (Codex review, 2026-12-02): the stops it took
  // off, the stops it put on, and the moved or re-flagged ones. Sending the whole list and
  // deleting the rest wiped a stop another phone (or dispatch) had added meanwhile.
  const stopRows = list => {
    const seen = new Set();
    return (list || []).filter(s => !seen.has(s.customer_id) && seen.add(s.customer_id))
      .map((s, k) => ({ customer_id: s.customer_id, position: k + 1, must_get: !!s.must_get,
        jamaal_assignment_id: s.assignment_id > 0 ? s.assignment_id : null,
        ...(s.on_at ? { updated_at: s.on_at } : {}) }));
  };
  const routeIds = new Set([...Object.keys(prev.routes || {}), ...Object.keys(next.routes || {})]);
  routeIds.forEach(id => {
    const before = new Map(stopRows((prev.routes || {})[id]).map(r => [r.customer_id, r]));
    const after = stopRows((next.routes || {})[id]);
    const afterIds = new Set(after.map(r => r.customer_id));
    const remove = [...before.keys()].filter(cid => !afterIds.has(cid));
    let set = after.filter(r => JSON.stringify(before.get(r.customer_id)) !== JSON.stringify(r));
    if (!remove.length && !set.length) return;
    // Put on again (a finished stop, for the next visit) counts as added: written even if the row has gone meanwhile.
    const added = set.filter(r => !before.has(r.customer_id) ||
      (r.updated_at && r.updated_at !== before.get(r.customer_id).updated_at)).map(r => r.customer_id);
    // Places in the database with a gap (the 3am Swap tote job takes stops out): this device counts 1..n, so a
    // stop added at the end would land among the others. Then every stop's place goes.
    if (gaps(Number(id))) set = after;
    // When it went on (updated_at) is sent only for a stop put on here, Undo included: a stop only moved
    // must not carry this device's older time over one another phone has since put on afresh.
    set = set.map(r => {
      const was = before.get(r.customer_id);
      if (!was || was.updated_at !== r.updated_at) return r;
      const { updated_at, ...rest } = r;
      return rest;
    });
    ops.push({ t: "route-stops", route_id: Number(id), remove, set, added });
  });

  // `extra` (a barrel drop beside the day's entry) is sent only when set, so a pickup saves even
  // before db/schema.sql adds the column; `swap` (Barrel > Swapped) likewise.
  const values = c => ({ customer_id: c.customer_id, picked_on: c.date, gallons: c.gallons,
    route_id: c.route_id ?? null, theft: !!c.theft, theft_note: c.theft ? (c.theft.note || null) : null,
    ...(c.extra ? { extra: true } : {}), ...(c.swap ? { swap: true } : {}) });
  const prevColl = new Map((prev.collections || []).map(c => [c.client_id, c]));
  const nextColl = new Set();
  (next.collections || []).forEach(c => {
    if (c.noId) return;   // in the database already, and no id to edit it by
    nextColl.add(c.client_id);
    const p = prevColl.get(c.client_id);
    // The projection is frozen only on a pickup saved the day it happened: one added later for an
    // earlier day (the customer page's Add entry) would freeze today's figure, not that day's.
    // Its time is when it was logged, not when a late signal sent it: it is compared with when the stop went on.
    if (!p) ops.push({ t: "pickup-new", row: { ...values(c), client_id: c.client_id,
      ...(c.at ? { entered_at: c.at } : {}),
      projected_gal: c.date === today ? projectedFor(c.customer_id) : null } });
    else if (JSON.stringify(values(p)) !== JSON.stringify(values(c))) {
      ops.push({ t: "pickup-edit", client_id: c.client_id, values: values(c) });
    }
  });
  prevColl.forEach((c, id) => {
    if (id && !c.noId && !nextColl.has(id)) ops.push({ t: "pickup-delete", client_id: id });
  });

  // Route tasks, after the pickups (a ticked Barrel drop's entry goes first). Never deleted:
  // Remove sets removed_at, and a task missing from `next` has only dropped out of the load.
  const prevTasks = new Map((prev.tasks || []).map(t => [t.client_id, t]));
  (next.tasks || []).forEach(t => {
    const p = prevTasks.get(t.client_id);
    if (!p || JSON.stringify(opsTaskRow(p)) !== JSON.stringify(opsTaskRow(t))) {
      ops.push({ t: "task-set", row: opsTaskRow(t) });
    }
  });

  // Oil Left: one row per customer and day, so the pair is the key.
  const leftKey = e => `${e.customer_id}|${e.date}`;
  const prevLeft = new Map((prev.oilLeft || []).map(e => [leftKey(e), e]));
  const nextLeft = new Set();
  (next.oilLeft || []).forEach(e => {
    nextLeft.add(leftKey(e));
    const p = prevLeft.get(leftKey(e));
    const row = opsLeftRow(e, p);
    if (!p || JSON.stringify(opsLeftRow(p)) !== JSON.stringify(row)) ops.push({ t: "left-set", row });
  });
  prevLeft.forEach((e, k) => {
    if (!nextLeft.has(k)) ops.push({ t: "left-delete", customer_id: e.customer_id, day: e.date });
  });

  removedRoutes.forEach(id => ops.push({ t: "route-remove", id }));

  // A site customer removed (Undo straight after Add): last, once no stop names it.
  prevAdded.forEach((c, id) => { if (!nextAdded.has(id) && id < 0) ops.push({ t: "customer-delete", id }); });

  const prevOut = new Set((prev.outgoing || []).map(e => e.client_id));
  const nextOut = new Set();
  (next.outgoing || []).forEach(e => {
    nextOut.add(e.client_id);
    if (!prevOut.has(e.client_id)) {
      ops.push({ t: "outgoing-new", row: { client_id: e.client_id, day: e.date, kind: e.kind,
        truck: e.truck || null, gallons: e.gallons ?? null,
        // When it was logged, not when a late signal sent it: the tanks list the runs since a reading.
        ...(e.at ? { entered_at: e.at } : {}) } });
    }
  });
  prevOut.forEach(id => { if (!nextOut.has(id)) ops.push({ t: "outgoing-delete", client_id: id }); });

  // Barr Hill tank readings: only ever added.
  const prevTanks = new Set((prev.tanks || []).map(t => t.client_id));
  (next.tanks || []).filter(t => !prevTanks.has(t.client_id)).forEach(t =>
    ops.push({ t: "tank-new", row: { client_id: t.client_id, read_at: t.at, big_pct: t.big, small_pct: t.small } }));

  const truckIds = new Set([...Object.keys(prev.trucks || {}), ...Object.keys(next.trucks || {})]);
  truckIds.forEach(id => {
    const before = (prev.trucks || {})[id] || "", after = (next.trucks || {})[id] || "";
    if (before === after) return;
    const truck = truckByName(after);
    ops.push(truck ? { t: "truck", route_id: Number(id), day: today, truck: truck.key }
      : { t: "truck-clear", route_id: Number(id), day: today });
  });
  // Drivers as trucks: the name itself is the row's value.
  const driverIds = new Set([...Object.keys(prev.drivers || {}), ...Object.keys(next.drivers || {})]);
  driverIds.forEach(id => {
    const before = (prev.drivers || {})[id] || "", after = (next.drivers || {})[id] || "";
    if (before === after) return;
    ops.push(after ? { t: "driver", route_id: Number(id), day: today, driver: after }
      : { t: "driver-clear", route_id: Number(id), day: today });
  });
  return ops;
}

/**
 * Rows from the database as a store, in the shape the pages already use.
 * `keep` carries what stays on the device: My Route.
 */
function opsStoreFromRows(rows, snap, keep = {}) {
  const truckName = key => (TRUCKS.find(t => t.key === key) || {}).name || "";
  const names = new Map(rows.customers.map(c => [c.id, c]));
  const routes = {};
  rows.routes.forEach(r => { routes[r.id] = []; });
  rows.stops.slice().sort((a, b) => a.route_id - b.route_id || a.position - b.position || a.id - b.id)
    .forEach(s => {
      const c = names.get(s.customer_id) || {};
      (routes[s.route_id] = routes[s.route_id] || []).push({
        assignment_id: s.jamaal_assignment_id || -s.id, customer_id: s.customer_id,
        name: c.site_name || c.name || `#${s.customer_id}`, capacity: c.site_capacity ?? c.capacity ?? null,
        must_get: s.must_get, ...(s.updated_at ? { on_at: new Date(s.updated_at).toISOString() } : {}) });
    });
  const trucks = {};
  rows.trucks.slice().sort((a, b) => b.day.localeCompare(a.day)).forEach(t => {
    if (!(t.route_id in trucks)) trucks[t.route_id] = truckName(t.truck);
  });
  const drivers = {};
  (rows.drivers || []).slice().sort((a, b) => b.day.localeCompare(a.day)).forEach(d => {
    if (!(d.route_id in drivers)) drivers[d.route_id] = d.driver;
  });
  return {
    v: 1, shared: true, base: snap.scraped_at,
    // Ids for what this device makes (routes, customers): negative, from a
    // random point, so two phones never hand out the same one.
    nextId: -(1100000000 + Math.floor(Math.random() * 1000000000)),
    routes,
    newRoutes: rows.routes.filter(r => r.id < 0 && !r.removed_at).map(r => ({ route_id: r.id, name: r.name })),
    routeNames: Object.fromEntries(rows.routes.filter(r => r.id > 0 && r.site_name).map(r => [r.id, r.site_name])),
    added: rows.customers.filter(c => c.id < 0).map(c => ({ customer_id: c.id, name: c.name,
      address: c.address || "", city: c.city || "", capacity: c.capacity, periodicity: c.periodicity_days,
      phone: c.phone || "", notes: c.notes || "", shared_with: c.shared_with,
      collected_with: c.collected_with_town || null, added: c.created_on })),
    replaced: Object.fromEntries(rows.customers.filter(c => c.replaced_by).map(c => [c.id, c.replaced_by])),
    collections: rows.collections.map(c => ({ customer_id: c.customer_id,
      name: (names.get(c.customer_id) || {}).site_name || (names.get(c.customer_id) || {}).name || `#${c.customer_id}`,
      gallons: c.gallons,
      date: c.picked_on, route_id: c.route_id, assignment_id: null, client_id: c.client_id,
      ...(c.client_id ? {} : { noId: true }), ...(c.entered_at ? { at: new Date(c.entered_at).toISOString() } : {}),
      ...(c.extra ? { extra: true } : {}), ...(c.swap ? { swap: true } : {}),
      ...(c.theft ? { theft: { note: c.theft_note || "", recorded_at: c.entered_at, versions: [] } } : {}) })),
    oilLeft: (rows.oilLeft || []).map(e => ({ customer_id: e.customer_id, date: e.checked_on,
      gallons: e.gallons_left, route_id: e.route_id,
      ...(e.tallow ? { tallow: true } : {}), ...(e.ice_food ? { ice_food: true } : {}) })),
    outgoing: rows.outgoing.map(e => ({ id: e.client_id, client_id: e.client_id, date: e.day, kind: e.kind,
      ...(e.truck ? { truck: e.truck } : {}), ...(e.gallons !== null ? { gallons: e.gallons } : {}),
      ...(e.entered_at ? { at: new Date(e.entered_at).toISOString() } : {}) })),
    // A phone whose clock runs fast must not keep its reading on top: never later than the database took it in.
    tanks: (rows.tanks || []).map(t => ({ client_id: t.client_id,
      at: new Date(Math.min(new Date(t.read_at), new Date(t.entered_at || t.read_at))).toISOString(),
      big: t.big_pct, small: t.small_pct, by: (t.people && t.people.name) || "" })),
    trucks,
    drivers,
    tasks: (rows.tasks || []).map(opsTaskRow),
    my: keep.my || null,
  };
}

/* ── The connection ──────────────────────────────────────── */

function opsDbAvailable() {
  return opsGateLoaded && typeof window !== "undefined" && !!window.supabase && typeof window.supabase.createClient === "function";
}

function opsReadJson(key, fallback) {
  try { return JSON.parse(window.localStorage.getItem(key) || "null") ?? fallback; } catch (err) { return fallback; }
}
function opsWriteJson(key, value) {
  try { window.localStorage.setItem(key, JSON.stringify(value)); } catch (err) { /* storage blocked */ }
}

/** One part of OPS_LATE_KEY as this member last read it, or null. */
function opsLateKept(part) {
  const kept = opsDb && opsDb.user ? opsReadJson(OPS_LATE_KEY, null) : null;
  return kept && kept.user_id === opsDb.user.id && Array.isArray(kept[part]) ? kept[part] : null;
}
function opsLateKeep(part, list) {
  if (!opsDb || !opsDb.user) return;
  const kept = opsReadJson(OPS_LATE_KEY, null);
  const all = kept && kept.user_id === opsDb.user.id ? kept : { user_id: opsDb.user.id };
  all[part] = list;
  if (JSON.stringify(all).length <= OPS_LATE_MAX_CHARS) { opsWriteJson(OPS_LATE_KEY, all); return; }
  try { window.localStorage.removeItem(OPS_LATE_KEY); } catch (err) { /* storage blocked */ }
}
/** Lists by customer, kept as [[id, list], ...], the ones just read last; the oldest drop off. */
function opsLateKeepFor(part, entries) {
  const now = new Set(entries.map(([id]) => id));
  opsLateKeep(part, [...(opsLateKept(part) || []).filter(([id]) => !now.has(id)), ...entries].slice(-OPS_LATE_IDS));
}

/**
 * The unsent or refused changes kept on this device, less any pickup delete with no id. A page
 * from before 2026-12-15 made those (#233); they name no pickup, so the database refuses them
 * every time, and Try again only gave the old one a new date (Jim's phone, 2026-12-29).
 */
function opsReadChanges(key) {
  const kept = opsReadJson(key, []);
  const list = Array.isArray(kept) ? kept : [];
  return (key === OPS_FAILED_KEY ? list.slice(-50) : list).filter(x => {
    const op = x && (x.op || x);   // a refused change is { op, at, reason }; a queued one is the op
    return !!op && typeof op.t === "string" && !(op.t === "pickup-delete" && !op.client_id);
  });
}

/* ── Sync recorder: ?debug on a page's address shows a timed log of every
   request, send, login renewal and connection change, with a Copy button. ── */
const opsDebugOn = typeof location !== "undefined" && /[?&]debug\b/.test(location.search);
const opsDebugStart = Date.now();
const opsDebugLines = [];
/*
 * Whose unsent changes are whose (Sarge, 2026-12-30). Each queued change carries `by`, the person who
 * made it. All wait under one key on the device, but a page sends only the signed-in person's
 * (opsDb.queue); anyone else's (opsDb.held) stay until that person signs in here again, or until
 * whoever is signed in taps Send now (opsSendHeld). Nothing is dropped, and nothing goes out under
 * another name unasked. A change with no `by` was queued by a page from before this: it belongs to the
 * last person this device kept a copy for, else to whoever is signed in, as it was sent then.
 */
function opsSplitQueue(user, person) {
  const cache = opsReadJson(OPS_CACHE_KEY, null);
  const me = { id: user.id, name: (person && person.name) || "" };
  const last = cache && cache.user_id && cache.user_id !== me.id
    ? { id: cache.user_id, name: (cache.person && cache.person.name) || "" } : me;
  const all = opsReadChanges(OPS_QUEUE_KEY).map(op => (op.by && op.by.id ? op : { ...op, by: last }));
  const split = { queue: all.filter(op => op.by.id === me.id), held: all.filter(op => op.by.id !== me.id) };
  // The names go on at once: opening the page replaces the copy that says who `last` was.
  if (all.length) opsWriteJson(OPS_QUEUE_KEY, [...split.held, ...split.queue]);
  return split;
}
/** Everything unsent, back on the device in one write: the others' changes, then this person's. */
function opsKeepQueue() {
  opsWriteJson(OPS_QUEUE_KEY, [...(opsDb.held || []), ...opsDb.queue]);
}
/** Changes as queued by the signed-in person. */
function opsByMe(ops) {
  return ops.map(op => ({ ...op, by: { id: opsDb.user ? opsDb.user.id : null, name: opsDb.person.name || "" } }));
}
/** A shift is its owner's to send: the database refuses it from anyone but the office. */
function opsOwnersOnly(op) { return op.t === "time-new" || op.t === "time-edit"; }

function opsLog(...parts) {
  if (!opsDebugOn) return;
  const line = `${((Date.now() - opsDebugStart) / 1000).toFixed(1).padStart(6)}s  ${parts.join(" ")}`;
  opsDebugLines.push(line);
  const pre = document.getElementById("ops-debug-log");
  if (pre) { pre.textContent = opsDebugLines.slice(-200).join("\n"); pre.scrollTop = pre.scrollHeight; }
}
if (opsDebugOn) {
  document.addEventListener("DOMContentLoaded", () => {
    const box = document.createElement("div");
    box.style.cssText = "position:fixed;left:0;right:0;bottom:0;z-index:9999;background:#111;color:#cfc;font:11px/1.35 monospace;";
    box.innerHTML = `<button type="button" style="float:right;margin:4px">Copy log</button>
      <pre id="ops-debug-log" style="max-height:35vh;overflow:auto;margin:0;padding:6px;white-space:pre-wrap"></pre>`;
    box.querySelector("button").onclick = () => navigator.clipboard.writeText(opsDebugLines.join("\n"))
      .then(() => opsLog("(log copied)"));
    document.body.appendChild(box);
    opsLog("page loaded; navigator.onLine =", navigator.onLine);
  });
  window.addEventListener("online", () => opsLog("EVENT online"));
  window.addEventListener("offline", () => opsLog("EVENT offline"));
}
const opsDebugFetch = (url, init) => {
  const u = String(url).replace(OPS_DB_URL, "").split("?")[0];
  const t0 = Date.now();
  opsLog("fetch start", (init && init.method) || "GET", u);
  return fetch(url, init).then(
    r => { opsLog("fetch done ", r.status, u, `${Date.now() - t0}ms`); return r; },
    e => { opsLog("fetch FAIL ", u, `${Date.now() - t0}ms`, e && e.name, e && e.message); throw e; });
};

const opsDbClient = opsDbAvailable()
  ? window.supabase.createClient(OPS_DB_URL, OPS_DB_KEY, { auth: { persistSession: true, detectSessionInUrl: true },
    ...(opsDebugOn ? { global: { fetch: opsDebugFetch } } : {}) })
  : null;
if (opsDbClient && opsDebugOn) {
  opsDbClient.auth.onAuthStateChange((event, session) => opsLog("AUTH", event,
    session ? `token expires ${new Date(session.expires_at * 1000).toLocaleTimeString()}` : "no session"));
}

/**
 * Resolves to the signed-in team member, or null: not signed in, or signed in
 * but not on the team list (`state` says which, for the banner).
 */
const opsDbSession = (async () => {
  if (!opsDbClient) return null;
  try {
    const { data, error: authError } = await opsDbClient.auth.getSession();
    const user = data && data.session && data.session.user;
    const cache = opsReadJson(OPS_CACHE_KEY, null);
    if (!user) {
      // The hour-long login lapsed where there is no signal to renew it: still this person, offline (2026-12-30:
      // the sign-in card covered the route after 25 s). A refused login is deleted from the device, so it shows the card.
      const uid = authError ? opsKeptUserId() : null;
      return uid && cache && cache.user_id === uid && cache.person ? { user: { id: uid }, person: cache.person, offline: true } : null;
    }
    const { data: people, error } = await opsDbClient.from("people").select("name,role").eq("user_id", user.id);
    if (error) {
      // Offline: trust a copy this same person loaded before.
      return cache && cache.user_id === user.id ? { user, person: cache.person, offline: true } : null;
    }
    gateRemember(people.length ? user.id : null);
    if (!people.length) return { user, person: null };
    if (typeof gateRememberRole === "function") gateRememberRole(people[0].role);
    // A role changed since this device last looked: the header redraws once (ops-common.js).
    if (typeof opsNavSyncRole === "function") opsNavSyncRole(people[0].role);
    return { user, person: people[0] };
  } catch (err) { return null; }
})();

/*
 * The office's numbers for My Route's Call menu (table office_phones), minus the person signed
 * in (while previewing someone else's view, minus them instead: Jim is on SJ's list, Patrick not on his own), as [{ name, phone }] in menu order. Kept on this device after each load, so the menu still
 * works where the truck has no signal; [] when signed out or before the table exists.
 */
const OPS_OFFICE_PHONES_KEY = "bbb-ops-office-phones";
const opsOfficeMine = (list, me) => {
  const as = typeof opsPreviewRole === "function" && opsPreviewRole();
  return list.filter(p => p.name !== (as ? OPS_PREVIEWS[as] : me));
};
/** The numbers last kept on this device, at once: Call ▾ is in the first draw. */
function opsKeptOfficePhones() {
  const kept = opsReadJson(OPS_OFFICE_PHONES_KEY, null);
  return opsDb && opsDb.person && kept && kept.user_id === opsDb.user.id && Array.isArray(kept.list)
    ? opsOfficeMine(kept.list, opsDb.person.name) : [];
}
async function opsOfficePhones() {
  const session = await opsDbSession;
  if (!opsDbClient || !session || !session.person) return [];
  const mine = list => opsOfficeMine(list, session.person.name);
  const cached = opsReadJson(OPS_OFFICE_PHONES_KEY, null);
  try {
    const { data, error } = await opsDbClient.from("office_phones").select("name,phone,position").order("position");
    if (error) throw error;
    const list = (data || []).map(p => ({ name: p.name, phone: p.phone }));
    opsWriteJson(OPS_OFFICE_PHONES_KEY, { user_id: session.user.id, list });
    return mine(list);
  } catch (err) {
    return cached && cached.user_id === session.user.id ? mine(cached.list) : [];
  }
}

const OPS_CUSTOMER_COLS = "id,name,city,address,capacity,periodicity_days,phone,notes,shared_with,created_on,lat,lon,loc";
// Name, town and capacity edited on the customer page (db/schema.sql); empty = the source site's.
const OPS_SITE_EDIT_COLS = "site_name,site_town,site_capacity,site_region,site_themes,site_status,site_status_since";

/**
 * An Oil Left reading as its database row. A tag (tallow, ice_food; 2026-12-15) goes only when on,
 * or as false to clear one `prev` had, so a plain reading still saves before db/schema.sql adds
 * the columns.
 */
function opsLeftRow(e, prev) {
  const row = { customer_id: e.customer_id, checked_on: e.date, gallons_left: e.gallons ?? null,
    route_id: e.route_id ?? null };
  ["tallow", "ice_food"].forEach(k => { if (e[k] || (prev && prev[k])) row[k] = !!e[k]; });
  return row;
}

/** Whether a read's status means nobody answered (no signal, a lapsed login, an outage), not "no such column". */
const opsUnanswered = status => !status || [401, 408, 429, 502, 503, 504].includes(status);

async function opsFetchRows() {
  const since = opsStoreSince();
  const all = async (q, label) => {
    const out = [];
    for (let from = 0; ; from += 1000) {
      const { data, error, status } = await q().range(from, from + 999);
      if (error) throw Object.assign(new Error(`${label}: ${error.message}`), { unanswered: opsUnanswered(status) });
      out.push(...data);
      if (data.length < 1000) return out;
    }
  };
  const c = (opsDb && opsDb.client) || opsDbClient;   // the same client; a test passes its own
  const pickupCols = "customer_id,picked_on,gallons,route_id,client_id,theft,theft_note,entered_at";
  // A ticked task shows to the end of its day: two days back covers any time zone.
  const tasksSince = new Date(Date.now() - 2 * 86400000).toISOString();
  // The fallbacks below are for a table or column the database does not have yet. A request that got no
  // answer is not that: it fails the whole read, so the page keeps its copy instead of showing no tasks.
  const without = next => err => { if (err.unanswered) throw err; return next(); };
  const [routes, stops, customers, collections, outgoing, trucks, oilLeft, dailyNotes, tasks, drivers, markLeft, markThefts, tanks] = await Promise.all([
    // site_name and removed_at arrive with db/schema.sql (2026-12-01); until it is pasted, without them.
    all(() => c.from("routes").select("id,name,sort,site_name,removed_at").order("id"), "routes")
      .catch(without(() => all(() => c.from("routes").select("id,name,sort").order("id"), "routes"))),
    all(() => c.from("route_stops").select("id,route_id,customer_id,position,must_get,jamaal_assignment_id,updated_at").order("id"), "stops"),
    // Before collected_with_town and replaced_by exist (db/schema.sql not yet pasted) the pages load without them;
    // likewise site_model and site_season (the projection type).
    all(() => c.from("customers").select(`${OPS_CUSTOMER_COLS},collected_with_town,replaced_by,${OPS_SITE_EDIT_COLS},site_model,site_season`).order("id"), "customers")
      .catch(without(() => all(() => c.from("customers").select(`${OPS_CUSTOMER_COLS},collected_with_town,replaced_by,${OPS_SITE_EDIT_COLS}`).order("id"), "customers")))
      .catch(without(() => all(() => c.from("customers").select(`${OPS_CUSTOMER_COLS},collected_with_town,replaced_by`).order("id"), "customers")))
      .catch(without(() => all(() => c.from("customers").select(`${OPS_CUSTOMER_COLS},collected_with_town`).order("id"), "customers")))
      .catch(without(() => all(() => c.from("customers").select(OPS_CUSTOMER_COLS).order("id"), "customers"))),
    // Only this site's entries: the source site's history is in the database
    // too (source 'jamaal'), but the pages already show it from the nightly files.
    // `extra` (barrel drops) and `swap` only once db/schema.sql has added them.
    all(() => c.from("collections").select(`${pickupCols},extra,swap`)
      .eq("source", "site").gte("picked_on", since).order("id"), "pickups")
      .catch(without(() => all(() => c.from("collections").select(`${pickupCols},extra`)
        .eq("source", "site").gte("picked_on", since).order("id"), "pickups")))
      .catch(without(() => all(() => c.from("collections").select(pickupCols)
        .eq("source", "site").gte("picked_on", since).order("id"), "pickups"))),
    all(() => c.from("outgoing").select("client_id,day,kind,truck,gallons,entered_at").eq("source", "site").order("id"), "outgoing"),
    all(() => c.from("route_trucks").select("route_id,day,truck"), "trucks"),
    // Before the oil_left table exists the pages still load, without it.
    // The tags only once db/schema.sql has added them (2026-12-15).
    all(() => c.from("oil_left").select("customer_id,checked_on,gallons_left,route_id,tallow,ice_food")
      .gte("checked_on", since).order("id"), "oil left")
      .catch(without(() => all(() => c.from("oil_left").select("customer_id,checked_on,gallons_left,route_id")
        .gte("checked_on", since).order("id"), "oil left")))
      .catch(without(() => [])),
    // Today notes, cleared ones too (opsOpenNotes decides); none before the table exists.
    all(() => c.from("daily_notes").select("customer_id,day,note").gte("day", OPS_NOTES_SINCE)
      .order("customer_id"), "today's notes").catch(without(() => [])),
    // Route tasks not removed and not ticked before yesterday; none before the table exists.
    all(() => c.from("route_tasks").select(OPS_TASK_COLS).is("removed_at", null)
      .or(`done_at.is.null,done_at.gte.${tasksSince}`).order("id"), "tasks").catch(without(() => [])),
    // Who drives each route; none before the table exists (db/schema.sql, 2026-12-07).
    all(() => c.from("route_drivers").select("route_id,day,driver"), "drivers").catch(without(() => [])),
    // Oil Left and thefts of ANY age, read-only (marks.js): one with no pickup since stays in the
    // Notes however old it is, past the store's own OPS_COLLECTION_DAYS.
    all(() => c.from("oil_left").select("customer_id,checked_on,gallons_left,tallow,ice_food").order("id"), "marks").catch(without(() => [])),
    all(() => c.from("theft_log").select("customer_id,found_on,collected,theft_note,projected_gal,capacity").order("id"), "thefts")
      .catch(without(() => [])),
    // Barr Hill's tank readings (db/schema.sql, 2026-12-30). If only this read fails, the ones already here stand.
    all(() => c.from("tank_levels").select("client_id,read_at,entered_at,big_pct,small_pct,people(name)").order("id"), "tanks")
      .catch(() => (opsDb && opsDb.rows && opsDb.rows.tanks) || []),
  ]);
  return { routes, stops, customers, collections, outgoing, trucks, oilLeft, dailyNotes, tasks, drivers, tanks,
    marks: { left: markLeft, thefts: markThefts } };
}

/*
 * The rows, asked for as soon as a page starts loading its files (loadOpsData calls this),
 * so the database and GitHub answer at the same time instead of one after the other
 * (ops-perf, 2026-11-30). Null when signed out, offline, or with changes still waiting to
 * be sent: opsOpenStore then reads after sending them, as before.
 */
let opsRowsEarly = null;
function opsPrefetchRows() {
  if (!opsRowsEarly) opsRowsEarly = (async () => {
    const session = await opsDbSession;
    if (!opsDbClient || !session || !session.person || session.offline) return null;
    if (opsReadChanges(OPS_QUEUE_KEY).some(op => !op.by || op.by.id === session.user.id)) return null;
    return opsFetchRows();
  })().catch(() => null);
  return opsRowsEarly;
}

/**
 * The store for a page. Signed in as a team member: from the database (or the
 * last copy on this device when offline), with live updates calling
 * `onRemote(store)`. Otherwise this browser's shadow copy, as before.
 */
async function opsOpenStore(snap, { index = null, onRemote = null, instant = false } = {}) {
  const kept = instant ? opsInstantStore(snap, index, onRemote) : null;
  if (kept) return kept;
  const session = await opsDbSession;
  if (!opsDbClient) return loadStore(snap);   // library did not load: this browser's copy
  if (!session || !session.person) {
    gateShow(opsDbClient, session);
    return new Promise(() => {});   // the page waits behind the sign-in screen; signing in reloads it
  }
  const cache = opsReadJson(OPS_CACHE_KEY, null);
  const mine = cache && cache.user_id === session.user.id ? cache : null;
  opsDb = { client: opsDbClient, user: session.user, person: session.person, snap, index, onRemote,
    ...opsSplitQueue(session.user, session.person), failed: opsReadChanges(OPS_FAILED_KEY), offline: false, synced: null, store: null,
    rows: null, flushing: null, refreshWanted: false };
  await opsFlush();
  let store;
  try {
    opsDb.rows = (opsRowsEarly && await opsRowsEarly) || await opsFetchRows();
    opsApplySiteEdits(snap, index, opsDb.rows.customers);
    opsFillDetails(opsDb.rows.customers);
    store = opsStoreFromRows(opsDb.rows, snap, { my: mine && mine.store ? mine.store.my : null });
  } catch (err) {
    if (!mine) throw new Error(`Could not load the shared routes (${err.message}).`);
    opsDb.offline = true;
    store = mine.store;
  }
  opsDb.store = store;
  opsDb.synced = opsSharedPart(store);
  opsCacheStore(store);
  if (!opsDb.offline) opsKeepRows();
  opsStartSync();
  return store;
}

/** Send what waits and read afresh, when there is something to send or the page went offline; one at a time. */
let opsCatching = false;
async function opsCatchUp() {
  if (opsCatching || !(opsDb.queue.length || opsDb.offline)) return;
  opsCatching = true;
  try { await opsFlush(); await opsRefresh(); } finally { opsCatching = false; }
}

/** A page left open overnight: yesterday's collected stops are not today's, so it draws again. */
let opsDrawnDay = todayIso();
function opsNewDay() {
  if (todayIso() === opsDrawnDay || !opsDb || opsDb.stale || !opsDb.store || !opsDb.onRemote || opsPageBusy()) return;
  opsDrawnDay = todayIso();
  opsRedraw(() => opsDb.onRemote(opsDb.store));
}

/**
 * Back to a page the phone kept whole (back-link.js goes by history): its unsent changes and store are as it
 * left them, and saving from them dropped what the page after it saved, or sent a deleted pickup again. If
 * this device's copies have moved on since, load it afresh; otherwise it returns as it was left.
 */
function opsPageShown(ev) {
  if (!ev.persisted || !opsDb || !opsDb.person) return;
  const cache = opsReadJson(OPS_CACHE_KEY, null);
  const moved = JSON.stringify(opsReadChanges(OPS_QUEUE_KEY)) !== JSON.stringify([...(opsDb.held || []), ...opsDb.queue]) ||
    !cache || cache.user_id !== opsDb.user.id || !opsDb.store ||
    !opsSameShared(opsSharedPart(cache.store), opsSharedPart(opsDb.store));
  if (moved) window.location.reload();
}
if (typeof window !== "undefined" && window.addEventListener) window.addEventListener("pageshow", opsPageShown);

/** Live updates and the send retries, once a page's store is open. */
let opsSyncStarted = false;
function opsStartSync() {
  if (opsSyncStarted) return;
  opsSyncStarted = true;
  opsListen();
  // "online" fires a moment before the connection works, so try a few times.
  window.addEventListener("online", () => [1000, 4000, 10000].forEach(ms =>
    setTimeout(opsCatchUp, ms)));
  setInterval(() => { opsNewDay(); opsCatchUp(); }, 10000);
}

/** The signed-in user's id as supabase-js saved it on this device: no network. */
function opsKeptUserId() {
  try {
    for (let i = 0; i < window.localStorage.length; i++) {
      const k = window.localStorage.key(i);
      if (!/^sb-.+-auth-token$/.test(k)) continue;
      const saved = JSON.parse(window.localStorage.getItem(k) || "null");
      const user = saved && (saved.user || (saved.currentSession && saved.currentSession.user));
      if (user && user.id) return user.id;
    }
  } catch (err) { /* storage blocked */ }
  return null;
}

// Above this the copy is not kept (that device loads the normal way), so browser storage
// (about 5 MB on an iPhone) always has room for the queue of unsent changes.
const OPS_ROWS_MAX_CHARS = 1000000;
function opsKeepRows() {
  opsPhotosAhead((opsDb.rows.stops || []).map(s => s.customer_id));
  try {
    const text = JSON.stringify({ user_id: opsDb.user.id, rows: opsDb.rows });
    if (text.length > OPS_ROWS_MAX_CHARS) { window.localStorage.removeItem(OPS_ROWS_KEY); opsLog("rows copy not kept:", text.length, "chars"); return; }
    window.localStorage.setItem(OPS_ROWS_KEY, text);
  } catch (err) { /* storage full or blocked: no copy, the page loads the normal way */ }
}

/**
 * Which photos the stops on every route have, read ahead on any Ops page for stops this device has not
 * seen (rows only: no pictures, no links), so a stop just assigned opens on My Route with its photo's
 * place already there (Sarge, 2026-12-30). Asks only about new ones; My Route reads them all afresh.
 */
let opsAheadBusy = false;
async function opsPhotosAhead(stopIds) {
  if (opsAheadBusy || !opsDb || !opsDb.client) return;
  const seen = new Set((opsLateKept("photos") || []).map(([id]) => id));
  const ids = [...new Set(stopIds)].filter(id => !seen.has(id)).slice(0, OPS_LATE_IDS);
  if (!ids.length) return;
  opsAheadBusy = true;
  try {
    const { data, error } = await opsDb.client.from("photos").select("id,customer_id,storage_path,caption,taken_at,uploaded_by,uploaded_at")
      .in("customer_id", ids).is("removed_at", null).order("uploaded_at", { ascending: false });
    if (!error) opsLateKeepFor("photos", ids.map(id => [id, (data || []).filter(r => r.customer_id === id)]));
  } catch (err) { /* offline: My Route loads them itself */ }
  opsAheadBusy = false;
}

/*
 * Draw first, refresh after (ops-instant, Sarge 2026-11-30). With this member's last rows and
 * store on the device, the page gets that store at once; the sign-in check, the send queue and
 * the fresh rows follow behind it (opsInstantFinish), and the page redraws through onRemote only
 * if something changed. Until then the copy is `stale`: taps on the page wait (opsHoldTaps), so
 * nothing is ever saved over a newer change made elsewhere. Null when there is no such copy.
 */
const OPS_INSTANT_WAIT_MS = 8000;
function opsInstantStore(snap, index, onRemote) {
  if (!opsDbClient || !onRemote) return null;
  const uid = opsKeptUserId();
  const kept = opsReadJson(OPS_ROWS_KEY, null);
  const cache = opsReadJson(OPS_CACHE_KEY, null);
  if (!uid || !kept || kept.user_id !== uid || !kept.rows || !kept.rows.customers ||
      !cache || cache.user_id !== uid || !cache.store || !cache.person) return null;
  opsDb = { client: opsDbClient, user: { id: uid }, person: cache.person, snap, index, onRemote,
    ...opsSplitQueue({ id: uid }, cache.person), failed: opsReadChanges(OPS_FAILED_KEY), offline: false, synced: null,
    store: cache.store, rows: kept.rows, flushing: null, refreshWanted: false, stale: true, filesChanged: false,
    instantRead: opsFreshRead() };
  opsApplySiteEdits(snap, index, kept.rows.customers);
  opsFillDetails(kept.rows.customers);
  opsDb.synced = opsSharedPart(cache.store);
  opsHoldTaps();
  opsLog("drawn from this device's copy");
  setTimeout(opsInstantFinish, 0);
  // A signal that connects but never answers: stop holding taps and work from the copy, as offline.
  setTimeout(() => {
    if (!opsDb.stale) return;
    opsDb.stale = false;
    opsDb.offline = true;
    opsHoldNote(false);
    opsShowStatus();
    opsStartSync();
    opsLog(`no answer in ${OPS_INSTANT_WAIT_MS / 1000} s: working from the copy (offline)`);
  }, OPS_INSTANT_WAIT_MS);
  return cache.store;
}

async function opsInstantFinish() {
  const session = await opsDbSession;
  if (!session || !session.person || session.user.id !== opsDb.user.id) {
    opsDb.stale = false;
    gateShow(opsDbClient, session);   // signed out (or someone else) since: the sign-in card, as before
    return;
  }
  opsDb.user = session.user;
  opsDb.person = session.person;
  await opsFlush();
  const before = JSON.stringify(opsDb.rows);
  const shared = JSON.stringify(opsDb.synced);
  try {
    const rows = (opsRowsEarly && await opsRowsEarly) || await opsFetchRows();
    if (opsReadIsStale(opsDb.instantRead)) {
      // Gave up waiting and changes were made since: they go first, then a normal refresh.
      opsDb.stale = false;
      opsDb.offline = false;
      opsHoldNote(false);
      if (opsDb.queue.length || opsDirectWrites) { opsDb.refreshWanted = true; opsFlush(); } else opsRefresh();
      opsShowStatus();
      opsStartSync();
      return;
    }
    opsReadDrawn(opsDb.instantRead);
    opsDb.rows = rows;
    opsApplySiteEdits(opsDb.snap, opsDb.index, rows.customers);
    opsFillDetails(rows.customers);
    const store = opsStoreFromRows(rows, opsDb.snap, { my: opsDb.store ? opsDb.store.my : null });
    opsDb.store = store;
    opsDb.synced = opsSharedPart(store);
    opsCacheStore(store);
    opsKeepRows();
    const changed = opsDb.filesChanged || JSON.stringify(rows) !== before || JSON.stringify(opsDb.synced) !== shared;
    opsDb.stale = false;
    opsDb.offline = false;
    opsLog("fresh rows", changed ? "(changed: redraw)" : "(same as the copy)");
    if (changed) opsRedraw(() => opsDb.onRemote(store));   // the box tapped meanwhile keeps its focus
  } catch (err) {
    opsDb.offline = true;   // the copy stands, as when a page opens offline
    opsDb.stale = false;
    opsLog("fresh rows FAILED: offline", err && err.message);
    if (opsDb.filesChanged) opsRedraw(() => opsDb.onRemote(opsDb.store));
  }
  opsDb.filesChanged = false;
  opsHoldNote(false);
  opsShowStatus();
  opsStartSync();
}

/**
 * The page's data files changed after it drew from the kept ones (loadOpsData's `onFresh`):
 * the site's edits go onto the new copies and the page redraws, now or once fresh.
 */
function opsDbFilesChanged(snap, index) {
  if (!opsDb) return false;
  opsDb.snap = snap;
  opsDb.index = index;
  if (opsDb.rows) opsApplySiteEdits(snap, index, opsDb.rows.customers);
  if (opsDb.stale) { opsDb.filesChanged = true; return true; }
  if (opsDb.store && opsDb.onRemote) opsRedraw(() => opsDb.onRemote(opsDb.store));
  return true;
}

/** A page's own data files changed after it drew (opsLoadFiles): redraw, now or once fresh. */
function opsDbRedraw() {
  if (opsDb) opsDbFilesChanged(opsDb.snap, opsDb.index);
}

/*
 * While a page shows the device's copy, taps on it wait: a held tap shows "Updating…" and does
 * nothing. The header, search, menu, plain links and opening a route still work; scrolling too.
 */
let opsHoldInstalled = false;
function opsHoldTaps() {
  if (opsHoldInstalled) return;
  opsHoldInstalled = true;
  const hold = e => {
    if (!opsDb || !opsDb.stale) return;
    const t = e.target;
    if (!t || !t.closest) return;
    // Search (on body, outside #page) stays usable for finding and opening; only its saves
    // wait: Add / Add task, + New Route, the gallons / Oil Left / Theft row and its Undo.
    const searchSave = t.closest("#ops-search [data-s-assign], #ops-search [data-s-act='newroute'], " +
      "#ops-search .ops-s-entry, #ops-search [data-s-undo]");
    if (!searchSave && !t.closest("#page, #banner")) return;
    const control = t.closest("button, input, select, textarea, label, [data-act], [role=button]");
    if (!control && (t.closest("summary") || t.closest("a[href]:not([href^='#'])"))) return;
    if (e.type === "touchstart" || e.type === "pointerdown" || e.type === "mousedown") { e.stopPropagation(); return; }
    e.preventDefault();
    e.stopPropagation();
    if (e.type === "click") opsHoldNote(true);
  };
  ["click", "pointerdown", "mousedown", "touchstart", "input", "change", "keydown", "submit"].forEach(type =>
    document.addEventListener(type, hold, { capture: true, passive: false }));
}

function opsHoldNote(show) {
  let note = document.getElementById("ops-hold-note");
  if (!show) { if (note) note.hidden = true; return; }
  if (!note) {
    note = document.createElement("div");
    note.id = "ops-hold-note";
    note.className = "ops-hold-note";
    note.setAttribute("role", "status");
    note.textContent = "Updating… one moment";
    document.body.appendChild(note);
  }
  note.hidden = false;
}

function opsCacheStore(store) {
  opsWriteJson(OPS_CACHE_KEY, { user_id: opsDb.user.id, person: opsDb.person, store });
}

/**
 * saveStore() in shared mode: queue what changed since the last send, and
 * send it. Returns false when not signed in, so saveStore keeps the browser copy.
 */
function opsDbSave(store) {
  if (!opsDb || !opsDb.person || !store.shared) return false;
  opsEnsureClientIds(store, opsRandomId);
  if (typeof settleRouteNotes === "function") settleRouteNotes(store);
  const row = opsDb.index ? id => opsDb.index.get(id) : () => null;
  const ops = opsDiff(opsDb.synced, opsSharedPart(store), { today: todayIso(),
    gaps: id => ((opsDb.rows && opsDb.rows.stops) || []).filter(s => s.route_id === id)
      .map(s => s.position).sort((a, b) => a - b).some((p, k) => p !== k + 1),
    projectedFor: id => {
      // The files are rebuilt during the day: once today's pickup is in them the row starts from it, so one
      // deleted and typed again would freeze what is left after it, not what the barrel held.
      if ((row(id) || {}).last_pickup === todayIso()) return null;
      const est = stopEstimate(row(id));
      return est.kind === "projected" ? Math.round(est.gal) : null;
    } });
  opsDb.synced = opsSharedPart(store);
  opsDb.store = store;
  opsCacheStore(store);
  if (ops.length) {
    opsWriteGen++;
    opsDb.queue.push(...opsByMe(ops));
    opsKeepQueue();
    opsFlush();
  }
  opsShowStatus();
  return true;
}

/**
 * Changes sent straight to the queue, for pickups older than the store holds
 * (the customer page edits a site pickup of any age). Waits offline like the rest.
 */
function opsQueueOps(ops) {
  if (!opsDb || !opsDb.person) return false;
  opsWriteGen++;
  opsDb.queue.push(...opsByMe(ops));
  opsKeepQueue();
  opsFlush();
  opsShowStatus();
  return true;
}

/** The first day the store holds pickups for; older ones come from opsSitePickups. */
function opsStoreSince() {
  return new Date(Date.now() - OPS_COLLECTION_DAYS * 86400000).toISOString().slice(0, 10);
}

/** Every pickup entered on this site for one customer, any age, or null when signed out or offline. */
async function opsSitePickups(customerId) {
  if (!opsDb || !opsDb.person) return null;
  const cols = "client_id,picked_on,gallons,route_id,theft,theft_note,projected_gal,entered_at";
  const q = sel => opsDb.client.from("collections").select(sel)
    .eq("source", "site").eq("customer_id", customerId).order("picked_on", { ascending: false });
  let { data, error } = await q(`${cols},extra,swap`);
  if (error) ({ data, error } = await q(`${cols},extra`));   // before db/schema.sql adds `swap`
  if (error) ({ data, error } = await q(cols));   // before db/schema.sql adds `extra`
  if (error) return null;
  return data.map(r => ({ client_id: r.client_id, date: r.picked_on, gallons: r.gallons, route_id: r.route_id,
    theft: r.theft, theft_note: r.theft_note, projected_gal: r.projected_gal, entered_at: r.entered_at,
    extra: !!r.extra, swap: !!r.swap }));
}

/** Every pickup entered on this site for one day, any age, as the store holds them and in the order entered; null when signed out. */
async function opsSiteDay(date) {
  if (!opsDb || !opsDb.person) return null;
  const { data, error } = await opsDb.client.from("collections")
    .select("id,customer_id,gallons,route_id,extra,swap").eq("source", "site").eq("picked_on", date).order("id");
  if (error) return null;
  const names = new Map(((opsDb.rows && opsDb.rows.customers) || []).map(c => [c.id, c.site_name || c.name]));
  return data.map(r => ({ customer_id: r.customer_id, name: names.get(r.customer_id) || `#${r.customer_id}`,
    gallons: r.gallons, date, route_id: r.route_id, ...(r.extra ? { extra: true } : {}), ...(r.swap ? { swap: true } : {}) }));
}

/** A customer's Oil Left checks of any age (signed in), newest first; null when they cannot be read. */
async function opsSiteOilLeft(customerId) {
  if (!opsDb || !opsDb.person) return null;
  const read = cols => opsDb.client.from("oil_left").select(cols)
    .eq("customer_id", customerId).order("checked_on", { ascending: false });
  let { data, error } = await read("checked_on,gallons_left,route_id,tallow,ice_food");
  if (error) ({ data, error } = await read("checked_on,gallons_left,route_id"));   // before the tag columns
  if (error) return null;
  return data.map(r => ({ customer_id: customerId, date: r.checked_on, gallons: r.gallons_left, route_id: r.route_id,
    ...(r.tallow ? { tallow: true } : {}), ...(r.ice_food ? { ice_food: true } : {}) }));
}

/** Whether the database refused a blank driver or truck: its check is from before db/schema.sql of 2026-12-30. */
function opsBlankRefused(res) { return !!res.error && res.error.code === "23514"; }

/**
 * One write. Returns "ok", "retry" (no signal: keep it), "stuck" (the server answered with an
 * error of its own, or a lapsed login: try again, but not for ever) or "failed" (refused: set aside).
 */
async function opsSend(op) {
  // A request begun as the signal drops can hang for minutes and hold up the
  // whole queue: give up after OPS_SEND_MS (the fetch is cancelled) and retry.
  const sig = AbortSignal.timeout(OPS_SEND_MS);
  const c = { from: table => {
    const t = opsDb.client.from(table);
    const wrap = name => (...args) => t[name](...args).abortSignal(sig);
    return { upsert: wrap("upsert"), update: wrap("update"), delete: wrap("delete"), select: wrap("select") };
  } };
  let res;
  switch (op.t) {
    case "route-new":
      res = await c.from("routes").upsert({ id: op.id, name: op.name, sort: 1000, ...(op.restored ? { removed_at: null } : {}) });
      break;
    case "route-name": res = await c.from("routes").update({ name: op.name }).eq("id", op.id); break;
    case "route-site-name": res = await c.from("routes").update({ site_name: op.name }).eq("id", op.id); break;
    case "route-remove": res = await c.from("routes").update({ removed_at: new Date().toISOString() }).eq("id", op.id); break;
    case "customer": res = await c.from("customers").upsert(op.row); break;
    case "replace":
      res = await c.from("customers").update({ replaced_by: op.by, active: false }).eq("id", op.id); break;
    case "unreplace":
      res = await c.from("customers").update({ replaced_by: null, active: true }).eq("id", op.id).eq("replaced_by", op.by);
      break;
    case "customer-delete": res = await c.from("customers").delete().eq("id", op.id); break;
    case "route-stops": {
      // Only the stops this device took off are deleted. Its new stops are written; a moved one
      // only while it is still on the route, so a stop removed elsewhere meanwhile stays removed.
      if (op.remove.length) {
        res = await c.from("route_stops").delete().eq("route_id", op.route_id)
          .in("customer_id", op.remove);
        if (res.error) break;
      }
      if (op.set.length) {
        const moved = op.set.filter(s => !op.added.includes(s.customer_id));
        let present = new Set();
        if (moved.length) {
          res = await c.from("route_stops").select("customer_id").eq("route_id", op.route_id)
            .in("customer_id", moved.map(s => s.customer_id));
          if (res.error) break;
          present = new Set((res.data || []).map(r => r.customer_id));
        }
        const rows = op.set.filter(s => op.added.includes(s.customer_id) || present.has(s.customer_id));
        // Two sends: rows in one must all name the same columns, or the ones without a time get none.
        for (const part of [rows.filter(s => s.updated_at), rows.filter(s => !s.updated_at)]) {
          if (!part.length) continue;
          res = await c.from("route_stops").upsert(part.map(s => ({ route_id: op.route_id, ...s })),
            { onConflict: "route_id,customer_id" });
          if (res.error) break;
        }
      }
      if (!res) res = { error: null };
      break;
    }
    // Queued by a page from before 2026-12-02 (the whole route, the rest deleted): still sent.
    case "stops": {
      const ids = op.stops.map(s => s.customer_id);
      let del = c.from("route_stops").delete().eq("route_id", op.route_id);
      if (ids.length) del = del.not("customer_id", "in", `(${ids.join(",")})`);
      res = await del;
      if (!res.error && ids.length) {
        res = await c.from("route_stops").upsert(op.stops.map(s => ({ route_id: op.route_id, ...s })),
          { onConflict: "route_id,customer_id" });
      }
      break;
    }
    case "pickup-new":
      res = await c.from("collections").upsert(op.row, { onConflict: "client_id", ignoreDuplicates: true }); break;
    case "pickup-edit":
      // Asked back, so an edit to a pickup deleted on another device is set aside (Review)
      // instead of counting as saved while it changed nothing.
      res = await c.from("collections").update(op.values).eq("client_id", op.client_id).select("client_id");
      if (!res.error && Array.isArray(res.data) && !res.data.length) {
        opsDb.lastRefusal = "that pickup was deleted on another device";
        return "failed";
      }
      break;
    case "pickup-delete": res = await c.from("collections").delete().eq("client_id", op.client_id); break;
    case "outgoing-new":
      res = await c.from("outgoing").upsert(op.row, { onConflict: "client_id", ignoreDuplicates: true }); break;
    case "tank-new":
      res = await c.from("tank_levels").upsert(op.row, { onConflict: "client_id", ignoreDuplicates: true }); break;
    case "outgoing-delete": res = await c.from("outgoing").delete().eq("client_id", op.client_id); break;
    // A shift (ops-time.html). An edit sends only what changed, so a punch out never undoes a start
    // the office corrected meanwhile; removing sets removed_at, never a delete.
    case "time-new":
      res = await c.from("time_entries").upsert(op.row, { onConflict: "client_id", ignoreDuplicates: true }); break;
    case "time-edit":
      res = await c.from("time_entries").update(op.values).eq("client_id", op.client_id).select("client_id");
      if (!res.error && Array.isArray(res.data) && !res.data.length) {
        opsDb.lastRefusal = "that shift is not in the database, or is not yours to change";
        return "failed";
      }
      break;
    case "left-set":
      res = await c.from("oil_left").upsert(op.row, { onConflict: "customer_id,checked_on" }); break;
    case "left-delete":
      res = await c.from("oil_left").delete().eq("customer_id", op.customer_id).eq("checked_on", op.day); break;
    case "truck":
      res = await c.from("route_trucks").upsert({ route_id: op.route_id, day: op.day, truck: op.truck },
        { onConflict: "route_id,day" });
      break;
    case "task-set": res = await c.from("route_tasks").upsert(op.row, { onConflict: "client_id" }); break;
    // Cleared: a blank is the day's choice ("" since 2026-12-30). Deleting the row brought back an earlier
    // day's. A database whose check still refuses a blank gets the delete, as before.
    case "truck-clear":
      res = await c.from("route_trucks").upsert({ route_id: op.route_id, day: op.day, truck: "" },
        { onConflict: "route_id,day" });
      if (opsBlankRefused(res)) res = await c.from("route_trucks").delete().eq("route_id", op.route_id).eq("day", op.day);
      break;
    case "driver":
      res = await c.from("route_drivers").upsert({ route_id: op.route_id, day: op.day, driver: op.driver },
        { onConflict: "route_id,day" });
      break;
    case "driver-clear":
      res = await c.from("route_drivers").upsert({ route_id: op.route_id, day: op.day, driver: "" },
        { onConflict: "route_id,day" });
      if (opsBlankRefused(res)) res = await c.from("route_drivers").delete().eq("route_id", op.route_id).eq("day", op.day);
      break;
    default: opsDb.lastRefusal = `unknown change "${op.t}"`; return "failed";
  }
  if (res.error) opsLog("send error", op.t, "status", res.status, String(res.error.message || "").slice(0, 120));
  if (!res.error) return "ok";
  if (!res.status) return "retry";   // no answer at all, or a timeout: no signal
  if (res.status === 401 || res.status === 408 || res.status === 429 || res.status >= 500) {
    opsDb.lastRefusal = String(res.error.message || `error ${res.status}`).slice(0, 200);
    return "stuck";
  }
  console.warn("[ops-db] refused", op, res.error);
  opsDb.lastRefusal = String(res.error.message || `refused (${res.status})`).slice(0, 200);
  return "failed";
}

/** Whether the database answers a plain read right now (signed in, and up). */
async function opsDbAnswers() {
  try {
    const res = await Promise.race([opsDb.client.from("people").select("user_id").limit(1),
      new Promise(done => setTimeout(() => done(null), 5000))]);
    return !!res && !res.error;
  } catch (err) { return false; }
}

/**
 * Send the queue in order; stop at the first change that cannot go yet. No change may hold up
 * the rest (Sarge, 2026-12-30: a lost edit is better than a delayed app): one that fails
 * OPS_STUCK_TRIES times while the database answers is set aside like a refused one. No signal
 * or an outage never drops anything: those changes wait, and the page works meanwhile.
 */
function opsFlush() {
  if (!opsDb || !opsDb.person) return Promise.resolve();
  if (opsDb.flushing) { opsLog("flush: one already running"); return opsDb.flushing; }
  // Someone else has signed in since this page opened (another tab): its changes would go out under their
  // name. They stay on the device, for opsSplitQueue to hold.
  const now = opsDb.user && opsKeptUserId();
  if (now && now !== opsDb.user.id) { opsLog("flush: someone else is signed in"); return Promise.resolve(); }
  opsLog("flush start, queue", opsDb.queue.length);
  // The busy mark is cleared in .finally, never inside the run: a run with
  // nothing to send finishes before the assignment below, and clearing it
  // there left every later flush waiting on a run that was already over.
  const run = async () => {
    while (opsDb.queue.length) {
      let result;
      try {
        // The timer also covers a wait before the request starts (a login refresh).
        result = await Promise.race([opsSend(opsDb.queue[0]),
          new Promise(done => setTimeout(() => done("retry"), OPS_SEND_MS + 5000))]);
      } catch (err) { result = "stuck"; opsDb.lastRefusal = String((err && err.message) || err).slice(0, 200); }
      if (result === "stuck") {
        const head = opsDb.queue[0];
        head.tries = (head.tries || 0) + 1;
        opsKeepQueue();
        result = head.tries >= OPS_STUCK_TRIES && await opsDbAnswers() ? "failed" : "retry";
      }
      opsLog("send", opsDb.queue[0].t, "->", result, `(queue ${opsDb.queue.length})`);
      if (result === "retry") { opsDb.offline = true; break; }
      opsDb.offline = false;
      const op = opsDb.queue.shift();
      opsWriteGen++;   // acknowledged (or refused): a read that began before this is older than the page
      // Set aside on the device BEFORE the queue drops it, so no moment holds it in neither.
      if (result === "failed") {
        opsDb.failed.push({ op, at: new Date().toISOString(), reason: opsDb.lastRefusal || "refused" });
        opsWriteJson(OPS_FAILED_KEY, opsDb.failed);
        // The page then shows what the database holds, not the change it refused. A page still
        // opening reads fresh rows anyway.
        if (opsDb.synced && !opsDb.stale) opsDb.refreshWanted = true;
      }
      opsKeepQueue();
      if (op.t === "route-stops" && result !== "failed") opsPhotosAhead((op.set || []).map(s => s.customer_id));
    }
  };
  opsDb.flushing = run().finally(() => {
    opsDb.flushing = null;
    opsShowStatus();
    if (!opsDb.queue.length && opsDb.refreshWanted) { opsDb.refreshWanted = false; opsRefresh(); }
  });
  return opsDb.flushing;
}

/* ── Notes: Today's note and the permanent Notes (My Route and the customer page) ── */

/** The calendar day before a "YYYY-MM-DD" day. */
function opsDayBefore(iso) {
  const d = new Date(`${iso}T12:00:00`);
  d.setDate(d.getDate() - 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** The calendar day after a "YYYY-MM-DD" day. */
function opsDayAfter(iso) {
  const d = new Date(`${iso}T12:00:00`);
  d.setDate(d.getDate() + 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/**
 * The marks (marks.js: Oil Left and thefts until the next pickup) as this page has them now: the
 * store's own entries, unsent ones included, and the database's for the days before the store starts.
 */
function opsMarks(store, index) {
  const since = opsStoreSince();
  const db = marksFromRows((opsDb && opsDb.rows && opsDb.rows.marks) || {});
  const frozen = new Map(db.thefts.map(t => [`${t.customer_id}|${t.date}`, t]));
  const mine = (store.collections || []).filter(c => !c.extra);
  const thefts = mine.filter(c => c.theft).map(c => {
    const was = frozen.get(`${c.customer_id}|${c.date}`) || {};
    const row = index && index.get(c.customer_id);
    // Not back from the database yet: today's projection is what the save froze.
    const now = c.date === todayIso() && row ? row.projected_gal ?? null : null;
    return { customer_id: c.customer_id, date: c.date, gallons: c.gallons, note: c.theft.note || "",
      projected: was.projected ?? now, capacity: was.capacity ?? ((row && row.capacity) || null) };
  });
  return marksBuild({ index, pickups: mine,
    replaces: (store.tasks || []).filter(t => t.kind === "barrel_replace" && !t.done_at && !t.removed_at)
      .map(t => ({ customer_id: t.customer_id, date: t.day, note: t.note || "" })),
    left: db.left.filter(e => e.date < since).concat(store.oilLeft || []),
    thefts: db.thefts.filter(e => e.date < since).concat(thefts) });
}

/**
 * A customer's Today notes that have not cleared, newest first: [{ day, note, done }]. A note stays until
 * the stop is logged (Jim, 2026-12-30): any entry of the stop's own on its day or later, a code too, never a
 * barrel drop beside it. `done` = logged today: the dot goes at once, the words stay to the end of the day,
 * so a driver who saves the gallons first can still read them. Checked on every draw.
 */
function opsOpenNotes(id) {
  const today = todayIso(), since = opsStoreSince();
  const rows = (opsDb && opsDb.rows && opsDb.rows.dailyNotes || []).filter(n => n.customer_id === id && n.day >= OPS_NOTES_SINCE);
  if (!rows.length) return [];
  const logged = ((opsDb.store && opsDb.store.collections) || []).filter(c => c.customer_id === id && !c.extra).map(c => c.date);
  // The store holds OPS_COLLECTION_DAYS of entries; for an older note the nightly's last pickup counts too.
  const last = ((opsDb.index && opsDb.index.get(id)) || {}).last_pickup;
  return rows.filter(n => !logged.some(d => d >= n.day && d < today) && !(n.day < since && last && last >= n.day && last < today))
    .map(n => ({ day: n.day, note: n.note, done: logged.some(d => d >= n.day && d === today) }))
    .sort((a, b) => (a.day < b.day ? 1 : -1));
}

/** The Today note showing for a customer, or "". */
function opsTodayNote(id) {
  const open = opsOpenNotes(id);
  return open.length ? open[0].note : "";
}

/** "Today", or "Today (from 12/27)" once the note is older than yesterday. */
function opsTodayLabel(id) {
  const n = opsOpenNotes(id)[0];
  if (!n || n.day >= opsDayBefore(todayIso())) return "Today";
  const [, m, d] = n.day.split("-");
  return `Today (from ${Number(m)}/${Number(d)})`;
}

/**
 * The purple dot while a Today note waits (Jim's ask, Sarge's design, 2026-12-30): before a route's title
 * when any of its stops (ids) has one, and before that stop's name inside the route. "" otherwise.
 * `route`: the route has a note of its own waiting (routeNote): the same dot, one for both (Sarge, 2026-12-30).
 */
function opsNoteDotHtml(ids, route = false) {
  const waiting = route || [].concat(ids).some(id => { const n = opsOpenNotes(id)[0]; return !!n && !n.done; });
  return waiting ? `<span class="ops-note-dot" role="img" aria-label="Has a note" title="Has a note"></span>` : "";
}

/**
 * Save a customer's Notes and Today's note, sending only what differs from `was`. Notes go on the
 * customer (the nightly copies notes only for new customers, so the edit stays; it never reaches the
 * source site); Today's note is its own row, dated today, or tomorrow when the stop is already logged
 * today: that note is for the next visit. Saving or emptying it removes the ones it replaces, which
 * would otherwise show again. Throws when not saved.
 */
async function opsSaveNotes(id, now, was) {
  return opsDirectWrite(async () => {
    const c = opsDb && opsDb.client;
    if (!c) throw new Error("sign in to edit notes");
    opsNeedsSent(id);
    const notes = now.notes.trim(), today = now.today.trim();
    if (notes !== (was.notes || "").trim()) {
      const { error } = await c.from("customers").update({ notes: notes || null }).eq("id", id);
      if (error) throw new Error(error.message);
      opsPatchCustomer(id, { notes });
    }
    if (today !== (was.today || "").trim()) {
      const day = todaysCollection(opsDb.store || { collections: [] }, id) ? opsDayAfter(todayIso()) : todayIso();
      const open = opsOpenNotes(id).map(n => n.day);
      const old = open.filter(d => !(today && d === day));
      // Write the new one first, then clear the old, so a failed save never loses the note.
      if (today) {
        const { error } = await c.from("daily_notes").upsert({ customer_id: id, day, note: today }, { onConflict: "customer_id,day" });
        if (error) throw new Error(error.message);
      }
      if (old.length) {
        const { error } = await c.from("daily_notes").delete().eq("customer_id", id).in("day", old);
        if (error) throw new Error(error.message);
      }
      if (opsDb.rows) {
        opsDb.rows.dailyNotes = (opsDb.rows.dailyNotes || []).filter(r => !(r.customer_id === id && (r.day === day || old.includes(r.day))));
        if (today) opsDb.rows.dailyNotes.push({ customer_id: id, day, note: today });
      }
    }
    return { notes, today };
  });
}

/* ── Collected with: a one-off town's customer picked up on another town's run ── */

/** { town, with } for a customer collected with another town's run ("New Haven", "Middlebury"), or null. */
function opsCollectedWith(id) {
  const c = opsDb && opsDb.rows && (opsDb.rows.customers || []).find(r => r.id === id);
  return c && c.collected_with_town ? { town: c.city || "", with: c.collected_with_town } : null;
}

/** "New Haven · w/ Middlebury" (or "w/ Middlebury" with no town of its own). */
function opsCollectedWithText(cw) {
  return [cw.town, `w/ ${cw.with}`].filter(Boolean).join(" · ");
}

/** Set or clear (empty) the town whose run collects this customer. Throws when not saved. */
async function opsSaveCollectedWith(id, town) {
  return opsDirectWrite(async () => {
    const c = opsDb && opsDb.client;
    if (!c) throw new Error("sign in to change this");
    opsNeedsSent(id);
    const value = String(town || "").trim() || null;
    const { error } = await c.from("customers").update({ collected_with_town: value }).eq("id", id);
    if (error) throw new Error(error.message);
    opsPatchCustomer(id, { collected_with_town: value });
  });
}

/* ── Customer page edits: name, town, capacity, address, phones ── */

/**
 * Show the site's name and town edits on this page's copy of the source site's
 * lists (Assign list, Today's Routes, projection rows), so every Ops page uses
 * them at once; the nightly carries them into the files. The source site's own
 * value is kept beside each (_jamaal_name, ...) so clearing an edit restores it.
 */
function opsApplySiteEdits(snap, index, customers) {
  const by = new Map((customers || []).map(c => [c.id, c]));
  const fix = (obj, key, value) => {
    const orig = `_jamaal_${key}`;
    if (!(orig in obj)) obj[orig] = obj[key];
    obj[key] = value || obj[orig];
  };
  (snap && snap.assign_list || []).forEach(a => {
    const c = by.get(a.customer_id);
    if (c) { fix(a, "name", c.site_name); fix(a, "city", c.site_town); }
  });
  (snap && snap.routes || []).forEach(r => (r.stops || []).forEach(s => {
    const c = by.get(s.customer_id);
    if (c) fix(s, "name", c.site_name);
  }));
  if (index) by.forEach((c, id) => {
    const row = index.get(id);
    if (!row || row.id !== id || row.members) return;   // a shared barrel's row keeps its group name
    // One added on the site has no source site: its own name and town are the site's.
    fix(row, "name", c.site_name || (id < 0 ? c.name : null));
    fix(row, "town", c.site_town || (id < 0 ? c.city : null));
    // A status marked since the projections were built shows at once; after
    // that the nightly's row says it (and knows when a closed season reopens).
    const fresh = c.site_status && c.site_status !== "open" && c.site_status_since
      && (!index.asOf || c.site_status_since >= index.asOf) && !(row.last_pickup > c.site_status_since);
    if (!("_held" in row)) row._held = null;
    if (fresh && !row._held) {
      row._held = { section: row.section, status: row.status, projected_gal: row.projected_gal,
        range_low: row.range_low, range_high: row.range_high, days_past_full: row.days_past_full, days_until_75: row.days_until_75, pct_full: row.pct_full };
      Object.assign(row, { projected_gal: null, range_low: null, range_high: null, days_past_full: null, days_until_75: null, pct_full: null });
    } else if (!fresh && row._held) {
      Object.assign(row, row._held);
      row._held = null;
    }
    if (fresh) Object.assign(row, c.site_status === "inactive"
      ? { section: "inactive", status: "inactive (marked on the site)" }
      : { section: "seasonal holdout", status: "closed for the season (marked on the site)" });
  });
}

/**
 * The status set on the customer page that still stands, or null (open):
 * { status: "inactive" | "closed_season" | "open", since: "YYYY-MM-DD" }.
 * A pickup after its day (`lastPickup`, ISO; over 3 gallons) ends it, as the
 * nightly does in the database.
 */
function opsSiteStatus(id, lastPickup = "") {
  const c = opsCustomerDbRow(id);
  if (!c || !c.site_status || !c.site_status_since) return null;
  if (lastPickup && lastPickup > c.site_status_since) return null;
  return { status: c.site_status, since: c.site_status_since };
}

/** Set (or clear, with null) a customer's status from `since`. Throws when not saved. */
async function opsSaveStatus(id, status, since) {
  return opsDirectWrite(async () => {
    const c = opsDb && opsDb.client;
    if (!c) throw new Error("sign in to change this");
    opsNeedsSent(id);
    const up = { site_status: status || null, site_status_since: status ? since : null };
    const { error } = await c.from("customers").update(up).eq("id", id);
    if (error) throw new Error(error.message);
    opsPatchCustomer(id, up);
    opsApplySiteEdits(opsDb.snap, opsDb.index, opsDb.rows && opsDb.rows.customers);
  });
}

/**
 * This customer's database row, or null. One added on the site and not read back yet stands in
 * from the store, with nothing edited, so the customer page offers every field from the start.
 */
function opsCustomerDbRow(id) {
  if (!opsDb || !opsDb.rows) return null;
  const row = (opsDb.rows.customers || []).find(r => r.id === id);
  if (row || !(id < 0)) return row || null;
  const c = ((opsDb.store && opsDb.store.added) || []).find(a => a.customer_id === id);
  return c ? { site_name: null, site_town: null, site_capacity: null, site_region: null, site_themes: null,
    site_status: null, site_status_since: null, site_model: null, site_season: null, ...opsCustomerRow(c) } : null;
}

/**
 * Throws while a customer added on the site is still waiting to be sent: an update would match no
 * row, or the waiting row would land after it with the old values. Starts the send.
 */
function opsNeedsSent(id) {
  if (id < 0 && opsDb.queue && opsDb.queue.some(op => op.t === "customer" && op.row.id === id)) {
    opsFlush();
    throw new Error("this customer is still being sent; try again in a moment");
  }
}

/**
 * Put saved columns (`up`) into this device's copies of a customer. One added on the site is also
 * in the store, which is sent whole (opsCustomerRow) when it changes: the store and the copy last
 * sent both follow, or a later save would put the old values back.
 */
function opsPatchCustomer(id, up) {
  const rows = opsDb.rows && opsDb.rows.customers;
  if (rows) {
    const k = rows.findIndex(r => r.id === id);
    if (k >= 0) rows[k] = { ...rows[k], ...up };
    else if (opsCustomerDbRow(id)) rows.push({ ...opsCustomerDbRow(id), ...up });
  }
  if (!(id < 0)) return;
  const own = { name: "name", city: "city", address: "address", capacity: "capacity", phone: "phone",
    notes: "notes", collected_with_town: "collected_with" };
  const text = new Set(["city", "address", "phone", "notes"]);
  [opsDb.store, opsDb.synced].forEach(st => ((st && st.added) || []).forEach(a => {
    if (a.customer_id !== id) return;
    Object.entries(own).forEach(([col, key]) => { if (col in up) a[key] = text.has(col) ? up[col] || "" : up[col]; });
  }));
  if (opsDb.store && opsDb.user) opsCacheStore(opsDb.store);
}

/** "(802) 555-0100" or "802-555-0100" as +18025550100; anything not 10 digits as typed. */
function opsPhoneStored(text) {
  const raw = String(text || "").trim();
  const d = raw.replace(/\D/g, "").replace(/^1(?=\d{10}$)/, "");
  return d.length === 10 ? `+1${d}` : raw;
}

/**
 * Save the customer page's edit form, whoever added the customer.
 * `now` and `opened` hold name, town, capacity, address, phone and
 * collected_with: now and as the form opened. A name, town or capacity is only
 * touched when it was changed: set to the source site's own value (the row's
 * name, city, capacity, which the nightly keeps writing) it empties the site_
 * column, so the source site is followed again; anything else is kept as the
 * site's edit. An address change empties `loc`: the nightly moves the pin.
 * One added on the site (id < 0) has no source site to follow: its own name,
 * city and capacity change. Throws when not saved.
 */
async function opsSaveCustomer(id, now, opened) {
  return opsDirectWrite(async () => {
    const c = opsDb && opsDb.client;
    if (!c) throw new Error("sign in to edit");
    opsNeedsSent(id);
    const row = opsCustomerDbRow(id) || {};
    const up = {};
    const set = (col, value) => { if ((row[col] ?? null) !== value) up[col] = value; };
    [["name", "site_name", "name"], ["town", "site_town", "city"], ["capacity", "site_capacity", "capacity"]]
      .forEach(([field, col, theirs]) => {
        if (now[field] === opened[field]) return;
        const v = now[field];
        if (id < 0) { set(theirs, v === "" ? null : v); return; }
        set(col, v === "" || v === null || v === (row[theirs] ?? null) ? null : v);
      });
    if (now.region !== undefined && now.region !== opened.region) set("site_region", now.region || null);
    if (now.themes !== undefined && (now.themes || []).join(";") !== (opened.themes || []).join(";")) {
      up.site_themes = [...now.themes];   // an explicit list: [] = in neither theme
    }
    set("collected_with_town", now.collected_with || null);
    if (now.model !== undefined && (now.model !== opened.model || now.season !== opened.season)) {
      // The projection type (db/schema.sql, site_model): a season only for seasonal.
      set("site_model", now.model || null);
      set("site_season", now.model === "seasonal" ? now.season : null);
    }
    const address = now.address.trim() || null;
    if ((row.address || null) !== address) { up.address = address; up.loc = null; }
    const phone = opsPhoneStored(now.phone) || null;
    if ((row.phone || null) !== phone) {
      Object.assign(up, { phone, phone_source: phone ? "site" : null, phone_checked: phone ? todayIso() : null });
    }
    if (!Object.keys(up).length) return row;
    const { error } = await c.from("customers").update(up).eq("id", id);
    if (error) throw new Error(error.message);
    opsPatchCustomer(id, up);
    opsApplySiteEdits(opsDb.snap, opsDb.index, opsDb.rows && opsDb.rows.customers);
    return { ...row, ...up };
  });
}

/**
 * Set one capacity on source-site customers (ids > 0), as the customer page's Edit does: the
 * site's figure in site_capacity, emptied when it equals the source site's own. A shared barrel
 * passes every member: each lists the whole barrel's capacity (agreed with Jim, 2026-10-06).
 * Throws when not saved.
 */
async function opsSaveCapacity(ids, capacity) {
  return opsDirectWrite(async () => {
    const c = opsDb && opsDb.client;
    if (!c) throw new Error("sign in to change the capacity");
    for (const id of ids) {
      const row = opsCustomerDbRow(id) || {};
      const value = capacity === (row.capacity ?? null) ? null : capacity;
      const { error } = await c.from("customers").update({ site_capacity: value }).eq("id", id);
      if (error) throw new Error(error.message);
      const k = opsDb.rows && opsDb.rows.customers ? opsDb.rows.customers.findIndex(r => r.id === id) : -1;
      if (k >= 0) opsDb.rows.customers[k] = { ...opsDb.rows.customers[k], site_capacity: value };
    }
    opsApplySiteEdits(opsDb.snap, opsDb.index, opsDb.rows && opsDb.rows.customers);
  });
}

/** A customer's other phones as last read on this device, for the first draw. */
function opsContactsKept(id) {
  return ((opsLateKept("contacts") || []).find(([cid]) => cid === id) || [])[1] || [];
}

/** A customer's other phone numbers (customer_contacts), oldest first; [] when signed out or none; offline, the kept ones. */
async function opsContactsLoad(id) {
  const c = opsDb && opsDb.client;
  if (!c) return [];
  const { data, error } = await c.from("customer_contacts").select("id,value,label")
    .eq("customer_id", id).eq("kind", "phone").order("id");
  if (error) return opsContactsKept(id);
  opsLateKeepFor("contacts", [[id, data]]);
  return data;
}

/**
 * Make the customer's other phones match `now` ([{ id?, value, label }]),
 * given the list as loaded (`was`): new ones added, changed ones updated,
 * missing ones removed. Throws when not saved.
 */
async function opsContactsSave(id, now, was) {
  return opsDirectWrite(async () => {
    const c = opsDb && opsDb.client;
    if (!c) throw new Error("sign in to edit");
    opsNeedsSent(id);
    const keep = new Set(now.filter(p => p.id).map(p => p.id));
    for (const p of now) {
      const value = opsPhoneStored(p.value), label = (p.label || "").trim() || null;
      if (!value) continue;
      const old = p.id && was.find(w => w.id === p.id);
      if (old && old.value === value && (old.label || null) === label) continue;
      const { error } = old
        ? await c.from("customer_contacts").update({ value, label }).eq("id", p.id)
        : await c.from("customer_contacts").insert({ customer_id: id, kind: "phone", value, label, source: "site" });
      if (error) throw new Error(error.message.includes("duplicate") ? `${value} is already listed` : error.message);
    }
    const gone = was.filter(w => !keep.has(w.id)).map(w => w.id);
    if (gone.length) {
      const { error } = await c.from("customer_contacts").delete().in("id", gone);
      if (error) throw new Error(error.message);
    }
  });
}

/* ── Taking over from ── */

/** Accounts this one took over from, nearest first (A took over from B, which took over from C). */
function opsPredecessors(id) {
  const rows = (opsDb && opsDb.rows && opsDb.rows.customers) || [];
  const out = [];
  let cur = id;
  for (let n = 0; n < 10; n++) {
    const prev = rows.find(r => r.replaced_by === cur && !out.includes(r.id));
    if (!prev) break;
    out.push(prev.id);
    cur = prev.id;
  }
  return out;
}

/* ── Live updates ────────────────────────────────────────── */

/*
 * A remote redraw never overwrites an unacknowledged local write (2026-12-01). A read returns the
 * database as it stood when the read BEGAN; a save that lands after that is missing from its rows,
 * so drawing them put a just-saved stop back to uncollected until the save's own echo redrew it.
 * Every local write bumps opsWriteGen when it is made and again when the database acknowledges it;
 * a read notes the count (and its own number) when it begins, and its rows are used only if nothing
 * was written since, nothing is still waiting, and no newer read has already been drawn.
 */
let opsWriteGen = 0;       // bumped as a local write is made and as it is acknowledged
let opsDirectWrites = 0;   // writes sent straight to the database (notes, customer edits) not yet answered
let opsReadCount = 0;      // each read's number; the newest one drawn is opsDb.drawnRead

/** Mark the start of a read: pass the mark to opsReadIsStale when its rows arrive. */
function opsFreshRead() { return { write: opsWriteGen, read: ++opsReadCount }; }

/** True when rows from the read marked `mark` are older than what this page holds. */
function opsReadIsStale(mark) {
  return mark.write !== opsWriteGen || opsDb.queue.length > 0 || opsDirectWrites > 0 || mark.read < (opsDb.drawnRead || 0);
}

/** A read's rows are now what the page shows: an older read still on its way is dropped. */
function opsReadDrawn(mark) { opsDb.drawnRead = Math.max(opsDb.drawnRead || 0, mark.read); }

/**
 * Run a write sent straight to the database (not through the queue), so a refresh reading
 * meanwhile is dropped and read again once it is answered.
 */
async function opsDirectWrite(write) {
  opsWriteGen++;
  opsDirectWrites++;
  try { return await write(); } finally {
    opsDirectWrites--;
    opsWriteGen++;
    if (!opsDirectWrites && opsDb && opsDb.refreshWanted && !opsDb.queue.length) { opsDb.refreshWanted = false; opsRefresh(); }
  }
}

let opsRefreshTimer = null;

function opsListen() {
  // A phone left asleep misses live updates, and a route edited from its old
  // copy would send yesterday's stops back over the 7am reset
  // (refresh-routes.yml): reload whenever the page is shown again.
  if (typeof document !== "undefined" && document.addEventListener) {
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") { opsNewDay(); opsRefresh(); }
    });
  }
  if (!opsDb.client.channel) return;
  opsDb.client.channel("ops-shared")
    .on("postgres_changes", { event: "*", schema: "public" }, () => {
      clearTimeout(opsRefreshTimer);
      opsRefreshTimer = setTimeout(opsRefresh, 700);
    })
    .subscribe();
}

/**
 * Reload from the database and hand the page the new store. Waits while this
 * device still has changes to send, and while someone is typing in a box, so
 * a redraw never wipes what they are entering.
 */
async function opsRefresh() {
  if (!opsDb || !opsDb.person || !opsDb.onRemote) return;
  if (opsDb.queue.length) { opsDb.refreshWanted = true; return; }   // the flush calls back once the queue is empty
  if (opsDirectWrites) { opsDb.refreshWanted = true; return; }     // opsDirectWrite calls back once answered
  if (opsRefreshWhenFree()) return;
  const mark = opsFreshRead();
  let rows;
  try { rows = await opsFetchRows(); } catch (err) { opsDb.offline = true; opsShowStatus(); return; }
  if (opsReadIsStale(mark)) {
    // Written to meanwhile (a Save during the read): these rows predate it. Read again once
    // every write is answered; a newer read already drawn needs nothing more.
    opsLog("refresh dropped: a local write landed during the read");
    if (mark.read < (opsDb.drawnRead || 0)) return;
    if (opsDb.queue.length || opsDirectWrites) { opsDb.refreshWanted = true; return; }
    return opsRefresh();
  }
  // Checked again now the rows are here: a box tapped or a swipe begun while they were on their
  // way would be torn down by the redraw (the keyboard popped up and dropped, 2026-12-01).
  if (opsRefreshWhenFree()) return;
  opsReadDrawn(mark);
  if (opsDb.offline) { opsDb.offline = false; opsShowStatus(); }   // answered, even if nothing is new
  const store = opsStoreFromRows(rows, opsDb.snap, { my: opsDb.store ? opsDb.store.my : null });
  opsApplySiteEdits(opsDb.snap, opsDb.index, rows.customers);
  const withTowns = r => (r && r.customers || []).filter(c => c.collected_with_town || c.site_name || c.site_town ||
    c.site_capacity != null || c.site_region || c.site_themes || c.site_status || c.site_model).map(c => [c.id,
    c.collected_with_town, c.site_name, c.site_town, c.site_capacity, c.site_region, c.site_themes, c.site_status,
    c.site_status_since, c.site_model, c.site_season]);
  // Every customer's address, pin, notes and phone (opsFillDetails): an edit to only these on
  // another device was dropped here, so an open route kept showing the old address.
  const details = r => (r && r.customers || []).map(c => [c.id, c.address, c.notes, c.phone, c.lat, c.lon, c.loc]);
  const sameNotes = JSON.stringify(rows.dailyNotes) === JSON.stringify(opsDb.rows && opsDb.rows.dailyNotes)
    && JSON.stringify(rows.marks) === JSON.stringify(opsDb.rows && opsDb.rows.marks)
    && JSON.stringify(withTowns(rows)) === JSON.stringify(withTowns(opsDb.rows))
    && JSON.stringify(details(rows)) === JSON.stringify(details(opsDb.rows));
  if (sameNotes && opsSameShared(opsSharedPart(store), opsDb.synced)) return;   // nothing new: no redraw
  opsDb.rows = rows;
  opsDb.store = store;
  opsDb.synced = opsSharedPart(store);
  opsDb.offline = false;
  opsCacheStore(store);
  opsKeepRows();
  opsFillDetails(rows.customers);
  opsRedraw(() => opsDb.onRemote(store));
}

/**
 * While someone types or holds, drags or swipes, a refresh waits: it runs again once the box is
 * left or the finger lifts (opsGestureDone). True when it is waiting.
 */
function opsRefreshWhenFree() {
  const busy = opsPageBusy();
  if (busy === "typing") {
    if (!opsDb.refreshOnBlur) {   // one waiting refresh per box, however many updates arrive
      opsDb.refreshOnBlur = true;
      document.activeElement.addEventListener("blur", () => { opsDb.refreshOnBlur = false; setTimeout(opsRefresh, 50); }, { once: true });
    }
    opsLog("refresh waits: typing");
    return true;
  }
  if (busy === "gesture") { opsDb.refreshAfterGesture = true; opsLog("refresh waits: finger down"); return true; }
  return false;
}

/** A page's hold, drag or swipe has ended: a refresh that waited for it runs now. */
function opsGestureDone() {
  if (opsDb && opsDb.refreshAfterGesture) { opsDb.refreshAfterGesture = false; setTimeout(opsRefresh, 0); }
}

/* ── Banner, sign-in ─────────────────────────────────────── */

function opsStatusText() {
  if (!opsDb) return "";
  const parts = [];
  if (opsDb.queue.length) parts.push(`${opsDb.queue.length} to send`);   // short: the banner is one line on a phone (Sarge, 2026-12-01)
  if (opsDebugOn && opsDb.failed.length) parts.push(`${opsDb.failed.length} not saved`);
  if (opsDb.offline) parts.push("offline");
  else if (opsDb.stale) parts.push("updating");
  return parts.length ? parts.join(" · ") : opsDb.failed.length ? "up to date" : "all saved";   // never "saved" over a refused change
}

function opsShowStatus() {
  const el = document.getElementById("ops-sync-status");
  if (el) {
    el.textContent = opsStatusText();
    el.className = opsDb && (opsDb.queue.length || opsDb.offline) ? "ops-sync-wait" : "";
  }
  const review = document.getElementById("ops-failed-review");
  if (review) review.hidden = !(opsDebugOn && opsDb && opsDb.failed.length);
  const panel = document.querySelector && document.querySelector("[data-ops-failed-panel]");
  if (panel) panel.outerHTML = opsFailedPanelHtml();
}

/** A refused change in words: what, who, which day, how much. */
function opsFailedLabel(op) {
  const custs = (opsDb && opsDb.rows && opsDb.rows.customers) || [];
  const who = id => {
    const c = custs.find(x => x.id === id);
    return c ? (c.site_name || c.name) : `#${id}`;
  };
  const day = iso => (iso ? `${Number(iso.slice(5, 7))}/${Number(iso.slice(8, 10))}` : "");   // "11/13"
  const r = op.row || op.values || {};
  const gal = g => (typeof isCodeQty === "function" ? isCodeQty(g) : g <= 3) && typeof codeText === "function" ? codeText(g) : `${g} gal`;   // "Barrel delivery", "52 gal"
  switch (op.t) {
    case "pickup-new": return `Pickup · ${who(r.customer_id)} · ${day(r.picked_on)} · ${gal(r.gallons)}`;
    case "pickup-edit": return `Pickup change · ${who(r.customer_id)} · ${day(r.picked_on)} · ${gal(r.gallons)}`;
    case "task-set": return isRouteNote(r) ? `Route note · ${r.note}` : `Task · ${r.kind === "task" ? r.text : `${taskTitle(r)} · ${who(r.customer_id)}`}`;
    case "pickup-delete": return "Pickup deleted";
    case "left-set": return `Oil Left · ${who(r.customer_id)} · ${day(r.checked_on)}`
      + `${r.gallons_left == null ? "" : ` · ${r.gallons_left} gal`}${r.tallow ? " · tallow" : ""}${r.ice_food ? " · ice/food" : ""}`;
    case "left-delete": return `Oil Left removed · ${who(op.customer_id)} · ${day(op.day)}`;
    case "outgoing-new": return "Outgoing entry";
    case "outgoing-delete": return "Outgoing entry deleted";
    case "tank-new": return `Barr Hill tanks · Big ${r.big_pct}% · Small ${r.small_pct}%`;
    case "time-new": case "time-edit": {
      const at = iso => new Date(iso).toLocaleString([], { month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit" });
      const parts = [r.start_at && `in ${at(r.start_at)}`, r.stop_at && `out ${at(r.stop_at)}`, r.removed_at && "deleted"].filter(Boolean);
      return ["Time clock", ...parts].join(" · ");
    }
    case "stops": case "route-stops": return `Route stops · route ${op.route_id}`;
    case "route-new": case "route-name": return `Route · ${op.name}`;
    case "route-site-name": return `Route name · ${op.name || "the source site's"}`;
    case "route-remove": return `Route removed · route ${op.id}`;
    case "customer": return `Customer · ${r.name || `#${r.id}`}`;
    case "truck": case "truck-clear": return `Truck · route ${op.route_id} · ${day(op.day)}`;
    case "driver": case "driver-clear": return `Driver · route ${op.route_id} · ${day(op.day)}`;
    default: return op.t;
  }
}

/** The list behind "Review": each refused change with Try again and Dismiss; "" when none. */
function opsFailedPanelHtml() {
  const failed = (opsDb && opsDb.failed) || [];
  if (!failed.length) return "";
  const when = at => new Date(at).toLocaleString([], { month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit" });
  return `<div class="ops-signin px-3 py-2" data-ops-failed-panel>
    <div class="mb-1"><strong>Not saved.</strong> The database refused ${failed.length === 1 ? "this change" : "these changes"}.
      ${failed.length === 1 ? "It stays" : "They stay"} on this phone until you try again or dismiss.</div>
    <ul class="list-unstyled mb-0">${failed.map((f, i) => `
      <li class="d-flex flex-wrap align-items-center gap-2 py-1">
        <span class="flex-grow-1">${escapeHtml(opsFailedLabel(f.op))}
          <span class="d-block small text-muted">${escapeHtml(when(f.at))} · ${escapeHtml(f.reason)}</span></span>
        <button type="button" class="btn btn-sm btn-dark py-0" data-ops-failed-retry="${i}">Try again</button>
        <button type="button" class="btn btn-sm btn-outline-dark py-0" data-ops-failed-dismiss="${i}">Dismiss</button>
      </li>`).join("")}</ul>
  </div>`;
}

/** Try a refused change again: back on the queue, sent, and the page redrawn once it goes. */
function opsRetryFailed(i) {
  if (!opsDb || !opsDb.failed[i]) return Promise.resolve();
  const [f] = opsDb.failed.splice(i, 1);
  opsWriteGen++;
  opsDb.queue.push(...opsByMe([f.op]));
  opsKeepQueue();
  opsWriteJson(OPS_FAILED_KEY, opsDb.failed);
  opsShowStatus();
  return opsFlush().then(() => { if (typeof opsRefresh === "function" && opsDb.onRemote) opsRefresh(); });
}

/** Drop a refused change for good (the panel asks first). */
function opsDismissFailed(i) {
  if (!opsDb || !opsDb.failed[i]) return;
  opsDb.failed.splice(i, 1);
  opsWriteJson(OPS_FAILED_KEY, opsDb.failed);
  opsShowStatus();
}

/** Under the banner: another person's unsent changes on this phone, and Send now; "" when none. */
function opsHeldHtml() {
  const held = (opsDb && opsDb.held) || [];
  if (!held.length) return "";
  const names = list => [...new Set(list.map(op => op.by.name || "someone else"))].join(" and ");
  const mine = held.filter(op => !opsOwnersOnly(op)), shifts = held.filter(opsOwnersOnly);
  return `<div class="ops-signin px-3 py-1" data-ops-held>
    ${mine.length ? `<div class="d-flex align-items-center gap-2 py-1"><span class="flex-grow-1"><strong>${mine.length} unsent from ${escapeHtml(names(mine))}.</strong>
      Sent when they sign in here, or now under your name.</span>
      <button type="button" class="btn btn-sm btn-dark flex-shrink-0 text-nowrap" data-ops-held-send>Send now</button></div>` : ""}
    ${shifts.length ? `<div class="py-1"><strong>${shifts.length} time clock ${shifts.length === 1 ? "change" : "changes"} from ${escapeHtml(names(shifts))}.</strong>
      Sent when they sign in here.</div>` : ""}
  </div>`;
}

/** Send now: the others' changes go out as this person's, all but their shifts. */
function opsSendHeld() {
  if (!opsDb || !opsDb.person) return Promise.resolve();
  const go = (opsDb.held || []).filter(op => !opsOwnersOnly(op));
  if (!go.length) return Promise.resolve();
  opsWriteGen++;
  opsDb.held = opsDb.held.filter(opsOwnersOnly);
  // They are older than anything waiting here, but the change being sent now keeps its place at the front.
  opsDb.queue.splice(opsDb.flushing ? 1 : 0, 0, ...opsByMe(go));
  opsKeepQueue();
  opsShowStatus();
  return opsFlush().then(() => { if (opsDb.onRemote) return opsRefresh(); });
}

/** The shared-mode banner, or null when the page is on this browser's copy. */
function opsDbBannerHtml() {
  if (!opsDb || !opsDb.person) return null;
  // One line, whatever the status says: "1 waiting to send" wrapped it to two lines for a moment
  // after every Save and the page jumped down and back (2026-12-01). The name gives way first.
  return `<div class="ops-shadow ops-shared px-3 py-1 d-flex align-items-center gap-2">
    <span class="ops-shared-line"><strong>Shared</strong><span class="ops-shared-sep">·</span><span
      class="ops-shared-name">${escapeHtml(opsDb.person.name)}</span><span class="ops-shared-sep">·</span><span
      id="ops-sync-status" class="${opsDb.queue.length || opsDb.offline
        ? "ops-sync-wait" : ""}">${escapeHtml(opsStatusText())}</span>
      <button type="button" id="ops-failed-review" class="btn btn-sm btn-warning py-0 ms-1" data-ops-failed-toggle
        ${opsDebugOn && opsDb.failed.length ? "" : "hidden"}>Review</button></span>
    <button type="button" class="btn btn-sm btn-outline-dark py-0" data-ops-password>Password</button>
    <button type="button" class="btn btn-sm btn-outline-dark py-0" data-ops-signout>Sign out</button>
  </div>${opsHeldHtml()}`;
}

/** Sign-out and change-password clicks in the green banner (signing in is site-gate.js's card). */
function opsWireSignIn(container) {
  container.addEventListener("click", async e => {
    if (!e.target.closest) return;
    const retry = e.target.closest("[data-ops-failed-retry]");
    const dismiss = e.target.closest("[data-ops-failed-dismiss]");
    if (e.target.closest("[data-ops-failed-toggle]")) {
      const open = container.querySelector("[data-ops-failed-panel]");
      if (open) open.remove();
      else container.insertAdjacentHTML("beforeend", opsFailedPanelHtml());
    } else if (e.target.closest("[data-ops-held-send]")) {
      const send = opsSendHeld();
      const row = container.querySelector("[data-ops-held]");
      if (row) row.outerHTML = opsHeldHtml();
      await send;
    } else if (retry) {
      retry.disabled = true;
      opsRetryFailed(Number(retry.dataset.opsFailedRetry));
    } else if (dismiss) {
      const f = opsDb && opsDb.failed[Number(dismiss.dataset.opsFailedDismiss)];
      if (f && window.confirm(`Drop "${opsFailedLabel(f.op)}" for good? It was never saved to the database.`)) {
        opsDismissFailed(Number(dismiss.dataset.opsFailedDismiss));
      }
    } else if (e.target.closest("[data-ops-password]")) {
      const open = container.querySelector("[data-ops-password-form]");
      if (open) { open.remove(); return; }
      container.insertAdjacentHTML("beforeend", `<form class="ops-signin px-3 py-2 d-flex flex-wrap align-items-center gap-2" data-ops-password-form>
        <input type="password" class="form-control form-control-sm w-auto" name="password" placeholder="New password"
          required minlength="8" autocomplete="new-password">
        <button class="btn btn-sm btn-dark">Save password</button>
        <span class="small" data-ops-password-msg>At least 8 characters.</span>
      </form>`);
      opsFocus(container.querySelector("[data-ops-password-form] input"));
    } else if (e.target.closest("[data-ops-signout]")) {
      if (typeof opsUploadsLeaveOk === "function" && !opsUploadsLeaveOk()) return;   // a video still going up (ops-photos.js)
      const unsent = opsDb ? (opsDb.queue || []).length : 0;
      if (unsent && !window.confirm(`${unsent} change(s) not sent yet. They stay on this phone and go when you sign in here again. Sign out?`)) return;
      await opsDbClient.auth.signOut();
      gateRemember(null);
      // Not the unsent or refused changes: each carries its person's name (opsSplitQueue).
      [OPS_CACHE_KEY, OPS_ROWS_KEY, OPS_TIME_KEY, OPS_LATE_KEY, OPS_OFFICE_PHONES_KEY].forEach(k => { try { window.localStorage.removeItem(k); } catch (err) { /* */ } });
      window.location.reload();
    }
  });
  container.addEventListener("submit", async e => {
    const form = e.target.closest && e.target.closest("[data-ops-password-form]");
    if (!form) return;
    e.preventDefault();
    form.querySelector("button").disabled = true;
    const { error } = await opsDbClient.auth.updateUser({ password: String(new FormData(form).get("password")) });
    form.querySelector("[data-ops-password-msg]").textContent = error ? `Not saved: ${error.message}` : "Password saved.";
    form.querySelector("input").value = "";
    form.querySelector("button").disabled = false;
  });
}

/** Full notes, addresses and phones for the details panels, from the database (signed-in members only). */
/*
 * One details object per page, refilled in place whenever fresh rows arrive (so My Route's
 * addresses and notes follow the database instead of staying as the page opened).
 */
const opsDetails = {};
function opsFillDetails(customers) {
  Object.keys(opsDetails).forEach(k => { delete opsDetails[k]; });
  (customers || []).forEach(c => { opsDetails[String(c.id)] = { address: c.address || "", notes: c.notes || "", phone: c.phone || "", lat: c.lat, lon: c.lon, loc: c.loc }; });
  return opsDetails;
}

async function opsDbCustomerDetails({ instant = false } = {}) {
  if (instant) {
    const kept = opsReadJson(OPS_ROWS_KEY, null);
    const uid = opsKeptUserId();
    if (opsDb && opsDb.rows) return opsDetails;
    if (uid && kept && kept.user_id === uid && kept.rows && kept.rows.customers) return opsFillDetails(kept.rows.customers);
  }
  const session = await opsDbSession;
  if (!session || !session.person) return null;
  const early = opsRowsEarly && await opsRowsEarly;   // the same read opsOpenStore uses: customers once
  const rows = opsDb && opsDb.rows ? opsDb.rows.customers : early ? early.customers : await (async () => {
    const out = [];
    for (let from = 0; ; from += 1000) {
      const { data, error } = await opsDbClient.from("customers").select("id,address,notes,phone,lat,lon,loc")
        .order("id").range(from, from + 999);
      if (error) return out;
      out.push(...data);
      if (data.length < 1000) return out;
    }
  })();
  return opsFillDetails(rows);
}
