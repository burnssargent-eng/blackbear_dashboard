#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Created on Thu Apr  2 08:53:19 2026

@author: sargentburns
"""

import os
import requests
import re
import time
import calendar
import csv
import pandas as pd
from bs4 import BeautifulSoup
from datetime import datetime
from zoneinfo import ZoneInfo
import json

import customer_eras
import argparse

# The nightly runs on a UTC clock. Stamp times and dates in Vermont time, with the offset,
# so a browser reads "Updated ... 1:56 AM" and not the UTC 6:56 (review 2026-12-16).
VERMONT_TZ = ZoneInfo("America/New_York")

# ─────────────────────────────────────────────
# CONFIG
# ─────────────────────────────────────────────
BASE_URL     = "https://jammal28.dreamhosters.com/tracking"
LIST_URL     = f"{BASE_URL}/assign_routes.php"
INACTIVE_URL = f"{BASE_URL}/inactive.php"
DELAY_SEC    = 0.3

# Per-record detail, written alongside the summary oil_data.json.
COLLECTIONS_JSON = "oil_collections.json"
# Company totals from before the source site's history starts (January 2015): month, gallons,
# pickups, from the owners' "2014 Gallons Collected" workbook (Sarge, 2026-12-29).
EARLY_TOTALS_CSV = "early_totals.csv"
# The Ops pages' copy of the same pickups (ops-perf, 2026-11-30): the roster, and per customer
# only [date, gallons, date, gallons, ...]. ~0.8 MB instead of ~5.7 MB, so a phone parses it fast.
OPS_PICKUPS_JSON = "ops_pickups.json"

# Listed container capacity and the site's own periodicity, per customer, as
# shown on each customer page ("Capacity: 220", "Periodicity: 75 days").
# Refreshed on every --rescrape; a plain run leaves it alone. The site is the
# source of truth: a wrong capacity is corrected THERE and arrives overnight.
CAPACITY_CACHE = "capacity_cache.csv"
CAPACITY_FIELDS = ["customer_id", "capacity", "periodicity_days", "scraped_date"]

# If fewer than this share of fetched pages show a "Capacity:" label, the page
# layout has probably changed: keep the old cache rather than blank it.
CAPACITY_MIN_LABEL_SHARE = 0.5

# Quantities meaning "we collected nothing" — excluded from all totals.
#   2 = customer call received / entered in the system, not an oil pickup
#   3 = barrel or tote delivery, not an oil pickup
# 4 is NOT excluded: it is a data-entry typo but counts as 4 gallons exactly,
# and is never rounded up.
EMPTY_QTYS = {0, 1, 2, 3}

# The EMPTY_QTYS entries are never gallons, but they are still events, so they
# are kept -- separately, in NON_PICKUP_FILE -- instead of being thrown away:
#   0    = written by Jamaal itself, never by a person (Jim, 2026-10-29): one
#          appeared when Jim switched Woodbelly (1289) inactive -> active.
#          Not an empty check: 114 of 151 precede the customer's first pickup,
#          and 8 fall on the same day as one. Kept; not a reset since
#          2026-10-29 (backtest in analysis/README.md).
#   1    = the truck checked the container and found it empty / not worth
#          pumping. RESET_QTYS: the projection restarts its oil clock there.
#          Measured 2026-10-05 on 651 intervals with a 1 between two pickups:
#          counting from the previous pickup over-projects the next one by
#          +115%, from the check by +11%.
#   2    = sign-up call: the day Jim enters a new client (Jim, 2026-10-08);
#          says nothing about fullness. Kept; not used by the projection.
#   3    = barrel delivery    (kept; not a reset -- measured as partial)
RESET_QTYS = {1}

# 7 = closing: the last entry Jim makes when an account closes or stops (Jim
# confirmed 2026-11-20; the Butchery, 255, got a 15 and a 7 on 2026-11-19).
# A code, not gallons, from CLOSING_FROM on: of the 30 7s since then, 26 were
# the account's last entry and the other 4 fell the same day as, or two days
# after, a real pickup (a seasonal close). The 14 before it are a mix of real
# small pickups (Elainchi's 6, 7, 5) and possible closings, so they stay
# gallons. Kept in NON_PICKUP_FILE with the 0-3 codes; never a reset.
CLOSING_QTY = 7
CLOSING_FROM = "2024-05-01"


def is_non_pickup(qty, day):
    """True for an entry that is a code, not gallons: 0-3 any day, 7 from CLOSING_FROM on."""
    return qty in EMPTY_QTYS or (qty == CLOSING_QTY and str(day)[:10] >= CLOSING_FROM)


NON_PICKUP_FILE = "oil_non_pickups.csv"
NON_PICKUP_FIELDS = ["customer_id", "date", "qty"]

# A source-site ACTIVE customer with no qualifying pickup since this date counts
# as lost, attributed to the year of their last qualifying pickup. Fixed rather
# than rolling so the numbers are reproducible against past reports; change this
# one line to move it.
DORMANT_CUTOFF = "2025-01-01"

MONTH_MAP = {
    "Jan": 1, "Feb": 2, "Mar": 3, "Apr": 4,  "May": 5,  "Jun": 6,
    "Jul": 7, "Aug": 8, "Sep": 9, "Oct": 10, "Nov": 11, "Dec": 12,
}

# ─────────────────────────────────────────────
# COUNTY MAP  (city -> VT county)
# ─────────────────────────────────────────────
COUNTY_MAP = {
    "Burlington":        "Chittenden",
    "South Burlington":  "Chittenden",
    "Winooski":          "Chittenden",
    "Colchester":        "Chittenden",
    "Williston":         "Chittenden",
    "Essex Junction":    "Chittenden",
    "Essex":             "Chittenden",
    "Shelburne":         "Chittenden",
    "Milton":            "Chittenden",
    "Richmond":          "Chittenden",
    "Hinesburg":         "Chittenden",
    "Hinesburgh":        "Chittenden",
    "Charlotte":         "Chittenden",
    "Jericho Center":    "Chittenden",
    "Westford":          "Chittenden",
    "Underhill":         "Chittenden",
    "Bolton Valley":     "Chittenden",
    "Montpelier":        "Washington",
    "Barre":             "Washington",
    "Northfield":        "Washington",
    "Waterbury":         "Washington",
    "Waitsfield":        "Washington",
    "Warren":            "Washington",
    "Berlin":            "Washington",
    "Middlesex":         "Washington",
    "Moretown":          "Washington",
    "Fayston":           "Washington",
    "Duxbury":           "Washington",
    "East Montpelier":   "Washington",
    "Graniteville":      "Washington",
    "East Barre":        "Washington",
    "Braintree":         "Washington",
    "Roxbury":           "Washington",
    "S. Barre":          "Washington",
    "Betlin":            "Washington",
    "Orange":            "Washington",
    "Williamstown":      "Washington",
    "Plainfield":        "Washington",
    "Worcester":         "Washington",
    "Stowe":             "Lamoille",
    "Morrisville":       "Lamoille",
    "Morristown":        "Lamoille",
    "Johnson":           "Lamoille",
    "Hyde Park":         "Lamoille",
    "Jeffersonville":    "Lamoille",
    "Cambridge":         "Lamoille",
    "Wolcott":           "Lamoille",
    "Eden":              "Lamoille",
    "Eden Mills":        "Lamoille",
    "St. Johnsbury":     "Caledonia",
    "Saint Johnsbury":   "Caledonia",
    "Lyndonville":       "Caledonia",
    "Danville":          "Caledonia",
    "Groton":            "Caledonia",
    "Cabot":             "Caledonia",
    "Hardwick":          "Caledonia",
    "East Burke":        "Caledonia",
    "Burke":             "Caledonia",
    "Craftsbury":        "Caledonia",
    "Craftsbury Common": "Caledonia",
    "Concord":           "Caledonia",
    "East Haven":        "Caledonia",
    "Greensboro":        "Caledonia",
    "Walden":            "Caledonia",
    "Marshfield":        "Caledonia",
    "Lower Waterford":   "Caledonia",
    "Ryegate":           "Caledonia",
    "Newport":           "Orleans",
    "Jay":               "Orleans",
    "Derby":             "Orleans",
    "North Troy":        "Orleans",
    "Orleans":           "Orleans",
    "Barton":            "Orleans",
    "Montgomery":        "Orleans",
    "Montgomery Center": "Orleans",
    "Enosburgh Falls":   "Orleans",
    "Enosburg Falls":    "Orleans",
    "West Glover":       "Orleans",
    "Island Pond":       "Essex",
    "Gilman":            "Essex",
    "Lunenburg":         "Essex",
    "Middlebury":        "Addison",
    "Vergennes":         "Addison",
    "Bristol":           "Addison",
    "Lincoln":           "Addison",
    "Shoreham":          "Addison",
    "Ferrisburgh":       "Addison",
    "Whiting":           "Addison",
    "New Haven":         "Addison",
    "Rutland":           "Rutland",
    "Pittsford":         "Rutland",
    "Rutland City":      "Rutland",
    "Fair Haven":        "Rutland",
    "Brandon":           "Rutland",
    "Killington":        "Rutland",
    "Pittsfield":        "Rutland",
    "Rochester":         "Rutland",
    "Woodstock":         "Windsor",
    "Hartland":          "Windsor",
    "Hartford":          "Windsor",
    "Quechee":           "Windsor",
    "Ludlow":            "Windsor",
    "South Royalton":    "Windsor",
    "Bethel":            "Windsor",
    "Randolph":          "Windsor",
    "Randolph Center":   "Windsor",
    "Barnard":           "Windsor",
    "South Pomfret":     "Windsor",
    "Pomfret":           "Windsor",
    "Perkinsville":      "Windsor",
    "Tunbridge":         "Windsor",
    "Wells River":       "Windsor",
    "Brookfield":        "Windsor",
    "Chelsea":           "Windsor",
    "Royalton":          "Windsor",
    "Fairlee":           "Orange",
    "Bradford":          "Orange",
    "Brattleboro":       "Windham",
    "West Dover":        "Windham",
    "Wilmington":        "Windham",
    "Dover":             "Windham",
    "Stratton":          "Windham",
    "Jacksonville":      "Windham",
    "Bellows Falls":     "Windham",
    "Readsboro":         "Windham",
    "Sunderland":        "Windham",
    "Arlington":         "Windham",
    "Manchester":        "Bennington",
    "Manchester Center": "Bennington",
    "Bennington":        "Bennington",
    "St. Albans":        "Franklin",
    "St. Albans City":   "Franklin",
    "St Albans":         "Franklin",
    "Swanton":           "Franklin",
    "Richford":          "Franklin",
    "Enosburg":          "Franklin",
    "Georgia":           "Franklin",
    "Bakersfield":       "Franklin",
    "Fairfax":           "Franklin",
    "North Hero":        "Grand Isle",
    "South Hero":        "Grand Isle",
    "Albany":            "Orleans",
    "Plattsburgh":       "Out-of-State (NY)",
    "Claremont":         "Out-of-State (NH)",
    "Hanover":           "Out-of-State (NH)",
    "West Lebanon":      "Out-of-State (NH)",
    "Pawtucket":         "Out-of-State (RI)",
    "Dalton":            "Out-of-State (NH)",
    "Belmont":           "Rutland",
}

# Longest-first helps avoid partial matches like Essex before Essex Junction.
KNOWN_CITIES = sorted(COUNTY_MAP.keys(), key=len, reverse=True)

# ─────────────────────────────────────────────
# OFFICIAL VERMONT TOWN NORMALIZATION (for the map)
# ─────────────────────────────────────────────
# The heatmap is drawn from vermont_towns.geojson, whose town names live in the
# TOWNNAMEMC property. Our scraped "city" values are mailing/village names, which
# often are NOT official towns. Every value on the right-hand side below has been
# verified to exist in vermont_towns.geojson.
#
# Rule: villages roll up to the official town whose borders contain them.
GEO_TOWN_NAME_MAP = {
    # --- spelling variants ---
    "St. Johnsbury":     "Saint Johnsbury",
    "Hinesburgh":        "Hinesburg",
    "Betlin":            "Berlin",
    # The official town is spelled "Enosburgh" (with the h) in the state GeoJSON.
    "Enosburg":          "Enosburgh",
    "Enosburg Falls":    "Enosburgh",
    "Enosburgh Falls":   "Enosburgh",

    # --- village / place names that roll up to their official town ---
    "Montgomery Center": "Montgomery",
    "Craftsbury Common": "Craftsbury",
    "Jericho Center":    "Jericho",
    "Eden Mills":        "Eden",
    "Randolph Center":   "Randolph",
    "South Pomfret":     "Pomfret",
    "South Royalton":    "Royalton",
    "Manchester Center": "Manchester",
    "Bolton Valley":     "Bolton",
    "West Dover":        "Dover",
    "Quechee":           "Hartford",
    "Morrisville":       "Morristown",
    "West Glover":       "Glover",
    "Jeffersonville":    "Cambridge",
    "North Troy":        "Troy",
    "Island Pond":       "Brighton",
    "Wells River":       "Newbury",
    "Lyndonville":       "Lyndon",
    "Orleans":           "Barton",
    "East Burke":        "Burke",
    "Jacksonville":      "Whitingham",
    "Lower Waterford":   "Waterford",
    "Bellows Falls":     "Rockingham",
    "Gilman":            "Lunenburg",
    "Perkinsville":      "Weathersfield",
    "Belmont":           "Mount Holly",

    # --- villages inside Barre Town (NOT Barre City) ---
    "East Barre":        "Barre Town",
    "Graniteville":      "Barre Town",
    "S. Barre":          "Barre Town",

    # --- ambiguous City/Town pairs -------------------------------------------
    # Vermont splits each of these into two separate municipalities with two
    # separate polygons, but our source data only says e.g. "Barre". These are
    # the DEFAULTS; individual customers whose street address places them in the
    # Town are corrected by CITY_TOWN_BY_CUSTOMER below.
    "Barre":             "Barre City",
    "Newport":           "Newport City",
    "Rutland":           "Rutland City",
    "St. Albans":        "Saint Albans City",
    "St Albans":         "Saint Albans City",
    "St. Albans City":   "Saint Albans City",

    # --- spellings with no customers yet --------------------------------------
    # Alburgh is configured in Northwest ahead of its first pickup. The town is
    # spelled with the h; without this entry a row saying "Alburg" would pass
    # through unchanged and silently never match the region.
    "Alburg":            "Alburgh",
}

# Places that are genuinely not in Vermont. These are kept in the raw data and
# in the county summaries, but are deliberately never mapped onto a Vermont
# town polygon.
OUT_OF_STATE_CITIES = {
    "Plattsburgh",   # NY
    "Claremont",     # NH
    "Hanover",       # NH
    "West Lebanon",  # NH
    "Dalton",        # NH
    "Pawtucket",     # RI
}

# Per-customer City-vs-Town corrections, resolved from each customer's street
# address on the source site. Addresses themselves are intentionally NOT stored
# in this repo; only the resulting official town name is kept.
# Only customers that differ from the GEO_TOWN_NAME_MAP default are listed.
CITY_TOWN_BY_CUSTOMER = {
    119:  "Barre Town",         # Thunder Road, Fisher Rd — outside the city line
    1128: "Barre Town",         # Hannaford, South Barre
    111:  "Barre Town",         # Gunner Brook, East Montpelier Rd
    110:  "Barre Town",         # Canadian Club, East Montpelier Rd
    1363: "Barre Town",         # GE gas station, South Barre Rd
    1258: "Rutland Town",       # Denny's, US-7 strip
    1493: "Saint Albans Town",  # Pizza Hut, Highgate Commons
    417:  "Saint Albans Town",  # Bayside Pavilion — St Albans Bay; the City is landlocked

    # --- City field wrong on the source site ---------------------------------
    # Many customers carry City "Burlington" on the source site whatever their
    # real town (Erin and Jim, 2026-11-01). The override replaces geo_town, and
    # the county follows it (prepare_dataframe). Raw `city` is left as scraped.
    1498: "Plainfield",         # Barre Country Club-Plainfield
    1507: "Saint Johnsbury",    # St.Johnsbury Country Club
    624:  "Worcester",          # LBJ Country Store-Worcester
    1539: "Lunenburg",          # Lunenburg Station
    1496: "New Haven",          # Tourterelle, just north of Middlebury
    # Second batch: the audit of Burlington customers whose name names another
    # place (2026-11-02). Each town checked against the vetted address list, the
    # site's own address or zip, or its map position in vermont_towns.geojson.
    1179: "Brandon",            # Hannaford- Brandon
    1509: "Essex Junction",     # Champlain Valley Fairgrounds
    1157: "South Burlington",   # Hannaford-217 Dorset St
    1187: "South Burlington",   # Hana-Japanese-Dorset (Dorset Street)
    539:  "Bakersfield",        # Bakersfield Village store
    1196: "Groton",             # Sarky's Smokehouse-Groton
    814:  "Killington",         # Killington Diner
    168:  "Northfield",         # Northfield Falls Store
    1245: "Fair Haven",         # Shaws-Fair Haven
    702:  "Shelburne",          # Shelburne Museum
    269:  "Stowe",              # Stowe Cantina
    264:  "Stowe",              # Hob Knob Inn
    921:  "Stratton",           # Stratton Verde: Londonderry mail, Stratton on the map
    925:  "Hartford",           # WRJ ice rink, White River Junction
    830:  "Hartford",           # Snack bar at Quechee Gorge
    914:  "Rutland City",       # State Fair, at the Rutland fairgrounds
    727:  "Rutland City",       # Hop n Moose, downtown Rutland
    1255: "Hartland",           # Cobb Hill CoHousing
    # Third batch: the handover review (Sarge, 2026-11-03).
    259:  "Stowe",              # Blue Donkey's early years; there was no Burlington one
    812:  "Killington",         # Outback Pizza / Fuzzy Diner, one shared spot in Killington
    # Fourth batch (Sarge, 2026-11-14): held accounts with no address on the site.
    # 129 and 216 by zip (129's pickup days also ran with Montpelier); the rest
    # from the place in the account name alone. All inactive. 1002 (Enfield NH
    # or CT) and 1019 ("NY") stay held.
    129:  "Montpelier",         # Bluestone-Waterbury: zip 05602
    216:  "Waitsfield",         # Slide Brook Lodge: zip 05673
    1006: "Concord",
    609:  "Danville",
    906:  "Brattleboro",
    1008: "Milton",
    1003: "Middlebury",
    1007: "Charlotte",
    1009: "Richford",
    1000: "Montpelier",
    1010: "Groton",
    # The accounts on neither of the source site's lists (UNLISTED_CUSTOMERS).
    532:  "Derby",
    916:  "Stratton",
    917:  "Stratton",
    918:  "Stratton",
    919:  "Stratton",
    920:  "Stratton",
    922:  "Stratton",
}

# Old accounts the source site still holds, pickups and all, but shows on neither
# its Assign list nor its inactive list, so the scrape never met them (found
# 2026-12-29 against its customers.php; Sarge: import them). scrape_all reads
# their pages as inactive customers. Id -> name on the source site.
UNLISTED_CUSTOMERS = {
    532: "Jed's Sugarhouse",
    619: "Wal-mart",
    916: "Stratton Mulligans",
    917: "Stratton Base Lodge",
    918: "Stratton Mt Cluc",
    919: "Bear Lodge",
    920: "Golf Course",
    922: "Sun Bowl",
}

# Customers the source site lists in Burlington who are out of state. They take
# no Vermont town; the place stands in for the raw city in region matching and
# sets the county (both `Place, ST`). Checked like the batch above.
OUT_OF_STATE_BY_CUSTOMER = {
    1506: "Berlin, NH",         # NH State Penitentiary
    1281: "Lancaster, NH",      # Lancaster NH Oil
    926:  "Northumberland, NH", # Speedway 51, Groveton
    619:  "Woodsville, NH",     # Wal-mart, one of UNLISTED_CUSTOMERS
}


# Names, towns and capacities edited on the site's customer page (Sarge,
# 2026-11-02): customers.site_name/site_town/site_capacity in the shared
# database, exported each night by `supabase_sync.py --export-site-edits`
# BEFORE the scrape. A site town ("Barre Town", or "Berlin, NH" out of state)
# beats both registries above, and the county and regions follow it. A site
# name replaces the source site's in the roster only: pickup records keep the
# scraped name, which the projection builder's registries check against.
# Capacity is read by the projection builder. Ids, names and towns only.
SITE_EDITS_FILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "customer_edits.csv")


SITE_EDIT_FIELDS = ("name", "town", "capacity", "region", "themes", "status", "status_since")


def load_site_edits(path=SITE_EDITS_FILE):
    """customer_id -> {"name", "town", ...} (SITE_EDIT_FIELDS) as strings (blank = the source site's); {} without the file."""
    try:
        with open(path, newline="", encoding="utf-8") as fh:
            return {int(r["customer_id"]): {k: (r.get(k) or "").strip() for k in SITE_EDIT_FIELDS}
                    for r in csv.DictReader(fh)}
    except FileNotFoundError:
        return {}


SITE_EDITS = load_site_edits()


def _site_town(customer_id):
    """(Vermont town, out-of-state place) from a site town edit; (None, None) without one."""
    try:
        town = SITE_EDITS.get(int(customer_id), {}).get("town")
    except (TypeError, ValueError):
        return None, None
    if not town:
        return None, None
    if re.search(r", [A-Z]{2}$", town):
        return None, town
    # The site accepts a bare "Barre" (one name for two towns): Barre City on the map.
    return GEO_TOWN_NAME_MAP.get(town, town), None


def site_name(customer_id, scraped):
    """The name edited on the site for this customer, else the scraped one."""
    try:
        return SITE_EDITS.get(int(customer_id), {}).get("name") or scraped
    except (TypeError, ValueError):
        return scraped


def normalize_geo_town(city, customer_id=None):
    """
    Map a scraped city/village name to an official Vermont town name that exists
    in vermont_towns.geojson.

    Returns None for out-of-state places and for anything we cannot confidently
    place, so callers can exclude them from the Vermont map instead of guessing.
    """
    # A per-customer correction always wins over the default (a site edit
    # first, so it can also place a customer the source site lists out of state).
    if _out_of_state_place(customer_id):
        return None
    override = _town_override(customer_id)
    if override:
        return override

    if not city:
        return None

    city = str(city).strip()
    if city in OUT_OF_STATE_CITIES:
        return None

    return GEO_TOWN_NAME_MAP.get(city, city)


def _out_of_state_place(customer_id):
    """The out-of-state place ("Berlin, NH") for this id: a site edit, else OUT_OF_STATE_BY_CUSTOMER; or None."""
    vt, place = _site_town(customer_id)
    if vt or place:
        return place
    try:
        return OUT_OF_STATE_BY_CUSTOMER.get(int(customer_id))
    except (TypeError, ValueError):
        return None


def _customer_county(city, customer_id):
    """County for a record: an out-of-state place, a town override, or the city."""
    place = _out_of_state_place(customer_id)
    if place:
        return f"Out-of-State ({place.rsplit(', ', 1)[-1]})"
    town = _town_override(customer_id)
    if town:
        # An official town name ("Barre Town") is often not a COUNTY_MAP key,
        # which lists the source site's spellings; the map knows its county.
        return COUNTY_MAP.get(town) or _town_counties().get(town, "Unknown")
    return COUNTY_MAP.get(city, "Unknown")


# vermont_towns.geojson's CNTY: the county's FIPS code.
FIPS_COUNTIES = {1: "Addison", 3: "Bennington", 5: "Caledonia", 7: "Chittenden", 9: "Essex",
                 11: "Franklin", 13: "Grand Isle", 15: "Lamoille", 17: "Orange", 19: "Orleans",
                 21: "Rutland", 23: "Washington", 25: "Windham", 27: "Windsor"}
_TOWN_COUNTIES = None


def _town_counties():
    """Official town name -> county, from vermont_towns.geojson (read once); {} without it."""
    global _TOWN_COUNTIES
    if _TOWN_COUNTIES is None:
        path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "vermont_towns.geojson")
        try:
            with open(path, encoding="utf-8") as fh:
                feats = json.load(fh)["features"]
            _TOWN_COUNTIES = {f["properties"]["TOWNNAMEMC"]: FIPS_COUNTIES.get(f["properties"].get("CNTY"), "Unknown")
                              for f in feats if f["properties"].get("TOWNNAMEMC")}
        except (OSError, ValueError, KeyError):
            _TOWN_COUNTIES = {}
    return _TOWN_COUNTIES


def _town_override(customer_id):
    """The official town for this customer id: a site edit, else CITY_TOWN_BY_CUSTOMER; or None."""
    if customer_id is None:
        return None
    vt, place = _site_town(customer_id)
    if vt or place:
        return vt
    try:
        return CITY_TOWN_BY_CUSTOMER.get(int(customer_id))
    except (TypeError, ValueError):
        return None


def prepare_dataframe(df):
    """
    Apply data-correctness rules that must hold no matter whether the rows were
    freshly scraped or reloaded from oil_collections_raw.csv.

      1. Drop quantities that mean "nothing was collected".
      2. Add the normalized official-town column used by the map.
      3. Re-derive 'county' from COUNTY_MAP.
      4. Guarantee an 'is_active' column exists.

    The original 'city' value is always preserved untouched.
    """
    if df.empty:
        return df

    closing = (df["gallons"] == CLOSING_QTY) & (pd.to_datetime(df["date"]) >= pd.Timestamp(CLOSING_FROM))
    df = df[~(df["gallons"].isin(EMPTY_QTYS) | closing)].copy()

    df["geo_town"] = [
        normalize_geo_town(city, cid) or ""
        for city, cid in zip(df["city"], df["customer_id"])
    ]

    # County is derived, not stored data. Recomputing it here means a correction
    # to COUNTY_MAP takes effect on the next plain run, instead of waiting for a
    # full --rescrape. Without this the county summary can disagree with the map:
    # a town could be mapped to a Vermont polygon while its stale county column
    # still said "Out-of-State".
    # A per-customer town override is a correction of the city itself, so the
    # county follows the corrected town rather than the scraped city.
    df["county"] = [
        _customer_county(city, cid)
        for city, cid in zip(df["city"], df["customer_id"])
    ]

    # Source-site active/inactive status is only knowable during a live scrape.
    # A CSV written before that field existed has no such column, so create it
    # as null rather than guessing a status from the last pickup date.
    if "is_active" not in df.columns:
        df["is_active"] = pd.NA

    # Marked Inactive on the site: inactive here too, unless a pickup came after that day.
    # Until the cutover the source site's own list turned the account off a few days later.
    marked = site_inactive_ids(df)
    if marked:
        df["is_active"] = df["is_active"].astype(object).mask(df["customer_id"].isin(marked), False)

    return df


def site_inactive_ids(df, edits=None):
    """Customers whose site status is inactive (customer_edits.csv) with no pickup after its day."""
    edits = SITE_EDITS if edits is None else edits
    since = {cid: e["status_since"] for cid, e in edits.items() if e.get("status") == "inactive"}
    if not since or df.empty:
        return set()
    last = pd.to_datetime(df["date"]).dt.strftime("%Y-%m-%d").groupby(df["customer_id"]).max()
    return {cid for cid, day in since.items() if cid in last.index and last[cid] <= (day or "9999")}

# ─────────────────────────────────────────────
# CUSTOM SUBREGION DEFINITIONS
# ─────────────────────────────────────────────
# Region membership is CONFIGURATION, not code. Add a town to a set below and
# every consumer follows: the Excel report, the five region keys in
# oil_data.json, region.html, and the homepage Top Regions list.
#
# Towns are matched on the NORMALIZED geo_town from normalize_geo_town, falling
# back to the raw city when geo_town is empty. That fallback is what reaches
# out-of-state places such as Plattsburgh, which deliberately have no Vermont
# town. Matching on geo_town also inherits every village spelling already in
# GEO_TOWN_NAME_MAP for free — "West Dover" reaches Dover, "Jericho Center"
# reaches Jericho, "Morrisville" reaches Morristown — so a new village variant
# only ever has to be added in one place.
#
# Regions are deliberately NOT mutually exclusive; see assign_region_labels.

# Region name -> official town names. Declaration order is NOT display order:
# region_display_order sorts by current-year gallons. Town order inside each
# region is the order the website lists them in, so keep these tuples readable —
# they are user-facing as well as functional.
REGION_TOWNS = {
    # Whiting added by Jim on 2026-09-20, Rutland on 2026-09-21. Vermont splits
    # Rutland into a City and a Town, as it does Barre and Saint Albans, and
    # customers sit in both, so both belong here.
    "Route 7": (
        "Middlebury", "Vergennes", "Bristol", "Charlotte", "Hinesburg",
        "New Haven", "Shelburne", "Whiting",
        "Rutland City", "Rutland Town",
        # Sarge, 2026-11-14: Brandon and Pittsford on US-7 between Whiting and
        # Rutland, Lincoln by Bristol, Fair Haven with Rutland (one pickup).
        "Brandon", "Pittsford", "Lincoln", "Fair Haven",
    ),
    # Bolton added by Jim on 2026-09-21. GEO_TOWN_NAME_MAP already folds
    # "Bolton Valley" into Bolton, so this is what finally gives customer 279 a
    # geographic region; it stays in the Ski Slopes theme as well. The region
    # name no longer lists everything it contains, so it has been dropped from
    # SELF_DESCRIBING_REGIONS below and now carries an "Includes:" line.
    "Stowe/Waterbury": ("Waterbury", "Stowe", "Bolton"),
    # Dover covers West Dover and every Mt. Snow entity; Ludlow covers Okemo.
    # Town matching alone reaches all of them, including TCs in Dover, which the
    # old customer-name matcher missed. Do NOT add name matching back:
    # "Snow Shoe Lodge-Montgomery" is a false positive for any "snow" rule, and
    # "Killington Diner" is addressed in Burlington.
    # Mount Holly (Belmont, next to Ludlow) and Stratton (next to Dover) added
    # by Sarge on 2026-11-14.
    "Southern Ski Slopes": ("Dover", "Ludlow", "Killington", "Mount Holly", "Stratton"),
    "South": (
        "Bennington", "Brattleboro", "Manchester", "Sunderland", "Readsboro",
        "Wilmington",
        "Arlington", "Whitingham",   # Sarge, 2026-11-14
    ),
    # Vermont splits Barre into a City and a Town; both belong here. East
    # Montpelier is its own town, not a village of Montpelier, so it needs its
    # own entry. Jim added Williamstown, Brookfield, Orange, East Montpelier
    # and Middlesex on 2026-09-20.
    "Central": (
        "Berlin", "Barre City", "Barre Town", "Northfield", "Montpelier",
        "Williamstown", "Brookfield", "Orange", "East Montpelier",
        "Middlesex",
        "Roxbury",                    # Sarge, 2026-11-14
    ),
    # Essex and Essex Junction are two separate municipalities.
    "Outer Burlington": (
        "Winooski", "Essex", "Essex Junction", "Williston", "Richmond",
        "Jericho",
        "Westford",                   # Sarge, 2026-11-14
    ),
    # Plattsburgh NY has no geo_town and is reached by the raw-city fallback.
    # Newport City was in both Northwest and North-Northeast until Jim moved it
    # to North-Northeast alone on 2026-09-20; no geographic town overlaps two
    # regions now. Saint Albans arrived in the same instruction, and Vermont
    # splits it into a City and a Town, so both belong here. Alburgh has no
    # customers yet; validate_data.py reports it as a warning until its first
    # pickup.
    "Northwest": (
        "Plattsburgh", "Enosburgh", "North Hero", "South Hero", "Colchester",
        "Milton", "Fairfax", "Swanton", "Alburgh",
        "Saint Albans City", "Saint Albans Town",
    ),
    "Burlington/South Burlington": ("Burlington", "South Burlington"),
    # Cambridge covers Jeffersonville via GEO_TOWN_NAME_MAP. Underhill Flats is
    # on Route 15 between Jericho and Cambridge; Jericho itself sits in Outer
    # Burlington, so the boundary here is drawn by history, not by the highway.
    "Route 15": (
        "Hardwick", "Wolcott", "Johnson", "Hyde Park", "Morristown",
        "Cambridge", "Underhill",
        # Sarge, 2026-11-14: both ran on Route 15 days (Bakersfield via VT-108).
        "Worcester", "Bakersfield",
    ),
    # Jim: "Quechee and Woodstock and Bethel & Randolph and West Leb".
    # Hartford is the official town for Quechee, and Pomfret rides with
    # Woodstock. West Lebanon is in New Hampshire, so it has no geo_town and is
    # reached by the raw-city fallback in region_key.
    # Royalton is the official town for South Royalton, which is the spelling
    # the source data actually uses. Jim added Tunbridge, Royalton, South
    # Royalton, Pittsfield and Braintree on 2026-09-20.
    "Central South": (
        "Hartford", "Woodstock", "Pomfret", "Bethel", "Randolph",
        "West Lebanon", "Tunbridge", "Royalton", "Pittsfield", "Braintree",
        # Sarge, 2026-11-14: Claremont NH (raw-city fallback, like West Lebanon)
        # and the river towns down to Bellows Falls, plus Rochester and Barnard.
        "Claremont", "Rockingham", "Rochester", "Weathersfield", "Barnard",
        "Hartland",
    ),
    # Brighton is the official town for Island Pond, Lyndon for Lyndonville,
    # Burke for East Burke, Newbury for Wells River and Lunenburg for Gilman.
    # The village names match nothing on their own.
    # Was "Route 2 East" until Jim added the Route 5 towns down the Connecticut
    # River on 2026-09-21 and renamed the region to cover both roads. The old
    # name is in RETIRED_REGIONS so a half-finished rename fails validation.
    "Route 2 East/Route 5": (
        "Cabot", "Plainfield", "Danville", "Saint Johnsbury", "Concord",
        "Brighton", "Lyndon", "Burke", "East Haven", "Marshfield",
        "Newbury", "Fairlee", "Bradford", "Lunenburg",
        # Sarge, 2026-11-14. Hanover NH by its pickup days (all on this run);
        # the US-2 NH places match as OUT_OF_STATE_BY_CUSTOMER's "Place, ST".
        "Waterford", "Groton", "Hanover",
        "Berlin, NH", "Lancaster, NH", "Northumberland, NH",
    ),
    # Was "Warren / Waitsfield" until Sarge renamed it "MRV" (Mad River Valley)
    # on 2026-12-01. The old name is in RETIRED_REGIONS.
    "MRV": ("Warren", "Waitsfield"),
    # Was "Jay / Montgomery / Troy" until Jim widened it across the Northeast
    # Kingdom. Glover is the official town for West Glover, Barton for Orleans
    # and Newport City for Newport.
    # Richford and Greensboro added by Jim on 2026-09-20, in the same message
    # that made Newport City exclusive to this region.
    "North-Northeast": (
        "Jay", "Montgomery", "Troy", "Glover", "Eden", "Barton", "Newport City",
        "Derby", "Albany", "Craftsbury", "Richford", "Greensboro",
    ),
}

# Regions keyed on customer id rather than town. A ski slope and a snack stand
# are a kind of stop, not a place, so town matching cannot express them: only a
# handful of the customers in Stowe are on the mountain. Ids, never names —
# "Winooski" contains "ski" and "Blodgett" contains "lodge".
SKI_SLOPE_IDS = {
    526, 527, 529,               # Jay Peak: waterslide, Hotel Jay, Stateside
    270, 1262,                   # Stowe Mountain: Spruce Peak, workers' dorm
    224, 225, 1219,              # Sugarbush, Mount Ellen, Mad River Glen
    900, 901, 902, 903, 1205,    # Mt. Snow: Grand Summit, Main, Carinthia, Cousins, Sundance
    934, 1388,                   # Okemo: Jackson Gore Inn, Mountain Resort
    279,                         # Bolton Valley
    817, 1194,                   # Suicide 6 / Saskadena, and the Fox Farm stop it shares
    1142,                        # Burke Mountain Academy
    # Killington Resort itself is not a customer — the mountain buys nothing.
    # Summit Lodge is the slopeside stop; the town's other accounts (the
    # distillery, Hops on the Hill, Choices, the Grey Bonnet Inn out on Route 4)
    # are ordinary businesses and stay in Southern Ski Slopes only.
    815,                         # Killington: Summit Lodge / Irish pub
}

# Seasonal stops: snack bars, fairgrounds and golf courses. Resort golf counts
# here rather than as a ski slope — it is the summer side of the same mountain.
# Year-round businesses stay out even when the name suggests otherwise: Canteen
# Creemee and the Dairy Center collect in all twelve months.
SNACK_STOP_IDS = {
    803, 1056, 709, 830, 361, 1029, 1137, 1346, 1426, 240, 1497, 1117, 1441,
    1457, 1508,                  # snack bars, food trucks, creemee stands, a summer camp
    413, 1509,                   # Champlain Valley Expo and its Lot P stop
    528, 1059, 1169,             # resort golf: Jay Peak, Sugarbush, Mount Snow
    533, 1076, 905, 825, 602, 517, 1090, 1146, 1136, 375,    # the other golf courses
}

# Perrigo Nutritionals, Milton. An industrial bulk account rather than a route
# stop: its median lift is 650 gallons against 55 for every other customer in
# the company, and it was 54% of Northwest's all-time volume on its own, which
# made that region's numbers a reading of one contract rather than of a route.
# Sarge split it out on 2026-09-21. Unlike the theme regions this is EXCLUSIVE,
# not an overlay — see REGION_EXCLUDED_IDS below.
PERRIGO_IDS = {423}

REGION_CUSTOMER_IDS = {
    "Ski Slopes": SKI_SLOPE_IDS,
    "Summer Snack Stops": SNACK_STOP_IDS,
    "Perrigo": PERRIGO_IDS,
}

# Customers a town-based region must NOT claim, even though their town is in
# its list. Every other rule here is additive — a row takes EVERY label it
# matches — so this is the only way to move a single customer out of the region
# its town would otherwise put it in, without moving the town and its
# neighbours too. Milton stays in Northwest and keeps its six other customers.
# Keep an entry here in step with the id-based region that replaces it, or the
# customer lands in 'Other'.
REGION_EXCLUDED_IDS = {
    "Northwest": PERRIGO_IDS,
}

# Theme regions are overlays on the map rather than places on it: they are
# pinned after every geographic region in the display order and left out of the
# homepage's Top Regions ranking, where they would sit alongside the regions
# they are drawn from. Exported as theme_regions so the front end and
# validate_data.py can tell the two kinds apart without hardcoding a name.
THEME_REGIONS = (
    "Ski Slopes",
    "South/Ski Combined",
    "Summer Snack Stops",
    "Winter/Summer Combined",
)

# Some towns are better known by a village name than by their official one.
# DISPLAY ONLY — membership still matches on the official town above.
TOWN_DISPLAY_NAMES = {
    "Hartford": "Hartford/Quechee",
}

# Regions that need no "Includes:" line: their own name already lists their
# contents, so repeating it under the dropdown is noise. North-Northeast is
# deliberately NOT here — a compass label says nothing about which towns it
# covers, so it keeps its town list. "Stowe/Waterbury" left this set on
# 2026-09-21 when Jim added Bolton: the name stopped being a full list of the
# contents, so the line has to say so.
SELF_DESCRIBING_REGIONS = {
    "Burlington/South Burlington",
    # "Warren / Waitsfield" left on 2026-12-01 when it became "MRV": the new
    # name does not list its towns, so the "Includes:" line has to.
}

# The catch-all: a customer matching no region lands here. Not a named region,
# but region.html offers it in the dropdown, so it needs a description too.
# Called "Other" until Jim named it after the Falcor route on 2026-11-30. Exported
# as oil_data.json's other_region; every consumer reads the name from there.
OTHER_REGION = "Falcor"
OTHER_REGION_DESCRIPTION = "customers not assigned to a named region"

# Regions defined by customer id have no town list to derive an "Includes:" line
# from, so it is written here. Describe the CONTENTS rather than the idea: this
# is the only thing on the page telling a reader what the number covers, and
# validate_data.py compares it to the exported JSON exactly.
STATIC_REGION_DESCRIPTIONS = {
    "Ski Slopes":
        "on-mountain and resort stops statewide, from Jay Peak to Mount Snow",
    "South/Ski Combined":
        "every stop in South, plus the southern mountains",
    "Summer Snack Stops":
        "seasonal snack bars, food trucks, fairgrounds and golf courses",
    "Winter/Summer Combined":
        "both ends of the year: every ski slope stop and every summer snack stop",
    "Perrigo":
        "Perrigo Nutritionals, Milton — bulk on-demand",
}


def region_key(row):
    """
    The value a region's town set is matched against.

    The normalized official town, falling back to the raw scraped city when
    normalize_geo_town returned nothing — which it does for out-of-state places.
    Non-string values (a NaN from a CSV reload) are treated as absent.
    """
    town = row.get("geo_town")
    town = town.strip() if isinstance(town, str) else ""
    if town:
        return town
    place = _out_of_state_place(row.get("customer_id"))
    if place:
        # REGION_TOWNS lists the source site's own out-of-state cities bare ("Hanover"); the
        # site writes them "Hanover, NH". "Berlin, NH" stays whole: Berlin is a Vermont town too.
        bare = place.rsplit(", ", 1)[0]
        return bare if bare in OUT_OF_STATE_CITIES else place
    city = row.get("city")
    return city.strip() if isinstance(city, str) else ""


def _town_matcher(towns, excluded=frozenset()):
    return lambda r: region_key(r) in towns and r["customer_id"] not in excluded


def _customer_matcher(ids):
    return lambda r: r["customer_id"] in ids


def _any_matcher(*matchers):
    return lambda r: any(match(r) for match in matchers)


# Regions built from other regions' rules rather than their own. Reading
# REGION_TOWNS at build time means adding a town to South or to Southern Ski
# Slopes widens this too, so the combined view can never drift from its parts.
COMPOSITE_REGIONS = {
    "South/Ski Combined": _any_matcher(
        _town_matcher(REGION_TOWNS["South"]),
        _town_matcher(REGION_TOWNS["Southern Ski Slopes"]),
    ),
    # TEMPORARY, for a short-term look rather than a core region: both ends of
    # the year in one view. Built from the union of the two id sets, so it
    # tracks them automatically. Deliberately left out of REQUIRED_REGIONS in
    # validate_data.py — dropping it later should not fail validation.
    "Winter/Summer Combined": _customer_matcher(SKI_SLOPE_IDS | SNACK_STOP_IDS),
}

CUSTOM_REGIONS = (
    [(name, _town_matcher(towns, REGION_EXCLUDED_IDS.get(name, frozenset())))
     for name, towns in REGION_TOWNS.items()]
    + [(name, _customer_matcher(ids)) for name, ids in REGION_CUSTOMER_IDS.items()]
    + list(COMPOSITE_REGIONS.items())
)

# build_reports turns this into a dict, which would silently keep the last
# matcher if two entries ever shared a name, leaving the workbook disagreeing
# with the JSON for that region.
assert len(dict(CUSTOM_REGIONS)) == len(CUSTOM_REGIONS), "duplicate region name"

REGION_NAMES = [name for name, _ in CUSTOM_REGIONS]

# Excel forbids  [ ] : * ? / \  in a sheet title and caps it at 31 characters,
# so a display name like "Stowe/Waterbury" cannot be used as one directly.
# oil_data.json and the website keep the real names; only the workbook uses these.
_EXCEL_ILLEGAL = set("[]:*?/\\")


def excel_sheet_name(name, taken=None):
    """Sanitize a region name into a legal — and optionally unique — sheet title."""
    clean = "".join("-" if c in _EXCEL_ILLEGAL else c for c in name)
    clean = " ".join(clean.split()).strip(" -") or "Region"
    clean = clean[:31]
    if taken is None:
        return clean
    candidate, n = clean, 2
    while candidate in taken:
        suffix = f" {n}"
        candidate = clean[:31 - len(suffix)].rstrip() + suffix
        n += 1
    taken.add(candidate)
    return candidate


def region_sheet_names():
    """Region display name -> workbook sheet title, collision-free."""
    taken = set()
    return {name: excel_sheet_name(name, taken) for name in REGION_NAMES}


def town_regions():
    """
    Town -> its geographic region, for a customer with no pickups yet (added on the site today):
    it is in no export, so the Ops pages place it by town with this (Sarge, 2026-12-29). Built
    from REGION_TOWNS, with the spellings GEO_TOWN_NAME_MAP folds in ("Barre", "Quechee").
    A town not here is in no region: the catch-all.
    """
    out = {town: name for name, towns in REGION_TOWNS.items() for town in towns}
    for alias, town in GEO_TOWN_NAME_MAP.items():
        if town in out:
            out.setdefault(alias, out[town])
    return dict(sorted(out.items()))


def region_descriptions():
    """
    Human-readable contents for each region — the website's "Includes:" line.

    Derived from the same REGION_TOWNS that decides membership, so the label a
    user reads cannot drift from the rule that produced the number. Town order
    follows the config, and a few towns are shown under a better-known village
    name. Regions whose name already lists their contents are omitted, so the
    page simply shows no line for them. "Other" is included even though it is
    not a named region, and the id-based regions take their text from
    STATIC_REGION_DESCRIPTIONS, having no towns to derive it from. Those are
    the theme overlays plus Perrigo, which is id-based without being a theme.
    """
    out = {}
    for name in REGION_NAMES:
        if name in SELF_DESCRIBING_REGIONS:
            continue
        if name in STATIC_REGION_DESCRIPTIONS:
            out[name] = STATIC_REGION_DESCRIPTIONS[name]
            continue
        towns = REGION_TOWNS.get(name, ())
        if not towns:
            continue
        out[name] = ", ".join(TOWN_DISPLAY_NAMES.get(t, t) for t in towns)
    out[OTHER_REGION] = OTHER_REGION_DESCRIPTION
    return out


def current_calendar_year():
    """
    The year the site treats as "current".

    Kept in one place so the region display order and current_year_total are
    always computed on the same basis.
    """
    return datetime.now(VERMONT_TZ).year


def region_display_order(df_region, current_year=None):
    """
    Named regions ordered by current-year gallons, highest first, with the
    theme regions pinned after every geographic one.

    The order is data-driven rather than declaration order, so the site leads
    with the regions carrying this year's volume. Ties break alphabetically so
    the output is stable between runs. Theme regions are overlays drawn from the
    same customers as the geography, so they are held back rather than ranked
    among places. "Other" is deliberately absent: it is a catch-all rather than a
    place, and region.html appends it after the named regions on its own.
    """
    if current_year is None:
        current_year = current_calendar_year()
    current = df_region[df_region["year"] == current_year]
    gallons = current.groupby("region")["gallons"].sum()
    # False sorts before True, so geography keeps the gallons order and the
    # theme overlays follow it.
    return sorted(
        REGION_NAMES,
        key=lambda name: (name in THEME_REGIONS, -int(gallons.get(name, 0)), name),
    )

# ─────────────────────────────────────────────
# SCRAPING HELPERS
# ─────────────────────────────────────────────

def get_soup(url, session, waits=()):
    """Fetch a page. With waits (seconds), a connection that times out or is refused is
    tried again after each wait; an HTTP error is not retried."""
    for wait in list(waits) + [None]:
        try:
            resp = session.get(url, timeout=15)
            break
        except (requests.exceptions.ConnectionError, requests.exceptions.Timeout) as e:
            if wait is None:
                raise
            print(f"   Could not reach {url} ({type(e).__name__}); trying again in {wait}s")
            time.sleep(wait)
    resp.raise_for_status()
    return BeautifulSoup(resp.text, "html.parser")


# Jamaal's site has twice timed out at the start of the 2am run (2026-12-10, 2026-12-13)
# and answered again a few hours later. The two list pages wait it out for about 11
# minutes before the run fails; the evening schedule stays the fallback after that.
LIST_PAGE_WAITS = (60, 180, 420)


def parse_customers(soup):
    """Extract customer list from either the active or inactive page."""
    customers = []
    for row in soup.select("table tr"):
        cells = row.find_all("td")
        if len(cells) < 2:
            continue
        link = cells[1].find("a", href=True)
        if not link or "customer.php" not in link["href"]:
            continue
        name = link.get_text(strip=True)
        cid = re.search(r"id=(\d+)", link["href"])
        city = cells[2].get_text(strip=True) if len(cells) > 2 else ""
        if cid:
            customers.append({
                "customer_id": int(cid.group(1)),
                "name": name,
                "city": city,
            })

    # Inactive page sometimes uses plain <a> links instead of a table.
    if not customers:
        for link in soup.find_all("a", href=True):
            if "customer.php" not in link["href"]:
                continue
            cid = re.search(r"id=(\d+)", link["href"])
            if cid:
                customers.append({
                    "customer_id": int(cid.group(1)),
                    "name": link.get_text(strip=True),
                    "city": "",
                })
    return customers


def unlisted_customers(listed_ids):
    """UNLISTED_CUSTOMERS as list rows, minus any the source site has listed again."""
    return [{"customer_id": cid, "name": name, "city": CITY_TOWN_BY_CUSTOMER.get(cid, "")}
            for cid, name in UNLISTED_CUSTOMERS.items() if cid not in listed_ids]


def normalize_space(text):
    return re.sub(r"\s+", " ", text or "").strip()


def extract_city_from_page(soup, customer):
    """
    Resolve a customer's town from their customer page.

    This fixes inactive customers whose list page has no town. The old code used
    a generic capitalized-line regex, which often captured the business name
    (for example, 'Asian Bistro') instead of the actual town ('Williston').
    """
    if customer.get("city") in COUNTY_MAP:
        return customer["city"]

    lines = [normalize_space(line) for line in soup.get_text("\n").splitlines()]
    lines = [line for line in lines if line]
    full_text = "\n".join(lines)

    # 1) Exact line match: many pages show the town on its own line.
    for line in lines:
        for city in KNOWN_CITIES:
            if line.lower() == city.lower():
                return city

    # 2) Look for address-style lines containing a known town.
    for line in lines:
        for city in KNOWN_CITIES:
            if re.search(rf"\b{re.escape(city)}\b", line, flags=re.IGNORECASE):
                return city

    # 3) Fall back to scanning the full page text.
    for city in KNOWN_CITIES:
        if re.search(rf"\b{re.escape(city)}\b", full_text, flags=re.IGNORECASE):
            return city

    return customer.get("city", "")


def parse_capacity(soup):
    """
    (capacity, periodicity_days, label_found) from a customer page.

    Values are strings exactly as shown, or "" when the label is present but
    empty. label_found is False when the page has no "Capacity:" label at all,
    which means "unknown", not "no capacity" -- the caller keeps the old value.
    """
    text = soup.get_text(separator="\n")
    cap = re.search(r"Capacity:[ \t]*([\d.]*)", text)
    per = re.search(r"Periodicity:[ \t]*([\d.]*)[ \t]*days?", text)
    return (
        cap.group(1) if cap else "",
        per.group(1) if per else "",
        bool(cap),
    )


def write_capacity_cache(fetched, scraped_date, path=CAPACITY_CACHE):
    """
    Merge freshly read capacities into the cache and rewrite it.

    `fetched` maps customer_id -> (capacity, periodicity_days, label_found).
    Customers not fetched this run (a page error) and pages with no Capacity
    label keep their previous row, so one bad night never blanks a capacity.
    """
    rows = {}
    if os.path.exists(path):
        with open(path, newline="") as f:
            for row in csv.DictReader(f):
                rows[int(row["customer_id"])] = {k: row.get(k, "") for k in CAPACITY_FIELDS}

    labelled = sum(1 for *_, found in fetched.values() if found)
    if fetched and labelled / len(fetched) < CAPACITY_MIN_LABEL_SHARE:
        print(f"\nWARNING: only {labelled}/{len(fetched)} customer pages show a "
              f"Capacity label; {path} left unchanged.")
        return

    changed = 0
    for cid, (capacity, periodicity, found) in fetched.items():
        if not found:
            continue
        old = rows.get(cid, {})
        if old.get("capacity", "") != capacity:
            changed += 1
        rows[cid] = {"customer_id": cid, "capacity": capacity,
                     "periodicity_days": periodicity, "scraped_date": scraped_date}

    with open(path, "w", newline="") as f:
        writer = csv.DictWriter(f, fieldnames=CAPACITY_FIELDS)
        writer.writeheader()
        for cid in sorted(rows):
            writer.writerow(rows[cid])
    print(f"Capacities: {labelled} read, {changed} changed -> {path}")


def write_non_pickups(fetched, path=NON_PICKUP_FILE):
    """
    Merge freshly read non-pickup entries (is_non_pickup) into NON_PICKUP_FILE and rewrite it.

    `fetched` maps customer_id -> list of entries for every customer whose
    page loaded this run (an empty list is a real "none"). Those customers'
    rows are replaced wholesale; a customer whose page failed keeps its old
    rows, so one bad night never erases history.
    """
    rows = []
    if os.path.exists(path):
        with open(path, newline="") as f:
            rows = [r for r in csv.DictReader(f) if int(r["customer_id"]) not in fetched]
    for entries in fetched.values():
        rows.extend(entries)

    rows.sort(key=lambda r: (int(r["customer_id"]), r["date"], int(r["qty"])))
    with open(path, "w", newline="") as f:
        writer = csv.DictWriter(f, fieldnames=NON_PICKUP_FIELDS)
        writer.writeheader()
        writer.writerows(rows)
    print(f"Non-pickup entries: {sum(len(v) for v in fetched.values())} read "
          f"for {len(fetched)} customers -> {path}")


def parse_collections(soup, customer, non_pickups=None):
    """
    Parse both data formats on customer pages:
      NEW (2021+):    "10/24/2025 : 65"
      OLD (pre-2021): year-header "### 2019" then "Dec 22 : 80"
    Non-pickups (is_non_pickup: 0-3, and a 7 from CLOSING_FROM) are never returned as records. When a list is
    passed as `non_pickups`, each of them is appended to it as
    {"customer_id", "date", "qty"} instead of being discarded.
    """
    records = []
    text = soup.get_text(separator="\n")
    city = extract_city_from_page(soup, customer)

    def make_record(date, qty):
        if is_non_pickup(qty, date.strftime("%Y-%m-%d")):
            if non_pickups is not None:
                non_pickups.append({"customer_id": customer["customer_id"],
                                    "date": date.strftime("%Y-%m-%d"), "qty": qty})
            return None
        return {
            "customer_id": customer["customer_id"],
            "name": customer["name"],
            "city": city,
            "county": _customer_county(city, customer["customer_id"]),
            "date": date,
            "year": date.year,
            "month": date.strftime("%Y-%m"),
            "gallons": qty,
            # True/False when scraped live; stays None if the caller did not
            # stamp the customer (never inferred from collection history).
            "is_active": customer.get("is_active"),
        }

    years_covered = set()
    seen = set()

    # NEW FORMAT: MM/DD/YYYY : number
    for match in re.finditer(r"(\d{1,2}/\d{1,2}/\d{4})\s*:\s*(\d+)", text):
        date_str, qty_str = match.group(1), match.group(2)
        qty = int(qty_str)
        try:
            date = datetime.strptime(date_str, "%m/%d/%Y")
        except ValueError:
            continue
        years_covered.add(date.year)
        key = (date_str, qty_str)
        if key in seen:
            continue
        seen.add(key)
        rec = make_record(date, qty)
        if rec:
            records.append(rec)

    # OLD FORMAT: ### YEAR header + "Dec 22 : 80" lines
    current_year = None
    for line in text.splitlines():
        line = line.strip()
        ymatch = re.match(r"^#{0,3}\s*(20\d{2}|19\d{2})\s*$", line)
        if ymatch:
            current_year = int(ymatch.group(1))
            continue
        if current_year is None or current_year in years_covered:
            continue
        omatch = re.match(
            r"^(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)"
            r"\s+(\d{1,2})\s*:\s*(\d+)$",
            line,
        )
        if omatch:
            mon_str, day_str, qty_str = omatch.groups()
            qty = int(qty_str)
            try:
                date = datetime(current_year, MONTH_MAP[mon_str], int(day_str))
            except ValueError:
                continue
            rec = make_record(date, qty)
            if rec:
                records.append(rec)

    return records


def scrape_all():
    session = requests.Session()
    session.headers.update({"User-Agent": "OilCollectionScraper/1.0"})

    print("Fetching active customer list...")
    soup = get_soup(LIST_URL, session, LIST_PAGE_WAITS)
    active = parse_customers(soup)
    print(f"   Found {len(active)} active customers.")

    print("Fetching inactive customer list...")
    isoup = get_soup(INACTIVE_URL, session, LIST_PAGE_WAITS)
    inactive = parse_customers(isoup)
    print(f"   Found {len(inactive)} inactive customers.")

    seen_ids = {c["customer_id"] for c in active}
    inactive_only = [c for c in inactive if c["customer_id"] not in seen_ids]
    print(f"   {len(inactive_only)} inactive-only customers to add.")

    customers = active + inactive_only
    customers += unlisted_customers({c["customer_id"] for c in customers})
    check_customer_lists(active, customers)

    # Stamp the source-site status onto each customer so it reaches the records
    # (and therefore the CSV and the JSON), instead of only the progress log.
    # A customer on both lists counts as active.
    for cust in customers:
        cust["is_active"] = cust["customer_id"] in seen_ids

    print(f"\nScraping {len(customers)} total customers...\n")

    all_records = []
    unresolved_city_ids = []
    capacities = {}
    non_pickups = {}
    failed = {}   # customer_id -> is_active, for each page that did not load

    for i, cust in enumerate(customers, 1):
        tag = "active  " if cust["is_active"] else "INACTIVE"
        url = f"{BASE_URL}/customer.php?id={cust['customer_id']}"
        try:
            csoup = get_soup(url, session)
            entries = []
            records = parse_collections(csoup, cust, entries)
            all_records.extend(records)
            capacities[cust["customer_id"]] = parse_capacity(csoup)
            non_pickups[cust["customer_id"]] = entries

            resolved_city = records[0]["city"] if records else extract_city_from_page(csoup, cust)
            if not resolved_city or resolved_city not in COUNTY_MAP:
                unresolved_city_ids.append((cust["customer_id"], cust["name"], resolved_city))

            status = f"{len(records)} records"
            if resolved_city:
                status += f", city={resolved_city}"
            else:
                status += ", city=UNRESOLVED"

            print(
                f"  [{i:>3}/{len(customers)}] [{tag}] "
                f"{cust['name'][:38]:<38} -> {status}"
            )
        except Exception as e:
            print(f"  [{i:>3}/{len(customers)}] ERROR for {cust['name']}: {e}")
            failed[cust["customer_id"]] = cust["is_active"]
        time.sleep(DELAY_SEC)

    if unresolved_city_ids:
        print("\nWARNING: could not confidently resolve town for these customers:")
        for cid, name, city in unresolved_city_ids:
            print(f"  - {cid}: {name} -> {city or 'UNRESOLVED'}")

    write_capacity_cache(capacities, datetime.now(VERMONT_TZ).strftime("%Y-%m-%d"))
    write_non_pickups(non_pickups)

    return keep_failed_pickups(pd.DataFrame(all_records), failed)


# A scrape that comes back much smaller than the last good one is refused, not
# published (Sarge, 2026-12-13). Jamaal's site can answer with a page that loads but
# lists only some customers; publishing that would drop them from the dashboard, and
# the database sync would mark them inactive and delete their last 90 days of pickups.
# A refused scrape fails the run before anything is written or synced, so GitHub
# emails and the site keeps its last good data. When a drop is real (Jamaal removed
# customers), run the nightly by hand with "Allow a smaller scrape" ticked.
MIN_ACTIVE_SHARE = 0.85    # tonight's active list against the active customers last committed
MAX_MISSING_CUSTOMERS = 10 # customers with history last night but on neither list tonight
MIN_WINDOW_SHARE = 0.90    # pickups in the last committed 90 days, tonight against then


class ScrapeRefused(SystemExit):
    pass


def _shrink_allowed():
    return os.environ.get("ALLOW_SHRINK", "").lower() == "true"


def _refuse(problems):
    print("\nREFUSED: tonight's scrape is much smaller than the last good one:")
    for p in problems:
        print(f"  - {p}")
    print("Nothing was written. If Jamaal really removed these, run the nightly by hand "
          "with \"Allow a smaller scrape\" ticked.")
    raise ScrapeRefused(1)


def check_customer_lists(active, customers, path="oil_collections_raw.csv"):
    """Refuse lists that lost many customers since the committed CSV (see above)."""
    if _shrink_allowed() or not os.path.exists(path):
        return
    old = pd.read_csv(path, usecols=["customer_id", "is_active"])
    old_active = set(old.loc[old["is_active"].astype(str).str.lower() == "true", "customer_id"])
    tonight = {c["customer_id"] for c in customers}
    missing = sorted(set(old["customer_id"]) - tonight)
    problems = []
    if old_active and len(active) < MIN_ACTIVE_SHARE * len(old_active):
        problems.append(f"the active list has {len(active)} customers; the last good one had "
                        f"{len(old_active)} with pickups")
    if len(missing) > MAX_MISSING_CUSTOMERS:
        problems.append(f"{len(missing)} customers with pickups are on neither list, "
                        f"e.g. {missing[:10]}")
    if problems:
        _refuse(problems)


def check_pickup_window(df, path="oil_collections_raw.csv"):
    """Refuse a scrape holding far fewer pickups in the last committed 90 days."""
    if _shrink_allowed() or not os.path.exists(path):
        return
    old = pd.read_csv(path, usecols=["customer_id", "date"], parse_dates=["date"])
    if old.empty:
        return
    end = old["date"].max()
    start = end - pd.Timedelta(days=90)
    before = int(((old["date"] > start) & (old["date"] <= end)).sum())
    dates = pd.to_datetime(df["date"], errors="coerce")
    now = int(((dates > start) & (dates <= end)).sum())
    if before and now < MIN_WINDOW_SHARE * before:
        _refuse([f"{now} pickups between {start:%Y-%m-%d} and {end:%Y-%m-%d}; "
                 f"the last good scrape had {before}"])


def keep_failed_pickups(df, failed, path="oil_collections_raw.csv"):
    """
    Add back the committed pickups of every customer whose page failed to load
    this run (`failed`: customer_id -> is_active from tonight's lists), as
    write_non_pickups does for the codes. Without this, one timed-out page
    dropped that customer's whole history from the CSV and the dashboard for a
    night, and the database sync deleted its mirrored pickups in the window.
    """
    if not failed or not os.path.exists(path):
        return df
    old = pd.read_csv(path, parse_dates=["date"])
    old = old[old["customer_id"].isin(list(failed))].drop(columns=["geo_town"], errors="ignore")
    if old.empty:
        return df
    old["is_active"] = old["customer_id"].map(failed)
    print(f"Kept {len(old)} committed pickups for {old['customer_id'].nunique()} customer(s) "
          f"whose page failed to load: {sorted(failed)}")
    return pd.concat([df, old], ignore_index=True) if not df.empty else old.reset_index(drop=True)

# ─────────────────────────────────────────────
# REPORTING HELPERS
# ─────────────────────────────────────────────

def make_pivot(df, row_col, col_col, columns=None):
    """Cross-tab pivot with row and column totals."""
    pivot = (
        df.groupby([row_col, col_col])["gallons"]
        .sum().unstack(fill_value=0).sort_index()
    )
    if columns is not None:
        pivot = pivot.reindex(columns=columns, fill_value=0)
    pivot.loc["TOTAL"] = pivot.sum()
    pivot["ROW_TOTAL"] = pivot.sum(axis=1)
    return pivot


# Theme regions a person ticks on the customer page; the composites follow.
SITE_THEMES = ("Ski Slopes", "Summer Snack Stops")


def region_labels(row):
    """
    Every region a row belongs to (CUSTOM_REGIONS), with the customer page's
    edits applied (Sarge, 2026-11-02): a site region replaces the geographic
    (REGION_TOWNS) ones, site themes replace SITE_THEMES ("none" = neither),
    and the composites are re-read from the result. 'Other' when none.
    """
    matched = [name for name, fn in CUSTOM_REGIONS if fn(row)]
    try:
        edit = SITE_EDITS.get(int(row["customer_id"]))
    except (TypeError, ValueError, KeyError):
        edit = None
    if edit and (edit.get("region") or edit.get("themes")):
        if edit.get("region"):
            matched = [m for m in matched if m not in REGION_TOWNS] + [edit["region"]]
        if edit.get("themes"):
            chosen = [] if edit["themes"] == "none" else edit["themes"].split(";")
            matched = [m for m in matched if m not in SITE_THEMES] + [t for t in SITE_THEMES if t in chosen]
        matched = [m for m in matched if m not in COMPOSITE_REGIONS]
        if "South" in matched or "Southern Ski Slopes" in matched:
            matched.append("South/Ski Combined")
        if "Ski Slopes" in matched or "Summer Snack Stops" in matched:
            matched.append("Winter/Summer Combined")
        order = {name: i for i, name in enumerate(REGION_NAMES)}
        matched = sorted(set(matched), key=lambda m: order.get(m, len(order)))
    return matched or [OTHER_REGION]


def assign_region_labels(df):
    """
    Add a 'region' column to df using region_labels (CUSTOM_REGIONS matchers
    plus the customer page's region edits). A row may match multiple regions —
    it gets ALL matching labels. Rows matching no region are labeled 'Other'.
    """
    rows = []
    for _, row in df.iterrows():
        matched = region_labels(row)
        for label in matched:
            r = row.to_dict()
            r["region"] = label
            rows.append(r)
    return pd.DataFrame(rows)


def make_subregion_tables(sub_df):
    monthly = (
        sub_df.groupby("month")["gallons"].sum()
        .reset_index().rename(columns={"month": "Month", "gallons": "Gallons"})
        .sort_values("Month").reset_index(drop=True)
    )
    monthly.loc[len(monthly)] = ["TOTAL", monthly["Gallons"].sum()]

    yearly = (
        sub_df.groupby("year")["gallons"].sum()
        .reset_index().rename(columns={"year": "Year", "gallons": "Gallons"})
        .sort_values("Year").reset_index(drop=True)
    )
    # Year is a whole number until the TOTAL row: make it a mixed column first, or
    # pandas 4 refuses to put a word in a number column (a warning in pandas 3).
    yearly["Year"] = yearly["Year"].astype(object)
    yearly.loc[len(yearly)] = ["TOTAL", yearly["Gallons"].sum()]

    return monthly, yearly

# ─────────────────────────────────────────────
# MAIN REPORT BUILDER
# ─────────────────────────────────────────────

def build_reports(df):
    if df.empty:
        print("No data collected.")
        return

    df.to_csv("oil_collections_raw.csv", index=False)
    print(f"\nRaw data: {len(df)} records -> oil_collections_raw.csv")

    df_region = assign_region_labels(df)
    df_region_named = df_region[df_region["region"].isin(REGION_NAMES)].copy()

    # Same order the website uses: current-year gallons, highest first.
    ordered_regions = region_display_order(df_region)

    with pd.ExcelWriter("oil_collection_report.xlsx", engine="openpyxl") as writer:
        make_pivot(df, "month", "city").to_excel(writer, sheet_name="Monthly by Town")
        make_pivot(df, "month", "county").to_excel(writer, sheet_name="Monthly by County")
        make_pivot(df_region, "month", "region").to_excel(writer, sheet_name="Monthly by Region")

        make_pivot(df, "year", "city").to_excel(writer, sheet_name="Yearly by Town")
        make_pivot(df, "year", "county").to_excel(writer, sheet_name="Yearly by County")
        make_pivot(df_region, "year", "region").to_excel(writer, sheet_name="Yearly by Region")

        # Per-calendar-year sheets: monthly x REGION (not county)
        for year in sorted(df["year"].unique()):
            ydf = df_region_named[df_region_named["year"] == year]
            make_pivot(ydf, "month", "region", columns=ordered_regions).to_excel(
                writer,
                sheet_name=str(year),
            )

        # Individual subregion detail sheets. Region display names may contain
        # characters Excel rejects in a sheet title, so the workbook uses the
        # sanitized names while the JSON and the website keep the real ones.
        sheet_titles = region_sheet_names()
        labels = df.apply(region_labels, axis=1)   # once: the matchers are per row
        for region_name in ordered_regions:
            mask = labels.apply(lambda found, name=region_name: name in found)
            sub = df[mask]
            if sub.empty:
                print(f"  WARNING: no data matched for '{region_name}'")
                continue

            sheet_name = sheet_titles[region_name]
            monthly, yearly = make_subregion_tables(sub)
            monthly.to_excel(writer, sheet_name=sheet_name, index=False, startrow=0)
            yearly.to_excel(writer, sheet_name=sheet_name, index=False, startrow=len(monthly) + 2)

            print(
                f"  Sheet '{sheet_name}': {len(sub):,} records, "
                f"{sub['gallons'].sum():,} total gallons"
            )

    print("\nExcel report saved: oil_collection_report.xlsx")

    print("\n" + "=" * 55)
    print("YEARLY GRAND TOTALS")
    print("=" * 55)
    print(df.groupby("year")["gallons"].sum().to_string())

    print("\n" + "=" * 55)
    print("YEARLY TOTALS BY COUNTY")
    print("=" * 55)
    yr = df.groupby(["year", "county"])["gallons"].sum().unstack(fill_value=0)
    yr["TOTAL"] = yr.sum(axis=1)
    print(yr.to_string())
    
    
def records(frame):
    """
    DataFrame -> list of dicts using plain Python types.

    json.dump below is called with default=str, so any value it cannot natively
    serialize gets stringified. A leftover numpy int64 would therefore be
    written as "26530" instead of 26530, which quietly breaks any consumer doing
    arithmetic on it. Coerce to native types here so that cannot happen.
    """
    rows = frame.to_dict(orient="records")
    for row in rows:
        for key, value in row.items():
            if value is pd.NA or value is None:
                row[key] = None
            elif hasattr(value, "item"):        # numpy scalar
                row[key] = value.item()
    return rows


def compute_projection(df):
    """
    Project the current year's counted gallons from the pace so far.

    Compares against the PRORATED previous year rather than the previous year's
    same-day total, so a partial month is scaled by how much of it has elapsed:

        previousProratedYTD  = previousThroughPriorMonth
                               + (dayOfMonth / daysInMonth) * previousSameMonthTotal
        projectedCurrentYear = previousYearFull / previousProratedYTD * currentYTD

    Anchored to the latest collection date in the data, NOT today's real date,
    so a scrape that has not run for a few days does not drag the projection
    down as though nothing were collected.

    Returns None when there is no usable prior year to compare against.
    """
    if df.empty:
        return None

    latest = pd.to_datetime(df["date"]).max()
    current_year = int(latest.year)
    previous_year = current_year - 1

    current_rows = df[df["year"] == current_year]
    previous_rows = df[df["year"] == previous_year]
    if current_rows.empty or previous_rows.empty:
        return None

    month = int(latest.month)
    day = int(latest.day)
    days_in_month = calendar.monthrange(previous_year, month)[1]

    current_ytd = int(current_rows["gallons"].sum())
    previous_year_full = int(previous_rows["gallons"].sum())

    prior_months = previous_rows[
        pd.to_datetime(previous_rows["date"]).dt.month < month
    ]
    previous_through_prior_month = int(prior_months["gallons"].sum())

    same_month = previous_rows[
        pd.to_datetime(previous_rows["date"]).dt.month == month
    ]
    previous_same_month_total = int(same_month["gallons"].sum())

    previous_prorated_ytd = (
        previous_through_prior_month
        + (day / days_in_month) * previous_same_month_total
    )

    # Guard against a prior year with nothing to compare against.
    if previous_prorated_ytd <= 0 or previous_year_full <= 0:
        return None

    projected = previous_year_full / previous_prorated_ytd * current_ytd

    return {
        "latest_data_date": latest.strftime("%Y-%m-%d"),
        "current_year": current_year,
        "previous_year": previous_year,
        "current_ytd": current_ytd,
        "previous_year_full": previous_year_full,
        "previous_through_prior_month": previous_through_prior_month,
        "previous_same_month_total": previous_same_month_total,
        "previous_prorated_ytd": round(previous_prorated_ytd, 2),
        "projected_current_year": int(round(projected)),
        "percent_vs_previous_year": round(projected / previous_year_full - 1, 6),
    }


def compute_customer_lifecycle(df):
    """
    One row per customer describing their qualifying-pickup lifecycle.

    Every row in df is already a qualifying pickup: EMPTY_QTYS strips 0/1/2/3 at
    parse time, so everything retained is an oil pickup of 4+ gallons. That
    means "first/last pickup" here is precisely "first/last QUALIFYING pickup",
    and the pages must label it that way.

    lost_year is set when the customer is either off the source-site active list
    or still on it but dormant since DORMANT_CUTOFF. It is the year of their
    LAST qualifying pickup, which may be long before they were marked inactive.
    """
    if df.empty:
        return []

    dates = pd.to_datetime(df["date"]).dt.strftime("%Y-%m-%d")
    work = df.assign(_date=dates)

    customers = []

    for cid, group in work.groupby("customer_id"):
        first = group["_date"].min()
        last = group["_date"].max()
        row = group.iloc[0]

        is_active = row["is_active"]
        if pd.isna(is_active):
            is_active = None
        else:
            is_active = bool(is_active)

        # Two independent ways to be "lost". Recorded separately so the year
        # page can explain WHY a customer appears in the list.
        source_inactive = is_active is False
        dormant_active = is_active is True and last < DORMANT_CUTOFF

        if source_inactive:
            lost_reason = "Source-site inactive"
        elif dormant_active:
            lost_reason = "Dormant active-list"
        else:
            lost_reason = None

        customers.append({
            "customer_id": int(cid),
            "name": site_name(cid, row["name"]),
            "city": row["city"],
            "geo_town": row["geo_town"],
            # The town to SHOW: the official town, else an out-of-state place
            # from OUT_OF_STATE_BY_CUSTOMER, else the site's city. The
            # projection builder (and through it the Ops pages) reads this.
            "town": (row["geo_town"] or _out_of_state_place(cid) or row["city"] or ""),
            "county": row["county"],
            "is_active": is_active,
            "gallons": int(group["gallons"].sum()),
            "pickups": int(len(group)),
            "first_qualifying_pickup": first,
            "last_qualifying_pickup": last,
            "gained_year": int(first[:4]),
            "lost_year": int(last[:4]) if lost_reason else None,
            "lost_reason": lost_reason,
        })

    customers.sort(key=lambda c: -c["gallons"])
    return customers


def compute_lifecycle_by_year(df, customers):
    """
    Places serviced / gained / lost / net per calendar year.

      places_serviced — unique customers with 1+ qualifying pickup that year
      gained          — customers whose FIRST qualifying pickup was that year
      lost            — customers whose LAST qualifying pickup was that year AND
                        who are source-site inactive or dormant-active
      net             — gained - lost
    """
    if df.empty:
        return []

    served = df.groupby("year")["customer_id"].nunique()

    gained = {}
    lost = {}
    for c in customers:
        gained[c["gained_year"]] = gained.get(c["gained_year"], 0) + 1
        if c["lost_year"] is not None:
            lost[c["lost_year"]] = lost.get(c["lost_year"], 0) + 1

    rows = []
    for year in sorted(served.index):
        y = int(year)
        g = int(gained.get(y, 0))
        l = int(lost.get(y, 0))
        rows.append({
            "year": y,
            "places_serviced": int(served.loc[year]),
            "gained": g,
            "lost": l,
            "net": g - l,
        })

    return rows


def compute_history(df, customers):
    """
    Eras, businesses and retention from customer_eras.csv (customer_eras.py).
    Counted in businesses, not accounts: a successor on an old account is a
    gain and its predecessor a handover, never a loss.
    """
    dates = pd.to_datetime(df["date"]).dt.strftime("%Y-%m-%d")
    records = zip(df["customer_id"].astype(int), dates, df["gallons"].astype(int))
    history = customer_eras.compute_history(customers, records, current_calendar_year())
    for problem in history["problems"]:
        print(f"   customer_eras: {problem}")
    return history


def compute_region_customers(df_region):
    """
    Which customer ids belong to each region.

    Derived from the same CUSTOM_REGIONS matchers used by the Excel report, so
    the website cannot drift from it. Regions are NOT exclusive — a customer
    matching two regions appears under both.
    """
    return {
        str(region): sorted(int(c) for c in group["customer_id"].unique())
        for region, group in df_region.groupby("region")
    }


def compute_region_stats(df_region):
    """
    Customer and active-customer counts per region.

    Regions are NOT exclusive — a customer matching two regions is counted in
    both — so these counts do not sum to the company total. That matches the
    existing Excel behavior and is intentional.
    """
    stats = {}

    for region, group in df_region.groupby("region"):
        by_customer = group.drop_duplicates("customer_id")
        active = by_customer["is_active"]

        stats[str(region)] = {
            "customers": int(len(by_customer)),
            # Source-site status only. Never inferred from pickup recency.
            # None when the scrape has not captured status yet.
            "active": int((active == True).sum()) if active.notna().any() else None,
        }

    return stats


def export_json(df):
    """Export clean JSON for the website to consume."""

    # Monthly totals by town, grouped by official GeoJSON town name so the
    # heatmap can match them. Rows with no Vermont town (out-of-state, or a
    # place we could not confidently resolve) are excluded from the map data —
    # they remain in the raw CSV and in the county summary below.
    mappable = df[df["geo_town"] != ""]
    monthly_town = (
        mappable.groupby(["month", "geo_town"])["gallons"]
        .sum()
        .reset_index()
    )
    # 'city' is kept as a backward-compatible alias of 'geo_town' so an older
    # cached copy of index.html keeps working. Safe to drop once cache-busting
    # is in place (Phase 3).
    monthly_town["city"] = monthly_town["geo_town"]


    # Monthly totals by county
    monthly_county = (
        df.groupby(["month", "county"])["gallons"]
        .sum()
        .reset_index()
    )
    
    # Yearly totals
    yearly = (
        df.groupby("year")["gallons"]
        .sum()
        .reset_index()
    )
    
    # Grand total per month, across every record including out-of-state ones,
    # so sum(monthly_totals) reconciles exactly to all_time_total.
    monthly_totals = (
        df.groupby("month")["gallons"]
        .sum()
        .reset_index()
    )

    # Regions. IMPORTANT: assign_region_labels is deliberately NOT exclusive —
    # a record matching two regions is emitted once per region, and anything
    # matching none lands in "Other". Region gallons therefore SUM TO MORE than
    # all_time_total. That is the existing Excel behavior and is intentional;
    # do not "fix" it by forcing one region per record.
    df_region = assign_region_labels(df)
    monthly_region = (
        df_region.groupby(["month", "region"])["gallons"]
        .sum()
        .reset_index()
    )
    yearly_region = (
        df_region.groupby(["year", "region"])["gallons"]
        .sum()
        .reset_index()
    )

    # Per-customer lifecycle, shared by the summary below and the detail file.
    customers = compute_customer_lifecycle(df)
    history = compute_history(df, customers)

    # Current year month-by-month
    current_year = current_calendar_year()
    current = df[df["year"] == current_year]

    output = {
        "last_updated":    datetime.now(VERMONT_TZ).isoformat(timespec="seconds"),
        "monthly_by_town": records(monthly_town),
        "monthly_by_county": records(monthly_county),
        "yearly_totals":   records(yearly),
        "all_time_total":  int(df["gallons"].sum()),
        "current_year_total": int(current["gallons"].sum()),
        "customer_count":  int(df["customer_id"].nunique()),
        # Gallons excluded from the Vermont map (out-of-state / unresolved).
        # Reported so the map total can be reconciled against all_time_total.
        "unmapped_total":  int(df[df["geo_town"] == ""]["gallons"].sum()),

        # ── added in Phase 2 so future pages can be built from this file ──
        "monthly_totals":    records(monthly_totals),
        # Before the source site's records: NOT in any total above (load_early_totals).
        "early_totals":      load_early_totals(),
        "monthly_by_region": records(monthly_region),
        "yearly_by_region":  records(yearly_region),
        # The named regions, ordered by current-year gallons, highest first.
        # Excludes the catch-all (OTHER_REGION), which still appears in the
        # region summaries above and is appended after these by region.html.
        "region_names":      region_display_order(df_region, current_year),
        # The catch-all's name ("Falcor" since 2026-11-30, "Other" before).
        "other_region":      OTHER_REGION,
        # Which of those names are theme overlays rather than places. Exported so
        # the homepage can leave them out of Top Regions — where they would rank
        # beside the regions they are drawn from — without hardcoding a name.
        "theme_regions":     list(THEME_REGIONS),
        # What each region contains, for the "Includes:" line on region.html.
        # Built from REGION_TOWNS so the page cannot drift from the matchers.
        "region_descriptions": region_descriptions(),
        # Town -> region, copied into oil_projections.json for the Ops pages.
        "town_regions":      town_regions(),
        # Per-record detail lives in its own file so the homepage does not have
        # to download ~4.7 MB it never reads. Fetch it only when a page needs it.
        "collections_file":  COLLECTIONS_JSON,
        "collections_count": int(len(df)),
        "out_of_state_total": int(
            df[df["county"].str.startswith("Out-of-State", na=False)]["gallons"].sum()
        ),

        # ── added in Phase 4B ──
        # Source-site active customers. None if a scrape has not captured
        # status yet; the page then says so rather than showing a wrong number.
        "active_customer_count": (
            int(df.drop_duplicates("customer_id")["is_active"].eq(True).sum())
            if df["is_active"].notna().any() else None
        ),
        # Month-prorated projection for the current year. None when there is no
        # usable prior year to compare against.
        "projection": compute_projection(df),
        # Per-region customer and active-customer counts. Not additive: regions
        # are not exclusive.
        "region_stats": compute_region_stats(df_region),

        # ── added in Phase 4C ──
        # Places serviced / gained / lost / net per year. Small enough to live
        # in the summary file; the per-customer detail behind it ships with
        # oil_collections.json so the homepage does not pay for it.
        "lifecycle_by_year": compute_lifecycle_by_year(df, customers),
        "dormant_cutoff": DORMANT_CUTOFF,
        # Region membership by customer id, from the same matchers the Excel
        # report uses. Regions are not exclusive.
        "region_customers": compute_region_customers(df_region),

        # ── customer eras (customer_eras.csv) ──
        # Retention counted in businesses: gained (new site / successor),
        # ended by reason, churn = lost / active on 1 January.
        "retention_by_year": history["retention_by_year"],
        "retention_summary": history["retention_summary"],
    }

    with open("oil_data.json", "w") as f:
        json.dump(output, f, indent=2, default=str)

    print("Exported oil_data.json")


def load_early_totals(path=EARLY_TOTALS_CSV):
    """
    April 2013 to December 2014, before the source site's records. Exported beside the other
    totals, never inside them: monthly_totals, yearly_totals and all_time_total stay equal to the
    sum of the pickup records, and nothing per customer, town or region (projections, retention,
    seasonality) sees these months. The dashboard and year.html add them for display.
    """
    early = pd.read_csv(path)
    return records(early[["month", "gallons", "pickups"]])


def export_collections(df):
    """
    Export every individual collection record to its own JSON file.

    Kept separate from oil_data.json on purpose: this is roughly 4.7 MB and the
    homepage does not use it. Detail pages can fetch it on demand.

    Out-of-state rows ARE included — raw collections keep everything. Only the
    map-facing summaries in export_json filter them out.
    """
    detail = df.copy()
    # 'date' is a datetime; without this it would serialize as
    # "2026-06-13 00:00:00" instead of a plain calendar date.
    detail["date"] = pd.to_datetime(detail["date"]).dt.strftime("%Y-%m-%d")

    columns = [
        "customer_id",   # source-site id
        "name",          # customer name as shown on the source site
        "city",          # ORIGINAL raw scraped city/village, never rewritten
        "geo_town",      # normalized official VT town ("" when unmappable)
        "county",
        "date",
        "year",
        "month",
        "gallons",
        "is_active",     # source-site status; null until a scrape captures it
    ]
    detail = detail[columns]

    lifecycle = compute_customer_lifecycle(df)
    output = {
        "last_updated": datetime.now(VERMONT_TZ).isoformat(timespec="seconds"),
        "count": int(len(detail)),
        # Per-customer lifecycle travels with the detail file rather than the
        # summary, so the homepage never downloads it.
        "customers": lifecycle,
        "dormant_cutoff": DORMANT_CUTOFF,
        "records": detail.to_dict(orient="records"),
    }

    with open(COLLECTIONS_JSON, "w") as f:
        # Compact separators keep this near 4.7 MB instead of 6.3 MB.
        json.dump(output, f, separators=(",", ":"), default=str)

    size_mb = os.path.getsize(COLLECTIONS_JSON) / 1_000_000
    print(f"Exported {COLLECTIONS_JSON} ({len(detail):,} records, {size_mb:.1f} MB)")
    export_ops_pickups(output)


def export_ops_pickups(output):
    """
    ops_pickups.json: the same records as oil_collections.json, for the Ops pages
    (customer page Collections, Calendar). Every record's name is its roster name, so
    only customer, date and gallons travel, in the record order of the big file.
    """
    pickups = {}
    for r in output["records"]:
        pickups.setdefault(str(r["customer_id"]), []).extend([r["date"], r["gallons"]])
    ops = {
        "last_updated": output["last_updated"],
        "count": output["count"],
        "customers": output["customers"],
        "pickups": pickups,
    }
    with open(OPS_PICKUPS_JSON, "w") as f:
        json.dump(ops, f, separators=(",", ":"), default=str)
    size_mb = os.path.getsize(OPS_PICKUPS_JSON) / 1_000_000
    print(f"Exported {OPS_PICKUPS_JSON} ({size_mb:.1f} MB)")

HISTORY_JSON = "customer_history.json"


def export_history(df):
    """
    customer_history.json: the businesses (every one, gallons first) and the
    eras of every account in customer_eras.csv. An account with no rows there
    is one era, the whole account, so it is not repeated. Pickups stay in
    oil_collections.json; an era is a date window over its account's records.
    About 0.3 MB, so the customer page can load it beside the records.
    """
    history = compute_history(df, compute_customer_lifecycle(df))
    output = {
        "last_updated": datetime.now(VERMONT_TZ).isoformat(timespec="seconds"),
        "eras_file": os.path.basename(customer_eras.ERAS_FILE),
        "end_reasons": list(customer_eras.END_REASONS) + ["unknown"],
        "eras": [e for e in history["eras"] if e["registered"]],
        "businesses": history["businesses"],
        "problems": history["problems"],
    }
    with open(HISTORY_JSON, "w") as f:
        json.dump(output, f, separators=(",", ":"), default=str)
    print(f"Exported {HISTORY_JSON} ({len(history['businesses']):,} businesses, "
          f"{len(output['eras'])} registered eras, {len(history['problems'])} problem(s))")

# ─────────────────────────────────────────────
# MAIN
# ─────────────────────────────────────────────

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Oil Collection Scraper")
    parser.add_argument(
        "--rescrape",
        action="store_true",
        help="Force a fresh scrape instead of loading the existing CSV."
    )
    args = parser.parse_args()

    print("Oil Collection Scraper")
    print("=" * 55)

    scraped = False
    if os.path.exists("oil_collections_raw.csv") and not args.rescrape:
        print("Loading existing oil_collections_raw.csv.")
        print("Use --rescrape to fetch fresh website data.\n")
        df = pd.read_csv("oil_collections_raw.csv", parse_dates=["date"])
    else:
        print("Fresh scrape requested.\n")
        df = scrape_all()
        scraped = True

    # Normalize town names and drop empty-quantity rows before anything is
    # written out, so the CSV, the Excel report and the JSON all agree.
    before = len(df)
    df = prepare_dataframe(df)
    if scraped:
        check_pickup_window(df)   # before anything is written
    print(f"\nPrepared {len(df):,} records ({before - len(df):,} empty-quantity rows dropped).")

    build_reports(df)
    export_json(df)
    export_collections(df)
    export_history(df)

    print("\nDone.")


    



