// ops-endings.js: the "Why is it inactive?" picker (Sarge, 2026-12-10).
// Its reasons match the database's and the registry's, what each one asks for,
// what blocks Save, typed values, and that the note is never exported.
//   node tests/ops_endings_test.js
const fs = require("fs");
const path = require("path");
process.chdir(path.join(__dirname, ".."));

const escapeHtml = s => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const src = fs.readFileSync("ops-endings.js", "utf8");
const search = fs.readFileSync("ops-search.js", "utf8");
const pick = names => search.slice(search.indexOf(`function ${names}(`)).split(/\n}\n/)[0] + "\n}\n";
const helpers = ["opsNorm", "opsOneEdit", "opsNearWord", "opsMatchTier", "opsSearchMark", "opsShortDate"].map(pick).join("\n");
const E = new Function("escapeHtml", "todayIso", "opsDb", "opsDirectWrite", helpers + src +
  "\nopsEndingCandidates = () => [{ id: 5, name: 'Old Diner', town: 'Barre', active: false, last: '2024-03-01' }," +
  " { id: 9, name: 'New Bistro & Bar', town: 'Barre', active: true }, { id: 11, name: 'Bistro Nine', town: 'Stowe', active: true }];" +
  "\nreturn { OPS_ENDINGS, opsEndingState, opsEndingProblem, opsEndingPickerHtml, opsEndingClick, opsEndingInput," +
  " opsEndingText, opsEndingOf, opsEndingHits, setEndings: m => { opsEndings = m; } };")(
  escapeHtml, () => "2026-12-10", {}, f => f());

let fails = 0;
const ok = (c, m) => { if (!c) { fails++; console.log("  FAIL " + m); } else console.log("  ok   " + m); };

const keys = E.OPS_ENDINGS.map(e => e.key).filter(Boolean);
const schema = fs.readFileSync("db/schema.sql", "utf8").match(/customers_end_reason_check\s+check \(end_reason in \(([^)]*)\)/);
ok(schema && JSON.stringify(schema[1].match(/'([a-z_]+)'/g).map(s => s.slice(1, -1))) === JSON.stringify(keys),
  "the picker's reasons are the database's, in order");
const eras = fs.readFileSync("customer_eras.py", "utf8").match(/END_REASONS = \(([^)]*)\)/)[1];
ok(keys.every(k => k === "other" ? !eras.includes('"other"') : eras.includes(`"${k}"`)),
  "every reason is one customer_eras.py knows, but Other: that stays unclassified");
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
ok(/data-end-chip="Theft"/.test(html) && /data-end-chip="Animals"/.test(html) && !/Slow pay/.test(html), "Dropped asks why, as chips (no Slow pay)");
E.opsEndingClick(st, click({ chip: "Theft" }));
ok(st.detail === "Theft", "a chip picks the reason");
E.opsEndingClick(st, click({ chip: "Theft" }));
ok(st.detail === "", "a second tap un-picks it");

E.opsEndingClick(st, click({ reason: "changed_hands" }));
ok(E.opsEndingProblem(st) === "", "Changed hands saves without an account: only the reason is required");
html = E.opsEndingPickerHtml(st, 5);
ok(/type="search"/.test(html) && !/datalist|list=/.test(html) && !/#\d|name or #/.test(html),
  "the account box is a plain search: no browser dropdown, no numbers");
const hits = E.opsEndingHits("bistro", 5).map(c => c.id);
ok(JSON.stringify(hits) === "[11,9]", "matches rank as the site's search does (a name starting with the word first)");
ok(!E.opsEndingHits("diner", 5).length, "the account itself is left out");
ok(E.opsEndingHits("bistor", 5).length === 2, "one typo finds it when nothing matches exactly");
const hit = { closest: q => q === "[data-end-hit]" ? { dataset: { endHit: "9" } } : null };
E.opsEndingClick(st, hit);
ok(st.next === 9 && st.nextName === "New Bistro & Bar", "a tapped match is the account");
html = E.opsEndingPickerHtml(st, 5);
ok(/New Bistro &amp; Bar/.test(html) && /data-end-unpick/.test(html) && !/id="end-next"/.test(html), "picked: its name with ✕, no box");
E.opsEndingClick(st, { closest: q => q === "[data-end-unpick]" ? {} : null });
ok(st.next === null, "✕ un-picks it");
E.opsEndingClick(st, click({ reason: "moved" }));
ok(E.opsEndingProblem(st) === "", "Moved can be to a place we do not serve");
E.opsEndingClick(st, click({ reason: "other" }));
html = E.opsEndingPickerHtml(st, 5);
ok(st.reason === "other" && /What happened\?/.test(html) && !/only the team/.test(html), "Other opens the note");
E.opsEndingClick(st, click({ reason: "other" }));
ok(st.reason === null, "a second tap on the picked reason un-picks it");

E.setEndings(new Map([[5, { end_reason: "closed", end_set_on: "2026-11-01" }]]));
ok(E.opsEndingOf(5, "2026-10-20").end_reason === "closed", "an ending stands before a later pickup");
ok(E.opsEndingOf(5, "2026-11-20") === null, "a real pickup after it voids it");

// A typed 7 (closing) offers Mark inactive… everywhere it is typed (Sarge, 2026-12-10).
const common = fs.readFileSync("ops-common.js", "utf8");
const href = new Function("todayIso", common.slice(common.indexOf("function closingHref(")).split(/\n}\n/)[0] + "\n}\nreturn closingHref;")(() => "2026-12-10");
ok(href(42, "2026-12-09") === "ops-customer.html?id=42&inactive=2026-12-09" && href(42) === "ops-customer.html?id=42&inactive=2026-12-10",
  "closingHref: the customer page at Mark inactive, since the 7's day (today by default)");
ok(/href="\$\{closingHref\(b\.customerId\)\}">Mark inactive…/.test(fs.readFileSync("ops-myroute.html", "utf8")), "My Route's closing bar links to it");
ok(/data-s-inactive=/.test(search) && /opsSearchGo\(closingHref\(/.test(search), "the search bar's quick entry offers it");
// On data-s-close (the back button's attribute) the close handler caught it first and only closed search.
ok(!/data-s-close="\$\{/.test(search), "its Mark inactive is not caught by search's close handler");
const cust = fs.readFileSync("ops-customer.html", "utf8");
ok(/closeDay: date/.test(cust) && /closeDay: todayIso\(\)/.test(cust) && /data-close-inactive/.test(cust),
  "the customer page's own 7s (today's entry and Add entry) offer it, dated to the entry");
ok(/param\("inactive"\)/.test(cust) && /openClosing\(day\)/.test(cust) && /history\.replaceState/.test(cust),
  "?inactive= opens Mark inactive once, then leaves the address");

// The same business on another account (Jim, 2026-12-15): "Earlier account" on the new
// account, "Now on" on the old, from customer_history.json's moved/continued eras.
{
  const utils = fs.readFileSync("dashboard-utils.js", "utf8");
  const pick = (src, name) => src.slice(src.indexOf(`function ${name}(`)).split(/\n}\n/)[0] + "\n}\n";
  const hist = JSON.parse(fs.readFileSync("customer_history.json", "utf8"));
  const roster = JSON.parse(fs.readFileSync("ops_pickups.json", "utf8")).customers;
  const links = new Function("hist", "roster", "escapeHtml",
    pick(utils, "historyIndex") + pick(utils, "eraYears") + pick(cust, "accountLinkRows") + pick(cust, "accountLinksHtml") +
    "const siteHistory = historyIndex(hist, roster); return accountLinksHtml;")(hist, roster, x => String(x));
  const toast = links(1464);
  ok(/Earlier account: <a href="ops-customer.html\?id=314">#314 The Friendly Toast<\/a> <span class="ops-muted">\(2018–2019, 8 pickups\)/.test(toast),
    `Friendly Toast #1464 names its earlier account #314 (${toast.replace(/\s+/g, " ").slice(0, 160)})`);
  ok(/Now on: <a href="ops-customer.html\?id=1464">/.test(links(314)), "the old #314 says it is now on #1464");
  ok(/Earlier account:.*id=1227/.test(links(1404)) && /Earlier account:.*id=1196/.test(links(1334)),
    "Erica's and Sarky's new accounts name their earlier ones");
  ok(/Also collected as:.*id=357/.test(links(358)) && !/Earlier account/.test(links(358)),
    "an account that ran alongside (UVM Waterman beside Davis) is 'Also collected as', not earlier");
  ok(links(423) === "", "an account with no linked one shows nothing");
  // Admin, office and Stacey (Sarge, 2026-12-22) see it; the drivers do not.
  const views = new Function(common + "\nreturn OPS_VIEWS;")();
  ok(views.admin.accountLinks === true && views.office.accountLinks === true &&
    views.manager.accountLinks === true && views.driver.accountLinks === false && views.driver_basic.accountLinks === false,
    "linked accounts show in the admin, office and Stacey's views only");
  ok(/if \(typeof opsShowAccountLinks === "function" && !opsShowAccountLinks\(\)\) return "";/.test(cust),
    "the customer page checks the view before drawing them");
}

console.log(fails ? `\n${fails} FAILED` : "\nALL CHECKS PASSED");
process.exit(fails ? 1 : 0);
