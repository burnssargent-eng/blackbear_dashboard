// The time clock's sums (ops-time.js), run as shipped; its queue changes (ops-db.js) against the
// fake database; and the database rules it depends on (db/schema.sql).
process.env.TZ = "America/New_York";
process.chdir(require("path").join(__dirname, ".."));
const fs = require("fs");

let fails = 0;
const ok = (cond, msg) => { if (!cond) { fails++; console.log("  FAIL " + msg); } else console.log("  ok   " + msg); };
const names = ["timeFloor", "timeDay", "timeAddDays", "timeWeekOf", "timeText", "timeDayText", "timeSpan", "timeHours", "timeStartFor",
  "timeStopFor", "timeWorked", "timeProblem", "timePeriodRows", "timePeriodOf", "timePeriodText", "timeOpen", "timeOverlaps", "timeCsv", "timeToRoll", "timeFromRoll", "timeCentre"];
const t = new Function(`${fs.readFileSync("ops-time.js", "utf8")}\nreturn { ${names.join(", ")} };`)();
const at = (d, h, m = 0, s = 0) => new Date(2026, 11, d, h, m, s);   // December 2026
const same = (a, b) => +a === +b;
const shift = (id, start, stop, more = {}) => ({ client_id: id, user_id: "u1", start_at: start.toISOString(),
  stop_at: stop ? stop.toISOString() : null, note: null, removed_at: null, ...more });

// Rollers: every minute of the day survives the trip through hour / minute / AM-PM.
let bad = 0;
for (let h = 0; h < 24; h++) for (let m = 0; m < 60; m++) { const x = t.timeFromRoll(t.timeToRoll({ h, m })); if (x.h !== h || x.m !== m) bad++; }
ok(!bad, "every time of day comes back from the rollers unchanged");
ok(t.timeText({ h: 0, m: 5 }) === "12:05 AM" && t.timeText({ h: 12, m: 0 }) === "12:00 PM", "midnight and noon read 12 AM and 12 PM");

// The form opens mid-screen; one taller than the screen shows its top; never above the page.
ok(t.timeCentre(1000, 400, 700) === 850 && t.timeCentre(1000, 900, 700) === 992 && t.timeCentre(100, 400, 700) === 0, "the form is centred, or its top lined up");
{
  const page = fs.readFileSync("ops-time.html", "utf8");
  ok((page.match(/centreEdit\(\)/g) || []).length === 2 && /render\(\);\n  centreEdit\(\);\n\}/.test(page), "the page moves to the form only as it opens, never on a redraw");
}

// Picked times carry no date.
const noon = at(29, 12);
ok(same(t.timeStartFor({ h: 7, m: 30 }, noon), at(29, 7, 30)), "a start earlier today is today");
ok(same(t.timeStartFor({ h: 8, m: 0 }, at(29, 7, 50)), at(29, 8)), "punching in ten minutes early stays today");
ok(t.timeStartFor({ h: 16, m: 30 }, noon) === null, "4:30 PM picked at noon is refused, not yesterday");
ok(same(t.timeStartFor({ h: 23, m: 50 }, at(29, 0, 10)), at(28, 23, 50)), "11:50 PM picked just after midnight is yesterday");
ok(same(t.timeStopFor(at(28, 22), { h: 6, m: 0 }), at(29, 6)), "a night shift stops the next day");
ok(same(t.timeStopFor(at(28, 8), { h: 16, m: 0 }), at(28, 16)), "a forgotten punch out lands on the shift's own day");
ok(same(t.timeStopFor(at(28, 8), { h: 8, m: 0 }), at(28, 8)), "a stop equal to the start is not a 24-hour shift");

// Hours.
const e = shift("a", at(28, 7, 42), at(28, 15, 25));
ok(t.timeWorked(e, noon) === 463 && t.timeSpan(463) === "7 h 43 min" && t.timeHours(463) === "7.72", "7:42 to 3:25 is 7 h 43 min, 7.72");
ok(t.timeWorked(shift("b", at(29, 9), null), at(29, 12, 0, 59)) === 180, "an open shift counts to this minute");
ok(t.timeWorked(shift("c", new Date(2026, 9, 31, 22), new Date(2026, 10, 1, 6)), noon) === 540, "the night the clocks go back is an hour longer");
ok(t.timeProblem(at(29, 9), at(29, 14), noon) !== "" && t.timeProblem(at(29, 9), at(29, 11), noon) === "", "a stop hours ahead is refused");

// Weeks run Monday to Sunday, by the day a shift started.
ok(t.timeWeekOf("2026-12-29") === "2026-12-28" && t.timeWeekOf("2026-12-28") === "2026-12-28" && t.timeWeekOf("2026-12-27") === "2026-12-21", "weeks start on Monday; Sunday ends one");
const rows = [shift("sat", at(26, 22), at(27, 2)), shift("sun", at(27, 8), at(27, 9)), shift("gone", at(28, 8), at(28, 9), { removed_at: "x" }),
  shift("other", at(28, 8), at(28, 9), { user_id: "u2" })];
ok(t.timePeriodRows(rows, "u1", "week", "2026-12-21").map(r => r.client_id).join() === "sat,sun" && !t.timePeriodRows(rows, "u1", "week", "2026-12-28").length,
  "a week holds that person's kept shifts that started in it");
const nye = [shift("dec", at(31, 22), new Date(2027, 0, 1, 2)), shift("jan", new Date(2027, 0, 1, 8), new Date(2027, 0, 1, 9))];
ok(t.timePeriodRows(nye, "u1", "month", "2026-12-01").map(r => r.client_id).join() === "dec" && t.timePeriodOf("month", "2026-12-31", 1) === "2027-01-01" &&
  t.timePeriodOf("month", "2027-01-31", -1) === "2026-12-01", "a month runs from the 1st to its last day, a shift on the day it started");
ok(t.timePeriodText("week", "2026-12-28") === "Mon 12/28 – Sun 1/3" && t.timePeriodText("month", "2026-12-01") === "December 2026", "periods are named");
ok(t.timeOpen([shift("x", at(28, 8), null), shift("y", at(29, 8), null)], "u1").client_id === "y" && t.timeOpen(rows, "u1") === null, "the open shift is the latest with no stop");
const o = t.timeOverlaps([shift("1", at(28, 8), at(28, 12)), shift("2", at(28, 11), at(28, 13)), shift("3", at(28, 13), at(28, 14))], noon);
ok(o.has("1") && o.has("2") && !o.has("3"), "overlapping shifts are flagged; back-to-back ones are not");

const csv = t.timeCsv([{ ...e, note: '=1+1, "hi"' }, shift("b", at(29, 9), null)], () => "Pat", noon).split("\r\n");
ok(csv.slice(0, 4).join("|") === "Name,Total hours|Pat,7.72||Name,Date,Start,Stop,Hours,Note", "the download starts with each person's total");
ok(csv[4] === `Pat,2026-12-28,7:42 AM,3:25 PM,7.72,"'=1+1, ""hi"""`, "the download quotes a note and never lets it run as a formula");
ok(csv[5] === "Pat,2026-12-29,9:00 AM,,,", "an open shift downloads with no hours");

// The green dot reads the key the page keeps, on both kinds of page.
const timeKey = fs.readFileSync("ops-db.js", "utf8").match(/const OPS_TIME_KEY = "([^"]+)"/)[1];
["ops-common.js", "dash-search.js"].forEach(f => { const s = fs.readFileSync(f, "utf8");
  ok(s.includes(`getItem("${timeKey}")`) && s.includes('toggle("ops-on-clock"'), `${f} marks the Clock tab from the kept shifts`); });

// Database rules: hours are private, shifts are never deleted, changes are logged.
const sql = fs.readFileSync("db/schema.sql", "utf8");
ok(/alter table public\.time_entries enable row level security/.test(sql), "time_entries has row level security");
const policies = sql.match(/create policy "own hours, or the office[^;]+;/g) || [];
ok(policies.length === 3 && policies.every(p => /user_id = \(select auth\.uid\(\)\) or \(select public\.(is_office|sees_hours)\(\)\)/.test(p) && /is_member\(\)/.test(p)) &&
  policies.filter(p => /sees_hours/.test(p)).length === 1 && /for select/.test(policies.find(p => /sees_hours/.test(p))),
  "a person's own hours, or the office; SJ (sees_hours) reads the rest but cannot change them");
ok(!/grant[^;]*delete[^;]*time_entries/i.test(sql) && /revoke all on public\.time_entries from anon, authenticated/.test(sql), "nobody can delete a shift through the site");
ok(/'routes', 'time_entries'\] loop[^$]*log_activity/.test(sql), "changes to shifts go to activity_log");

// Sent as the queue sends them, against the fake database.
(async () => {
  const { fakeSupabase } = require("./lib/fake_supabase.js");
  const db = fakeSupabase({ time_entries: [] });
  const src = fs.readFileSync("ops-db.js", "utf8");
  const from = src.indexOf("async function opsSend("), send = new Function("opsDb", "OPS_SEND_MS", "opsLog",
    `${src.slice(from, src.indexOf("\n}\n", from) + 3)}\nreturn opsSend;`)({ client: db.client }, 1000, () => {});
  const row = { client_id: "s1", user_id: "u1", start_at: at(29, 8).toISOString(), stop_at: null, note: null };
  ok(await send({ t: "time-new", row }) === "ok" && await send({ t: "time-new", row }) === "ok" && db.tables.time_entries.length === 1,
    "a punch in sent twice lands once");
  db.tables.time_entries[0].start_at = at(29, 7).toISOString();   // the office corrects the start
  await send({ t: "time-edit", client_id: "s1", values: { stop_at: at(29, 11).toISOString() } });
  ok(db.tables.time_entries[0].start_at === at(29, 7).toISOString() && db.tables.time_entries[0].stop_at, "a punch out keeps the office's corrected start");
  ok(await send({ t: "time-edit", client_id: "nope", values: { note: "x" } }) === "failed", "an edit that reached no shift is set aside for Review");
  console.log(fails ? `\n${fails} FAILURE(S)` : "\nALL CHECKS PASSED");
  process.exit(fails ? 1 : 0);
})();
