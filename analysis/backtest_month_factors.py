#!/usr/bin/env python3
"""
Month factors (Sarge, 2026-11-30; Dec 0.92 / Jan 0.93 since 2026-12-01): do
build_projection_table.MONTH_FACTORS on top of CYCLE_FACTOR make ROUTE totals
more accurate?

Prompted by the live test's overshoot in late November 2026 (7 days +17.6%,
30 days +4.8%): the build_row replay shows the same in nearly every year,
December over, March-April under, so it is seasonal, not a drift.

The replay is production's: build_row at every pickup 2018-26 with the
history before it (backtest_closer_estimates' loader; today's registries,
so overrides are hindsight). It runs twice, as built and with MONTH_FACTORS
emptied (x1.04 all year). Every row on a day takes the same factor, so only
gallons move, never the order.

Scored on route-days, as backtest_closer_estimates: (date, geographic
region), every visited stop with a clock of at most 180 days and a daily
rate, plus any other row whose figure the factors move. Route-day WAPE =
sum |sum projected - sum collected| / sum collected over the route-days in
the factor months; deltas paired, bootstrap over route-days (95%). Periods:
chosen on 2021-23, confirmed on 2024-26 and 2018-19. Also by year, and the
stop bias by month before and after.

    python3 analysis/backtest_month_factors.py
        before = x1.04 all year; writes analysis/month_factors.md
    python3 analysis/backtest_month_factors.py --before 12=0.95,1=0.95
        before = MONTH_FACTORS with those months replaced (here the factors
        before 2026-12-01); writes analysis/month_factors_dec_jan.md, and adds
        each changed month's leave-one-year-out fit (route-day WAPE, factors
        0.85-1.15) and its route-day WAPE and bias by factor

Standard library + the builder; deterministic (seeded bootstrap).
"""

import argparse
import random
from collections import defaultdict
from multiprocessing import Pool
from pathlib import Path

import backtest_closer_estimates as bce
import build_projection_table as bpt

HERE = Path(__file__).resolve().parent
OUT_REPORT = HERE / "month_factors.md"
SEED, BOOT = 7, 2000


def _init(factors):
    bce._load()
    if factors is not None:
        bpt.MONTH_FACTORS = factors


def _score(job):
    return bce._score((job[0], job[1], False))


def replay(factors=None):
    """Every pickup's record, with MONTH_FACTORS replaced by `factors` unless None."""
    bce._load()
    pickups = bce._state["pickups"]
    jobs = [(c, k) for c in sorted(pickups) for k in range(1, len(pickups[c]))
            if pickups[c][k]["date"].year >= 2018]
    with Pool(8, initializer=_init, initargs=(factors,)) as pool:
        return {(r["cid"], r["date"]): r for r in pool.map(_score, jobs, chunksize=100) if r}


def route_days(keys, new, old):
    d = defaultdict(lambda: [0.0, 0.0, 0.0])
    for k in keys:
        s = d[(new[k]["date"], new[k]["region"])]
        s[0] += new[k]["shown"]; s[1] += old[k]["shown"]; s[2] += new[k]["actual"]
    return list(d.values())


def stats(v, rng):
    f = lambda s: 100 * sum(abs(x[0] - x[2]) - abs(x[1] - x[2]) for x in s) / sum(x[2] for x in s)
    bs = sorted(f(rng.choices(v, k=len(v))) for _ in range(BOOT))
    a = sum(x[2] for x in v)
    return {"delta": f(v), "lo": bs[int(.025 * BOOT)], "hi": bs[int(.975 * BOOT)],
            "wape0": 100 * sum(abs(x[1] - x[2]) for x in v) / a,
            "wape1": 100 * sum(abs(x[0] - x[2]) for x in v) / a,
            "bias0": 100 * (sum(x[1] for x in v) - a) / a, "bias1": 100 * (sum(x[0] for x in v) - a) / a,
            "better": sum(abs(x[0] - x[2]) < abs(x[1] - x[2]) - 1e-9 for x in v),
            "worse": sum(abs(x[0] - x[2]) > abs(x[1] - x[2]) + 1e-9 for x in v), "n": len(v)}


def row(label, s):
    return (f"| {label} | {s['n']} | {s['bias0']:+.1f}% -> {s['bias1']:+.1f}% | "
            f"{s['wape0']:.1f} -> {s['wape1']:.1f} | {s['delta']:+.2f} [{s['lo']:+.2f}, {s['hi']:+.2f}] | "
            f"{s['better']} / {s['worse']} |")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--before", help="month=factor,... replacing MONTH_FACTORS for the 'before' side")
    args = ap.parse_args()
    if args.before:
        changed_months = {int(m): float(f) for m, f in (x.split("=") for x in args.before.split(","))}
        before = {**bpt.MONTH_FACTORS, **changed_months}
        out, before_text = HERE / "month_factors_dec_jan.md", f"MONTH_FACTORS with {args.before}"
    else:
        changed_months, before = None, {}
        out, before_text = OUT_REPORT, f"x{bpt.CYCLE_FACTOR:g} all year"
    old, new = replay(before), replay()
    assert old.keys() == new.keys()
    moved = {k for k in new if abs(new[k]["shown"] - old[k]["shown"]) > 1e-9}
    factor_months = set(changed_months or bpt.MONTH_FACTORS)
    outside = [k for k in moved if new[k]["date"].month not in factor_months]
    assert not outside, f"{len(outside)} pickups moved outside the factor months"
    universe = [k for k in new if (new[k]["gap"] <= 180 and new[k]["section"] not in bce.NO_RATE)
                or k in moved]
    months = [k for k in universe if new[k]["date"].month in factor_months]
    rng = random.Random(SEED)
    head = ["| Period | Route-days | Route-day bias before -> after | Route-day WAPE before -> after | "
            "Delta [95%] | Route-days better / worse |", "|---|---|---|---|---|---|"]
    title = ", ".join(f"{m}: x{f:g}" for m, f in sorted(bpt.MONTH_FACTORS.items()))
    lines = [f"# Month factors ({title})", "",
             "Generated by `analysis/backtest_month_factors.py`; see its docstring for the method. "
             f"Before = {before_text}; after = as built. {len(moved)} of {len(new)} "
             "replayed pickups move, all in the changed months.", "",
             "### Route-days in the factor months", ""] + head
    for name, years in bce.PERIODS:
        ks = [k for k in months if new[k]["date"].year in years]
        lines.append(row(name, stats(route_days(ks, new, old), rng)))
    lines += ["", "### By year (factor months)", ""] + head
    for y in range(2018, 2027):
        ks = [k for k in months if new[k]["date"].year == y]
        if ks:
            lines.append(row(str(y), stats(route_days(ks, new, old), rng)))
    lines += ["", "### By month and part (route-days)", ""] + head
    parts = ([(f"month {m}", (m,)) for m in sorted(changed_months)] if changed_months
             else [("Nov-Jan", (11, 12, 1)), ("Mar-Apr", (3, 4))])
    for label, ms in parts:
        for name, years in bce.PERIODS[1:]:
            ks = [k for k in months if new[k]["date"].month in ms and new[k]["date"].year in years]
            lines.append(row(f"{label}, {name}", stats(route_days(ks, new, old), rng)))
    lines += ["", "### Stop bias by month, 2024-26 (all scored stops)", "",
              "| Month | Pickups | Bias before | Bias after |", "|---|---|---|---|"]
    for m in range(1, 13):
        ks = [k for k in universe if new[k]["date"].month == m and new[k]["date"].year >= 2024]
        a = sum(new[k]["actual"] for k in ks)
        if a:
            lines.append(f"| {m} | {len(ks)} | {100 * (sum(old[k]['shown'] for k in ks) - a) / a:+.1f}% | "
                         f"{100 * (sum(new[k]['shown'] for k in ks) - a) / a:+.1f}% |")
    per = defaultdict(lambda: [0.0, 0.0])
    for k in months:
        per[new[k]["cid"]][0] += abs(new[k]["shown"] - new[k]["actual"])
        per[new[k]["cid"]][1] += abs(old[k]["shown"] - new[k]["actual"])
    lines += ["", f"Customers (stop error in the factor months, all years): "
              f"{sum(a < b - 1e-9 for a, b in per.values())} better, "
              f"{sum(a > b + 1e-9 for a, b in per.values())} worse."]
    if changed_months:
        lines += loyo(changed_months, old, new, universe)
    out.write_text("\n".join(lines) + "\n")
    print("\n".join(lines))


def loyo(changed_months, old, new, universe):
    """
    Per changed month: the factor (0.85-1.15) with the lowest route-day WAPE
    on the other 8 years, for each year left out, scored on that year; and
    route-day WAPE and bias by factor over all years. A factor f is applied
    by rescaling each row's projection between the two replays (exact while
    the blend is linear in the factor and below capacity; capped rows stay).
    """
    grid = [round(0.85 + 0.01 * i, 2) for i in range(31)]
    lines = ["", "### Leave-one-year-out and the factor curve (route-days)", ""]
    for m, f_old in sorted(changed_months.items()):
        f_new = bpt.MONTH_FACTORS[m]
        ks = [k for k in universe if new[k]["date"].month == m]
        def at(k, f):
            a, b = old[k]["shown"], new[k]["shown"]
            if abs(b - a) < 1e-12:
                return b
            return a + (b - a) * (f - f_old) / (f_new - f_old)
        days = defaultdict(list)
        for k in ks:
            days[(new[k]["date"], new[k]["region"])].append(k)
        def err(f, years):
            e = a = p = 0.0
            for key, group in days.items():
                if key[0].year in years:
                    act = sum(new[k]["actual"] for k in group); pr = sum(at(k, f) for k in group)
                    e += abs(pr - act); a += act; p += pr
            return e, a, p
        years = sorted({k[1].year for k in ks})
        fits, e_fit, e_old, total = [], 0.0, 0.0, 0.0
        for y in years:
            train = [t for t in years if t != y]
            f = min(grid, key=lambda g: err(g, train)[0])
            fits.append(f"{y}: {f:.2f}")
            e1, a1, _ = err(f, [y]); e0, _, _ = err(f_old, [y])
            e_fit += e1; e_old += e0; total += a1
        lines.append(f"- Month {m} ({f_old:g} -> {f_new:g}): fitted factor per left-out year {', '.join(fits)}; "
                     f"left-out route-day WAPE {100 * e_old / total:.2f} at {f_old:g} -> {100 * e_fit / total:.2f} fitted "
                     f"({100 * (e_fit - e_old) / total:+.2f})")
        curve = []
        for g in (0.88, 0.90, 0.92, 0.93, 0.95, 0.97, 1.00):
            e, a, p = err(g, years)
            curve.append(f"{g:.2f}: WAPE {100 * e / a:.2f}, bias {100 * (p - a) / a:+.1f}%")
        lines.append("  - by factor, all years: " + "; ".join(curve))
    return lines


if __name__ == "__main__":
    main()
