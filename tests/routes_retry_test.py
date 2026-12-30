#!/usr/bin/env python3
"""
The morning routes get two later tries (2026-12-20: Jamaal's site timed out from
7:00 to 7:12, and nothing ran again until the next morning). Checks that the
database's retries pass retry=true at 7:30 and 8:15 Vermont time, and that
refresh-routes.yml takes that input and skips a retry after a good run today,
while the 7am run and a run by hand always set the routes.

    python3 tests/routes_retry_test.py
"""
import os
import re
import sys

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
os.chdir(ROOT)

fails = 0


def ok(cond, msg):
    global fails
    print(("ok   " if cond else "FAIL ") + msg)
    fails += not cond


schema = open("db/schema.sql").read()
wf = open(".github/workflows/refresh-routes.yml").read()

fn = re.search(r"function public\.dispatch_morning_routes_retry\(\).*?\$\$;", schema, re.S)
ok(bool(fn), "schema defines dispatch_morning_routes_retry")
ok(bool(fn) and "refresh-routes.yml/dispatches" in fn.group(0)
   and '"inputs": {"retry": "true"}' in fn.group(0),
   "the retry starts refresh-routes.yml with retry=true")
ok("revoke all on function public.dispatch_morning_routes_retry() from public, anon, authenticated" in schema,
   "the retry function is closed to the public and signed-in keys")

# Each job fires at both UTC hours and only the one that is the given Vermont hour calls GitHub.
for name, minute, hour in (("morning-routes-retry-730", 30, 7), ("morning-routes-retry-815", 15, 8)):
    m = re.search(r"cron\.schedule\('%s', '(\d+) (\d+),(\d+) \* \* \*', \$cron\$(.*?)\$cron\$\);" % name, schema, re.S)
    ok(bool(m), f"{name} is scheduled")
    if not m:
        continue
    mm, h1, h2, body = int(m.group(1)), int(m.group(2)), int(m.group(3)), m.group(4)
    ok(mm == minute and {h1, h2} == {hour + 4, hour + 5},
       f"{name} fires at :{minute:02d} past {hour + 4}:00 and {hour + 5}:00 UTC (EDT and EST)")
    ok("dispatch_morning_routes_retry()" in body and f"= {hour}\n" in body,
       f"{name} calls GitHub only when it is {hour}am in Vermont")

ok(re.search(r"retry:\n\s+description:.*\n\s+type: boolean\n\s+default: false", wf) is not None,
   "refresh-routes.yml takes a retry input, off by default")
ok('if [ "$RETRY" != "true" ]; then echo "run=yes"' in wf,
   "the 7am run and a run by hand always set the routes")
ok('.conclusion == \\"success\\"' in wf and "databaseId != $GITHUB_RUN_ID" in wf,
   "a retry counts only other runs today that succeeded")
ok("needs: due" in wf and "if: needs.due.outputs.run == 'yes'" in wf,
   "the routes job waits on the due check and runs only when it says so")

print("\n%d failed" % fails if fails else "\nall passed")
sys.exit(1 if fails else 0)
