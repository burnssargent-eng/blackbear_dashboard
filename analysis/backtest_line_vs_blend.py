#!/usr/bin/env python3
"""
Cycle blend vs the straight line on ROUTE totals (Sarge, 2026-12-01). The
blend was adopted on 2026-10-29 on stop WAPE; the live test then showed the
line ahead on route-days (route-day WAPE 14.3% vs 16.8%, 36 route-days,
29 Oct - 30 Nov 2026), so this asks the backtest the route question.

The replay is production's: build_row at every pickup 2018-26 with the
history before it (backtest_closer_estimates' loader; today's registries).
Blend = the projection as served (current_projected_gallons, with the month
factor); line = line_projected_gallons capped at capacity, the straight line
the live test logs; a stop with no line (a one-pickup estimate) scores its
served figure on both sides. Variants give the line the month factor, and
x1.04 too, and take the month factor off the blend.

Scored on route-days (date x geographic region), every visited stop with a
clock of at most 180 days and a daily rate plus every projected row; deltas
paired, bootstrap over route-days (95%). Periods 2021-23, 2024-26, 2018-19;
also by month, by year, and the live test's window (29 Oct - 30 Nov) in past
years.

    python3 analysis/backtest_line_vs_blend.py

Writes analysis/line_vs_blend.md. Standard library + the builder;
deterministic (seeded bootstrap).
"""

import random
from collections import defaultdict
from datetime import date
from multiprocessing import Pool
from pathlib import Path

import backtest_closer_estimates as bce
import build_projection_table as bpt

OUT_REPORT = Path(__file__).resolve().parent / "line_vs_blend.md"
PERIODS = [("dev 2021-23", (2021, 2022, 2023)), ("confirm 2024-26", (2024, 2025, 2026)),
           ("2018-19", (2018, 2019)), ("all 2018-26", tuple(range(2018, 2027)))]
ALL = tuple(range(2018, 2027))


def _score(job):
    cid, k = job
    s = bce._state
    ps = s["pickups"][cid]
    asof, hist = ps[k]["date"], ps[:k]
    cap = s["capacities"].get(cid)
    try:
        row = bpt.build_row(cid, hist, asof, cap, s["regions"], {},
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
    level = 0.0
    if row.get("oil_left_gallons") is not None:
        level = min(row["oil_left_gallons"], cap) if cap else row["oil_left_gallons"]
    level += row.get("offseason_gallons") or 0.0
    return {"date": asof, "actual": ps[k]["gallons"], "gap": gap,
            "region": geo[0] if geo else "Other", "section": row["table_section"],
            "shown": 0.0 if shown is None else shown, "projected": shown is not None,
            "raw": row["model_projected_gallons"],
            "line": row["line_projected_gallons"] if shown is not None else None,
            "level": level, "cap": cap, "mf": bpt.MONTH_FACTORS.get(asof.month, 1.0),
            "scalable": bool(shown is not None and row.get("usual_gap_days")
                             and row.get("avg_collection") is not None
                             and not (row["estimate_basis"] or "").startswith("closed"))}


def replay():
    bce._load()
    P = bce._state["pickups"]
    jobs = [(c, k) for c in sorted(P) for k in range(1, len(P[c])) if P[c][k]["date"].year >= 2018]
    with Pool(8, initializer=bce._load) as pool:
        return [r for r in pool.map(_score, jobs, chunksize=100) if r]


def capped(v, r):
    return min(v, r["cap"]) if r["cap"] else v


def blend(r):
    return r["shown"]


def blend_no_month(r):
    """The blend at x1.04 all year: the month factor taken off its blend part."""
    if not r["projected"] or not r["scalable"] or r["mf"] == 1.0:
        return r["shown"]
    return capped(r["level"] + (r["raw"] - r["level"]) / r["mf"], r)


def line(r):
    return capped(r["line"], r) if r["line"] is not None else r["shown"]


def line_month(r):
    return r["shown"] if r["line"] is None else capped(r["level"] + (r["line"] - r["level"]) * r["mf"], r)


def line_full(r):
    return (r["shown"] if r["line"] is None
            else capped(r["level"] + (r["line"] - r["level"]) * bpt.CYCLE_FACTOR * r["mf"], r))


def main():
    recs = replay()
    no_rate = set(bpt.NO_RATE_SECTIONS.values())
    rows = [r for r in recs if (r["gap"] <= 180 and r["section"] not in no_rate) or r["projected"]]
    rng = random.Random(7)

    def compare(f, g, keep, boot=1000):
        days = defaultdict(lambda: [0.0, 0.0, 0.0])
        stops = [r for r in rows if keep(r)]
        for r in stops:
            d = days[(r["date"], r["region"])]
            d[0] += f(r); d[1] += g(r); d[2] += r["actual"]
        v = list(days.values())
        a = sum(x[2] for x in v)
        delta = lambda s: 100 * sum(abs(x[0] - x[2]) - abs(x[1] - x[2]) for x in s) / sum(x[2] for x in s)
        bs = sorted(delta(rng.choices(v, k=len(v))) for _ in range(boot))
        sa = sum(r["actual"] for r in stops)
        return {"n": len(v), "d": delta(v), "lo": bs[int(.025 * boot)], "hi": bs[int(.975 * boot)],
                "wf": 100 * sum(abs(x[0] - x[2]) for x in v) / a, "wg": 100 * sum(abs(x[1] - x[2]) for x in v) / a,
                "bf": 100 * (sum(x[0] for x in v) - a) / a, "bg": 100 * (sum(x[1] for x in v) - a) / a,
                "better": sum(abs(x[0] - x[2]) < abs(x[1] - x[2]) - 1e-9 for x in v),
                "worse": sum(abs(x[0] - x[2]) > abs(x[1] - x[2]) + 1e-9 for x in v),
                "sf": 100 * sum(abs(f(r) - r["actual"]) for r in stops) / sa,
                "sg": 100 * sum(abs(g(r) - r["actual"]) for r in stops) / sa}

    head = ("| Period | Route-days | Route-day WAPE, blend | Route-day WAPE, line | Delta [95%] | "
            "Route-day bias, blend | Route-day bias, line | Route-days better / worse | Stop WAPE, blend / line |")
    sep = "|---" * 9 + "|"
    out = ["# Cycle blend vs the straight line on route totals", "",
           "Generated by `analysis/backtest_line_vs_blend.py`; see its docstring. Delta = blend minus line "
           "(negative = the blend's route totals miss less).", "",
           f"{len(rows)} scored stops, {sum(r['line'] is not None for r in rows)} with a straight line; "
           "the rest score the same on both sides.", ""]
    for title, f, g in (("Blend as served vs the plain line (the live test's comparison)", blend, line),
                        ("Blend as served vs the line with the same month factor", blend, line_month),
                        ("Blend at x1.04, no month factor, vs the plain line (the 2026-10-29 setup)",
                         blend_no_month, line),
                        ("Blend as served vs the line x 1.04 x month factor", blend, line_full)):
        out += [f"### {title}", "", head, sep]
        for label, years in PERIODS:
            c = compare(f, g, lambda r, ys=years: r["date"].year in ys)
            out.append(f"| {label} | {c['n']} | {c['wf']:.2f} | {c['wg']:.2f} | {c['d']:+.2f} [{c['lo']:+.2f}, "
                       f"{c['hi']:+.2f}] | {c['bf']:+.1f}% | {c['bg']:+.1f}% | {c['better']} / {c['worse']} | "
                       f"{c['sf']:.1f} / {c['sg']:.1f} |")
        out.append("")
    for title, groups in (("By month, all years (blend as served vs plain line)",
                           [(str(m), lambda r, m=m: r["date"].month == m) for m in range(1, 13)]),
                          ("By year (blend as served vs plain line)",
                           [(str(y), lambda r, y=y: r["date"].year == y) for y in ALL]),
                          ("The live test's window, 29 Oct - 30 Nov, in past years",
                           [(str(y), lambda r, y=y: date(y, 10, 29) <= r["date"] <= date(y, 11, 30))
                            for y in range(2018, 2026)])):
        out += [f"### {title}", "", head, sep]
        for label, keep in groups:
            c = compare(blend, line, keep, boot=300)
            out.append(f"| {label} | {c['n']} | {c['wf']:.2f} | {c['wg']:.2f} | {c['d']:+.2f} [{c['lo']:+.2f}, "
                       f"{c['hi']:+.2f}] | {c['bf']:+.1f}% | {c['bg']:+.1f}% | {c['better']} / {c['worse']} | "
                       f"{c['sf']:.1f} / {c['sg']:.1f} |")
        out.append("")
    OUT_REPORT.write_text("\n".join(out) + "\n")
    print("\n".join(out))


if __name__ == "__main__":
    main()
