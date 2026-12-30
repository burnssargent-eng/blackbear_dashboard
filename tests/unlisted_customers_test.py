"""Accounts on neither of the source site's lists (oil_scraper.UNLISTED_CUSTOMERS) stay in the scrape."""
import csv
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
import oil_scraper as o  # noqa: E402

ids = set(o.UNLISTED_CUSTOMERS)
rows = o.unlisted_customers(set())
assert {r["customer_id"] for r in rows} == ids
assert all(r["name"] for r in rows)
# Listed again by the source site: its own row is used, never a second one.
assert 917 not in {r["customer_id"] for r in o.unlisted_customers({917})}
# Each has a town or an out-of-state place, so none falls to a guess from the page.
assert all(c in o.CITY_TOWN_BY_CUSTOMER or c in o.OUT_OF_STATE_BY_CUSTOMER for c in ids)

# The committed pickups hold them all: 59 rows, 11,995 gallons, none active.
with open(os.path.join(ROOT, "oil_collections_raw.csv"), encoding="utf-8") as fh:
    held = [r for r in csv.DictReader(fh) if int(r["customer_id"]) in ids]
assert {int(r["customer_id"]) for r in held} == ids
assert len(held) == 59 and sum(float(r["gallons"]) for r in held) == 11995
assert all(r["is_active"] == "False" for r in held)
print("unlisted customers: ok")
