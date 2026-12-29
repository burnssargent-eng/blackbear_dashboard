/*
 * Marks: what a driver recorded at a stop that the next driver needs to know -- Oil Left (with its
 * Tallow and Ice/Food tags) and thefts -- kept until the next pickup (Sarge, 2026-12-29).
 *
 *   notes       the open mark shows with the permanent Notes on My Route and the customer page.
 *               Drawn, never written into customers.notes: it goes by itself.
 *   Tallow/Ice  a region of every customer whose open reading has a tag, most gallons first.
 *   Theft       a region of every theft marked on the site, those with no pickup since first.
 *
 * Both regions are lists of records, not places: they are in no region config, export or total.
 * They come from the shared database (theft notes are private), so never from a published file.
 * Loaded by the Ops pages (the store) and region.html (marksLoad); the rules are only here.
 *
 * Open = no pickup on a LATER day. A code (0-3, a closing 7) is not a pickup; a pickup the same
 * day is the visit that made the mark. A later theft also ends an Oil Left reading, and a later
 * reading replaces an earlier one.
 */

const MARK_TALLOW = "Tallow/Ice";
const MARK_THEFT = "Theft";
const MARK_REGIONS = [MARK_TALLOW, MARK_THEFT];
const MARK_REGION_TEXT = {
  [MARK_TALLOW]: "Customers with tallow or ice/food left in the barrel, until their next pickup",
  [MARK_THEFT]: "Every theft marked on the site",
};

const markIsPickup = gallons => gallons > 3 && gallons !== 7;   // isCodeQty's codes (ops-common.js)
const markGal = n => Math.round(n).toLocaleString("en-US");

/** "12/5" */
function markDay(date) {
  const [, m, d] = date.split("-");
  return `${Number(m)}/${Number(d)}`;
}

/**
 * The marks, from:
 *   left     [{ customer_id, date, gallons|null, tallow, ice_food }]
 *   thefts   [{ customer_id, date, gallons, note, projected|null, capacity|null }]
 *   pickups  [{ customer_id, date, gallons }], this site's
 *   index    the projection rows by customer id: the nightly's last pickup (a shared barrel's too)
 */
function marksBuild({ left = [], thefts = [], pickups = [], index = null }) {
  const last = new Map();
  pickups.forEach(p => {
    if (markIsPickup(p.gallons) && p.date > (last.get(p.customer_id) || "")) last.set(p.customer_id, p.date);
  });
  const pickedAfter = (id, date) => (last.get(id) || "") > date
    || (((index && index.get(id)) || {}).last_pickup || "") > date;
  const latest = list => {
    const out = new Map();
    list.forEach(e => { const was = out.get(e.customer_id); if (!was || e.date > was.date) out.set(e.customer_id, e); });
    return out;
  };
  const lastTheft = latest(thefts);
  const openLeft = new Map();
  latest(left).forEach((e, id) => {
    const t = lastTheft.get(id);
    if (!(e.gallons > 0 || e.tallow || e.ice_food)) return;
    if (pickedAfter(id, e.date) || (t && t.date > e.date)) return;
    openLeft.set(id, e);
  });
  const openTheft = new Map();
  lastTheft.forEach((e, id) => { if (!pickedAfter(id, e.date)) openTheft.set(id, e); });
  return { openLeft, openTheft, lastTheft, thefts };
}

/** "Oil left: 25 gal · Ice/Food", "Oil left · Tallow" */
function markLeftText(e) {
  return `Oil left${e.gallons == null ? "" : `: ${markGal(e.gallons)} gal`}${markTags(e) ? ` · ${markTags(e)}` : ""}`;
}

/** "Tallow · Ice/Food", "" for none. */
function markTags(e) {
  return [e.tallow ? "Tallow" : "", e.ice_food ? "Ice/Food" : ""].filter(Boolean).join(" · ");
}

/** What was collected at a theft: "25 gal", "empty" for a code. */
function markCollected(e) {
  return e.gallons <= 3 ? "empty" : `${markGal(e.gallons)} gal`;
}

/**
 * Gallons stolen: the projection frozen when it was marked, within the barrel, less what was
 * collected. Null when none was frozen: a full barrel would only be a guess.
 */
function markStolen(e) {
  if (e.projected === null || e.projected === undefined) return null;
  const held = e.capacity ? Math.min(Number(e.projected), e.capacity) : Number(e.projected);
  return Math.max(0, Math.round(held - (e.gallons <= 3 ? 0 : e.gallons)));
}

/** An estimate shows only where projected gallons do (OPS_VIEWS: Sarge, Jim and Erin). */
function marksShowEstimates() {
  if (typeof opsShowProjections === "function") return opsShowProjections();
  return typeof gateViewRole === "function" && ["admin", "office"].includes(gateViewRole());
}

/** A customer's open marks for the Notes, "" for none; `before` leaves out that day's (shown on the stop already). */
function marksNotesHtml(marks, id, before = null) {
  const shows = e => e && (!before || e.date < before);
  const left = marks.openLeft.get(id), theft = marks.openTheft.get(id);
  return (shows(theft) ? `<div class="ops-theft-note">${markDay(theft.date)} · Theft · ${markCollected(theft)}${
      theft.note ? ` · ${escapeHtml(theft.note)}` : ""}</div>` : "")
    + (shows(left) ? `<div class="ops-left-note">${markDay(left.date)} · ${markLeftText(left)}</div>` : "");
}

const markByDate = (a, b) => b.date.localeCompare(a.date) || a.customer_id - b.customer_id;

/** The Tallow/Ice region: { rows, gallons, tallow, ice, blank }. A reading with both tags is in both parts, once in the total. */
function marksTallow(marks) {
  const rows = [...marks.openLeft.values()].filter(e => e.tallow || e.ice_food)
    .sort((a, b) => (b.gallons ?? -1) - (a.gallons ?? -1) || markByDate(a, b));
  const sum = list => list.reduce((n, e) => n + (e.gallons || 0), 0);
  return { rows, gallons: sum(rows), tallow: sum(rows.filter(e => e.tallow)), ice: sum(rows.filter(e => e.ice_food)),
    blank: rows.filter(e => e.gallons == null).length };
}

/** The Theft region: { open, past, count, stolen, unknown }; open and past newest first, one row per theft. */
function marksTheft(marks) {
  const all = marks.thefts.slice().sort(markByDate);
  const isOpen = e => marks.openTheft.get(e.customer_id) === e;
  const known = all.map(markStolen).filter(n => n !== null);
  return { open: all.filter(isOpen), past: all.filter(e => !isOpen(e)), count: all.length,
    stolen: known.reduce((a, b) => a + b, 0), unknown: all.length - known.length };
}

const markPlural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** A region's totals on one line (a phone's width), as text; the list below says how many customers. */
function marksSummary(marks, region) {
  if (region === MARK_TALLOW) {
    const t = marksTallow(marks);
    return [`${markGal(t.gallons)} gal left`, `Tallow ${markGal(t.tallow)}`, `Ice/Food ${markGal(t.ice)}`, t.blank ? `${t.blank} not measured` : ""].filter(Boolean).join(" · ");
  }
  const t = marksTheft(marks);
  return [marksShowEstimates() ? `~${markGal(t.stolen)} gal stolen` : "", markPlural(t.count, "theft"),
    marksShowEstimates() && t.unknown ? `${t.unknown} with no estimate` : ""].filter(Boolean).join(" · ");
}

/** Database rows as marksBuild's records. */
function marksFromRows({ left = [], thefts = [] }) {
  return {
    left: left.map(r => ({ customer_id: r.customer_id, date: r.checked_on, gallons: r.gallons_left,
      tallow: !!r.tallow, ice_food: !!r.ice_food })),
    thefts: thefts.map(r => ({ customer_id: r.customer_id, date: r.found_on, gallons: r.collected, note: r.theft_note || "",
      projected: r.projected_gal, capacity: r.capacity })),
  };
}

const MARK_LEFT_COLS = "customer_id,checked_on,gallons_left,tallow,ice_food";
const MARK_THEFT_COLS = "customer_id,found_on,collected,theft_note,projected_gal,capacity";

/** Every row of a query, a thousand at a time. */
async function marksAll(query) {
  const out = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await query().range(from, from + 999);
    if (error) throw new Error(error.message);
    out.push(...data);
    if (data.length < 1000) return out;
  }
}

/** For a dashboard page: the marks and their customers' names and towns, straight from the database. */
async function marksLoad(client, index) {
  const [left, thefts] = await Promise.all([
    marksAll(() => client.from("oil_left").select(MARK_LEFT_COLS).order("id")),
    marksAll(() => client.from("theft_log").select(MARK_THEFT_COLS).order("id")),
  ]);
  const ids = [...new Set([...left, ...thefts].map(r => r.customer_id))];
  if (!ids.length) return { marks: marksBuild({}), customers: new Map() };
  const since = [...left.map(r => r.checked_on), ...thefts.map(r => r.found_on)].sort()[0];
  const [pickups, customers] = await Promise.all([
    marksAll(() => client.from("collections").select("customer_id,picked_on,gallons").eq("source", "site")
      .in("customer_id", ids).gte("picked_on", since).order("id")),
    marksAll(() => client.from("customers").select("id,name,city,site_name,site_town").in("id", ids).order("id")),
  ]);
  return {
    marks: marksBuild({ ...marksFromRows({ left, thefts }), index,
      pickups: pickups.map(p => ({ customer_id: p.customer_id, date: p.picked_on, gallons: p.gallons })) }),
    customers: new Map(customers.map(c => [c.id, c])),
  };
}
