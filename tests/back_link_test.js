// back-link.js: "← <page>" after an approved click (Sarge's picklist, 2026-12-10). Checks every page
// loads it (search-frame.html too: it arms the search's customer links), that every page has a
// name, that every listed pair names real pages, and replays the note: an approved click arms the
// page it opens; a menu click, an unlisted pair (My Route > Assign) and a customer's takeover link do not.
const fs = require("fs");
const { execFileSync } = require("child_process");

let fails = 0;
const ok = (c, m) => { if (!c) { fails++; console.log("FAIL " + m); } };
const pages = execFileSync("git", ["ls-files", "*.html"], { encoding: "utf8" }).split("\n").filter(p => p && !p.includes("/"));
const src = fs.readFileSync("back-link.js", "utf8");
const block = name => src.slice(src.indexOf(name), src.indexOf(name.includes("LINKS") ? "]);" : "};", src.indexOf(name)));
const named = [...block("PAGE_NAMES = {").matchAll(/"([a-z-]+)":/g)].map(m => m[1]);
const pairs = [...block("BACK_LINKS = new Set([").matchAll(/"([a-z-]+)>([a-z*-]+)"/g)];

for (const page of pages) {
  ok(/<script src="back-link\.js(\?v=[0-9a-f]+)?"><\/script>/.test(fs.readFileSync(page, "utf8")), `${page} loads back-link.js (plain, not defer/async)`);
  if (page !== "search-frame.html") ok(named.includes(page.replace(/\.html$/, "")), `${page} has a name in PAGE_NAMES`);
}
for (const [, from, to] of pairs) {
  ok(from === "search" || fs.existsSync(`${from}.html`), `BACK_LINKS: ${from}.html exists`);
  ok(to === "*" || fs.existsSync(`${to}.html`), `BACK_LINKS: ${to}.html exists`);
}

// Replay: a fake page, its click listener, and sessionStorage.
function load(href, { referrer = "", top = null } = {}, session) {
  const listeners = [];
  const win = {
    location: new URL(href), sessionStorage: session, history: { length: 3, back() {} },
    addEventListener() {},
  };
  win.top = top || win;
  const inserted = [];
  const doc = {
    referrer, currentScript: { parentNode: { insertBefore: el => inserted.push(el) } },
    addEventListener: (t, f) => listeners.push(f),
    getElementById: id => (id === "nav" && /ops-/.test(href) ? {} : null),
    createElement: () => ({ addEventListener() {}, appendChild(c) { this.child = c; } }),
    head: { appendChild() {} }, body: { prepend: el => inserted.push(el) },
  };
  new Function("window", "document", src)(win, doc);
  const click = (to, inMenu = false, inSearch = false) => listeners.forEach(f => f({ target: { closest: sel =>
    sel === "a[href]" ? { href: new URL(to, href).href, target: "", closest: s => (s === ".ops-s-results" ? inSearch : inMenu) } : null } }));
  const link = inserted.length ? inserted[0].child : null;
  return { click, text: link ? link.textContent : null, href: link ? link.href : null };
}
function session() {
  const m = new Map();
  return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) };
}
const B = "https://x.test/bb/";
{
  const s = session();
  load(`${B}projections.html`, {}, s).click("ops-customer.html?id=7");
  const c = load(`${B}ops-customer.html?id=7`, { referrer: `${B}projections.html` }, s);
  ok(c.text === "← Projections", `Projections > customer shows "← Projections" (got ${c.text})`);
  const again = load(`${B}ops-customer.html?id=7`, { referrer: `${B}projections.html` }, s);
  ok(again.text === "← Projections", "a reload keeps it");
  const menu = load(`${B}ops-customer.html?id=7`, { referrer: `${B}ops-myroute.html` }, s);
  ok(menu.text === null, "the same page reached another way shows none");
}
{
  const s = session();
  load(`${B}projections.html`, {}, s).click("ops-customer.html?id=7", true);
  ok(load(`${B}ops-customer.html?id=7`, { referrer: `${B}projections.html` }, s).text === null, "a menu click shows none");
}
{
  const s = session();
  load(`${B}ops-myroute.html`, {}, s).click("ops-assign.html");
  ok(load(`${B}ops-assign.html`, { referrer: `${B}ops-myroute.html` }, s).text === null, "My Route > Assign shows none");
}
{
  const s = session();
  load(`${B}year.html?year=2024`, {}, s).click("town.html?town=Stowe");
  ok(load(`${B}town.html?town=Stowe`, { referrer: `${B}year.html?year=2024` }, s).text === "← 2024", "Year > Town names the year");
  load(`${B}year.html?year=2024`, {}, s).click("year.html?year=2023");
  ok(load(`${B}year.html?year=2023`, { referrer: `${B}year.html?year=2024` }, s).text === null, "Year > another year shows none");
  load(`${B}year.html?year=2024`, {}, s).click("former.html?b=615");
  ok(load(`${B}former.html?b=615`, { referrer: `${B}year.html?year=2024` }, s).text === null, "a business page shows none (it has its own)");
  load(`${B}year.html?year=2024`, {}, s).click("former.html");
  ok(load(`${B}customers.html`, { referrer: `${B}former.html` }, s).text === "← 2024", "Year > Former customers (redirected to Customers)");
}
{
  const s = session();
  const top = { location: new URL(`${B}region.html?region=Northwest`) };
  load(`${B}search-frame.html`, { top }, s).click("ops-customer.html?id=9", false, true);
  ok(load(`${B}ops-customer.html?id=9`, { referrer: `${B}search-frame.html` }, s).text === "← Northwest", "search (frame) > customer names the page behind it");
  load(`${B}ops-customer.html?id=9`, {}, s).click("ops-customer.html?id=10");
  ok(load(`${B}ops-customer.html?id=10`, { referrer: `${B}ops-customer.html?id=9` }, s).text === null, "takeover link shows none");
}
{
  // The Dashboard is home: no back link from About (Sarge, 2026-12-17), nor from anywhere, even a stale note.
  const s = session();
  load(`${B}about.html`, {}, s).click("index.html");
  ok(load(`${B}index.html`, { referrer: `${B}about.html` }, s).text === null, "About > Dashboard shows none");
  ok(load(`${B}`, { referrer: `${B}about.html` }, s).text === null, "About > Dashboard at / shows none");
  s.setItem("bbb-back-armed", JSON.stringify({ to: `${B}index.html`, from: `${B}about.html`, label: "About" }));
  ok(load(`${B}index.html`, { referrer: `${B}about.html` }, s).text === null, "an old note for the Dashboard shows none");
  load(`${B}about.html`, {}, s).click("projections.html");
  ok(load(`${B}projections.html`, { referrer: `${B}about.html` }, s).text === "← About", "About > Projections still shows it");
}

if (fails) { console.log(`${fails} check(s) FAILED`); process.exit(1); }
console.log("ALL CHECKS PASSED");
