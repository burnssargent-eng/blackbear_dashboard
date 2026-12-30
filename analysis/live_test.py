#!/usr/bin/env python3
"""
Live test of the pickup projections: what the page projected vs what the truck
collected, pickup by pickup.

PREDICTIONS ARE FROZEN. Each pickup is scored against the projection the site
was serving before that pickup appeared in the data -- never a recompute -- so a
later model change cannot rewrite the record. Actual gallons are re-read from
the scrape on every run, so a correction on the source site flows through.

How one served oil_projections.json scores a pickup:
  * For each customer row, the FIRST pickup dated after the row's last_pickup
    is the one that projection was predicting. A shared barrel (a row with
    `members`) is its members' gallons summed by date, as the builder does.
  * A ranked row's projection is moved from the file's as_of to the pickup
    date at its own rate (projected + rate x days); the range is scaled by the
    same factor, since the bands are multiplicative on the projection. A pickup
    entered late, dated before as_of, is wound back the same way. Since the
    cycle blend (2026-10-29) a row carries its straight line, exposure days and
    usual gap: its straight line is moved at the rate and the builder's own
    cycle_projection is applied at the pickup date. That straight line is
    logged as projected_line, so the old model is scored on the same pickups.
  * A held-out row (will-call, stale, seasonal holdout, ...) is logged as not
    projected, so nothing disappears from the record.
  * A customer missing from the file (a first-ever pickup, an inactive
    account) had no projection to test and is not logged.

Run modes:
  python3 analysis/live_test.py             nightly: score the oil_projections.json
                                            the LAST NIGHTLY published, read from
                                            git (the daytime rebuilds replace the one
                                            on disk). Run AFTER the pickup export and
                                            BEFORE this night's commit.
  python3 analysis/live_test.py --backfill  one-off: walk every served version in
                                            git (first-parent main), newest first,
                                            so each pickup is scored by the latest
                                            version that did not yet contain it.

Writes analysis/live_test_log.csv (the record), oil_live_test.json (what
projections.html displays) and analysis/live_vs_line.md (the running comparison
of the served blend with the straight line, kept off the page since 2026-12-01).
No wall-clock timestamps: a rerun on unchanged data writes identical files.

Oil Left on a pickup's day (Sarge, 2026-12-02): the projection estimates what is in
the barrel, not what the truck took, so a pickup that left oil behind is scored
against pumped + left (oil_left.csv; a shared barrel's largest member reading, as
the builder). The gallons left are logged in oil_left beside the actual. Like the
actual, it is refreshed every run; the nightly exports Oil Left after this step,
so a day's reading reaches its row the next night.
"""

import argparse
import csv
import json
import statistics
import subprocess
from collections import defaultdict
from datetime import date, timedelta
from pathlib import Path

import backtest_steady_rate as bt
from build_projection_table import CYCLE_BLEND, CYCLE_FACTOR, cycle_projection

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
PROJECTIONS = ROOT / "oil_projections.json"
OIL_LEFT = ROOT / "oil_left.csv"
OIL_DATA = ROOT / "oil_data.json"
LOG_CSV = HERE / "live_test_log.csv"
OUT_JSON = ROOT / "oil_live_test.json"
OUT_LINE = HERE / "live_vs_line.md"

SECTION_RANKED = "ranked"
RENAMED = {"insufficient data": "limited data"}     # section names, for display

# The record, in column order. The prediction columns are frozen once written;
# actual / error / pct_error are refreshed from the scrape on every run.
LOG_FIELDS = [
    "pickup_date", "customer_id", "member_ids", "customer", "town", "stage",
    "status", "section", "previous_pickup", "predicted_as_of", "prediction_data",
    "model_version", "projected", "range_low", "range_high", "projected_line",
    "actual", "oil_left", "error", "pct_error", "error_line",
]
FROZEN = LOG_FIELDS[:LOG_FIELDS.index("actual")]

# Summary windows, counted back from the latest scored pickup date (not the
# wall clock, so a rerun is identical).
WINDOWS = [("Last 7 days", 7), ("Last 30 days", 30), ("All", None)]


# ─────────────────────────────────────────────
# Inputs
# ─────────────────────────────────────────────

def gallons_by_date():
    """customer_id -> {date: gallons that day}, same-day pickups summed."""
    out = defaultdict(lambda: defaultdict(int))
    for cid, pickups in bt.load_pickups(ids=None).items():
        for p in pickups:
            out[cid][p["date"]] += p["gallons"]
    return out


def oil_left_by_date():
    """customer_id -> {date: gallons left}, from oil_left.csv ({} without it)."""
    out = defaultdict(dict)
    if OIL_LEFT.exists():
        with open(OIL_LEFT, newline="") as f:
            for r in csv.DictReader(f):
                out[int(r["customer_id"])][date.fromisoformat(r["date"])] = float(r["gallons_left"])
    return out


def member_ids(row):
    """The account ids whose gallons make up this row: a shared barrel's members."""
    if row.get("members"):
        return sorted(m["id"] for m in row["members"])
    return [row["id"]]


def barrel_gallons(gallons, ids):
    """{date: gallons} summed across the accounts in `ids`."""
    total = defaultdict(int)
    for cid in ids:
        for day, gal in gallons.get(cid, {}).items():
            total[day] += gal
    return total


def served_versions():
    """Every oil_projections.json the site served, newest first, as parsed dicts."""
    commits = subprocess.run(
        ["git", "log", "--first-parent", "--format=%H", "main", "--",
         PROJECTIONS.name],
        cwd=ROOT, capture_output=True, text=True, check=True).stdout.split()
    for sha in commits:
        text = subprocess.run(["git", "show", f"{sha}:{PROJECTIONS.name}"],
                              cwd=ROOT, capture_output=True, text=True,
                              check=True).stdout
        yield json.loads(text)


# ─────────────────────────────────────────────
# Scoring
# ─────────────────────────────────────────────

def last_nightly_projections():
    """
    The projections the last nightly published, from git. The data is rebuilt during the day too
    (rebuild-edits.yml, 2026-12-30), so the file on disk may already hold the pickups to score.
    The file on disk when git has no nightly commit to read.
    """
    def git(*args):
        return subprocess.run(["git", *args], cwd=ROOT, capture_output=True, text=True)
    sha = git("log", "-1", "--format=%H", "--grep=^Nightly oil data update$").stdout.strip()
    shown = git("show", f"{sha}:{PROJECTIONS.name}") if sha else None
    if shown is None or shown.returncode:
        print("No nightly commit in this checkout: scoring the projections on disk")
        return json.loads(PROJECTIONS.read_text())
    return json.loads(shown.stdout)


def score_version(payload, gallons, log):
    """
    Add to `log` (key -> record) every pickup this served version predicted
    that is not logged yet. Returns how many were added.
    """
    as_of = date.fromisoformat(payload["as_of"])
    added = 0
    for row in payload["customers"]:
        ids = member_ids(row)
        days = barrel_gallons(gallons, ids)
        if row.get("last_pickup"):
            last = date.fromisoformat(row["last_pickup"])
            later = sorted(d for d in days if d > last)
        elif row.get("history_start"):
            # A new owner with no pickup yet: their first one, from the start.
            start = date.fromisoformat(row["history_start"])
            later = sorted(d for d in days if d >= start)
        else:
            continue
        if not later:
            continue
        day = later[0]
        key = (day.isoformat(), row["id"])
        if key in log:
            continue

        projected = low = high = line = None
        # Ranked rows, and since 2026-11-02 will-call / limited-data rows,
        # whose estimate is their projected_gal.
        if row.get("projected_gal") is not None:
            base = row["projected_gal"]
            step = (day - as_of).days
            rate = row.get("rate_gpd") or 0
            line_gal = row.get("line_gal")
            # A one-pickup estimate (held_estimate with no rate) exports no
            # line, but it still ramps toward its typical pickup over its gap:
            # its line is the Oil Left level alone (0 without one), and the
            # blend below carries the ramp forward. Scored flat until 2026-12-01.
            if (line_gal is None and not rate and row.get("usual_gap_days")
                    and row.get("avg_collection") is not None):
                line_gal = 0.0
                if payload.get("level_outside_blend") and row.get("oil_left_gallons") is not None:
                    line_gal = float(row["oil_left_gallons"])
            if line_gal is not None:
                # The cycle blend: the straight line moves at the rate, then
                # the builder's blend is applied at the pickup date.
                line = max(0.0, line_gal + rate * step)
                # A file from before the sparsity weight (2026-11-02) leaned
                # a fixed CYCLE_BLEND; its rows carry no cycle_weight.
                # Since 2026-11-16 an Oil Left level is added outside the blend
                # (level_projection); older files leaned it with the line.
                level = 0.0
                if payload.get("level_outside_blend") and row.get("oil_left_gallons") is not None:
                    level = float(row["oil_left_gallons"])
                    if row.get("capacity"):
                        level = min(level, row["capacity"])
                # A closer off-season's closed-day trickle sits outside it too
                # (offseason_gal, 2026-11-30).
                level += row.get("offseason_gal") or 0.0
                # The served file's own factor: since 2026-11-30 its month's
                # (MONTH_FACTORS), always 1.04 before. Files served 2026-12-03 to 05
                # also carry a row town_factor (the town season, removed 2026-12-05):
                # used when present, so those predictions score as shown.
                projected = level + cycle_projection(line - level, max(0.0, row["exposure_days"] + step),
                                                     row.get("usual_gap_days"), row.get("avg_collection"),
                                                     row.get("cycle_weight") or CYCLE_BLEND,
                                                     (payload.get("cycle_factor") or CYCLE_FACTOR)
                                                     * (row.get("town_factor") or 1.0))
            else:
                projected = max(0.0, base + rate * step)
            if base > 0 and row.get("range_low") is not None:
                factor = projected / base
                low, high = row["range_low"] * factor, row["range_high"] * factor
            # Served projections are capped at listed capacity since
            # 2026-10-15; carrying one forward must not run past it either.
            cap = row.get("capacity")
            if cap:
                projected = min(projected, cap)
                if line is not None:
                    line = min(line, cap)
                if high is not None:
                    low, high = min(low, cap), min(high, cap)

        log[key] = {
            "pickup_date": day.isoformat(),
            "customer_id": row["id"],
            "member_ids": ";".join(str(i) for i in ids),
            "customer": row["name"],
            "town": row.get("town") or "",
            # Versions before the ladder (2026-10-08) carry a status, no stage.
            # A projected will-call / limited-data row is scored as its section,
            # so its estimates show as their own line in the by-stage table.
            "stage": (row["section"] if row["section"] != SECTION_RANKED
                      and projected is not None else row.get("stage") or ""),
            "status": row.get("status") or "",
            "section": row["section"],
            "previous_pickup": row["last_pickup"],
            "predicted_as_of": payload["as_of"],
            "prediction_data": (payload.get("data_last_updated") or "")[:10],
            # The builder's MODEL_VERSION; blank for files from before 2026-12-01.
            "model_version": payload.get("model_version") or "",
            "projected": _round(projected),
            "range_low": _round(low),
            "range_high": _round(high),
            "projected_line": _round(line),
        }
        added += 1
    return added


def refresh_actuals(log, gallons, left=None):
    """
    Re-read each logged pickup's gallons from the scrape, plus any Oil Left the
    same day (what the barrel held); recompute the error.
    """
    left = left or {}
    for rec in log.values():
        ids = [int(i) for i in str(rec["member_ids"]).split(";")]
        day = date.fromisoformat(rec["pickup_date"])
        actual = barrel_gallons(gallons, ids).get(day)
        seen = [left[i][day] for i in ids if day in left.get(i, {})]
        rec["oil_left"] = max(seen) if seen and actual is not None else None
        if rec["oil_left"]:
            actual += rec["oil_left"]
        rec["actual"] = actual
        line = rec.get("projected_line")
        rec["error_line"] = (_round(float(line) - actual)
                             if actual is not None and line is not None else None)
        projected = rec["projected"]
        if actual is None or projected in (None, ""):
            rec["error"] = rec["pct_error"] = None
            continue
        rec["error"] = _round(float(projected) - actual)
        # % error: the miss as a share of what was collected (+ = over-projected).
        rec["pct_error"] = _round(100 * rec["error"] / actual) if actual else None


def _round(value):
    return None if value is None else round(value, 1)


# ─────────────────────────────────────────────
# The record
# ─────────────────────────────────────────────

def load_log():
    """key -> record, keeping only the frozen prediction columns."""
    log = {}
    if not LOG_CSV.exists():
        return log
    with open(LOG_CSV, newline="") as f:
        for row in csv.DictReader(f):
            # Rows logged before 2026-10-29 have no projected_line column, and
            # before 2026-12-01 no model_version (blank: an earlier model).
            rec = {k: row.get(k, "") for k in FROZEN}
            rec["customer_id"] = int(rec["customer_id"])
            for k in ("projected", "range_low", "range_high", "projected_line"):
                rec[k] = float(rec[k]) if rec[k] != "" else None
            log[(rec["pickup_date"], rec["customer_id"])] = rec
    return log


def write_log(log):
    with open(LOG_CSV, "w", newline="") as f:
        writer = csv.DictWriter(f, fieldnames=LOG_FIELDS)
        writer.writeheader()
        for key in sorted(log):
            rec = log[key]
            writer.writerow({k: "" if rec.get(k) is None else rec[k] for k in LOG_FIELDS})


# ─────────────────────────────────────────────
# What the page shows
# ─────────────────────────────────────────────

def metrics(records):
    """
    Totals and error measures over scored records. net_error is the sum of
    projected - actual, so over- and under-projections cancel; bias is that as
    a % of gallons collected. WAPE sums the misses without letting them cancel.
    """
    scored = [r for r in records if r["error"] is not None]
    actual = sum(r["actual"] for r in scored)
    net = sum(r["error"] for r in scored)
    return {
        "scored": len(scored),
        "not_projected": sum(1 for r in records if r["projected"] is None
                             and r["actual"] is not None),
        "projected_total": round(sum(float(r["projected"]) for r in scored), 1),
        "actual_total": actual,
        "net_error": round(net, 1),
        "wape": round(100 * sum(abs(r["error"]) for r in scored) / actual, 1) if actual else None,
        "bias": round(100 * net / actual, 1) if actual else None,
        "median_miss": round(statistics.median(abs(r["error"]) for r in scored), 1)
                       if scored else None,
    }


def write_json(log):
    records = [log[k] for k in sorted(log)]
    present = [r for r in records if r["actual"] is not None]
    latest = max((date.fromisoformat(r["pickup_date"]) for r in present), default=None)

    summary = []
    for label, days in WINDOWS:
        start = latest - timedelta(days=days - 1) if (latest and days) else None
        rows = [r for r in present
                if start is None or date.fromisoformat(r["pickup_date"]) >= start]
        summary.append({"window": label, "from": start.isoformat() if start else None,
                        **metrics(rows)})
    # The model the site serves now, on its own: pickups predicted by a file
    # carrying the served file's model_version (none until it has scored one).
    served = json.loads(PROJECTIONS.read_text()) if PROJECTIONS.exists() else {}
    version = served.get("model_version")
    if version:
        rows = [r for r in present if r.get("model_version") == version]
        summary.insert(0, {"window": "Current model", "from": version,
                           "model_version": version, "model_note": served.get("model_note"),
                           **metrics(rows)})

    # By stage only where the served version had stages (since the ladder).
    by_stage = defaultdict(list)
    for r in present:
        if r["projected"] is not None and r["stage"]:
            by_stage[r["stage"]].append(r)
    stages = [{"stage": s, **metrics(rs)} for s, rs in sorted(by_stage.items())]

    not_projected = defaultdict(int)
    for r in present:
        if r["projected"] is None:
            # Renamed 2026-11-02; the frozen log rows keep the old name.
            not_projected[RENAMED.get(r["section"], r["section"])] += 1

    days = defaultdict(list)
    for r in present:
        days[r["pickup_date"]].append({
            "id": r["customer_id"], "name": r["customer"], "town": r["town"],
            "stage": r["stage"] or r["status"], "section": RENAMED.get(r["section"], r["section"]),
            "previous_pickup": r["previous_pickup"],
            "predicted_as_of": r["predicted_as_of"],
            "projected": r["projected"], "range_low": r["range_low"],
            "range_high": r["range_high"], "actual": r["actual"],
            "error": r["error"], "pct_error": r["pct_error"],
        })
    # Within a day: projected rows first, then by name.
    by_day = defaultdict(list)
    for r in present:
        by_day[r["pickup_date"]].append(r)
    day_list = [{"date": d, **metrics(by_day[d]),
                 "rows": sorted(rows, key=lambda x: (x["projected"] is None,
                                                     x["name"].lower()))}
                for d, rows in sorted(days.items(), reverse=True)]

    oil_data = json.loads(OIL_DATA.read_text())
    payload = {
        "data_last_updated": oil_data.get("last_updated"),
        "latest_pickup": latest.isoformat() if latest else None,
        "summary": summary,
        "by_stage": stages,
        "not_projected_by_section": dict(sorted(not_projected.items())),
        "days": day_list,
    }
    OUT_JSON.write_text(json.dumps(payload, ensure_ascii=False, indent=1) + "\n")
    write_line_report(present, latest, version)


def write_line_report(present, latest, version):
    """
    analysis/live_vs_line.md: the served blend against the straight line it
    replaced, on the same pickups (each logged with both since 2026-10-29). Off
    the page since 2026-12-01 (Sarge: the site shows the current model only);
    kept here so the comparison keeps running. Stops and route-days (pickup date
    x geographic region, theme regions left out): the goal is route totals.
    """
    from build_projection_table import load_regions
    theme = set(json.loads(OIL_DATA.read_text()).get("theme_regions", []))
    regions = load_regions()

    def region(cid):
        names = [n for n in regions.get(cid, []) if n not in theme]
        return names[0] if names else "Other"

    paired = [r for r in present if r["error"] is not None and r.get("error_line") is not None]

    def stats(rows):
        a = sum(r["actual"] for r in rows)
        if not a:
            return None
        days = defaultdict(lambda: [0.0, 0.0, 0.0])
        for r in rows:
            d = days[(r["pickup_date"], region(r["customer_id"]))]
            d[0] += r["error"]; d[1] += r["error_line"]; d[2] += r["actual"]
        pct = lambda x: f"{100 * x / a:.1f}%"
        sgn = lambda x: f"{100 * x / a:+.1f}%"
        return [str(len(rows)), str(len(days)),
                pct(sum(abs(r["error"]) for r in rows)), pct(sum(abs(r["error_line"]) for r in rows)),
                sgn(sum(r["error"] for r in rows)), sgn(sum(r["error_line"] for r in rows)),
                pct(sum(abs(d[0]) for d in days.values())), pct(sum(abs(d[1]) for d in days.values()))]

    head = ("| | Pickups | Route-days | Stop WAPE, blend | Stop WAPE, line | Bias, blend | Bias, line "
            "| Route-day WAPE, blend | Route-day WAPE, line |")
    lines = ["# Live test: served blend vs the straight line", "",
             "Written by `analysis/live_test.py` on every run; not shown on the site (Sarge, 2026-12-01). "
             "Blend = the projection the site served (since 2026-10-29); line = the straight line it "
             "replaced, carried to the same pickup date. Since 2026-12-01 the blend also carries the month "
             "factor (`MONTH_FACTORS`) and the line does not. Route-day = pickup date x geographic region; "
             "WAPE and bias as a share of gallons collected (+ = over-projected).", "",
             head, "|---" * 9 + "|"]
    windows = []
    if version:
        windows.append((f"Current model ({version})", [r for r in paired if r.get("model_version") == version]))
    for label, days in WINDOWS:
        start = latest - timedelta(days=days - 1) if (latest and days) else None
        windows.append((label, [r for r in paired
                                if start is None or date.fromisoformat(r["pickup_date"]) >= start]))
    for label, rows in windows:
        s = stats(rows)
        lines.append(f"| {label} | " + (" | ".join(s) if s else "no paired pickups yet" + " |" * 7) + " |")
    lines += ["", "By month of pickup:", "", head, "|---" * 9 + "|"]
    by_month = defaultdict(list)
    for r in paired:
        by_month[r["pickup_date"][:7]].append(r)
    for month in sorted(by_month):
        lines.append(f"| {month} | " + " | ".join(stats(by_month[month])) + " |")
    OUT_LINE.write_text("\n".join(lines) + "\n")


# ─────────────────────────────────────────────

def main():
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--backfill", action="store_true",
                        help="score every served version in git, newest first")
    args = parser.parse_args()

    gallons = gallons_by_date()
    log = load_log()
    before = len(log)

    if args.backfill:
        for payload in served_versions():
            score_version(payload, gallons, log)
    else:
        score_version(last_nightly_projections(), gallons, log)

    refresh_actuals(log, gallons, oil_left_by_date())
    write_log(log)
    write_json(log)
    print(f"Live test: {len(log) - before} new pickup(s) scored, {len(log)} in the log. "
          f"Wrote {LOG_CSV.name} and {OUT_JSON.name}")


if __name__ == "__main__":
    main()
