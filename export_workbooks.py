#!/usr/bin/env python3
"""
The master Excel copies for Erin and Jim (Sarge, 2026-12-16): every record of
the business in three workbooks they can open without GitHub, plus a folder of
the customer photos. Run weekly (weekly_export.sh, Mondays), and whenever asked; drive_copy.py then
updates the Google Drive folder shared with them only.

    python3 export_workbooks.py                  # fresh copy of the private backup
    python3 export_workbooks.py --backup DIR     # an existing blackbear-backup checkout
    python3 export_workbooks.py --out DIR        # default ~/Downloads/BlackBear-data

Writes OUT/<date of the backup>/:
  Black Bear - Customers.xlsx    customers (active), inactive accounts, photos list
  Black Bear - Pickups.xlsx      every pickup (Jamaal's record), entries made on our
                                 site, Oil Left, thefts, yearly totals
  Black Bear - Schmutz.xlsx      monthly and yearly Schmutz by flow (Erin's sheet beside
                                 Jamaal's loads), every shop load and stillage run
  Photos/<id> <name>/...         every photo file

Reads the nightly backup in the PRIVATE repo burnssargent-eng/blackbear-backup
(supabase_backup.py), so it needs no database key, and the committed dashboard
files in this repo for towns, regions and how each account ended.

THE OUTPUT IS PRIVATE: addresses, phones, notes and door codes. It is never
written inside a git repository (the script refuses), never committed, and this
script prints counts only.

Left out on purpose (Sarge, 2026-12-16): routes, stops, trucks, drivers, tasks,
office phones, edits to pickups (collection_history), activity_log,
sync_reports, people (sign-in accounts), daily_notes and customer_contacts.
The Schmutz workbook's Barr Hill figures come from schmootz_data.json
(export_schmootz.py, from Erin's sheet): rerun that first to bring them up to date.
"""

import argparse
import collections
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from datetime import date, datetime
from zoneinfo import ZoneInfo

HERE = os.path.dirname(os.path.abspath(__file__))
BACKUP_REPO = "https://github.com/burnssargent-eng/blackbear-backup.git"
VERMONT = ZoneInfo("America/New_York")

# The 0-3 and 7 codes, as the site names them (ops-common.js codeText /
# sourceCodeText; CLAUDE.md "On the site the codes have names").
CLOSING_QTY, CLOSING_FROM = 7, "2024-05-01"       # oil_scraper.py's
JAMAAL_CODES = {0: "System entry (Jamaal)", 1: "DNC (did not collect)", 2: "Sign-up call",
                3: "Barrel delivery"}
SITE_CODES = {0: "Empty", 1: "Empty", 2: "Sign-up call", 3: "Barrel delivery"}

END_REASONS = {   # dashboard-utils.js END_REASON_LABELS / END_REASON_HELP
    "lost": ("Lost", "still in business and stopped using us"),
    "dropped": ("Dropped", "we closed the account"),
    "idle": ("Idle", "still ours, barrel out, but too little oil to collect"),
    "closed": ("Closed", "closed, and no customer of ours has the site"),
    "changed_hands": ("Changed hands", "a successor took the site and is our customer"),
    "moved": ("Moved", "moved somewhere we do not collect"),
    "continued": ("Continued", "duplicate account, or a partner leaving a shared barrel"),
    "non_recurring": ("One-off", "an event or one-off"),
    "other": ("Other", "see the note"),
    "unknown": ("Unclassified", "ended, reason not recorded"),
}
STATUS = {"inactive": "Inactive (marked on the site)", "closed_season": "Closed for the season",
          "open": "Open"}


# Shared barrels the projection builder does not list, because they ended
# (Sarge, 2026-12-16). Each is named as shared on the account ("split with
# Hotel VT", "25%") and its members were picked up on the same days. The
# builder's SHARED_CONTAINERS is the record for current shares; these only
# fill the workbook's "Shares a barrel with" column.
PAST_SHARES = [
    ({304: None, 305: None}, "Blue's share ended 2023"),
    ({342: "25%", 343: "75%"}, "2019-2020"),
    ({827: None, 828: "50%"}, "Parker House's share ended 2024"),
    ({159: "50%", 162: "50%", 1114: "20%"}, "Red Wagon's share 2022-2026"),
    ({1172: "50%", 1235: "25%", 1236: "25%"}, "2022-2024"),
    # analysis/ROADMAP.md, 2026-10-07: "Pingala's 100 is its whole barrel now that Volcano is gone".
    ({439: None, 1163: "50%"}, "Volcano's share ended 2026"),
]
# Named as a share ("50%") with no partner on record: Jim to say who.
SHARE_PARTNER_UNKNOWN = {307, 1203}


def barrel_shares(name_of):
    """customer id -> plain words for the 'Shares a barrel with' column."""
    sys.path.insert(0, os.path.join(HERE, "analysis"))
    from build_projection_table import SHARED_CONTAINERS
    out = collections.defaultdict(list)
    for g in SHARED_CONTAINERS:
        for cid in g.members:
            others = " + ".join(name_of(o) for o in g.members if o != cid)
            out[cid].append(f"{others} (one barrel: {g.note})")
    for members, note in PAST_SHARES:
        for cid in members:
            others = " + ".join(name_of(o) for o in members if o != cid)
            out[cid].append(f"{others} (in the past: {note})")
    for cid in SHARE_PARTNER_UNKNOWN:
        out[cid].append("Shared (named as a share; partner not recorded)")
    return {cid: "; ".join(v) for cid, v in out.items()}


# Jamaal accounts used as to-do items, not customers ("BBB- Load cones",
# "PUT EXTENDO ON TRUCK"; Sarge, 2026-12-16): a name starting BBB, ^ or
# "PUT ", or a 1-gallon "barrel" that never had a real pickup, plus these ids.
TASK_NAME = re.compile(r"^\s*(BBB|\^|PUT )", re.I)
TASK_ACCOUNT_IDS = {1521, 1522}   # Jake Audet-Dumpster Move, MontPoop


class ExportError(Exception):
    pass


# ---------------------------------------------------------------- reading

def load_backup(backup_dir):
    tables = {}
    for name in os.listdir(os.path.join(backup_dir, "tables")):
        if name.endswith(".json"):
            with open(os.path.join(backup_dir, "tables", name), encoding="utf-8") as fh:
                tables[name[:-5]] = json.load(fh)
    for need in ("customers", "collections"):
        if not tables.get(need):
            raise ExportError(f"the backup has no {need}: nothing written")
    with open(os.path.join(backup_dir, "counts.json"), encoding="utf-8") as fh:
        backed_up_at = json.load(fh)["backed_up_at"]
    return tables, backed_up_at


def load_repo_json(name):
    with open(os.path.join(HERE, name), encoding="utf-8") as fh:
        return json.load(fh)


def to_vermont(ts):
    """A database timestamp as a plain Vermont date-time for Excel."""
    if not ts:
        return None
    return datetime.fromisoformat(ts.replace("Z", "+00:00")).astimezone(VERMONT).replace(
        tzinfo=None, microsecond=0)


def to_date(s):
    return date.fromisoformat(s[:10]) if s else None


# ---------------------------------------------------------------- shaping

class Book:
    """The lookups every sheet shares: names, towns, regions, people, routes."""

    def __init__(self, t):
        self.t = t
        self.cust = {c["id"]: c for c in t["customers"]}
        roster = {r["customer_id"]: r for r in load_repo_json("oil_collections.json")["customers"]}
        self.roster = roster
        data = load_repo_json("oil_data.json")
        self.other_region = data["other_region"]
        self.regions = collections.defaultdict(list)
        for region in data["region_names"]:
            for cid in data["region_customers"].get(region, []):
                self.regions[cid].append(region)
        hist = load_repo_json("customer_history.json")
        self.last_era = {}
        for e in hist["eras"]:
            if e["ended"]:
                prev = self.last_era.get(e["customer_id"])
                if prev is None or e["era"] > prev["era"]:
                    self.last_era[e["customer_id"]] = e
        self.people = {p["user_id"]: p["name"] for p in t.get("people", [])}
        self.routes = {r["id"]: (r.get("site_name") or r["name"]) for r in t.get("routes", [])}
        self.shares = barrel_shares(self.name)

    def name(self, cid):
        c = self.cust.get(cid) or {}
        return (c.get("site_name") or c.get("name") or self.roster.get(cid, {}).get("name")
                or "(no name on Jamaal)")

    def town(self, cid):
        c = self.cust.get(cid, {})
        return c.get("site_town") or self.roster.get(cid, {}).get("town") or c.get("city") or ""

    def who(self, uid):
        return self.people.get(uid, "") if uid else ""

    def route(self, rid):
        return self.routes.get(rid, f"Route {rid}") if rid is not None else ""

    def is_task(self, c, stats):
        if c["id"] in TASK_ACCOUNT_IDS or TASK_NAME.match(c.get("name") or ""):
            return True
        return (c.get("capacity") or 0) <= 1 and c.get("capacity") is not None and not stats.get(c["id"])

    def is_inactive(self, c):
        return not c["active"] or c.get("site_status") == "inactive"


def is_code(gallons, day, source):
    if gallons is None:
        return False
    if gallons <= 3:
        return True
    if gallons == CLOSING_QTY:
        return source == "site" or day >= CLOSING_FROM
    return False


def entry_words(row):
    g, day, src = row["gallons"], row["picked_on"], row["source"]
    if row.get("theft"):
        return "Theft"
    if not is_code(g, day, src):
        return "Pickup"
    if g == CLOSING_QTY:
        return "Closing"
    if src == "site" and g == 3 and row.get("extra"):
        return f"Barrel {'swap' if row.get('swap') else 'drop'} (beside the day's entry)"
    return (JAMAAL_CODES if src == "jamaal" else SITE_CODES)[g]


def pickup_stats(b):
    """Per customer, from Jamaal's record: first/last pickup, count, gallons, by year."""
    stats = collections.defaultdict(lambda: {"first": None, "last": None, "n": 0, "gal": 0,
                                             "years": collections.Counter()})
    for r in b.t["collections"]:
        if r["source"] != "jamaal" or is_code(r["gallons"], r["picked_on"], "jamaal"):
            continue
        s = stats[r["customer_id"]]
        d = r["picked_on"]
        s["first"] = d if s["first"] is None or d < s["first"] else s["first"]
        s["last"] = d if s["last"] is None or d > s["last"] else s["last"]
        s["n"] += 1
        s["gal"] += r["gallons"] or 0
        s["years"][int(d[:4])] += r["gallons"] or 0
    return stats


def customer_rows(b, stats, inactive):
    cols = ["Customer ID", "Name", "Town", "Region", "Address", "Phone", "Notes (incl. door codes)",
            "Barrel capacity (gal)", "Usual days between pickups", "Status on our site",
            "Status since", "Season", "Shares a barrel with", "Taken over by",
            "First pickup", "Last pickup", "Pickups", "Total gallons", "Name on Jamaal"]
    if inactive:
        cols += ["How it ended", "What that means", "Ending note"]
    rows = []
    for c in sorted(b.t["customers"], key=lambda c: b.name(c["id"]).lower()):
        if b.is_inactive(c) != inactive or b.is_task(c, stats):
            continue
        cid, s = c["id"], stats.get(c["id"], {})
        name = b.name(cid)
        status = STATUS.get(c.get("site_status"), "")
        if not status and not c["active"]:
            status = "Off Jamaal's assign list"
        row = [cid, name, b.town(cid), ("; ".join(b.regions[cid]) if b.regions.get(cid)
                                         else f"{b.other_region} (no region)" if cid in b.roster else ""),
               c.get("address") or "", c.get("phone") or "", c.get("notes") or "",
               c.get("site_capacity") or c.get("capacity"), c.get("periodicity_days"),
               status, to_date(c.get("site_status_since")), c.get("site_season") or "",
               b.shares.get(cid) or (b.name(c["shared_with"]) if c.get("shared_with") else ""),
               b.name(c["replaced_by"]) if c.get("replaced_by") else "",
               to_date(s.get("first")), to_date(s.get("last")), s.get("n", 0), s.get("gal", 0),
               c["name"] if c["name"] != name else ""]
        if inactive:
            era = b.last_era.get(cid)
            reason = (era or {}).get("end_reason") or c.get("end_reason") or "unknown"
            label, help_ = END_REASONS.get(reason, (reason, ""))
            note = (era or {}).get("note") or c.get("end_note") or ""
            row += [label, help_, note]
        rows.append(row)
    return cols, rows


def photo_files(b, backup_dir):
    """(sheet row, source path, path in the Photos folder) per photo."""
    out, seen = [], collections.Counter()
    for p in sorted(b.t.get("photos", []), key=lambda p: (p["customer_id"] or 0, p.get("taken_at") or p["uploaded_at"])):
        cid = p["customer_id"]
        folder = safe(f"{cid} {b.name(cid)}")
        when = to_vermont(p.get("taken_at") or p["uploaded_at"])
        stem = when.strftime("%Y-%m-%d")
        seen[(folder, stem)] += 1
        ext = os.path.splitext(p["storage_path"])[1] or ".jpg"
        rel = os.path.join("Photos", folder, f"{stem}{'' if seen[(folder, stem)] == 1 else '-' + str(seen[(folder, stem)])}{ext}")
        src = os.path.join(backup_dir, "photos", p["storage_path"])
        row = [cid, b.name(cid), b.town(cid), when, p.get("caption") or "",
               "Removed on the site (kept here)" if p.get("removed_at") else "",
               "Copied from Jamaal" if p.get("jamaal_file") else b.who(p.get("uploaded_by")),
               rel if os.path.exists(src) else "(file missing from the backup)"]
        out.append((row, src, rel))
    return out


def safe(s):
    return re.sub(r'[\\/:*?"<>|]+', "-", s).strip()[:80]


# ---------------------------------------------------------------- writing

def write_book(path, readme, sheets):
    """sheets: [(title, columns, rows)]. A Read me sheet first."""
    from openpyxl import Workbook
    from openpyxl.styles import Alignment, Font, PatternFill
    from openpyxl.utils import get_column_letter

    wb = Workbook()
    ws = wb.active
    ws.title = "Read me"
    ws.column_dimensions["A"].width = 110
    for i, line in enumerate(readme, 1):
        cell = ws.cell(row=i, column=1, value=line)
        cell.alignment = Alignment(wrap_text=True, vertical="top")
        if i == 1:
            cell.font = Font(bold=True, size=14)
        elif line and not line.startswith(" ") and line.endswith(":"):
            cell.font = Font(bold=True)
    head_fill = PatternFill("solid", fgColor="DDE8D5")
    for title, cols, rows in sheets:
        ws = wb.create_sheet(title)
        ws.append(cols)
        for r in rows:
            ws.append(r)
        for j, col in enumerate(cols, 1):
            c = ws.cell(row=1, column=j)
            c.font = Font(bold=True)
            c.fill = head_fill
            c.alignment = Alignment(wrap_text=True, vertical="top")
            sample = [len(str(r[j - 1])) for r in rows[:300] if r[j - 1] is not None]
            width = min(max([len(col) * 0.8, 9] + sample), 60)
            ws.column_dimensions[get_column_letter(j)].width = width + 2
            fmt = None
            first = next((r[j - 1] for r in rows if r[j - 1] is not None), None)
            if isinstance(first, datetime):
                fmt = "yyyy-mm-dd hh:mm"
            elif isinstance(first, date):
                fmt = "yyyy-mm-dd"
            elif isinstance(first, int) and "ID" not in col and abs(first) >= 1000:
                fmt = "#,##0"
            if fmt:
                for (cell,) in ws.iter_rows(min_row=2, min_col=j, max_col=j):
                    cell.number_format = fmt
        ws.freeze_panes = "A2"
        if rows:
            ws.auto_filter.ref = ws.dimensions
    tmp = path + ".tmp.xlsx"
    wb.save(tmp)
    os.replace(tmp, path)


def readme(title, as_of, lines):
    return [title, f"Data as of {as_of:%A %d %B %Y, %H:%M} (Vermont time).", ""] + lines + [
        "", "Every tab can be sorted and filtered: click the arrow in a heading.",
        "Customer ID is the account number on Jamaal and on our site; it is the same customer in every workbook.",
        "PRIVATE: addresses, phone numbers and door codes. Keep this file in the shared folder only."]


def build(backup_dir, out_root):
    t, backed_up_at = load_backup(backup_dir)
    as_of = to_vermont(backed_up_at)
    out = os.path.join(out_root, as_of.strftime("%Y-%m-%d"))
    b = Book(t)
    stats = pickup_stats(b)
    os.makedirs(out, exist_ok=True)

    # ---- Customers
    cols, active = customer_rows(b, stats, inactive=False)
    icols, inactive = customer_rows(b, stats, inactive=True)
    entries = collections.defaultdict(list)
    for r in t["collections"]:
        entries[r["customer_id"]].append(r["picked_on"])
    task_rows = [[c["id"], c.get("name") or "", "Yes" if c["active"] else "No", len(entries[c["id"]]),
                  to_date(max(entries[c["id"]])) if entries[c["id"]] else None, c.get("notes") or ""]
                 for c in sorted(t["customers"], key=lambda c: (c.get("name") or "").lower())
                 if b.is_task(c, stats)]
    photos = photo_files(b, backup_dir)
    pcols = ["Customer ID", "Customer", "Town", "Taken", "Caption", "Removed?", "Added by", "File"]
    write_book(os.path.join(out, "Black Bear - Customers.xlsx"), readme("Black Bear - Customers", as_of, [
        "Tabs:",
        f"  Customers: the {len(active)} active accounts, one row each: address, phone, notes, barrel, pickup history in brief.",
        f"  Inactive: the {len(inactive)} accounts that are off Jamaal's assign list or marked Inactive on our site, with how each ended.",
        f"  Task accounts: the {len(task_rows)} Jamaal accounts used as to-do items, not customers (BBB- Load cones, PUT EXTENDO ON TRUCK, ...).",
        f"  Photos: the {len(photos)} customer photos. The File column is where each one sits in the Photos folder next to this workbook.",
        "",
        "Notes:",
        "  Town and name are the corrected ones from our site where someone fixed them; 'Name on Jamaal' shows the old name when it differs.",
        "  Region is the dashboard's region (a customer can be in more than one: the ski and summer groups overlap the map regions).",
        "  First/last pickup, Pickups and Total gallons count real pickups only (no Empty, DNC or other codes), from Jamaal's record.",
        "  Usual days between pickups is Jamaal's Periodicity figure.",
    ]), [("Customers", cols, active), ("Inactive", icols, inactive),
         ("Task accounts", ["Account ID", "Name", "On Jamaal's assign list", "Entries", "Last entry", "Notes"],
          task_rows),
         ("Photos", pcols, [p[0] for p in photos])])

    # ---- Pickups
    jam = [r for r in t["collections"] if r["source"] == "jamaal"]
    site = [r for r in t["collections"] if r["source"] == "site"]
    key = lambda r: (r["picked_on"], b.name(r["customer_id"]).lower())
    jam_rows = [[to_date(r["picked_on"]), int(r["picked_on"][:4]), r["customer_id"], b.name(r["customer_id"]),
                 b.town(r["customer_id"]),
                 None if is_code(r["gallons"], r["picked_on"], "jamaal") else r["gallons"], entry_words(r)]
                for r in sorted(jam, key=key, reverse=True)]
    site_rows = [[to_date(r["picked_on"]), r["customer_id"], b.name(r["customer_id"]), b.town(r["customer_id"]),
                  None if is_code(r["gallons"], r["picked_on"], "site") and not r.get("theft") else r["gallons"],
                  entry_words(r), r.get("theft_note") or "", b.route(r.get("route_id")),
                  b.who(r.get("entered_by")), to_vermont(r.get("entered_at"))]
                 for r in sorted(site, key=key, reverse=True)]
    left_rows = [[to_date(r["checked_on"]), r["customer_id"], b.name(r["customer_id"]), b.town(r["customer_id"]),
                  r.get("gallons_left"), "Yes" if r.get("tallow") else "", "Yes" if r.get("ice_food") else "",
                  b.who(r.get("entered_by"))]
                 for r in sorted(t.get("oil_left", []), key=lambda r: r["checked_on"], reverse=True)]
    theft_rows = [[to_date(r["picked_on"]), r["customer_id"], b.name(r["customer_id"]), b.town(r["customer_id"]),
                   r["gallons"], r.get("theft_note") or "", b.who(r.get("entered_by"))]
                  for r in sorted(site, key=key, reverse=True) if r.get("theft")]
    years = sorted({y for s in stats.values() for y in s["years"]})
    year_rows = []
    for cid, s in sorted(stats.items(), key=lambda kv: -kv[1]["gal"]):
        year_rows.append([cid, b.name(cid), b.town(cid), "Inactive" if b.is_inactive(b.cust.get(cid, {"active": False}))
                          else "Active"] + [s["years"].get(y) or None for y in years] + [s["gal"]])
    year_rows.append(["", "ALL CUSTOMERS", "", ""] + [sum(s["years"].get(y, 0) for s in stats.values()) for y in years]
                     + [sum(s["gal"] for s in stats.values())])
    write_book(os.path.join(out, "Black Bear - Pickups.xlsx"), readme("Black Bear - Pickups", as_of, [
        "Tabs:",
        f"  Pickups: every entry on Jamaal since {min(r['picked_on'] for r in jam)[:4]} ({len(jam_rows):,} rows, newest first). This is the complete record.",
        f"  Entered on our site: the {len(site_rows)} entries drivers made on the new site (since {min(r['picked_on'] for r in site) if site else '-'}).",
        "  Oil Left: gallons a driver saw left in a barrel and did not take; Tallow and Ice/Food are tags on the visit.",
        "  Thefts: visits where oil had been stolen, marked on our site (also listed in Entered on our site).",
        "  Yearly totals: gallons per customer per calendar year, from the Pickups tab, biggest customer first; the last row adds them up.",
        "",
        "IMPORTANT: the Pickups tab and the Entered on our site tab record THE SAME PICKUPS twice while both systems run.",
        "  Never add the two together. Use Pickups for totals until the switch away from Jamaal is finished.",
        "",
        "What the Entry column means:",
        "  Pickup: oil collected; Gallons is the amount.",
        "  DNC (did not collect): Jamaal's 1. The driver stopped but did not pump (anything from empty to about a quarter full).",
        "  Empty: a 1 entered on our site: the barrel was empty.",
        "  Sign-up call: the day a new customer was entered (Jamaal's 2). Barrel delivery: a barrel was dropped off (3).",
        "  Closing: the last entry made when an account closes (Jamaal's 7, from May 2024).",
        "  System entry (Jamaal): a 0 that Jamaal writes by itself; no person entered it.",
        "  Theft: a visit where oil had been stolen; Gallons is what was still collected.",
        "  Codes have no gallons and are left out of every total.",
    ]), [("Pickups", ["Date", "Year", "Customer ID", "Customer", "Town", "Gallons", "Entry"], jam_rows),
         ("Entered on our site", ["Date", "Customer ID", "Customer", "Town", "Gallons", "Entry", "Theft note",
                                  "Route", "Entered by", "Entered at"], site_rows),
         ("Oil Left", ["Date", "Customer ID", "Customer", "Town", "Gallons left", "Tallow", "Ice/Food",
                       "Entered by"], left_rows),
         ("Thefts", ["Date", "Customer ID", "Customer", "Town", "Gallons collected", "Theft note",
                     "Entered by"], theft_rows),
         ("Yearly totals", ["Customer ID", "Customer", "Town", "Now"] + [str(y) for y in years] + ["All years"],
          year_rows)])

    # ---- Schmutz
    sm, sm_count = schmutz_rows(t)

    # ---- Photos
    copied = 0
    for _, src, rel in photos:
        if os.path.exists(src):
            dest = os.path.join(out, rel)
            os.makedirs(os.path.dirname(dest), exist_ok=True)
            shutil.copy2(src, dest)
            copied += 1

    write_book(os.path.join(out, "Black Bear - Schmutz.xlsx"), readme("Black Bear - Schmutz", as_of, [
        "Schmutz is oil moved between sites (to Gebbie Farm, to Montpelier). It is NOT oil collected from customers:",
        "  never add it to the pickup totals.",
        "",
        "Tabs:",
        "  Monthly totals: gallons per month for each flow, as on the dashboard's Schmutz page, plus a Combined column.",
        "  Yearly totals: the same by calendar year.",
        f"  Shop loads: every Schmutz load from the Black Bear shop to Gebbie Farm entered on Jamaal ({sm_count['loads']}).",
        f"  Stillage runs: every stillage run entered on Jamaal, by truck ({sm_count['stillage']}). Jamaal records no gallons for these.",
        "",
        "Where each number comes from:",
        f"  Barr Hill to Gebbie and Barr Hill to Montpelier: Erin's Schmootz spreadsheet, as last loaded on {sm_count['sheet_as_of']}.",
        "    Months after that are blank until the spreadsheet is loaded again.",
        "  Shop to Gebbie: Jamaal's Outgoing loads (the Shop loads tab), added up by month. This is the record.",
        "    Erin's spreadsheet also has a Shop to Gebbie figure; it is shown beside it for comparison and is NOT in Combined.",
        "    Some months differ between the two.",
        "  Combined = Barr Hill to Gebbie + Shop to Gebbie (Jamaal) + Barr Hill to Montpelier.",
    ]), sm)

    print(f"Wrote {out}")
    print(f"  Customers: {len(active)} active, {len(inactive)} inactive, {len(task_rows)} task accounts, {len(photos)} photos ({copied} files)")
    print(f"  Pickups: {len(jam_rows):,} Jamaal, {len(site_rows)} our site, {len(left_rows)} Oil Left, "
          f"{len(theft_rows)} thefts")
    print(f"  Schmutz: {sm_count['months']} months, {sm_count['loads']} shop loads, {sm_count['stillage']} stillage runs")
    return out


def schmutz_rows(t):
    """The Schmutz workbook's sheets: Erin's monthly blocks (schmootz_data.json) beside Jamaal's loads."""
    sheet = load_repo_json("schmootz_data.json")
    blocks = {bl["key"]: {m["month"]: m["gallons"] for m in bl["monthly"]} for bl in sheet["blocks"]}
    out = t.get("outgoing", [])
    loads = sorted((r for r in out if r["kind"] == "schmutz"), key=lambda r: r["day"], reverse=True)
    stillage = sorted((r for r in out if r["kind"] == "stillage"), key=lambda r: r["day"], reverse=True)
    jam = collections.Counter()
    for r in loads:
        jam[r["day"][:7]] += r["gallons"] or 0
    bh_g, shop_s, bh_m = (blocks.get(k, {}) for k in ("barr_hill_to_gebbie", "bbb_shop_to_gebbie",
                                                       "barr_hill_to_montpelier"))
    months = sorted(set(jam) | set(bh_g) | set(shop_s) | set(bh_m))
    cols = ["Month", "Year", "Barr Hill to Gebbie (Erin)", "Shop to Gebbie (Jamaal)",
            "Shop to Gebbie (Erin, for comparison)", "Barr Hill to Montpelier (Erin)", "Combined"]
    monthly, yearly = [], collections.defaultdict(lambda: [0, 0, 0, 0, 0])
    for m in months:
        vals = [bh_g.get(m), jam.get(m), shop_s.get(m), bh_m.get(m)]
        comb = sum(v or 0 for i, v in enumerate(vals) if i != 2)
        monthly.append([date(int(m[:4]), int(m[5:7]), 1).strftime("%Y-%m %B"), int(m[:4])] + vals + [comb])
        y = yearly[int(m[:4])]
        for i, v in enumerate(vals + [comb]):
            y[i] += v or 0
    yearly_rows = [[y] + [v or None for v in vs] for y, vs in sorted(yearly.items())]
    load_rows = [[to_date(r["day"]), int(r["day"][:4]), r["gallons"], "Jamaal" if r["source"] == "jamaal" else "Our site"]
                 for r in loads]
    still_rows = [[to_date(r["day"]), int(r["day"][:4]), r.get("truck") or "",
                   "Jamaal" if r["source"] == "jamaal" else "Our site"] for r in stillage]
    sheets = [("Monthly totals", cols, list(reversed(monthly))),
              ("Yearly totals", ["Year"] + cols[2:], yearly_rows),
              ("Shop loads", ["Date", "Year", "Gallons", "Entered on"], load_rows),
              ("Stillage runs", ["Date", "Year", "Truck", "Entered on"], still_rows)]
    counts = {"months": len(months), "loads": len(load_rows), "stillage": len(still_rows),
              "sheet_as_of": sheet["generated_at"][:10]}
    return sheets, counts


def inside_git_repo(path):
    probe = path
    while not os.path.isdir(probe):
        probe = os.path.dirname(probe)
    res = subprocess.run(["git", "-C", probe, "rev-parse", "--is-inside-work-tree"],
                         capture_output=True, text=True)
    return res.returncode == 0 and res.stdout.strip() == "true"


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--backup", help="a blackbear-backup checkout (default: a fresh copy, deleted after)")
    ap.add_argument("--out", default=os.path.expanduser("~/Downloads/BlackBear-data"))
    args = ap.parse_args(argv)
    out_root = os.path.abspath(os.path.expanduser(args.out))
    if inside_git_repo(out_root):
        print(f"Refusing: {out_root} is inside a git repository, and the workbooks hold addresses "
              "and phones. Pick a folder outside every repo.", file=sys.stderr)
        return 2
    tmp = None
    try:
        backup = args.backup
        if not backup:
            tmp = tempfile.mkdtemp(prefix="bb-export-")
            backup = os.path.join(tmp, "backup")
            res = subprocess.run(["git", "clone", "-q", "--depth", "1", BACKUP_REPO, backup],
                                 capture_output=True, text=True)
            if res.returncode:
                print("Could not copy the private backup repo (are you signed in to GitHub? `gh auth status`).",
                      file=sys.stderr)
                return 1
        build(backup, out_root)
    except ExportError as exc:
        print(f"Export failed: {exc}", file=sys.stderr)
        return 1
    finally:
        if tmp:
            shutil.rmtree(tmp, ignore_errors=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
