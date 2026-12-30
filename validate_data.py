#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Data contract validator (Phase 2).

The dashboard is a static site: index.html reads oil_data.json and
vermont_towns.geojson straight off disk. Nothing at runtime checks that those
files actually agree with each other, so a bad export can look completely
normal in the browser while quietly showing wrong numbers.

This script is that check. It answers, in plain language:

  * Are the data files readable and shaped the way the page expects?
  * How fresh is the data?
  * Do the summary totals actually add up to each other?
  * Will every town in the data color in on the map?
  * Is the page still loading static files, and is it loading FRESH ones?

How to read the output
----------------------
  PASS  this is fine
  WARN  not broken, but worth knowing about
  FAIL  this will show wrong or missing data on the site
  INFO  a number for context; nothing to judge

Run:
    python3 validate_data.py

Exit code is 0 unless there is at least one FAIL, so WARNs never break CI.

Related: check_town_mismatches.py goes deeper on town-name normalization
specifically. This script is the broader whole-contract check.
"""

import collections
import json
import os
import re
import sys

from check_town_mismatches import load_geojson_towns
from oil_scraper import COUNTY_MAP, OUT_OF_STATE_BY_CUSTOMER, OUT_OF_STATE_CITIES, REGION_NAMES  # noqa: F401
from oil_scraper import OTHER_REGION   # the catch-all: "Falcor" since 2026-11-30, "Other" before
from oil_scraper import _out_of_state_place

DATA_PATH = "oil_data.json"
GEOJSON_PATH = "vermont_towns.geojson"
INDEX_PATH = "index.html"
CSV_PATH = "oil_collections_raw.csv"

# How stale the newest collection date can get before we mention it.
STALE_AFTER_DAYS = 21
CAPACITY_CACHE_PATH = "capacity_cache.csv"


# ─────────────────────────────────────────────
# Tiny reporting helpers
# ─────────────────────────────────────────────

class Report:
    """Collects PASS/WARN/FAIL lines and remembers the worst outcome."""

    def __init__(self):
        self.passes = 0
        self.warns = 0
        self.fails = 0

    def section(self, number, title):
        print(f"\n{'─' * 74}")
        print(f"{number}. {title}")
        print("─" * 74)

    def ok(self, message):
        self.passes += 1
        print(f"  PASS  {message}")

    def warn(self, message):
        self.warns += 1
        print(f"  WARN  {message}")

    def fail(self, message):
        self.fails += 1
        print(f"  FAIL  {message}")

    def info(self, message):
        print(f"  INFO  {message}")

    def detail(self, message):
        print(f"        {message}")


def gallons_of(rows):
    """Sum the 'gallons' field over a list of dict rows."""
    return sum(row.get("gallons", 0) for row in rows)


def check_numeric(report, label, rows, fields):
    """Every named field must be a real number, not a string."""
    bad = []
    for row in rows[:2000]:          # a sample is enough to catch a type bug
        for field in fields:
            value = row.get(field)
            if value is not None and not isinstance(value, (int, float)):
                bad.append((field, value))
    if bad:
        field, value = bad[0]
        report.fail(
            f"{label}: {len(bad)} value(s) are not numbers "
            f"(e.g. {field}={value!r}, type {type(value).__name__})."
        )
        report.detail("A numpy type slipping through json.dump causes this.")
    else:
        report.ok(f"{label}: numeric fields are numbers, not strings.")


# ─────────────────────────────────────────────
# Checks
# ─────────────────────────────────────────────

def check_1_json_valid(report):
    report.section(1, "oil_data.json is valid JSON")

    if not os.path.exists(DATA_PATH):
        report.fail(f"{DATA_PATH} does not exist. Run: python3 oil_scraper.py")
        return None

    try:
        with open(DATA_PATH) as f:
            data = json.load(f)
    except json.JSONDecodeError as exc:
        report.fail(f"{DATA_PATH} is not valid JSON: {exc}")
        return None

    size_mb = os.path.getsize(DATA_PATH) / 1_000_000
    report.ok(f"{DATA_PATH} parsed cleanly ({size_mb:.2f} MB, "
              f"{len(data)} top-level fields).")

    # The page breaks outright without these.
    required = [
        "last_updated", "monthly_by_town", "monthly_by_county",
        "yearly_totals", "all_time_total", "current_year_total",
        "customer_count",
    ]
    missing = [k for k in required if k not in data]
    if missing:
        report.fail(f"index.html needs these missing field(s): {missing}")
    else:
        report.ok("All fields index.html depends on are present.")

    # Added in Phase 2 so future pages can be built from this file.
    added = [
        "monthly_totals", "collections_file", "monthly_by_region",
        "yearly_by_region", "region_names",
    ]
    absent = [k for k in added if k not in data]
    if absent:
        report.warn(f"Phase 2 field(s) not exported yet: {absent}")
    else:
        report.ok(f"All {len(added)} Phase 2 contract fields are present.")

    return data


def check_2_geojson(report):
    report.section(2, "vermont_towns.geojson is a valid FeatureCollection")

    if not os.path.exists(GEOJSON_PATH):
        report.fail(f"{GEOJSON_PATH} does not exist.")
        return set()

    try:
        with open(GEOJSON_PATH) as f:
            geo = json.load(f)
    except json.JSONDecodeError as exc:
        report.fail(f"{GEOJSON_PATH} is not valid JSON: {exc}")
        return set()

    if geo.get("type") != "FeatureCollection":
        report.fail(f"type is {geo.get('type')!r}, expected 'FeatureCollection'.")
        return set()

    features = geo.get("features") or []
    if not features:
        report.fail("FeatureCollection contains no features.")
        return set()

    towns = load_geojson_towns(GEOJSON_PATH)
    report.ok(f"Valid FeatureCollection with {len(features)} features.")

    # index.html joins on TOWNNAMEMC, so that property specifically must exist.
    without_name = sum(
        1 for f in features if not f.get("properties", {}).get("TOWNNAMEMC")
    )
    if without_name:
        report.fail(f"{without_name} feature(s) have no TOWNNAMEMC property; "
                    "index.html joins town names on that property.")
    else:
        report.ok(f"All features have TOWNNAMEMC ({len(towns)} distinct names).")

    return towns


def load_collections_payload(data):
    """Read the whole detail file without reporting anything. Returns {} on any
    problem; check 5 is what actually reports on it."""
    path = data.get("collections_file")
    if not path or not os.path.exists(path):
        return {}
    try:
        with open(path) as f:
            return json.load(f)
    except (json.JSONDecodeError, OSError):
        return {}


def load_collections(data):
    return load_collections_payload(data).get("records", [])


def check_3_latest_date(report, data, coll):
    report.section(3, "Latest collection date")

    dates = []
    if coll:
        dates = [r["date"] for r in coll if r.get("date")]
    elif os.path.exists(CSV_PATH):
        import csv
        with open(CSV_PATH) as f:
            dates = [r["date"] for r in csv.DictReader(f) if r.get("date")]

    if not dates:
        report.warn("No collection dates available to check.")
        return

    latest = max(dates)[:10]
    report.info(f"Latest collection date: {latest}")

    from datetime import date
    try:
        y, m, d = (int(x) for x in latest.split("-"))
        age = (date.today() - date(y, m, d)).days
    except ValueError:
        report.warn(f"Could not parse {latest!r} as a date.")
        return

    if age > STALE_AFTER_DAYS:
        report.warn(f"Newest record is {age} days old "
                    f"(over the {STALE_AFTER_DAYS}-day threshold). "
                    "Has the nightly scrape been running?")
    else:
        report.ok(f"Data is current — newest record is {age} day(s) old.")

    if data.get("last_updated"):
        report.info(f"oil_data.json last written: {data['last_updated'][:19]}")


def check_4_latest_month(report, data):
    report.section(4, "Latest month and month total")

    monthly = data.get("monthly_totals")
    if not monthly:
        report.warn("monthly_totals is not present — cannot report a "
                    "month total directly from the contract.")
        return

    check_numeric(report, "monthly_totals", monthly, ["gallons"])

    latest = max(monthly, key=lambda r: r["month"])
    report.info(f"Latest month: {latest['month']}  "
                f"{latest['gallons']:,} gallons")
    report.info(f"{len(monthly)} months of history "
                f"({min(r['month'] for r in monthly)} to {latest['month']}).")


def check_5_collections_rows(report, data):
    report.section(5, "collections detail records")

    path = data.get("collections_file")
    if not path:
        report.warn("No collections_file field — per-record detail is not "
                    "exported. Future detail pages would have no source.")
        return None

    if not os.path.exists(path):
        report.fail(f"collections_file points to {path!r}, which does not "
                    "exist. Run: python3 oil_scraper.py")
        return None

    try:
        with open(path) as f:
            payload = json.load(f)
    except json.JSONDecodeError as exc:
        report.fail(f"{path} is not valid JSON: {exc}")
        return None

    rows = payload.get("records", [])
    size_mb = os.path.getsize(path) / 1_000_000
    report.ok(f"{path}: {len(rows):,} records ({size_mb:.1f} MB).")

    declared = data.get("collections_count")
    if declared is not None and declared != len(rows):
        report.fail(f"collections_count says {declared:,} but {path} holds "
                    f"{len(rows):,} records.")
    elif declared is not None:
        report.ok(f"collections_count matches the file ({declared:,}).")

    check_numeric(report, "collections", rows, ["gallons", "year", "customer_id"])
    return rows


def check_6_monthly_totals_match(report, data, coll):
    report.section(6, "monthly_totals equals the sum of collections")

    monthly = data.get("monthly_totals")
    if not monthly or not coll:
        report.warn("Skipped — needs both monthly_totals and collections.")
        return

    from_coll = collections.Counter()
    for row in coll:
        from_coll[row["month"]] += row["gallons"]

    from_json = {row["month"]: row["gallons"] for row in monthly}

    mismatches = []
    for month in sorted(set(from_coll) | set(from_json)):
        a, b = from_json.get(month, 0), from_coll.get(month, 0)
        if a != b:
            mismatches.append((month, a, b))

    if mismatches:
        report.fail(f"{len(mismatches)} month(s) disagree between "
                    "monthly_totals and collections:")
        for month, a, b in mismatches[:10]:
            report.detail(f"{month}  monthly_totals={a:,}  collections={b:,}")
        if len(mismatches) > 10:
            report.detail(f"... and {len(mismatches) - 10} more")
    else:
        report.ok(f"All {len(from_json)} months agree exactly "
                  f"({sum(from_json.values()):,} gallons).")


def check_7_town_names(report, data, geo_towns):
    report.section(7, "monthly_by_town names match GeoJSON TOWNNAMEMC")

    rows = data.get("monthly_by_town") or []
    if not rows:
        report.fail("monthly_by_town is empty — the map will be blank.")
        return

    check_numeric(report, "monthly_by_town", rows, ["gallons"])

    names = {row.get("geo_town") or row.get("city") for row in rows}
    names.discard(None)
    names.discard("")

    unmatched = sorted(n for n in names if n not in geo_towns)
    if unmatched:
        report.fail(f"{len(unmatched)} town name(s) match no polygon and will "
                    "silently draw as zero on the map:")
        for name in unmatched:
            lost = gallons_of([r for r in rows
                               if (r.get("geo_town") or r.get("city")) == name])
            report.detail(f"{name!r:<30} {lost:>9,} gal at stake")
    else:
        report.ok(f"All {len(names)} town names in monthly_by_town match "
                  "a Vermont polygon.")

    report.info(f"{len(names)} of {len(geo_towns)} Vermont towns have data.")


def check_8_remaining_mismatches(report, data, geo_towns, coll):
    report.section(8, "Remaining town mismatches and out-of-state handling")

    unmapped = data.get("unmapped_total")
    if unmapped is not None:
        report.info(f"unmapped_total (kept in raw data, off the map): "
                    f"{unmapped:,} gallons")

    oos = data.get("out_of_state_total")
    if oos is not None:
        report.info(f"out_of_state_total (non-Vermont counties): {oos:,} gallons")

    if not coll:
        report.warn("Skipped per-record mismatch scan — collections not available.")
        return

    # An empty geo_town is expected for genuinely out-of-state places, and a bug
    # for anything else. Separate the two so real problems are not buried.
    expected_blank = collections.Counter()
    unexpected_blank = collections.Counter()
    wrong_name = collections.Counter()

    for row in coll:
        town = (row.get("geo_town") or "").strip()
        city = row.get("city") or ""
        gallons = row.get("gallons", 0)

        if not town:
            # A customer listed out of state by id counts under its place.
            place = _out_of_state_place(row.get("customer_id"))   # the registry or a site town edit
            if place:
                expected_blank[place] += gallons
            elif city in OUT_OF_STATE_CITIES:
                expected_blank[city] += gallons
            else:
                unexpected_blank[city] += gallons
        elif town not in geo_towns:
            wrong_name[town] += gallons

    if expected_blank:
        report.ok(f"{len(expected_blank)} known out-of-state place(s) correctly "
                  f"excluded from the map "
                  f"({sum(expected_blank.values()):,} gallons):")
        for city, gal in expected_blank.most_common():
            report.detail(f"{city!r:<22} {gal:>9,} gal  "
                          f"({COUNTY_MAP.get(city, 'Out-of-State' if ', ' in city else 'Unknown')})")

    if unexpected_blank:
        report.fail(f"{len(unexpected_blank)} place(s) have no geo_town but are "
                    "not on the known out-of-state list:")
        for city, gal in unexpected_blank.most_common(15):
            report.detail(f"{city!r:<22} {gal:>9,} gal")
    else:
        report.ok("Every record without a geo_town is a known out-of-state place.")

    if wrong_name:
        report.fail(f"{len(wrong_name)} geo_town value(s) match no polygon:")
        for town, gal in wrong_name.most_common(15):
            report.detail(f"{town!r:<22} {gal:>9,} gal")
    else:
        report.ok("Every non-empty geo_town matches an official Vermont town.")

    # A Vermont-mapped record sitting in an out-of-state county means the two
    # summaries on the page contradict each other.
    conflict = collections.Counter()
    for row in coll:
        if (row.get("geo_town") or "").strip() and \
                str(row.get("county", "")).startswith("Out-of-State"):
            conflict[(row["city"], row["county"], row["geo_town"])] += row["gallons"]
    if conflict:
        report.warn(f"{len(conflict)} place(s) are drawn on the Vermont map but "
                    "counted as out-of-state in the county summary:")
        for (city, county, town), gal in conflict.most_common():
            report.detail(f"{city!r} -> map:{town!r}  county:{county!r}  {gal:,} gal")
    else:
        report.ok("No record is mapped to Vermont while counted as out-of-state.")


def check_9_geo_town_present(report, coll):
    report.section(9, "collections include geo_town")

    if not coll:
        report.warn("Skipped — collections not available.")
        return

    if "geo_town" not in coll[0]:
        report.fail("collections records have no geo_town field; a detail page "
                    "could not roll places up to official towns.")
        return

    blank = sum(1 for r in coll if not (r.get("geo_town") or "").strip())
    report.ok(f"geo_town present on all {len(coll):,} records "
              f"({blank:,} intentionally blank for non-Vermont places).")

    if "city" in coll[0]:
        report.ok("Original raw 'city' value is preserved alongside geo_town.")
    else:
        report.warn("Raw 'city' value is not preserved in collections.")


def check_10_active_status(report, coll):
    report.section(10, "Source-site active/inactive status")

    if not coll:
        report.warn("Skipped — collections not available.")
        return

    if "is_active" not in coll[0]:
        report.warn("No is_active field. Source-site status is not captured yet.")
        report.detail("Next scrape will add it; see the note below.")
        return

    known = [r for r in coll if r.get("is_active") is not None]
    if not known:
        report.warn("is_active field exists but is null on every record.")
        report.detail("Status can only be captured during a live scrape. Run")
        report.detail("`python3 oil_scraper.py --rescrape`, or wait for the")
        report.detail("nightly job, to backfill it.")
        report.detail("Do NOT infer status from the last pickup date.")
        return

    active = sum(1 for r in known if r["is_active"])
    report.ok(f"Status captured on {len(known):,} of {len(coll):,} records.")
    report.info(f"{active:,} active / {len(known) - active:,} inactive records.")


def check_11_static_fetches(report, text):
    report.section(11, "Frontend loads static files, not Flask API routes")

    if text is None:
        report.fail(f"{INDEX_PATH} not found.")
        return []

    fetches = re.findall(r"""fetch\(\s*[`'"]([^`'"]+)[`'"]""", text)
    if not fetches:
        report.fail("No fetch() calls found in index.html.")
        return []

    api_like = [u for u in fetches
                if u.startswith(("/api", "http://", "https://")) or "/api/" in u]
    if api_like:
        report.fail("These look like server routes, not static files. "
                    "GitHub Pages cannot serve them:")
        for url in api_like:
            report.detail(url)
    else:
        report.ok(f"All {len(fetches)} fetch(es) use relative static paths.")

    for url in fetches:
        base = url.split("?")[0]
        exists = "found" if os.path.exists(base) else "MISSING"
        report.detail(f"{url:<40} -> {base} ({exists})")
        if not os.path.exists(base):
            report.fail(f"index.html fetches {base!r}, which is not in the repo.")

    return fetches


def check_12_cache_busting(report, fetches, text):
    report.section(12, "Frontend fetches are cache-busted")

    if not fetches:
        report.warn("Skipped — no fetch calls to inspect.")
        return

    plain = [u for u in fetches if "?" not in u]
    if plain:
        report.fail(f"{len(plain)} fetch(es) have no cache-busting query "
                    "string. The nightly job rewrites these same URLs, so "
                    "returning visitors can be served stale data:")
        for url in plain:
            report.detail(url)
    else:
        report.ok(f"All {len(fetches)} fetch(es) carry a query string.")

    # A hardcoded ?v=1 would pass the check above but never change, so confirm
    # the value is generated at page load.
    if text and "Date.now()" in text:
        report.ok("Cache-buster is generated at page load (Date.now()).")
    elif not plain:
        report.warn("Query strings look hardcoded — they will not change when "
                    "the nightly job rewrites the data files.")


def check_quantity_rule(report, coll):
    report.section("Q", "Counted-quantity rule")

    from oil_scraper import EMPTY_QTYS

    expected = {0, 1, 2, 3}
    if set(EMPTY_QTYS) == expected:
        report.ok(f"EMPTY_QTYS is {sorted(EMPTY_QTYS)} — unchanged.")
    else:
        report.fail(f"EMPTY_QTYS is {sorted(EMPTY_QTYS)}, expected {sorted(expected)}. "
                    "Counted gallons would move.")

    if 4 in EMPTY_QTYS:
        report.fail("4 is excluded. 4-gallon pickups must stay counted as 4.")
    else:
        report.ok("4 is NOT excluded — 4-gallon pickups stay counted as 4.")

    if not coll:
        report.warn("Skipped record scan — collections not available.")
        return

    smallest = min(r.get("gallons", 0) for r in coll)
    if smallest >= 4:
        report.ok(f"Lowest retained quantity is {smallest} — the retained records "
                  "are the qualifying-pickup set (gallons >= 4).")
    else:
        report.fail(f"Lowest retained quantity is {smallest}, below 4.")

    fours = sum(1 for r in coll if r.get("gallons") == 4)
    report.info(f"{fours} record(s) at exactly 4 gallons, counted as 4 (not rounded).")

    check_non_pickups(report, coll)


def check_non_pickups(report, coll):
    """
    oil_non_pickups.csv keeps the EMPTY_QTYS entries the totals drop, and the
    projection restarts its oil clock at RESET_QTYS among them. Its copy of
    RESET_QTYS lives in analysis/build_projection_table.py and must match.
    """
    import csv
    import re
    from oil_scraper import EMPTY_QTYS, NON_PICKUP_FILE, RESET_QTYS, is_non_pickup

    if not set(RESET_QTYS) <= set(EMPTY_QTYS):
        report.fail(f"RESET_QTYS {sorted(RESET_QTYS)} is not inside EMPTY_QTYS.")

    with open(os.path.join("analysis", "build_projection_table.py")) as f:
        builder = f.read()
    m = re.search(r"^RESET_QTYS = \{([\d, ]*)\}", builder, re.M)
    copy = {int(x) for x in m.group(1).split(",") if x.strip()} if m else None
    if copy == set(RESET_QTYS):
        report.ok(f"RESET_QTYS {sorted(RESET_QTYS)} matches the projection builder's copy.")
    else:
        report.fail(f"RESET_QTYS is {sorted(RESET_QTYS)} in oil_scraper.py but "
                    f"{sorted(copy) if copy is not None else 'missing'} in the builder.")

    path = NON_PICKUP_FILE
    if not os.path.exists(path):
        report.warn(f"{NON_PICKUP_FILE} missing — the projection applies no empty-check resets.")
        return
    with open(path, newline="") as f:
        rows = list(csv.DictReader(f))
    bad = [r for r in rows if not is_non_pickup(int(r["qty"]), r["date"])]
    if bad:
        report.fail(f"{len(bad)} row(s) in {NON_PICKUP_FILE} are not codes "
                    f"(0-3, or a closing 7 from CLOSING_FROM), e.g. {bad[0]}.")
    else:
        report.ok(f"{NON_PICKUP_FILE}: {len(rows):,} entries, all codes (0-3, closing 7).")

    if coll:
        closing = [r for r in coll if is_non_pickup(r.get("gallons"), r.get("date", ""))]
        if closing:
            report.fail(f"{len(closing)} closing 7(s) counted as a pickup, e.g. {closing[0].get('customer_id')} "
                        f"on {str(closing[0].get('date'))[:10]}.")
        else:
            report.ok("No closing 7 (CLOSING_FROM on) is counted as a pickup.")

    if coll:
        pickup_days = {(r.get("customer_id"), str(r.get("date", ""))[:10]) for r in coll}
        same_day = sum(1 for r in rows if int(r["qty"]) in RESET_QTYS
                       and (int(r["customer_id"]), r["date"]) in pickup_days)
        if same_day:
            report.warn(f"{same_day} empty check(s) fall on the same day as a pickup "
                        "for that customer; the pickup wins (clock starts at it).")
        else:
            report.ok("No empty check shares a day with a pickup for the same customer.")


def check_oil_left(report, coll):
    """
    oil_left.csv: gallons drivers saw left in a barrel and did not collect,
    exported nightly from the shared database (supabase_sync.py
    --export-oil-left) for the projections. Never a collection. Customer id,
    day and gallons only: nothing private belongs in it.
    """
    import csv
    from datetime import date
    report.section("OL", "Oil Left export")
    path = "oil_left.csv"
    if not os.path.exists(path):
        report.fail(f"{path} missing; the nightly commits it, and the projections read it.")
        return
    with open(path, newline="") as f:
        reader = csv.DictReader(f)
        header = reader.fieldnames
        rows = list(reader)
    if header != ["customer_id", "date", "gallons_left"]:
        report.fail(f"{path} has columns {header}; expected customer_id, date, gallons_left only.")
        return
    bad, seen, dupes = [], set(), 0
    for r in rows:
        try:
            cid, day, gal = int(r["customer_id"]), date.fromisoformat(r["date"]), int(r["gallons_left"])
        except (TypeError, ValueError):
            bad.append(r)
            continue
        if gal < 0:
            bad.append(r)
        dupes += (cid, day) in seen
        seen.add((cid, day))
    if bad:
        report.fail(f"{len(bad)} row(s) in {path} are not a whole id, a date and gallons >= 0, e.g. {bad[0]}.")
    if dupes:
        report.fail(f"{dupes} customer-day(s) appear twice in {path}; the database keeps one per day.")
    if not bad and not dupes:
        report.ok(f"{path}: {len(rows)} check(s), one per customer and day.")
    if coll and rows and not bad:
        pickup_days = {(r.get("customer_id"), str(r.get("date", ""))[:10]) for r in coll}
        on_pickup = sum(1 for r in rows if (int(r["customer_id"]), r["date"]) in pickup_days)
        report.ok(f"{on_pickup} of {len(rows)} fall on a pickup day (left after a part pickup); "
                  "the rest are checks at stops not collected.")


def check_thefts(report):
    """
    thefts.csv: thefts marked on the site, exported nightly from the shared
    database (supabase_sync.py --export-thefts); the builder reads each as a
    confirmed theft. Customer id, day and gallons collected only: never the note.
    """
    import csv
    from datetime import date
    report.section("TH", "Thefts export")
    path = "thefts.csv"
    if not os.path.exists(path):
        report.fail(f"{path} missing; the nightly commits it, and the projections read it.")
        return
    with open(path, newline="") as f:
        reader = csv.DictReader(f)
        header = reader.fieldnames
        rows = list(reader)
    if header != ["customer_id", "date", "collected"]:
        report.fail(f"{path} has columns {header}; expected customer_id, date, collected only.")
        return
    bad = []
    for r in rows:
        try:
            if int(r["collected"]) < 0:
                raise ValueError
            int(r["customer_id"]), date.fromisoformat(r["date"])
        except (TypeError, ValueError):
            bad.append(r)
    if bad:
        report.fail(f"{len(bad)} row(s) in {path} are not a whole id, a date and gallons >= 0, e.g. {bad[0]}.")
    else:
        report.ok(f"{path}: {len(rows)} theft(s) marked on the site.")


def check_site_edits(report, geo_towns, data=None):
    """
    customer_edits.csv: names, towns and capacities edited on the site's
    customer page, exported nightly (supabase_sync.py --export-site-edits) for
    the scraper and the projection builder, with the projection type and its
    season. Ids, names, towns and capacities
    only: an address or phone never belongs in it. A town is an official
    Vermont town on the map or "Place, ST".
    """
    import csv
    import re
    from datetime import date
    report.section("SE", "Customer page edits")
    path = "customer_edits.csv"
    if not os.path.exists(path):
        report.fail(f"{path} missing; the nightly commits it, and the scraper and builder read it.")
        return
    with open(path, newline="") as f:
        reader = csv.DictReader(f)
        header = reader.fieldnames
        rows = list(reader)
    from oil_scraper import SITE_THEMES
    expected = ["customer_id", "name", "town", "capacity", "region", "themes", "status", "status_since",
                "model", "season"]
    if header != expected:
        report.fail(f"{path} has columns {header}; expected {', '.join(expected)} only.")
        return
    regions = set((data or {}).get("region_names", [])) - set((data or {}).get("theme_regions", []))
    odd = []
    for r in rows:
        region, themes, status, since = r["region"].strip(), r["themes"].strip(), r["status"].strip(), r["status_since"].strip()
        if region and regions and region not in regions:
            odd.append(f"{r['customer_id']}: region {region!r}")
        if themes and themes != "none" and any(t not in SITE_THEMES for t in themes.split(";")):
            odd.append(f"{r['customer_id']}: themes {themes!r}")
        if status not in ("", "inactive", "closed_season", "open") or bool(status) != bool(since):
            odd.append(f"{r['customer_id']}: status {status!r} since {since!r}")
        if since:
            try:
                date.fromisoformat(since)
            except ValueError:
                odd.append(f"{r['customer_id']}: status since {since!r}")
        model, season = r["model"].strip(), r["season"].strip()
        if model not in ("", "will_call", "seasonal", "event") or (model == "seasonal") != bool(season) \
                or (season and not re.fullmatch(r"(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)-"
                                                r"(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)", season)):
            odd.append(f"{r['customer_id']}: projection type {model!r} season {season!r}")
    if odd:
        report.fail(f"Edits in {path} the scraper or builder cannot read: {', '.join(odd[:5])}.")
    bad, towns = [], []
    for r in rows:
        try:
            cid = int(r["customer_id"])
            cap = r["capacity"].strip()
            if cid == 0 or (cap and int(cap) < 0):
                raise ValueError
        except (TypeError, ValueError):
            bad.append(r)
            continue
        town = r["town"].strip()
        if town and town not in geo_towns and not re.search(r", [A-Z]{2}$", town):
            towns.append(f"{cid}: {town}")
    if bad:
        report.fail(f"{len(bad)} row(s) in {path} are not a customer id (negative: added on the site) with a whole capacity, e.g. {bad[0]}.")
    if towns:
        report.fail(f"Town(s) in {path} are neither on the Vermont map nor 'Place, ST': {', '.join(towns[:5])}.")
    if not bad and not towns and not odd:
        report.ok(f"{path}: {len(rows)} customer(s) edited on the site; every town is on the map or out of state.")


def check_live_test(report):
    """
    analysis/live_test_log.csv holds frozen predictions, one per pickup. Each
    must predate its pickup, and no pickup may be scored twice.
    """
    import csv

    report.section("LT", "Live test log")
    path = os.path.join("analysis", "live_test_log.csv")
    if not os.path.exists(path):
        report.warn("No live test log yet; the projections page shows a note instead.")
        return

    with open(path, newline="") as f:
        rows = list(csv.DictReader(f))
    keys = [(r["pickup_date"], r["customer_id"]) for r in rows]
    dupes = len(keys) - len(set(keys))
    if dupes:
        report.fail(f"{dupes} pickup(s) scored more than once in the live test log.")
    else:
        report.ok(f"{len(rows)} logged pickups, each scored once.")

    late = [r for r in rows if r["previous_pickup"] >= r["pickup_date"]]
    if late:
        report.fail(f"{len(late)} live test prediction(s) were made after their pickup, "
                    f"e.g. {late[0]['customer']} on {late[0]['pickup_date']}.")
    else:
        report.ok("Every live test prediction predates its pickup.")

    if not os.path.exists("oil_live_test.json"):
        report.fail("oil_live_test.json is missing; rerun analysis/live_test.py.")
        return
    with open("oil_live_test.json") as f:
        shown = sum(len(d["rows"]) for d in json.load(f)["days"])
    present = sum(1 for r in rows if r["actual"] != "")
    if shown == present:
        report.ok(f"oil_live_test.json shows all {shown} logged pickups still on the site.")
    else:
        report.fail(f"oil_live_test.json shows {shown} pickups but the log has {present}; "
                    "rerun analysis/live_test.py.")


def check_route_snapshot(report):
    """
    jamaal_routes.json: the source site's currently assigned routes, read by
    jamaal_routes.py for the route planner beta. Optional -- the planner still
    drafts without it -- so a missing or old file only warns.
    """
    import csv

    report.section("RT", "Route snapshot (planner beta)")
    path = "jamaal_routes.json"
    if not os.path.exists(path):
        report.warn(f"{path} missing; the route planner shows drafts only.")
        return
    with open(path) as f:
        snap = json.load(f)
    routes = snap.get("routes", [])
    stops = [s for r in routes for s in r["stops"]]
    report.ok(f"{len(routes)} routes, {len(stops)} stops, read {snap.get('scraped_at')}.")

    # Frozen since the cutover (CUTOVER.md): nothing reads the source site any
    # more. The shadow pages take their starting roster from it; routes,
    # customers and statuses come from the database.
    report.info(f"Route snapshot frozen at the cutover (read {snap.get('scraped_at')}).")

    # The site's own Assigned Capacity is the sum of its stops' capacities. Only a warning since
    # the cutover: the snapshot is frozen, so a mismatch in it can never clear.
    off = [r["name"] for r in routes if r["assigned_capacity"] is not None
           and sum(s["capacity"] or 0 for s in r["stops"]) != r["assigned_capacity"]]
    if off:
        report.warn(f"Stop capacities do not add up to the site's Assigned Capacity on: {off}")
    else:
        report.ok("Every route's stop capacities add up to the site's Assigned Capacity.")

    assignment_ids = [s["assignment_id"] for s in stops]
    if len(assignment_ids) != len(set(assignment_ids)) or None in assignment_ids:
        report.fail("Route snapshot has missing or repeated assignment ids.")
    else:
        report.ok("Every stop has its own assignment id.")

    with open(CAPACITY_CACHE_PATH, newline="") as f:
        known = {int(r["customer_id"]) for r in csv.DictReader(f)}
    unknown = sorted({s["customer_id"] for s in stops} - known)
    if unknown:
        report.warn(f"{len(unknown)} route stop id(s) not in {CAPACITY_CACHE_PATH}: {unknown}")
    else:
        report.ok("Every route stop is a customer id the scraper knows.")

    with open("oil_projections.json") as f:
        projected = set()
        for c in json.load(f)["customers"]:
            projected.add(c["id"])
            projected.update(m["id"] for m in (c.get("members") or []))
    assign_list = snap.get("assign_list") or []
    if not assign_list or not snap.get("route_names"):
        report.warn("Route snapshot has no Assign Routes list or route names; the shadow site needs both.")
    else:
        report.ok(f"{len(assign_list)} Assign Routes rows and {len(snap['route_names'])} route names.")
        ids = [a["customer_id"] for a in assign_list]
        if len(ids) != len(set(ids)):
            report.fail("A customer appears twice in the Assign Routes list.")

    outside = [s["name"] for s in stops if s["customer_id"] not in projected]
    if outside:
        report.info(f"{len(outside)} stop(s) have no projection row (tasks, totes, "
                    f"inactive or new accounts): {outside}")


def check_outgoing(report):
    """
    outgoing.json: the source site's outgoing log, read by jamaal_outgoing.py
    for the shadow site's Outgoing page. Stillage runs per truck and Black Bear
    Shop -> Gebbie Schmutz. Optional, so a missing file only warns.
    """
    report.section("OG", "Outgoing log (shadow site)")
    path = "outgoing.json"
    if not os.path.exists(path):
        report.warn(f"{path} missing; the shadow Outgoing page has no history.")
        return
    with open(path) as f:
        days = json.load(f).get("days", {})
    known = {"mammabear", "mackdaddy", "babybird", "newbiedoo"}  # newbiedoo = Cub (route-utils.js)
    runs = sum(n for d in days.values() for n in d["stillage"].values())
    gallons = sum(g for d in days.values() for g in d["schmutz"])
    report.ok(f"{len(days)} days, {runs} stillage runs, {gallons:,.0f} gal Schmutz.")
    unknown = sorted({k for d in days.values() for k in d["stillage"]} - known)
    if unknown:
        report.fail(f"Unknown truck(s) in the outgoing log: {unknown}; add them to TRUCKS in route-utils.js.")
    if any(g <= 0 for d in days.values() for g in d["schmutz"]):
        report.fail("A Schmutz entry in the outgoing log is zero or negative.")


def check_ops_pickups(report, coll_payload):
    """
    ops_pickups.json: the Ops pages' compact copy of oil_collections.json (the roster, and
    per customer [date, gallons, ...]), written beside it by export_collections. The two
    must hold the same pickups and roster, or the customer page and Calendar disagree with
    the dashboard.
    """
    report.section("OP", "Ops pickups file")
    path = "ops_pickups.json"
    if not os.path.exists(path):
        report.fail(f"{path} missing; rerun oil_scraper.py.")
        return
    with open(path) as f:
        ops = json.load(f)
    mine = []
    for cid, flat in ops.get("pickups", {}).items():
        mine.extend((int(cid), flat[i], flat[i + 1]) for i in range(0, len(flat), 2))
    theirs = [(r["customer_id"], r["date"], r["gallons"]) for r in coll_payload["records"]]
    if sorted(mine) != sorted(theirs):
        report.fail(f"{path} has {len(mine):,} pickups, oil_collections.json {len(theirs):,}, or they differ; rerun oil_scraper.py.")
    else:
        report.ok(f"{len(mine):,} pickups, the same as oil_collections.json.")
    if ops.get("customers") != coll_payload.get("customers"):
        report.fail(f"{path}'s roster differs from oil_collections.json's; rerun oil_scraper.py.")


def check_customer_details(report):
    """
    customer_details.json: addresses and map positions, written from the shared
    database for jamaal_customers.py (supabase_sync.py --export-details). Never
    committed since step 6 (2026-10-24): addresses and notes live only in the
    database. When present, positions must fall in the region; no phones.
    """
    import re
    import subprocess
    report.section("CD", "Customer details (shadow site)")
    path = "customer_details.json"
    try:
        tracked = subprocess.run(["git", "ls-files", "--error-unmatch", path], capture_output=True).returncode == 0
    except OSError:
        tracked = False
    if tracked:
        report.fail(f"{path} is tracked by git; addresses and notes must stay out of the public repo.")
    if not os.path.exists(path):
        report.ok(f"{path} not present (addresses and notes are in the shared database).")
        return
    with open(path) as f:
        details = json.load(f).get("customers", {})
    placed = [d for d in details.values() if d.get("lat") is not None]
    by = {}
    for d in details.values():
        by[d.get("loc")] = by.get(d.get("loc"), 0) + 1
    report.ok(f"{len(details)} customers: {by.get('site', 0)} site position, {by.get('census', 0)} geocoded, "
              f"{by.get('town', 0)} town centre, {by.get(None, 0)} none.")
    off = [k for k, d in details.items() if d.get("lat") is not None
           and not (42.0 < d["lat"] < 45.5 and -74.5 < d["lon"] < -70.5)]
    if off:
        report.fail(f"Map position(s) outside the region for customer(s) {off}.")
    # Each entry on its own: joined together, one address's ZIP and the next
    # one's street number read as a phone number.
    phone = re.compile(r"\(?\b\d{3}\)?[\s.-]*\d{3}[\s.-]*\d{4}\b")
    code = re.compile(r"\b(pass\s*code|passcode|pass|code|combo|pin|keypad|alarm)\s*(#|:|is)?\s*[\w-]*\d", re.I)
    phones = [k for k, d in details.items() if phone.search(f"{d.get('address', '')} | {d.get('notes', '')}")]
    codes = [k for k, d in details.items() if code.search(d.get("notes", ""))]
    if phones:
        report.fail(f"Phone number(s) in customer_details.json for {phones}; only customer_notes.local.json may hold them.")
    if codes:
        report.fail(f"Door or lock code(s) in customer_details.json notes for {codes}; only customer_notes.local.json may hold them.")
    if not phones and not codes:
        report.ok("No phone numbers or door codes in addresses or notes.")


def check_projection(report, data):
    report.section("P", "Current-year projection")

    proj = data.get("projection")
    if not proj:
        report.warn("No projection exported. The homepage will show "
                    "'Projection unavailable'.")
        return

    required = ["latest_data_date", "current_ytd", "previous_year_full",
                "previous_through_prior_month", "previous_same_month_total",
                "previous_prorated_ytd", "projected_current_year",
                "percent_vs_previous_year"]
    missing = [k for k in required if k not in proj]
    if missing:
        report.fail(f"Projection is missing field(s): {missing}")
        return
    report.ok("All projection fields present.")

    # Recompute independently from the stored inputs.
    import calendar as _cal
    day = int(proj["latest_data_date"][8:10])
    month = int(proj["latest_data_date"][5:7])
    dim = _cal.monthrange(int(proj["previous_year"]), month)[1]

    prorated = (proj["previous_through_prior_month"]
                + (day / dim) * proj["previous_same_month_total"])
    if abs(prorated - proj["previous_prorated_ytd"]) > 1:
        report.fail(f"previous_prorated_ytd is {proj['previous_prorated_ytd']:,}, "
                    f"recomputed {prorated:,.2f}")
    else:
        report.ok(f"previous_prorated_ytd checks out ({prorated:,.1f}).")

    projected = proj["previous_year_full"] / prorated * proj["current_ytd"]
    if abs(projected - proj["projected_current_year"]) > 1:
        report.fail(f"projected_current_year is {proj['projected_current_year']:,}, "
                    f"recomputed {projected:,.0f}")
    else:
        report.ok(f"projected_current_year checks out "
                  f"({proj['projected_current_year']:,}).")

    pct = proj["percent_vs_previous_year"]
    report.info(f"Projected {proj['projected_current_year']:,} for "
                f"{proj['current_year']} — {pct * 100:+.1f}% vs "
                f"{proj['previous_year']} ({proj['previous_year_full']:,}).")
    report.info(f"Anchored to latest data date {proj['latest_data_date']}, "
                "not today's date.")


def check_active_customers(report, data, coll):
    report.section("A", "Source-site active customers")

    count = data.get("active_customer_count")
    if count is None:
        report.warn("active_customer_count is null — status not captured yet. "
                    "The card will say so rather than show a wrong number.")
    else:
        report.ok(f"active_customer_count = {count:,} of "
                  f"{data.get('customer_count', 0):,} total.")

        if coll:
            status = {}
            for r in coll:
                status[r["customer_id"]] = r.get("is_active")
            recomputed = sum(1 for v in status.values() if v is True)
            if recomputed != count:
                report.fail(f"Recomputed active count is {recomputed:,}, "
                            f"export says {count:,}.")
            else:
                report.ok("Recomputed from collections and it matches.")

    stats = data.get("region_stats")
    if not stats:
        report.warn("No region_stats exported — the region page will show "
                    "'Active unavailable'.")
        return

    report.ok(f"region_stats present for {len(stats)} region(s).")
    report.info("Regions are not exclusive, so these counts do not sum to the "
                "company total.")


def check_lifecycle(report, data, coll_payload):
    report.section("L", "Customer lifecycle")

    rows = data.get("lifecycle_by_year")
    if not rows:
        report.warn("No lifecycle_by_year exported — the customers page will "
                    "say lifecycle data is unavailable.")
        return

    cutoff = data.get("dormant_cutoff")
    report.ok(f"lifecycle_by_year present for {len(rows)} year(s).")
    report.info(f"Dormant cutoff: {cutoff}")

    customers = (coll_payload or {}).get("customers") or []
    if not customers:
        report.warn("Per-customer lifecycle not present in the collections file.")
        return
    report.ok(f"Per-customer lifecycle present for {len(customers):,} customer(s).")

    # No impossible values.
    bad = []
    for r in rows:
        for field in ("places_serviced", "gained", "lost"):
            v = r.get(field)
            if not isinstance(v, int) or v < 0:
                bad.append((r.get("year"), field, v))
        if r.get("net") != r.get("gained", 0) - r.get("lost", 0):
            bad.append((r.get("year"), "net", r.get("net")))
    if bad:
        report.fail(f"{len(bad)} impossible lifecycle value(s):")
        for y, f, v in bad[:10]:
            report.detail(f"{y} {f} = {v!r}")
    else:
        report.ok("All counts are non-negative integers and Net = Gained - Lost.")

    # Gained/lost years must match the customer's own first/last dates.
    mismatched_gain = [c for c in customers
                       if c.get("gained_year") != int(str(c.get("first_qualifying_pickup"))[:4])]
    mismatched_lost = [c for c in customers
                       if c.get("lost_year") is not None
                       and c["lost_year"] != int(str(c.get("last_qualifying_pickup"))[:4])]
    if mismatched_gain:
        report.fail(f"{len(mismatched_gain)} customer(s) whose gained_year is not "
                    "the year of their first qualifying pickup.")
    else:
        report.ok("Every gained_year matches the first qualifying pickup.")
    if mismatched_lost:
        report.fail(f"{len(mismatched_lost)} customer(s) whose lost_year is not "
                    "the year of their last qualifying pickup.")
    else:
        report.ok("Every lost_year matches the last qualifying pickup.")

    # Lost membership must equal inactive + dormant-active.
    inactive = [c for c in customers if c.get("is_active") is False]
    dormant = [c for c in customers
               if c.get("is_active") is True
               and str(c.get("last_qualifying_pickup", "")) < str(cutoff)]
    flagged = [c for c in customers if c.get("lost_year") is not None]

    if len(flagged) != len(inactive) + len(dormant):
        report.fail(f"{len(flagged)} customers flagged lost, but inactive "
                    f"({len(inactive)}) + dormant-active ({len(dormant)}) = "
                    f"{len(inactive) + len(dormant)}.")
    else:
        report.ok(f"{len(flagged)} lost = {len(inactive)} source-site inactive "
                  f"+ {len(dormant)} dormant active-list.")

    total_gained = sum(r["gained"] for r in rows)
    total_lost = sum(r["lost"] for r in rows)
    if total_gained != len(customers):
        report.fail(f"Gained totals {total_gained} but there are "
                    f"{len(customers)} customers; every customer is gained once.")
    else:
        report.ok(f"Gained sums to {total_gained:,}, one per customer.")
    report.info(f"Lost sums to {total_lost:,}. Net across all years: "
                f"{total_gained - total_lost:+,}")

    first_year = rows[0]["year"]
    report.info(f"{first_year} shows {rows[0]['gained']} gained because it is the "
                "first year of data, not that many genuinely new customers.")


def check_region_customers(report, data, coll_payload):
    report.section("RC", "Region customer membership")

    membership = data.get("region_customers")
    if not membership:
        report.warn("No region_customers exported — the region page will show "
                    "no customer table.")
        return

    report.ok(f"region_customers present for {len(membership)} region(s).")

    customers = {c["customer_id"]: c for c in (coll_payload or {}).get("customers") or []}
    if not customers:
        report.warn("Skipped reconciliation — per-customer lifecycle unavailable.")
        return

    monthly = data.get("monthly_by_region") or []
    region_totals = {}
    for r in monthly:
        region_totals[r["region"]] = region_totals.get(r["region"], 0) + r["gallons"]

    mismatches = []
    for region, ids in membership.items():
        derived = sum(customers[i]["gallons"] for i in ids if i in customers)
        expected = region_totals.get(region, 0)
        if derived != expected:
            mismatches.append((region, derived, expected))

    if mismatches:
        report.fail(f"{len(mismatches)} region(s) whose member gallons do not "
                    "match the aggregate export:")
        for region, d, e in mismatches[:10]:
            report.detail(f"{region}: members {d:,} vs monthly_by_region {e:,}")
    else:
        report.ok("Every region's member gallons reconcile exactly with "
                  "monthly_by_region.")

    unknown = {r: [i for i in ids if i not in customers]
               for r, ids in membership.items()}
    stray = sum(len(v) for v in unknown.values())
    if stray:
        report.fail(f"{stray} region member id(s) have no customer record.")
    else:
        report.ok("Every region member id resolves to a known customer.")


def check_schmootz(report):
    report.section("S", "Schmutz displacement data")

    path = "schmootz_data.json"
    if not os.path.exists(path):
        report.warn(f"{path} not found. The Schmutz page will say the data is "
                    "unavailable. Run: python3 export_schmootz.py")
        return

    try:
        with open(path) as f:
            data = json.load(f)
    except json.JSONDecodeError as exc:
        report.fail(f"{path} is not valid JSON: {exc}")
        return

    size_kb = os.path.getsize(path) / 1000
    report.ok(f"{path} parsed cleanly ({size_kb:.1f} KB).")

    # These come from the workbook audit and must not drift. Barr Hill →
    # Montpelier Facility was added in Phase 5 from the green-highlighted
    # columns, restricted to 2025–2026.
    #
    # Updated when July 2026 was added to the workbook: Barr Hill → Gebbie
    # +16,800 and BBB Shop → Gebbie +4,300. Montpelier has no July row, so it
    # is unchanged. Bump these deliberately whenever the workbook gains a month
    # — an unexplained change here means the exporter drifted, not the data.
    expected = {
        "total_barr_hill_to_gebbie": 2_151_468,
        "total_bbb_shop_to_gebbie": 137_775,
        "total_barr_hill_to_montpelier": 117_212,
    }
    for field, want in expected.items():
        got = data.get(field)
        if got == want:
            report.ok(f"{field} = {want:,} — matches the workbook audit.")
        else:
            report.fail(f"{field} is {got!r}, expected {want:,}. "
                        "The workbook or the exporter has changed.")

    combined = data.get("combined_total")
    parts = sum(data.get(f) or 0 for f in expected)
    if combined == parts == 2_406_455:
        report.ok(f"combined_total = {combined:,} = the sum of all three sources.")
    elif combined == parts:
        report.fail(f"combined_total {combined:,} is self-consistent but is not "
                    "the expected 2,385,355 total waste displaced.")
    else:
        report.fail(f"combined_total is {combined!r}, but the sources sum to {parts:,}.")

    # Per-block internal consistency.
    for block in data.get("blocks", []):
        by_year = sum(e["gallons"] for e in block.get("by_year", []))
        monthly = sum(m["gallons"] for m in block.get("monthly", []))
        if by_year == monthly == block.get("total_gallons"):
            report.ok(f"{block['label']}: yearly, monthly and total all agree "
                      f"({monthly:,}).")
        else:
            report.fail(f"{block['label']} disagrees — total "
                        f"{block.get('total_gallons'):,}, by_year {by_year:,}, "
                        f"monthly {monthly:,}.")

    # Every month key must parse.
    bad_months = []
    for block in data.get("blocks", []):
        for m in block.get("monthly", []):
            text = str(m.get("month", ""))
            if len(text) != 7 or text[4] != "-" or not text[:4].isdigit() \
                    or not text[5:].isdigit() or not 1 <= int(text[5:]) <= 12:
                bad_months.append(text)
    if bad_months:
        report.fail(f"{len(bad_months)} unparseable month key(s), e.g. {bad_months[0]!r}")
    else:
        report.ok("Every month key parses as YYYY-MM.")

    # Nothing null-like should reach the page as a displayed value.
    raw = open(path).read()
    for token in ("NaN", "Infinity", '"null"', '"undefined"', '"-"'):
        if token in raw:
            report.fail(f"{path} contains {token}, which could render as text.")
            break
    else:
        report.ok("No NaN, Infinity or null-like strings in the export.")

    report.info(f"Generated {data.get('generated_at', '—')} from "
                f"{data.get('source_file', '—')} · sheet "
                f"{data.get('source_sheet', '—')}.")
    report.info("Schmutz is site-to-site displacement and is deliberately NOT "
                "part of any oil collection total.")


def check_schmootz_isolation(report, data):
    """Schmutz gallons must never leak into the collection totals."""
    leaked = [k for k in data if "schmootz" in k.lower()]
    if leaked:
        report.fail(f"oil_data.json contains Schmutz field(s): {leaked}. "
                    "Schmutz must stay separate from collection totals.")
    else:
        report.ok("oil_data.json contains no Schmutz fields — kept separate.")


def check_reconciliation(report, data):
    report.section("R", "Totals reconcile against all_time_total")

    total = data.get("all_time_total")
    if total is None:
        report.fail("all_time_total is missing; nothing to reconcile against.")
        return

    report.info(f"all_time_total: {total:,} gallons")

    def compare(label, value, expected=None, note=""):
        expected = total if expected is None else expected
        if value == expected:
            report.ok(f"{label} = {value:,}  (matches){note}")
        else:
            report.fail(f"{label} = {value:,}, expected {expected:,} "
                        f"(off by {value - expected:+,}){note}")

    if data.get("monthly_totals"):
        compare("sum(monthly_totals)", gallons_of(data["monthly_totals"]))

    if data.get("monthly_by_county"):
        compare("sum(monthly_by_county)", gallons_of(data["monthly_by_county"]))

    if data.get("yearly_totals"):
        compare("sum(yearly_totals)", gallons_of(data["yearly_totals"]))

    if data.get("monthly_by_town") is not None and "unmapped_total" in data:
        mapped = gallons_of(data["monthly_by_town"])
        compare("sum(monthly_by_town) + unmapped_total",
                mapped + data["unmapped_total"],
                note="  [normalization must not lose gallons]")
        report.info(f"On the Vermont map: {mapped:,} gallons "
                    f"({mapped / total * 100:.1f}% of all gallons)")


def check_early_totals(report, data):
    """2013-14, from the owners' workbook: beside the totals, never in them."""
    report.section("R1", "2013-14 totals (before the source site's records)")
    early = data.get("early_totals")
    if not early:
        report.fail("early_totals is missing: the dashboard loses 2013 and 2014.")
        return
    by_year = {}
    for r in early:
        by_year[r["month"][:4]] = by_year.get(r["month"][:4], 0) + r["gallons"]
    expected = {"2013": 11158, "2014": 39003}   # the workbook's own quarter totals, added up
    if by_year == expected:
        report.ok("2013 = 11,158 and 2014 = 39,003, the workbook's totals.")
    else:
        report.fail(f"early_totals by year is {by_year}, expected {expected}.")
    overlap = {r["month"] for r in early} & {r["month"] for r in data.get("monthly_totals") or []}
    if overlap:
        report.fail(f"early_totals and monthly_totals both hold {sorted(overlap)}: counted twice.")
    else:
        report.ok("No month is in both early_totals and monthly_totals.")


def check_regions(report, data):
    report.section("R2", "Region summaries (context only)")

    names = data.get("region_names")
    monthly = data.get("monthly_by_region")
    yearly = data.get("yearly_by_region")

    if not names or not monthly:
        report.warn("Region exports not present.")
        return

    report.ok(f"{len(names)} named regions exported: {', '.join(names)}")
    check_numeric(report, "monthly_by_region", monthly, ["gallons"])

    m_total = gallons_of(monthly)
    y_total = gallons_of(yearly or [])
    if yearly and m_total != y_total:
        report.fail(f"monthly_by_region ({m_total:,}) and yearly_by_region "
                    f"({y_total:,}) disagree.")
    elif yearly:
        report.ok(f"monthly_by_region and yearly_by_region agree ({m_total:,}).")

    all_time = data.get("all_time_total", 0)
    overlap = m_total - all_time
    report.info(f"Region gallons total {m_total:,} vs all_time_total "
                f"{all_time:,} (difference {overlap:+,}).")
    if overlap:
        report.info("That difference is EXPECTED, not an error: regions are not "
                    "exclusive, so a record matching two regions is counted in "
                    "both.")
    else:
        report.info("No record currently matches more than one region, so the "
                    "two happen to agree. Regions are still not exclusive by "
                    "design, so this can change.")
    report.info("Do not 'fix' this by forcing one region per record — that "
                "would change the Excel report.")

    labels = {r["region"] for r in monthly}
    unexpected = sorted(labels - set(names) - {OTHER_REGION})
    if unexpected:
        report.fail(f"Unexpected region label(s): {unexpected}")
    else:
        report.ok(f"All region labels are a known region or the catch-all '{OTHER_REGION}'.")
    if data.get("other_region") != OTHER_REGION:
        report.fail(f"oil_data.json other_region is {data.get('other_region')!r}, not "
                    f"{OTHER_REGION!r}: re-run oil_scraper.py.")


# ─────────────────────────────────────────────
# Region taxonomy (Jim's revision)
# ─────────────────────────────────────────────
# Region names Jim replaced. Any of these surviving as a REGION name means a
# rename or merge did not take: the solos folded into "Stowe/Waterbury",
# "Woodstock" grew into "Central South", the two carried-forward regions were
# restyled to the slash convention, "Jay / Montgomery / Troy" widened into
# "North-Northeast", and the UVM overlay was retired once its customers were
# counted in Burlington/South Burlington on their own. Note "Woodstock"
# remains a valid TOWN inside Central South — only the region by that name is
# retired.
RETIRED_REGIONS = {
    "Stowe",
    "Waterbury",
    "Woodstock",
    "Warren+Waitsfield",
    "Jay+Montgomery+Troy",
    "Jay / Montgomery / Troy",
    "UVM",
    # Widened down the Connecticut River and renamed "Route 2 East/Route 5"
    # on 2026-09-21.
    "Route 2 East",
    # Renamed "MRV" on 2026-12-01.
    "Warren / Waitsfield",
    # Sarge, 2026-12-01: no spaces round the slash, and Stowe first to match
    # the route name.
    "Burlington / South Burlington",
    "Waterbury / Stowe",
    "Route 2 East / Route 5",
    "Winter / Summer Combined",
    "South / Ski Combined",
}

# The regions Jim named, including the three theme regions that cut across
# geography. The two carried-forward regions are not asserted here — they are
# kept for coverage, not mandated by the taxonomy.
REQUIRED_REGIONS = [
    "Route 7",
    "Stowe/Waterbury",
    "Southern Ski Slopes",
    "South",
    "Central",
    "Outer Burlington",
    "Northwest",
    "Burlington/South Burlington",
    "Route 15",
    "Central South",
    "Route 2 East/Route 5",
    "North-Northeast",
    "Ski Slopes",
    "South/Ski Combined",
    "Summer Snack Stops",
    # Sarge, 2026-09-21. Perrigo Nutritionals split out of Northwest: a bulk
    # on-demand account, not a route stop. Id-based but NOT a theme region —
    # it is exclusive, so it ranks among the geography rather than being
    # pinned after it.
    "Perrigo",
]

# Towns that must land in a specific region, as "town -> region(s)". A value may
# still name more than one region if Jim ever wants a town in two again; nothing
# uses that form today.
REQUIRED_TOWN_REGION = {
    "Shelburne": "Route 7",
    "Whiting": "Route 7",
    # Jim, 2026-09-21. Vermont splits Rutland in two and customers sit in both,
    # so asserting one would let the other be dropped unnoticed.
    "Rutland City": "Route 7",
    "Rutland Town": "Route 7",
    "Stowe": "Stowe/Waterbury",
    "Waterbury": "Stowe/Waterbury",
    # Jim, 2026-09-21. Bolton Valley reaches the region through Bolton.
    "Bolton": "Stowe/Waterbury",
    "Woodstock": "Central South",
    "Pomfret": "Central South",
    "Hartford": "Central South",
    "Bethel": "Central South",
    "Randolph": "Central South",
    "West Lebanon": "Central South",
    # Jim, 2026-09-20. South Royalton reaches Central South through Royalton.
    "Tunbridge": "Central South",
    "Royalton": "Central South",
    "Pittsfield": "Central South",
    "Braintree": "Central South",
    "Jay": "North-Northeast",
    # Newport City was in Northwest as well until Jim made it exclusive to
    # North-Northeast on 2026-09-20; FORBIDDEN_TOWN_REGION holds the other half.
    "Newport City": "North-Northeast",
    "Richford": "North-Northeast",
    "Greensboro": "North-Northeast",
    "Williamstown": "Central",
    "Brookfield": "Central",
    "Orange": "Central",
    "East Montpelier": "Central",
    "Middlesex": "Central",
    # Vermont splits Saint Albans into a City and a Town and customers sit in
    # both, so asserting one would let the other be dropped unnoticed.
    "Saint Albans City": "Northwest",
    "Saint Albans Town": "Northwest",
    "Brighton": "Route 2 East/Route 5",
    # Jim, 2026-09-21. Newbury reaches the region through Wells River.
    "Newbury": "Route 2 East/Route 5",
    "Fairlee": "Route 2 East/Route 5",
    "Bradford": "Route 2 East/Route 5",
    # Lunenburg reaches the region through Gilman.
    "Lunenburg": "Route 2 East/Route 5",
    "Readsboro": "South",
    # Sarge, 2026-11-14: the towns that had no geographic region.
    "Brandon": "Route 7", "Pittsford": "Route 7", "Lincoln": "Route 7", "Fair Haven": "Route 7",
    "Mount Holly": "Southern Ski Slopes", "Stratton": "Southern Ski Slopes",
    "Arlington": "South", "Whitingham": "South",
    "Roxbury": "Central", "Westford": "Outer Burlington",
    "Worcester": "Route 15", "Bakersfield": "Route 15",
    "Claremont": "Central South", "Rockingham": "Central South", "Rochester": "Central South",
    "Weathersfield": "Central South", "Barnard": "Central South", "Hartland": "Central South",
    "Waterford": "Route 2 East/Route 5", "Groton": "Route 2 East/Route 5",
    "Hanover": "Route 2 East/Route 5", "Berlin, NH": "Route 2 East/Route 5",
    "Lancaster, NH": "Route 2 East/Route 5", "Northumberland, NH": "Route 2 East/Route 5",
}

# Towns knowingly claimed by two regions. Anything shared but absent from here
# is an accident rather than a decision, so it warns instead of reading as an
# intentional overlap. Empty since Newport City left Northwest on 2026-09-20:
# the overlap in the region totals is now entirely the theme regions'.
EXPECTED_SHARED_TOWNS = {}

# Towns that must NOT land in a given region.
FORBIDDEN_TOWN_REGION = {
    "Shelburne": "Burlington/South Burlington",
    "Newport City": "Northwest",
}

# Customer-level placements, checked against the EXPORTED membership rather
# than the config, because REGION_EXCLUDED_IDS is the only subtractive rule in
# oil_scraper.py and a silent failure of it would look like nothing at all:
# Perrigo would quietly rejoin Northwest and inflate it by 109k gallons again.
REQUIRED_CUSTOMER_REGION = {
    423: "Perrigo",          # Perrigo Nutritionals, Milton
}
FORBIDDEN_CUSTOMER_REGION = {
    423: "Northwest",        # split out by Sarge on 2026-09-21
}


def check_region_taxonomy(report, data, coll):
    report.section("R3", "Region taxonomy")

    from oil_scraper import (
        REGION_TOWNS,
        REGION_NAMES as CONFIG_NAMES,
        SELF_DESCRIBING_REGIONS,
        THEME_REGIONS,
        current_calendar_year,
        region_descriptions,
        region_sheet_names,
    )

    names = data.get("region_names") or []

    # 1. Retired region names must be gone.
    survivors = sorted(RETIRED_REGIONS & set(names))
    if survivors:
        report.fail(f"Retired region name(s) still exported: {survivors}")
    else:
        report.ok("Retired region names are gone (solos, Woodstock, '+' names).")

    # 2. Every region Jim named must exist.
    missing = [r for r in REQUIRED_REGIONS if r not in names]
    if missing:
        report.fail(f"{len(missing)} required region(s) missing: {missing}")
    else:
        report.ok(f"All {len(REQUIRED_REGIONS)} required regions exported.")

    # 3. Display-name convention: multi-place names join with "/" and no
    #    spaces (Sarge, 2026-12-01), never "+" or " / ".
    plus = sorted(n for n in names if "+" in n or " /" in n or "/ " in n)
    if plus:
        report.fail(f"Region name(s) not using the '/' convention: {plus}")
    else:
        report.ok("All multi-place region names use the '/' convention.")

    # 4. The exported names must be the config's, no more and no less. Order is
    #    data-driven now, so compare as sets and check the ordering separately.
    if set(names) != set(CONFIG_NAMES):
        only_json = sorted(set(names) - set(CONFIG_NAMES))
        only_cfg = sorted(set(CONFIG_NAMES) - set(names))
        report.fail("region_names does not match REGION_TOWNS in oil_scraper.py "
                    f"— the JSON is stale. Only in JSON: {only_json}. "
                    f"Only in config: {only_cfg}. Re-run oil_scraper.py.")
    else:
        report.ok("region_names matches the oil_scraper.py config.")

    if len(names) != len(set(names)):
        report.fail("Duplicate region name(s) exported.")

    # 5. region_names must be sorted by current-year gallons, highest first.
    year = current_calendar_year()
    cur = {}
    for row in data.get("monthly_by_region") or []:
        if str(row.get("month", "")).startswith(f"{year}-"):
            cur[row["region"]] = cur.get(row["region"], 0) + row["gallons"]
    # The rule is restated here rather than imported from oil_scraper, so this
    # still catches both a stale JSON and a wrong sort. Geography ranks by
    # gallons; the theme overlays are pinned after it.
    themes = set(THEME_REGIONS)
    by_gallons = lambda group: sorted(group, key=lambda n: (-cur.get(n, 0), n))
    geo = [n for n in names if n not in themes]
    theme = [n for n in names if n in themes]
    expected = by_gallons(geo) + by_gallons(theme)
    if names != expected:
        report.fail(f"region_names is not ordered by {year} gallons descending "
                    "within the geographic block, with theme regions pinned last.")
        report.detail(f"exported: {names}")
        report.detail(f"expected: {expected}")
    else:
        report.ok(f"region_names: {len(geo)} geographic regions by {year} gallons "
                  f"(leads with {names[0]}), then {len(theme)} theme region(s) "
                  "pinned last.")

    exported_themes = data.get("theme_regions") or []
    if set(exported_themes) != themes:
        report.fail("theme_regions in the JSON disagrees with THEME_REGIONS in "
                    f"oil_scraper.py — exported {sorted(exported_themes)}, config "
                    f"has {sorted(themes)}. Re-run oil_scraper.py.")
    else:
        report.ok(f"theme_regions matches the config: {sorted(themes)}.")

    # The pin only means something if a theme region would otherwise outrank a
    # place; say so either way rather than letting a no-op look like a rule.
    floor = min((cur.get(n, 0) for n in geo), default=0)
    outranking = [n for n in theme if cur.get(n, 0) > floor]
    if outranking:
        report.info(f"The pin is load-bearing: {outranking} outrank a geographic "
                    "region on gallons and are held back deliberately.")
    else:
        report.info("Theme regions would sort last on gallons anyway this year; "
                    "the pin is not currently observable.")

    if OTHER_REGION in names:
        report.fail(f"'{OTHER_REGION}' must not appear in region_names — it is the "
                    "catch-all and region.html appends it last on its own.")
    else:
        report.ok(f"'{OTHER_REGION}' (the catch-all) is excluded from region_names and stays last in the UI.")

    # 6. Regions that need an "Includes:" line must have one, and regions whose
    #    own name already lists their contents must NOT carry a redundant one.
    desc = data.get("region_descriptions")
    if not desc:
        report.fail("region_descriptions missing from oil_data.json — the region "
                    "page cannot say what a region includes. Re-run oil_scraper.py.")
    else:
        needs = [n for n in names if n not in SELF_DESCRIBING_REGIONS]
        blank = [n for n in needs + [OTHER_REGION]
                 if not str(desc.get(n, "")).strip()]
        if blank:
            report.fail(f"No region description for: {blank}")
        else:
            report.ok(f"All {len(needs)} regions needing an 'Includes' line have "
                      f"one, plus the catch-all '{OTHER_REGION}'.")

        redundant = sorted(n for n in SELF_DESCRIBING_REGIONS if desc.get(n))
        if redundant:
            report.fail("Region(s) whose name already lists their contents still "
                        f"carry a redundant 'Includes' line: {redundant}")
        else:
            report.ok(f"{len(SELF_DESCRIBING_REGIONS)} self-describing region(s) "
                      "carry no redundant 'Includes' line.")

        # Exact comparison catches both drifted text and a stale JSON.
        fresh = region_descriptions()
        if desc != fresh:
            only_json = sorted(set(desc) - set(fresh))
            only_cfg = sorted(set(fresh) - set(desc))
            changed = sorted(n for n in set(desc) & set(fresh)
                             if desc[n] != fresh[n])
            report.fail("region_descriptions disagree with the oil_scraper.py "
                        f"config — only in JSON: {only_json}; only in config: "
                        f"{only_cfg}; different text: {changed}. "
                        "Re-run oil_scraper.py.")
        else:
            report.ok("region_descriptions match the oil_scraper.py config exactly.")

    # 7. Town placements Jim specified. A value may name one region or several.
    for town, regions in sorted(REQUIRED_TOWN_REGION.items()):
        for region in ((regions,) if isinstance(regions, str) else regions):
            if town in REGION_TOWNS.get(region, set()):
                report.ok(f"{town} is in {region}.")
            else:
                report.fail(f"{town} is NOT in {region}.")

    for town, region in sorted(FORBIDDEN_TOWN_REGION.items()):
        if town in REGION_TOWNS.get(region, set()):
            report.fail(f"{town} is in {region} — Jim moved it out.")
        else:
            report.ok(f"{town} is not in {region}.")

    # 7b. Customer-level placements, read off the exported membership so the
    #     subtractive rule in REGION_EXCLUDED_IDS is verified by its effect
    #     rather than by trusting the config it came from.
    membership = data.get("region_customers") or {}
    for cid, region in sorted(REQUIRED_CUSTOMER_REGION.items()):
        if cid in membership.get(region, []):
            report.ok(f"Customer {cid} is in {region}.")
        else:
            report.fail(f"Customer {cid} is NOT in {region}.")
    for cid, region in sorted(FORBIDDEN_CUSTOMER_REGION.items()):
        if cid in membership.get(region, []):
            report.fail(f"Customer {cid} is in {region} — it was split out.")
        else:
            report.ok(f"Customer {cid} is not in {region}.")

    # 7. A town in two regions is legal but worth naming, since it is what makes
    #    region totals non-additive.
    seen_towns = {}
    for region, towns in REGION_TOWNS.items():
        for town in towns:
            seen_towns.setdefault(town, []).append(region)
    shared = {t: rs for t, rs in seen_towns.items() if len(rs) > 1}
    unexpected = {t: rs for t, rs in shared.items()
                  if set(rs) != EXPECTED_SHARED_TOWNS.get(t, set())}
    if unexpected:
        report.warn(f"Town(s) in more than one region without being listed as a "
                    f"deliberate overlap: {unexpected}")
        report.detail("Add it to EXPECTED_SHARED_TOWNS if it is intended, or fix "
                      "the region config. Shared towns make region totals "
                      "non-additive.")
    elif shared:
        report.ok(f"Only the expected town overlap(s): {shared}")
    else:
        report.ok("No town is claimed by two regions.")

    # 8. Excel sheet titles must be legal, short enough and unique, or
    #    build_reports raises InvalidWorksheetName and no workbook is written.
    titles = region_sheet_names()
    bad = {n: t for n, t in titles.items()
           if len(t) > 31 or any(c in "[]:*?/\\" for c in t)}
    if bad:
        report.fail(f"Illegal Excel sheet title(s): {bad}")
    elif len(set(titles.values())) != len(titles):
        report.fail("Excel sheet titles collide after sanitizing.")
    else:
        report.ok(f"All {len(titles)} Excel sheet titles are legal and unique.")

    # 9. Every configured town should actually appear in the data. A town that
    #    matches nothing is usually a typo; report it rather than fail, since a
    #    town can legitimately be configured ahead of its first customer.
    #    Read through region_key, as the regions match, so an out-of-state
    #    place ("Berlin, NH") counts as seen.
    from oil_scraper import region_key
    seen = {region_key(row) for row in coll or []}

    unmatched = sorted(
        f"{region}:{town}"
        for region, towns in REGION_TOWNS.items()
        for town in towns
        if town not in seen
    )
    if unmatched:
        report.warn(f"{len(unmatched)} configured town(s) match no collection: "
                    f"{unmatched}")
        report.detail("Not an error on its own — a town can be configured before "
                      "its first customer — but check for a spelling change.")
    else:
        report.ok("Every configured town matches at least one collection.")

    # 10. Coverage: how much of the business actually lands in a named region.
    stats = data.get("region_stats") or {}
    other = stats.get(OTHER_REGION) or {}
    if other:
        total = data.get("customer_count") or 0
        n = other.get("customers") or 0
        pct = (n / total * 100) if total else 0
        report.info(f"{n} of {total} customers ({pct:.1f}%) are unassigned "
                    f"('{OTHER_REGION}'), {other.get('active')} of them active.")
        report.info("Every stop should eventually have a region — send the "
                    "unassigned towns to Jim for a follow-up pass.")

# ─────────────────────────────────────────────
# Main
# ─────────────────────────────────────────────

def check_customer_history(report, data, coll):
    """
    customer_eras.csv -> customer_history.json and oil_data.json's retention.
    Eras split an account's pickups and businesses group eras, so every pickup
    lands in exactly one business; the yearly table must roll forward.
    """
    report.section("H", "Customer eras and retention (customer_eras.csv)")
    path = "customer_history.json"
    if not os.path.exists(path):
        report.fail(f"{path} is missing: run python3 oil_scraper.py.")
        return
    with open(path) as f:
        hist = json.load(f)

    problems = hist.get("problems") or []
    if problems:
        report.fail(f"{len(problems)} problem(s) in customer_eras.csv (those rows are skipped):")
        for p in problems:
            report.detail(p)
    else:
        report.ok("customer_eras.csv reads cleanly.")

    biz = hist.get("businesses") or []
    gal = sum(b["gallons"] for b in biz)
    n = sum(b["pickups"] for b in biz)
    if gal == data.get("all_time_total") and n == len(coll):
        report.ok(f"{len(biz):,} businesses hold every pickup exactly once "
                  f"({n:,} pickups, {gal:,} gallons).")
    else:
        report.fail(f"Businesses hold {n:,} pickups / {gal:,} gal; the data has "
                    f"{len(coll):,} / {data.get('all_time_total')}.")

    eras = hist.get("eras") or []
    keys = {e["key"] for e in eras}
    dangling = [e["key"] for e in eras for k in (e.get("next"), e.get("site_next"), e.get("business_next"))
                if k and k not in keys and not k.endswith("/1")]
    if dangling:
        report.fail(f"Era links to eras that do not exist: {sorted(set(dangling))}")
    empty = [e["key"] for e in eras if not e["pickups"] and e["ended"]]
    if empty:
        report.warn(f"Ended era(s) with no pickups (check the end dates): {empty}")

    rows = data.get("retention_by_year") or []
    if not rows:
        report.fail("oil_data.json has no retention_by_year.")
        return
    broken = []
    for a, b in zip(rows, rows[1:]):
        if b["active_jan1"] != a["active_jan1"] + a["gained"] - a["ended"]:
            broken.append(b["year"])
        for r in (a, b):
            if r["gained"] != r["gained_new"] + r["gained_successor"]:
                broken.append(r["year"])
    if broken:
        report.fail(f"Retention table does not roll forward (active 1 Jan = last year's + gained - ended): "
                    f"{sorted(set(broken))}")
    else:
        report.ok(f"Retention table rolls forward, {rows[0]['year']}-{rows[-1]['year']}.")
    s = data.get("retention_summary") or {}
    report.info(f"True churn {s.get('avg_churn')} (to {s.get('avg_churn_high')} with unknowns), "
                f"site retention {s.get('site_retention')}, {s.get('unknown_total')} endings unclassified.")

    # The projection builder's HISTORY_STARTS must start an era on the same day.
    with open(os.path.join("analysis", "build_projection_table.py")) as f:
        text = f.read()
    starts = {int(c): f"{y}-{int(m):02d}-{int(d):02d}" for c, y, m, d in
              re.findall(r"(\d+): HistoryStart\([^)]*?date\((\d+), (\d+), (\d+)\)", text)}
    era_starts = {(e["customer_id"], e["window_start"]) for e in eras}
    off = [f"#{c} {d}" for c, d in starts.items() if (c, d) not in era_starts]
    if not starts:
        report.warn("Could not read HISTORY_STARTS from the projection builder.")
    elif off:
        report.fail(f"HISTORY_STARTS with no era starting that day in customer_eras.csv: {off}")
    else:
        report.ok(f"All {len(starts)} HISTORY_STARTS dates start an era.")


def main():
    print("=" * 74)
    print("BLACK BEAR DASHBOARD — DATA VALIDATION")
    print("=" * 74)
    print("  PASS = fine   WARN = worth knowing   FAIL = wrong data on the site")

    report = Report()

    data = check_1_json_valid(report)
    geo_towns = check_2_geojson(report)

    if data is None:
        print("\nCannot continue without oil_data.json.")
        return 1

    coll = load_collections(data)

    check_3_latest_date(report, data, coll)
    check_4_latest_month(report, data)
    coll = check_5_collections_rows(report, data) or []
    check_6_monthly_totals_match(report, data, coll)
    check_7_town_names(report, data, geo_towns)
    check_8_remaining_mismatches(report, data, geo_towns, coll)
    check_9_geo_town_present(report, coll)
    check_10_active_status(report, coll)

    text = None
    if os.path.exists(INDEX_PATH):
        with open(INDEX_PATH) as f:
            text = f.read()
    fetches = check_11_static_fetches(report, text)
    check_12_cache_busting(report, fetches, text)

    coll_payload = load_collections_payload(data)

    check_quantity_rule(report, coll)
    check_oil_left(report, coll)
    check_site_edits(report, geo_towns, data)
    check_thefts(report)
    check_projection(report, data)
    check_live_test(report)
    check_route_snapshot(report)
    check_outgoing(report)
    check_customer_details(report)
    check_ops_pickups(report, coll_payload)
    check_active_customers(report, data, coll)
    check_lifecycle(report, data, coll_payload)
    check_customer_history(report, data, coll)
    check_region_customers(report, data, coll_payload)
    check_schmootz(report)
    check_schmootz_isolation(report, data)
    check_reconciliation(report, data)
    check_early_totals(report, data)
    check_regions(report, data)
    check_region_taxonomy(report, data, coll)

    print(f"\n{'=' * 74}")
    print("SUMMARY")
    print("=" * 74)
    print(f"  PASS: {report.passes}")
    print(f"  WARN: {report.warns}")
    print(f"  FAIL: {report.fails}")

    if report.fails:
        print("\n  RESULT: FAILED — fix the FAIL lines above.")
        return 1
    if report.warns:
        print("\n  RESULT: PASSED WITH WARNINGS — nothing is broken.")
        return 0
    print("\n  RESULT: ALL CHECKS PASSED.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
