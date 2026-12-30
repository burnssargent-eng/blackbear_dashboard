#!/usr/bin/env python3
"""
Pickups and outgoing runs entered in Jamaal by habit after the switch
(2026-12-30), which would otherwise never reach this site: the Dec 29 route
(22 pickups, 900 gal) and a stillage run went in there only, on the last day
before it, and the Calendar showed the day blank.

Each night: Jamaal's days since SINCE against the site's own entries. Anything
Jamaal has and the site lacks fails the run, so GitHub emails; it writes
nothing anywhere. Only GETs, and only the calendar and report pages. Jamaal not
answering is a warning: its account is being cancelled. After UNTIL it does
nothing; delete it and its nightly step then.

    python3 jamaal_leftovers.py        # needs SUPABASE_SERVICE_KEY

The log is public: it prints days and counts, never names or gallons.
"""

import os
import re
import sys
from collections import Counter
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

import requests

from jamaal_outgoing import REPORT_URL, OutgoingParseError, parse_month
from jamaal_routes import BASE_URL, USER_AGENT
from supabase_sync import SUPABASE_URL, Db, SyncError

SINCE = date(2026, 12, 28)
UNTIL = date(2027, 1, 31)
DAY_URL = f"{BASE_URL}/calendar_detail.php"
PICKUP_RE = re.compile(r"customer\.php\?id=(\d+)['\"][^>]*>[^<]*</a>:\s*(\d+)")


def parse_day(html, day):
    """The customer ids with an entry on one calendar_detail.php page (a 0 is Jamaal's own, never a person's)."""
    if f"Collections for {day}" not in html:
        raise ValueError(f"not the day's page for {day}")
    return [int(cid) for cid, qty in PICKUP_RE.findall(html) if int(qty) != 0]


def missing_pickups(jamaal, site_rows):
    """{day: entries in Jamaal for a customer with nothing on the site that day}."""
    have = {(r["picked_on"], r["customer_id"]) for r in site_rows}
    out = {day: len({c for c in ids if (day, c) not in have}) for day, ids in jamaal.items()}
    return {day: n for day, n in out.items() if n}


def missing_outgoing(jamaal_days, rows):
    """{day: runs and volumes in Jamaal beyond the ones the database holds, from either site}."""
    out = {}
    for day, entry in jamaal_days.items():
        theirs = Counter({t: n for t, n in entry["stillage"].items()}) + Counter(f"g{g}" for g in entry["schmutz"])
        ours = {s: Counter((r["truck"] if r["kind"] == "stillage" else f"g{r['gallons']}")
                           for r in rows if r["day"] == day and r["source"] == s) for s in ("site", "jamaal")}
        n = sum((theirs - (ours["site"] | ours["jamaal"])).values())
        if n:
            out[day] = n
    return out


def main():
    today = datetime.now(ZoneInfo("America/New_York")).date()
    if today > UNTIL:
        print("Past the last day to check: nothing to do")
        return 0
    key = os.environ.get("SUPABASE_SERVICE_KEY")
    if not key:
        print("SUPABASE_SERVICE_KEY is not set")
        return 1
    days = [str(SINCE + timedelta(n)) for n in range((today - SINCE).days + 1)]
    web = requests.Session()
    web.headers["User-Agent"] = USER_AGENT
    try:
        pickups, outgoing = {}, {}
        for day in days:
            resp = web.get(DAY_URL, params={"startdate": day}, timeout=20)
            resp.raise_for_status()
            pickups[day] = parse_day(resp.text, day)
        for month in sorted({d[:7] for d in days}):
            resp = web.get(REPORT_URL, params={"startdate": f"{month}-01"}, timeout=20)
            resp.raise_for_status()
            outgoing.update({d: e for d, e in parse_month(resp.text).items() if d in days})
    except (requests.RequestException, OutgoingParseError, ValueError) as err:
        print(f"::warning::Jamaal could not be checked ({type(err).__name__}); expected once its account is closed")
        return 0
    try:
        db = Db(os.environ.get("SUPABASE_URL", SUPABASE_URL), key)
        site = db.select("collections", f"select=customer_id,picked_on&source=eq.site&picked_on=gte.{SINCE}&order=id")
        log = db.select("outgoing", f"select=day,kind,truck,gallons,source&day=gte.{SINCE}&order=id")
    except (SyncError, requests.RequestException) as err:
        print(f"::error::The database could not be read ({type(err).__name__})")
        return 1
    found = [f"{d}: {n} pickup(s) in Jamaal, not on the site" for d, n in sorted(missing_pickups(pickups, site).items())]
    found += [f"{d}: {n} outgoing entr{'y' if n == 1 else 'ies'} in Jamaal, not on the site"
              for d, n in sorted(missing_outgoing(outgoing, log).items())]
    for line in found:
        print(f"::error::{line}")
    if not found:
        print(f"Nothing entered in Jamaal since {SINCE} is missing here")
    return 1 if found else 0


if __name__ == "__main__":
    sys.exit(main())
