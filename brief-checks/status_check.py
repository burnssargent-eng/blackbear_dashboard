import csv, json, sys, statistics, collections, re
from datetime import date, timedelta
R = sys.argv[1]; TODAY = date.fromisoformat(sys.argv[2]) if len(sys.argv) > 2 else date.today()
D = date.fromisoformat
proj = {r["id"]: r for r in json.load(open(f"{R}/oil_projections.json"))["customers"]}
edits = {int(r["customer_id"]): r for r in csv.DictReader(open(f"{R}/customer_edits.csv"))}
src = open(f"{R}/analysis/build_projection_table.py").read()
blk = src[src.index("SHARED_CONTAINERS = ["):src.index("THEFTS = {")]
group = {}
for m in re.finditer(r"SharedContainer\(\{([^}]*)\}", blk):
    ids = [int(x) for x in re.findall(r"(\d+)\s*:", m.group(1))]
    for i in ids: group[i] = min(ids)
pk = collections.defaultdict(list)
for r in csv.DictReader(open(f"{R}/oil_collections_raw.csv")):
    gal = int(float(r["gallons"])); d = D(r["date"])
    if gal == 7 and d >= date(2024,5,1): continue
    pk[group.get(int(r["customer_id"]), int(r["customer_id"]))].append((d, gal))
MON = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split()
def season_months(s):
    a, b = [MON.index(x) + 1 for x in s.split("-")]
    return {((a - 1 + i) % 12) + 1 for i in range(((b - a) % 12) + 1)}
def mname(ms):
    ms = sorted(ms)
    # find cyclic contiguous run start
    for s in ms:
        if (s - 2) % 12 + 1 not in ms: break
    n = len(ms); return f"{MON[s-1]}-{MON[(s-1+n-1)%12]}"
def year_months(c, y):
    m = collections.Counter(); n = collections.Counter()
    for d, g in pk[c]:
        if d.year == y: m[d.month] += g; n[d.month] += 1
    return m, n
YEARS = [TODAY.year - 2, TODAY.year - 1]       # last 2 complete years
out = []
for cid, r in proj.items():
    if r["section"] in ("inactive", "stale", "limited data", "on-demand / unlimited", "event-driven"): continue
    status = (r["status"] or ""); stage = r["stage"] or ""; e = edits.get(cid, {})
    hist = [(d, g) for d, g in pk[cid] if d.year in YEARS]
    tot = [sum(g for d, g in hist if d.year == y) for y in YEARS]
    if min(tot) < 150: continue       # too little oil in one of the years to judge
    seasonal_label = r["season"] and ("closer" in status or "semi" in status or "seasonal" in status)
    if seasonal_label:
        closed = set(range(1, 13)) - season_months(r["season"])
        shares = []
        for y in YEARS:
            m, n = year_months(cid, y)
            # oil collected in the first month after a closure belongs to the open season before it: count only
            # closed months that are not the first month of the season block
            shares.append(sum(m[x] for x in closed) / max(1, sum(m.values())))
        exp_share = len(closed) / 12
        if all(s >= 0.5 * exp_share for s in shares):
            out.append(("seasonal label, looks steady", cid, r["name"], f"labelled {status} ({r['season']}), but {round(100*shares[0])}% and {round(100*shares[1])}% of its oil in {YEARS[0]}/{YEARS[1]} came in its 'closed' months ({mname(closed)}); a steady account would show about {round(100*exp_share)}%"))
        continue
    if e.get("status") == "closed_season":
        since = D(e["status_since"])
        wins = []
        for y in YEARS:
            a = date(y, since.month, since.day) if not (since.month == 2 and since.day == 29) else date(y, 2, 28)
            w = [(d, g) for d, g in pk[cid] if a <= d < a + timedelta(days=90) and g > 3]
            wins.append(w)
        if all(len(w) >= 2 for w in wins):
            out.append(("closed for season, history says open", cid, r["name"], f"marked closed for the season on {since}, but it had {len(wins[0])} and {len(wins[1])} pickups ({sum(g for _,g in wins[0])} and {sum(g for _,g in wins[1])} gal) in the 90 days from that date in {YEARS[0]} and {YEARS[1]}"))
        continue
    # steady-labelled: look for the same quiet block (no pickup at all) of 4+ months in both years,
    # in a customer that otherwise comes every <= 45 days
    gaps = sorted(pk[cid])
    dgaps = [(b[0]-a[0]).days for a, b in zip(gaps, gaps[1:]) if a[0].year >= YEARS[0]]
    if len(dgaps) < 6 or statistics.median(dgaps) > 45: continue
    empty = None
    for y in YEARS:
        m, n = year_months(cid, y)
        avg = sum(m.values()) / 12
        z = {x for x in range(1, 13) if m[x] <= 0.1 * avg}
        empty = z if empty is None else empty & z
    # longest cyclic run in empty
    best = set()
    for s in empty:
        run = set(); x = s
        while x in empty and len(run) < 12: run.add(x); x = x % 12 + 1
        if len(run) > len(best): best = run
    if len(best) >= 3:
        cur = [(d, g) for d, g in pk[cid] if d.year == TODAY.year and d.month in best and d < TODAY]
        past = [x for x in best if date(TODAY.year, x, 28) < TODAY]
        avg26 = sum(g for d, g in pk[cid] if d.year == TODAY.year) / max(1, TODAY.month - 1)
        if past and sum(g for d, g in cur) > 0.1 * avg26 * len(past): continue   # this year it stayed open
        out.append(("steady label, looks seasonal", cid, r["name"], f"projected as {status} ({stage}), but little or no oil (under a tenth of an average month) in {mname(best)} in both {YEARS[0]} and {YEARS[1]} while it is usually picked up every {statistics.median(dgaps):.0f} days" + (f"; {len(cur)} pickup(s) in those months this year" if cur else "")))
for k, cid, n, why in sorted(out):
    print(f"[{k}] {cid} {n}: {why}")
print(len(out), "flags")
