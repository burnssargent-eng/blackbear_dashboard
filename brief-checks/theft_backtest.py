import csv, re, sys, statistics, collections
from datetime import date, timedelta
R = sys.argv[1]
D = lambda s: date.fromisoformat(s)
# shared barrels -> group id (lowest member)
src = open(f"{R}/analysis/build_projection_table.py").read()
blk = src[src.index("SHARED_CONTAINERS = ["):src.index("THEFTS = {")]
group = {}
for m in re.finditer(r"SharedContainer\(\{([^}]*)\}", blk):
    ids = [int(x) for x in re.findall(r"(\d+)\s*:", m.group(1))]
    for i in ids: group[i] = min(ids)
g = lambda c: group.get(c, c)
cap = {int(r["customer_id"]): int(r["capacity"]) for r in csv.DictReader(open(f"{R}/capacity_cache.csv")) if r["capacity"].isdigit()}
names = {}
ev = collections.defaultdict(lambda: collections.defaultdict(int))   # gid -> date -> gallons (-1 = empty code)
for r in csv.DictReader(open(f"{R}/oil_collections_raw.csv")):
    c = int(r["customer_id"]); gal = int(float(r["gallons"])); d = D(r["date"])
    if gal == 7 and d >= date(2024,5,1): continue
    names.setdefault(g(c), r["name"])
    if ev[g(c)][d] >= 0: ev[g(c)][d] += gal
empties = collections.defaultdict(set)
for r in csv.DictReader(open(f"{R}/oil_non_pickups.csv")):
    if r["qty"] in ("0", "1"):
        c = g(int(r["customer_id"])); d = D(r["date"])
        if ev[c].get(d, 0) <= 0: ev[c][d] = -1
oil_left = {(g(int(r["customer_id"])), D(r["date"])) for r in csv.DictReader(open(f"{R}/oil_left.csv"))}
known = {(g(int(r["customer_id"])), D(r["date"])) for r in csv.DictReader(open(f"{R}/thefts.csv"))}

def scan(c):
    """yield (date, kind, collected, expected, days, usual_gap, info) for each event with a usable expectation"""
    evs = sorted(ev[c].items()); gaps = []; prev = None; history = []
    capc = sum(cap.get(m, 0) for m in group if group[m] == c) or cap.get(c)
    for d, gal in evs:
        if prev is not None:
            days = (d - prev).days
            if days <= 0: continue
            recent = [x for x in gaps if (d - x[2]).days <= 548][-6:]
            if len(recent) >= 4:
                rate = sum(x[0] for x in recent) / sum(x[1] for x in recent)
                ug = statistics.median(x[1] for x in recent)
                big = sorted(x[0] for x in gaps[-12:])
                ceiling = capc or (big[int(len(big)*.9)] if big else None)
                exp = min(rate * days, ceiling) if ceiling else rate * days
                # seasonal guard: no pickup in the same +/-30 days last year while the customer was active then
                ly = [dd for dd, gg in evs if gg > 0 and abs((dd - date(d.year-1, d.month, min(d.day,28))).days) <= 30]
                yield d, ("empty" if gal < 0 else "pickup"), max(gal, 0), exp, days, ug, dict(rate=rate, cap=capc, ly=len(ly), closure=days > 3*ug)
            if gal > 0: gaps.append((gal, days, d))
        prev = d

def single_flag(d, kind, col, exp, days, ug, info, c):
    if (c, d) in oil_left or info["closure"]: return None
    if kind == "empty" and exp >= 50 and (not info["cap"] or exp >= 0.5*info["cap"]) and days >= 0.75*ug:
        return "empty barrel where ~%d gal expected" % round(exp)
    return None

def run(start, end, verbose=False):
    flags = []
    for c in ev:
        hist = []
        for d, kind, col, exp, days, ug, info in scan(c):
            ratio = col/exp if exp else 1
            hist.append((d, ratio, exp, kind))
            if not (start <= d <= end): continue
            f = single_flag(d, kind, col, exp, days, ug, info, c)
            if f: flags.append((d, c, "single", f, col, exp, (c, d) in known)); continue
            # trend: last 3 events all <= 50% of expected (expected >= 30), the 6 before averaging >= 80%
            last3 = hist[-3:]; before = hist[-9:-3]
            if len(last3) == 3 and len(before) >= 4 and all(r <= .5 and e >= 30 for _, r, e, _ in last3) \
               and statistics.mean(r for _, r, _, _ in before) >= .8 and (c, d) not in oil_left and not info["closure"]:
                flags.append((d, c, "trend", "3 pickups in a row at %s of expected" % ", ".join("%d%%" % round(100*r) for _, r, _, _ in last3), col, exp, (c, d) in known))
    return flags

if __name__ == "__main__":
    for y0, y1 in [("2024-01-01","2024-12-31"),("2025-01-01","2025-12-31"),("2026-01-01","2026-12-10")]:
        f = run(D(y0), D(y1)); cnt = collections.Counter(x[2] for x in f)
        print(y0[:4], dict(cnt), "known thefts caught:", sum(x[6] for x in f))
    print("known:", sorted(known))
    f = run(D("2026-09-01"), D("2026-12-10"))
    for x in sorted(f): print(x[0], x[1], names.get(x[1], "")[:30], x[2], x[3], "| collected", x[4], "| expected %.0f" % x[5], "| marked theft" if x[6] else "")
