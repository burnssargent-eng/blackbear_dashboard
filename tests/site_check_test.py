#!/usr/bin/env python3
"""
site_check.py, with no network: which files count as served, what makes a file broken,
and that the live check fetches broken files again before it gives up. Run from the
repo root:

    python3 tests/site_check_test.py
"""

import os
import subprocess
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
os.chdir(os.path.join(os.path.dirname(__file__), ".."))

import site_check as sc  # noqa: E402

fails = checks = 0


def ok(cond, msg):
    global fails, checks
    checks += 1
    if not cond:
        fails += 1
        print("FAIL " + msg)


ok(sc.served(["index.html", "ops-db.js", "oil_data.json", "ops.webmanifest", "thefts.csv", "ops.css"])
   == ["index.html", "oil_data.json", "ops-db.js", "ops.css", "ops.webmanifest", "thefts.csv"],
   "pages, scripts, styles, data and the manifest are served files")
ok(sc.served(["tests/ops_test.js", "analysis/x.json", ".github/w.yml", "_site/a.html", "README.md", "a.py"]) == [],
   "folders, hidden files, Markdown and Python are not")

ok(sc.loaded(["a.html", "used.csv", "raw.csv"], {"a.html": "fetch('used.csv')", "used.csv": "", "raw.csv": ""}.get)
   == ["a.html", "used.csv"], "a .csv no page names is left out")

ok(sc.problem("a.js", None) == "missing", "no answer is missing")
ok(sc.problem("a.js", b"") == "empty", "an empty body is empty")
ok(sc.problem("a.html", b" \n") == "empty", "whitespace only is empty")
ok(sc.problem("a.json", b"{\"a\": 1") == "not valid JSON", "a cut-off JSON file does not parse")
ok(sc.problem("a.json", b"\xef\xbb\xbf{}") is None, "a JSON file with a byte-order mark parses")
ok(sc.problem("a.js", b"const x = 1;") is None, "a script with content is fine")

ok(sc.live_problem("a.js", b"new", [b"old", b"new"]) is None, "a live file matching any accepted commit is fine")
ok(sc.live_problem("a.js", b"other", [b"old", None]) == "differs from the published commit",
   "a live file matching none is broken")
ok(sc.live_problem("a.js", b"", [b""]) == "empty", "an empty live file is broken even if the repo's is empty")

# The live check, against the repo's own HEAD and a fake site.
head = subprocess.check_output(["git", "rev-parse", "HEAD"]).decode().strip()
every = sc.served(subprocess.check_output(["git", "ls-tree", "-r", "--name-only", head]).decode().splitlines())
good = {p: sc.at_commit(head, p) for p in every}
files = sc.loaded(every, lambda p: good[p].decode("utf-8", "replace"))
base = "https://example.github.io/site/"


def site(overrides, heal_after=None):
    calls = {"n": 0, "urls": []}

    def fetcher(url):
        calls["urls"].append(url)
        path = url[len(base):].split("?")[0]
        tries = sum(1 for u in calls["urls"] if u[len(base):].split("?")[0] == path)
        if path in overrides and (heal_after is None or tries <= heal_after):
            return overrides[path]
        return 200, good[path]
    return fetcher, calls


naps = []
fetcher, calls = site({})
ok(sc.check_live(base, [head], 3, 1, fetcher, naps.append) == 0 and not naps, "a whole site passes on the first try")
ok(all("?site-check=" in u for u in calls["urls"]), "every fetch skips cached copies")
ok(len(calls["urls"]) == len(files), "every served file is fetched once")

naps = []
fetcher, calls = site({"index.html": (200, b""), "oil_data.json": (200, b"")})
ok(sc.check_live(base, [head], 3, 7, fetcher, naps.append) == 1, "empty live files fail the check")
ok(naps == [7, 7], "it waits between tries")
ok(len(calls["urls"]) == len(files) + 4, "only the broken files are fetched again")

naps = []
fetcher, calls = site({"ops-db.js": (200, b"")}, heal_after=1)
ok(sc.check_live(base, [head], 3, 1, fetcher, naps.append) == 0, "a file fixed by the next try passes")

fetcher, calls = site({"customers.html": (404, None)})
ok(sc.check_live(base, [head], 1, 1, fetcher, naps.append) == 1, "a missing file fails")

if fails:
    print(f"{fails} FAILED")
    sys.exit(1)
print(f"all {checks} site checks passed")
