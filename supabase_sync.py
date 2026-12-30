#!/usr/bin/env python3
"""
Keep the shared database (Supabase, db/schema.sql) in step with the source site.

SINCE THE CUTOVER (CUTOVER.md) the site no longer follows the source site: the
nightly runs only --export-site-edits, --export-collections, --export-oil-left,
--export-thefts, --place-pins and --statuses. The plain sync, --routes, --seed,
--history, --sweep and --export-details below mirror the source site and are
not run; they are kept for the record and for a rollback.

The site and the source site are both sources (Sarge, 2026-10-21): gallons
are entered in both, and the nightly never overwrites a route or a pickup.
Routes are the one exception, by --routes (below). The nightly:

  customers  upserts the source site's active customers (name, town, capacity,
             periodicity, address, map position) and marks ones no longer
             active. Notes go in only for a customer new to the database (all
             of them on --seed): they
             are the full notes, codes included, from customer_notes.local.json
             (written by jamaal_customers.py on this machine, never committed),
             else the published ones.
  routes     upserts the source site's route ids and names.
  stops      --seed only, and only into an empty table: the source site's
             assigned routes as the starting point.
  history    the source site's whole record (Sarge, 2026-10-24): every pickup
             and 0-3 code from the scrape, and its outgoing log, as rows with
             source = 'jamaal'. The first run copies everything; after that the
             last HISTORY_DAYS are refreshed each night (new entries added, edits
             and removals on the source site followed); --history redoes it all.
             Customers seen only in that history are added, not active.
  report     where the site's routes differ from the source site's, and
             pickups entered on one but not the other, saved to sync_reports.

--routes sets the site's routes to the source site's Today's Routes
(Sarge, 2026-10-26: during the trial the two must start each day the same).
refresh-routes.yml runs it at 7am Vermont time, after a fresh read of the
source site. Every route the source site has is set to its stops, in its
order, with its Must Get; one with no stops there is emptied. EXCEPT a route
a person edited on the site since the last morning run (Sarge, 2026-11-19:
Jim builds routes on the site): any change to its stops in activity_log
(add, remove, reorder, Must Get, a stop moved in or out) keeps the whole
route as the site has it, listed in the report as kept. The run's own writes
are not logged there (no person). A kept route stays kept on later mornings,
edited again or not (Sarge, 2026-12-14: Jim's Saturday routes were otherwise
reset on Monday), until the source site changes that route: each morning's
report records the source site's stops for every kept route, and the next run
compares. The source site changing it, or a person naming it in --release
(refresh-routes.yml's "release" box), puts it back on the source site's stops,
listed in the report as released. Routes made on the site
(negative ids) are left alone. A stop whose customer the database does not
have yet is skipped and listed: the nightly adds the customer, and the next
morning's run the stop. What the site had that differed is kept in the
sync_reports row, so an overwritten edit can be seen.

Addresses and notes live only in the database (step 6, 2026-10-24):
customer_details.json is no longer committed. --export-details writes it, and
customer_notes.local.json, from the database at the start of the nightly, so
jamaal_customers.py reads only customers new to the database and the sync
writes everyone's address back. Without that file the sync refuses to run,
rather than blank every address.

--sweep (weekly, Sundays; Sarge, 2026-11-01) brings in address, notes and
phone edits made on the source site after a customer reached the database, without
undoing edits made here (the reviewed contact lookup, fixes on the site).
jamaal_customers.py --sweep reads every page first. `jamaal_address`,
`jamaal_notes` and `jamaal_phone` hold what the source site said at the last
sweep; per field:
  none yet                  the first sweep: recorded; ours changes only when it is
                            EMPTY, then it takes the source site's (an address with its
                            pin; Sarge, 2026-11-17, for inactive customers' contacts)
  the source site unchanged nothing
  the source site changed   ours still matches its old value: ours follows (an
                            address moves the pin: the site's position, else the
                            Census geocoder, else the town centre); ours was
                            changed here: ours kept, listed in the report
  the source site now blank nothing; listed
A customer with no phone takes the source site's whenever it has one, first
sweep included (phone_source 'jamaal'): that is how new customers get one.
Must run AFTER the nightly sync, which writes back the addresses exported
before the sweep.

--export-site-edits (nightly, BEFORE the scrape; Sarge, 2026-11-02) writes
customer_edits.csv: the names, towns and capacities edited on the site's
customer page (customers.site_*: name, town, capacity, region, themes,
status), which beat the source site's and the config's. Ids, names, towns and capacities only, so it is committed; the
scraper applies the towns (regions, map, counties) and roster names, the
projection builder the capacities and names. The nightly keeps writing the
source site's own values into name, city and capacity beside them.

--place-pins (nightly, after the sync) moves the map pin of each address
edited on the site (the page empties `loc`), and places customers added on
the site: the Census geocoder, else the town centre, at most PIN_LIMIT a night.

Oil Left (gallons a driver saw left in a barrel and did not collect) is
entered only on the site. --export-oil-left writes it to oil_left.csv
(customer id, day, gallons: nothing private), which is committed so the
projection builder can read it; the builder never contacts the database.
Thefts marked on the site (collections.theft) go the same way:
--export-thefts writes thefts.csv (customer id, day, gallons collected; never
the note), and the builder treats each as a confirmed theft (THEFTS).

--export-collections --since DAY (Sarge, 2026-11-13: the step that lets the
site run without the source site) replaces the scrape's pickups and 0-3 codes
from DAY on, in oil_collections_raw.csv and oil_non_pickups.csv, with the
site's; rows before DAY, the source site's history, are kept as they are. A
plain `python3 oil_scraper.py` (no network) then rebuilds the dashboard files
and the projection builder runs as usual. It refuses, writing nothing, when
the database returns under half the pickups the file holds for the window.
Not in the nightly yet: until the switch the scrape stays the source.

    python3 supabase_sync.py --seed  # first fill (run after jamaal_customers.py --refresh)
    python3 supabase_sync.py --export-details   # nightly, first: the details files from the database
    python3 supabase_sync.py --export-oil-left  # nightly, before the projections: oil_left.csv
    python3 supabase_sync.py --export-thefts    # nightly, before the projections: thefts.csv
    python3 supabase_sync.py --export-collections --since 2026-10-26   # the site's pickups from that day on
    python3 supabase_sync.py          # nightly
    python3 supabase_sync.py --routes   # 7am: the site's routes set to the source site's
    python3 supabase_sync.py --history  # also re-copy the source site's whole history
    python3 supabase_sync.py --sweep    # weekly, after the sync: source-site address and notes edits
    python3 supabase_sync.py --dry-run  # print what would be sent, touch nothing

Needs SUPABASE_SERVICE_KEY (a secret key: the nightly reads it from GitHub
secrets). Reads only committed files plus the two details files; it never
contacts the source site itself.
"""

import argparse
import csv
import json
import os
import re
import sys
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

import requests

SUPABASE_URL = os.environ.get("SUPABASE_URL", "https://gaxpuvcfgtebklvwfpik.supabase.co")
ROUTES_FILE = "jamaal_routes.json"
DETAILS_FILE = "customer_details.json"
LOCAL_NOTES = "customer_notes.local.json"
CAPACITY_FILE = "capacity_cache.csv"
COLLECTIONS_FILE = "oil_collections.json"
CODES_FILE = "oil_non_pickups.csv"
RAW_FILE = "oil_collections_raw.csv"
OUTGOING_FILE = "outgoing.json"
EDITS_FILE = "customer_edits.csv"   # names, towns, capacities edited on the site
ENDINGS_FILE = "customer_endings.csv"   # how an inactive business ended, picked on the site (no notes)
PIN_LIMIT = 60                     # geocoder calls a night for --place-pins
OIL_LEFT_FILE = "oil_left.csv"
THEFTS_FILE = "thefts.csv"
SWEEP_FILE = "jamaal_sweep.local.json"
SWEPT = ("address", "notes", "phone")   # fields --sweep follows
ROUTES_MAX_AGE = timedelta(hours=1)   # --routes refuses an older jamaal_routes.json
HISTORY_DAYS = 90         # how far back the nightly follows edits on the source site
REPORT_DAYS = 30          # how far back pickups are compared
BATCH = 500
VERMONT = ZoneInfo("America/New_York")


class SyncError(Exception):
    pass


# ── Reading the committed files ─────────────────────────────

def load_json(path, default=None):
    if not os.path.exists(path):
        if default is not None:
            return default
        raise SyncError(f"{path} is missing")
    with open(path, encoding="utf-8") as fh:
        return json.load(fh)


def load_capacities(path=CAPACITY_FILE):
    """customer id -> (capacity or None, periodicity_days or None)."""
    out = {}
    if not os.path.exists(path):
        return out
    with open(path, encoding="utf-8") as fh:
        for row in csv.DictReader(fh):
            num = lambda v: int(float(v)) if v not in (None, "") else None
            out[int(row["customer_id"])] = (num(row.get("capacity")), num(row.get("periodicity_days")))
    return out


# Our own names for source-site routes (Jim, 2026-11-30; region names since 2026-12-20); the
# source site's names go to other_names. ops-common.js OPS_ROUTE_NAMES is the same list, for the pages.
ROUTE_NAMES = {2: "Route 2 East/Route 5", 3: "North-Northeast", 4: "Stowe/Waterbury", 5: "Northwest", 6: "Outer Burlington", 7: "Burlington/South Burlington", 9: "Pickup tote", 11: "South", 12: "Central South", 14: "Central", 15: "Drop tote"}


def route_rows(snap):
    """
    One row per source-site route id, as the shadow site lists them
    (ops-common.js opsRouteList): Today's Routes' name where the route has
    stops, the Assign dropdown's other names in other_names, dropdown order;
    a route in ROUTE_NAMES takes that name, its source-site names in other_names.
    """
    todays = {r["route_id"]: r["name"] for r in snap.get("routes", [])}
    rows = {}
    for r in snap.get("route_names", []):
        rid = r["route_id"]
        if rid in rows:
            if r["name"] not in rows[rid]["other_names"] and r["name"] != rows[rid]["name"]:
                rows[rid]["other_names"].append(r["name"])
            continue
        name = todays.get(rid, r["name"])
        rows[rid] = {"id": rid, "name": name, "other_names": [] if name == r["name"] else [r["name"]],
                     "sort": len(rows)}
    for r in snap.get("routes", []):
        if r["route_id"] not in rows:
            rows[r["route_id"]] = {"id": r["route_id"], "name": r["name"], "other_names": [], "sort": len(rows)}
    for rid, ours in ROUTE_NAMES.items():
        row = rows.get(rid)
        if row and row["name"] != ours:
            row["other_names"] = [row["name"]] + [n for n in row["other_names"] if n not in (row["name"], ours)]
            row["name"] = ours
    return list(rows.values())


def customer_rows(snap, details, capacities):
    """
    The source site's customers, keyed by id: everyone on the Assign list
    (active) plus anyone on an assigned route but missing from it (as SNORLAX,
    1524, on 2026-10-24), who is kept but not marked active.
    """
    rows = {}

    def base(cid, name, city, active):
        d = details.get(str(cid), {})
        cap, period = capacities.get(cid, (None, None))
        return {"id": cid, "name": name, "city": city or None, "address": d.get("address") or None,
                "lat": d.get("lat"), "lon": d.get("lon"), "loc": d.get("loc"),
                "capacity": cap, "periodicity_days": period, "active": active}

    for a in snap.get("assign_list", []):
        rows[a["customer_id"]] = base(a["customer_id"], a["name"], a.get("city"), True)
    for r in snap.get("routes", []):
        for s in r["stops"]:
            cid = s.get("customer_id")
            if cid is None or cid in rows:
                continue
            row = base(cid, s["name"], None, False)
            if row["capacity"] is None:
                row["capacity"] = s.get("capacity")
            rows[cid] = row
    return rows


def replaced_map(db):
    """
    {old id: new id} for customers taken over by a new account on the site
    (customers.replaced_by). Empty before db/schema.sql adds the column, so the
    nightly keeps working until it is pasted.
    """
    try:
        rows = db.select("customers", "select=id,replaced_by&replaced_by=not.is.null")
    except SyncError:
        return {}
    return {r["id"]: r["replaced_by"] for r in rows if r.get("replaced_by")}


def successor(cid, replaced):
    """The account that now stands for `cid`, following takeovers (A -> B -> C)."""
    seen = set()
    while cid in replaced and cid not in seen:
        seen.add(cid)
        cid = replaced[cid]
    return cid


def take_over_stops(stops, replaced):
    """Route stops with each replaced customer swapped for its new account, once per route."""
    out, seen = [], set()
    for s in stops:
        cid = successor(s["customer_id"], replaced)
        if (s["route_id"], cid) in seen:
            continue
        seen.add((s["route_id"], cid))
        out.append({**s, "customer_id": cid,
                    **({"jamaal_assignment_id": None} if cid != s["customer_id"] and "jamaal_assignment_id" in s else {})})
    return out


def snap_taken_over(snap, replaced):
    """The routes snapshot with each replaced customer read as its new account, for comparing."""
    if not replaced:
        return snap
    return {**snap, "routes": [{**r, "stops": [
        {**s, "customer_id": successor(s.get("customer_id"), replaced)} for s in r["stops"]]}
        for r in snap.get("routes", [])]}


def full_notes(cid, details, local_notes):
    """A customer's notes with codes and phones, when this machine has them."""
    return local_notes.get(str(cid)) or details.get(str(cid), {}).get("notes") or None


def stop_rows(snap):
    """The source site's assigned routes as route_stops rows (--seed and --routes)."""
    out = []
    for r in snap.get("routes", []):
        seen = set()
        for s in r["stops"]:
            cid = s.get("customer_id")
            if cid is None or cid in seen:
                continue
            seen.add(cid)
            out.append({"route_id": r["route_id"], "customer_id": cid, "position": len(seen),
                        "must_get": bool(s.get("must_get")), "jamaal_assignment_id": s.get("assignment_id")})
    return out


# ── Comparing ───────────────────────────────────────────────

def route_differences(snap, db_stops, names):
    """
    Per source-site route: customers on it there but not on the site, on the
    site but not there, Must Get set differently, and whether the shared
    customers run in a different order. Only routes that differ are listed.
    """
    site = {}
    for s in sorted(db_stops, key=lambda s: (s["route_id"], s["position"])):
        site.setdefault(s["route_id"], []).append(s)
    out = []
    for r in snap.get("routes", []):
        rid = r["route_id"]
        theirs = [s for s in r["stops"] if s.get("customer_id") is not None]
        ours = site.get(rid, [])
        their_ids = [s["customer_id"] for s in theirs]
        our_ids = [s["customer_id"] for s in ours]
        only_jamaal = [c for c in dict.fromkeys(their_ids) if c not in our_ids]
        only_site = [c for c in our_ids if c not in their_ids]
        their_must = {s["customer_id"]: bool(s.get("must_get")) for s in theirs}
        must = [s["customer_id"] for s in ours
                if s["customer_id"] in their_must and their_must[s["customer_id"]] != bool(s["must_get"])]
        common_theirs = [c for c in dict.fromkeys(their_ids) if c in our_ids]
        common_ours = [c for c in our_ids if c in their_ids]
        order = common_theirs != common_ours
        if only_jamaal or only_site or must or order:
            label = lambda c: {"id": c, "name": names.get(c, f"#{c}")}
            out.append({"route_id": rid, "route": r["name"],
                        "only_jamaal": [label(c) for c in only_jamaal],
                        "only_site": [label(c) for c in only_site],
                        "must_get_differs": [label(c) for c in must],
                        "order_differs": order})
    return out


def jamaal_entries(collections, codes_path, since):
    """(customer id, date) -> gallons for every source-site entry on or after `since`, codes included."""
    out = {}
    for r in collections.get("records", []):
        if r["date"] >= since:
            out[(r["customer_id"], r["date"])] = out.get((r["customer_id"], r["date"]), 0) + r["gallons"]
    if os.path.exists(codes_path):
        with open(codes_path, encoding="utf-8") as fh:
            for row in csv.DictReader(fh):
                if row["date"] >= since:
                    out.setdefault((int(row["customer_id"]), row["date"]), int(row["qty"]))
    return out


def jamaal_collection_rows(raw_path=None, codes_path=None):
    """
    Every source-site pickup (the scrape's cache) and 0-3 code, as collections
    rows keyed customer:date:n. The source site has no pickup ids, so n numbers
    a customer's entries on one day in order of gallons, which keeps the key of
    an unchanged entry the same from night to night.
    """
    raw_path, codes_path = raw_path or RAW_FILE, codes_path or CODES_FILE
    if not os.path.exists(raw_path):
        raise SyncError(f"{raw_path} is missing")
    entries = {}
    for path, col in ((raw_path, "gallons"), (codes_path, "qty")):
        if not os.path.exists(path):
            continue
        with open(path, encoding="utf-8") as fh:
            for row in csv.DictReader(fh):
                entries.setdefault((int(row["customer_id"]), row["date"]), []).append(int(float(row[col])))
    out = {}
    for (cid, day), gallons in sorted(entries.items()):
        for n, g in enumerate(sorted(gallons)):
            key = f"{cid}:{day}:{n}"
            out[key] = {"jamaal_key": key, "source": "jamaal", "customer_id": cid, "picked_on": day,
                        "gallons": g, "entered_at": None}
    return out


def jamaal_outgoing_rows(path=None):
    """The source site's outgoing log, one row per stillage run or Schmutz volume."""
    out = {}
    for day, d in sorted(load_json(path or OUTGOING_FILE, {"days": {}}).get("days", {}).items()):
        for truck, count in sorted(d.get("stillage", {}).items()):
            for n in range(count):
                key = f"{day}:stillage:{truck}:{n}"
                out[key] = {"jamaal_key": key, "source": "jamaal", "day": day, "kind": "stillage",
                            "truck": truck, "gallons": None, "entered_at": None}
        for n, g in enumerate(sorted(d.get("schmutz", []))):
            key = f"{day}:schmutz:{n}"
            out[key] = {"jamaal_key": key, "source": "jamaal", "day": day, "kind": "schmutz",
                        "truck": None, "gallons": g, "entered_at": None}
    return out


def history_customers(ids, roster, known):
    """Customers in the source site's history but not in the database, as inactive rows."""
    rows = []
    for cid in sorted(set(ids) - set(known)):
        r = roster.get(cid) or {}
        rows.append({"id": cid, "name": r.get("name") or f"Customer {cid} (name not on file)",
                     "city": r.get("city") or None, "active": False})
    return rows


def sync_history(db, table, date_col, wanted, since=None):
    """
    Make the database's source-site rows in `table` match `wanted`: on or after
    `since` only, or all of them when `since` is None. Rows entered on this site
    are never touched.
    """
    if since:
        wanted = {k: r for k, r in wanted.items() if r[date_col] >= since}
    query = "select=jamaal_key&source=eq.jamaal" + (f"&{date_col}=gte.{since}" if since else "")
    have = {r["jamaal_key"] for r in db.select(table, query)}
    stale = sorted(have - set(wanted))
    if stale:
        db.delete(table, "jamaal_key", stale)
    if wanted:
        db.upsert(table, list(wanted.values()), on_conflict="jamaal_key")
    return {"rows": len(wanted), "removed": len(stale), "since": since or "all"}


def pickup_differences(site_rows, jamaal, through, names):
    """
    Pickups entered on one system and not the other, up to `through` (the last
    day the nightly scrape covers). A source-site entry counts as missing from
    the site only on days the site was used, so the report does not list every
    pickup from before the site existed. The source site stamps an entry with
    the day it was typed, so a match one day either side counts, each entry
    matched at most once.
    """
    # A day's gallons over 3 add up; a 0-3 code stands only on a day with no gallons. A barrel
    # drop saved beside a pickup (Sarge, 2026-11-14) would otherwise read as 3 gallons more.
    site, codes = {}, {}
    for c in site_rows:
        if c["picked_on"] <= through:
            key = (c["customer_id"], c["picked_on"])
            # A 7 from 2024-05-01 is the closing code, not 7 gallons (review 2026-12-16).
            closing = c["gallons"] == CLOSING_QTY and c["picked_on"] >= CLOSING_FROM
            if c["gallons"] > 3 and not closing:
                site[key] = site.get(key, 0) + c["gallons"]
            else:
                codes[key] = max(codes.get(key, 0), c["gallons"])
    for key, code in codes.items():
        site.setdefault(key, code)
    used_days = {d for (_, d) in site}

    # Each entry pairs with at most one on the other side: the same day first, then a
    # day either side. Two Jamaal pickups on consecutive days against one site entry
    # leave the second unmatched (and listed), not both matched to the same entry.
    by_day = lambda kv: (kv[0][1], kv[0][0])
    pair, taken = {}, set()
    for key in sorted(site, key=lambda k: (k[1], k[0])):
        if key in jamaal:
            pair[key] = key
            taken.add(key)
    for key in sorted(site, key=lambda k: (k[1], k[0])):
        if key in pair:
            continue
        cid, d = key[0], date.fromisoformat(key[1])
        for delta in (-1, 1):
            k = (cid, (d + timedelta(days=delta)).isoformat())
            if k in jamaal and k not in taken:
                pair[key] = k
                taken.add(k)
                break

    label = lambda cid, day, gal: {"id": cid, "name": names.get(cid, f"#{cid}"), "date": day, "gallons": gal}
    only_site, only_jamaal, gallons_differ = [], [], []
    for (cid, day), gal in sorted(site.items(), key=by_day):
        k = pair.get((cid, day))
        if k is None:
            only_site.append(label(cid, day, gal))
        elif jamaal[k] != gal:
            gallons_differ.append({**label(cid, day, gal), "jamaal_gallons": jamaal[k]})
    for (cid, day), gal in sorted(jamaal.items(), key=by_day):
        if day in used_days and day <= through and (cid, day) not in taken:
            only_jamaal.append(label(cid, day, gal))
    return {"only_site": only_site, "only_jamaal": only_jamaal, "gallons_differ": gallons_differ}


def renamed_customers(existing, wanted):
    """
    Source-site customers whose name changed since the database last saw it,
    as [{"id", "was", "now"}]. The source site keeps no name history, so a new
    owner keeping the old barrel shows up only as a rename (Blue Stone became
    "Mad Moose/Blue Stone"). Listed in the nightly report as a POSSIBLE
    handover for someone to check against customer_eras.csv; never decided here.
    Spacing and case alone are not a rename.
    """
    norm = lambda n: " ".join((n or "").split()).casefold()
    return [{"id": cid, "was": existing[cid]["name"], "now": r["name"]}
            for cid, r in sorted(wanted.items())
            if cid in existing and existing[cid].get("name") and norm(existing[cid]["name"]) != norm(r["name"])]


def summary_text(routes, pickups, renames=()):
    parts = [f"{len(routes)} route(s) differ from the source site" if routes else "routes match the source site"]
    n = {k: len(v) for k, v in pickups.items()}
    if any(n.values()):
        parts.append(f"pickups: {n['only_site']} only on the site, {n['only_jamaal']} only on the source site, "
                     f"{n['gallons_differ']} with different gallons")
    else:
        parts.append("pickups match")
    if renames:
        parts.append(f"{len(renames)} customer(s) renamed on the source site (possible new owner: "
                     "check customer_eras.csv)")
    return "; ".join(parts)


# ── Talking to the database ─────────────────────────────────

def error_code(resp):
    """
    The database's error code (" (23502)", " (PGRST204)"), or "" when it gives
    none. Never the body: its message or details can quote the failing row,
    address and phone included, and the Actions logs that print it are public.
    """
    try:
        code = str(resp.json().get("code") or "")
    except (ValueError, AttributeError):
        return ""
    return f" ({code})" if re.fullmatch(r"[A-Z0-9]{1,10}", code) else ""


class Db:
    def __init__(self, url, key, dry_run=False):
        self.base = url.rstrip("/") + "/rest/v1"
        self.dry_run = dry_run
        self.s = requests.Session()
        self.s.headers.update({"apikey": key, "Content-Type": "application/json"})
        if key.startswith("eyJ"):        # a legacy service_role JWT also needs the bearer header
            self.s.headers["Authorization"] = f"Bearer {key}"

    def _check(self, resp, what):
        if resp.status_code >= 300:
            raise SyncError(f"{what}: HTTP {resp.status_code}{error_code(resp)}")
        return resp

    def select(self, table, query="select=*"):
        rows, offset = [], 0
        while True:
            resp = self._check(self.s.get(f"{self.base}/{table}?{query}&limit=1000&offset={offset}",
                                          timeout=30), f"read {table}")
            page = resp.json()
            rows += page
            if len(page) < 1000:
                return rows
            offset += 1000

    def upsert(self, table, rows, on_conflict="id"):
        if self.dry_run:
            print(f"[dry run] upsert {len(rows)} row(s) into {table}")
            return
        for i in range(0, len(rows), BATCH):
            self._check(self.s.post(f"{self.base}/{table}?on_conflict={on_conflict}", json=rows[i:i + BATCH],
                                    headers={"Prefer": "resolution=merge-duplicates,return=minimal"},
                                    timeout=60), f"upsert {table}")

    def exists(self, table, filters):
        resp = self._check(self.s.get(f"{self.base}/{table}?select=id&{filters}&limit=1", timeout=30), f"read {table}")
        return bool(resp.json())

    def delete(self, table, column, values):
        if self.dry_run:
            print(f"[dry run] delete {len(values)} row(s) from {table}")
            return
        for i in range(0, len(values), 100):
            quoted = ",".join('"' + str(v).replace('"', '') + '"' for v in values[i:i + 100])
            self._check(self.s.delete(f"{self.base}/{table}?{column}=in.({quoted})",
                                      headers={"Prefer": "return=minimal"}, timeout=60), f"delete {table}")

    def insert(self, table, rows):
        if self.dry_run:
            print(f"[dry run] insert {len(rows)} row(s) into {table}")
            return
        for i in range(0, len(rows), BATCH):
            self._check(self.s.post(f"{self.base}/{table}", json=rows[i:i + BATCH],
                                    headers={"Prefer": "return=minimal"}, timeout=60), f"insert {table}")

    def update(self, table, filters, values):
        if self.dry_run:
            print(f"[dry run] update {table} where {filters}: {values}")
            return
        self._check(self.s.patch(f"{self.base}/{table}?{filters}", json=values,
                                 headers={"Prefer": "return=minimal"}, timeout=60), f"update {table}")


def details_from_rows(rows, scrub):
    """
    The database's customers as the two files jamaal_customers.py keeps:
    customer_details.json (notes with codes and phones cut) and the full notes
    where cutting changed them. Customers made on the site (negative ids) are
    not on the source site, so they are left out.
    """
    customers, local = {}, {}
    for r in sorted(rows, key=lambda r: r["id"]):
        if r["id"] <= 0:
            continue
        cid, full = str(r["id"]), r.get("notes") or ""
        cut = scrub(full)
        if cut != full:
            local[cid] = full
        customers[cid] = {"address": r.get("address") or "", "lat": r.get("lat"), "lon": r.get("lon"),
                          "loc": r.get("loc"), "notes": cut, "photos": []}
    return customers, local


def export_details(db, out=DETAILS_FILE, notes_out=LOCAL_NOTES):
    from jamaal_customers import scrub
    from jamaal_routes import write_atomic
    rows = db.select("customers", "select=id,address,lat,lon,loc,notes")
    if not any(r["id"] > 0 for r in rows):
        raise SyncError("the database has no source-site customers: nothing exported")
    customers, local = details_from_rows(rows, scrub)
    write_atomic(out, {"scraped_at": datetime.now(VERMONT).isoformat(timespec="seconds"),
                       "source": "the shared database (supabase_sync.py --export-details)",
                       "customers": customers})
    write_atomic(notes_out, local)
    print(f"Exported {len(customers)} customers' details from the database ({len(local)} with full notes)")
    return customers, local


def oil_left_lines(rows):
    """The database's Oil Left rows as oil_left.csv rows, by customer then day.

    A reading saved with a reason (Tallow, Ice/Food) and no gallons is skipped:
    the projections need a level, and the reason never leaves the database."""
    return sorted((int(r["customer_id"]), r["checked_on"], int(r["gallons_left"]))
                  for r in rows if r.get("gallons_left") is not None)


def theft_lines(rows):
    """The database's theft collections as thefts.csv rows (no notes), by customer then day."""
    return sorted({(int(r["customer_id"]), r["picked_on"], int(r["gallons"])) for r in rows})


RAW_FILE = "oil_collections_raw.csv"
RAW_FIELDS = ["customer_id", "name", "city", "county", "date", "year", "month", "gallons", "is_active", "geo_town"]
NON_PICKUP_FILE = "oil_non_pickups.csv"
NON_PICKUP_FIELDS = ["customer_id", "date", "qty"]
EMPTY_QTYS = {0, 1, 2, 3}          # must match oil_scraper.EMPTY_QTYS (tests/export_collections_test.py)
CLOSING_QTY, CLOSING_FROM = 7, "2024-05-01"   # must match oil_scraper.py's (the same test)
EXPORT_MIN_SHARE = 0.9             # refuse under 90% of the file's pickups in its last EXPORT_CHECK_DAYS days
EXPORT_SHRINK_SHARE = 0.5          # with ALLOW_SHRINK=true (the nightly's box): still never under half
EXPORT_CHECK_DAYS = 90             # as oil_scraper.check_pickup_window did for the scrape


def site_collection_files(collections, customers, raw_rows, code_rows, since):
    """
    --export-collections, without files or network: the scrape's two outputs
    with every entry from `since` (a "YYYY-MM-DD" day) on replaced by the
    site's. Returns (raw rows, code rows, window counts), rows as dicts in the
    files' own columns.

      collections  the database's site rows: customer_id, picked_on, gallons
      customers    the database's customers: id, name, city, active
      raw_rows     oil_collections_raw.csv as it stands (dicts of strings)
      code_rows    oil_non_pickups.csv as it stands

    Rows before `since` are kept as they are: that is the source site's
    history, and nothing after the switch can rebuild it. A pickup over 3
    gallons goes to the raw file and a code (0-3, or a closing 7) to the non-pickups file, as
    the scraper splits them. Each customer keeps its block in the raw file
    (newest first, as the scraper writes it) with the site's rows at the top;
    a customer new to the file goes at the end. name and is_active follow the
    database on every row, as a scrape stamps the current ones (after the
    switch the site decides who is active). A new row's city is the
    customer's newest row's, else the database's; customer_edits.csv corrects
    towns, and a plain oil_scraper.py run re-derives county and geo_town.
    """
    by_id = {int(c["id"]): c for c in customers}
    order, kept, newest = [], {}, {}
    for r in raw_rows:
        cid = int(r["customer_id"])
        if cid not in newest:
            order.append(cid)
            newest[cid] = r
        if r["date"] < since:
            kept.setdefault(cid, []).append(dict(r))

    fresh, codes = {}, []
    for row in collections:
        day, gal, cid = row["picked_on"], int(row["gallons"]), int(row["customer_id"])
        if day < since:
            continue
        if gal in EMPTY_QTYS or (gal == CLOSING_QTY and day >= CLOSING_FROM):
            codes.append({"customer_id": str(cid), "date": day, "qty": str(gal)})
            continue
        old = newest.get(cid) or {}
        db_city = (by_id.get(cid) or {}).get("city") or ""
        fresh.setdefault(cid, []).append({
            "customer_id": str(cid), "city": old.get("city") or db_city, "county": old.get("county", ""),
            "date": day, "year": day[:4], "month": day[:7], "gallons": str(gal),
            "geo_town": old.get("geo_town", "")})
    for rows in fresh.values():
        rows.sort(key=lambda r: (r["date"], int(r["gallons"])), reverse=True)

    out = []
    for cid in order:
        out += fresh.get(cid, []) + kept.get(cid, [])
    for cid in sorted(set(fresh) - set(order)):
        out += fresh[cid]
    for r in out:
        cid = int(r["customer_id"])
        c, old = by_id.get(cid), newest.get(cid)
        r["name"] = (c and c.get("name")) or (old and old["name"]) or f"#{cid}"
        if c and c.get("active") is not None:
            r["is_active"] = str(bool(c["active"]))
        else:
            r["is_active"] = old["is_active"] if old else ""

    codes_out = [dict(r) for r in code_rows if r["date"] < since] + codes
    codes_out.sort(key=lambda r: (int(r["customer_id"]), r["date"], int(r["qty"])))
    window = {"file_pickups": sum(1 for r in raw_rows if r["date"] >= since),
              "file_codes": sum(1 for r in code_rows if r["date"] >= since),
              "site_pickups": sum(len(v) for v in fresh.values()), "site_codes": len(codes)}
    return out, codes_out, window


def write_collection_files(raw, codes, raw_file=RAW_FILE, codes_file=NON_PICKUP_FILE):
    """The two files in the scraper's own formats (pandas' \\n; csv's \\r\\n for the codes)."""
    for path, fields, rows, term in ((raw_file, RAW_FIELDS, raw, "\n"),
                                     (codes_file, NON_PICKUP_FIELDS, codes, "\r\n")):
        tmp = path + ".tmp"
        with open(tmp, "w", newline="") as fh:
            w = csv.DictWriter(fh, fieldnames=fields, lineterminator=term, extrasaction="ignore")
            w.writeheader()
            w.writerows(rows)
        os.replace(tmp, path)


def read_csv_rows(path):
    if not os.path.exists(path):
        return []
    with open(path, newline="") as fh:
        return list(csv.DictReader(fh))


def export_collections(db, since, raw_file=RAW_FILE, codes_file=NON_PICKUP_FILE):
    """
    --export-collections --since DAY: the site's pickups and 0-3 codes replace
    the scrape's from DAY on, in oil_collections_raw.csv and oil_non_pickups.csv.
    Then a plain `python3 oil_scraper.py` (no network) rebuilds the dashboard
    files from them, and the projection builder runs as usual. Refuses,
    writing nothing, when the database returns under EXPORT_MIN_SHARE of the
    pickups the file already holds for its last EXPORT_CHECK_DAYS days (never
    before `since`): an empty or partial read must never replace real history.
    """
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", since or ""):
        raise SyncError(f"--since must be a YYYY-MM-DD day, not {since!r}")
    collections = db.select("collections", "select=customer_id,picked_on,gallons"
                                           f"&source=eq.site&picked_on=gte.{since}&order=id")
    # A phone with a wrong clock can save a day that has not come: one such pickup dated the whole projections
    # file to that day and moved the check below off the real pickups. Left out, and said out loud.
    today = datetime.now(VERMONT).date().isoformat()
    ahead = [r for r in collections if r["picked_on"] > today]
    if ahead:
        print(f"::warning::{len(ahead)} pickup(s) dated after today left out: customer(s) "
              + ", ".join(sorted({str(r["customer_id"]) for r in ahead})))
        collections = [r for r in collections if r["picked_on"] <= today]
    customers = db.select("customers", "select=id,name,city,active&order=id")
    old = read_csv_rows(raw_file)
    raw, codes, window = site_collection_files(collections, customers, old, read_csv_rows(codes_file), since)
    end = max((r["date"][:10] for r in old), default=since)
    start = max(since, (date.fromisoformat(end) - timedelta(days=EXPORT_CHECK_DAYS)).isoformat())
    had, has = (sum(1 for r in rows if start <= r["date"][:10] <= end) for rows in (old, raw))
    share = EXPORT_SHRINK_SHARE if os.environ.get("ALLOW_SHRINK", "").lower() == "true" else EXPORT_MIN_SHARE
    if has < share * had:
        raise SyncError(f"the database has {has} site pickup(s) from {start} to {end}, the file {had}: nothing "
                        "written. If they were really deleted, run the nightly by hand with \"Allow fewer pickups\" ticked")
    write_collection_files(raw, codes, raw_file, codes_file)
    print(f"Site collections since {since}: {window['site_pickups']} pickup(s) and {window['site_codes']} "
          f"code(s), in place of the file's {window['file_pickups']} and {window['file_codes']}")
    return window


def export_thefts(db, out=THEFTS_FILE):
    """--export-thefts: thefts marked on the site, for the projection builder."""
    rows = theft_lines(db.select("collections", "select=customer_id,picked_on,gallons&theft=is.true"))
    tmp = out + ".tmp"
    with open(tmp, "w", newline="") as fh:
        w = csv.writer(fh, lineterminator="\n")
        w.writerow(["customer_id", "date", "collected"])
        w.writerows(rows)
    os.replace(tmp, out)
    print(f"Exported {len(rows)} theft(s) to {out}")
    return rows


def export_oil_left(db, out=OIL_LEFT_FILE):
    rows = oil_left_lines(db.select("oil_left", "select=customer_id,checked_on,gallons_left"))
    tmp = out + ".tmp"
    with open(tmp, "w", newline="") as fh:
        w = csv.writer(fh, lineterminator="\n")
        w.writerow(["customer_id", "date", "gallons_left"])
        w.writerows(rows)
    os.replace(tmp, out)
    print(f"Exported {len(rows)} Oil Left check(s) to {out}")
    return rows


EDIT_COLUMNS = ["customer_id", "name", "town", "capacity", "region", "themes", "status", "status_since",
                "model", "season"]
EDIT_SELECT = ("select=id,name,city,capacity,site_name,site_town,site_capacity,site_region,site_themes,"
               "site_status,site_status_since")
# Projection type (db/schema.sql, site_model): read separately so the export
# still runs before the schema adds the columns.
EDIT_SELECT_MODEL = EDIT_SELECT + ",site_model,site_season"


def edit_lines(rows):
    """
    The customers edited on the site's customer page, as customer_edits.csv
    rows (EDIT_COLUMNS; blank = the source site's or the config's). Themes are
    joined with ";", and an explicit empty list is written "none".
    A customer added on the site (negative id) keeps its name, town and
    capacity in its own fields, not site_*: since the cutover its pickups
    reach the build (--export-collections), so those go in its line too, or
    its projection would have no capacity and no town.
    """
    out = []
    for r in sorted(rows, key=lambda r: r["id"]):
        own = r["id"] < 0
        pick = lambda site, base: r.get(site) if r.get(site) not in (None, "") or not own else r.get(base)
        cap, themes = pick("site_capacity", "capacity"), r.get("site_themes")
        line = [int(r["id"]), (pick("site_name", "name") or "").strip(), (pick("site_town", "city") or "").strip(),
                "" if cap is None else int(cap), (r.get("site_region") or "").strip(),
                "" if themes is None else (";".join(themes) or "none"),
                r.get("site_status") or "", r.get("site_status_since") or "",
                r.get("site_model") or "", r.get("site_season") or ""]
        if any(v != "" for v in line[1:]):
            out.append(line)
    return out


def lapsed_statuses(rows, pickups):
    """
    Ids whose site status a later pickup has ended: `rows` hold site_status and
    site_status_since, `pickups` maps id -> latest pickup day (ISO, over 3 gallons).
    """
    return sorted(r["id"] for r in rows
                  if r.get("site_status") and r.get("site_status_since")
                  and (pickups.get(r["id"]) or "") > r["site_status_since"])


def latest_real_pickup(rows):
    """
    The latest day among `rows` ({picked_on, gallons}) that is a real pickup,
    or None. A closing code (7 from CLOSING_FROM) is over 3 gallons but is the
    last entry when an account closes: it must never end an Inactive status.
    """
    days = [r["picked_on"] for r in rows if not (r["gallons"] in EMPTY_QTYS or
            (r["gallons"] == CLOSING_QTY and str(r["picked_on"])[:10] >= CLOSING_FROM))]
    return max(days) if days else None


def clear_lapsed_statuses(db):
    """After the sync: a pickup after a site status (inactive, closed, open) ends it."""
    rows = db.select("customers", "select=id,site_status,site_status_since&site_status=not.is.null")
    latest = {}
    for r in rows:
        hit = db.select("collections", f"select=picked_on,gallons&customer_id=eq.{r['id']}&gallons=gt.3"
                                       f"&picked_on=gt.{r['site_status_since']}&order=picked_on.desc"
                        ) if r.get("site_status_since") else []
        day = latest_real_pickup(hit)
        if day:
            latest[r["id"]] = day
    gone = lapsed_statuses(rows, latest)
    if gone:
        db.update("customers", f"id=in.({','.join(map(str, gone))})", {"site_status": None, "site_status_since": None})
    print(f"Site statuses ended by a pickup: {len(gone)}")
    return gone


ENDING_COLUMNS = ["customer_id", "end_reason", "detail", "next", "set_on"]
ENDING_REASONS = ("closed", "lost", "dropped", "changed_hands", "moved", "idle", "continued", "non_recurring")


def ending_lines(rows):
    """
    customer_endings.csv rows from customers' end_reason, end_detail, end_next,
    end_set_on and replaced_by: a reason picked on the site, else a takeover
    (Add customer's "Taking over from") as changed_hands to the new account.
    end_note is private and is never read here. A customer added on the site
    (negative id) counts like any other: its pickups reach the build.
    """
    out = []
    for r in sorted(rows, key=lambda r: r["id"]):
        reason = r.get("end_reason")
        if reason in ENDING_REASONS:
            nxt = r.get("end_next") if reason in ("changed_hands", "moved", "continued") else None
            out.append([int(r["id"]), reason, (r.get("end_detail") or "").strip(),
                        "" if nxt is None else int(nxt), r.get("end_set_on") or ""])
        elif r.get("replaced_by"):
            out.append([int(r["id"]), "changed_hands", "", int(r["replaced_by"]), ""])
    return out


def export_endings(db, out=ENDINGS_FILE):
    """With --export-site-edits: write customer_endings.csv. Before db/schema.sql adds the columns, nothing."""
    try:
        rows = ending_lines(db.select(
            "customers", "select=id,end_reason,end_detail,end_next,end_set_on,replaced_by"
                         "&or=(end_reason.not.is.null,replaced_by.not.is.null)"))
    except SyncError as exc:
        # Only a missing column (42703); an outage must fail the step, not leave yesterday's file in silence.
        if "(42703)" not in str(exc):
            raise
        print(f"Endings not exported: {exc}")
        return None
    tmp = out + ".tmp"
    with open(tmp, "w", newline="") as fh:
        w = csv.writer(fh, lineterminator="\n")
        w.writerow(ENDING_COLUMNS)
        w.writerows(rows)
    os.replace(tmp, out)
    print(f"Exported {len(rows)} ending(s) to {out}")
    return rows


def export_site_edits(db, out=EDITS_FILE):
    """--export-site-edits: write customer_edits.csv (nothing private) for the scraper and the builder."""
    try:
        rows = edit_lines(db.select("customers", EDIT_SELECT_MODEL))
    except SyncError as exc:   # before db/schema.sql adds site_model
        # Only a missing column (42703) falls back. Any other error (a 503, a timeout) must
        # fail the export, not rewrite the file with every projection type blank (review 2026-12-16).
        if "(42703)" not in str(exc):
            raise
        print(f"Projection types not exported: {exc}")
        rows = edit_lines(db.select("customers", EDIT_SELECT))
    tmp = out + ".tmp"
    with open(tmp, "w", newline="") as fh:
        w = csv.writer(fh, lineterminator="\n")
        w.writerow(EDIT_COLUMNS)
        w.writerows(rows)
    os.replace(tmp, out)
    print(f"Exported {len(rows)} customer edit(s) to {out}")
    return rows


def pin_query(row):
    """
    What to send the geocoder for a customer's address: the address itself when
    it already names a town and state ("12 Main St, Barre, VT 05641"), else the
    street with the customer's town added, or None when there is no street.
    """
    from jamaal_customers import has_street
    address = (row.get("address") or "").strip()
    if has_street(address):
        return address
    town = (row.get("site_town") or row.get("city") or "").strip()
    if not address or not town or not re.match(r"\s*\d", address):
        return None
    return f"{address}, {town}" if re.search(r", [A-Z]{2}$", town) else f"{address}, {town}, VT"


def pins_wanted(rows):
    """
    Customers whose pin must move: `loc` emptied by an address edit on the site
    (ours no longer the source site's address), or a customer added on the site
    with an address. A customer the source site never placed keeps no pin, as before.
    """
    return [r for r in sorted(rows, key=lambda r: r["id"])
            if r.get("loc") is None and (r.get("address") or "").strip()
            and (r["id"] < 0 or (r.get("address") or "").strip() != (r.get("jamaal_address") or "").strip())]


def place_pins(db, limit=PIN_LIMIT):
    """
    --place-pins (nightly, after the sync): a pin for each address edited on the
    site, from the Census geocoder, else the town centre. One the geocoder
    cannot reach waits for the next night, at most `limit` a night.
    """
    from jamaal_customers import census_geocode, town_centres
    rows = db.select("customers", "select=id,name,city,site_town,address,jamaal_address,loc&loc=is.null")
    census, centres = requests.Session(), town_centres()
    placed = {"census": 0, "town": 0, "none": 0}
    for r in pins_wanted(rows)[:limit]:
        pin, query = None, pin_query(r)
        if query:
            try:
                hit = census_geocode(census, query)
            except requests.RequestException:
                hit = None
            if hit:
                pin = (*hit, "census")
        if not pin:
            town = (r.get("site_town") or r.get("city") or "").lower()
            pin = (*centres[town], "town") if town in centres else None
        if not pin:
            placed["none"] += 1
            continue
        db.update("customers", f"id=eq.{r['id']}", {"lat": pin[0], "lon": pin[1], "loc": pin[2]})
        placed[pin[2]] += 1
    print(f"Pins: {placed['census']} from the street address, {placed['town']} at the town centre, "
          f"{placed['none']} not placed")
    return placed


# The routes snapshot's Assign list is read by its own request, apart from the scraper's
# shrink check. A page that answers with part of the list would set hundreds of customers
# inactive for a night (review 2026-12-16). Refuse past this many in one run unless the
# run says ALLOW_SHRINK=true (the nightly's "Allow a smaller scrape" box).
MAX_INACTIVE_PER_RUN = 25


def check_inactive_shrink(gone, existing):
    if len(gone) <= MAX_INACTIVE_PER_RUN or os.environ.get("ALLOW_SHRINK", "").lower() == "true":
        return
    active = sum(1 for cid, r in existing.items() if cid > 0 and r["active"])
    raise SyncError(f"REFUSED: {len(gone)} of {active} active customers are missing from the "
                    f"Assign list (limit {MAX_INACTIVE_PER_RUN}); nothing synced. If the source "
                    "site really dropped them, run the nightly with \"Allow a smaller scrape\" ticked.")


def sync(db, seed=False, today=None, history=False):
    if not os.path.exists(DETAILS_FILE):
        raise SyncError(f"{DETAILS_FILE} is missing (run --export-details first): nothing synced, "
                        "so no address is blanked")
    snap = load_json(ROUTES_FILE)
    details = load_json(DETAILS_FILE, {"customers": {}}).get("customers", {})
    local_notes = load_json(LOCAL_NOTES, {})
    capacities = load_capacities()
    names = {}

    # Customers: the source site's fields always; notes only for new ones.
    wanted = customer_rows(snap, details, capacities)
    # A customer taken over by a new account stays inactive whatever the source site says.
    for cid in replaced_map(db):
        if cid in wanted:
            wanted[cid]["active"] = False
    names.update({cid: r["name"] for cid, r in wanted.items()})
    existing = {r["id"]: r for r in db.select("customers", "select=id,active,name")}
    renames = renamed_customers(existing, wanted)
    names.update({r["id"]: r["name"] for r in existing.values()})
    # A seed writes everyone's notes (it runs after a full re-read of the customer pages).
    with_notes = lambda cid: seed or cid not in existing
    new = [{**r, "notes": full_notes(cid, details, local_notes)} for cid, r in wanted.items() if with_notes(cid)]
    known = [r for cid, r in wanted.items() if not with_notes(cid)]
    gone = sorted(cid for cid, r in existing.items() if cid > 0 and r["active"] and cid not in wanted)
    # Also those still on a route but gone from the Assign list: their rows go inactive in the upsert.
    check_inactive_shrink(gone + [cid for cid, r in wanted.items() if cid in existing
                                  and existing[cid]["active"] and not r["active"]], existing)
    if new:
        db.upsert("customers", new)
    if known:
        db.upsert("customers", known)
    if gone:
        db.update("customers", f"id=in.({','.join(map(str, gone))})", {"active": False})

    # Routes: ids and names from the source site; routes made on the site (negative ids) untouched.
    db.upsert("routes", route_rows(snap))

    # The source site's history: everything on the first run (or --history), then the last HISTORY_DAYS.
    now = today or datetime.now(VERMONT).date()
    full = history or not db.exists("collections", "source=eq.jamaal")
    since = None if full else (now - timedelta(days=HISTORY_DAYS)).isoformat()
    pickups_wanted = jamaal_collection_rows()
    roster = {c["customer_id"]: c for c in load_json(COLLECTIONS_FILE, {}).get("customers", [])}
    added = history_customers({r["customer_id"] for r in pickups_wanted.values()}, roster,
                              set(existing) | set(wanted))
    if added:
        db.insert("customers", added)
    copied = {"collections": sync_history(db, "collections", "picked_on", pickups_wanted, since),
              "outgoing": sync_history(db, "outgoing", "day", jamaal_outgoing_rows(), since),
              "customers_added": len(added)}

    seeded = 0
    db_stops = db.select("route_stops", "select=route_id,customer_id,position,must_get")
    if seed:
        if db_stops:
            print(f"route_stops already holds {len(db_stops)} stop(s): not seeding over the site's routes")
        else:
            stops = stop_rows(snap)
            db.insert("route_stops", stops)
            seeded = len(stops)
            db_stops = stops

    # The report: this site's entries against the source site's.
    through = (now - timedelta(days=1)).isoformat()
    since = (now - timedelta(days=REPORT_DAYS)).isoformat()
    site_pickups = db.select("collections", f"select=customer_id,picked_on,gallons&source=eq.site&picked_on=gte.{since}")
    pickups = pickup_differences(site_pickups, jamaal_entries(load_json(COLLECTIONS_FILE, {}), CODES_FILE, since),
                                 through, names)
    # A taken-over customer's new account on a route is not a difference.
    routes = route_differences(snap_taken_over(snap, replaced_map(db)), db_stops, names)
    summary = summary_text(routes, pickups, renames)
    report = {"routes_read_at": snap.get("scraped_at"), "pickups_since": since, "pickups_through": through,
              "routes": routes, "pickups": pickups, "renames": renames,
              "customers": {"with_notes": len(new), "without_notes": len(known), "marked_inactive": len(gone)},
              "stops_seeded": seeded, "history": copied}
    db.insert("sync_reports", [{"kind": "seed" if seed else "nightly", "summary": summary, "report": report}])
    print(f"Customers: {len(new)} with notes, {len(known)} without, {len(gone)} marked inactive. "
          f"Routes: {len(route_rows(snap))}. Stops seeded: {seeded}. "
          f"Source-site history ({copied['collections']['since']}): {copied['collections']['rows']} pickups and codes, "
          f"{copied['outgoing']['rows']} outgoing, {copied['collections']['removed'] + copied['outgoing']['removed']} "
          f"removed, {copied['customers_added']} customers added. {summary}.")
    return report


def sweep_changes(rows, theirs, place, today=None):
    """
    The writes --sweep makes (module docstring) and its report. `rows` are the
    database's customers, `theirs` the sweep file's customers by id string, and
    `place(row, seen)` gives (lat, lon, loc) for a changed address, or None to
    leave the pin; `today` dates a phone taken from the source site.
    Returns ({id: {column: value}}, report).
    """
    updates = {}
    report = {"recorded_first_time": 0, "differs_at_first_sweep": [], "filled_blank": [], "followed": [],
              "kept_ours": [], "blank_on_source_site": []}
    for r in sorted(rows, key=lambda r: r["id"]):
        seen = theirs.get(str(r["id"]))
        if r["id"] <= 0 or not seen:
            continue
        up, who, first = {}, {"id": r["id"], "name": r.get("name")}, False
        for f in SWEPT:
            now, last, ours = (seen.get(f) or "").strip(), r.get(f"jamaal_{f}"), r.get(f) or ""
            if f == "phone" and now and (not ours or (ours == last and now != last)):
                up.update({"jamaal_phone": now, "phone": now, "phone_source": "jamaal", "phone_checked": today})
                first = first or last is None
                report["followed"].append({**who, "field": f, "was": ours, "now": now})
                continue
            if last is None:   # blank is recorded too, so notes added there later are followed
                up[f"jamaal_{f}"], first = now, True
                if now and not ours:   # nothing of ours to keep: take the source site's
                    up[f] = now
                    if f == "address":
                        pin = place(r, seen)
                        if pin:
                            up["lat"], up["lon"], up["loc"] = pin
                    report["filled_blank"].append({**who, "field": f})
                elif now and ours != now:
                    report["differs_at_first_sweep"].append({**who, "field": f})
                continue
            if now == last:
                continue
            if not now:
                report["blank_on_source_site"].append({**who, "field": f})
                continue
            up[f"jamaal_{f}"] = now
            if ours == last:
                up[f] = now
                if f == "address":
                    pin = place(r, seen)
                    if pin:
                        up["lat"], up["lon"], up["loc"] = pin
                report["followed"].append({**who, "field": f, "was": ours, "now": now})
            elif ours != now:
                report["kept_ours"].append({**who, "field": f, "ours": ours, "source_site_was": last,
                                            "source_site_now": now})
        report["recorded_first_time"] += first
        if up:
            updates[r["id"]] = up
    return updates, report


def sweep_details(db, path=SWEEP_FILE):
    """--sweep: apply the sweep file (sweep_changes) and leave a sync_reports row."""
    from jamaal_customers import census_geocode, has_street, town_centres
    sweep = load_json(path)
    census, centres = requests.Session(), town_centres()

    def place(row, seen):
        if seen.get("lat") is not None:
            return seen["lat"], seen["lon"], "site"
        if has_street(seen["address"]):
            try:
                hit = census_geocode(census, seen["address"])
            except requests.RequestException:
                hit = None
            if hit:
                return hit[0], hit[1], "census"
        town = (row.get("city") or "").lower()
        return (*centres[town], "town") if town in centres else None

    rows = db.select("customers", "select=id,name,city,address,notes,phone,lat,lon,loc,"
                                  "jamaal_address,jamaal_notes,jamaal_phone")
    updates, report = sweep_changes(rows, sweep.get("customers", {}), place,
                                    datetime.now(VERMONT).date().isoformat())
    # A dry run never reaches db.update, whose dry-run line prints the values: this repo's
    # Actions logs are public, and these are addresses, notes and phones.
    if not getattr(db, "dry_run", False):
        for cid, values in updates.items():
            db.update("customers", f"id=eq.{cid}", values)
    report["read_at"] = sweep.get("read_at")
    count = lambda k, f: sum(1 for x in report[k] if x["field"] == f)
    summary = (f"{count('followed', 'address')} address(es), {count('followed', 'notes')} note(s) and "
               f"{count('followed', 'phone')} phone(s) followed the "
               f"source site; {count('filled_blank', 'address')} empty address(es) and "
               f"{count('filled_blank', 'notes')} empty note(s) filled; {len(report['kept_ours'])} kept ours; "
               f"{report['recorded_first_time']} recorded for the first time"
               + (f" [dry run: {len(updates)} customer(s) would change, nothing written]"
                  if getattr(db, "dry_run", False) else ""))
    db.insert("sync_reports", [{"kind": "sweep", "summary": summary, "report": report}])
    # Names and ids only: the notes carry door codes and the Actions log is not private.
    print(f"Sweep: {summary}.")
    for x in report["kept_ours"]:
        print(f"  kept ours: {x['name']} ({x['id']}) {x['field']}")
    return report


def site_edited_routes(db, now):
    """
    Route ids whose stops a person changed on the site since the last morning run
    (the latest 'routes' sync_reports row; with none, the last 24 hours). Read from
    activity_log, which logs only signed-in people's writes, never this script's.
    A stop moved between routes marks both.
    """
    runs = [r["ran_at"] for r in db.select("sync_reports", "select=ran_at&kind=eq.routes") if r.get("ran_at")]
    since = max((datetime.fromisoformat(t) for t in runs), default=None) or (now - timedelta(hours=24))
    stamp = since.astimezone(ZoneInfo("UTC")).strftime("%Y-%m-%dT%H:%M:%S.%fZ")
    edits = db.select("activity_log", f"select=old_row,new_row&table_name=eq.route_stops&changed_at=gte.{stamp}")
    ids = set()
    for e in edits:
        for row in (e.get("old_row"), e.get("new_row")):
            if row and row.get("route_id") is not None and int(row["route_id"]) > 0:
                ids.add(int(row["route_id"]))
    return ids


def jamaal_route_stops(snap):
    """Per source-site route id, its stops as [customer id, Must Get] pairs in its order."""
    return {r["route_id"]: [[s["customer_id"], bool(s.get("must_get"))] for s in r["stops"]
                            if s.get("customer_id") is not None]
            for r in snap.get("routes", [])}


def previous_holds(db):
    """
    Routes the last morning run kept, each with the source site's stops it saw then
    (None from a report written before 2026-12-14, which did not record them).
    """
    runs = [r for r in db.select("sync_reports", "select=ran_at,report&kind=eq.routes&order=ran_at.desc")
            if r.get("ran_at")]
    if not runs:
        return {}
    last = max(runs, key=lambda r: datetime.fromisoformat(r["ran_at"]))
    return {int(k["route_id"]): k.get("jamaal_stops") for k in (last.get("report") or {}).get("kept_site_edits", [])}


def release_ids(release, routes):
    """--release: route ids, names (any of a route's names, any case) or 'all', comma separated."""
    names = {}
    for r in routes:
        for n in [r["name"]] + list(r.get("other_names") or []):
            names[n.strip().lower()] = r["id"]
    out, unknown = set(), []
    for part in (release or "").split(","):
        part = part.strip()
        if not part:
            continue
        if part.lower() == "all":
            out |= {r["id"] for r in routes}
        elif part.lstrip("-").isdigit():
            out.add(int(part))
        elif part.lower() in names:
            out.add(names[part.lower()])
        else:
            unknown.append(part)
    if unknown:
        raise SyncError(f"--release names no route called {', '.join(unknown)}; routes left as they are")
    return out


def route_holds(edited, before, theirs, released=()):
    """
    Which routes stay as the site has them. edited: routes a person changed since the
    last run; before: previous_holds(); theirs: jamaal_route_stops() now. Returns
    ({route id: source-site stops it is held against}, {route id: why it was let go}).
    A route edited since the last run is kept, held against today's source-site stops.
    One kept earlier stays kept while the source site still has the stops it had then
    (from an old report that recorded none: today's). Released by hand beats both.
    """
    held, gone = {}, {}
    for rid in sorted(set(edited) | set(before)):
        now_stops = theirs.get(rid, [])
        was = before.get(rid)
        if rid in released:
            gone[rid] = "released by hand"
        elif rid in edited or was is None:
            held[rid] = now_stops
        elif was == now_stops:
            held[rid] = was
        else:
            gone[rid] = "the source site changed it"
    return held, gone


def mirror_routes(db, now=None, release=None):
    """
    --routes: the site's routes set to the source site's (module docstring).
    Writes the wanted stops first, then removes the rest, so a failure part
    way leaves extra stops rather than an emptied route.
    """
    snap = load_json(ROUTES_FILE)
    now = now or datetime.now(VERMONT)
    read_at = datetime.fromisoformat(snap.get("scraped_at") or "1970-01-01T00:00:00+00:00")
    if now - read_at > ROUTES_MAX_AGE:
        raise SyncError(f"{ROUTES_FILE} was read at {snap.get('scraped_at')}, over an hour ago: "
                        "run jamaal_routes.py first; routes left as they are")
    wanted = stop_rows(snap)
    if not wanted:
        raise SyncError(f"{ROUTES_FILE} has no assigned stops at all: likely a bad read; routes left as they are")
    # Routes a person edited on the site stay as the site has them until the source site
    # changes that route or a person releases it (route_holds).
    held, released = route_holds(site_edited_routes(db, now), previous_holds(db), jamaal_route_stops(snap),
                                 release_ids(release, route_rows(snap)))
    kept = set(held)
    # A customer taken over on the site: its new account takes the stop.
    replaced = replaced_map(db)
    wanted = take_over_stops(wanted, replaced)

    routes = route_rows(snap)
    db.upsert("routes", routes)
    jamaal_ids = {r["id"] for r in routes}
    customers = {r["id"]: r["name"] for r in db.select("customers", "select=id,name")}
    waiting = [s for s in wanted if s["customer_id"] not in customers]
    wanted = [s for s in wanted if s["customer_id"] in customers]
    before = [s for s in db.select("route_stops", "select=id,route_id,customer_id,position,must_get")
              if s["route_id"] in jamaal_ids]
    names = dict(customers)
    for r in snap.get("routes", []):
        for s in r["stops"]:
            names.setdefault(s.get("customer_id"), s["name"])
    differed = [r for r in route_differences(snap_taken_over(snap, replaced), before, names)
                if r["route_id"] not in kept]
    wanted = [s for s in wanted if s["route_id"] not in kept]
    waiting = [s for s in waiting if s["route_id"] not in kept]
    before = [s for s in before if s["route_id"] not in kept]
    keep = {(s["route_id"], s["customer_id"]) for s in wanted}
    stale = sorted(s["id"] for s in before if (s["route_id"], s["customer_id"]) not in keep)
    if wanted:
        db.upsert("route_stops", wanted, on_conflict="route_id,customer_id")
    if stale:
        db.delete("route_stops", "id", stale)

    on_routes = len({s["route_id"] for s in wanted})
    summary = (f"routes set to the source site's: {len(wanted)} stop(s) on {on_routes} route(s); "
               f"{len(differed)} route(s) had differed, {len(stale)} stop(s) removed")
    if waiting:
        summary += f"; {len(waiting)} stop(s) wait for the nightly to add their customer"
    route_names = {r["id"]: r["name"] for r in routes}
    kept_list = [{"route_id": rid, "route": route_names.get(rid, f"#{rid}"), "jamaal_stops": held[rid]}
                 for rid in sorted(kept)]
    if kept_list:
        summary += f"; {len(kept_list)} route(s) edited on the site kept: " + ", ".join(k["route"] for k in kept_list)
    released_list = [{"route_id": rid, "route": route_names.get(rid, f"#{rid}"), "why": why}
                     for rid, why in sorted(released.items())]
    if released_list:
        summary += (f"; {len(released_list)} route(s) edited on the site set to the source site's again: "
                    + ", ".join(f"{k['route']} ({k['why']})" for k in released_list))
    report = {"routes_read_at": snap.get("scraped_at"), "stops": len(wanted), "removed": len(stale),
              "kept_site_edits": kept_list, "released_site_edits": released_list,
              "differed_before": differed,
              "waiting": [{"id": s["customer_id"], "name": names.get(s["customer_id"], f"#{s['customer_id']}"),
                           "route_id": s["route_id"]} for s in waiting]}
    db.insert("sync_reports", [{"kind": "routes", "summary": summary, "report": report}])
    print(summary[0].upper() + summary[1:] + ".")
    for r in differed:
        print(f"  {r['route']}: {len(r['only_jamaal'])} added, {len(r['only_site'])} removed"
              + (", order reset" if r["order_differs"] else "")
              + (f", Must Get reset on {len(r['must_get_differs'])}" if r["must_get_differs"] else ""))
    for w in report["waiting"]:
        print(f"  waiting: {w['name']} ({w['id']}) on route {w['route_id']}")
    return report


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--seed", action="store_true", help="also copy the source site's routes into an empty route_stops")
    ap.add_argument("--dry-run", action="store_true", help="read the database, write nothing")
    ap.add_argument("--routes", action="store_true",
                    help="set the site's routes to the source site's Today's Routes, and nothing else")
    ap.add_argument("--release", default="",
                    help="--routes: routes kept as edited on the site to set to the source site's anyway "
                         "(ids or names, comma separated, or 'all')")
    ap.add_argument("--history", action="store_true", help="re-copy the source site's whole history, not just the last 90 days")
    ap.add_argument("--export-details", action="store_true",
                    help=f"write {DETAILS_FILE} and {LOCAL_NOTES} from the database, and nothing else")
    ap.add_argument("--sweep", action="store_true",
                    help=f"apply {SWEEP_FILE} (address and notes edits on the source site), and nothing else")
    ap.add_argument("--export-oil-left", action="store_true",
                    help=f"write {OIL_LEFT_FILE} from the database, and nothing else")
    ap.add_argument("--export-thefts", action="store_true",
                    help=f"write {THEFTS_FILE} (thefts marked on the site) from the database, and nothing else")
    ap.add_argument("--export-site-edits", action="store_true",
                    help=f"write {EDITS_FILE} (names, towns, capacities edited on the site), and nothing else")
    ap.add_argument("--export-collections", action="store_true",
                    help=f"replace the entries from --since on in {RAW_FILE} and {NON_PICKUP_FILE} "
                         "with the site's, and nothing else")
    ap.add_argument("--since", help="--export-collections: the first day taken from the site (YYYY-MM-DD)")
    ap.add_argument("--place-pins", action="store_true",
                    help="move the map pin of each address edited on the site, and nothing else")
    ap.add_argument("--statuses", action="store_true",
                    help="end the site statuses a later pickup has ended, and nothing else (the nightly since the cutover)")
    args = ap.parse_args()
    key = os.environ.get("SUPABASE_SERVICE_KEY", "").strip()
    if not key:
        print("SUPABASE_SERVICE_KEY is not set: nothing synced", file=sys.stderr)
        return 1
    try:
        db = Db(SUPABASE_URL, key, dry_run=args.dry_run)
        if args.export_details:
            export_details(db)
        elif args.export_oil_left:
            export_oil_left(db)
        elif args.export_thefts:
            export_thefts(db)
        elif args.export_site_edits:
            export_site_edits(db)
            export_endings(db)
        elif args.export_collections:
            export_collections(db, args.since)
        elif args.place_pins:
            place_pins(db)
        elif args.statuses:
            clear_lapsed_statuses(db)
        elif args.routes:
            mirror_routes(db, release=args.release)
        elif args.sweep:
            sweep_details(db)
        else:
            sync(db, seed=args.seed, history=args.history)
            try:
                clear_lapsed_statuses(db)
            except SyncError as exc:   # before db/schema.sql adds site_status
                print(f"Site statuses not checked: {exc}")
    except (SyncError, requests.RequestException) as exc:
        print(f"Sync failed: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
