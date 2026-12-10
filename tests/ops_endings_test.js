// ops-endings.js: the "Why is it inactive?" picker (Sarge, 2026-12-10).
// Its reasons match the database's and the registry's, what each one asks for,
// what blocks Save, typed values, and that the note is never exported.
//   node tests/ops_endings_test.js
const fs = require("fs");
const path = require("path");
process.chdir(path.join(__dirname, ".."));

const escapeHtml = s => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const src = fs.readFileSync("ops-endings.js", "utf8");
const E = new Function("escapeHtml", "todayIso", "opsDb", "opsDirectWrite", src +
  "\nreturn { OPS_ENDINGS, opsEndingState, opsEndingProblem, opsEndingPickerHtml, opsEndingClick, opsEndingInput," +
  " opsEndingText, opsEndingOf, setEndings: m => { opsEndings = m; } };")(
  escapeHtml, () => "2026-12-10",
  { rows: { customers: [{ id: 5, name: "Old Diner" }, { id: 9, name: "New Bistro", site_name: "New Bistro & Bar" }] } },
  f => f());

let fails = 0;
const ok = (c, m) => { if (!c) { fails++; console.log("  FAIL " + m); } else console.log("  ok   " + m); };

const keys = E.OPS_ENDINGS.map(e => e.key).filter(Boolean);
const schema = fs.readFileSync("db/schema.sql", "utf8").match(/customers_end_reason_check\s+check \(end_reason in \(([^)]*)\)/);
ok(schema && JSON.stringify(schema[1].match(/'([a-z_]+)'/g).map(s => s.slice(1, -1))) === JSON.stringify(keys),
  "the picker's reasons are the database's, in order");
const eras = fs.readFileSync("customer_eras.py", "utf8").match(/END_REASONS = \(([^)]*)\)/)[1];
ok(keys.every(k => eras.includes(`"${k}"`)), "every reason is one customer_eras.py knows");
const sync = fs.readFileSync("supabase_sync.py", "utf8");
ok(/select=id,end_reason,end_detail,end_next,end_set_on,replaced_by"/.test(sync) && !/get\("end_note"\)|\["end_note"\]|end_note,/.test(sync),
  "the nightly reads every field but the private note");

const st = E.opsEndingState(null);
ok(E.opsEndingProblem(st) === "Pick why it is inactive.", "nothing picked: Save says why");
let html = E.opsEndingPickerHtml(st, 5);
ok((html.match(/data-end-reason=/g) || []).length === E.OPS_ENDINGS.length && !/end-note/.test(html),
  "every reason as a button; the note waits for a pick");

const click = sel => ({ closest: q => (q === "[data-end-reason]" && sel.reason !== undefined) ? { dataset: { endReason: sel.reason } }
  : (q === "[data-end-chip]" && sel.chip) ? { dataset: { endChip: sel.chip } } : null });
ok(E.opsEndingClick(st, click({ reason: "lost" })) && st.reason === "lost", "a tap picks a reason");
html = E.opsEndingPickerHtml(st, 5);
ok(/Lost to/.test(html) && /Buffalo Biodiesel/.test(html) && /id="end-note"/.test(html), "Lost asks who, and offers the note");
ok(E.opsEndingInput(st, { dataset: { endDetail: "" }, value: "Baker" }) && st.detail === "Baker", "the competitor is kept");
ok(E.opsEndingProblem(st) === "", "Lost is complete without a competitor too");
ok(E.opsEndingText({ end_reason: "lost", end_detail: "Baker" }) === "Lost to Baker", "its text: Lost to Baker");

E.opsEndingClick(st, click({ reason: "dropped" }));
ok(st.detail === "", "a new reason clears the old one's detail");
html = E.opsEndingPickerHtml(st, 5);
ok(/data-end-chip="Theft"/.test(html) && /data-end-chip="Animals"/.test(html), "Dropped asks why, as chips");
E.opsEndingClick(st, click({ chip: "Theft" }));
ok(st.detail === "Theft", "a chip picks the reason");
E.opsEndingClick(st, click({ chip: "Theft" }));
ok(st.detail === "", "a second tap un-picks it");

E.opsEndingClick(st, click({ reason: "changed_hands" }));
ok(/Pick the new owner/.test(E.opsEndingProblem(st)), "Changed hands needs the new owner's account");
html = E.opsEndingPickerHtml(st, 5);
ok(/New Bistro &amp; Bar #9/.test(html) && !/Old Diner #5/.test(html) && /Taking over from/.test(html),
  "the successor list leaves this account out, names the site's name, and points at Taking over from");
E.opsEndingInput(st, { dataset: { endNext: "" }, value: "New Bistro & Bar #9" });
ok(st.next === 9 && E.opsEndingProblem(st) === "", "a picked account is its id");
E.opsEndingInput(st, { dataset: { endNext: "" }, value: "New Bis" });
ok(st.next === null, "half-typed is no account");
E.opsEndingClick(st, click({ reason: "moved" }));
ok(E.opsEndingProblem(st) === "", "Moved can be to a place we do not serve");
E.opsEndingClick(st, click({ reason: "" }));
ok(st.reason === "" && E.opsEndingProblem(st) === "", "Don't know is an answer");
E.opsEndingClick(st, click({ reason: "" }));
ok(st.reason === null, "a second tap on the picked reason un-picks it");

E.setEndings(new Map([[5, { end_reason: "closed", end_set_on: "2026-11-01" }]]));
ok(E.opsEndingOf(5, "2026-10-20").end_reason === "closed", "an ending stands before a later pickup");
ok(E.opsEndingOf(5, "2026-11-20") === null, "a real pickup after it voids it");

console.log(fails ? `\n${fails} FAILED` : "\nALL CHECKS PASSED");
process.exit(fails ? 1 : 0);
