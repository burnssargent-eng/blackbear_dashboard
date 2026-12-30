#!/usr/bin/env python3
"""
supabase_sync.py against the real committed data files and a stand-in
database (no network, no key). Run from the repo root:

    python3 tests/supabase_sync_test.py
"""

import json
import os
import sys
from datetime import date

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
os.chdir(os.path.join(os.path.dirname(__file__), ".."))

import supabase_sync as ss  # noqa: E402

failures = 0


def ok(cond, label):
    global failures
    print(("ok   " if cond else "FAIL ") + label)
    if not cond:
        failures += 1


class FakeDb:
    """Tables as lists of dicts; records every write."""

    def __init__(self, tables=None):
        self.t = {k: [dict(r) for r in v] for k, v in (tables or {}).items()}
        self.writes = []

    def _filter(self, rows, query):
        for part in query.split("&"):
            col, _, cond = part.partition("=")
            if cond.startswith("eq."):
                rows = [r for r in rows if str(r.get(col, "site" if col == "source" else None)) == cond[3:]]
            elif cond.startswith("gte."):
                rows = [r for r in rows if r.get(col) is not None and r[col] >= cond[4:]]
        return rows

    def select(self, table, query="select=*"):
        return [dict(r) for r in self._filter(self.t.get(table, []), query)]

    def exists(self, table, filters):
        return bool(self._filter(self.t.get(table, []), filters))

    def delete(self, table, column, values):
        self.writes.append(("delete", table, values))
        self.t[table] = [r for r in self.t.get(table, []) if r.get(column) not in set(values)]

    def upsert(self, table, rows, on_conflict="id"):
        self.writes.append(("upsert", table, rows))
        keys = set(rows[0]) if rows else set()
        ok(all(set(r) == keys for r in rows), f"upsert {table}: every row has the same keys (PostgREST bulk rule)")
        cols = on_conflict.split(",")
        key = lambda r: tuple(r.get(c) for c in cols) if all(c in r for c in cols) else id(r)
        cur = {key(r): r for r in self.t.setdefault(table, [])}
        for r in rows:
            cur[key(r)] = self._numbered(table, {**cur.get(key(r), {}), **r})
        self.t[table] = list(cur.values())

    def _numbered(self, table, r):
        """route_stops rows get an id, as the real table's identity column gives them."""
        if table == "route_stops" and "id" not in r:
            self.next_id = getattr(self, "next_id", 0) + 1
            r = {**r, "id": self.next_id}
        return r

    def insert(self, table, rows):
        self.writes.append(("insert", table, rows))
        self.t.setdefault(table, []).extend(self._numbered(table, dict(r)) for r in rows)

    def update(self, table, filters, values):
        self.writes.append(("update", table, filters, values))
        ids = ({int(filters.split("eq.")[1])} if "=eq." in filters
               else {int(x) for x in filters.split("in.(")[1].rstrip(")").split(",")})
        for r in self.t.get(table, []):
            if r["id"] in ids:
                r.update(values)


import tempfile  # noqa: E402
# customer_details.json is written from the database and never committed, so
# the test brings its own (empty: addresses are not what is tested here).
_tmp = tempfile.mkdtemp()
ss.DETAILS_FILE = os.path.join(_tmp, "customer_details.json")
json.dump({"customers": {}}, open(ss.DETAILS_FILE, "w"))

snap = json.load(open(ss.ROUTES_FILE))
assign_ids = {a["customer_id"] for a in snap["assign_list"]}
stop_ids = {s["customer_id"] for r in snap["routes"] for s in r["stops"] if s["customer_id"] is not None}

# ── A first sync into an empty database, then the source site's stops, as the site began (2026-10-24) ──
def first_fill(d):
    ss.sync(d, today=date(2026, 10, 24))
    ok(not d.t.get("route_stops"), "a sync writes no stops, even into an empty database")
    d.insert("route_stops", ss.stop_rows(snap))


db = FakeDb()
first_fill(db)
report = ss.sync(db, today=date(2026, 10, 24))
cust = {r["id"]: r for r in db.t["customers"]}
ok(set(cust) >= assign_ids | stop_ids, "every Assign-list and on-route customer is copied")
ok(all(not cust[c]["active"] for c in set(cust) - assign_ids - stop_ids),
   "the others (customers only in the source site's history) are not active")
ok(all(cust[c]["active"] for c in assign_ids), "Assign-list customers are active")
ok(all(not cust[c]["active"] for c in stop_ids - assign_ids), "an on-route customer missing from Assign is kept, not active")
ok(all("notes" in cust[c] for c in assign_ids | stop_ids), "the first sync writes notes for every current customer")
ok(len(db.t["route_stops"]) == len(ss.stop_rows(snap)) > 0, "stop_rows holds the source site's stops")
# A route with 2+ stops (the tests below use the second): the live file's first had one on 2026-11-16.
first = next(r for r in snap["routes"] if sum(1 for x in r["stops"] if x["customer_id"]) >= 2)
seeded = sorted((s for s in db.t["route_stops"] if s["route_id"] == first["route_id"]), key=lambda s: s["position"])
ok([s["customer_id"] for s in seeded] == [s["customer_id"] for s in first["stops"] if s["customer_id"]],
   "stops keep the source site's order")
ok(report["routes"] == [], "with the source site's stops the routes match")
ok({r["id"] for r in db.t["routes"]} >= {r["route_id"] for r in snap["routes"]}, "every route id is copied")
dup = [r for r in db.t["routes"] if r["id"] == 15]
ok(len(dup) == 1, "route 15, listed twice by the source site, is one route")
ok(db.t["sync_reports"][-1]["kind"] == "nightly", "a sync leaves a report")

# ── The first fill cannot be run again: it would put the source site's data over the site's own ──
root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ok(not os.path.exists(os.path.join(root, ".github/workflows/supabase-seed.yml")), "the seed workflow is gone")
ok(not any("--seed" in open(os.path.join(root, ".github/workflows", f)).read()
           for f in os.listdir(os.path.join(root, ".github/workflows"))), "and no workflow asks for one")
db.t["route_stops"] = [s for s in db.t["route_stops"] if s is not seeded[0]]

# ── Nightly: notes only for new customers; differences reported ──
db.writes = []
for r in db.t["customers"]:
    if r["id"] == seeded[1]["customer_id"]:
        r["notes"] = "edited on the site"
db.t["customers"].append({"id": 99999, "name": "Gone Diner", "active": True})
db.t["customers"].append({"id": -5, "name": "Site-made", "active": True})
report = ss.sync(db, today=date(2026, 10, 24))
cust = {r["id"]: r for r in db.t["customers"]}
ok(cust[seeded[1]["customer_id"]]["notes"] == "edited on the site", "the nightly never overwrites existing notes")
ok(cust[99999]["active"] is False, "a customer gone from the source site is marked inactive")
ok(cust[-5]["active"] is True, "a customer made on the site is left alone")
ok(not any(w[0] == "insert" and w[1] == "route_stops" for w in db.writes), "the nightly never writes stops")
r0 = next(r for r in report["routes"] if r["route_id"] == first["route_id"])
ok([c["id"] for c in r0["only_jamaal"]] == [seeded[0]["customer_id"]], "a stop removed on the site is reported")

# ── Pickup comparison ──
jam = {(1, "2026-10-20"): 80, (2, "2026-10-20"): 40, (3, "2026-10-19"): 60, (4, "2026-10-21"): 30}
site = [{"customer_id": 1, "picked_on": "2026-10-20", "gallons": 80},     # matches
        {"customer_id": 2, "picked_on": "2026-10-21", "gallons": 40},     # Jamaal stamped a day earlier
        {"customer_id": 5, "picked_on": "2026-10-20", "gallons": 25},     # only on the site
        {"customer_id": 4, "picked_on": "2026-10-21", "gallons": 35},     # gallons differ
        {"customer_id": 6, "picked_on": "2026-10-24", "gallons": 50}]     # today: not compared yet
p = ss.pickup_differences(site, jam, "2026-10-23", {})
ok([x["id"] for x in p["only_site"]] == [5], "a pickup only on the site is listed; a day either side matches")
ok([x["id"] for x in p["gallons_differ"]] == [4] and p["gallons_differ"][0]["jamaal_gallons"] == 30,
   "different gallons on the same pickup are listed")
ok([x["id"] for x in p["only_jamaal"]] == [], "a source-site pickup on a day the site was not used is not listed")
p = ss.pickup_differences(site, {**jam, (7, "2026-10-20"): 90}, "2026-10-23", {})
ok([x["id"] for x in p["only_jamaal"]] == [7], "a source-site pickup on a day the site was used is listed")
p = ss.pickup_differences(site + [{"customer_id": 1, "picked_on": "2026-10-20", "gallons": 3}], jam, "2026-10-23", {})
ok([x["id"] for x in p["gallons_differ"]] == [4], "a barrel drop (3) beside a pickup does not read as 3 more gallons")
p = ss.pickup_differences(site + [{"customer_id": 1, "picked_on": "2026-10-20", "gallons": 7}], jam, "2026-10-23", {})
ok([x["id"] for x in p["gallons_differ"]] == [4], "a closing code (7) beside a pickup does not read as 7 more gallons")

# ── A short Assign list never sets a crowd inactive ──
os.environ.pop("ALLOW_SHRINK", None)
_active = {i: {"active": True} for i in range(1, 101)}
try:
    ss.check_inactive_shrink(list(range(1, ss.MAX_INACTIVE_PER_RUN + 1)), _active)
    ok(True, "up to the limit going inactive in one run is allowed")
except ss.SyncError:
    ok(False, "up to the limit going inactive in one run is allowed")
try:
    ss.check_inactive_shrink(list(range(1, 61)), _active)
    ok(False, "60 customers going inactive at once is refused")
except ss.SyncError as exc:
    ok("REFUSED" in str(exc), "60 customers going inactive at once is refused")
os.environ["ALLOW_SHRINK"] = "true"
try:
    ss.check_inactive_shrink(list(range(1, 61)), _active)
    ok(True, "ALLOW_SHRINK lets a real drop through")
except ss.SyncError:
    ok(False, "ALLOW_SHRINK lets a real drop through")
del os.environ["ALLOW_SHRINK"]

# ── The edits export falls back only for a missing column ──
class _ExportDb:
    def __init__(self, err):
        self.err, self.calls = err, 0
    def select(self, table, query):
        self.calls += 1
        if self.calls == 1:
            raise ss.SyncError(self.err)
        return []
import tempfile as _tf
_out = os.path.join(_tf.mkdtemp(), "edits.csv")
ss.export_site_edits(_ExportDb("select customers: HTTP 400 (42703)"), out=_out)
ok(os.path.exists(_out), "a missing column falls back to the older export")
_out2 = os.path.join(_tf.mkdtemp(), "edits.csv")
try:
    ss.export_site_edits(_ExportDb("select customers: HTTP 503"), out=_out2)
    ok(False, "a 503 fails the edits export")
except ss.SyncError:
    ok(not os.path.exists(_out2), "a 503 fails the edits export and writes no file")
p = ss.pickup_differences([{"customer_id": 8, "picked_on": "2026-10-20", "gallons": 40},
                          {"customer_id": 10, "picked_on": "2026-10-21", "gallons": 30}],   # the site was used that day
                         {(8, "2026-10-20"): 40, (8, "2026-10-21"): 40, (10, "2026-10-21"): 30}, "2026-10-23", {})
ok([(x["id"], x["date"]) for x in p["only_jamaal"]] == [(8, "2026-10-21")] and not p["only_site"],
   "two source-site pickups on consecutive days and one site entry: the second is listed, not matched twice")
p = ss.pickup_differences([{"customer_id": 9, "picked_on": "2026-10-21", "gallons": 40},
                           {"customer_id": 9, "picked_on": "2026-10-22", "gallons": 45}],
                          {(9, "2026-10-21"): 40, (9, "2026-10-20"): 45}, "2026-10-23", {})
ok(not p["only_jamaal"] and [(x["id"], x["date"]) for x in p["only_site"]] == [(9, "2026-10-22")],
   "an exact-day pair is never broken to make an adjacent one")

# ── The source site's history (2026-10-24) ──
import csv as _csv  # noqa: E402
pickups = ss.jamaal_collection_rows()
raw_n = sum(1 for _ in _csv.DictReader(open(ss.RAW_FILE)))
codes_n = sum(1 for _ in _csv.DictReader(open(ss.CODES_FILE)))
ok(len(pickups) == raw_n + codes_n, f"every source-site pickup and code becomes one row ({raw_n} + {codes_n})")
ok(len({r["jamaal_key"] for r in pickups.values()}) == len(pickups), "keys are unique, two pickups on one day included")
ok(pickups == ss.jamaal_collection_rows(), "keys are the same from run to run")
out = ss.jamaal_outgoing_rows()
days = json.load(open(ss.OUTGOING_FILE))["days"]
ok(sum(1 for r in out.values() if r["kind"] == "stillage") == sum(sum(d.get("stillage", {}).values()) for d in days.values()),
   "one outgoing row per stillage run")
ok(all(r["truck"] in ("mammabear", "mackdaddy", "babybird", "newbiedoo") for r in out.values() if r["kind"] == "stillage"),
   "every run's truck is one the database accepts")
cust = set(ss.customer_rows(snap, {}, {}))
missing = {r["customer_id"] for r in pickups.values()} - cust
ok(missing and all(r["active"] is False for r in ss.history_customers(missing, {}, cust)),
   "customers only in the history are added, not active")
ok(ss.history_customers({123456}, {}, set())[0]["name"] == "Customer 123456 (name not on file)",
   "a customer with no name on file gets a placeholder name")

hist = FakeDb({k: [dict(r) for r in v] for k, v in db.t.items()})
hist.t["collections"] = [{"id": 1, "source": "site", "customer_id": seeded[0]["customer_id"], "picked_on": "2026-10-23",
                          "gallons": 50, "client_id": "c1"}]
ss.sync(hist, today=date(2026, 10, 24))
jam = [r for r in hist.t["collections"] if r.get("source") == "jamaal"]
ok(len(jam) == len(pickups), "the first run copies the whole history")
ok(any(r.get("source", "site") == "site" for r in hist.t["collections"]), "the site's own pickup is untouched")
ok({r["customer_id"] for r in jam} <= {r["id"] for r in hist.t["customers"]}, "every copied pickup's customer exists")
old = next(r for r in jam if r["picked_on"] < "2026-01-01")
recent = max(jam, key=lambda r: r["picked_on"])
old["gallons"] = 9999          # stands in for an edit older than the nightly window
hist.writes = []
saved_raw = ss.RAW_FILE
tmp2 = tempfile.mkdtemp()
rows_raw = list(_csv.DictReader(open(ss.RAW_FILE)))
drop = next(r for r in rows_raw if r["date"] == recent["picked_on"] and int(r["customer_id"]) == recent["customer_id"])
ss.RAW_FILE = os.path.join(tmp2, "raw.csv")
with open(ss.RAW_FILE, "w", newline="") as fh:
    w = _csv.DictWriter(fh, fieldnames=rows_raw[0].keys())
    w.writeheader()
    w.writerows(r for r in rows_raw if r is not drop)
rep = ss.sync(hist, today=date(2026, 10, 24))
ss.RAW_FILE = saved_raw
ok(rep["history"]["collections"]["since"] != "all", "after the first run the nightly refreshes only recent days")
day_keys = lambda: sorted(r["jamaal_key"] for r in hist.t["collections"]
                         if r.get("jamaal_key", "").startswith(f"{recent['customer_id']}:{recent['picked_on']}:"))
ok(rep["history"]["collections"]["removed"] == 1 and len(day_keys()) == sum(
   1 for r in rows_raw if r["date"] == recent["picked_on"] and int(r["customer_id"]) == recent["customer_id"]) - 1,
   "a recent pickup gone from the source site is removed")
ok(next(r for r in hist.t["collections"] if r.get("jamaal_key") == old["jamaal_key"])["gallons"] == 9999,
   "older history is left as it is by the nightly")
q = [w for w in hist.writes if w[0] == "upsert" and w[1] == "collections"]
ok(q and all(r["picked_on"] >= "2026-07-26" for r in q[0][2]), "the nightly sends only the last 90 days")

# ── Details only in the database (step 6) ──
from jamaal_customers import scrub  # noqa: E402
rows = [{"id": 5, "address": "1 Main St., Stowe, VT", "lat": 44.4, "lon": -72.7, "loc": "census",
         "notes": "Barrel out back, code 4321"},
        {"id": 6, "address": None, "lat": None, "lon": None, "loc": None, "notes": None},
        {"id": -3, "address": "made on the site", "notes": "x"}]
customers, local = ss.details_from_rows(rows, scrub)
ok(set(customers) == {"5", "6"}, "the export leaves out customers made on the site")
ok("4321" not in customers["5"]["notes"] and local == {"5": "Barrel out back, code 4321"},
   "the export cuts codes from the details file and keeps the full notes in the local file")
ok(customers["6"]["address"] == "" and customers["6"]["notes"] == "", "a customer with nothing stored exports as blanks")
tmp = tempfile.mkdtemp()
out, notes_out = os.path.join(tmp, "d.json"), os.path.join(tmp, "n.json")
ss.export_details(FakeDb({"customers": rows}), out, notes_out)
ok(json.load(open(out))["customers"]["5"]["lat"] == 44.4 and json.load(open(notes_out)) == local, "the export writes both files")
try:
    ss.export_details(FakeDb({"customers": []}), out, notes_out)
    ok(False, "an empty database exports nothing")
except ss.SyncError:
    ok(True, "an empty database exports nothing (the nightly then skips the details read and the sync)")
saved = ss.DETAILS_FILE
ss.DETAILS_FILE = os.path.join(tmp, "missing.json")
try:
    ss.sync(FakeDb(), today=date(2026, 10, 24))
    ok(False, "without the details file the sync refuses")
except ss.SyncError:
    ok(True, "without the details file the sync refuses, so no address is blanked")
ss.DETAILS_FILE = saved

# ── Morning routes: the site's routes set to the source site's (--routes) ──
from datetime import datetime, timedelta  # noqa: E402
read_at = datetime.fromisoformat(snap["scraped_at"])
mdb = FakeDb()
first_fill(mdb)
by_route = lambda d, rid: [s["customer_id"] for s in sorted((s for s in d.t["route_stops"] if s["route_id"] == rid),
                                                            key=lambda s: s["position"])]
want = {r["route_id"]: [s["customer_id"] for s in r["stops"] if s["customer_id"] is not None] for r in snap["routes"]}
# r1 needs 5+ stops (the edits below use five); r2 is any other route.
r1 = next(r["route_id"] for r in snap["routes"] if len(want[r["route_id"]]) >= 5)
r2 = next(r["route_id"] for r in snap["routes"] if r["route_id"] != r1)
# The site's day: a stop removed, one reordered, one moved to another route,
# Must Get changed, a stranger added, and a route made on the site.
s1 = sorted((s for s in mdb.t["route_stops"] if s["route_id"] == r1), key=lambda s: s["position"])
mdb.t["route_stops"].remove(s1[0])
s1[1]["position"], s1[2]["position"] = s1[2]["position"], s1[1]["position"]
s1[3]["route_id"] = r2
s1[4]["must_get"] = not s1[4]["must_get"]
stranger = next(c for c in assign_ids if c not in stop_ids)
mdb.insert("route_stops", [{"route_id": r1, "customer_id": stranger, "position": 99, "must_get": False}])
mdb.t["routes"].append({"id": -3, "name": "Site route"})
mdb.insert("route_stops", [{"route_id": -3, "customer_id": stranger, "position": 1, "must_get": False}])
idle = next(r["id"] for r in ss.route_rows(snap) if r["id"] not in want)
mdb.insert("route_stops", [{"route_id": idle, "customer_id": stranger, "position": 1, "must_get": False}])
mdb.writes = []
rep_r = ss.mirror_routes(mdb, now=read_at + timedelta(minutes=5))
ok(all(by_route(mdb, rid) == ids for rid, ids in want.items()), "every source-site route is set to its stops, in its order")
mine = {(s["route_id"], s["customer_id"]): s for s in mdb.t["route_stops"]}
ok(all(mine[(r["route_id"], s["customer_id"])]["must_get"] == bool(s["must_get"])
       for r in snap["routes"] for s in r["stops"] if s["customer_id"] is not None), "Must Get is set to the source site's")
ok(by_route(mdb, -3) == [stranger], "a route made on the site is left alone")
ok(by_route(mdb, idle) == [], "a route with no stops on the source site is emptied")
ok({r["route_id"] for r in rep_r["differed_before"]} >= {r1, r2}, "what the site had that differed is kept in the report")
ok(mdb.t["sync_reports"][-1]["kind"] == "routes", "the morning run leaves a 'routes' report")
ok([w[0] for w in mdb.writes if w[1] == "route_stops"] == ["upsert", "delete"],
   "the wanted stops are written before the rest are removed")
again = ss.mirror_routes(mdb, now=read_at + timedelta(minutes=5))
ok(again["differed_before"] == [] and again["removed"] == 0, "a second run changes nothing")
# A route a person edited on the site since the last morning run is kept as the site has it
# (Sarge, 2026-11-19); the others still follow the source site.
z = lambda t: t.astimezone(ss.ZoneInfo("UTC")).strftime("%Y-%m-%dT%H:%M:%S.%fZ")
run_at = read_at + timedelta(minutes=5)
for r in mdb.t["sync_reports"]:
    r["ran_at"] = (run_at - timedelta(days=1)).isoformat()          # yesterday's 7am run
mdb.t["sync_reports"][-1]["ran_at"] = (run_at - timedelta(hours=20)).isoformat()
s1 = sorted((s for s in mdb.t["route_stops"] if s["route_id"] == r1), key=lambda s: s["position"])
jim_r1 = [x["customer_id"] for x in s1[1:]]                          # Jim took the first stop off r1
mdb.t["route_stops"].remove(s1[0])
s2 = [x for x in mdb.t["route_stops"] if x["route_id"] == r2]
s2[0]["must_get"] = not s2[0]["must_get"]                            # r2 changed, but by nobody logged
mdb.t["activity_log"] = [
    {"table_name": "route_stops", "op": "delete", "old_row": {"route_id": r1, "customer_id": s1[0]["customer_id"]},
     "new_row": None, "changed_at": z(run_at - timedelta(hours=2))},
    {"table_name": "route_stops", "op": "update", "old_row": {"route_id": -3}, "new_row": {"route_id": -3},
     "changed_at": z(run_at - timedelta(hours=2))},                   # a site route: never a source-site id
    {"table_name": "collections", "op": "insert", "old_row": None, "new_row": {"route_id": r2},
     "changed_at": z(run_at - timedelta(hours=2))},                   # a pickup is not a route edit
    {"table_name": "route_stops", "op": "update", "old_row": {"route_id": r2}, "new_row": {"route_id": r2},
     "changed_at": z(run_at - timedelta(days=2))},                    # before the last run: no longer counts
]
k = ss.mirror_routes(mdb, now=run_at)
ok(by_route(mdb, r1) == jim_r1, "a route a person edited since the last morning run is left as the site has it")
ok(all(by_route(mdb, rid) == ids for rid, ids in want.items() if rid != r1),
   "the routes nobody edited are still set to the source site's")
ok(next(x for x in mdb.t["route_stops"] if x["route_id"] == r2 and x["customer_id"] == s2[0]["customer_id"])["must_get"]
   == next(bool(st["must_get"]) for r in snap["routes"] if r["route_id"] == r2 for st in r["stops"]
           if st["customer_id"] == s2[0]["customer_id"]), "an unlogged change is reset (only a person's edit keeps a route)")
ok([x["route_id"] for x in k["kept_site_edits"]] == [r1] and r1 not in {x["route_id"] for x in k["differed_before"]},
   "the kept route is listed in the report as kept, not as overwritten")
ok("kept" in mdb.t["sync_reports"][-1]["summary"], "the morning summary names the kept route")
ok(k["kept_site_edits"][0]["jamaal_stops"] == ss.jamaal_route_stops(snap)[r1],
   "the report records the source site's stops the kept route is held against")
# The next morning, with no edits since and the source site's route unchanged, r1 stays as
# Jim left it (Sarge, 2026-12-14), and the summary still names it.
def next_morning():
    for r in mdb.t["sync_reports"]:
        r["ran_at"] = (run_at - timedelta(days=1)).isoformat()
    mdb.t["sync_reports"][-1]["ran_at"] = (run_at - timedelta(hours=20)).isoformat()
mdb.t["activity_log"] = []
next_morning()
k2 = ss.mirror_routes(mdb, now=run_at)   # same read time (the snapshot must be under an hour old)
ok(by_route(mdb, r1) == jim_r1 and [x["route_id"] for x in k2["kept_site_edits"]] == [r1],
   "a day later with no new edits, a kept route stays as the site has it")
ok("kept" in mdb.t["sync_reports"][-1]["summary"] and k2["released_site_edits"] == [],
   "the summary still names it as kept")
# A report from before 2026-12-14 recorded no source-site stops (Jim's routes on Monday the 14th):
# the route is still kept, held against today's.
mdb.t["sync_reports"][-1]["report"]["kept_site_edits"][0].pop("jamaal_stops")
next_morning()
k3 = ss.mirror_routes(mdb, now=run_at)
ok(by_route(mdb, r1) == jim_r1 and k3["kept_site_edits"][0]["jamaal_stops"] == ss.jamaal_route_stops(snap)[r1],
   "a route an older report kept is still kept, and today's source-site stops recorded")
# A route kept since earlier and edited again is still kept.
mdb.t["activity_log"] = [{"table_name": "route_stops", "op": "update", "old_row": {"route_id": r1},
                          "new_row": {"route_id": r1}, "changed_at": z(run_at - timedelta(hours=1))}]
next_morning()
ok(by_route(mdb, r1) == jim_r1 and [x["route_id"] for x in ss.mirror_routes(mdb, now=run_at)["kept_site_edits"]] == [r1],
   "a kept route edited again stays kept")
mdb.t["activity_log"] = []
# Releasing it by hand by a name it does not have changes nothing; by its name, it follows the source site.
next_morning()
before_bad = [dict(x) for x in mdb.t["route_stops"]]
try:
    ss.mirror_routes(mdb, now=run_at, release="No Such Route")
    ok(False, "releasing a route that does not exist is refused")
except ss.SyncError:
    ok(mdb.t["route_stops"] == before_bad, "releasing a route that does not exist is refused, routes left as they are")
r1_name = next(r["name"] for r in ss.route_rows(snap) if r["id"] == r1)
k4 = ss.mirror_routes(mdb, now=run_at, release=r1_name.upper())
ok(by_route(mdb, r1) == want[r1] and k4["kept_site_edits"] == []
   and k4["released_site_edits"] == [{"route_id": r1, "route": r1_name, "why": "released by hand"}],
   "a route released by hand (by name, any case) follows the source site, listed as released")
ok("set to the source site's again" in mdb.t["sync_reports"][-1]["summary"], "the summary names the released route")
ok(ss.release_ids(f"all, {r2}", ss.route_rows(snap)) == {r["id"] for r in ss.route_rows(snap)}
   and ss.release_ids("", ss.route_rows(snap)) == set(), "'all' releases every route; nothing named releases none")
# Kept again, then the source site changes that route: it follows the source site again.
mdb.t["route_stops"] = [x for x in mdb.t["route_stops"] if not (x["route_id"] == r1 and x["customer_id"] == want[r1][0])]
mdb.t["activity_log"] = [{"table_name": "route_stops", "op": "delete", "old_row": {"route_id": r1},
                          "new_row": None, "changed_at": z(run_at - timedelta(hours=1))}]
next_morning()
ss.mirror_routes(mdb, now=run_at)
mdb.t["activity_log"] = []
changed = {**snap, "routes": [{**r, "stops": r["stops"][1:]} if r["route_id"] == r1 else r for r in snap["routes"]]}
saved_file = ss.ROUTES_FILE
ss.ROUTES_FILE = os.path.join(_tmp, "changed_routes.json")
json.dump(changed, open(ss.ROUTES_FILE, "w"))
next_morning()
k5 = ss.mirror_routes(mdb, now=run_at)
ss.ROUTES_FILE = saved_file
ok(by_route(mdb, r1) == list(dict.fromkeys(c for c, _ in ss.jamaal_route_stops(changed)[r1])),
   "once the source site changes a kept route, the route follows the source site again")
ok(k5["released_site_edits"] == [{"route_id": r1, "route": r1_name, "why": "the source site changed it"}],
   "listed as released because the source site changed it")
ok(ss.route_holds(set(), {7: [[1, False]]}, {}) == ({}, {7: "the source site changed it"}),
   "a kept route the source site has emptied follows it")
next_morning()
ss.mirror_routes(mdb, now=run_at)    # back on the unchanged snapshot for the tests below

# A stop whose customer is new to the source site waits for the nightly.
newcomer = want[r1][0]
mdb.t["customers"] = [c for c in mdb.t["customers"] if c["id"] != newcomer]
w = ss.mirror_routes(mdb, now=read_at + timedelta(minutes=5))
ok([x["id"] for x in w["waiting"]] == [newcomer] and newcomer not in by_route(mdb, r1),
   "a stop whose customer is not in the database yet is skipped and listed")
for label, when, bad in [("an old read", read_at + timedelta(hours=2), None),
                         ("a read with no stops", read_at, {**snap, "routes": [{**r, "stops": []} for r in snap["routes"]]})]:
    before = [dict(s) for s in mdb.t["route_stops"]]
    saved_file = ss.ROUTES_FILE
    if bad:
        ss.ROUTES_FILE = os.path.join(_tmp, "bad_routes.json")
        json.dump(bad, open(ss.ROUTES_FILE, "w"))
    try:
        ss.mirror_routes(mdb, now=when)
        ok(False, f"{label} is refused")
    except ss.SyncError:
        ok(mdb.t["route_stops"] == before, f"{label} is refused and the routes are left as they are")
    ss.ROUTES_FILE = saved_file

# ── Oil Left export (for the projections) ──
left_db = FakeDb({"oil_left": [
    {"customer_id": 325, "checked_on": "2026-10-23", "gallons_left": 40},
    {"customer_id": 12, "checked_on": "2026-10-24", "gallons_left": 0},
    {"customer_id": 12, "checked_on": "2026-10-20", "gallons_left": 15},
    {"customer_id": 12, "checked_on": "2026-10-21", "gallons_left": 30, "tallow": True},
    {"customer_id": 77, "checked_on": "2026-10-22", "gallons_left": None, "tallow": True, "ice_food": True}]})
left_out = os.path.join(tmp, "oil_left.csv")
ss.export_oil_left(left_db, left_out)
ok(open(left_out).read() == "customer_id,date,gallons_left\n12,2026-10-20,15\n12,2026-10-21,30\n12,2026-10-24,0\n325,2026-10-23,40\n",
   "the Oil Left export is id, day and gallons only, by customer then day (0 left kept; "
   "no tag columns; a tag-only reading skipped)")
ss.export_oil_left(FakeDb({"oil_left": []}), left_out)
ok(open(left_out).read() == "customer_id,date,gallons_left\n", "no checks yet exports just the header")
ok(not left_db.writes, "the Oil Left export writes nothing to the database")
ok(open(ss.OIL_LEFT_FILE).readline().strip() == "customer_id,date,gallons_left", "the committed oil_left.csv has the export's header")

# ── Weekly sweep: source-site address and notes edits ──
import jamaal_customers as jc  # noqa: E402

pin = lambda row, seen: (seen["lat"], seen["lon"], "site") if seen.get("lat") is not None else None
base = {"name": "X", "city": "Barre", "lat": 1.0, "lon": 2.0, "loc": "census", "phone": "", "jamaal_phone": ""}
rows = [
    {**base, "id": 1, "address": "1 Main St", "notes": "back door", "jamaal_address": None, "jamaal_notes": None,
     "jamaal_phone": None},
    {**base, "id": 2, "address": "2 Main St, VT 05641", "notes": "n", "jamaal_address": None, "jamaal_notes": None,
     "jamaal_phone": None, "phone": "+18025550000"},
    {**base, "id": 3, "address": "3 Main St", "notes": "old", "jamaal_address": "3 Main St", "jamaal_notes": "old"},
    {**base, "id": 4, "address": "4 Elm St, reviewed", "notes": "edited here", "jamaal_address": "4 Elm",
     "jamaal_notes": "old"},
    {**base, "id": 5, "address": "5 Oak", "notes": "keep", "jamaal_address": "5 Oak", "jamaal_notes": "keep"},
    {**base, "id": 6, "address": "6 Pine", "notes": "", "jamaal_address": "6 Pine", "jamaal_notes": ""},
    {**base, "id": -7, "address": "site-made", "notes": "", "jamaal_address": None, "jamaal_notes": None},
    {**base, "id": 8, "address": "8 Ash", "notes": "", "jamaal_address": "8 Ash", "jamaal_notes": ""},
    {**base, "id": 9, "address": "9 Elm", "notes": "", "jamaal_address": None, "jamaal_notes": None, "jamaal_phone": None},
    {**base, "id": 10, "address": "10 Elm", "notes": "", "jamaal_address": "10 Elm", "jamaal_notes": "",
     "phone": "+18025551111", "jamaal_phone": "+18025551111"},
    {**base, "id": 11, "address": "11 Elm", "notes": "", "jamaal_address": "11 Elm", "jamaal_notes": "",
     "phone": "+18025552222", "jamaal_phone": ""},
    {**base, "id": 12, "address": "", "notes": "", "jamaal_address": None, "jamaal_notes": None, "jamaal_phone": None},
]
theirs = {
    "1": {"address": "1 Main St", "notes": "back door", "lat": None, "lon": None},
    "3": {"address": "33 Main St", "notes": "new code 1234", "lat": 44.1, "lon": -72.5},
    "4": {"address": "4 Elm Street", "notes": "newer", "lat": None, "lon": None},
    "5": {"address": "", "notes": "", "lat": None, "lon": None},
    "6": {"address": "6 Pine", "notes": "added there", "lat": None, "lon": None},
    "-7": {"address": "x", "notes": "x", "lat": None, "lon": None},
    "9": {"address": "9 Elm", "notes": "", "phone": "+18025559999", "lat": None, "lon": None},
    "10": {"address": "10 Elm", "notes": "", "phone": "+18025553333", "lat": None, "lon": None},
    "11": {"address": "11 Elm", "notes": "", "phone": "+18025554444", "lat": None, "lon": None},
    "2": {"address": "2 Main St", "notes": "n", "phone": "+18025557777", "lat": None, "lon": None},
    "12": {"address": "12 Old Rd", "notes": "back lot", "phone": "", "lat": 44.2, "lon": -72.6},
}
up, rep = ss.sweep_changes(rows, theirs, pin, "2026-11-08")
ok(up[1] == {"jamaal_address": "1 Main St", "jamaal_notes": "back door", "jamaal_phone": ""}
   and rep["recorded_first_time"] == 4,
   "the first sweep only records what the source site says")
ok("address" not in up[2] and "phone" not in up[2] and rep["differs_at_first_sweep"] ==
   [{"id": 2, "name": "X", "field": "address"}, {"id": 2, "name": "X", "field": "phone"}],
   "the first sweep never changes ours, and lists where they differ")
ok(up[3] == {"jamaal_address": "33 Main St", "address": "33 Main St", "lat": 44.1, "lon": -72.5, "loc": "site",
             "jamaal_notes": "new code 1234", "notes": "new code 1234"},
   "an edit there is followed while ours matches its old value; the pin moves to the site's position")
ok(up[4] == {"jamaal_address": "4 Elm Street", "jamaal_notes": "newer"} and len([x for x in rep["kept_ours"] if x["id"] == 4]) == 2,
   "an edit there never undoes ours: kept and listed")
ok(5 not in up and len(rep["blank_on_source_site"]) == 2, "a value blanked there is not copied, only listed")
ok(up[6] == {"jamaal_notes": "added there", "notes": "added there"}, "notes added there later are followed")
ok(-7 not in up and 8 not in up, "site-made customers and unread pages are left alone")
ok(up[9] == {"jamaal_address": "9 Elm", "jamaal_notes": "", "jamaal_phone": "+18025559999", "phone": "+18025559999",
             "phone_source": "jamaal", "phone_checked": "2026-11-08"},
   "a customer with no phone takes the source site's, first sweep included")
ok(up[10] == {"jamaal_phone": "+18025553333", "phone": "+18025553333", "phone_source": "jamaal",
              "phone_checked": "2026-11-08"}, "a phone changed there follows while ours was its old one")
ok(up[11] == {"jamaal_phone": "+18025554444"} and {"id": 11, "name": "X", "field": "phone"}.items()
   <= next(x for x in rep["kept_ours"] if x["id"] == 11).items(), "a phone found elsewhere is kept when one appears there")
ok(up[12] == {"jamaal_address": "12 Old Rd", "address": "12 Old Rd", "lat": 44.2, "lon": -72.6, "loc": "site",
             "jamaal_notes": "back lot", "notes": "back lot", "jamaal_phone": ""}
   and [x["field"] for x in rep["filled_blank"]] == ["address", "notes"],
   "the first sweep fills an EMPTY address (with its pin) and notes, and lists them")
ok(ss.sweep_changes([{**r, **up.get(r["id"], {})} for r in rows], theirs, pin)[0] == {},
   "a second sweep with nothing new changes nothing")

sweep_db = FakeDb({"customers": [dict(r) for r in rows], "sync_reports": []})
sweep_file = os.path.join(tmp, "sweep.local.json")
json.dump({"read_at": "2026-11-08T07:00:00+00:00", "customers": theirs}, open(sweep_file, "w"))
srep = ss.sweep_details(sweep_db, sweep_file)
c9 = next(r for r in sweep_db.t["customers"] if r["id"] == 9)
ok(c9["phone"] == "+18025559999" and c9["phone_source"] == "jamaal", "--sweep writes a taken phone")
c3 = next(r for r in sweep_db.t["customers"] if r["id"] == 3)
ok(c3["address"] == "33 Main St" and c3["loc"] == "site", "--sweep writes the followed edits")
ok(sweep_db.t["sync_reports"][-1]["kind"] == "sweep" and srep["kept_ours"], "--sweep leaves a sweep report")
ok("1234" not in sweep_db.t["sync_reports"][-1]["summary"], "the summary carries counts, never the notes")

dry_db = FakeDb({"customers": [dict(r) for r in rows], "sync_reports": []})
dry_db.dry_run = True
dry_db.update = lambda *a, **k: (_ for _ in ()).throw(AssertionError("a dry run must not call update"))
import contextlib, io  # noqa: E402,E401
_out = io.StringIO()
with contextlib.redirect_stdout(_out):
    ss.sweep_details(dry_db, sweep_file)
ok("12 Old Rd" not in _out.getvalue() and "back lot" not in _out.getvalue() and "dry run" in _out.getvalue(),
   "a dry run writes nothing and prints counts, never an address or note (the Actions log is public)")


class _Resp:
    def __init__(self, text, status=200):
        self.text, self.status_code = text, status

    def raise_for_status(self):
        if self.status_code >= 400:
            raise jc.requests.HTTPError(str(self.status_code))


page = lambda addr, notes: _Resp(f"<a href='https://www.google.com/maps/place/{addr}'>map</a> Notes: {notes}<br>")
pages = {"10": _Resp(page("10+Main+St,+Barre,+VT", "gate code 99").text + '<a href="tel:802-555-0100">'),
         "11": _Resp("", 500)}
swept_file = os.path.join(tmp, "swept.local.json")
got = jc.sweep([{"customer_id": 10}, {"customer_id": 11}], swept_file, get=lambda cid: pages[cid], delay=0)
ok(got == {"10": {"address": "10 Main St, Barre, VT", "lat": None, "lon": None, "notes": "gate code 99",
                  "phone": "+18025550100"}},
   "the sweep keeps the address, FULL notes and phone (+1...), and skips a page that failed")
try:
    jc.sweep([{"customer_id": 12}], swept_file, get=lambda cid: _Resp("<html>login</html>"), delay=0)
    ok(False, "a page that is not a customer page stops the sweep")
except jc.CustomerPageError:
    ok(json.load(open(swept_file))["customers"] == got, "a page that is not a customer page stops the sweep, file kept")

ok(jc.inactive_ids([{"customer_id": 1}, {"customer_id": 3}], [{"customer_id": c} for c in (3, 2, 1, 5)]) == [2, 5],
   "the inactive sweep reads the roster's customers not on the Assign list")
mixed = {"20": pages["10"], "21": _Resp("<html>gone</html>")}
got2 = jc.sweep([{"customer_id": 20}, {"customer_id": 21}], swept_file, get=lambda cid: mixed[cid], delay=0, skip_bad=True)
ok(list(got2) == ["20"], "the inactive sweep skips a page that is no longer a customer page")

# Our own route names (Jim, 2026-11-30): route 4 is Stowe/Waterbury in the database, its
# source-site names kept in other_names; other routes keep the source site's name.
named = ss.route_rows({"routes": [{"route_id": 4, "name": "Stowe/Wtbry/MRV", "stops": []}],
                       "route_names": [{"route_id": 4, "name": "MamaBear"}, {"route_id": 1, "name": "Falcor"}]})
r4 = next(r for r in named if r["id"] == 4)
ok(r4["name"] == "Stowe/Waterbury" and r4["other_names"] == ["Stowe/Wtbry/MRV", "MamaBear"],
   f"route 4 is Stowe/Waterbury, the source site's names in other_names ({r4})")
ok(next(r for r in named if r["id"] == 1)["name"] == "Falcor", "other routes keep the source site's name")

# A refused write names its error code, never the body (it can quote the row; the logs are public).
class _ErrResp:
    def __init__(self, status, body):
        self.status_code, self._body, self.text = status, body, json.dumps(body) if body is not None else "<html>"

    def json(self):
        if self._body is None:
            raise ValueError("not json")
        return self._body


_db = ss.Db.__new__(ss.Db)
for resp, want in ((_ErrResp(400, {"code": "23502", "message": "null value", "details": "Failing row contains (12 Main St, 802-555-0100)"}),
                    "upsert customers: HTTP 400 (23502)"),
                   (_ErrResp(500, None), "upsert customers: HTTP 500"),
                   (_ErrResp(400, {"code": "12 Main St, 802-555-0100"}), "upsert customers: HTTP 400")):
    try:
        _db._check(resp, "upsert customers")
        ok(False, "a refused write raises")
    except ss.SyncError as exc:
        ok(str(exc) == want and "Main" not in str(exc), f"error message is the code only ({want})")

print(f"\n{'FAILED' if failures else 'All passed'} ({failures} failure(s))")
sys.exit(1 if failures else 0)
