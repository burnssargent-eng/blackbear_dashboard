"""python3 tests/town_regions_test.py: the towns the site saves reach the regions the config gives them."""
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
import oil_scraper as o  # noqa: E402

exported = o.town_regions()
for town, want in {"Woodstock": "Central South", "Barre": "Central", "Barre Town": "Central",
                   "Hanover, NH": "Route 2 East/Route 5", "West Lebanon, NH": "Central South",
                   "Claremont, NH": "Central South", "Plattsburgh, NY": "Northwest",
                   "Berlin, NH": "Route 2 East/Route 5", "Berlin": "Central"}.items():
    o.SITE_EDITS = {-5: {"town": town, "region": "", "themes": ""}}
    row = {"customer_id": -5, "city": town, "geo_town": o.normalize_geo_town(town, -5) or ""}
    assert want in o.region_labels(row), (town, o.region_labels(row))
    assert exported.get(town, exported.get(town.rsplit(", ", 1)[0])) == want, town
print("ALL CHECKS PASSED")
