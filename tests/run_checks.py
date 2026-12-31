#!/usr/bin/env python3
"""
Every check before a merge, side by side: each test in this folder (JavaScript and
Python), validate_data.py and check_town_mismatches.py. Exits non-zero if any fails.
GitHub runs it on every pull request (.github/workflows/pr-checks.yml).

    python3 tests/run_checks.py

A new test needs no registration: any other .js here, or any *_test.py, is run.
A .js test must end by printing a line such as "ALL CHECKS PASSED" (CLOSING below): Node
exits 0 when an async test stops at an await that never settles, so its exit code alone
would pass a test that never finished.
"""

import glob
import os
import re
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor

os.chdir(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
TIMEOUT = 300   # seconds; a check that hangs is a failure, not a stuck run

# How a finished .js test signs off, at the start of its last line (its single checks are indented).
CLOSING = re.compile(r"(all\b.*(passed|current|integrity)|\d+ passed, 0 failed|customers page contract intact|expansion ok)", re.I)


def commands():
    js = [p for p in sorted(glob.glob("tests/*.js")) if os.path.basename(p) != "run_all.js"]
    py = sorted(glob.glob("tests/*_test.py"))
    if not js or not py:
        sys.exit("No tests found: nothing was checked")
    return ([["node", p] for p in js] + [[sys.executable, p] for p in py]
            + [[sys.executable, "validate_data.py"], [sys.executable, "check_town_mismatches.py"]])


def run(cmd):
    start = time.time()
    try:
        r = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                           text=True, encoding="utf-8", errors="replace", timeout=TIMEOUT)
        code, out = r.returncode, r.stdout
        if code == 0 and cmd[0] == "node":
            last = (out.rstrip().splitlines() or [""])[-1]
            if not CLOSING.match(last):
                code, out = 1, out + "\nError: stopped before its closing line (an await that never settles?)"
    except subprocess.TimeoutExpired:
        code, out = 1, f"Error: still running after {TIMEOUT} seconds"
    except OSError as e:
        code, out = 1, f"Error: could not start: {e}"
    return cmd[1], code, out, time.time() - start


def main():
    failed = []
    cmds = commands()
    with ThreadPoolExecutor(max_workers=min(4, os.cpu_count() or 1)) as pool:
        for name, code, out, secs in pool.map(run, cmds):
            print(f"  {'FAIL' if code else 'PASS'}  {name}  ({secs:.0f}s)", flush=True)
            if code:
                failed.append((name, out))
    for name, out in failed:
        print(f"\n--- {name}: the end of its output")
        lines = out.strip().splitlines()
        shown = lines[-40:]
        # A failure printed early in a long run is still shown.
        for line in [l for l in lines[:-40] if "FAIL" in l][:20] + shown:
            print("   ", line)
    print(f"\n{len(cmds) - len(failed)} of {len(cmds)} checks passed." + (f" {len(failed)} FAILED." if failed else ""))
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
