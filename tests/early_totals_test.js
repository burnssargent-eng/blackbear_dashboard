// 2013-14 company totals (early_totals.csv): shown on year.html, kept out of every other total.
process.chdir(require("path").join(__dirname, ".."));
const fs = require("fs");
const els = {};
const mk = () => ({ innerHTML: "", textContent: "", style: {}, dataset: {}, addEventListener() {}, getContext() { return {}; },
  classList: { add() {}, remove() {}, toggle() {} } });
const document = { getElementById: i => (els[i] = els[i] || mk()), createElement: mk };
const charts = [];
const Chart = function (el, cfg) { charts.push(cfg); };
const html = fs.readFileSync("year.html", "utf8");
const script = html.slice(html.lastIndexOf("<script>") + 8, html.lastIndexOf("</script>")).replace(/\n\s*init\(\);\s*$/, "\n");
const { renderEarlyYear } = new Function("document", "Chart",
  fs.readFileSync("dashboard-utils.js", "utf8") + "\n" + script + "\nreturn { renderEarlyYear };")(document, Chart);
const data = JSON.parse(fs.readFileSync("oil_data.json", "utf8"));

let fails = 0;
const ok = (c, m) => { if (!c) fails++; console.log((c ? "  ok   " : "  FAIL ") + m); };
const csv = fs.readFileSync("early_totals.csv", "utf8").trim().split("\n").slice(1).map(l => l.split(","));
ok(JSON.stringify(csv.map(([m, g, p]) => [m, +g, +p])) ===
   JSON.stringify(data.early_totals.map(r => [r.month, r.gallons, r.pickups])), "oil_data.json carries early_totals.csv as is");
ok(data.all_time_total === data.yearly_totals.reduce((t, r) => t + r.gallons, 0) &&
   data.yearly_totals.every(r => r.year >= 2015), "all_time_total and yearly_totals still hold only the pickup records");
for (const [year, gallons] of [[2013, "11,158"], [2014, "39,003"]]) {
  const page = mk();
  renderEarlyYear(page, data.early_totals.filter(r => r.month.startsWith(String(year))), year, [2013, 2014, 2015]);
  ok(page.innerHTML.includes(`>${gallons}<`), `${year} shows ${gallons} gallons`);
  ok(!/undefined|NaN/.test(page.innerHTML) && charts.length === year - 2012, `${year} draws its chart, nothing undefined`);
}
console.log(fails ? `${fails} FAILED` : "all passed");
process.exit(fails ? 1 : 0);
