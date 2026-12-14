#!/usr/bin/env python3
"""
Checks that the site's files are whole, before and after they are published.

Why (Sarge, 2026-12-14): the GitHub Pages deploy at 01:02 UTC on Dec 14 reported success,
but the live site served several files with empty bodies (index.html, projections.html,
customers.html, ops-db.js, oil_data.json, oil_projections.json) until it was redeployed
half an hour later. The repo copies were fine and the build had archived every file;
the empty bodies came from GitHub's hosting after the deploy. Nothing noticed until Jim
saw a blank page.

Two modes:

  python site_check.py --local
      Before a workflow commits: every file the site serves is in the working tree, not
      empty, and every .json/.webmanifest parses. Exits 1 (the commit step is skipped,
      the run fails and GitHub emails) when one is not.

  python site_check.py --live https://<owner>.github.io/<repo>/ --ref <sha> [--ref <sha>]
      After a deploy: fetches every served file from the live site (with a query that
      skips any cached copy) and compares it byte for byte with that file at one of the
      given commits. A file that is missing, empty, unparseable or matches none of them is
      broken. Broken files are fetched again after --wait seconds, up to --attempts times
      in all, since a deploy takes a minute to reach everywhere. Exits 1 when any is still
      broken.

The repo's Actions logs are public: this prints file names and counts, never contents.
"""

import argparse
import hashlib
import json
import os
import subprocess
import sys
import time
import urllib.error
import urllib.request
import uuid

# What the pages fetch: the pages, their scripts and styles, the data files, the app's
# manifest. Only files at the top of the repo: nothing in a folder is loaded by a page.
# A .csv counts only when a page or script names it (loaded()).
SERVED_EXT = (".html", ".js", ".css", ".json", ".webmanifest", ".csv")
PARSED_EXT = (".json", ".webmanifest")


def served(paths):
    """The files the site serves, from a list of repo paths."""
    return sorted(p for p in paths
                  if "/" not in p and not p.startswith((".", "_")) and p.endswith(SERVED_EXT))


def loaded(files, text_of):
    """Served files, less any .csv that no page or script names (the raw exports, a few MB)."""
    pages = "".join(text_of(p) for p in files if p.endswith((".html", ".js")))
    return [p for p in files if not p.endswith(".csv") or p in pages]


def problem(path, body):
    """Why a file's bytes are unusable, or None. Empty, or (for JSON) does not parse."""
    if body is None:
        return "missing"
    if not body.strip():
        return "empty"
    if path.endswith(PARSED_EXT):
        try:
            json.loads(body.decode("utf-8-sig"))
        except (ValueError, UnicodeDecodeError):
            return "not valid JSON"
    return None


def live_problem(path, body, expected):
    """Why a live file is broken, or None. `expected`: its bytes at each accepted commit."""
    why = problem(path, body)
    if why:
        return why
    digest = hashlib.sha256(body).digest()
    if not any(e is not None and hashlib.sha256(e).digest() == digest for e in expected):
        return "differs from the published commit"
    return None


def git(*args):
    return subprocess.run(["git", *args], check=True, capture_output=True).stdout


def at_commit(ref, path):
    """A file's bytes at a commit, or None if it is not there."""
    try:
        return git("show", f"{ref}:{path}")
    except subprocess.CalledProcessError:
        return None


def fetch(url, timeout=30):
    """(status, body); body None on an HTTP error or no answer."""
    req = urllib.request.Request(url, headers={"Cache-Control": "no-cache", "Accept-Encoding": "identity",
                                               "User-Agent": "site-check"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return resp.status, resp.read()
    except urllib.error.HTTPError as err:
        return err.code, None
    except (urllib.error.URLError, OSError):
        return 0, None


def summary(lines):
    path = os.environ.get("GITHUB_STEP_SUMMARY")
    if path:
        with open(path, "a") as f:
            f.write("\n".join(lines) + "\n")


def check_local():
    def text_of(p):
        try:
            with open(p, encoding="utf-8", errors="replace") as f:
                return f.read()
        except OSError:
            return ""
    files = loaded(served(git("ls-files").decode().splitlines()), text_of)
    bad = []
    for p in files:
        try:
            with open(p, "rb") as f:
                body = f.read()
        except OSError:
            body = None
        why = problem(p, body)
        if why:
            bad.append((p, why))
    for p, why in bad:
        print(f"::error::{p}: {why}")
    print(f"{len(files)} site files checked, {len(bad)} unusable")
    if bad:
        print("::error::Nothing published: a site file is empty or broken")
    return 1 if bad else 0


def check_live(base, refs, attempts, wait, fetcher=fetch, sleep=time.sleep):
    base = base.rstrip("/") + "/"
    every = served(git("ls-tree", "-r", "--name-only", refs[0]).decode().splitlines())
    expected = {p: [at_commit(r, p) for r in refs] for p in every}
    files = loaded(every, lambda p: (expected[p][0] or b"").decode("utf-8", "replace"))
    expected = {p: expected[p] for p in files}
    todo, broken = list(files), {}
    for attempt in range(1, attempts + 1):
        broken = {}
        nonce = uuid.uuid4().hex[:12]
        for p in todo:
            status, body = fetcher(f"{base}{p}?site-check={nonce}")
            why = live_problem(p, body, expected[p])
            if why:
                broken[p] = why if body is not None or status == 0 else f"{why} (HTTP {status})"
        print(f"Try {attempt}: {len(todo)} files fetched, {len(broken)} broken")
        if not broken or attempt == attempts:
            break
        todo = sorted(broken)
        sleep(wait)
    for p, why in sorted(broken.items()):
        print(f"::error::Live {p}: {why}")
    print(f"{len(files)} live files checked, {len(broken)} broken")
    summary([f"Live site: {len(files)} files checked, {len(broken)} broken."]
            + [f"- `{p}`: {why}" for p, why in sorted(broken.items())])
    return 1 if broken else 0


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    mode = ap.add_mutually_exclusive_group(required=True)
    mode.add_argument("--local", action="store_true")
    mode.add_argument("--live", metavar="URL")
    ap.add_argument("--ref", action="append", default=[], help="a commit the live files may match (first: the file list)")
    ap.add_argument("--attempts", type=int, default=4)
    ap.add_argument("--wait", type=int, default=60)
    args = ap.parse_args(argv)
    if args.local:
        return check_local()
    if not args.ref:
        ap.error("--live needs at least one --ref")
    return check_live(args.live, args.ref, args.attempts, args.wait)


if __name__ == "__main__":
    sys.exit(main())
