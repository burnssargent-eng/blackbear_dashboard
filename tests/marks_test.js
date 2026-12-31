// Marks (marks.js): Oil Left and thefts in the Notes until the next pickup, and the Tallow/Ice and
// Theft regions on Assign Routes and the dashboard's Regions page. Every rule is checked on the
// shipped functions; the pages are checked for using them.

process.chdir(require("path").join(__dirname, ".."));
const fs = require("fs");
const read = f => fs.readFileSync(f, "utf8");

let fails = 0;
const ok = (cond, msg) => {
  if (!cond) { fails++; console.log("  FAIL " + msg); } else console.log("  ok   " + msg);
};

const names = `marksBuild, marksNotesHtml, marksTallow, marksTheft, marksSummary, markStolen, markIsPickup, marksReplaceHtml, marksLoad, marksFromRows`;
const load = role => new Function("window", "gateViewRole", read("dashboard-utils.js") + "\n" + read("marks.js") + `\nreturn { ${names} };`)({}, () => role);
const m = load("office");
const L = (customer_id, date, gallons, tags = {}) => ({ customer_id, date, gallons, ...tags });
const T = (customer_id, date, gallons, projected = null, note = "", capacity = 100) => ({ customer_id, date, gallons, projected, note, capacity });
const left = (list, more = {}) => m.marksBuild({ left: list, ...more }).openLeft;

// ── Until the next pickup ──
const r = [L(1, "2026-12-05", 25, { ice_food: true })];
ok(left(r).has(1), "a reading is open with no pickup since");
ok(left(r, { pickups: [L(1, "2026-12-05", 40)] }).has(1), "the same day's pickup does not end it");
ok(!left(r, { pickups: [L(1, "2026-12-06", 40)] }).has(1), "a later pickup ends it");
[0, 1, 2, 3, 7].forEach(q => ok(left(r, { pickups: [L(1, "2026-12-06", q)] }).has(1), `a later ${q} (a code) does not end it`));
ok(left(r, { pickups: [L(1, "2026-12-06", 4)] }).size === 0, "4 is a pickup");
ok(!left(r, { index: new Map([[1, { last_pickup: "2026-12-08" }]]) }).has(1), "the nightly's last pickup ends it");
ok(left(r, { index: new Map([[1, { last_pickup: "2026-12-05" }]]) }).has(1), "the nightly's own same-day pickup does not");
ok(!left(r, { thefts: [T(1, "2026-12-07", 0)] }).has(1), "a later theft ends an Oil Left reading");
ok(left(r.concat(L(1, "2026-12-09", 10))).get(1).gallons === 10, "a later reading replaces an earlier one");
ok(!left(r.concat(L(1, "2026-12-09", 0))).has(1), "a later reading of 0 clears it");
ok(left([L(1, "2026-12-05", null, { tallow: true })]).has(1), "a tag with no gallons counts");
ok(!m.marksBuild({ thefts: [T(1, "2026-12-01", 0)], pickups: [L(1, "2026-12-02", 50)] }).openTheft.has(1), "a pickup ends a theft too");

// ── The Notes line ──
const both = m.marksBuild({ left: [L(1, "2026-12-05", 1025, { tallow: true, ice_food: true }), L(3, "2026-12-29", 5)],
  thefts: [T(2, "2026-12-04", 25, 40, "lock <cut>")] });
ok(m.marksNotesHtml(both, 1).includes("12/5 · Oil left: 1,025 gal · Tallow · Ice/Food"), "the Oil Left line: day, gallons, tags");
ok(m.marksNotesHtml(both, 2).includes("12/4 · Theft · 25 gal · lock &lt;cut&gt;"), "the theft line: day, collected, its note, escaped");
ok(m.marksNotesHtml(both, 9) === "", "nothing for a customer with no mark");
ok(m.marksNotesHtml(both, 3, "2026-12-29") === "" && m.marksNotesHtml(both, 3) !== "", "today's is left out where the stop shows it already");
ok(!/~|40/.test(m.marksNotesHtml(both, 2)), "no estimate in the Notes");

// ── My Route: every stop shows its notes, open or not (2026-12-30) ──
{
  const src = fs.readFileSync("ops-myroute.html", "utf8");
  const fn = src.match(/function notesPhotosHtml[\s\S]*?\n}\n/)[0];
  const run = (today, d, showing) => new Function("photosReady", "opsPhotosFor", "todayNoteFor", "todayLabel", "marksNotesHtml", "marksNow",
    "todayIso", "escapeHtml", "notesHtml", "opsPhotoStripHtml", `${fn}; return notesPhotosHtml;`)(true, () => [1], () => today, () => "Today", () => "[mark]",
    {}, () => "", x => x, (id, x) => x, () => "[photos]")(1, d, showing);
  const closed = run("gate shut", { notes: "round back" }, false);
  ok(["gate shut", "[mark]", "round back"].every(t => closed.includes(t)) && !closed.includes("[photos]"), "a closed stop: today's note, marks, note, no photos");
  ok(run("", {}, true).includes("[photos]"), "an open stop keeps its photos");
  ok(run("", { notes: " one \n\n two " }, false).includes(">one\ntwo<"), "a note keeps its own lines, without blank ones");
  ok(!run("", { notes: " \n " }, false).includes("ops-note-lines"), "a note of only spaces draws no note");
  ok((src.match(/opsMarks\(/g) || []).length === 1, "the marks are worked out once per draw, not once per stop");
  ok(/onRemote: s => \{[^}]*keepPlace\(render\)/.test(src) && !/opsRedraw\(render\), 50/.test(src), "a redraw nobody asked for keeps the page's place");
  ok(src.includes("!showing ? notesPhotosHtml(id, d, false)"), "the closed stop draws them");
  ok(src.includes(".ops-auto-notes:not(.ops-notes-closed)") && closed.includes("ops-notes-closed"), "a tap on a closed stop's notes opens the stop");
}

// ── Tallow/Ice ──
const ti = m.marksBuild({ left: [L(1, "2026-12-01", 10, { tallow: true }), L(2, "2026-12-02", 40, { ice_food: true }),
  L(3, "2026-12-03", 20, { tallow: true, ice_food: true }), L(4, "2026-12-04", null, { tallow: true }), L(5, "2026-12-05", 90)] });
const t = m.marksTallow(ti);
ok(JSON.stringify(t.rows.map(e => e.customer_id)) === "[2,3,1,4]", "most gallons first, no gallons last, an untagged reading left out");
ok(t.gallons === 70 && t.tallow === 30 && t.ice === 60 && t.blank === 1, "a reading with both tags is in each part and once in the total");
ok(m.marksSummary(ti, "Tallow/Ice") === "70 gal left · Tallow 30 · Ice/Food 60 · 1 not measured", "its totals line");

// ── Theft ──
const th = m.marksBuild({ thefts: [T(1, "2026-11-18", 0, "107", "", 170), T(2, "2026-12-29", 25, "40"), T(3, "2026-10-21", 1),
  T(4, "2026-11-06", 1, "237", "", 150), T(4, "2026-10-30", 0, "10")], pickups: [L(3, "2026-12-17", 60), L(4, "2026-12-16", 60)] });
const s = m.marksTheft(th);
ok(JSON.stringify(s.open.map(e => e.customer_id)) === "[2,1]", "thefts with no pickup since first, newest first");
ok(JSON.stringify(s.past.map(e => e.date)) === '["2026-11-06","2026-10-30","2026-10-21"]', "then the past ones, every theft on its own");
ok(m.markStolen(T(1, "x", 0, "107", "", 170)) === 107 && m.markStolen(T(1, "x", 25, "40")) === 15, "stolen = projected less collected");
ok(m.markStolen(T(1, "x", 1, "237", "", 150)) === 150, "never more than the barrel; an empty code collected nothing");
ok(m.markStolen(T(1, "x", 60, "40")) === 0, "never below 0");
ok(m.markStolen(T(1, "x", 0, null, "", 300)) === null && s.unknown === 1, "no projection: no estimate, not a full barrel");
ok(s.stolen === 282, "the total adds the known estimates only");
ok(m.marksSummary(th, "Theft") === "~282 gal stolen · 5 thefts · 1 with no estimate", "its totals line");
["manager", "driver", null].forEach(role => ok(!/~|estimate/.test(load(role).marksSummary(th, "Theft")), `no estimate for ${role || "an unknown role"}`));

// ── Swap tote ──
const sw = m.marksBuild({ replaces: [{ customer_id: 2, date: "2026-12-20", note: "" }, { customer_id: 1, date: "2026-12-05", note: "cracked <lid>" },
  { customer_id: 2, date: "2026-12-22", note: "again" }], pickups: [L(1, "2026-12-28", 60)] });
ok(JSON.stringify([...sw.openSwap.keys()]) === "[1,2]", "barrels to replace, longest waiting first, one line per customer; a pickup does not end one");
ok(m.marksSummary(sw, "Swap tote") === "2 barrels to replace", "its totals line");
ok(m.marksReplaceHtml(sw, 1).includes("12/5 · Replace barrel · cracked &lt;lid&gt;") && m.marksReplaceHtml(sw, 9) === "", "the customer page's line, escaped");
ok(m.marksNotesHtml(sw, 1) === "", "not in My Route's Notes: the stop says it");

// ── The dashboard page draws them ──
{
  const html = read("region.html");
  const script = html.slice(html.indexOf("<script>\n/*") + 8, html.lastIndexOf("</script>")).replace(/\n\s*init\(\);\s*$/, "\n");
  const page = role => new Function("window", "document", "gateViewRole", read("dashboard-utils.js") + "\n" + read("marks.js") + "\n" + script
    + "\nreturn marksHtml;")({}, {}, () => role);
  const who = id => ({ name: `Cust <${id}>`, town: "Barre" });
  const tallow = page("office")(ti, "Tallow/Ice", who);
  ok((tallow.match(/<tr>/g) || []).length === 5 && tallow.includes("Cust &lt;2&gt;") && !/undefined|NaN/.test(tallow), "Tallow/Ice table: a heading and four customers");
  const theft = page("office")(th, "Theft", who);
  ok(/Est\. Stolen/.test(theft) && theft.includes("~107") && !/undefined|NaN/.test(theft), "Theft tables with the estimate for the office");
  ok(!/Stolen|~/.test(page("manager")(th, "Theft", who)), "and without it for SJ");
  ok(/No thefts marked/.test(page("office")(m.marksBuild({}), "Theft", who)), "an empty region says so");
  const swap = page("driver")(sw, "Swap tote", who);
  ok((swap.match(/<tr>/g) || []).length === 3 && swap.includes("cracked &lt;lid&gt;") && !/undefined|NaN/.test(swap), "Swap tote table: a heading and two customers");
}

// ── Loaded from the database ──
(async () => {
  const asked = [];
  const tables = {
    oil_left: [{ customer_id: 1, checked_on: "2026-10-30", gallons_left: 100, tallow: true, ice_food: false }],
    theft_log: [{ customer_id: 2, found_on: "2026-11-18", collected: 0, theft_note: null, projected_gal: "39", capacity: 100 }],
    route_tasks: [{ customer_id: 1, day: "2026-12-29", note: null }],
    collections: [{ customer_id: 2, picked_on: "2026-12-14", gallons: 55 }],
    customers: [{ id: 1, name: "A", city: "Barre" }, { id: 2, name: "B", city: "Stowe" }],
  };
  const client = { from: table => { asked.push(table);
    const q = { select: () => q, order: () => q, eq: () => q, is: () => q, in: () => q, gte: () => q, range: async () => ({ data: tables[table], error: null }) };
    return q; } };
  const got = await m.marksLoad(client, new Map());
  ok(got.marks.openLeft.get(1).gallons === 100 && !got.marks.openTheft.has(2) && got.customers.get(2).name === "B",
    "marksLoad: readings, thefts, later pickups and names");
  ok(got.marks.openSwap.get(1).date === "2026-12-29", "marksLoad: the barrels to replace");
  ok(!/insert\(|update\(|upsert\(|delete\(/.test(read("marks.js")), "marks.js only reads");

  // ── Every page that uses the marks loads the file, before ops-db.js ──
  ["ops-assign.html", "ops-customer.html", "ops-myroute.html"].forEach(f => {
    const h = read(f);
    ok(h.indexOf('src="marks.js') > 0 && h.indexOf('src="marks.js') < h.indexOf('src="ops-db.js'), `${f} loads marks.js before ops-db.js`);
  });
  const db = read("ops-db.js");
  ok(/marks: \{ left: markLeft, thefts: markThefts \}/.test(db) && /rows\.marks\) === JSON\.stringify/.test(db),
    "the Ops pages load marks of any age, and a change on another phone redraws");

  console.log(fails ? `\n${fails} CHECK(S) FAILED` : "\nALL CHECKS PASSED");
  process.exit(fails ? 1 : 0);
})();
