#!/usr/bin/env python3
"""
Update Erin and Jim's Excel copies in Google Drive (Sarge, 2026-12-29), run by
weekly_export.sh after the export.

    python3 drive_copy.py EXPORT_DIR                # into "Black Bear data" in Sarge's Drive
    python3 drive_copy.py EXPORT_DIR --into DIR     # into another folder

Google Drive for desktop shows Drive as a folder on the Mac and uploads what
changes there, so this only copies files. The three workbooks are written over
the same files each week, wherever they sit (the folder itself or one folder inside it), so a link or bookmark keeps working and the old
version stays in Drive's version history; a photo is copied once. Nothing in
Drive is ever deleted, moved or renamed, and the shared folder is never
created: a missing one means the wrong account, and a new one would not be
shared with anyone. Prints counts and file names only, never the account.

Exit: 0 updated, 3 Drive or the folder not found, 1 anything else.
"""

import argparse
import glob
import os
import shutil
import sys

FOLDER = "Black Bear data"
WORKBOOKS = ("Black Bear - Customers.xlsx", "Black Bear - Pickups.xlsx", "Black Bear - Schmutz.xlsx")


class NotFound(Exception):
    pass


def shared_folder(home=None):
    """The one "Black Bear data" at the top of a Drive on this Mac."""
    home = home or os.path.expanduser("~")
    found = [d for d in glob.glob(os.path.join(home, "Library/CloudStorage/GoogleDrive-*", "My Drive", FOLDER))
             if os.path.isdir(d)]
    if len(found) != 1:
        raise NotFound(f'{len(found)} folders named "{FOLDER}" in Google Drive on this Mac; expected one')
    return found[0]


def workbook_path(into, name):
    """Where the folder already keeps this workbook: its top, else the one folder inside that has it."""
    top = os.path.join(into, name)
    if os.path.exists(top):
        return top
    inside = [os.path.join(into, d, name) for d in sorted(os.listdir(into))
              if d != "Photos" and os.path.exists(os.path.join(into, d, name))]
    if len(inside) > 1:
        raise ValueError(f"{name} is in {len(inside)} folders; keep one so it is clear which to update")
    return inside[0] if inside else top


def update(export, into):
    """Copy the export into the folder. Returns (workbooks written, photos added, photos already there)."""
    missing = [w for w in WORKBOOKS if not os.path.getsize(os.path.join(export, w))]
    if missing:
        raise ValueError(f"empty workbook(s): {missing}")
    targets = {name: workbook_path(into, name) for name in WORKBOOKS}   # all found before any is written
    for name, target in targets.items():
        # copyfile writes into the existing file, so Drive keeps the same file and its link.
        shutil.copyfile(os.path.join(export, name), target)
    added = same = 0
    photos = os.path.join(export, "Photos")
    for root, _, files in os.walk(photos):
        for f in files:
            src = os.path.join(root, f)
            dst = os.path.join(into, "Photos", os.path.relpath(src, photos))
            # Size only: reading a Drive photo back would download it.
            if os.path.exists(dst) and os.path.getsize(dst) == os.path.getsize(src):
                same += 1
                continue
            os.makedirs(os.path.dirname(dst), exist_ok=True)
            shutil.copyfile(src, dst)
            added += 1
    return len(WORKBOOKS), added, same


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.strip().split("\n\n")[0])
    ap.add_argument("export")
    ap.add_argument("--into")
    args = ap.parse_args(argv)
    try:
        into = args.into or shared_folder()
        if not os.path.isdir(into):
            raise NotFound("the folder to copy into does not exist")
        books, added, same = update(args.export, into)
    except NotFound as exc:
        print(f"Drive: {exc}", file=sys.stderr)
        return 3
    except (OSError, ValueError) as exc:
        print(f"Drive copy failed: {type(exc).__name__} {getattr(exc, 'strerror', None) or exc}", file=sys.stderr)
        return 1
    print(f"Drive: {books} workbooks updated, {added} photos added, {same} already there")
    return 0


if __name__ == "__main__":
    sys.exit(main())
