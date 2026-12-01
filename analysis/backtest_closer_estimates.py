#!/usr/bin/env python3
"""
Closer estimates (Sarge, 2026-11-30): does giving held-out closers a number
make ROUTE totals more accurate than leaving them at 0?

The goal is route-day accuracy: per route-day, projected minus collected
summed over the stops should be near 0, and Jim would rather have a light
number on every stop than none. Two rules, both in build_projection_table
(CLOSER_RANGE_FACTORS has the rule text):

  H1  closed: its own off-season trickle x days (a held closer), and the
      same trickle over the closed days of a ranked closer off-season
  J4  season open, awaiting its first pickup: the opening as a pickup,
      ramping to the typical pickup over the usual gap, x CYCLE_FACTOR

The replay is production's: build_row at every pickup 2018-26 with the
history before it (today's registries, so the overrides are hindsight, as in
every build_row replay). It runs twice, once as built and once with both
rules switched off (closer_estimate -> None, offseason_rate -> None), so the
"today" side is the builder as it was before them.

Scored on route-days: a pickup's route-day is (date, geographic region), a
proxy for a truck's day (theme regions left out; real routes exist only
since 2026-10-18). A route-day's error is |sum projected - sum collected|
over every visited stop on it with a clock of at most 180 days and a daily
rate (event, on-demand and lump-sum accounts out), plus the changed rows
whatever their clock. Route-day WAPE = sum of those errors / sum collected,
over the route-days that hold a changed row. Deltas are paired, with a
bootstrap over route-days (95%). Periods: chosen on 2021-23, confirmed on
2024-26 and 2018-19.

It also prints the range factors (20th/80th percentile of actual /
estimate on 2021-23) for CLOSER_RANGE_FACTORS.

    python3 analysis/backtest_closer_estimates.py

Writes analysis/closer_estimates.md. Standard library + the builder;
deterministic (seeded bootstrap).
"""

import json
import random
from collections import defaultdict
from datetime import date
from multiprocessing import Pool
from pathlib import Path

import backtest_steady_rate as bt
import build_projection_table as bpt

HERE = Path(__file__).resolve().parent
OUT_REPORT = HERE / "closer_estimates.md"

PERIODS = [("all 2018-26", range(2018, 2027)), ("dev 2021-23", (2021, 2022, 2023)),
           ("confirm 2024-26", (2024, 2025, 2026)), ("2018-19", (2018, 2019))]
NO_RATE = set(bpt.NO_RATE_SECTIONS.values())
SEED, BOOT = 7, 2000

_state = {}


def _load():
    pickups = bt.load_pickups(ids=None)
    capacities, regions = bpt.load_capacities(), bpt.load_regions()
    checks = bpt.load_empty_checks(date.max)
    bpt._check_registries()
    bpt.apply_history_starts(pickups, checks)
    bpt.combine_shared(pickups, checks, capacities, regions, set(pickups))
    thefts, _ = bpt.apply_thefts(pickups, date.max)
    oil_left = bpt.apply_oil_left(pickups, bpt.load_oil_left(date.max))
    theme = set(json.loads(bpt.OIL_DATA.read_text())["theme_regions"])
    _state.update(pickups=pickups, capacities=capacities, regions=regions, checks=checks,
                  thefts=thefts, oil_left=oil_left, theme=theme)


def _switch_off():
    bpt.closer_estimate = lambda *args, **kwargs: None
    bpt.offseason_rate = lambda *args, **kwargs: None


def _shown(row):
    v = row["current_projected_gallons"]
    return 0.0 if v is None else v


def _score(job):
    cid, k, off = job
    if off and not _state.get("off"):
        _switch_off()
        _state["off"] = True
    s = _state
    ps = s["pickups"][cid]
    asof, hist = ps[k]["date"], ps[:k]
    try:
        row = bpt.build_row(cid, hist, asof, s["capacities"].get(cid), s["regions"], {},
                            [d for d in s["checks"].get(cid, ()) if d < asof],
                            [t for t in s["thefts"].get(cid, ()) if t[0] < asof],
                            [o for o in s["oil_left"].get(cid, ()) if o[0] < asof])
    except SystemExit:
        return None
    gap = (asof - hist[-1]["date"]).days
    if not 0 < gap <= 1000:
        return None
    geo = [n for n in s["regions"].get(cid, []) if n not in s["theme"]]
    return {"cid": cid, "date": asof, "actual": ps[k]["gallons"], "gap": gap,
            "region": geo[0] if geo else "Other", "section": row["table_section"],
            "shown": _shown(row), "basis": row["estimate_basis"] or "",
            "stage": row["stage"]}


def replay(off):
    _load()
    jobs = [(c, k, off) for c in sorted(_state["pickups"])
            for k in range(1, len(_state["pickups"][c]))
            if _state["pickups"][c][k]["date"].year >= 2018]
    with Pool(8, initializer=_load) as pool:
        return {(r["cid"], r["date"]): r
                for r in pool.map(_score, jobs, chunksize=100) if r}


def kind(r):
    if r["section"] == bpt.SECTION_SEASONAL and r["basis"].startswith("closed"):
        return "H1 held closed"
    if r["section"] == bpt.SECTION_SEASONAL and r["basis"].startswith("season open"):
        return "J4 awaiting first pickup"
    if r["stage"] == bpt.STAGE_CLOSER_OFF:
        return "H1 ranked off-season"
    return None


def route_days(rows, new, old):
    d = defaultdict(lambda: [0.0, 0.0, 0.0])
    for key in rows:
        r = new[key]
        s = d[(r["date"], r["region"])]
        s[0] += r["shown"]; s[1] += old[key]["shown"]; s[2] += r["actual"]
    return list(d.values())


def delta(v, rng):
    f = lambda s: 100 * sum(abs(x[0] - x[2]) - abs(x[1] - x[2]) for x in s) / sum(x[2] for x in s)
    bs = sorted(f(rng.choices(v, k=len(v))) for _ in range(BOOT))
    return f(v), bs[int(.025 * BOOT)], bs[int(.975 * BOOT)]


def bias(v, i):
    a = sum(x[2] for x in v)
    return 100 * (sum(x[i] for x in v) - a) / a


def wape(v, i):
    return 100 * sum(abs(x[i] - x[2]) for x in v) / sum(x[2] for x in v)


def section(lines, label, changed, new, old, universe, rng):
    lines += [f"### {label}", "",
              "| Period | Pickups (customers) | Route-days | Stop bias before -> after | "
              "Route-day bias before -> after | Route-day WAPE before -> after | "
              "Delta [95%] | Route-days better / worse | Customers better / worse |",
              "|---|---|---|---|---|---|---|---|---|"]
    for name, years in PERIODS:
        t = [k for k in changed if new[k]["date"].year in years]
        if not t:
            continue
        days = {(new[k]["date"], new[k]["region"]) for k in t}
        rows = [k for k in universe if (new[k]["date"], new[k]["region"]) in days]
        v = route_days(rows, new, old)
        d, lo, hi = delta(v, rng)
        better = sum(abs(x[0] - x[2]) < abs(x[1] - x[2]) - 1e-9 for x in v)
        worse = sum(abs(x[0] - x[2]) > abs(x[1] - x[2]) + 1e-9 for x in v)
        per = defaultdict(lambda: [0.0, 0.0])
        for k in t:
            per[new[k]["cid"]][0] += abs(new[k]["shown"] - new[k]["actual"])
            per[new[k]["cid"]][1] += abs(old[k]["shown"] - new[k]["actual"])
        cb = sum(a < b - 1e-9 for a, b in per.values())
        cw = sum(a > b + 1e-9 for a, b in per.values())
        a = sum(new[k]["actual"] for k in t)
        sb0 = 100 * (sum(old[k]["shown"] for k in t) - a) / a
        sb1 = 100 * (sum(new[k]["shown"] for k in t) - a) / a
        lines.append(f"| {name} | {len(t)} ({len({new[k]['cid'] for k in t})}) | {len(days)} | "
                     f"{sb0:+.1f}% -> {sb1:+.1f}% | {bias(v, 1):+.1f}% -> {bias(v, 0):+.1f}% | "
                     f"{wape(v, 1):.1f} -> {wape(v, 0):.1f} | {d:+.2f} [{lo:+.2f}, {hi:+.2f}] | "
                     f"{better} / {worse} | {cb} / {cw} |")
    lines.append("")


def main():
    old = replay(off=True)
    new = replay(off=False)
    assert old.keys() == new.keys()
    changed = [k for k in new if abs(new[k]["shown"] - old[k]["shown"]) > 1e-9]
    other = [k for k in changed if kind(new[k]) is None]
    assert not other, f"{len(other)} pickups changed outside the closer rows"
    universe = [k for k in new if (new[k]["gap"] <= 180 and new[k]["section"] not in NO_RATE)
                or k in set(changed)]
    rng = random.Random(SEED)
    by_kind = defaultdict(list)
    for k in changed:
        by_kind[kind(new[k])].append(k)

    lines = ["# Closer estimates (H1, J4)", "",
             "Generated by `analysis/backtest_closer_estimates.py`; see its docstring for the "
             "method. Before = the builder with both rules off; after = as built. Only the "
             f"closer rows change: {len(changed)} of {len(new)} replayed pickups.", ""]
    section(lines, "H1: closed closers (held, and ranked off-season)",
            by_kind["H1 held closed"] + by_kind["H1 ranked off-season"], new, old, universe, rng)
    section(lines, "J4: season open, awaiting the first pickup",
            by_kind["J4 awaiting first pickup"], new, old, universe, rng)
    section(lines, "Both together", changed, new, old, universe, rng)

    lines += ["### Range factors (2021-23: 20th / 80th percentile of actual / estimate)", ""]
    for label, prefix in (("closed", "closed"), ("awaiting first pickup", "season open")):
        ratios = sorted(new[k]["actual"] / new[k]["shown"] for k in new
                        if new[k]["section"] == bpt.SECTION_SEASONAL
                        and new[k]["basis"].startswith(prefix) and new[k]["shown"] > 0
                        and new[k]["date"].year in (2021, 2022, 2023))
        if ratios:
            q = lambda p: ratios[min(len(ratios) - 1, int(p * len(ratios)))]
            lines.append(f"- {label}: x{q(.2):.2f} to x{q(.8):.2f} ({len(ratios)} pickups)")
    OUT_REPORT.write_text("\n".join(lines) + "\n")
    print("\n".join(lines))


if __name__ == "__main__":
    main()
