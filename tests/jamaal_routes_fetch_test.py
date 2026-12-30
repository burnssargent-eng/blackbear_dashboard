#!/usr/bin/env python3
"""
The routes refresh waits out a source site that does not answer (2026-12-16:
connect timeout at 7am, the one try failed the morning's refresh). A timed-out
or refused connection is tried again after each wait; an HTTP error is not.
No network: requests.get is replaced and nothing sleeps.

    python3 tests/jamaal_routes_fetch_test.py
"""
import os
import sys

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
sys.path.insert(0, ROOT)
os.chdir(ROOT)

import requests  # noqa: E402

import jamaal_routes as routes  # noqa: E402

fails = 0


def ok(cond, msg):
    global fails
    print(("ok   " if cond else "FAIL ") + msg)
    fails += not cond


class Page:
    def __init__(self, status=200):
        self.text = "<html></html>"
        self.status = status

    def raise_for_status(self):
        if self.status >= 400:
            raise requests.HTTPError(str(self.status))


def site(failures, status=200):
    """A fake requests.get that times out `failures` times, then answers."""
    calls = []

    def get(url, **kw):
        calls.append(url)
        if len(calls) <= failures:
            raise requests.exceptions.ConnectTimeout("timed out")
        return Page(status)
    return get, calls


real_get = requests.get
try:
    # Answers on the third try: waits 60 then 180 seconds.
    routes.requests.get, calls = site(2)
    slept = []
    text = routes.fetch("routes", sleep=slept.append)
    ok(text == "<html></html>" and slept == [60, 180] and len(calls) == 3,
       "a site that answers on the third try is read after waiting 60s and 180s")

    # Never answers: all three waits, then the timeout is raised (nothing written).
    routes.requests.get, calls = site(99)
    slept = []
    try:
        routes.fetch("routes", sleep=slept.append)
        ok(False, "a site that never answers raises")
    except requests.exceptions.ConnectTimeout:
        ok(slept == list(routes.FETCH_WAITS) and len(calls) == len(routes.FETCH_WAITS) + 1,
           "a site that never answers is tried after every wait, then raises")

    # An HTTP error is the site answering: no retry.
    routes.requests.get, calls = site(0, status=500)
    slept = []
    try:
        routes.fetch("routes", sleep=slept.append)
        ok(False, "an HTTP error raises")
    except requests.HTTPError:
        ok(slept == [] and len(calls) == 1, "an HTTP error raises at once, with no retry")
finally:
    routes.requests.get = real_get

ok(sum(routes.FETCH_WAITS) <= 15 * 60, "the waits add up to 15 minutes or less")

# A number in the customer's name is not its capacity (Good Measure read as 1,980 gal, not 200, 2026-12-29).
stop = lambda i, name, rest: (f'<li data="{i}"><input type="checkbox" value="{i}"><a href="customer.php?id={i}">{name}</a> {rest}</li>')
page = ('<form action="delete_routes.php"><div><h4>Central Vt 2</h4><ol id="14">'
        + stop(161, "GOOD MEASURE!!!!-(1980)", "(200) [-3]") + stop(151, "House of Tang", "(200) [-6]")
        + stop(9, "No figure (300)", "[4]") + "</ol><p>Assigned Capacity: 400</p></div></form>")
stops = routes.parse_routes(page)[0]["stops"]
ok([(s["capacity"], s["days_over"]) for s in stops] == [(200, -3), (200, -6), (None, 4)] and stops[0]["name"] == "GOOD MEASURE!!!!-(1980)",
   "a stop's capacity is the figure after its name, never one inside the name")

print(f"\n{fails} failed" if fails else "\nall passed")
sys.exit(1 if fails else 0)
