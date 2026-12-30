// Beta projections page: runs the real script from projections.html against
// the committed oil_projections.json. The page must only DISPLAY the export --
// never recompute or re-section it, and keep the export's order unless the
// viewer picks a sort -- so most checks compare what it renders with what the
// file says.

process.chdir(require("path").join(__dirname, ".."));

const fs = require("fs");
const { execFileSync } = require("child_process");

// The builder's registries, read from the builder itself, so the checks on them follow
// whatever customers are configured instead of naming ids (live data drifts: 2026-12-14).
const REGISTRY = JSON.parse(execFileSync("python3", ["-c", `
import sys, json; sys.path.insert(0, "analysis"); import build_projection_table as b
print(json.dumps({
  "overrides": {str(k): {"status": v.status, "season": v.season} for k, v in b.MODEL_OVERRIDES.items()},
  "history_starts": {str(k): v.start.isoformat() for k, v in b.HISTORY_STARTS.items()},
}))`], { encoding: "utf8" }));

function mkEl(id) {
  const el = {
    id, style: {}, dataset: {}, innerHTML: "", textContent: "", value: "",
    children: [],
    classList: { toggle() {}, add() {}, remove() {}, contains() { return false; } },
    appendChild(c) { el.children.push(c); return c; },
    querySelector() { return mkEl("_btn"); },
    addEventListener(ev, fn) { el["_on" + ev] = fn; },
  };
  return el;
}
const els = {};
const document = {
  getElementById: id => (els[id] = els[id] || mkEl(id)),
  createElement: t => mkEl("_" + t),
};
const window = {
  addEventListener() {},
  location: { search: "", href: "http://localhost/projections.html" },
  history: { replaceState() {} },
};

const utils = fs.readFileSync("dashboard-utils.js", "utf8");
const html = fs.readFileSync("projections.html", "utf8");
const script = html
  .slice(html.indexOf("<script>\n/*") + 8, html.lastIndexOf("</script>"))
  .replace(/\n\s*init\(\);\s*$/, "\n");

const payload = JSON.parse(fs.readFileSync("oil_projections.json", "utf8"));
const oilData = JSON.parse(fs.readFileSync("oil_data.json", "utf8"));

const api = new Function("document", "window", utils + "\n" + script + `
  return {
    set(p, d) { projections = p; oilData = d; },
    setRegion(r) { selectedRegion = r; },
    setSearch(t) { searchText = t; },
    buildShell, update, filterByRegion, regionOptions, freshnessWarning,
    rankedRowsHtml, heldOutRowsHtml, setSort, renderRanked, daysPastHtml,
    liveTestHtml, formatSigned, summaryHtml, currentModelNoteHtml,
  };`)(document, window);

// formatDate from dashboard-utils, for comparing rendered dates.
const formatDateForTest = new Function(utils + "\nreturn formatDate;")();

let fails = 0;
const ok = (cond, msg) => {
  if (!cond) { fails++; console.log("  FAIL " + msg); } else console.log("  ok   " + msg);
};
const rowsIn = markup => (markup.match(/<tr>/g) || []).length - 1;   // minus the header row

// ── The export itself ──
const customers = payload.customers;
const sections = new Set(payload.section_order);
ok(customers.every(c => sections.has(c.section)), "every customer's section is in section_order");
ok(customers.every(c => c.pct_full === null || c.pct_full <= 100), "no exported % full above 100");
// Since 2026-11-02 will-call and limited-data rows project their estimate,
// and since 2026-11-30 seasonal holdouts (closer_estimate) too; every other
// held-out section still exports no projection.
const ESTIMATED = ["will-call", "limited data", "seasonal holdout"];
ok(customers.filter(c => c.section !== "ranked" && !ESTIMATED.includes(c.section)).every(c =>
  c.projected_gal === null && c.pct_full === null && c.days_past_75 === null),
  "other held-out rows export no projection or capacity timing");
ok(customers.filter(c => ESTIMATED.includes(c.section)).every(c => c.projected_gal === c.estimate_gal),
  "a will-call / limited-data row's projection is its estimate");

const byId = Object.fromEntries(customers.map(c => [c.id, c]));
// Each MODEL_OVERRIDES status lands in its section (read from the registry, not by id: Perrigo 423,
// Okemo 1388, the Jun-Oct golf courses 1059/517, the Expo 413 and Spruce Peak 270 were pinned here
// until 2026-12-14). A status set on the site outranks the registry, so those rows are left out;
// that each keeps its configured status and season is checked under "The ladder".
const SECTION_OF = { "on-demand / unlimited": ["on-demand / unlimited"], "event-driven": ["event-driven"],
  "seasonal open-ish": ["ranked"], "50/50 default": ["ranked"],
  "true closer": ["ranked", "seasonal holdout"], "semi-closer / call-driven": ["ranked", "seasonal holdout"] };
const registryRows = Object.entries(REGISTRY.overrides).map(([id, o]) => ({ o, row: byId[id] }))
  .filter(r => r.row && !/\(marked on the site\)$/.test(r.row.status));
ok(registryRows.length > 0 && registryRows.every(({ o, row }) => (SECTION_OF[o.status] || []).includes(row.section) &&
  (!["true closer", "semi-closer / call-driven"].includes(o.status) || row.season)),
  `${registryRows.length} MODEL_OVERRIDES accounts sit in their status's section; closers carry a season`);

// ── The page ──
api.set(payload, oilData);
api.setRegion("");
api.buildShell(document.getElementById("page"));
api.update();

// The page's ranking: ranked rows plus will-call / limited-data estimates.
const ranked = customers.filter(c => c.section === "ranked" || c.projected_gal !== null);
const rankedSection = customers.filter(c => c.section === "ranked");
ok(ranked.length > rankedSection.length, `estimates join the ranking (${ranked.length - rankedSection.length})`);
const firstHeld = customers.findIndex(c => c.projected_gal === null);
ok(customers.slice(firstHeld).every(c => c.projected_gal === null),
  "the export lists every projected row first, in urgency order");
const list = document.getElementById("ranked-list");
ok(rowsIn(list.innerHTML) === Math.min(50, ranked.length),
  `ranked list opens at the top ${Math.min(50, ranked.length)} (got ${rowsIn(list.innerHTML)})`);

// Rendered order is the export's order by default.
const nameOf = c => api.rankedRowsHtml([c]).match(/<td><a href="ops-customer\.html\?id=\d+">([^<]*)/)[1];
const renderedNames = () =>
  [...list.innerHTML.matchAll(/<td class="rank">\d+<\/td>\s*<td><a href="ops-customer\.html\?id=\d+">([^<]*)/g)].map(m => m[1]);
const expected = ranked.slice(0, 50).map(nameOf);
ok(JSON.stringify(renderedNames()) === JSON.stringify(expected), "ranked rows render in the export's order");

const pcts = [...list.innerHTML.matchAll(/class="proj-pct">(\d+)%/g)].map(m => Number(m[1]));
ok(pcts.length > 0 && Math.max(...pcts) <= 100, `rendered % full never above 100 (max ${Math.max(...pcts)})`);

const held = document.getElementById("held-out").innerHTML;
ok(!/proj-pct/.test(held), "held-out sections render no % full");
ok(/Seasonal holdout/.test(held) && /On-demand \/ unlimited/.test(held) && /Event-driven/.test(held),
  "held-out sections present: seasonal, on-demand, event-driven");
ok(!/Lump-sum/.test(held), "empty lump-sum section is not rendered");
// Will-call, limited data and seasonal holdouts carry an estimate, shown in
// their own column with "~" and ranked too; every other section has none.
const estimated = customers.filter(c => c.estimate_gal !== null);
ok(estimated.length > 0 && estimated.every(c => ESTIMATED.includes(c.section)),
  `only will-call, limited-data and seasonal-holdout rows carry an estimate (${estimated.length})`);
const estRanked = ranked.find(c => c.section === "limited data");
ok(estRanked && /limited data/.test(api.rankedRowsHtml([estRanked])),
  "a limited-data row in the ranking says so under its name");
ok(estimated.every(c => c.estimate_low <= c.estimate_gal && c.estimate_gal <= c.estimate_high &&
  (c.capacity === null || c.estimate_high <= c.capacity)),
  "an estimate sits inside its range, and the range is capped at capacity");
const estRow = api.heldOutRowsHtml([estimated[0]]);
ok(/Estimate \(gal\)/.test(estRow) && estRow.includes(`~${Math.round(estimated[0].estimate_gal).toLocaleString()} `),
  "a held-out table with estimates shows them as ~gallons");
ok(!/Estimate/.test(api.heldOutRowsHtml(customers.filter(c => c.section === "stale"))),
  "a section without estimates has no estimate column");

// ── Region filter ──
const region = api.regionOptions(payload)[0];
const inRegion = api.filterByRegion(customers, region);
ok(inRegion.length > 0 && inRegion.every(c => c.regions.includes(region)),
  `filter "${region}" keeps only its customers (${inRegion.length})`);
ok(inRegion.length === customers.filter(c => c.regions.includes(region)).length,
  `filter "${region}" drops none of its customers`);
api.setRegion(region);
api.update();
const regionRanked = inRegion.filter(c => c.section === "ranked" || c.projected_gal !== null).length;
ok(rowsIn(list.innerHTML) === Math.min(50, regionRanked),
  `region view ranks ${Math.min(50, regionRanked)} rows`);

// ── Header boxes ──
const statVals = () => [...document.getElementById("summary").innerHTML
  .matchAll(/stat-val">([^<]*)/g)].map(m => m[1]);
api.setRegion("");
api.update();
const totalGal = Math.round(ranked.reduce((s, c) => s + (c.projected_gal || 0), 0));
const countedHeld = customers.filter(c =>
  ["seasonal holdout", "will-call", "stale", "limited data"].includes(c.section)).length;
const vals = statVals();
ok(vals.length === 5, `five header boxes (got ${vals.length})`);
ok(vals[0] === totalGal.toLocaleString(), `total projected oil = sum of ranked projected_gal (${totalGal})`);
ok(vals[1] === ranked.length.toLocaleString(), "route candidates box");
ok(vals[2] === String(ranked.filter(c => c.days_past_75 > 0).length), "past pickup point box");
ok(vals[3] === String(ranked.filter(c => c.pct_full > 50).length), "past 50% full box");
ok(vals[4] === String(countedHeld), `held-out box counts seasonal/will-call/stale/limited (${countedHeld})`);

// ── Columns ──
const notYet = ranked.find(c => c.days_until_75 > 0.5);
const past = ranked.find(c => c.days_past_75 > 0.5);
// Rounded as the page and the Ops [n] round it: Math.round(-x), so 1.5 days to go shows -1 on both
// (rounding the magnitude first gave -2 and failed whenever a customer sat at exactly n.5 days).
ok(notYet && api.daysPastHtml(notYet) === String(Math.round(-notYet.days_until_75)),
  `not yet at the pickup point shows negative days (${notYet && api.daysPastHtml(notYet)})`);
ok(past && api.daysPastHtml(past) === Math.round(past.days_past_75).toLocaleString(),
  `past the pickup point shows positive days (${past && api.daysPastHtml(past)})`);
ok(api.daysPastHtml({ days_until_75: 0.2 }) === "0" && api.daysPastHtml({ days_until_75: null }) === "—",
  "zero shows as 0, missing as a dash");
const sample = ranked[0];
const sampleRow = api.rankedRowsHtml([sample]);
ok(sampleRow.includes(`(${Math.round(sample.range_low).toLocaleString()}–${Math.round(sample.range_high).toLocaleString()})`),
  "projected gal carries its range in brackets");
ok(sample.periodicity_days !== null && sampleRow.includes(`>${Math.round(sample.periodicity_days)}</td>`),
  "periodicity cell shows the exported periodicity_days");
ok(sample.avg_collection_all !== null && sampleRow.includes(`>${sample.avg_collection_all.toFixed(1)}</td>`),
  "avg collection cell shows the exported avg_collection_all");
// Periodicity: an empty barrel's days to the pickup point on the cycle-blend
// curve (each row's cycle_weight, build_projection_table.sparsity_weight), checked here, never computed by
// the page. Rows without a usual gap fall back to the straight line.
const cycleAt = (c, d) => {
  const line = c.rate_gpd * d;
  if (!c.usual_gap_days || c.avg_collection === null) return line;
  const w = c.cycle_weight * Math.min(1, d / c.usual_gap_days);
  return payload.cycle_factor * ((1 - w) * line + w * c.avg_collection);
};
ok(ranked.every(c => c.capacity === null || c.rate_gpd === null || c.periodicity_days === null ||
  Math.abs(cycleAt(c, c.periodicity_days) / (payload.target_fraction * c.capacity) - 1) < 0.02),
  "exported periodicity reaches the pickup point on the cycle-blend curve (gal/day is rounded)");
// An Oil Left level sits outside the blend (level_outside_blend, #120): it is
// in line_gal, so it comes off before blending and goes back on after.
const blendOf = c => {
  if (!c.usual_gap_days || c.avg_collection === null) return c.line_gal;
  // A closer off-season's closed-day trickle (offseason_gal) sits outside it too.
  const level = payload.level_outside_blend ? (c.oil_left_gallons || 0) + (c.offseason_gal || 0) : 0;
  const w = c.cycle_weight * Math.min(1, c.exposure_days / c.usual_gap_days);
  return level + payload.cycle_factor * ((1 - w) * (c.line_gal - level) + w * c.avg_collection);
};
const withLine = ranked.filter(c => c.projected_gal !== null && c.line_gal !== null);
ok(withLine.length > 100 && withLine.every(c =>
  Math.abs(Math.min(blendOf(c), c.capacity || Infinity) - c.projected_gal) < 0.2),
  "projected gallons is the cycle blend of the exported straight line, capped");
ok(ranked.every(c => c.capacity === null || c.projected_gal === null ||
  (c.projected_gal <= c.capacity && c.range_high <= c.capacity && c.range_low <= c.projected_gal)),
  "projected gallons and the range's high end are capped at listed capacity");
ok(!/Likely range|Days building/.test(list.innerHTML), "old Likely range and Days building columns gone");

// ── Sorting ──
api.setSort("projected");
const maxProj = Math.max(...ranked.map(c => c.projected_gal));
ok(renderedNames()[0] === nameOf(ranked.find(c => c.projected_gal === maxProj)),
  "projected gal sorts by the projected figure, highest first");
api.setSort("projected");
const minProj = Math.min(...ranked.map(c => c.projected_gal));
ok(renderedNames()[0] === nameOf(ranked.find(c => c.projected_gal === minProj)),
  "a second click flips to lowest first");
api.setSort("name");
const firstName = renderedNames()[0];
ok(ranked.every(c => nameOf(c).localeCompare(firstName) >= 0), "customer sorts A to Z first");
const rankCells = [...list.innerHTML.matchAll(/<td class="rank">(\d+)</g)].map(m => Number(m[1]));
ok(rankCells.slice(0, 5).some((r, i) => r !== i + 1), "# keeps the urgency rank through a re-sort");
api.setSort("rank");
ok(JSON.stringify(renderedNames()) === JSON.stringify(expected), "clicking # restores the export's order");

// ── Show all ──
const footerText = () => list.children.length ? list.children[list.children.length - 1].innerHTML : "";
list.children = []; list.dataset.expanded = "true";
api.renderRanked();
ok(/Show all 356|Show all \d+/.test(footerText()) && /Show top 50/.test(footerText()),
  "top 250 offers Show all and Show top 50");
list.children = []; list.dataset.expanded = "false";
api.renderRanked();
ok(rowsIn(list.innerHTML) === 50 && /Show top 250/.test(footerText()), "Show top 50 shows 50, offers Show top 250");
list.children = []; list.dataset.expanded = "all";
api.renderRanked();
ok(rowsIn(list.innerHTML) === ranked.length, `show all renders every ranked row (${ranked.length})`);

// ── Search ──
const needle = sample.name.slice(0, 6).toLowerCase();
api.setSearch(needle);
api.update();
const hits = ranked.filter(c => [c.name, ...(c.members || []).map(m => m.name)]
  .some(n => n.toLowerCase().includes(needle)));
ok(rowsIn(list.innerHTML) === hits.length && hits.length > 0,
  `search "${needle}" shows its ${hits.length} matching ranked rows`);
ok(statVals()[1] === ranked.length.toLocaleString(), "search leaves the header boxes alone");
api.setSearch("zzzz-no-such-customer");
api.update();
ok(/No route candidates match/.test(list.innerHTML), "a search with no match says so");
api.setSearch("");
api.update();

// ── Empty checks restart the clock ──
const checked = customers.filter(c => c.last_empty_check);
ok(checked.length > 0 && checked.every(c => c.days_accumulating < c.days_since &&
  c.last_empty_check > c.last_pickup), `${checked.length} customers with a later empty check count from it`);
// An Oil Left check after the last pickup restarts the clock too (CLAUDE.md, Oil Left).
const dayGap = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);
ok(customers.filter(c => !c.last_empty_check).every(c => c.days_accumulating === c.days_since -
  (c.oil_left_date && c.oil_left_date > c.last_pickup ? dayGap(c.last_pickup, c.oil_left_date) : 0)),
  "every other customer counts from its last pickup, or a later Oil Left check");
const rankedChecked = checked.find(c => c.section === "ranked");
ok(rankedChecked && /DNC .* \(not collected\), counting from then/.test(api.rankedRowsHtml([rankedChecked])),
  "a ranked row with an empty check renders the note");
// Picked by property, not by id: 10 Railroad Street (510), pinned here until 2026-12-14, left the
// projections when it was marked Inactive on the site (2026-12-09).
const checkedFill = checked.filter(c => c.capacity && c.projected_gal !== null);
ok(checkedFill.length > 0 && checkedFill.every(c => typeof c.pct_full === "number" &&
  Math.abs(c.pct_full - Math.round(c.projected_gal / c.capacity * 1000) / 10) <= 0.11),
  `${checkedFill.length} customers counting from an empty check show their % full from that clock`);

// ── Shared barrels and new owners ──
const shared = customers.filter(c => c.members);
const memberIds = shared.flatMap(c => c.members.map(m => m.id));
const rowIds = new Set(customers.map(c => c.id));
ok(shared.length >= 15, `${shared.length} shared barrels exported`);
ok(shared.every(c => c.id === Math.min(...c.members.map(m => m.id))),
  "each shared barrel is listed under its lowest member id");
ok(memberIds.filter(id => !shared.some(c => c.id === id)).every(id => !rowIds.has(id)),
  "no member of a shared barrel appears as its own row");
ok(new Set(memberIds).size === memberIds.length, "no customer is in two barrels");
const sharedRanked = shared.find(c => c.section === "ranked");
ok(sharedRanked && /Shared barrel:/.test(api.rankedRowsHtml([sharedRanked])),
  "a ranked shared barrel renders its members");
// Ranked once JJ's own pickups qualify, but never on the old tavern's: before 2027 any
// previous-year rate (stage "established") could only come from the tavern's pickups.
// Every HISTORY_STARTS account (JJ's 133, Mad Moose 208 today) that still has a row restarts at
// its configured date, and is never ranked "established" on the old business's pickups: that
// stage needs a previous year's rate, so only once the history starts before this calendar year.
// (A row can go: an account marked Inactive on the site leaves the projections.)
const restarts = Object.entries(REGISTRY.history_starts).map(([id, start]) => ({ start, row: byId[id] }))
  .filter(r => r.row);
ok(Object.keys(REGISTRY.history_starts).length > 0 && restarts.every(({ start, row }) => row.history_start === start &&
  (row.section !== "ranked" || row.stage !== "established" || start < `${payload.as_of.slice(0, 4)}-01-01`)),
  `${restarts.length} new-owner accounts restart at their HISTORY_STARTS date, never ranked on the old owner's year`);

// ── The ladder ──
const STAGES = ["new", "established", "seasonal", "closer in season", "closer off-season", "return"];
ok(rankedSection.every(c => STAGES.includes(c.stage)), "every ranked row has a stage");
ok(customers.filter(c => c.section === "limited data" && !c.history_start)
  .every(c => c.stage === null), "limited-data rows have no stage");
const willCall = customers.filter(c => c.section === "will-call");
ok(willCall.length > 0 && willCall.every(c => ["will-call (detected)", "will-call (marked on the site)"].includes(c.status) &&
  c.projected_gal === c.estimate_gal && c.reason),
  `${willCall.length} will-call rows, each projecting its estimate, each with a reason`);
ok(willCall.every(c => !["on-demand / unlimited", "event-driven", "true closer",
  "semi-closer / call-driven", "seasonal open-ish"].includes(c.status)),
  "no override is detected as will-call");
ok(/Will-call/.test(held), "will-call section rendered");
const comebacks = customers.filter(c => /^back after \d+ days/.test(c.reason || ""));
ok(comebacks.length > 0 && comebacks.every(c => c.section === "limited data" &&
  c.projected_gal === c.estimate_gal), `${comebacks.length} comeback rows held as limited data, projecting their estimate`);
const newRows = ranked.filter(c => c.stage === "new");
ok(newRows.length > 0 && newRows.every(c => c.range_high >= c.projected_gal * 1.3 - 1 ||
  c.range_high === c.capacity),
  `${newRows.length} new customers carry a range wider than +/-20% on the high side`);
// A dormant restart is stage "new" too but carries its own note: pick one of each.
const plainNew = newRows.find(c => !c.restart_from), restartedNew = newRows.find(c => c.restart_from);
ok(plainNew && /New customer/.test(api.rankedRowsHtml([plainNew])), "a new customer renders its note");
ok(!restartedNew || /back after a/.test(api.rankedRowsHtml([restartedNew])), "a restarted customer renders its restart note");
const seasonalRows = ranked.filter(c => c.stage === "seasonal");
ok(seasonalRows.length > 0 && /Seasonal rate/.test(api.rankedRowsHtml([seasonalRows[0]])),
  `${seasonalRows.length} seasonal-rate customers, note rendered`);

const detected = customers.filter(c => c.status === "closer (detected)");
ok(detected.length > 0 && detected.every(c => c.season &&
  ["ranked", "seasonal holdout"].includes(c.section)),
  `${detected.length} detected closers, each with a season, ranked or held out`);
// (Thunder Road (119) was pinned here as a detected closer until 2026-12-14, when the site marked it
// closed for the season, which outranks detection. The check above covers detection by property.)
// The registry wins over detection: every MODEL_OVERRIDES account with a row keeps its configured
// status and season, unless the site set a status (which outranks both). Never "(detected)".
const overridden = Object.entries(REGISTRY.overrides).map(([id, o]) => ({ o, row: byId[id] })).filter(r => r.row);
ok(overridden.length > 0 && overridden.every(({ o, row }) => /\(marked on the site\)$/.test(row.status) ||
  (row.status === o.status && row.season === o.season)),
  `the registry still wins: ${overridden.length} MODEL_OVERRIDES accounts keep their status and season`);
const inSeason = ranked.filter(c => c.stage === "closer in season");
ok(inSeason.length > 0 && /In-season rate/.test(api.rankedRowsHtml([inSeason[0]])),
  `${inSeason.length} closers ranked on their open-season rate, note rendered`);

const offSeason = ranked.filter(c => c.reason && c.reason.startsWith("off-season but called"));
ok(offSeason.every(c => /open-season days since/.test(c.reason)),
  `${offSeason.length} off-season ranked closers, each projected on open-season days`);
ok(offSeason.filter(c => c.stage === "closer off-season").every(c =>
  /Off-season: counting open-season days only/.test(api.rankedRowsHtml([c]))),
  "an off-season closer renders its note");

// ── Live test ──
const live = JSON.parse(fs.readFileSync("oil_live_test.json", "utf8"));
const liveHtml = api.liveTestHtml(live);
// One <summary> per day, plus the caption's "Details…".
const summaries = (liveHtml.match(/<summary>/g) || []).length - 1;
ok(/<summary>Details…<\/summary>/.test(liveHtml), "the live test caption opens its details from Details…");
ok(summaries === live.days.length, `one block per pickup date (${summaries} of ${live.days.length})`);
ok((liveHtml.match(/<details class="proj-section" open>/g) || []).length === 1,
  "only the newest day is open");
const dayDates = [...liveHtml.matchAll(/<summary>([^<]*?)\s*<span/g)].map(m => m[1].trim());
ok(JSON.stringify(dayDates) === JSON.stringify(live.days.map(d => formatDateForTest(d.date))),
  "days render newest first, in the export's order");
const liveRows = live.days.flatMap(d => d.rows);
const scoredRow = liveRows.find(r => r.projected !== null && r.error !== null);
ok(scoredRow && liveHtml.includes(api.formatSigned(scoredRow.error)),
  `a scored row shows its exported error (${scoredRow && api.formatSigned(scoredRow.error)})`);
ok(api.formatSigned(11.7) === "+11.7" && api.formatSigned(-17.1) === "−17.1",
  "errors are signed: + over-projected, − under");
const heldRow = liveRows.find(r => r.projected === null);
ok(!heldRow || /Not projected \(/.test(liveHtml), "rows without a projection say so");
ok(!/inside range|In range/i.test(liveHtml), "no inside-range figures anywhere");
ok(liveRows.every(r => r.error === null ||
  Math.abs(r.pct_error - 100 * r.error / r.actual) < 0.11), "% error = error / actual");
ok(live.days.every(d => Math.abs(d.net_error - d.rows.reduce((s, r) => s + (r.error || 0), 0)) < 0.5),
  "each day's net error is the sum of its rows' proj − actual");
const day0 = live.days[0];
ok(/class="proj-live-total"/.test(liveHtml) && liveHtml.includes(api.formatSigned(day0.net_error)),
  `the newest day's total row shows its net (${api.formatSigned(day0.net_error)})`);
ok(/not available yet/.test(api.liveTestHtml(null)), "a missing live test file shows a note, not an error");
// The straight-line comparison is kept off the page (Sarge, 2026-12-01: trust in the
// current model); it lives in analysis/live_vs_line.md. Even a file that still
// carries vs_line figures shows none of them.
const withLineFigures = { ...live, summary: [{ window: "All", from: null, scored: 3, wape: 20, net_error: -5,
  bias: -2, median_miss: 4, not_projected: 0,
  vs_line: { paired: 3, wape_new: 20.0, bias_new: -2.0, wape_line: 24.5, bias_line: -6.1 } }] };
const noLineHtml = api.liveTestHtml(withLineFigures);
ok(![noLineHtml, liveHtml].some(h => /straight line|miss, line|Net %, line/i.test(h)),
  "the live test shows no straight-line comparison, even when the file carries one");

// The current model's own row (model_version, 2026-12-01): first in the summary,
// with its note under the table; "none scored yet" until a pickup is.
const current = { window: "Current model", from: "2026-12-01", model_version: "2026-12-01",
  model_note: "Month factor", scored: 0, wape: null, net_error: 0, bias: null, median_miss: null,
  not_projected: 0 };
const currentHtml = api.liveTestHtml({ ...live, summary: [current, ...live.summary] });
ok(/Current model/.test(currentHtml) && /Current model, since/.test(currentHtml) &&
  /No pickup has been scored against it yet/.test(currentHtml),
  "the current model's row and note show, with none scored yet");
ok(!/No pickup has been scored/.test(api.currentModelNoteHtml([{ ...current, scored: 4 }])),
  "once it has scored pickups the note drops the 'none yet'");
ok(api.currentModelNoteHtml(live.summary.filter(m => !m.model_version)) === "",
  "no model_version in the file: no current-model note");

// ── Dormant-gap restart ──
const restarted = customers.filter(c => c.restart_from);
// Every ranked restart's note names its own gap (Schaffers 282 was pinned here until 2026-12-14).
const rankedRestarts = restarted.filter(c => c.section === "ranked");
const restartNote = c => (api.rankedRowsHtml([c]).match(/proj-notes">([^<]*)/) || [])[1] || "";
// (A row with a later empty check shows that note instead; gaps print with a thousands comma.)
const notedRestarts = rankedRestarts.filter(c => !c.last_empty_check);
ok(notedRestarts.length > 0 && notedRestarts.every(c => restartNote(c).includes(
  `back after a ${c.restart_gap_days.toLocaleString("en-US")}-day gap)`) && /^Rate from .* on \(/.test(restartNote(c))),
  `${notedRestarts.length} ranked restarts, each note says "back after a N-day gap" (e.g. ${
    notedRestarts.length ? restartNote(notedRestarts[0]) : "none"})`);
ok(restarted.length > 0 && restarted.every(c => c.stage === "new" && c.restart_gap_days > payload.stale_days),
  `${restarted.length} restarted rows: all stage new, every gap past the stale threshold`);
ok(restarted.every(c => c.stage !== "closer in season"), "no restart is shown where the closer rate is used");
ok(rankedRestarts.every(c => !/New customer/.test(api.rankedRowsHtml([c]))), "a restarted row is not labelled a new customer");

// ── Return after 181-365 days ──
const returns = customers.filter(c => c.stage === "return");
// A status set on the site (inactive, closed for the season) outranks the return: that row is held out
// with no projection (Ondis 1313, marked inactive 2026-12-15, broke the old "every return is ranked").
const siteMarked = c => /\(marked on the site\)$/.test(c.status || "");
ok(returns.length > 0 && returns.every(c => c.return_gap_days > payload.stale_days &&
  c.return_gap_days <= payload.comeback_hold_days && [1, 2].includes(c.return_pickups_since) && !c.restart_from) &&
  returns.filter(c => !siteMarked(c)).every(c => c.section === "ranked" && c.projected_gal !== null),
  `${returns.length} return rows: gap between the stale and comeback thresholds, 1-2 pickups since; ` +
  `ranked with a projection unless the site set a status`);
ok(returns.filter(siteMarked).every(c => c.section !== "ranked" && c.projected_gal === null),
  `a return row with a status set on the site is held out (${returns.filter(siteMarked).length} now)`);
ok(customers.every(c => (c.return_gap_days !== null && c.return_gap_days !== undefined) === (c.stage === "return")),
  "return_gap_days is set exactly on return rows");
const rankedReturn = returns.find(c => !siteMarked(c));
const returnHtml = rankedReturn ? api.rankedRowsHtml([rankedReturn]) : "";
ok(/Back after a [\d,]+-day gap: rate from the same time last year/.test(returnHtml),
  "a return row's note names the gap and the same-time-last-year rate");

// ── Names link to the customer page; the first box carries total capacity ──
const linked = api.rankedRowsHtml([ranked[0]]);
ok(linked.includes(`<a href="ops-customer.html?id=${ranked[0].id}">`), "a ranked name links to its customer page");
ok(api.heldOutRowsHtml(customers.filter(c => c.section === "stale").slice(0, 1)).includes('href="ops-customer.html?id='),
  "a held-out name links too");
const capSum = list => list.reduce((s, c) => s + (Number(c.capacity) || 0), 0);
const capOf = html => Number((html.match(/Total capacity: <span class="stat-sub-value">([\d,]+)/) || [])[1].replace(/,/g, ""));
ok(capOf(api.summaryHtml(ranked, [], customers)) === Math.round(capSum(customers)),
  `total capacity is every row's capacity (${capSum(customers)})`);
const someRegion = api.regionOptions(payload)[0];
const capRegion = api.filterByRegion(customers, someRegion);
ok(capOf(api.summaryHtml([], [], capRegion)) === Math.round(capSum(capRegion)) && capSum(capRegion) < capSum(customers),
  `and follows the region filter (${someRegion}: ${capSum(capRegion)})`);

// ── Freshness ──
ok(api.freshnessWarning(payload, { last_updated: payload.data_last_updated }) === null,
  "no warning when built from the live scrape");
ok(/out of date/.test(api.freshnessWarning(payload, { last_updated: "2099-01-01T00:00:00" }) || ""),
  "warning when the live scrape is newer than the projection");

console.log(fails ? `${fails} FAILED` : "ALL CHECKS PASSED");
process.exit(fails ? 1 : 0);
