#!/usr/bin/env node
//
// about.html quotes the projection model's constants. Each quoted number is
// wrapped in <b data-const="file NAME">, and this suite reads NAME from that
// Python file and fails when the page no longer matches the code. It also
// keeps the public page free of private material, and checks the nav links.
//
//   node tests/about_test.js

const fs = require("fs");
const path = require("path");

process.chdir(path.join(__dirname, ".."));

let failures = 0;
let passes = 0;
function ok(cond, label) {
  if (cond) passes++;
  else { failures++; console.log(`FAIL  ${label}`); }
}

const FILES = {
  builder: "analysis/build_projection_table.py",
  seasonal: "analysis/seasonal_open.py",
  fringe: "analysis/build_fringe_seasonal_candidates.py",
  scorer: "analysis/seasonality_score.py",
  scraper: "oil_scraper.py",
};
const sources = Object.fromEntries(Object.entries(FILES).map(([k, f]) => [k, fs.readFileSync(f, "utf8")]));

/** A module-level NAME = <literal or another NAME> from a Python source. */
function pyConst(file, name, depth = 0) {
  const m = sources[file].match(new RegExp(`^${name}\\s*=\\s*([^#\\n]+)`, "m"));
  if (!m) throw new Error(`${FILES[file]}: no ${name}`);
  const raw = m[1].trim();
  if (/^"[^"]*"$/.test(raw)) return raw.slice(1, -1);
  if (/^-?[\d.]+$/.test(raw)) return Number(raw);
  if (/^[A-Z_]+$/.test(raw) && depth < 3) return pyConst(file, raw, depth + 1);
  throw new Error(`${FILES[file]}: ${name} = ${raw} is not a literal`);
}

/**
 * One number from a dict constant: NAME|key|index for a tuple value (key quoted or an
 * identifier), NAME|key for a plain number under a number key (MONTH_FACTORS).
 */
function pyDictEntry(file, name, key, index) {
  const src = sources[file];
  if (index === undefined && /^\d+$/.test(key)) {
    const one = src.match(new RegExp(`^${name}\\s*=\\s*\\{([^}]*)\\}`, "m"));
    if (!one) throw new Error(`${FILES[file]}: no ${name}`);
    const hit = one[1].match(new RegExp(`(?:^|[,\\s])${key}\\s*:\\s*(-?[\\d.]+)`));
    if (!hit) throw new Error(`${FILES[file]}: ${name} has no ${key}`);
    return Number(hit[1]);
  }
  const start = src.search(new RegExp(`^${name}\\s*=\\s*\\{`, "m"));
  if (start < 0) throw new Error(`${FILES[file]}: no ${name}`);
  const body = src.slice(start, src.indexOf("\n}", start));
  const keyText = /^[A-Z_]+$/.test(key) ? key : JSON.stringify(key);
  const line = body.split("\n").find(l => l.trim().startsWith(keyText + ":"));
  if (!line) throw new Error(`${FILES[file]}: ${name} has no ${keyText}`);
  const tuple = line.match(/\(([^)]*)\)/)[1].split(",").map(Number);
  return tuple[Number(index)];
}

const html = fs.readFileSync("about.html", "utf8");
const body = html.replace(/<!--[\s\S]*?-->/g, "");
const tags = [...body.matchAll(/<b data-const="([^"]+)"(?: data-scale="([\d.]+)")?>([^<]*)<\/b>/g)];
ok(tags.length >= 60, `about.html tags its quoted constants (${tags.length} found)`);
ok(!/data-const="[^"]+"[^>]*>[^<]*<(?!\/b>)/.test(html), "every data-const tag holds plain text");

for (const [, ref, scale, text] of tags) {
  const cut = ref.indexOf(" ");
  const file = ref.slice(0, cut), spec = ref.slice(cut + 1);
  let expected;
  try {
    const [name, key, index] = spec.split("|");
    expected = key === undefined ? pyConst(file, name) : pyDictEntry(file, name, key, index);
  } catch (err) {
    ok(false, `${ref}: ${err.message}`);
    continue;
  }
  if (typeof expected === "string") {
    ok(text === expected, `${ref}: page says ${text}, code says ${expected}`);
    continue;
  }
  const shown = Number(text.replace(/[,×%\s]/g, ""));
  const want = expected * (scale ? Number(scale) : 1);
  ok(Math.abs(shown - want) < 1e-9, `${ref}: page says ${text}, code says ${want}`);
}

// The worked examples follow from the constants the page quotes.
const k = pyConst("builder", "SPARSITY_K"), f = pyConst("builder", "CYCLE_FACTOR");
const s = k / (k + 12), w = s * Math.min(1, 30 / 30);
ok((f * ((1 - w) * 60 + w * 70)).toFixed(1) === "66.6" && html.includes("<strong>66.6 gal</strong>"),
  "the main example still works out to 66.6 gal");
// The month factor table's "× 1.04 =" column is the factor times CYCLE_FACTOR.
for (const [, factor, product] of html.matchAll(
    /data-const="builder MONTH_FACTORS\|\d+">([\d.]+)<\/b><\/td><td class="num">([\d.]+)<\/td>/g)) {
  ok(Number(product) === Number((f * Number(factor)).toFixed(3)),
    `month factor ${factor} × ${f} is ${(f * Number(factor)).toFixed(3)}, page says ${product}`);
}
const w2 = s * 10 / 30;
ok((75 + f * ((1 - w2) * 20 + w2 * 70)).toFixed(1) === "102.7" && html.includes("<strong>102.7 gal</strong>"),
  "the Oil Left example still works out to 102.7 gal");

// Public page: the HTML is readable without signing in.
const text = body;
[/\.php\b/i, /uploads\//i, /supabase\.co/i, /service[_ ]key/i, /row level security|\bRLS\b/i, /secret/i,
 /\bphone:\s*\d/i, /\d{3}[-.\s]\d{3}[-.\s]\d{4}/, /\b\d{2,5}\s+\w+\s+(Street|St|Road|Rd|Ave|Avenue)\b/]
  .forEach(re => ok(!re.test(text), `about.html has no ${re}`));

// The nav links it, after Ops.
const utils = fs.readFileSync("dashboard-utils.js", "utf8");
ok(/nav-ops[\s\S]{0,200}href: "about\.html", label: "About"/.test(utils), "the dashboard nav ends with About");
ok(/class="nav-ops">Ops<\/a>\s*<a href="about\.html">About<\/a>/.test(fs.readFileSync("index.html", "utf8")),
  "the homepage's inline nav ends with About");
ok(/key: "about", label: "About", href: "about\.html"/.test(fs.readFileSync("ops-common.js", "utf8")),
  "the Ops menu links About");
const proj = fs.readFileSync("projections.html", "utf8");
ok(/<a class="jump-link" href="about\.html#model">How the projections are made →<\/a>/.test(proj),
  "projections.html links About as a jump link beside the live test one (Sarge, 2026-11-30)");

console.log(`${passes} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
