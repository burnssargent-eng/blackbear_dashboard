// Rendering rules (CLAUDE.md, "Rendering rules"; the glitch sweep of 2026-12-01). The tests cannot
// see a page move, so each rule is checked where the code would break it. The race itself (a
// refresh reading while a Save lands) is replayed with a fake database in ops_db_test.js.

process.chdir(require("path").join(__dirname, ".."));
const fs = require("fs");

let fails = 0;
const ok = (cond, msg) => { if (!cond) { fails++; console.log("  FAIL " + msg); } else console.log("  ok   " + msg); };
const read = f => fs.readFileSync(f, "utf8");
const pages = fs.readdirSync(".").filter(f => /\.(html|js)$/.test(f) && f !== "sw.js");
/** The body of `function name(` in `src`, up to its closing brace at the start of a line. */
const body = (src, name) => { const at = src.indexOf(`function ${name}(`); return at < 0 ? "" : src.slice(at, src.indexOf("\n}\n", at)); };

// 1. Focus never scrolls: a plain focus() scrolled to a box in a sticky bar and the screen dashed
//    up and back ("+ New Route…"). opsFocus, or focus({ preventScroll: true }).
pages.forEach(f => {
  const bare = read(f).split("\n").map((l, i) => [l, i + 1]).filter(([l]) => /\.focus\(\s*\)/.test(l));
  ok(!bare.length, `${f}: no plain focus()${bare.length ? ` (line ${bare.map(b => b[1]).join(", ")})` : ""}`);
});

// 2. A remote redraw never overwrites an unacknowledged local write, never lands while someone types
//    or holds, and keeps the box being typed in.
{
  const db = read("ops-db.js");
  const calls = db.split("\n").filter(l => /opsDb\.onRemote\(/.test(l) && !/^\s*(\/\/|\*)/.test(l));
  ok(calls.length >= 4 && calls.every(l => /opsRedraw\(\(\) => opsDb\.onRemote\(/.test(l)),
    "every live redraw in ops-db.js goes through opsRedraw (focus, cursor and typed boxes kept)");
  const refresh = body(db, "opsRefresh");
  ok((refresh.match(/opsRefreshWhenFree\(\)/g) || []).length >= 2,
    "opsRefresh checks for typing and gestures before it reads AND when its rows arrive");
  ok(/opsReadIsStale\(mark\)/.test(refresh) && /opsReadIsStale\(opsDb\.instantRead\)/.test(body(db, "opsInstantFinish")),
    "both remote paths drop rows read before a local write landed");
}

// 2b. Bars pinned to the foot follow an iPhone's shifted page (foot-bar.js; Jim, 2026-12-30: the tab
//     bar sat mid-screen after the keyboard closed). Every page loads it; every pinned bar uses the gap.
{
  const withBar = pages.filter(f => f.endsWith(".html") && f !== "search-frame.html" && /src="back-link\.js/.test(read(f)));
  const without = withBar.filter(f => !/src="foot-bar\.js/.test(read(f)));
  ok(withBar.length >= 17 && !without.length, `every page loads foot-bar.js${without.length ? ` (not ${without})` : ""}`);
  const opsCss = read("ops.css"), dashCss = read("dash-search.css");
  ok(/--ops-lift: calc\(var\(--ops-tb\) - var\(--foot-gap, 0px\)\)/.test(opsCss) && /\.ops-more \{[^}]*bottom: calc\(var\(--ops-lift\)/.test(opsCss),
    "the bars above the tab bar move with it");
  [[opsCss, "ops-tabbar"], [dashCss, "dash-tabbar"]].forEach(([css, c]) =>
    ok(new RegExp(`\\.${c} \\{[^}]*position: fixed;[^}]*bottom: calc\\(0px - var\\(--foot-gap`).test(css), `.${c} uses --foot-gap`));
}

// 3. Timers never tear the page down under a finger or a keyboard: an Undo bar's expiry goes
//    through undoExpired (only the bar goes while a box is being typed in).
{
  const mr = read("ops-myroute.html");
  const timers = mr.split("\n").filter(l => /setTimeout\(/.test(l) && /UNDO_MS/.test(l));
  ok(timers.length >= 3 && timers.every(l => !/\brender\(\)/.test(l) && /undoExpired\(\)/.test(l)),
    "My Route's Undo timers end through undoExpired, never a bare render()");
  ok(/function opsGestureBusy\(\)/.test(mr) && /opsGestureDone\(\)/.test(mr),
    "My Route tells live updates when a hold, drag or swipe is under way and when it ends");
}

// 4. Bars a person is using are patched, not replaced (the dropdown just used, the name box).
{
  const assign = read("ops-assign.html"), search = read("ops-search.js");
  ok(!/bar\.innerHTML\s*=/.test(body(assign, "renderBar")) && /opsPatch\(bar,/.test(body(assign, "renderBar")),
    "Assign Routes' bar is patched in place (opsPatch), never redrawn whole");
  ok(/opsPatch\(el\.querySelector\("#ops-s-bar"\)/.test(body(search, "opsSearchDrawBar")), "the search panel's + bar likewise");
  ok(!/focus/i.test(body(assign, "renderBar")) && !/NEW_ROUTE\)[^\n]*focus/i.test(assign) && !/NEW_ROUTE\)[^\n]*focus/i.test(search),
    "+ New Route… never focuses the name box from code (iPhone's closing picker drops the keyboard)");
  ok(/drawnList/.test(body(assign, "renderList")) && /replaceWith/.test(body(assign, "renderList")),
    "Assign Routes' list redraws only the lines that changed (a live update never rebuilds all ~600)");
  ok(/pointerup/.test(assign) && /pointercancel/.test(assign), "Assign ticks on the finger's lift (pointerup), and a scroll cancels it");
  // 2026-12-08: iPhone holds :active until its late click, so a pressed shade drawn with :active sat
  // over the new picked fill (late, flickering). The shade is a class cleared with the tick.
  const css = read("ops.css");
  ok(!/\.ops-pick-line:active/.test(css) && !/[^.]\bops-town-tick:active\s*\{\s*background:\s*#cfe2ff/.test(css)
    && /\.ops-pick-line\.ops-pressing/.test(css) && /classList\.remove\("ops-pressing"\)/.test(assign),
    "Assign's pressed shade is a class cleared on the lift, never :active");
  // My Route: a tap ticks a stop on the lift (dropStop), changing only the lines and the bar
  // (showTicks), and the mouse copies a phone sends after a tap do not press again.
  const mr = read("ops-myroute.html");
  ok(/toggleTick\(/.test(body(mr, "dropStop")) && /showTicks\(\)/.test(body(mr, "dropStop")) && !/render\(\)/.test(body(mr, "showTicks")),
    "My Route ticks a stop on the finger's lift, without redrawing the page");
  ok(/Date\.now\(\) - lastTouch < 1000/.test(mr), "My Route ignores the mouse copies of a tap (or the tick is undone at once)");
  ok(/"touchend", e => \{ lastTouch = Date\.now\(\)/.test(mr),
    "My Route counts the mouse-copy quiet time from the lift (a long hold outlasted it and ticked)");
  const drop = mr.slice(mr.indexOf("function dropStop"), mr.indexOf("function startSwipe"));
  ok(/p\.far <= SLOP/.test(drop) && drop.indexOf("p.far <= SLOP") < drop.indexOf("if (p.group)"),
    "My Route: a stop lifted but never carried moves nothing (a slow tap on a ticked stop gathered the group)");
  ok(/const carried = press && press\.active[^\n]*\n\s*cancelPress\(\);\n\s*if \(carried\) render\(\);/.test(mr),
    "My Route: a second finger mid-drag puts a lifted stack back");
}

// 5. Nothing moves when data arrives or a status changes.
{
  const css = read("ops.css"), dash = read("dash-search.css");
  ok(/\.ops-shared \{[^}]*white-space: nowrap;[^}]*height: 29px;/.test(css),
    "the green banner is one line of fixed height, whatever its status says");
  ok(/html\.ops-member #banner:empty \{[^}]*height: 29px/.test(css) && /classList\.add\("ops-member"\)/.test(read("back-link.js")),
    "a device signed in before keeps the banner's place from the first paint");
  ok(/\.last-updated \{ min-height: 1lh; \}/.test(dash), "the dashboard's Updated line has its height before the data fills it");
  // Sarge, 2026-12-30: going from Assign to My Route, the route name and the stops dropped when Call ▾,
  // then a stop's photos, arrived. Whatever a page reads after drawing starts from this device's copy.
  ok(/\.page-name\[data-named\]:empty \{ display: block; \}/.test(dash),
    "the page name's kept row really shows (dashboard.css hides an empty one)");
  ok(/#nav:empty \{[^}]*height: calc\(57px/.test(css) && /\.ops-hdr-bar \{[^}]*min-height: 56px/.test(css)
    && /#nav:empty \{ height: calc\(69px/.test(css) && /\.ops-hdr-bar \{ min-height: 68px/.test(css),
    "the header's place is kept before it is drawn, at its own height (phone and computer)");
  ok(/\.ops-drive-head \{ min-height: 31px/.test(css) && /\.ops-call-office > \.btn \{ height: 31px/.test(css),
    "an open route's title row is as tall as Call ▾ before it is there");
  const mr = read("ops-myroute.html"), cust = read("ops-customer.html"), inact = read("ops-inactive.html"), db = read("ops-db.js");
  const before = (src, a, b) => src.indexOf(a) > 0 && src.indexOf(a) < src.lastIndexOf(b);
  ok(before(mr, "officePhones = opsKeptOfficePhones()", "\n  render();"), "Call ▾ is in My Route's first draw");
  ok(before(cust, "contacts = opsContactsKept(id)", "\n  render();\n  opsPageMark"), "a customer's other phones are in the first draw");
  ok(before(inact, "const endings = opsLoadEndings()", "\n  render();\n  // The Why?"), "Inactive's endings are in the first draw");
  ok(/opsPhotosAhead\(/.test(body(db, "opsKeepRows")) && /"route-stops" && result !== "failed"\) opsPhotosAhead/.test(db),
    "a stop just put on a route has its photos' place read ahead");
  ok(/OPS_LATE_KEY = "bbb-ops-rows/.test(db) && /OPS_TIME_KEY, OPS_LATE_KEY/.test(db), "those copies go with Sign out, on both sign-out paths");
  pages.filter(f => f.endsWith(".html") && /renderPageName\(/.test(read(f))).forEach(f =>
    ok(/id="page-name" data-named/.test(read(f)), `${f}: its page name's row is kept from the first paint (data-named)`));
}

// 6. A double tap is one entry where a press logs something (Outgoing's truck buttons, Schmutz).
ok(/again\(`truck:/.test(read("ops-outgoing.html")) && /again\(`schmutz:/.test(read("ops-outgoing.html")),
  "Outgoing ignores a second press of the same entry within 1.5 s");

// The time clock's one button is Punch In, then Punch Out: a double tap must not do both.
ok(/Date\.now\(\) - lastPunch < 1500/.test(read("ops-time.html")) && /function opsGestureBusy\(\)/.test(read("ops-time.html")),
  "Time Clock ignores a second punch within 1.5 s, and holds redraws while the rollers or the form are open");

// A tap that opens a page shows at once (Sarge, 2026-12-17: a search row opened its customer after a
// long wait with no sign of the tap). Every kind of row in OPS_PRESS has a pressed look, light and dark,
// and no double-tap wait; the search's tappable rows are on the list.
{
  const common = read("ops-common.js"), css = read("ops.css"), dark = read("dash-search.css"), search = read("ops-search.js");
  const list = (common.match(/const OPS_PRESS = "([^"]+)"/) || [])[1] || "";
  const kinds = list.split(",").map(x => x.trim()).filter(Boolean);
  ok(kinds.length >= 3, `OPS_PRESS lists the pressable rows (${kinds.join(" | ")})`);
  kinds.forEach(k => {
    const cls = k.startsWith("[") ? k : k.split("[")[0];
    ok(css.includes(`${cls}.ops-pressed`), `ops.css gives ${cls} a pressed look`);
  });
  ok(/\.dash-frame \.ops-s-row\.ops-pressed/.test(dark) && /\.dash-frame \.ops-s-link\.ops-pressed/.test(dark),
    "dash-search.css gives the dark search's rows a pressed look");
  ok(/\.ops-s-row\[data-s-row\], \.ops-s-link \{ touch-action: manipulation/.test(css), "search rows: no double-tap wait");
  ok(/class="ops-s-row[^"]*" data-s-row=|ops-s-row\$\{[^`]*data-s-row=/.test(search) && /class="ops-s-link"/.test(search),
    "the search's customer and link rows carry the classes OPS_PRESS matches");
  ok(/opsPressClear\(\); opsSearchPick/.test(search), "a row tap that only closes the + bar drops the grey");
  ok(/addEventListener\("pagehide", opsPressClear\)/.test(common) && /addEventListener\("pageshow", opsPressClear\)/.test(common),
    "the grey goes when the page leaves or comes back by Back");
}

console.log(fails ? `\n${fails} FAILURE(S)` : "\nALL CHECKS PASSED");
process.exit(fails ? 1 : 0);
