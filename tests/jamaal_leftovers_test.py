#!/usr/bin/env python3
"""jamaal_leftovers.py, no network. Run from the repo root: python3 tests/jamaal_leftovers_test.py"""

import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import jamaal_leftovers as jl  # noqa: E402

fails = 0


def ok(cond, msg):
    global fails
    print(("  ok   " if cond else "  FAIL ") + msg)
    fails += not cond


PAGE = ("<h3>Collections for 2026-12-29</h3><ul><li><a href='customer.php?id=151'>A &amp; B</a>: 25</li>"
        "<li><a href='customer.php?id=147'>C </a>: 1</li><li><a href='customer.php?id=9'>D</a>: 0</li></ul>")
ok(jl.parse_day(PAGE, "2026-12-29") == [151, 147], "a day's entries by customer; Jamaal's own 0 is skipped")
try:
    jl.parse_day("<html>closed</html>", "2026-12-29")
    ok(False, "another page is refused")
except ValueError:
    ok(True, "another page is refused, never read as an empty day")
site = [{"customer_id": 151, "picked_on": "2026-12-29"}, {"customer_id": 147, "picked_on": "2026-12-28"}]
ok(jl.missing_pickups({"2026-12-29": [151, 147], "2026-12-30": []}, site) == {"2026-12-29": 1},
   "only what the site lacks that day is reported")
run = {"stillage": {"mammabear": 2}, "schmutz": [600]}
row = lambda source, kind, truck=None, gallons=None: {"day": "d", "source": source, "kind": kind, "truck": truck, "gallons": gallons}
ok(jl.missing_outgoing({"d": run}, [row("site", "stillage", "mammabear")]) == {"d": 2}, "missing runs and volumes are counted")
ok(jl.missing_outgoing({"d": run}, [row("jamaal", "stillage", "mammabear"), row("jamaal", "stillage", "mammabear"),
                                    row("jamaal", "schmutz", None, 600), row("site", "stillage", "mammabear")]) == {},
   "a run held from either site is not missing")
print("all leftovers checks passed" if not fails else f"{fails} failed")
sys.exit(bool(fails))
