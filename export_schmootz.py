#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Schmutz exporter.

Reads the Schmootz workbook and writes a small JSON file for schmootz.html.

Why a separate exporter rather than part of oil_scraper.py:
  * Schmutz is displacement between sites, NOT oil collected from customers.
    It must never be mixed into the collection totals.
  * The workbook is updated by hand, not by the nightly scrape, so there is no
    reason to re-read it every night.

The workbook itself is deliberately NOT committed. It is a ~4.6 MB binary that
would store a fresh copy in git history on every re-save, and it contains a lot
of internal working columns the site does not need. Only the generated
schmootz_data.json is committed.

Run:
    python3 export_schmootz.py
"""

import json
import os
import sys
from datetime import datetime
from zoneinfo import ZoneInfo

try:
    import openpyxl
except ImportError:
    raise SystemExit("openpyxl is required: pip install openpyxl")


# Local source, in preference order. Both are gitignored.
SOURCE_CANDIDATES = ["data/Schmootz.xlsx", "Schmootz.xlsx"]
SHEET_NAME = "Schmootz"
OUTPUT_PATH = "schmootz_data.json"

MONTHS = ["January", "February", "March", "April", "May", "June",
          "July", "August", "September", "October", "November", "December"]

# The two clean blocks in the sheet. Everything else on it (columns V onward,
# rows 39+) is derived scratch working and is deliberately ignored.
#
# Each block is laid out the same way:
#   header row  — "Date", then one column per year
#   rows 4..15  — one row per calendar month
#   row 16      — the sheet's own "Yearly Totals", used only as a cross-check
BLOCKS = [
    {
        "key": "barr_hill_to_gebbie",
        "label": "Barr Hill → Gebbie Farm",
        "source": "Barr Hill",
        "destination": "Gebbie Farm",
        "header_row": 3,
        "first_col": 2,          # column B, the "Date" label column
        "last_col": 9,           # column I, the last year column (2026)
    },
    {
        "key": "bbb_shop_to_gebbie",
        "label": "Black Bear Biodiesel Shop → Gebbie Farm",
        "source": "Black Bear Biodiesel Shop",
        "destination": "Gebbie Farm",
        "header_row": 3,
        "first_col": 13,         # column M
        "last_col": 17,          # column Q
    },
]

MONTH_FIRST_ROW = 4
MONTH_LAST_ROW = 15
TOTALS_ROW = 16

# ── Barr Hill → Montpelier Facility ───────────────────────────────────────────
#
# This one is not laid out like the two blocks above. It lives in a pair of
# per-year side tables further right, highlighted green in the sheet, and only
# 2025 and 2026 are in scope.
#
# The two tables do NOT use the same column order — 2025 runs
# Gebbie / Montpelier / Shop, while 2026 runs Gebbie / Shop / Montpelier — so
# the column is located by its header text rather than a fixed offset.
#
# Each entry: (year, header row, month-label column, first month row, last row)
MF_TABLES = [
    {"year": 2025, "header_row": 3, "month_col": 36, "first_row": 4, "last_row": 15},
    {"year": 2026, "header_row": 4, "month_col": 41, "first_row": 5, "last_row": 10},
]
MF_HEADER_TEXT = "BH to MF"
MF_SEARCH_COLS = range(36, 46)   # AJ..AS, the side-table area


def find_source():
    for path in SOURCE_CANDIDATES:
        if os.path.exists(path):
            return path
    raise SystemExit(
        "Could not find the Schmutz workbook. Looked for:\n  "
        + "\n  ".join(SOURCE_CANDIDATES)
        + "\nPut it at data/Schmootz.xlsx and run this again."
    )


def cell_number(value):
    """
    Workbook cells hold either a number, a blank (month not reached yet), or a
    '-' marker meaning no movement recorded. Both non-numeric cases become None
    so the page can tell 'no data' apart from a real zero.
    """
    if value is None:
        return None
    if isinstance(value, (int, float)):
        return int(round(value))
    text = str(value).strip()
    if text in ("", "-", "—", "N/A", "n/a"):
        return None
    try:
        return int(round(float(text.replace(",", ""))))
    except ValueError:
        return None


def read_block(ws, block):
    """Pull one block into years, a month x year grid, and derived totals."""
    header_row = block["header_row"]

    years = []
    columns = []
    for col in range(block["first_col"] + 1, block["last_col"] + 1):
        raw = ws.cell(row=header_row, column=col).value
        if raw is None:
            continue
        try:
            year = int(float(raw))
        except (TypeError, ValueError):
            continue
        years.append(year)
        columns.append(col)

    if not years:
        raise SystemExit(f"No year columns found for block {block['key']!r}. "
                         "The workbook layout may have changed.")

    monthly = []       # flat {year, month, month_name, gallons}
    by_year = {y: 0 for y in years}
    by_month_name = {name: 0 for name in MONTHS}
    records = 0

    for offset, row in enumerate(range(MONTH_FIRST_ROW, MONTH_LAST_ROW + 1)):
        label = ws.cell(row=row, column=block["first_col"]).value
        month_name = str(label).strip() if label else MONTHS[offset]

        # Guard against a reshuffled sheet rather than silently mis-labelling.
        if month_name not in MONTHS:
            raise SystemExit(
                f"Expected a month name at row {row} of block {block['key']!r}, "
                f"found {month_name!r}. The workbook layout may have changed."
            )
        month_number = MONTHS.index(month_name) + 1

        for year, col in zip(years, columns):
            gallons = cell_number(ws.cell(row=row, column=col).value)
            if gallons is None:
                continue
            monthly.append({
                "year": year,
                "month": f"{year}-{month_number:02d}",
                "month_name": month_name,
                "gallons": gallons,
            })
            by_year[year] += gallons
            by_month_name[month_name] += gallons
            records += 1

    total = sum(by_year.values())

    # The sheet keeps its own "Yearly Totals" row. Compare against it so a
    # layout change or a stale formula is caught here rather than on the page.
    sheet_totals = {}
    for year, col in zip(years, columns):
        value = cell_number(ws.cell(row=TOTALS_ROW, column=col).value)
        if value is not None:
            sheet_totals[year] = value

    mismatches = [
        {"year": y, "computed": by_year[y], "sheet": sheet_totals[y]}
        for y in years
        if y in sheet_totals and sheet_totals[y] != by_year[y]
    ]

    return {
        "key": block["key"],
        "label": block["label"],
        "source": block["source"],
        "destination": block["destination"],
        "years": years,
        "first_year": min(years),
        "last_year": max(years),
        "total_gallons": total,
        "record_count": records,
        "months_with_data": records,
        "by_year": [{"year": y, "gallons": by_year[y]} for y in years],
        "by_month_name": [
            {"month_name": m, "gallons": by_month_name[m]} for m in MONTHS
        ],
        "monthly": monthly,
        "_sheet_total_mismatches": mismatches,
    }


def read_montpelier_block(ws):
    """
    Barr Hill → Montpelier Facility, assembled from the per-year side tables.

    Only the years listed in MF_TABLES are read, per instruction. The column is
    found by matching MF_HEADER_TEXT on the table's header row, because the two
    tables order their columns differently.
    """
    monthly = []
    by_year = {}
    by_month_name = {name: 0 for name in MONTHS}
    years = []

    for table in MF_TABLES:
        year = table["year"]

        col = None
        for candidate in MF_SEARCH_COLS:
            value = ws.cell(row=table["header_row"], column=candidate).value
            if isinstance(value, str) and value.strip() == MF_HEADER_TEXT:
                col = candidate
                break

        if col is None:
            raise SystemExit(
                f"Could not find a {MF_HEADER_TEXT!r} column on row "
                f"{table['header_row']} for {year}. The workbook layout may "
                "have changed."
            )

        years.append(year)
        by_year.setdefault(year, 0)

        for row in range(table["first_row"], table["last_row"] + 1):
            label = ws.cell(row=row, column=table["month_col"]).value
            month_name = str(label).strip() if label else None
            if month_name not in MONTHS:
                raise SystemExit(
                    f"Expected a month name at row {row} of the {year} "
                    f"Montpelier table, found {month_name!r}."
                )
            month_number = MONTHS.index(month_name) + 1

            # A blank cell means the month has not happened yet. A literal 0
            # means it happened and nothing moved — that is real data and is
            # kept, so the page can show 0 rather than a dash.
            gallons = cell_number(ws.cell(row=row, column=col).value)
            if gallons is None:
                continue

            monthly.append({
                "year": year,
                "month": f"{year}-{month_number:02d}",
                "month_name": month_name,
                "gallons": gallons,
            })
            by_year[year] += gallons
            by_month_name[month_name] += gallons

    if not monthly:
        raise SystemExit("No Barr Hill → Montpelier Facility values were found.")

    return {
        "key": "barr_hill_to_montpelier",
        "label": "Barr Hill → Montpelier Facility",
        "source": "Barr Hill",
        "destination": "Montpelier Facility",
        "years": years,
        "first_year": min(years),
        "last_year": max(years),
        "total_gallons": sum(by_year.values()),
        "record_count": len(monthly),
        "months_with_data": len(monthly),
        "by_year": [{"year": y, "gallons": by_year[y]} for y in years],
        "by_month_name": [
            {"month_name": m, "gallons": by_month_name[m]} for m in MONTHS
        ],
        "monthly": monthly,
        "_sheet_total_mismatches": [],
    }


def main():
    source = find_source()
    wb = openpyxl.load_workbook(source, data_only=True)

    if SHEET_NAME not in wb.sheetnames:
        raise SystemExit(f"{source} has no sheet named {SHEET_NAME!r}. "
                         f"Found: {wb.sheetnames}")
    ws = wb[SHEET_NAME]

    print(f"Reading {source} · sheet {SHEET_NAME!r}")
    blocks = [read_block(ws, b) for b in BLOCKS]
    blocks.append(read_montpelier_block(ws))

    problems = 0
    for block in blocks:
        mismatches = block.pop("_sheet_total_mismatches")
        if mismatches:
            problems += len(mismatches)
            print(f"  WARNING: {block['label']} disagrees with the sheet's own "
                  f"Yearly Totals row:")
            for m in mismatches:
                print(f"    {m['year']}: computed {m['computed']:,} "
                      f"vs sheet {m['sheet']:,}")
        else:
            print(f"  {block['label']}: {block['total_gallons']:>10,} gallons "
                  f"({block['record_count']} months, "
                  f"{block['first_year']}–{block['last_year']}) — "
                  "cross-checks against the sheet's own totals")

    lookup = {b["key"]: b for b in blocks}
    barr = lookup["barr_hill_to_gebbie"]["total_gallons"]
    shop = lookup["bbb_shop_to_gebbie"]["total_gallons"]
    montpelier = lookup["barr_hill_to_montpelier"]["total_gallons"]

    all_years = sorted({y for b in blocks for y in b["years"]})

    # Combined per-year table, ready for the page to render directly.
    combined_by_year = []
    for year in all_years:
        row = {"year": year}
        total = 0
        for b in blocks:
            g = next((e["gallons"] for e in b["by_year"] if e["year"] == year), None)
            row[b["key"]] = g
            total += g or 0
        row["combined"] = total
        combined_by_year.append(row)

    output = {
        "generated_at": datetime.now(ZoneInfo("America/New_York")).isoformat(timespec="seconds"),
        "source_file": os.path.basename(source),
        "source_sheet": SHEET_NAME,
        "total_barr_hill_to_gebbie": barr,
        "total_bbb_shop_to_gebbie": shop,
        "total_barr_hill_to_montpelier": montpelier,
        # Headline "Total Waste Displaced" across every source.
        "combined_total": barr + shop + montpelier,
        "first_year": all_years[0],
        "last_year": all_years[-1],
        "years": all_years,
        "record_count": sum(b["record_count"] for b in blocks),
        "blocks": blocks,
        "combined_by_year": combined_by_year,
    }

    with open(OUTPUT_PATH, "w") as f:
        json.dump(output, f, indent=2)

    size_kb = os.path.getsize(OUTPUT_PATH) / 1000
    print(f"\nTotal waste displaced: {barr + shop + montpelier:,} gallons "
          f"({all_years[0]}–{all_years[-1]})")
    print(f"Exported {OUTPUT_PATH} ({size_kb:.1f} KB)")
    print("\nThe workbook itself is not committed; only this JSON is.")

    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
