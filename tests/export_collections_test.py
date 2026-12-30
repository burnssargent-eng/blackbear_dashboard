#!/usr/bin/env python3
"""
--export-collections (supabase_sync.py), on made-up rows, no network. Run from
the repo root:

    python3 tests/export_collections_test.py

The site's pickups and 0-3 codes replace the scrape's from --since on; rows
before it are kept as they were; a pickup goes to the raw file and a code to
the non-pickups file, as the scraper splits them; each customer keeps its
block, newest first; and the export refuses, writing nothing, when the
database returns under 90% of the pickups in the file's last 90 days.
"""

import csv
import os
import re
import sys
import tempfile

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
os.chdir(os.path.join(os.path.dirname(__file__), ".."))

import oil_scraper  # noqa: E402
import supabase_sync as ss  # noqa: E402

fails = 0


def ok(cond, msg):
    global fails
    print(("  ok   " if cond else "  FAIL ") + msg)
    if not cond:
        fails += 1


def raw(cid, day, gal, name="Diner", city="Stowe", active="True"):
    return {"customer_id": str(cid), "name": name, "city": city, "county": "Lamoille", "date": day,
            "year": day[:4], "month": day[:7], "gallons": str(gal), "is_active": active, "geo_town": city}


def site(cid, day, gal):
    return {"customer_id": cid, "picked_on": day, "gallons": gal}


SINCE = "2026-10-26"
RAW = [raw(1, "2026-11-02", 50), raw(1, "2026-10-10", 40), raw(1, "2026-09-01", 30),
       raw(2, "2026-10-27", 80, name="Pub", city="Barre City"), raw(2, "2026-08-01", 60, name="Pub", city="Barre City"),
       raw(3, "2026-10-30", 20, name="Cafe")]          # 3: only window rows
CODES = [{"customer_id": "1", "date": "2026-09-15", "qty": "1"},
         {"customer_id": "9", "date": "2026-10-28", "qty": "0"}]   # a source-site auto 0 in the window
SITE = [site(1, "2026-11-02", 50), site(1, "2026-11-10", 1), site(2, "2026-10-27", 85),
        site(3, "2026-10-30", 20), site(4, "2026-11-05", 70), site(2, "2026-11-11", 3)]
CUSTOMERS = [{"id": 1, "name": "Diner", "city": "Burlington", "active": True},
             {"id": 2, "name": "Pub (renamed)", "city": "Barre", "active": False},
             {"id": 4, "name": "New Bakery", "city": "Montpelier", "active": True}]

print("The scraper's rules")
ok(ss.EMPTY_QTYS == set(oil_scraper.EMPTY_QTYS), "EMPTY_QTYS matches oil_scraper.py")
ok((ss.CLOSING_QTY, ss.CLOSING_FROM) == (oil_scraper.CLOSING_QTY, oil_scraper.CLOSING_FROM),
   "the closing 7 and its start day match oil_scraper.py")
ok(ss.RAW_FIELDS == ["customer_id", "name", "city", "county", "date", "year", "month", "gallons",
                     "is_active", "geo_town"], "raw columns as the scraper writes them")
ok(ss.NON_PICKUP_FIELDS == oil_scraper.NON_PICKUP_FIELDS, "non-pickup columns match oil_scraper.py")

out, codes, window = ss.site_collection_files(SITE, CUSTOMERS, RAW, CODES, SINCE)
key = lambda r: (r["customer_id"], r["date"], r["gallons"])

print("Rows")
ok([key(r) for r in out] == [("1", "2026-11-02", "50"), ("1", "2026-10-10", "40"), ("1", "2026-09-01", "30"),
                             ("2", "2026-10-27", "85"), ("2", "2026-08-01", "60"),
                             ("3", "2026-10-30", "20"), ("4", "2026-11-05", "70")],
   "window replaced by the site's, history kept, blocks in file order, new customer last")
ok(all(r["gallons"] not in ("0", "1", "2", "3") for r in out), "no 0-3 code in the raw file")
ok([(r["customer_id"], r["date"], r["qty"]) for r in codes]
   == [("1", "2026-09-15", "1"), ("1", "2026-11-10", "1"), ("2", "2026-11-11", "3")],
   "codes: history kept, the window's auto 0 gone, the site's codes in, sorted")
ok(window == {"file_pickups": 3, "file_codes": 1, "site_pickups": 4, "site_codes": 2}, f"window counts {window}")

print("Customer fields")
pub = [r for r in out if r["customer_id"] == "2"]
ok(all(r["name"] == "Pub (renamed)" and r["is_active"] == "False" for r in pub),
   "name and is_active follow the database on every row, old ones too")
ok(all(r["city"] == "Barre City" for r in pub), "a new row takes the customer's newest city, not the database's")
cafe = [r for r in out if r["customer_id"] == "3"][0]
ok(cafe["name"] == "Cafe" and cafe["is_active"] == "True", "a customer the database lacks keeps the file's")
new = [r for r in out if r["customer_id"] == "4"][0]
ok(new["name"] == "New Bakery" and new["city"] == "Montpelier" and new["is_active"] == "True",
   "a customer new to the file takes the database's name, city and status")
ok([r["date"] for r in out if r["customer_id"] == "1"] == ["2026-11-02", "2026-10-10", "2026-09-01"],
   "newest first within a customer")

print("Idempotent")
out2, codes2, _ = ss.site_collection_files(SITE, CUSTOMERS, out, codes, SINCE)
ok(out2 == out and codes2 == codes, "a second export over its own output changes nothing")

print("Closing 7")
out7, codes7, _ = ss.site_collection_files([site(1, "2026-11-12", 7), site(1, "2026-11-12", 15)], CUSTOMERS, RAW, CODES, SINCE)
ok(("1", "2026-11-12", "15") in [key(r) for r in out7] and ("1", "2026-11-12", "7") not in [key(r) for r in out7],
   "a site 7 is not a pickup; the 15 beside it is")
ok(("1", "2026-11-12", "7") in [(r["customer_id"], r["date"], r["qty"]) for r in codes7], "the 7 goes to the codes")


class FakeDb:
    def __init__(self, collections):
        self.collections = collections

    def select(self, table, query="select=*"):
        return self.collections if table == "collections" else CUSTOMERS


def write(path, fields, rows, term):
    with open(path, "w", newline="") as fh:
        w = csv.DictWriter(fh, fieldnames=fields, lineterminator=term)
        w.writeheader()
        w.writerows(rows)


print("Files and the guard")
with tempfile.TemporaryDirectory() as tmp:
    rf, cf = os.path.join(tmp, "raw.csv"), os.path.join(tmp, "codes.csv")
    write(rf, ss.RAW_FIELDS, RAW, "\n")
    write(cf, ss.NON_PICKUP_FIELDS, CODES, "\r\n")
    before = (open(rf, "rb").read(), open(cf, "rb").read())
    for label, rows in (("an empty read", []), ("a partial read", SITE[:1])):
        try:
            ss.export_collections(FakeDb(rows), SINCE, rf, cf)
            ok(False, f"{label} refused")
        except ss.SyncError:
            ok((open(rf, "rb").read(), open(cf, "rb").read()) == before, f"{label} refused, files untouched")
    # 10 pickups on file, 8 in the database: refused, unless the nightly's box is ticked; never under half.
    rf2, cf2 = os.path.join(tmp, "raw2.csv"), os.path.join(tmp, "codes2.csv")
    ten = [raw(1, f"2026-11-{d:02d}", 50) for d in range(1, 11)]
    for n, allow, passes in ((8, "", False), (9, "", True), (8, "true", True), (4, "true", False)):
        write(rf2, ss.RAW_FIELDS, ten, "\n")
        write(cf2, ss.NON_PICKUP_FIELDS, [], "\r\n")
        os.environ["ALLOW_SHRINK"] = allow
        try:
            ss.export_collections(FakeDb([site(1, f"2026-11-{d:02d}", 50) for d in range(1, n + 1)]), SINCE, rf2, cf2)
            got = True
        except ss.SyncError:
            got = False
        ok(got == passes, f"{n} of 10 pickups{' with fewer allowed' if allow else ''}: {'written' if passes else 'refused'}")
    os.environ.pop("ALLOW_SHRINK")
    for bad in (None, "26/10/2026"):
        try:
            ss.export_collections(FakeDb(SITE), bad, rf, cf)
            ok(False, f"--since {bad!r} refused")
        except ss.SyncError:
            ok(True, f"--since {bad!r} refused")
    ss.export_collections(FakeDb(SITE), SINCE, rf, cf)
    ok(ss.read_csv_rows(rf) == out, "written raw file reads back as the rows")
    ok(open(cf, "rb").read().startswith(b"customer_id,date,qty\r\n"), "codes file keeps the scraper's \\r\\n")
    ok(b"\r" not in open(rf, "rb").read(), "raw file keeps pandas' \\n")
    # A phone with a wrong clock: a pickup dated ahead is left out, the rest are written.
    ss.export_collections(FakeDb(SITE + [site(1, "2099-03-28", 60)]), SINCE, rf, cf)
    ok(ss.read_csv_rows(rf) == out, "a pickup dated after today is left out")

# The daytime rebuild takes the site's pickups from the same day as the nightly.
_since = [re.search(r'CUTOVER_SINCE: "([\d-]+)"', open(f".github/workflows/{w}.yml").read()).group(1)
          for w in ("nightly-update", "rebuild-edits")]
ok(_since[0] == _since[1], f"both workflows export from the same day: {_since}")
ok('git commit -m "Nightly oil data update"' in open(".github/workflows/nightly-update.yml").read()
   and "--grep=^Nightly oil data update$" in open("analysis/live_test.py").read(),
   "the live test finds the nightly by its commit subject")

# A customer page that fails to load keeps its committed pickups (oil_scraper.keep_failed_pickups).
import pandas as pd  # noqa: E402
with tempfile.TemporaryDirectory() as tmp:
    raw = os.path.join(tmp, "raw.csv")
    with open(raw, "w") as f:
        f.write("customer_id,name,city,county,date,year,month,gallons,is_active,geo_town\n"
                "5,Five,Barre,Washington,2026-10-01,2026,2026-10,40,True,Barre City\n"
                "6,Six,Barre,Washington,2026-10-02,2026,2026-10,50,True,Barre City\n"
                "6,Six,Barre,Washington,2026-10-20,2026,2026-10,55,True,Barre City\n")
    fresh = pd.DataFrame([{"customer_id": 5, "name": "Five", "city": "Barre", "county": "Washington",
                           "date": pd.Timestamp("2026-10-30"), "year": 2026, "month": "2026-10",
                           "gallons": 45, "is_active": True}])
    out = oil_scraper.keep_failed_pickups(fresh, {6: False}, raw)
    ok(sorted(zip(out["customer_id"], out["gallons"])) == [(5, 45), (6, 50), (6, 55)],
       "failed page: its committed pickups kept, a loaded page's replaced")
    ok(list(out.loc[out["customer_id"] == 6, "is_active"]) == [False, False],
       "kept rows take tonight's active status")
    ok(oil_scraper.keep_failed_pickups(fresh, {}, raw) is fresh, "no failures: the scrape as it is")
    ok(len(oil_scraper.keep_failed_pickups(pd.DataFrame(), {6: True}, raw)) == 2,
       "every page failed but the lists loaded: the committed rows still come back")

print(f"\n{'All passed' if not fails else f'{fails} FAILED'}")
sys.exit(1 if fails else 0)
