#!/usr/bin/env python3
"""
Will-call stale cut (Sarge, 2026-12-10): should a will-call account keep its
estimate past STALE_DAYS (180) without a pickup, up to a multiple of its usual
gap? 20 of 34 will-calls usually go over 180 days between pickups, so the
plain cut drops them to stale (no figure) just as their barrels near a pickup.

Rule (build_projection_table.will_call_stale_days): a will-call row stays
will-call, with its held_estimate, until

    max(STALE_DAYS, min(WILL_CALL_STALE_CAP, WILL_CALL_STALE_MULTIPLE x usual gap))

days without a pickup. Multiple 0 = the builder before the rule.

The replay is production's: build_row at every pickup 2018-26 with the
history before it (today's registries, so the overrides are hindsight, as in
every build_row replay), once per variant. Only pickups that were stale will-
calls change (shown 0 -> an estimate); the script asserts that.

Scored on route-days, as backtest_closer_estimates.py: a pickup's route-day is
(date, geographic region). A route-day's error is |sum projected - sum
collected| over every visited stop with a clock of at most 180 days and a daily
rate, plus the changed rows whatever their clock. Route-day WAPE over the
route-days that hold a changed row; paired deltas with a bootstrap over
route-days (95%). Periods: chosen on 2021-23, confirmed on 2024-26 and 2018-19.

    python3 analysis/backtest_will_call_stale.py

Writes analysis/will_call_stale.md. Standard library + the builder;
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
OUT_REPORT = HERE / "will_call_stale.md"

PERIODS = [("all 2018-26", range(2018, 2027)), ("dev 2021-23", (2021, 2022, 2023)),
           ("confirm 2024-26", (2024, 2025, 2026)), ("2018-19", (2018, 2019))]
NO_RATE = set(bpt.NO_RATE_SECTIONS.values())
SEED, BOOT = 7, 2000
# (label, multiple, cap); multiple 0 is the builder before the rule.
VARIANTS = [("1.0x gap, cap 365", 1.0, 365), ("1.5x gap, cap 365", 1.5, 365),
            ("2.0x gap, cap 365", 2.0, 365), ("1.5x gap, no cap", 1.5, 10_000)]

_state = {}


def _load(multiple=None, cap=None):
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
    if multiple is not None:
        bpt.WILL_CALL_STALE_MULTIPLE, bpt.WILL_CALL_STALE_CAP = multiple, cap


def _score(job):
    cid, k = job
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
    shown = row["current_projected_gallons"]
    return {"cid": cid, "date": asof, "actual": ps[k]["gallons"], "gap": gap,
            "region": geo[0] if geo else "Other", "section": row["table_section"],
            "shown": 0.0 if shown is None else shown, "cap": s["capacities"].get(cid)}


def replay(multiple, cap):
    _load()
    jobs = [(c, k) for c in sorted(_state["pickups"])
            for k in range(1, len(_state["pickups"][c]))
            if _state["pickups"][c][k]["date"].year >= 2018]
    with Pool(8, initializer=_load, initargs=(multiple, cap)) as pool:
        return {(r["cid"], r["date"]): r
                for r in pool.map(_score, jobs, chunksize=100) if r}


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


def wape(v, i):
    return 100 * sum(abs(x[i] - x[2]) for x in v) / sum(x[2] for x in v)


def bias(v, i):
    a = sum(x[2] for x in v)
    return 100 * (sum(x[i] for x in v) - a) / a


def section(lines, label, changed, new, old, universe, rng):
    lines += [f"### {label}", "",
              "| Period | Pickups (customers) | Route-days | Stop bias after | "
              "Stop WAPE after | Route-day bias before -> after | "
              "Route-day WAPE before -> after | Delta [95%] | Route-days better / worse |",
              "|---|---|---|---|---|---|---|---|---|"]
    uni = set(universe)
    for name, years in PERIODS:
        t = [k for k in changed if new[k]["date"].year in years]
        if not t:
            continue
        days = {(new[k]["date"], new[k]["region"]) for k in t}
        rows = [k for k in uni if (new[k]["date"], new[k]["region"]) in days]
        v = route_days(rows, new, old)
        d, lo, hi = delta(v, rng)
        better = sum(abs(x[0] - x[2]) < abs(x[1] - x[2]) - 1e-9 for x in v)
        worse = sum(abs(x[0] - x[2]) > abs(x[1] - x[2]) + 1e-9 for x in v)
        a = sum(new[k]["actual"] for k in t)
        sb = 100 * (sum(new[k]["shown"] for k in t) - a) / a
        sw = 100 * sum(abs(new[k]["shown"] - new[k]["actual"]) for k in t) / a
        lines.append(f"| {name} | {len(t)} ({len({new[k]['cid'] for k in t})}) | {len(days)} | "
                     f"{sb:+.1f}% | {sw:.1f} | {bias(v, 1):+.1f}% -> {bias(v, 0):+.1f}% | "
                     f"{wape(v, 1):.1f} -> {wape(v, 0):.1f} | {d:+.2f} [{lo:+.2f}, {hi:+.2f}] | "
                     f"{better} / {worse} |")
    lines.append("")


def main():
    old = replay(0, 0)
    lines = ["# Will-call stale cut", "",
             "Generated by `analysis/backtest_will_call_stale.py`; see its docstring for the "
             "method. Before = a will-call goes stale (no figure) at 180 days; after = it keeps "
             "its estimate to the variant's limit. Negative delta = route totals closer to what "
             "was collected.", ""]
    for label, multiple, cap in VARIANTS:
        new = replay(multiple, cap)
        assert old.keys() == new.keys()
        changed = [k for k in new if abs(new[k]["shown"] - old[k]["shown"]) > 1e-9]
        odd = [k for k in changed
               if not (old[k]["section"] == bpt.SECTION_STALE
                       and new[k]["section"] == bpt.SECTION_WILL_CALL)]
        assert not odd, f"{len(odd)} changed pickups that were not stale will-calls: {odd[:5]}"
        universe = [k for k in new if (new[k]["gap"] <= 180 and new[k]["section"] not in NO_RATE)
                    or k in set(changed)]
        rng = random.Random(SEED)
        section(lines, f"{label}: {len(changed)} pickups change", changed, new, old,
                universe, rng)
        if multiple == 1.5 and cap == 365:
            ex = sorted(changed, key=lambda k: -new[k]["actual"])[:12]
            lines += ["Largest changed pickups (1.5x, cap 365):", "",
                      "| Customer | Date | Days since | Estimate | Collected | Capacity |",
                      "|---|---|---|---|---|---|"]
            lines += [f"| {k[0]} | {k[1]} | {new[k]['gap']} | {new[k]['shown']:.0f} | "
                      f"{new[k]['actual']:.0f} | {new[k]['cap'] or ''} |" for k in ex]
            lines.append("")
    OUT_REPORT.write_text("\n".join(lines) + "\n")
    print("\n".join(lines))


if __name__ == "__main__":
    main()
