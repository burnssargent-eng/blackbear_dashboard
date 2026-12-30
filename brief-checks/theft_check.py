import sys, os, json, csv, statistics, collections, importlib.util
from datetime import date, timedelta
R, start, end = sys.argv[1], date.fromisoformat(sys.argv[2]), date.fromisoformat(sys.argv[3])
spec = importlib.util.spec_from_file_location("tb", os.path.join(os.path.dirname(os.path.abspath(__file__)), "theft_backtest.py")); tb = importlib.util.module_from_spec(spec)
sys.argv = ["x", R]; spec.loader.exec_module(tb)
proj = {r["id"]: r for r in json.load(open(f"{R}/oil_projections.json"))["customers"]}
edits = {int(r["customer_id"]): r for r in csv.DictReader(open(f"{R}/customer_edits.csv"))}
SKIP_SECTIONS = {"seasonal holdout", "stale", "will-call", "limited data", "inactive", "event-driven", "on-demand / unlimited", "lump-sum / interval-based"}
def eligible(c):
    p = proj.get(c)
    if not p or p["section"] in SKIP_SECTIONS or (p["stage"] or "").startswith("closer"): return False
    return edits.get(c, {}).get("status") not in ("inactive", "closed_season")
flags = []; empties = []
for c in tb.ev:
    if not eligible(c): continue
    hist = []
    for d, kind, col, exp, days, ug, info in tb.scan(c):
        r = col / exp if exp else 1; hist.append((d, r, exp))
        if not (start <= d <= end) or info["closure"] or info["ly"] == 0 or (c, d) in tb.oil_left: continue
        marked = any((c, d + timedelta(k)) in tb.known for k in range(-2, 3))
        if kind == "empty" and exp >= 35 and (not info["cap"] or exp >= .4 * info["cap"]) and .75 * ug <= days <= 2.5 * ug:
            empties.append((d, c, exp, marked))
            flags.append((d, c, "Empty barrel", f"logged empty after {days} days; its usual rate says ~{exp:.0f} gal should be there", marked))
        elif kind == "pickup" and r <= .15 and exp >= 100 and days >= .75 * ug:
            flags.append((d, c, "Very low pickup", f"{col} gal after {days} days against ~{exp:.0f} expected ({100*r:.0f}%)", marked))
        last3, before = hist[-3:], hist[-9:-3]
        if len(last3) == 3 and len(before) >= 4 and all(x[1] <= .5 and x[2] >= 30 for x in last3) and statistics.mean(x[1] for x in before) >= .8:
            flags.append((d, c, "Falling trend", "last 3 visits at " + ", ".join(f"{100*x[1]:.0f}%" for x in last3) + " of expected, after normal pickups before", marked))
# clusters: 2+ flagged empties within 3 days, and repeat empties at one customer within 90 days
by_day = collections.defaultdict(list)
for d, c, e, m in empties: by_day[d].append(c)
for d in sorted(by_day):
    near = {c for dd, cs in by_day.items() if abs((dd - d).days) <= 3 for c in cs}
    if len(near) >= 2 and len(by_day[d]) >= 1 and d == min(dd for dd in by_day if abs((dd - d).days) <= 3):
        flags.append((d, 0, "Cluster", f"{len(near)} empty barrels where oil was expected within 3 days: " + ", ".join(tb.names.get(c, str(c))[:24] for c in sorted(near)), False))
for d, c, kind, why, marked in sorted(flags):
    print(d, kind, "|", (tb.names.get(c, "")[:32] if c else ""), "|", why, "| already marked theft" if marked else "")
