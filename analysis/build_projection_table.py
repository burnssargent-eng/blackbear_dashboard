#!/usr/bin/env python3
"""
Operator-facing oil projection table for active customers.

The question this answers, per customer: how much oil is probably sitting in
the container right now, and how close is that to the point we want to collect?

    rate      = 0.5 x previous-year rate  +  0.5 x last-6-pickups rate
    line      = rate x days since the last pickup
    projected = CYCLE_FACTOR x ((1 - w) x line + w x typical pickup),
                w = s x min(1, days / usual gap)              (the cycle blend)
                s = SPARSITY_K / (SPARSITY_K + gaps in the last year)
    target    = 0.75 x listed capacity          (the intended pickup point,
                                                 leaving a spillover buffer)

Both component rates come from analysis/backtest_steady_rate.py, where the
50/50 blend was chosen (see analysis/README.md). Nothing here is re-derived:
the last-6 rate is bt.rate_rolling's window, and the previous-year rate is
the same formula keyed to a date instead of a pickup index -- see
rate_prev_year_asof below. Two departures: a gap that spans a theft
(THEFTS) is left out of every rate, and Oil Left (below) adds back what a
driver left in the barrel.

OIL LEFT (oil_left.csv, Sarge, 2026-10-24): gallons a driver saw left in a
barrel and did not collect, exported nightly from the shared database. Never a
collection, so no total or history moves. Two rules, both arithmetic:

    rate   oil over a gap = collected + left after this pickup
                                      - left after the previous one
           (a part pickup no longer reads as low production)
    level  a check on or after the last pickup starts the projection from
           what was left: left + rate x days since the check

WHAT THIS IS NOT. The projection estimates oil PRODUCED since the last pickup.
It is not a promise of how many gallons the truck will collect: that depends on
route timing, container count, partial pickups and data quality. Treat it as a
queue ordering, not a forecast of volume.

THE LADDER (since 2026-10-08; replay_newcomers.md). Every customer is placed
automatically, so a new account needs no manual survey:

    insufficient  fewer than 3 pickups, or     no projection
                  fewer than 3 since a return
                  after a gap > 365 days
    new           3+ pickups, no prev-year     pooled rate over at most the last
                                               6 gaps (never the FIRST pickup's
                                               gallons: oil may predate the barrel)
    established   a previous-year rate exists  0.5 x pooled + 0.5 x previous year
                                               (= the 50/50 above once 7+ pickups)
    seasonal      seasonal_open.classify       average of Sarge's 70/30 (last year
                  passes (prior years only)    around the date / last 2 pickups) and
                                               last 3 pickups re-timed by the month
                                               index (seasonal_formulas.md)
    closer in     a registry closer, or one    pooled rate over open-season gaps
      season      seasonal_open.closed_months  (seasonal_closed.md); detected
                  detects, in its season       closers route like semi-closers
    will-call     long or irregular gaps       no projection, ever

The will-call detector (median gap > 120 days, or gap sd/mean > 0.8 once gaps
over 3x the median -- a closer's off-season -- are dropped) runs only for
customers NOT in MODEL_OVERRIDES: a human decision always wins. Customers with
no pickup in STALE_DAYS still get every column but are held out of the urgency
ranking, because rate x days grows without limit and would otherwise fill the
top of the table.

Monthly indices enter the projection ONLY for seasonal-stage customers, and
only on a rate with the season divided out first. Multiplying the 50/50 by an
index double-counts the season -- measured and rejected in
customer_factor_model_test.md. Seasonal formulas HURT customers whose swing is
not strong and repeatable (seasonal_formulas.md), so the stage stays strict.

Capacity flags are review prompts. A listed capacity is NEVER overwritten.

Some customers are routed AROUND the 50/50 ranking by MODEL_OVERRIDES, an
explicit, human-reviewed registry keyed by customer id: ski closers held out of
the ranking while closed, call-driven seasonal accounts held out while silent,
event venues and bulk on-demand accounts separated entirely. The overrides only
decide which section a row lands in and which columns are shown; the 50/50
arithmetic itself is the same for every row. build_fringe_seasonal_candidates
informs the registry but is never read as input -- its labels are a sorting
tool, not a verdict.

Reads oil_collections_raw.csv, which already holds only qualifying pickups:
EMPTY_QTYS {0,1,2,3} were removed upstream by oil_scraper.py and 4-gallon
records are retained as exactly 4. bt.load_pickups ASSERTS that rather than
re-filtering, so this script can never quietly diverge from the cleaning rule.

All percentage fields are written in percent units: 23.4 means 23.4%.

    python3 analysis/build_projection_table.py
    python3 analysis/build_projection_table.py --as-of 2026-06-30
    python3 analysis/build_projection_table.py --today   # the nightly: dated to today

    python3 analysis/build_projection_table.py --refresh-wape

Writes analysis/oil_projection_table.csv, .md and _detail.csv, plus ONE file
outside analysis/: oil_projections.json at the repo root, which projections.html
reads. The nightly workflow runs this after the scraper. The confidence bands
come from the committed analysis/customer_wape.json, never the gitignored
backtest CSVs, so the nightly and a local run agree.
"""

import argparse
import calendar
import csv
import json
import random
import statistics
from collections import defaultdict
from datetime import date, datetime, timedelta
from pathlib import Path
from typing import NamedTuple
from zoneinfo import ZoneInfo

import backtest_seasonal_models as bsm
import backtest_steady_rate as bt
import build_fringe_seasonal_candidates as fringe
import customer_factors as cf
import seasonal_open
import seasonality_score as ss

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent

COLLECTIONS = ROOT / "oil_collections.json"
OIL_DATA = ROOT / "oil_data.json"
CAPACITY_CACHE = ROOT / "capacity_cache.csv"
NON_PICKUPS = ROOT / "oil_non_pickups.csv"
OIL_LEFT = ROOT / "oil_left.csv"
# Thefts marked on the site (collections.theft), exported nightly by
# supabase_sync.py --export-thefts: customer id, day, gallons collected.
SITE_THEFTS = ROOT / "thefts.csv"
# Names, towns and capacities edited on the site's customer page (Sarge,
# 2026-11-02), exported nightly by supabase_sync.py --export-site-edits. The
# scraper applies the town (and the roster name); here a site capacity beats
# capacity_cache.csv, and a site name is the exported row's name. Pickup
# records keep the scraped name, so the registries' name checks never see it.
SITE_EDITS = ROOT / "customer_edits.csv"

# Quantities that mean "checked, container empty": the oil clock restarts at
# the latest one after the last pickup. MUST MATCH oil_scraper.RESET_QTYS;
# validate_data.py asserts it. Measured 2026-10-05: on 651 intervals with a
# 1 between two pickups, counting from the pickup over-projected the next
# pickup by +115%, counting from the check by +11%. 0 left out since
# 2026-10-29: Jamaal writes it itself, it is not an empty check (Jim).
RESET_QTYS = {1}
ROUTING_WAPE = HERE / "routing_rule_test_customers.csv"
SEASONAL_DETAIL = HERE / "backtest_seasonal_models_detail.csv"
# Committed snapshot of the two backtests above, so the nightly runner -- which
# has neither CSV -- builds the same confidence bands as a local run.
WAPE_SNAPSHOT = HERE / "customer_wape.json"

# The one file this script writes outside analysis/: the website's input.
OUT_JSON = ROOT / "oil_projections.json"

OUT_MAIN = HERE / "oil_projection_table.csv"
OUT_REPORT = HERE / "oil_projection_table.md"
OUT_DETAIL = HERE / "oil_projection_table_detail.csv"

# The pickup point: 75% of listed capacity, leaving a spillover buffer.
TARGET_FRACTION = 0.75

WINDOW = 6                      # pickups in the rolling rate
YEAR_DAYS = bt.YEAR_DAYS        # 365, matching the backtests

# No pickup in this many days: every column is still computed, but the row is
# held out of the urgency ranking. is_active only means "not dormant since
# 2025-01-01", so it admits customers years past their last pickup.
STALE_DAYS = 180

# Back after a gap longer than this, a customer starts over as a newcomer:
# no projection until NEW_MIN_PICKUPS pickups since the return. Its old rates
# divide by the dead stretch (2019-26 backtest: 80% WAPE, -77% bias, actual
# 4-5x projected), and neither the pre-gap rate nor a one-gap rate held up in
# both periods (dormant_restart.md, 2026-10-15). Gaps of 181-365 days, mostly
# seasonal reopenings, keep their projection: hiding them was not tested
# better and would empty ~20 rows each spring.
COMEBACK_HOLD_DAYS = 365

# Back after 181-365 days, the 50/50 divides the first pickups back by the
# closed months: the 2nd and 3rd pickups back ran -51% (2018-26 replay).
# Until the dormant restart takes over at NEW_MIN_PICKUPS since the return:
#   - a REOPENING (the gap repeats an earlier closure: a gap over
#     RETURN_PRIOR_GAP_DAYS, at least RETURN_PRIOR_MIN_DAYS earlier, whose
#     midpoint is within a month of this one's) is a *return*:
#       2nd pickup back  same time last year(s): production per day over the
#                        date +/- RETURN_LY_HALF_WIDTH, 1-3 years back,
#                        averaged over the years with data (window_rate)
#       3rd pickup back  RETURN_RECENT_WEIGHT x the rate from the 1st to the
#                        2nd pickup back + the rest x the same-time rate
#   - any other return, or a reopening with no past year at that date, is
#     held as insufficient data: a fading account's old same-time rate is a
#     different business (What Ales You, 2026-10-18: 2023's 3.5 gal/day), and
#     every rate tried for these overshot (return_guards.md V1, V5, V5b).
# Closers keep their open-season rate; the seasonal stage keeps its own
# formula. A small seasonal account the closer detector misses (under 300
# gal/yr) belongs in MODEL_OVERRIDES, not in a second closed-months rule
# (V3/V4 tested it: 8 closed-month flags in 8 years, at a cost in accuracy).
# Backtest (Oct-15 replay, eval years, return_guards.md V2): reopenings
# 60.3% -> 39.4% WAPE, bias -57% -> -16%, 7 of 8 years better, dev 2021-23
# alone -13.7 (-23.0 to -0.6); flagged weeks with no pickup in 30 d 77% -> 51%.
STAGE_RETURN = "return"
RETURN_LY_HALF_WIDTH = 15
RETURN_LY_YEARS = (1, 2, 3)
RETURN_RECENT_WEIGHT = 0.5
RETURN_PRIOR_GAP_DAYS = 120
RETURN_PRIOR_MIN_DAYS = 300

# The ladder (replay_newcomers.md, 2026-10-08).
NEW_MIN_PICKUPS = 3             # the first is a starting point: 3 pickups = 2 gaps
STAGE_NEW = "new"
STAGE_ESTABLISHED = "established"
STAGE_SEASONAL = "seasonal"
STAGE_CLOSER = "closer in season"
STAGE_CLOSER_OFF = "closer off-season"   # ranked on a recent call; accrues on open days only
# STAGE_RETURN ("return") is defined with the comeback rules above.

# Will-call: chosen on 2021-23 gaps, confirmed on 2024-26.
WILL_CALL_WINDOW_DAYS = 3 * 365
WILL_CALL_MEDIAN_GAP = 120      # days
WILL_CALL_GAP_CV = 0.8          # sd / mean of the gaps that are not closures
WILL_CALL_CLOSURE_MULTIPLE = 3  # a gap over 3x the median is a closure

# Likely range for rows WITHOUT a backtested WAPE of their own: projection x
# the 20th and 80th percentiles of actual / projected in the replay's choose
# period, by stage and measured gaps. Replaces a flat +/-20%, which real
# newcomer error (40-55% WAPE) made far too narrow. Seasonal rows use the
# established factors (too few replay pickups for their own).
RANGE_FACTORS = {
    "new, 2 gaps": (0.60, 1.64),
    "new, 3 gaps": (0.71, 1.49),
    "new, 4+ gaps": (0.70, 1.35),
    STAGE_ESTABLISHED: (0.75, 1.45),
    STAGE_CLOSER: (0.62, 1.64),     # seasonal_closed.md, open-season rate
    STAGE_RETURN: (0.64, 1.99),     # return_guards.md V2, dev 2021-23 (55 pickups: thin)
}

# A closer's in-season rate needs at least this many open-season gaps;
# with fewer it keeps its stage's rate.
CLOSER_MIN_OPEN_GAPS = 3

# A closer on its open-season rate accrues the season's LAST month at this
# fraction of the rate: oil slows as a seasonal business winds down. Chosen on
# 2019, 2021-23 (whole last month x0.8 beat a back-half cut and a ramp), then
# confirmed on 2024-26: closer WAPE 36.0 -> 34.1 (95% CI -2.7 to -1.2), last-
# month WAPE 53 -> 43 and bias +46% -> +30%; overall bias -2% -> -5%. A ramp
# into the month after the season did worse:
# those pickups were already over-projected (season_end_taper.md).
SEASON_END_TAPER = 0.8

# Cycle blend (Sarge, 2026-10-29). The straight line (rate x days) runs low
# when a customer is picked up early against its own usual gap (-24%) and high
# when picked up late (+39%): an early pickup usually means the barrel filled
# faster than the rate knew. So the projection leans toward the customer's
# typical pickup as the days approach its usual gap, at most halfway, then
# x CYCLE_FACTOR clears the remaining under-projection:
#     w = CYCLE_BLEND x min(1, days / usual gap)
#     projected = CYCLE_FACTOR x ((1 - w) x straight line + w x typical pickup)
# A just-emptied barrel still starts at zero. build_row replay, every pickup
# 2018-26: chosen on 2021-23 (WAPE 31.4 -> 29.7, bias -4.8% -> -0.9%), then
# confirmed on 2024-26 (29.0 -> 28.6, CI -0.95 to +0.04; bias -3.3% -> -0.3%)
# and 2018-19 (32.5 -> 29.6). Same on route-day stops alone (bias -3.6% ->
# +0.1%), so it is not only call-ins. Without the factor the blend is as
# accurate but stays ~4% low; a flat x1.04 alone fixes bias but costs accuracy.
# The straight line is exported as line_gal and scored beside it in the live
# test (analysis/README.md, 2026-10-29).
CYCLE_BLEND = 0.5
CYCLE_FACTOR = 1.04

# Month factor on top of CYCLE_FACTOR, by the build day's month (Sarge,
# 2026-11-30; README "seasonal factor"). Projections ran high from mid-November
# to mid-January and low in March-April in nearly every year: on the build_row
# replay 2024-26, December +15%, November and January +5%, March -12%.
# Route-day WAPE (date x geographic region) in those months: dev 2021-23 -1.0
# points (CI -1.4 to -0.5), confirm 2024-26 -1.1 (-1.5 to -0.6), 2018-19 -0.7
# (-1.4 to -0.1); better in 8 of 9 years (backtest_month_factors.py). Every
# row on a build day takes the same factor on its blend (not on an Oil Left
# level or a straight line); gallons, % full and the days to 75% / full move,
# and the order only where those do. Exported as the payload's cycle_factor.
# December 0.92 and January 0.93 since 2026-12-01 (Sarge; README): every
# leave-one-year-out fit chose Dec 0.90-0.94 (6 of 8 at 0.92) and Jan 0.93 (8
# of 9), and they are where route-day WAPE bottoms over 2018-26. Weak on
# accuracy (no CI excludes 0: Dec -0.23 [-0.71, +0.25], Jan -0.20 [-0.49,
# +0.08]); December's route-day bias +4.2% -> +1.0% (2024-26 +8.7% -> +5.3%).
# A month-by-month factor for the whole year chased noise (confirm +0.42).
MONTH_FACTORS = {11: 0.95, 12: 0.92, 1: 0.93, 3: 1.05, 4: 1.05}

# Town season (Sarge, 2026-12-02; README "town season"). A town's restaurants
# have their own year: Stowe's and Ludlow's December is not Burlington's, and
# the month factors above are one figure for the whole state. The state's
# Meals and Rooms tax receipts (town_meals.csv: meals receipts by town and
# month, monthly filers, from tax.vermont.gov) give each town's shape. A row's
# blend takes
#     (receipts a year ago over the gap so far /
#      receipts a year ago over the TOWN_SEASON_PRIOR_DAYS before it) ** TOWN_SEASON_EXPONENT
# Last year's, so it is known on the build day (the state publishes 2-3 months
# late) and needs one refresh a year. Year-over-year growth added nothing (its
# slope ~0); only the shape helps. 1 where the town is not in the file (the
# state suppresses towns with under 10 restaurants), a month is missing, or the
# window is not covered. Replay (backtest_town_meals.py; analysis/town_meals.md):
# exponent fitted on 2023-24, route-day WAPE lower in every year 2021-26.
TOWN_MEALS = ROOT / "town_meals.csv"
TOWN_SEASON_EXPONENT = 0.15
TOWN_SEASON_PRIOR_DAYS = 120
# Essex Junction left Essex in July 2022; the file holds the two as one series.
TOWN_MEALS_ALIASES = {"Essex Junction": "Essex"}


# The model version, exported in oil_projections.json and logged with every
# live-test prediction, so the live test can score the current model on its own
# ("Current model" row; Sarge, 2026-12-01). Bump the date and the note in the
# same PR as any change to what a projection is (a model change), never for a
# data or display change.
MODEL_VERSION = "2026-12-02"
MODEL_NOTE = ("Town season from the state's restaurant sales by town (x0.15 power); the shop's "
              "own pump-out (1078) is on-demand, not projected; closers between "
              "seasons get a figure; month factor (Nov x0.95, Dec x0.92, Jan x0.93, "
              "Mar-Apr x1.05); estimates that never reach 75% or full sort by how full they are")


def cycle_factor(asof):
    """CYCLE_FACTOR x the build day's MONTH_FACTORS entry (1 for the other months)."""
    return CYCLE_FACTOR * MONTH_FACTORS.get(asof.month, 1.0)


_town_cache = {}


def load_town_meals():
    """{town: {(year, month): meals receipts in $k}} from TOWN_MEALS ({} without the file)."""
    if "meals" not in _town_cache:
        meals = defaultdict(dict)
        if TOWN_MEALS.exists():
            with TOWN_MEALS.open(newline="") as f:
                for r in csv.DictReader(f):
                    y, m = r["month"].split("-")
                    meals[r["town"]][(int(y), int(m))] = float(r["meals_k"])
        _town_cache["meals"] = dict(meals)
    return _town_cache["meals"]


def customer_towns():
    """customer_id -> the roster's town (oil_collections.json), the town every page shows."""
    if "towns" not in _town_cache:
        data = json.loads(COLLECTIONS.read_text()) if COLLECTIONS.exists() else {}
        _town_cache["towns"] = {c["customer_id"]: c.get("town") for c in data.get("customers", [])}
    return _town_cache["towns"]


def _meals_per_day(series, start, end):
    """Mean daily receipts over start..end-1 from monthly totals; None if a month is missing."""
    total, day = 0.0, start
    while day < end:
        month = series.get((day.year, day.month))
        if not month:
            return None
        total += month / calendar.monthrange(day.year, day.month)[1]
        day += timedelta(days=1)
    return total / (end - start).days


def _year_back(day):
    return day.replace(year=day.year - 1, day=min(day.day, 28 if day.month == 2 else day.day))


def town_season_factor(cid, start, asof):
    """
    (last year's receipts over start..asof / over the TOWN_SEASON_PRIOR_DAYS
    before start) ** TOWN_SEASON_EXPONENT for the customer's town; 1 without data.
    """
    town = customer_towns().get(cid)
    series = load_town_meals().get(TOWN_MEALS_ALIASES.get(town, town))
    if not series or asof <= start:
        return 1.0
    a, b = _year_back(start), _year_back(asof)
    gap = _meals_per_day(series, a, b)
    before = _meals_per_day(series, a - timedelta(days=TOWN_SEASON_PRIOR_DAYS), a)
    if not gap or not before:
        return 1.0
    return (gap / before) ** TOWN_SEASON_EXPONENT

# Sparsity-weighted lean (Sarge, 2026-11-02; sparsity_blend.md). The lean
# toward the typical pickup scales with how little pickup data a customer has,
# instead of CYCLE_BLEND's fixed half:
#     s = SPARSITY_K / (SPARSITY_K + gaps in the last 365 days)
#     w = s x min(1, days / usual gap)
# 1 gap a year -> 0.89, monthly -> 0.40, weekly -> 0.13; a single pickup has no
# rate, so s = 1 (all typical pickup). The ramp stays linear, so a
# just-emptied barrel still starts at zero. build_row replay, every pickup
# 2018-26: k chosen on 2021-23 among 169 rules (credibility, gap-count and
# median-gap ramps; floors; sqrt ramp). Ranked rows tie the fixed half
# (confirm 2024-26: WAPE 28.8 -> 28.5, CI -0.46 to -0.10; 2018-19 CI -0.38 to
# +0.25) -- a gradient-boosting benchmark on 21 features did no better
# (step 2, 2026-11-02), so the ranked model is at its ceiling. Frequent
# customers do NOT want s = 0: the straight line alone lost 1-2.5 points.
# What it adds is an ESTIMATE for will-call and limited-data rows (below).
SPARSITY_K = 8

# Will-call and limited-data rows get an estimate from the same formula
# (no rate yet: line 0 and s = 1; a single pickup's "usual gap" is
# ESTIMATE_PRIOR_GAP, the median first gap on 2021-23). Since 2026-11-02 the
# estimate is their projected gallons: ranked with everyone, shown on the ops
# pages and in route totals, with "limited data" / "will-call" as a grey label;
# they stay listed in their own section too (held_estimate). Once a barrel is half its usual gap in it is about right (confirm
# bias: 1 pickup -0.5%, 2 pickups/comeback +9%, will-call +2%); a pickup
# BEFORE half the gap runs 40-60% low, because those are customers calling
# with a full barrel. The typical pickup beside it covers that case
# (sparsity_blend.md, step 3).
ESTIMATE_PRIOR_GAP = 44
ESTIMATE_MAX_DAYS = STALE_DAYS
# Range: 20th/80th percentile of actual / estimate on 2021-23 (k = 8 linear);
# inside on 2024-26: 57%, 58%, 64%; 2018-19: 64%, 59%, 51%.
ESTIMATE_RANGE_FACTORS = {
    "1 pickup": (0.59, 2.27),
    "2 pickups / comeback": (0.60, 1.59),
    "will-call": (0.75, 2.04),
}

# Closers held out as seasonal holdouts get an estimate too (Sarge, 2026-11-30;
# README "route-total accuracy"). Scored on route-days (day x region) in the
# build_row replay, every pickup 2018-26: chosen on 2021-23, confirmed on
# 2024-26 and 2018-19.
#   Closed (H1): its own off-season trickle, level + OFFSEASON rate x days since
#     the clock started; the rate is its mean daily production on closed-month
#     days over the last 2 years (none with fewer than OFFSEASON_MIN_DAYS such
#     days, so 0). Also added to a ranked closer off-season row for its closed
#     days. 54 pickups, 38 route-days: route-day WAPE -3.4 points (CI -5.8 to
#     -1.5); 2021-23 -5.0, 2024-26 -2.7 (CI -8.2 to -0.1), 2018-19 a tie.
#     Heavier rules (a quarter of the open rate, half a pickup) gained more on
#     2021-23 but ran route-days 13% over on 2024-26: lean steady.
#   Season open, awaiting its first pickup (J4): the season's opening as a
#     pickup, ramping to the typical pickup over the usual gap, x CYCLE_FACTOR
#     (level_projection with no rate and a full lean). 104 pickups, 76
#     route-days: route-day WAPE -9.7 (CI -15.4 to -4.7), bias -25% -> +1%;
#     2024-26 -10.8 (CI -19.8 to -3.5), 2018-19 -22.5, 2021-23 -3.4 (a tie);
#     24 customers better, 1 worse. The open-season rate x days since opening
#     ran 43% over: seasons open on the 1st of the month here.
# Both only within ESTIMATE_MAX_DAYS of the clock start, as held_estimate; none
# for a row marked closed for the season on the site.
OFFSEASON_WINDOW_DAYS = 730
OFFSEASON_MIN_DAYS = 60
# Range: 20th/80th percentile of actual / estimate on 2021-23
# (backtest_closer_estimates.py). A closed closer's trickle is light by design
# (lean steady): 80% of its pickups beat x1.83, so its low end is the estimate
# itself, not above it.
CLOSER_RANGE_FACTORS = {
    "closed": (1.0, 11.83),
    "awaiting first pickup": (0.55, 2.16),
}

RECENT_PICKUPS = 10             # "recent" for the strong capacity flag
SOFT_FLAG_YEARS = 2             # "recent" for the soft capacity flag

# Complete past calendar years for collections_per_year. 2020 is excluded on
# purpose: 1,449 pickups against 1,863 in 2019 and 1,895 in 2021, a real dip
# that would drag a customer's cadence down. The current year is excluded as
# incomplete.
COMPLETE_YEARS = (2023, 2024, 2025)

MONTHS = ss.MONTHS

FLAG_OVER_CAPACITY = "Collection exceeds listed capacity - check capacity"
FLAG_CAPACITY_STALE = "Capacity likely stale/wrong"
FLAG_CAPACITY_MISSING = "Capacity missing"
FLAG_CAPACITY_LOW = "Capacity below typical pickup"
FLAG_ABOVE_CAPACITY = "Projected above listed capacity — review capacity/model."

SECTION_RANKED = "ranked"
SECTION_SEASONAL = "seasonal holdout"
SECTION_EVENT = "event-driven"
SECTION_ON_DEMAND = "on-demand / unlimited"
SECTION_LUMP_SUM = "lump-sum / interval-based"
SECTION_WILL_CALL = "will-call"
SECTION_STALE = "stale"
# "insufficient data" until 2026-11-02 (Sarge and Jim: "limited data"); the
# live test log keeps the old name in its frozen rows.
SECTION_INSUFFICIENT = "limited data"

# Marked inactive on the site's customer page (Sarge, 2026-11-02): listed, no projection.
SECTION_INACTIVE = "inactive"

SECTION_ORDER = [SECTION_RANKED, SECTION_SEASONAL, SECTION_EVENT,
                 SECTION_ON_DEMAND, SECTION_LUMP_SUM, SECTION_WILL_CALL, SECTION_STALE,
                 SECTION_INSUFFICIENT, SECTION_INACTIVE]

# Final model statuses. model_status on every row is one of these.
STATUS_DEFAULT = "50/50 default"
STATUS_TRUE_CLOSER = "true closer"
STATUS_SEMI_CLOSER = "semi-closer / call-driven"
STATUS_OPEN_ISH = "seasonal open-ish"
STATUS_EVENT = "event-driven"
STATUS_ON_DEMAND = "on-demand / unlimited"
STATUS_LUMP_SUM = "lump-sum / interval-based"
STATUS_WILL_CALL = "will-call (detected)"
STATUS_DETECTED_CLOSER = "closer (detected)"
STATUS_INSUFFICIENT = "limited data"
STATUS_STALE = "stale - projection not meaningful"
STATUS_SITE_INACTIVE = "inactive (marked on the site)"
STATUS_SITE_CLOSED = "closed for the season (marked on the site)"
STATUS_SITE_WILL_CALL = "will-call (marked on the site)"

# Statuses that never take a daily-rate urgency, whatever the date.
NO_RATE_SECTIONS = {
    STATUS_EVENT: SECTION_EVENT,
    STATUS_ON_DEMAND: SECTION_ON_DEMAND,
    STATUS_LUMP_SUM: SECTION_LUMP_SUM,
}
SEASONAL_STATUSES = {STATUS_TRUE_CLOSER, STATUS_SEMI_CLOSER, STATUS_DETECTED_CLOSER}

# The automatic heuristic, kept as a REVIEW HINT for customers not in
# MODEL_OVERRIDES. It never moves a row out of the ranking on its own.
HINT_CLOSER = "likely closer / reopening rule needed"
HINT_SEASONAL = "likely seasonal / needs separate rule"


# ─────────────────────────────────────────────
# Model-status overrides
# ─────────────────────────────────────────────

class Override(NamedTuple):
    status: str
    name: str                   # asserted against the pickup record
    season: str | None          # month-level active season, "Nov-Apr"
    reason: str


# Human-reviewed, keyed by customer id -- never by name, which the region code
# learned the hard way ("Winooski" contains "ski"). `name` is checked against
# the latest pickup record at build time so a mistyped or reused id fails loudly.
#
# Seasons are month-level only. They are the active block inferred by
# build_fringe_seasonal_candidates.active_block, except where noted; the build
# prints a warning if the live inference drifts from what is written here.
#
# STATUS_LUMP_SUM is supported but deliberately unused: nothing in the data
# justifies it for any account yet.
MODEL_OVERRIDES = {
    # ── on-demand / unlimited ──
    423: Override(STATUS_ON_DEMAND, "Perrigo Nutritionals", None,
                  "Bulk account: ~8,200 gal/yr against a listed 500, a single "
                  "13,400-gal pickup in Jun 2026. Not a barrel."),
    1078: Override(STATUS_ON_DEMAND, "BBB- Pump oil @ Shop", None,
                   "Our own shop's tank, pumped when we choose (Sarge, 2026-12-02): "
                   "25-400 gal at gaps of days to months. Projected 396 on 2026-11-14 "
                   "when 25 were pumped, over half of Route 2 East/Route 5's live-test "
                   "over-projection. Not a customer barrel."),

    # ── true closers: held out whenever the month is outside the season ──
    1388: Override(STATUS_TRUE_CLOSER, "Okemo- Mountain Resort", "Dec-Apr",
                   "Pickups only Dec-Apr in both seasons it has; May-Sep index "
                   "0.00. Two years only."),
    225: Override(STATUS_TRUE_CLOSER, "Mount Ellen", "Nov-Apr",
                  "Quiet May-Oct, repeatability 0.97 over 3 years."),
    817: Override(STATUS_TRUE_CLOSER, "Suicide 6= Saskadena", "Nov-Apr",
                  "Quiet May-Oct, repeatability 0.84 over 3 years."),
    901: Override(STATUS_TRUE_CLOSER, "Main Lodge (Mt. Snow)", "Oct-Apr",
                  "Quiet Jun-Aug, repeatability 0.90; May pickups are "
                  "season-end cleanouts."),
    902: Override(STATUS_TRUE_CLOSER, "Carinthia Lodge (Mt. Snow)", "Oct-Apr",
                  "3-month quiet block repeats, repeatability 0.80. Close call: "
                  "one July pickup (2023) in three summers."),
    529: Override(STATUS_TRUE_CLOSER, "Jay Peak-Stateside (loading dock)", "Nov-Jun",
                  "Quiet Jul, low Aug-Oct, repeatability 0.85. Close call: one "
                  "October pickup (2024)."),
    # Golf courses under the detector's 300 gal/yr floor (Sarge, 2026-10-18):
    # without these the return stage or the 50/50 kept them filling all winter.
    1498: Override(STATUS_TRUE_CLOSER, "Barre Country Club-Plainfield", "May-Oct",
                   "Golf course (Sarge, 2026-11-02). One pickup on this account; the old "
                   "one (602, Barre Country Club) ran Apr 30-Nov 2, 2015-19. Without it, "
                   "its 1-pickup estimate read 150/150 full in November."),
    1059: Override(STATUS_TRUE_CLOSER, "Sugarbush Resort Golf Course", "Jun-Oct",
                   "Golf course: pickups only Jun-Oct since 2022 (its one November "
                   "pickup, 2021-11-29, was its first). ~150 gal/yr."),
    517: Override(STATUS_TRUE_CLOSER, "Enosburgh Falls Country Club", "Jun-Oct",
                  "Golf course: pickups only Jun-Oct since 2018. ~100 gal/yr."),
    1346: Override(STATUS_TRUE_CLOSER, "Cravens Food Truck-Middlebury", "Jun-Nov",
                   "Food truck, closed Dec 1 to Jun 1 (Sarge, 2026-11-19): no pickups "
                   "Nov 25 2025 - Jun 12 2026. One complete year, so the detector "
                   "cannot see it until 2027."),

    # ── semi-closer / call-driven: held out while off-season AND silent ──
    934: Override(STATUS_SEMI_CLOSER, "Okemo-Jackson Gore Inn", "Dec-Apr",
                  "Dec-Apr pickups plus summer calls (Jul, Aug 2025), none in "
                  "summer 2026. Two years only. Season set from the pickup "
                  "months: the index shape (inferred Oct-Mar) spreads the first "
                  "December pickup back into autumn."),
    900: Override(STATUS_SEMI_CLOSER, "Grand Summit Hotel (Mt. Snow)", "Aug-Apr",
                  "Slow May-Jul rather than shut (Sarge, 2026-11-19): its summer gaps end "
                  "with 35-63% of the oil its open rate makes (May 13 - Nov 11 2026: 140 "
                  "gal over 182 days). Held out only while off-season AND silent."),
    903: Override(STATUS_SEMI_CLOSER, "Cousins (Mt. Snow)", "Oct-Apr",
                  "Quiet May-Aug with 2 isolated off-season months of production."),
    527: Override(STATUS_SEMI_CLOSER, "Jay Peak- Hotel Jay -OutsideNow", "Nov-Jun",
                  "Quiet Jul-Oct with 5 isolated off-season months of production."),
    803: Override(STATUS_SEMI_CLOSER, "Toziers-", "Apr-Oct",
                  "2,165 gal/yr; quiet Dec-Feb with November pickups in 2 of 3 years."),
    1056: Override(STATUS_SEMI_CLOSER, "Quechee Gorge Snack Bar", "Mar-Oct",
                   "Quiet Dec-Feb with Nov/Dec off-season pickups."),
    1352: Override(STATUS_SEMI_CLOSER, "Gondola’s Downtown Morrisville", "Apr-Nov",
                   "Apr-Nov, as the old detector read it (Sarge, 2026-11-19). One "
                   "complete year, so the detector cannot see it until 2027."),
    824: Override(STATUS_SEMI_CLOSER, "White Cottage", "Apr-Nov",
                  "Apr-Nov (Sarge, 2026-11-19). Pickups May to early Nov; the "
                  "detector reads Mar-Nov, its spring oil spread back into March."),

    # ── seasonal open-ish: strong season, never shuts; stays on 50/50 ──
    270: Override(STATUS_OPEN_ISH, "Stowe Mountain-Spruce Peak", None,
                  "Trough index 0.49, repeatability 0.96. Open year-round."),
    526: Override(STATUS_OPEN_ISH, "Jay Peak-waterslide", None,
                  "Trough index 0.55, repeatability 0.87. Open year-round."),
    224: Override(STATUS_OPEN_ISH, "Sugarbush Resort", None,
                  "Trough index 0.30, repeatability 0.76. Open year-round."),
    1219: Override(STATUS_OPEN_ISH, "Mad River Glen", None,
                   "Trough index 0.45, repeatability 0.61. Open year-round."),

    # ── year-round: never closes; overrides the closer detector ──
    1130: Override(STATUS_DEFAULT, "Texas Roadhouse-# 1122-Mahoney", None,
                   "Year-round chain restaurant (Sarge, 2026-11-18). The detector read "
                   "Jan-Oct: its Nov-Dec 2025 oil came in on 2026-01-06, after the "
                   "detector's cutoff, and Oct 2024-Feb 2025 was one long gap. That "
                   "projected 0 gal on 2026-11-18, when 70 gal were collected."),
    724: Override(STATUS_DEFAULT, "Mad Taco-Middlebury", None,
                  "Year-round (Sarge, 2026-11-19). The old detector read Jan-Oct from "
                  "a quiet late 2025; open all year in 2022-23."),

    # ── event-driven: production follows an event calendar, not a daily rate ──
    413: Override(STATUS_EVENT, "Champlain Valley Expo", None,
                  "September fair peak at 5.9x an average month; Nov-Mar zero "
                  "every year."),
    836: Override(STATUS_EVENT, "Tunbridge Fair", None,
                  "One pickup a year, each September."),
    1509: Override(STATUS_EVENT, "Champlain Valley Fairgrounds, Lot P", None,
                   "Fairgrounds lot (Sarge, 2026-11-02), beside Champlain Valley Expo "
                   "(413). One 2,700-gal pickup; its 1-pickup estimate read 2,000/2,000 "
                   "full."),
}


# Projection types set on the customer page (Sarge, 2026-11-12; db/schema.sql
# site_model), read from customer_edits.csv by main(). Each one REPLACES the
# model's own choice and any MODEL_OVERRIDES entry for that id: the page holds
# the latest human decision. Seasonal is a semi-closer (held out while closed
# unless it called recently); will-call lists the row as will-call with its
# estimate, as a detected one; event has no daily rate. Keyed by id like the
# registry, but with no name to check: the id comes from the database. A
# shared-barrel member's type lands on its group's row (the lowest id).
SITE_MODEL_STATUS = {
    "will_call": STATUS_SITE_WILL_CALL,
    "seasonal": STATUS_SEMI_CLOSER,
    "event": STATUS_EVENT,
}
SITE_MODEL_TEXT = {"will_call": "will-call", "seasonal": "seasonal", "event": "event-driven"}
SITE_OVERRIDES = {}


def site_overrides(edits):
    """customer_id -> Override from the site's projection types (`edits`: load_site_edits())."""
    group_of = {cid: min(g.members) for g in SHARED_CONTAINERS for cid in g.members}
    out = {}
    for cid in sorted(edits):
        model = (edits[cid].get("model") or "").strip()
        season = (edits[cid].get("season") or "").strip() or None
        if model not in SITE_MODEL_STATUS:
            continue
        if model == "seasonal" and not season:
            continue                # no months: nothing to route on
        reason = f"marked {SITE_MODEL_TEXT[model]} on the site" + (f" ({season})" if season else "")
        out.setdefault(group_of.get(cid, cid),
                       Override(SITE_MODEL_STATUS[model], None,
                                season if model == "seasonal" else None, reason))
    return out


def override_for(cid):
    """The site's projection type for this id, else its MODEL_OVERRIDES entry, else None."""
    return SITE_OVERRIDES.get(cid) or MODEL_OVERRIDES.get(cid)


# ─────────────────────────────────────────────
# Shared barrels and new owners
# ─────────────────────────────────────────────

class SharedContainer(NamedTuple):
    members: dict               # customer_id -> name expected on the account
    label: str                  # how the one barrel is shown
    note: str                   # split and evidence


# One physical barrel, several accounts. Each account records only ITS SHARE
# of the gallons (Henry's/Pascolo 35/35, Three Penny/Namaste 67/33 on every
# joint pickup), so the barrel's history is the members' gallons summed by
# date, and both rates work on that unchanged. CONVENTION (Sarge and Jim,
# 2026-10-06): every member lists the FULL barrel capacity on the site; the
# split lives in the names, for people. Nothing here reads a % from a name.
#
# Shown as one row, under the lowest member id. A group whose members list
# different capacities is flagged until the site is converted. A member's
# name is checked against the account; a rename is FLAGGED, not fatal, so
# renaming an account to show its split never stops the nightly.
#
# NOT a shared barrel: Pitchers Inn (219) and Warren Store (288) are two 65-gal
# barrels in one shed, pumped together with the total split evenly. Kept as
# two stops for now (Sarge, 2026-10-06; asking Jim).
SHARED_CONTAINERS = [
    # ── barrel size confirmed by Sarge / Jim ──
    SharedContainer({143: "Julio's-67%", 169: "Oakes and Evelyn-33%"},
                    "Julio's + Oakes and Evelyn", "67/33; 150 gal barrel"),
    SharedContainer({544: "Johnsons Chinese Kitchen 90%",
                     543: "Marsala Salsa/ Pizzeria -Johnson-10%"},
                    "Johnsons Chinese Kitchen + Marsala Salsa", "90/10; 150 gal barrel"),
    SharedContainer({327: "RiRa's 40%", 328: "Sweetwaters 2.0!!!- 50%",
                     1273: "BKK-inTheAlley 10%"},
                    "RiRa's + Sweetwaters + BKK-inTheAlley",
                    "40/50/10; 300 gal barrel for the three (Jim)"),
    SharedContainer({322: "Henrys Diner-50%", 323: "Pascolo 50% with Henrys"},
                    "Henrys Diner + Pascolo", "50/50; 150 gal barrel; shared since Jan 2026"),
    SharedContainer({130: "Three Penny Taproom 67%", 131: "Namaste ~ 33%"},
                    "Three Penny Taproom + Namaste", "67/33; 300 gal barrel"),
    SharedContainer({1054: "Duo Restaurant 50%-LOCK", 1055: "Tulip Bar and Cafe 50%-LOCK"},
                    "Duo Restaurant + Tulip Bar and Cafe",
                    "50/50; 300 gal (the site's own notes)"),
    # Barrel sizes below confirmed by Sarge, 2026-10-06, and set on the site.
    SharedContainer({304: "Hotel Vermont - 50%", 1037: "Hen of the Wood - 50%"},
                    "Hotel Vermont + Hen of the Wood", "50/50; 200 gal barrel"),
    SharedContainer({248: "Ranch Camp 50%", 287: "Backyard Tavern 50%"},
                    "Ranch Camp + Backyard Tavern", "50/50; 200 gal barrel"),
    SharedContainer({1214: "Pioneer Lakeshore Cafe 50%", 1215: "NY Oven Pizza 50%"},
                    "Pioneer Lakeshore Cafe + NY Oven Pizza", "50/50; 150 gal barrel"),
    SharedContainer({1286: "The PizzeriaVeritas50%", 1287: "Trattoria Delia 50%"},
                    "Pizzeria Veritas + Trattoria Delia", "50/50; 200 gal barrel"),
    SharedContainer({308: "Ruben James (RJs) (Ali Babas)- 0421",
                     311: "Ahli Baba's (split with RJs)"},
                    "Ruben James + Ahli Baba's", "50/50; 200 gal barrel"),
    SharedContainer({501: "Positive Pie 3 ~25%", 502: "Village Restaurant-Hardwick~ 50%",
                     504: "Cork & Fork/Scale House ~25%"},
                    "Positive Pie + Village Restaurant + Cork & Fork (Hardwick)", "25/50/25; 200 gal barrel"),
    SharedContainer({1053: "Namaste Garden 50%-Essex Jct", 1402: "Pick Thai -50% EssexJCT"},
                    "Namaste Garden + Pick Thai", "50/50; 200 gal barrel"),
    SharedContainer({159: "Northfield Pizza/ Depot Square 50%", 162: "O'Maddis 50%"},
                    "Northfield Pizza + O'Maddis", "50/50; 100 gal barrel"),
    SharedContainer({1246: "Junction Restaurant-50%-North Troy",
                     1436: "JNETME CONCESSIONS 50%-North Troy"},
                    "Junction Restaurant + JNETME Concessions", "50/50; 150 gal barrel"),
]


class Theft(NamedTuple):
    name: str
    note: str


# Confirmed thefts, keyed by (customer id, date the theft was found). Sarge's
# rule (2026-10-23): the gap from the last pickup to the next one spans the
# theft, and its gallons are short by what was stolen, so it is left out of
# every rate -- the rate comes from the other gaps in the window (5 of the
# last 6, not reaching further back), and no stolen gallons are estimated
# into it. The oil clock restarts at the theft from zero: what the driver
# enters is what was collected (Sarge, 2026-10-23) -- a 1 means nothing was
# left, x gallons means x were left and pumped, so either way the barrel is
# empty and the entry is already a check or a pickup. A qty-1 check is never
# labelled a theft automatically: Jim confirms each one first. Name checked,
# flagged on mismatch. Thefts marked on the site join these at build time
# (load_site_thefts): marking one on My Route or the customer page IS the
# confirmation. An entry here wins over the site's for the same id and day.
THEFTS = {
    (325, date(2026, 10, 21)): Theft("Farmhouse", "Barrel found robbed; recorded as qty 1"),
}


class HistoryStart(NamedTuple):
    name: str
    start: date
    note: str


# An existing account taken over by a new business: pickups and empty checks
# before `start` belong to the old one and are ignored. Name checked, flagged
# on mismatch (as for shared barrels).
HISTORY_STARTS = {
    133: HistoryStart("JJ’s- Langdon Street Tavern", date(2026, 9, 22),
                      "New owner; the account's earlier pickups were Langdon Street Tavern"),
    # Mad Moose opened 2025-12-26 in the closed Blue Stone (Sarge, 2026-10-15);
    # 2026-01-01 for ease. The 129-day gap before 2026-02-05 is the changeover.
    208: HistoryStart("Mad Moose/Blue Stone-Waitsfield", date(2026, 1, 1),
                      "New owner; the account's earlier pickups were Blue Stone"),
}


def _check_registries():
    seen = {}
    for group in SHARED_CONTAINERS:
        for cid in group.members:
            if cid in seen:
                raise SystemExit(f"customer {cid} is in two SHARED_CONTAINERS groups")
            if cid in MODEL_OVERRIDES:
                raise SystemExit(f"customer {cid} is in both SHARED_CONTAINERS and "
                                 "MODEL_OVERRIDES; routing would be ambiguous")
            seen[cid] = group.label


def _renamed(cid, expected, pickups):
    """A flag when the account's current name is not the one configured."""
    current = pickups[-1]["name"] if pickups else None
    if current is None or current == expected:
        return None
    return (f"Account {cid} is now named {current!r} on the site (configured "
            f"{expected!r}); check the registry")


def apply_history_starts(pickups, empty_checks):
    """
    Drop pickups and empty checks before each HISTORY_STARTS date, in place.
    Returns customer_id -> extras for the row (start, name, town, flags).
    """
    extras = {}
    for cid, hs in HISTORY_STARTS.items():
        before = pickups.get(cid, [])
        flag = _renamed(cid, hs.name, before)
        extras[cid] = {
            "history_start": hs.start,
            "name": before[-1]["name"] if before else hs.name,
            "town": before[-1]["town"] if before else "",
            "flags": [flag] if flag else [],
            "note": hs.note,
        }
        pickups[cid] = [p for p in before if p["date"] >= hs.start]
        if cid in empty_checks:
            empty_checks[cid] = [d for d in empty_checks[cid] if d >= hs.start]
    return extras


def combine_shared(pickups, empty_checks, capacities, regions, active):
    """
    Fold each SHARED_CONTAINERS group into one customer under its lowest id,
    in place. Returns that id -> extras for the row (label, members, flags).

    Gallons are summed by date: each account records only its share, so the
    sum is the barrel. The combined capacity is the members' common listed
    capacity, or the largest with a flag while the site disagrees.
    """
    extras = {}
    for group in SHARED_CONTAINERS:
        ids = sorted(group.members)
        key = ids[0]
        flags = [f for f in (_renamed(cid, group.members[cid], pickups.get(cid, []))
                             for cid in ids) if f]

        gallons = defaultdict(int)
        for cid in ids:
            for p in pickups.get(cid, []):
                gallons[p["date"]] += p["gallons"]
        first_town = next((pickups[cid][-1]["town"] for cid in ids if pickups.get(cid)), "")
        merged = [{"date": d, "gallons": gallons[d], "name": group.label, "town": first_town}
                  for d in sorted(gallons)]

        caps = {cid: capacities.get(cid) for cid in ids}
        listed = sorted({c for c in caps.values() if c is not None})
        if len(listed) > 1:
            flags.append(
                "Members list different capacities ("
                + ", ".join(f"{caps[c]:g}" if caps[c] is not None else "none" for c in ids)
                + "): the convention is the full barrel on each")

        member_regions = []
        for cid in ids:
            for name in regions.get(cid, []):
                if name not in member_regions:
                    member_regions.append(name)

        checks = sorted({d for cid in ids for d in empty_checks.get(cid, ())})
        any_active = any(cid in active for cid in ids)

        for cid in ids:
            pickups.pop(cid, None)
            empty_checks.pop(cid, None)
            active.discard(cid)
        if merged:
            pickups[key] = merged
        if checks:
            empty_checks[key] = checks
        capacities[key] = listed[-1] if listed else None
        regions[key] = member_regions
        if any_active:
            active.add(key)

        extras[key] = {
            "shared_label": group.label,
            "members": [{"id": cid, "name": group.members[cid],
                         "capacity": caps[cid]} for cid in ids],
            "flags": flags,
            "note": group.note,
        }
    return extras


def load_site_thefts():
    """(customer_id, day) -> Theft for thefts marked on the site (thefts.csv); {} without the file."""
    if not SITE_THEFTS.exists():
        print(f"  note: {SITE_THEFTS.name} missing; only the THEFTS registry applies")
        return {}
    with open(SITE_THEFTS, newline="") as f:
        return {(int(r["customer_id"]), date.fromisoformat(r["date"])):
                Theft(None, "Marked on the site")
                for r in csv.DictReader(f)}


def theft_registry():
    """THEFTS plus the site's thefts; the registry's entry wins for the same id and day."""
    return {**load_site_thefts(), **THEFTS}


def apply_thefts(pickups, asof, registry=None):
    """
    Mark the pickup that ends each theft's gap with `theft_gap`, in place,
    after combine_shared (a shared member's theft lands on its group). Returns
    customer_id -> [(date found, Theft)] for thefts on or before `asof`, and
    customer_id -> rename flags.
    """
    group_of = {cid: g for g in SHARED_CONTAINERS for cid in g.members}
    thefts, flags = defaultdict(list), defaultdict(list)
    for (cid, day), theft in sorted((THEFTS if registry is None else registry).items()):
        if day > asof:
            continue
        group = group_of.get(cid)
        key = min(group.members) if group else cid
        history = pickups.get(key, [])
        if theft.name is None:
            pass                    # marked on the site: the id is the database's
        elif group and group.members[cid] != theft.name:
            flags[key].append(f"THEFTS[{cid}] names {theft.name!r} but the group "
                              f"lists {group.members[cid]!r}; check the registry")
        elif not group:
            flag = _renamed(cid, theft.name, history)
            if flag:
                flags[key].append(flag)
        thefts[key].append((day, theft))
        after = next((p for p in history if p["date"] >= day), None)
        if after is not None:
            after["theft_gap"] = day
    return thefts, flags


def load_oil_left(asof):
    """customer_id -> {date: gallons left} for Oil Left checks on or before `asof`."""
    left = defaultdict(dict)
    if not OIL_LEFT.exists():
        print(f"  note: {OIL_LEFT.name} missing; no Oil Left applied")
        return left
    with open(OIL_LEFT, newline="") as f:
        for row in csv.DictReader(f):
            day = date.fromisoformat(row["date"])
            if day <= asof:
                left[int(row["customer_id"])][day] = int(row["gallons_left"])
    return left


def apply_oil_left(pickups, oil_left):
    """
    After apply_history_starts and combine_shared. A shared member's check
    lands on its group (the largest when two members record the same barrel
    that day), and checks before a HISTORY_STARTS date are dropped. A check on
    a pickup's day is what that pickup left, so it is set as `left` on the
    day's last pickup, in place, for gap_oil. Returns customer_id ->
    [(date, gallons left)] in date order, for the level anchor in build_row.
    """
    group_of = {cid: min(g.members) for g in SHARED_CONTAINERS for cid in g.members}
    merged = defaultdict(dict)
    for cid, days in oil_left.items():
        key = group_of.get(cid, cid)
        start = HISTORY_STARTS[key].start if key in HISTORY_STARTS else None
        for day, gallons in days.items():
            if start is None or day >= start:
                merged[key][day] = max(gallons, merged[key].get(day, 0))
    out = {}
    for key, days in merged.items():
        last_on = {p["date"]: p for p in pickups.get(key, [])}
        for day, gallons in days.items():
            if day in last_on:
                last_on[day]["left"] = gallons
        out[key] = sorted(days.items())
    return out


def theft_gap(pickups, i):
    """True when the gap ending at pickup i spans a theft (THEFTS)."""
    return "theft_gap" in pickups[i]


def gap_oil(pickups, i):
    """
    Oil produced over the gap ending at pickup i: what was collected, plus
    what was left in the barrel after it, less what was left after the
    previous pickup (Oil Left). Never below zero. Without Oil Left it is the
    gallons collected.
    """
    oil = pickups[i]["gallons"] + pickups[i].get("left", 0)
    if i > 0:
        oil -= pickups[i - 1].get("left", 0)
    return max(oil, 0)


def span_rate(pickups, lo, hi):
    """
    bsm.rate_span -- gallons at pickups lo+1 .. hi over the days from lo to
    hi -- with any gap that spans a theft left out of both, and Oil Left
    added back (gap_oil). Without either it is bsm.rate_span exactly.
    """
    if lo is None or hi is None or lo < 0 or hi <= lo:
        return None
    gallons = days = 0
    for i in range(lo + 1, hi + 1):
        if theft_gap(pickups, i):
            continue
        gallons += gap_oil(pickups, i)
        days += (pickups[i]["date"] - pickups[i - 1]["date"]).days
    return gallons / days if days > 0 else None


def production(pickups):
    """
    (ss.daily_production, the days of any theft gap). A theft gap's gallons are
    zeroed and its days returned, so a window over them is measured on the
    other days instead of reading the theft as low production. Each gap's
    gallons are its gap_oil, so Oil Left counts as production.
    """
    marked = [i for i in range(1, len(pickups)) if theft_gap(pickups, i)]
    if not marked and not any("left" in p for p in pickups):
        return ss.daily_production(pickups), frozenset()
    daily = ss.daily_production(
        [pickups[0]] + [dict(p, gallons=0 if i in marked else gap_oil(pickups, i))
                        for i, p in enumerate(pickups) if i > 0])
    lost = {pickups[i]["date"] - timedelta(days=d) for i in marked
            for d in range((pickups[i]["date"] - pickups[i - 1]["date"]).days)}
    return daily, lost


def new_owner_row(cid, extra, capacity, regions, asof):
    """The row for a HISTORY_STARTS account with no pickup since its start."""
    start = extra["history_start"]
    flags = list(extra["flags"])
    return {
        "table_section": SECTION_INSUFFICIENT, "customer_id": cid,
        "customer": extra["name"], "town": extra["town"],
        "region_names": "; ".join(regions.get(cid, [])),
        "model_status": STATUS_INSUFFICIENT, "stage": None,
        "routing_reason": f"new owner since {start.isoformat()}, no pickup yet",
        "active_season": None, "review_hint": None, "flags": "; ".join(flags),
        "last_pickup_date": None, "days_since_last_pickup": (asof - start).days,
        "last_empty_check": None, "days_accumulating": (asof - start).days,
        "avg_collection": None, "avg_collection_all": None, "collections_per_year": None,
        "oil_rate_gpd_projected": None, "current_projected_gallons": None,
        "projected_range_low": None, "projected_range_high": None,
        "capacity": capacity, "collections_over_capacity_all_time": 0,
        "display_pct_full": None, "days_until_75pct": None, "days_past_75pct": None,
        "days_past_capacity": None, "days_past_full": None, "implied_periodicity_days": None,
        "model_projected_gallons": None, "line_projected_gallons": None,
        "usual_gap_days": None, "exposure_days": None, "raw_pct_of_listed_capacity": None,
        "town_factor": None, "model_days_until_75pct": None, "model_days_past_75pct": None,
        "model_days_past_capacity": None, "inferred_active_season": None,
        "override_reason": extra["note"], "current_month": MONTHS[asof.month - 1],
        "current_month_index": None, "top_month": None, "top_month_index": None,
        "bottom_month": None, "bottom_month_index": None,
        "oil_rate_gpd_prev_year": None, "oil_rate_gpd_prev_6_pickups": None,
        "oil_rate_gpd_pooled": None, "seasonal_last_year_gpd": None,
        "seasonal_recent_indexed_gpd": None,
        "model_wape_if_available": None, "confidence_band_used": "",
        "history_start": start, "registry_note": extra["note"],
        "_pickups": 0, "_first_pickup": "", "_season": None,
        "_findings": {"flags": flags, "over_all_time": 0, "over_recent_years": 0,
                      "over_last_n": 0, "median_recent": None, "mean_recent": None},
        "_recent_gallons": [],
    }


# ─────────────────────────────────────────────
# Rates
# ─────────────────────────────────────────────

def rate_last_six(pickups):
    """The last-6 rate at the live edge, or None."""
    if len(pickups) < WINDOW + 1:
        return None
    # bt.rate_rolling's own window at k = len(pickups): gallons at x-6..x-1
    # over the days from x-7 to x-1. A theft gap inside it is dropped, not
    # replaced: 5 gaps (Sarge, 2026-10-23).
    n = len(pickups)
    return span_rate(pickups, n - 1 - WINDOW, n - 1)


def rate_prev_year_asof(pickups, asof, lookback=YEAR_DAYS):
    """
    The previous-year rate at a live as-of date, or None.

    THE SAME FORMULA AS bt.rate_prev_year in backtest_steady_rate.py, keyed to
    a calendar date instead of a test-pickup index: that function reads
    pickups[k]["date"], which does not exist at the live edge where there is no
    next pickup yet. IF ONE CHANGES, CHANGE BOTH.

        x-j   = the latest pickup at least `lookback` days before `asof`
        rate  = gallons at x-j+1 .. last  over  date(last) - date(x-j)
    """
    if len(pickups) < 2:
        return None

    cutoff = asof - timedelta(days=lookback)
    i = next((i for i in range(len(pickups) - 1, -1, -1)
              if pickups[i]["date"] <= cutoff), None)
    if i is None or i == len(pickups) - 1:
        return None

    return span_rate(pickups, i, len(pickups) - 1)


def rate_pooled(pickups):
    """
    Gallons over days across at most the last WINDOW gaps, or None.

    The window's first pickup only marks where the days start, so the FIRST
    pickup a customer ever had never contributes gallons. With 7+ pickups this
    is exactly rate_last_six.
    """
    n = len(pickups)
    if n < 2:
        return None
    return span_rate(pickups, max(0, n - 1 - WINDOW), n - 1)


def dormant_restart(pickups, asof, threshold=STALE_DAYS):
    """
    (index of the first pickup after a dormant gap, gap in days), or None.

    A gap longer than STALE_DAYS means the account went stale and came back:
    the history before it no longer describes the customer, and dividing its
    gallons by the dead months drags both 50/50 rates down (Schaffers,
    2026-10-05: 0.46 gal/day after a 448-day closure, ~2 since reopening).
    Applies only when NEW_MIN_PICKUPS pickups follow the gap and the gap sits
    inside a production window -- the last 7 pickups, or the previous-year span
    -- since outside both it changes nothing. Backtested in
    dormant_restart.md: the rate is then the new-customer pooled rate over the
    post-gap pickups. `threshold` exists for that backtest; production uses
    STALE_DAYS.
    """
    n = len(pickups)
    j = next((i for i in range(n - 1, 0, -1)
              if (pickups[i]["date"] - pickups[i - 1]["date"]).days > threshold), None)
    if j is None or n - j < NEW_MIN_PICKUPS:
        return None
    prev_year_start = next((i for i in range(n - 1, -1, -1)
                            if pickups[i]["date"] <= asof - timedelta(days=YEAR_DAYS)), 0)
    if j - 1 < max(min(n - 1 - WINDOW, prev_year_start), 0):
        return None
    return j, (pickups[j]["date"] - pickups[j - 1]["date"]).days


def comeback_hold(pickups, threshold=COMEBACK_HOLD_DAYS):
    """
    (gap in days, pickups since) when fewer than NEW_MIN_PICKUPS pickups follow
    the latest gap longer than `threshold`, else None. Such a customer is held
    as insufficient data, like a newcomer, until dormant_restart can take over.
    """
    n = len(pickups)
    for i in range(n - 1, max(n - NEW_MIN_PICKUPS, 0), -1):
        gap = (pickups[i]["date"] - pickups[i - 1]["date"]).days
        if gap > threshold:
            return gap, n - i
    return None


SEASONAL_LY_WEIGHT = 0.7         # Sarge's 70/30: last year vs the last 2 pickups
SEASONAL_LY_HALF_WIDTH = 21      # days either side of the date, a year back
# No growth factor on last year's rate: tried 2026-10-08 and removed the same
# day. It amplified any customer whose volume had shifted, at its peak season
# (recent_override.md; Skinny Pancake Quechee projected 151 gal vs ~100).


def window_rate(daily, first_date, center, half_width, lost=frozenset()):
    """
    Gallons per day over center +/- half_width, from spread production.
    THE SAME FORMULA AS backtest_phase2_rates.window_rate, which imports this
    module and so cannot be imported here. IF ONE CHANGES, CHANGE BOTH.
    `lost` (theft-gap days, from production()) is left out; the backtest has
    no thefts.
    """
    start, end = center - timedelta(days=half_width), center + timedelta(days=half_width)
    if start <= first_date + timedelta(days=60):
        return None
    days = [start + timedelta(days=i) for i in range((end - start).days + 1)]
    days = [d for d in days if d not in lost]
    return sum(daily.get(d, 0.0) for d in days) / len(days) if days else None


def seasonal_rate(pickups, factor, clock_start, asof):
    """
    The seasonal-open rate (seasonal_formulas.md, chosen 2026-10-08):

        A = 0.7 x last year's rate over asof +/- 3 weeks (1-2 years back,
            averaged) + 0.3 x the last 2 pickups' rate        -- Sarge's 70/30
        B = last 3 pickups' rate / the index of the days they cover
                                 x the index of the days being projected
        rate = (A + B) / 2, or whichever exists

    Returns (rate, A, B); rate is None when neither half can be formed.
    """
    n = len(pickups)
    daily, lost = production(pickups)
    first = pickups[0]["date"]
    years = [r for r in (window_rate(daily, first, asof - timedelta(days=YEAR_DAYS * back),
                                     SEASONAL_LY_HALF_WIDTH, lost) for back in (1, 2))
             if r is not None]
    last_year = statistics.fmean(years) if years else None
    last2 = span_rate(pickups, n - 3, n - 1) if n >= 3 else None
    a = (SEASONAL_LY_WEIGHT * last_year + (1 - SEASONAL_LY_WEIGHT) * last2
         if last_year is not None and last2 is not None else None)

    b = None
    if n >= 4:
        last3 = span_rate(pickups, n - 4, n - 1)
        covered = covered_index(factor, pickups, n - 4, n - 1)
        if last3 is not None and covered > 0:
            b = last3 / covered * cf.gap_weighted(factor, clock_start, asof)

    halves = [h for h in (a, b) if h is not None]
    return (statistics.fmean(halves) if halves else None), a, b


def covered_index(factor, pickups, lo, hi):
    """cf.gap_weighted over pickups lo..hi, leaving out any theft gap."""
    marked = [i for i in range(lo + 1, hi + 1) if theft_gap(pickups, i)]
    if not marked:
        return cf.gap_weighted(factor, pickups[lo]["date"], pickups[hi]["date"])
    total = days = 0
    for i in range(lo + 1, hi + 1):
        if i in marked:
            continue
        a, b = pickups[i - 1]["date"], pickups[i]["date"]
        total += cf.gap_weighted(factor, a, b) * (b - a).days
        days += (b - a).days
    return total / days if days else 0.0


def seasonal_factor(cid, pickups, asof):
    """
    The 12-month index when the customer is seasonal-open for asof's year,
    scored from complete years before it; otherwise None. The shuffles are
    seeded per customer and year so the result never depends on build order.
    """
    season = seasonal_open.season_for_year(pickups, asof.year)
    rng = random.Random(f"{cid}-{asof.year}")
    label, _ = seasonal_open.classify(season, rng)
    return season["factor"] if label == seasonal_open.SEASONAL_OPEN else None


def open_season_spec(closed):
    """Detected closed months -> the registry's season format, e.g. 'Apr-Oct'."""
    first = next(m for m in range(12) if m not in closed and (m - 1) % 12 in closed)
    last = (first + 12 - len(closed) - 1) % 12
    return f"{MONTHS[first]}-{MONTHS[last]}"


def detected_closer(cid, pickups, asof):
    """
    A pseudo-override for a customer the detector finds closing each year
    (seasonal_open.closed_months, from the complete years before asof's
    year), or None. Routed like a semi-closer: held out off-season only once
    silent, so a real off-season call still ranks it -- the detector put
    2% of gallons in predicted-closed months on the 2024-25 holdout.
    """
    closed = seasonal_open.closed_months(pickups, asof.year, asof=asof)
    if not closed:
        return None
    spec = open_season_spec(closed)
    return Override(STATUS_DETECTED_CLOSER, pickups[-1]["name"], spec,
                    f"detected: closed {MONTHS[(MONTHS.index(spec.split('-')[1]) + 1) % 12]}"
                    f"-{MONTHS[(MONTHS.index(spec.split('-')[0]) - 1) % 12]} over the "
                    f"{seasonal_open.CLOSED_YEARS_BACK} complete years before {asof.year}")


def rate_open_season(pickups, spec):
    """
    Gallons over days across at most the last WINDOW gaps that lie wholly in
    season, or None with fewer than CLOSER_MIN_OPEN_GAPS. The 50/50 averages
    in the closed months and under-projects an open closer by ~21 WAPE points
    (seasonal_closed.md). The first pickup ever never contributes gallons.
    """
    open_months = season_months(spec)
    gallons = days = used = 0
    for i in range(len(pickups) - 1, 0, -1):
        a, b = pickups[i - 1]["date"], pickups[i]["date"]
        span = (b - a).days
        if span <= 0 or theft_gap(pickups, i) or any(
                (a + timedelta(days=d)).month - 1 not in open_months
                for d in range(1, span + 1)):
            continue
        gallons += gap_oil(pickups, i)
        days += span
        used += 1
        if used == WINDOW:
            break
    return gallons / days if used >= CLOSER_MIN_OPEN_GAPS and days else None


def will_call_signal(pickups, asof):
    """
    The routing reason when the gaps over the last WILL_CALL_WINDOW_DAYS say
    will-call, else None. Gaps longer than WILL_CALL_CLOSURE_MULTIPLE x the
    median are a closer's off-season and are left out of the irregularity
    measure, so a summer business is not called irregular for closing.
    """
    recent = [p for p in pickups
              if p["date"] >= asof - timedelta(days=WILL_CALL_WINDOW_DAYS)]
    if len(recent) < NEW_MIN_PICKUPS:
        return None
    gaps = [g for g in ((b["date"] - a["date"]).days for a, b in zip(recent, recent[1:]))
            if g > 0]
    if not gaps:
        return None
    median = statistics.median(gaps)
    if median > WILL_CALL_MEDIAN_GAP:
        return f"median gap {median:.0f} days (over {WILL_CALL_MEDIAN_GAP})"
    open_gaps = [g for g in gaps if g <= WILL_CALL_CLOSURE_MULTIPLE * median]
    if len(open_gaps) >= 3:
        spread = statistics.pstdev(open_gaps) / statistics.fmean(open_gaps)
        if spread > WILL_CALL_GAP_CV:
            return f"irregular gaps (sd/mean {spread:.2f}, over {WILL_CALL_GAP_CV})"
    return None


# ─────────────────────────────────────────────
# Inputs
# ─────────────────────────────────────────────

def load_towns():
    """customer_id -> the town oil_scraper.py exports for showing (roster `town`).

    It carries the per-id corrections (CITY_TOWN_BY_CUSTOMER,
    OUT_OF_STATE_BY_CUSTOMER), so an out-of-state customer shows its place
    rather than the source site's wrong city. Older rosters lack the field.
    """
    data = json.loads(COLLECTIONS.read_text())
    return {c["customer_id"]: c["town"] for c in data["customers"] if c.get("town")}


def load_active_ids():
    """customer_ids flagged active in the exported roster."""
    data = json.loads(COLLECTIONS.read_text())
    return {c["customer_id"] for c in data["customers"] if c.get("is_active")}


def load_empty_checks(asof):
    """customer_id -> sorted dates of RESET_QTYS entries on or before `asof`."""
    checks = defaultdict(list)
    if not NON_PICKUPS.exists():
        print(f"  note: {NON_PICKUPS.name} missing; no empty-check resets applied")
        return checks
    with open(NON_PICKUPS, newline="") as f:
        for row in csv.DictReader(f):
            day = date.fromisoformat(row["date"])
            if int(row["qty"]) in RESET_QTYS and day <= asof:
                checks[int(row["customer_id"])].append(day)
    for days in checks.values():
        days.sort()
    return checks


def load_site_edits():
    """customer_id -> {"name", "town", "capacity", "status", "status_since", ...} as strings
    (blank = the source site's); {} without the file."""
    if not SITE_EDITS.exists():
        return {}
    with open(SITE_EDITS, newline="") as f:
        return {int(r["customer_id"]): {k: (v or "").strip() for k, v in r.items() if k != "customer_id"}
                for r in csv.DictReader(f)}


def next_season_start(spec, after):
    """The first day of the season `spec` ("May-Oct") that falls after `after`, or None without one."""
    if not spec:
        return None
    first = MONTHS.index(spec.split("-")[0]) + 1
    start = date(after.year, first, 1)
    return start if start > after else date(after.year + 1, first, 1)


def site_status_plan(cid, pickups, asof, edit):
    """
    What a status set on the customer page does to one customer's row
    (db/schema.sql, site_status), as (hold, reset):
      hold   (status, reason) forced on the row: no projection; or None
      reset  a day the oil clock restarts on (an empty check), or None
    A pickup after the status's day ends it. Closed for the season holds the
    row until its usual season start, then starts the clock there, so a
    forgotten "open" costs nothing; with no known season it holds until marked
    open or a pickup. Open for the season starts the clock on its day.
    """
    status, since = (edit or {}).get("status"), (edit or {}).get("status_since")
    if not status or not since:
        return None, None
    since = date.fromisoformat(since)
    if pickups and pickups[-1]["date"] > since:
        return None, None
    if status == "inactive":
        return (STATUS_SITE_INACTIVE, SECTION_INACTIVE, f"marked inactive on the site, {since.isoformat()}"), None
    if status == "open":
        return None, since
    if status == "closed_season":
        override = override_for(cid) or (detected_closer(cid, pickups, asof) if pickups else None)
        start = next_season_start(override.season if override else None, since)
        if start and start <= asof:
            return None, start
        return (STATUS_SITE_CLOSED, SECTION_SEASONAL,
                f"marked closed for the season on the site, {since.isoformat()}; "
                + (f"projecting again from {start.isoformat()}, its usual season start" if start
                   else "no usual season known: marked open, or a pickup, restarts it")), None
    return None, None


def load_capacities():
    """customer_id -> capacity, or None when missing or not positive; a site edit wins."""
    capacities = {}
    with open(CAPACITY_CACHE, newline="") as f:
        for row in csv.DictReader(f):
            try:
                value = float(row["capacity"])
            except (TypeError, ValueError):
                value = 0.0
            capacities[int(row["customer_id"])] = value if value > 0 else None
    for cid, edit in load_site_edits().items():
        try:
            value = float(edit["capacity"])
        except ValueError:
            continue
        capacities[cid] = value if value > 0 else None
    return capacities


def load_regions():
    """customer_id -> region display names, in the exported region order."""
    data = json.loads(OIL_DATA.read_text())
    order = list(data.get("region_names", [])) + [data.get("other_region", "Other")]
    rank = {name: i for i, name in enumerate(order)}

    regions = defaultdict(list)
    for name, ids in data.get("region_customers", {}).items():
        for cid in ids:
            regions[cid].append(name)
    for cid in regions:
        regions[cid].sort(key=lambda n: (rank.get(n, len(rank)), n))
    return regions


def load_customer_wape():
    """
    customer_id -> WAPE of the 50/50 model, in percent units.

    Read from the committed WAPE_SNAPSHOT only, never from the backtest CSVs:
    those are gitignored, so the nightly runner does not have them, and reading
    them when present would make local and nightly bands disagree.
    """
    if not WAPE_SNAPSHOT.exists():
        print(f"  note: {WAPE_SNAPSHOT.name} missing; every band comes from "
              "RANGE_FACTORS")
        return {}
    return {int(cid): value
            for cid, value in json.loads(WAPE_SNAPSHOT.read_text()).items()}


def refresh_wape_snapshot():
    """
    Rebuild WAPE_SNAPSHOT from the backtest CSVs (--refresh-wape).

    Two sources, no overlap: the held-out routing-rule test, and the seasonal
    backtest detail for the customers that shaped the rule. Run this after
    re-running those backtests, then commit the snapshot.
    """
    for source in (ROUTING_WAPE, SEASONAL_DETAIL):
        if not source.exists():
            raise SystemExit(f"{source.name} not found; re-run its backtest first")
    wape = {}

    with open(ROUTING_WAPE, newline="") as f:
        for row in csv.DictReader(f):
            try:
                wape[int(row["customer_id"])] = float(row["50/50"])
            except (KeyError, TypeError, ValueError):
                continue

    totals = defaultdict(lambda: [0.0, 0.0])
    with open(SEASONAL_DETAIL, newline="") as f:
        for row in csv.DictReader(f):
            if row.get("model") != "50/50 last 6 + prev year":
                continue
            cid = int(row["customer_id"])
            totals[cid][0] += abs(float(row["signed_error"]))
            totals[cid][1] += float(row["actual_gallons"])
    for cid, (error, actual) in totals.items():
        if actual > 0:
            wape.setdefault(cid, error / actual * 100)

    # Full float precision: rounding here would move the rounded bands.
    WAPE_SNAPSHOT.write_text(json.dumps(
        {str(cid): wape[cid] for cid in sorted(wape)}, indent=1) + "\n")
    print(f"Wrote analysis/{WAPE_SNAPSHOT.name}: {len(wape)} customers")


# ─────────────────────────────────────────────
# Per-customer measures
# ─────────────────────────────────────────────

def average_collection(pickups):
    """Mean gallons of the last WINDOW pickups: the window the rate uses."""
    recent = pickups[-WINDOW:]
    return statistics.fmean(p["gallons"] for p in recent) if recent else None


def usual_gap(pickups):
    """Median days between the last WINDOW + 1 pickups, or None: the cycle blend's clock."""
    recent = pickups[-(WINDOW + 1):]
    gaps = [g for g in ((b["date"] - a["date"]).days for a, b in zip(recent, recent[1:]))
            if g > 0]
    return statistics.median(gaps) if gaps else None


def sparsity_weight(pickups, asof):
    """
    s = SPARSITY_K / (SPARSITY_K + gaps ending in the last 365 days): the most
    the cycle blend leans toward the typical pickup. A customer with a rate
    has at least one gap, so at least one counts: s stays below 1 and the
    days-to-full arithmetic stays finite. A ranked or estimated row always has
    one in the year anyway (its last pickup is within STALE_DAYS); the floor
    only reaches stale and held rows' detail columns.
    """
    year_ago = asof - timedelta(days=YEAR_DAYS)
    gaps = sum(1 for p in pickups[1:] if p["date"] >= year_ago)
    return SPARSITY_K / (SPARSITY_K + max(gaps, 1 if len(pickups) >= 2 else 0))


def cycle_projection(line, days, gap, typical, weight=CYCLE_BLEND, factor=CYCLE_FACTOR):
    """
    The cycle blend: the straight line `line` after `days` of accrual, leaning
    toward the typical pickup as `days` nears the usual gap, at most `weight`
    of the way (sparsity_weight; CYCLE_BLEND for a served file from before it).
    Without a gap or a typical pickup it is the line itself. `factor` is
    cycle_factor(asof) in a build (CYCLE_FACTOR x the month's).
    """
    if not gap or typical is None:
        return line
    w = weight * min(1.0, days / gap)
    return factor * ((1 - w) * line + w * typical)


def level_projection(level, rate, days, gap, typical, weight=CYCLE_BLEND, factor=CYCLE_FACTOR):
    """
    The projection from an Oil Left level (Sarge, 2026-11-16): the gallons
    seen left, as they are, plus the cycle blend of the oil made since. The
    blend leans the oil made since the check toward a typical pickup; until
    then it leaned the whole line, level included, so 100 gal seen left could
    project 86 (Hog Back, 2026-11-16). With no level it is cycle_projection.
    """
    return level + cycle_projection(rate * days, days, gap, typical, weight, factor)


def days_to_reach(gallons, level, rate, gap, typical, weight=CYCLE_BLEND, factor=CYCLE_FACTOR):
    """
    Accrual days at which level_projection(level, rate, days, ...) first
    reaches `gallons` (rate > 0): the level is a constant, so the blend has
    `gallons - level` to make. Before the gap the blend's slope is
    rate x (1 - w) + w x typical / gap and after it rate x (1 - weight), so it
    only rises. A level already at `gallons` gives the straight line's (zero
    or negative) answer.
    """
    gallons -= level
    if not gap or typical is None or gallons <= 0:
        return gallons / rate
    curve = lambda d: cycle_projection(rate * d, d, gap, typical, weight, factor)
    # Past the gap the weight is fixed at `weight`, so it is linear there.
    after = ((gallons / factor - weight * typical) / (1 - weight)) / rate
    if after >= gap:
        return after
    lo, hi = 0.0, gap
    for _ in range(60):
        mid = (lo + hi) / 2
        lo, hi = (mid, hi) if curve(mid) < gallons else (lo, mid)
    return (lo + hi) / 2


def average_collection_all(pickups):
    """Mean gallons of every pickup the model sees: the page's Avg Collection."""
    return statistics.fmean(p["gallons"] for p in pickups) if pickups else None


def collections_per_year(pickups):
    """
    Qualifying pickups per complete calendar year.

    Averaged over COMPLETE_YEARS from the customer's first pickup year on, so a
    customer who joined in 2025 is not divided by three. Years inside that span
    with no pickups count as real zeros -- a missing year is a zero, not
    missing data.
    """
    first_year = pickups[0]["date"].year
    years = [y for y in COMPLETE_YEARS if y >= first_year]
    if not years:
        return None

    counts = defaultdict(int)
    for p in pickups:
        counts[p["date"].year] += 1
    return sum(counts[y] for y in years) / len(years)


def seasonality(pickups):
    """
    ss.score for this customer, or None when it cannot be formed.

    It needs production in every one of ss.SCORE_YEARS, so newer customers have
    no score. Diagnostic only -- never applied to the projection.
    """
    try:
        return ss.score(pickups)
    except Exception:
        return None


def capacity_findings(pickups, capacity, avg_collection, asof):
    """Capacity flags and the counts behind them. Never changes the capacity."""
    findings = {
        "flags": [],
        "over_all_time": 0,
        "over_recent_years": 0,
        "over_last_n": 0,
        "median_recent": None,
        "mean_recent": None,
    }

    if capacity is None:
        findings["flags"].append(FLAG_CAPACITY_MISSING)
        return findings

    findings["over_all_time"] = sum(1 for p in pickups if p["gallons"] > capacity)

    soft_cutoff = asof - timedelta(days=365 * SOFT_FLAG_YEARS)
    findings["over_recent_years"] = sum(
        1 for p in pickups if p["date"] >= soft_cutoff and p["gallons"] > capacity)

    recent = [p["gallons"] for p in pickups[-RECENT_PICKUPS:]]
    if recent:
        findings["over_last_n"] = sum(1 for g in recent if g > capacity)
        findings["median_recent"] = statistics.median(recent)
        findings["mean_recent"] = statistics.fmean(recent)

    # Soft: something overflowed recently enough to be about today's container.
    if findings["over_recent_years"]:
        findings["flags"].append(FLAG_OVER_CAPACITY)

    # Strong: it is not a one-off.
    strong = (findings["over_last_n"] > 1
              or (findings["median_recent"] is not None
                  and findings["median_recent"] > capacity)
              or (findings["mean_recent"] is not None
                  and findings["mean_recent"] > capacity))
    if strong:
        findings["flags"].append(FLAG_CAPACITY_STALE)

    if avg_collection is not None and avg_collection > capacity:
        findings["flags"].append(FLAG_CAPACITY_LOW)

    return findings


def review_hint(season):
    """
    The automatic seasonality heuristic, as a review prompt only.

    It used to be the model status itself, which implied these customers were
    classified. They are not: they are ranked on the 50/50 default like anyone
    else until a human adds them to MODEL_OVERRIDES.
    """
    if season:
        if season["trough_index"] < bsm.CLOSED_INDEX:
            return HINT_CLOSER
        if (season["repeatability"] >= ss.SEASONAL_MIN_REPEAT
                and season["amplitude"] >= ss.SEASONAL_MIN_AMPLITUDE):
            return HINT_SEASONAL
    return None


def season_months(spec):
    """'Nov-Apr' -> {10, 11, 0, 1, 2, 3}, wrapping the year end."""
    start, end = (MONTHS.index(m) for m in spec.split("-"))
    return {(start + i) % 12 for i in range((end - start) % 12 + 1)}


def day_weight(day, months, last=None):
    """A day's share of the open-season rate: 0 closed, SEASON_END_TAPER in
    the season's last month (`last`, 0-11) when given, else 1."""
    if day.month - 1 not in months:
        return 0.0
    return SEASON_END_TAPER if day.month - 1 == last else 1.0


def open_days(start, end, months, last=None):
    """Days in (start, end] that fall in the open months (0-11), the last
    month's weighted by SEASON_END_TAPER when `last` is given."""
    return sum(day_weight(start + timedelta(days=d), months, last)
               for d in range(1, (end - start).days + 1))


def calendar_days_for_open(start, needed, months, last=None):
    """Calendar days after `start` until `needed` open days have passed,
    weighted as open_days weights them."""
    elapsed = 0
    while needed > 0:
        elapsed += 1
        w = day_weight(start + timedelta(days=elapsed), months, last)
        if w:
            if needed <= w:
                return elapsed - 1 + needed / w
            needed -= w
    return float(elapsed)


def season_opened(spec, asof):
    """
    First day of the season `asof` falls in, or None when `asof` is off-season.

    Month-level only: the season is taken to open on the 1st of its first
    month. That is the resolution the data supports, not a reopening date.
    """
    if asof.month - 1 not in season_months(spec):
        return None
    first = MONTHS.index(spec.split("-")[0]) + 1
    year = asof.year if asof.month >= first else asof.year - 1
    return date(year, first, 1)


def offseason_rate(pickups, months, asof):
    """
    Mean daily production on the closed-month days (not in `months`, 0-11) of
    the OFFSEASON_WINDOW_DAYS before `asof`, from the first pickup on and
    leaving out theft gaps; None with fewer than OFFSEASON_MIN_DAYS such days.
    """
    daily, lost = production(pickups)
    first = pickups[0]["date"]
    total = n = 0
    day = max(first, asof - timedelta(days=OFFSEASON_WINDOW_DAYS))
    while day < asof:
        if day.month - 1 not in months and day not in lost:
            total += daily.get(day, 0.0)
            n += 1
        day += timedelta(days=1)
    return total / n if n >= OFFSEASON_MIN_DAYS else None


def closed_days(start, end, months):
    """Days in (start, end] outside the open months (0-11)."""
    return (end - start).days - open_days(start, end, months)


def season_closed_on(spec, asof):
    """First day after the season `spec` last ended, on or before `asof` (off-season), else None."""
    if season_opened(spec, asof) is not None:
        return None
    after = MONTHS.index(spec.split("-")[1]) + 2          # the month after the last open one, 1-13
    year, month = (asof.year + 1, 1) if after == 13 else (asof.year, after)
    closed = date(year, month, 1)
    return closed if closed <= asof else date(closed.year - 1, closed.month, 1)


def inferred_season(pickups):
    """The active block build_fringe_seasonal_candidates would infer today."""
    years = fringe.profile(pickups)
    if len(years) < fringe.MIN_YEARS:
        return None
    shape = [statistics.fmean(years[y][m] for y in years) for m in range(12)]
    start, end, span, _ = fringe.active_block(shape)
    return f"{start}-{end}" if start and span < 12 else None


def silence_threshold(pickups):
    """Days of silence that count as 'no call signal': the fringe table's rule."""
    gap = fringe.median_gap(pickups)
    return (max(fringe.SILENCE_FLOOR_DAYS, fringe.SILENCE_GAP_MULTIPLE * gap)
            if gap else fringe.SILENCE_FLOOR_DAYS)


def route(override, has_rate, days_since, last_date, pickups, asof, will_call=None,
          comeback=None):
    """
    (model_status, table_section, routing_reason) for one row.

    Precedence: no-rate overrides -> will-call (detected, never for an
    override, and not once stale: a long-silent account is reported as
    stale, which says more) -> insufficient data -> seasonal holdouts ->
    stale -> ranked.
    The seasonal rules run before the stale rule, so a closer that has been
    shut since spring is reported as off-season, not as lost.
    """
    status = override.status if override else STATUS_DEFAULT

    if status in NO_RATE_SECTIONS:
        return status, NO_RATE_SECTIONS[status], "not a daily-rate account"

    if will_call and not override and days_since <= STALE_DAYS:
        return STATUS_WILL_CALL, SECTION_WILL_CALL, will_call

    # Marked will-call on the site: listed as will-call, however few its
    # pickups, until stale (which says more, as for a detected one).
    if status == STATUS_SITE_WILL_CALL and days_since <= STALE_DAYS:
        return status, SECTION_WILL_CALL, override.reason

    if not has_rate:
        reason = (f"{len(pickups)} pickup{'s' if len(pickups) != 1 else ''} so far; "
                  f"projections start at {NEW_MIN_PICKUPS}"
                  if len(pickups) < NEW_MIN_PICKUPS else "")
        if comeback:
            gap, since = comeback
            reason = (f"back after {gap} days without a pickup; {since} pickup"
                      f"{'s' if since != 1 else ''} since, projections restart at "
                      f"{NEW_MIN_PICKUPS}")
        return (status if override else STATUS_INSUFFICIENT,
                SECTION_INSUFFICIENT, reason)

    if status in SEASONAL_STATUSES:
        opened = season_opened(override.season, asof)
        if opened is None:
            if status == STATUS_TRUE_CLOSER:
                return (status, SECTION_SEASONAL,
                        f"off-season (closed; season {override.season})")
            # A type set on the customer page (no name): it is held while
            # closed unless it called AFTER the season ended (Sarge,
            # 2026-11-12: Arlington Dairy Bar's September pickup kept it
            # ranked all winter under the recent-call threshold below).
            if override.name is None:
                closed = season_closed_on(override.season, asof)
                if not pickups or pickups[-1]["date"] < closed:
                    return (status, SECTION_SEASONAL,
                            f"off-season (closed since {closed.isoformat()}; season "
                            f"{override.season}; no pickup since it closed)")
                return (status, SECTION_RANKED,
                        f"off-season but called {days_since} days ago, after the season "
                        f"closed; season {override.season}")
            threshold = silence_threshold(pickups)
            if days_since > threshold:
                return (status, SECTION_SEASONAL,
                        f"seasonal / no recent call signal ({days_since} days "
                        f"silent, threshold {threshold:.0f}; season "
                        f"{override.season})")
            return (status, SECTION_RANKED,
                    f"off-season but called {days_since} days ago; "
                    f"season {override.season}")
        if last_date < opened:
            return (status, SECTION_SEASONAL,
                    f"season open — awaiting first pickup (season "
                    f"{override.season}; last pickup before it opened)")
        return status, SECTION_RANKED, f"in season ({override.season})"

    if days_since > STALE_DAYS:
        return status if override else STATUS_STALE, SECTION_STALE, ""

    return status, SECTION_RANKED, ""


# ─────────────────────────────────────────────
# Build
# ─────────────────────────────────────────────

def return_gap(pickups, low=STALE_DAYS, high=COMEBACK_HOLD_DAYS):
    """
    (index of the first pickup back, gap in days, pickups since) when the
    latest gap in (low, high] has fewer than NEW_MIN_PICKUPS pickups after
    it, else None.
    """
    n = len(pickups)
    for i in range(n - 1, max(n - NEW_MIN_PICKUPS, 0), -1):
        gap = (pickups[i]["date"] - pickups[i - 1]["date"]).days
        if gap > low:
            return (i, gap, n - i) if gap <= high else None
    return None


def rate_same_time_last_year(pickups, asof):
    """
    Production per day over asof +/- RETURN_LY_HALF_WIDTH, 1-3 years back,
    averaged over the years with data; or None. Zero in every year counts as
    no data: it means each window fell in a gap the spread leaves empty (Tata,
    2026-10-16: 0 gal/day from inside its own 283-day gap). Partly empty
    windows are kept -- dropping every window that touches a long gap made the
    backtest worse (bias -50% -> +12%): last year's closure edge is real.
    """
    daily, lost = production(pickups)
    first = pickups[0]["date"]
    years = [r for r in (window_rate(daily, first, asof - timedelta(days=YEAR_DAYS * back),
                                     RETURN_LY_HALF_WIDTH, lost) for back in RETURN_LY_YEARS)
             if r is not None]
    return statistics.fmean(years) if years and any(years) else None


def repeats_closure(pickups, i):
    """True when the gap before pickup i repeats an earlier year's closure (see STAGE_RETURN)."""
    a, b = pickups[i - 1]["date"], pickups[i]["date"]
    mid = a + (b - a) / 2
    for j in range(1, i - 1):
        pa, pb = pickups[j - 1]["date"], pickups[j]["date"]
        if (pb - pa).days <= RETURN_PRIOR_GAP_DAYS:
            continue
        earlier = pa + (pb - pa) / 2
        months_apart = min((mid.month - earlier.month) % 12, (earlier.month - mid.month) % 12)
        if (mid - earlier).days >= RETURN_PRIOR_MIN_DAYS and months_apart <= 1:
            return True
    return False


def return_rate(pickups, asof):
    """
    (rate or None, gap, pickups since) for a customer back after 181-365
    days with 1-2 pickups since, else None. See STAGE_RETURN. A None rate
    holds the row as insufficient data: not a reopening, or no past year at
    this date.
    """
    back = return_gap(pickups)
    if not back:
        return None
    i, gap, since = back
    if not repeats_closure(pickups, i):
        return None, gap, since
    last_year = rate_same_time_last_year(pickups, asof)
    if last_year is None:
        return None, gap, since
    if since == 1:
        return last_year, gap, since
    first_back = span_rate(pickups, i, i + 1)
    if first_back is None:
        return None, gap, since
    return RETURN_RECENT_WEIGHT * first_back + (1 - RETURN_RECENT_WEIGHT) * last_year, gap, since


def build_row(cid, pickups, asof, capacity, regions, wape, empty_checks=(), thefts=(),
              oil_left=(), site_hold=None):
    last = pickups[-1]
    days_since = (asof - last["date"]).days

    # The oil clock starts at the last pickup, or at a later empty check: the
    # truck looked and found nothing worth pumping, so nothing had built up.
    # The RATE is untouched -- gallons over days between pickups is still the
    # right average production -- only where the counting starts moves. A
    # theft restarts it too (it is normally a qty-1 check already).
    later = sorted({d for d in empty_checks if d > last["date"]}
                   | {d for d, _ in thefts if d > last["date"]})
    last_check = later[-1] if later else None
    clock_start = last_check or last["date"]
    # Oil Left: a check on or after the last pickup, and not before a later
    # empty check, starts the barrel at what was left instead of at zero.
    left_from = next(((d, g) for d, g in reversed(oil_left)
                      if d >= clock_start), None)
    level = 0
    if left_from:
        clock_start = left_from[0]
        level = min(left_from[1], capacity) if capacity else left_from[1]
    days_accumulating = (asof - clock_start).days

    # The ladder. last6 is kept for the detail column; pooled equals it once
    # there are 7+ pickups, so established rows keep today's 50/50 exactly.
    last6 = rate_last_six(pickups)
    pooled = rate_pooled(pickups)
    prev_year = rate_prev_year_asof(pickups, asof)
    gaps = len(pickups) - 1
    stage = rate = factor = season_a = season_b = None
    restart = dormant_restart(pickups, asof)
    # Only a row that would otherwise be ranked: stale and will-call say more.
    will_call = will_call_signal(pickups, asof)
    comeback = (comeback_hold(pickups)
                if days_since <= STALE_DAYS and not will_call else None)
    if comeback:
        pass                        # starting over: insufficient data, no rate
    elif restart:
        # Back after a dormant gap: a new customer from the reopening on.
        since = pickups[restart[0]:]
        gaps = min(len(since) - 1, WINDOW)
        stage, rate = STAGE_NEW, rate_pooled(since)
    elif len(pickups) >= NEW_MIN_PICKUPS and pooled is not None:
        if prev_year is not None:
            stage, rate = STAGE_ESTABLISHED, (pooled + prev_year) / 2
            factor = seasonal_factor(cid, pickups, asof)
            if factor:
                seasonal, season_a, season_b = seasonal_rate(
                    pickups, factor, clock_start, asof)
                if seasonal is not None:
                    stage, rate = STAGE_SEASONAL, seasonal
        else:
            stage, rate = STAGE_NEW, pooled

    avg_collection = average_collection(pickups)
    season = seasonality(pickups)
    findings = capacity_findings(pickups, capacity, avg_collection, asof)

    registry = MODEL_OVERRIDES.get(cid)
    if registry and registry.name != last["name"]:
        raise SystemExit(
            f"MODEL_OVERRIDES[{cid}] expects {registry.name!r} but the pickup "
            f"record says {last['name']!r}. Check the id before trusting the "
            "override.")
    # The page's projection type wins, then the registry; otherwise the closer
    # detector may supply a season.
    site = SITE_OVERRIDES.get(cid)
    override = site or registry or detected_closer(cid, pickups, asof)

    # An in-season closer is ranked on its open-season gaps, not the 50/50.
    closer_rate = None
    if (override and override.status in SEASONAL_STATUSES and rate is not None
            and season_opened(override.season, asof) is not None):
        closer_rate = rate_open_season(pickups, override.season)
        if closer_rate is not None:
            stage, rate = STAGE_CLOSER, closer_rate
            restart = None          # the open-season rate wins; no restart shown
    # Back after 181-365 days, before the restart can fire: same time last
    # year, not the 50/50 diluted by the closed months.
    returning = None
    if (stage in (STAGE_ESTABLISHED, STAGE_NEW) and not restart
            and not (override and override.status in SEASONAL_STATUSES)
            and days_since <= STALE_DAYS and not will_call):
        returning = return_rate(pickups, asof)
        if returning:
            rate = returning[0]
            stage = STAGE_RETURN if rate is not None else None
            if rate is None:
                comeback = returning[1:]   # held: not a reopening, or no past year
    # Stale and the off-season silence rule stay on the last PICKUP (a check is
    # not oil); "awaiting first pickup" uses the clock, so an in-season empty
    # check counts as a fresh start.
    status, section, routing_reason = route(
        override, rate is not None, days_since, clock_start, pickups, asof,
        will_call, comeback)
    if site_hold:   # marked on the site's customer page (site_status_plan)
        status, section, routing_reason = site_hold
    if section == SECTION_RANKED and routing_reason.startswith("in season"):
        routing_reason += ("; rate from its open-season pickups" if closer_rate is not None
                           else "; too few open-season gaps, so the stage rate, which "
                                "includes closed months and likely understates")

    # An off-season closer ranked on a recent call accrues oil on open days
    # only: counting the closed months flagged 88% of these rows urgent with no
    # pickup in the next 30 days (model_research_2026_10/reopening.md, H2).
    open_months = None
    if (section == SECTION_RANKED and override and override.status in SEASONAL_STATUSES
            and season_opened(override.season, asof) is None):
        open_months = season_months(override.season)
        open_rate = rate_open_season(pickups, override.season)
        if open_rate is not None:
            stage, rate = STAGE_CLOSER_OFF, open_rate
            restart = None
        routing_reason += (f"; projected on {open_days(clock_start, asof, open_months):g} "
                           f"open-season days since {clock_start.isoformat()}"
                           + ("" if open_rate is not None else
                              ", at the stage rate (too few open-season gaps)"))
    # Its closed days add its own off-season trickle (CLOSER_RANGE_FACTORS),
    # outside the blend like an Oil Left level.
    trickle = 0.0
    if stage == STAGE_CLOSER_OFF:
        shut = closed_days(clock_start, asof, open_months)
        off = offseason_rate(pickups, open_months, asof) if shut else None
        if off:
            trickle = off * shut
            routing_reason += (f"; plus {off:.2f} gal/day, its own off-season rate, "
                               f"over {shut} closed days")
    # A closer on its open-season rate, in season or off, accrues the season's
    # last month at SEASON_END_TAPER, and its closed months add none.
    taper_last = None
    if stage in (STAGE_CLOSER, STAGE_CLOSER_OFF):
        open_months = season_months(override.season)
        taper_last = MONTHS.index(override.season.split("-")[1])
    if taper_last is not None and open_days(clock_start, asof, {taper_last}):
        routing_reason += (f"; {MONTHS[taper_last]}, the season's last month, "
                           f"at x{SEASON_END_TAPER:g} the rate")
    hint = None if override else review_hint(season)

    target = capacity * TARGET_FRACTION if capacity is not None else None
    exposure_days = (open_days(clock_start, asof, open_months, taper_last) if open_months
                     else days_accumulating)
    # The straight line, then the cycle blend on top (sparsity_weight). The line
    # is kept for the live test's side-by-side and the detail CSV.
    base = level + trickle
    line = base + rate * exposure_days if rate is not None else None
    gap = usual_gap(pickups)
    weight = sparsity_weight(pickups, asof)
    # The month's factor x the town's season (town_season_factor), over the gap so far.
    town_factor = town_season_factor(cid, last["date"], asof)
    factor = cycle_factor(asof) * town_factor
    projected = (level_projection(base, rate, exposure_days, gap, avg_collection, weight, factor)
                 if line is not None else None)
    if left_from and rate is not None:
        routing_reason += (f"; from {left_from[1]:g} gal left on "
                           f"{left_from[0].isoformat()}")

    # The shown estimate is capped at listed capacity: a container cannot
    # hold more than it holds, and rate x days keeps growing after it is full.
    # Over-capacity projections ran ~2x what was collected (phase 2 backtest,
    # 196 pickups); capped they fell from 39,200 to 27,905 gal against 18,947
    # actual. Every capacity column and the ranking keep the uncapped figure.
    estimate = projected
    if projected is not None and capacity:
        estimate = min(projected, capacity)

    # Likely range: the customer's own backtested WAPE where it exists (an
    # established customer), otherwise the replay's calibrated factors for the
    # stage. Six customers score over 100% WAPE, so the low end is clamped at
    # zero rather than allowed to go negative. The range is built around the
    # capped estimate and its high end is capped too.
    low = high = None
    band_used = ""
    if estimate is not None:
        if stage not in (STAGE_NEW, STAGE_CLOSER, STAGE_CLOSER_OFF, STAGE_RETURN) and cid in wape:
            band_pct = wape[cid]
            band_used = f"customer WAPE {band_pct:.1f}%"
            low = max(0.0, estimate * (1 - band_pct / 100))
            high = estimate * (1 + band_pct / 100)
        else:
            key = (STAGE_CLOSER if stage in (STAGE_CLOSER, STAGE_CLOSER_OFF)
                   else STAGE_RETURN if stage == STAGE_RETURN
                   else STAGE_ESTABLISHED if stage != STAGE_NEW
                   else f"new, {gaps} gaps" if gaps <= 3 else "new, 4+ gaps")
            lo_f, hi_f = RANGE_FACTORS[key]
            band_used = f"calibrated {key}: x{lo_f:.2f} to x{hi_f:.2f}"
            low, high = estimate * lo_f, estimate * hi_f
        if capacity:
            high = min(high, capacity)

    raw_pct = days_until = days_past_75 = days_past_cap = days_past_full = periodicity = None
    if projected is not None and capacity:
        raw_pct = projected / capacity * 100
        if rate > 0:
            reach = lambda gallons, start=base: days_to_reach(
                gallons, start, rate, gap, avg_collection, weight, factor)
            days_until = reach(target) - exposure_days
            if open_months and days_until > 0:
                # Open days to 75% -> calendar days, the closed months passing first.
                days_until = calendar_days_for_open(asof, days_until, open_months, taper_last)
            days_past_75 = abs(days_until) if projected > target else 0.0
            days_past_cap = (exposure_days - reach(capacity)
                             if projected > capacity else 0.0)
            # Signed, as the source site's [days over]: negative = days still
            # to reach full, positive = days past it. The shadow site showed it
            # beside each stop until 2026-11-13; its [n] now counts to 75%
            # (-days_until_75), and this stays for the projection table. Open days to full count as calendar days, as
            # days_until does above.
            to_full = reach(capacity) - exposure_days
            if open_months and to_full > 0:
                to_full = calendar_days_for_open(asof, to_full, open_months, taper_last)
            days_past_full = -to_full
            periodicity = reach(target, 0)

    # Only a ranked row's capacity arithmetic is a route signal. Everywhere
    # else the operator-facing columns are blanked, and the 50/50 arithmetic
    # survives in the model_* detail columns for audit.
    ranked = section == SECTION_RANKED
    shown = (lambda value: value) if ranked else (lambda value: None)

    if ranked and raw_pct is not None and raw_pct > 100:
        findings["flags"].append(FLAG_ABOVE_CAPACITY)
    if days_since > STALE_DAYS:
        findings["flags"].append(f"No pickup in {days_since} days")

    # No estimate for a seasonal closer while it is closed: a 1-2 pickup row
    # routes as limited data before the season is looked at (Barre Country
    # Club read 150/150 full in November, 2026-11-02).
    closed_now = (override and override.status in SEASONAL_STATUSES
                  and season_opened(override.season, asof) is None)
    est = (held_estimate(pickups, asof, section, level, rate, exposure_days, capacity, factor)
           if section in (SECTION_WILL_CALL, SECTION_INSUFFICIENT) and not closed_now
           else closer_estimate(pickups, asof, override.season, level, days_accumulating,
                                capacity, factor)
           if (section == SECTION_SEASONAL and not site_hold and override
               and override.status in SEASONAL_STATUSES) else None)

    month_index = season["shape"][asof.month - 1] if season else None
    configured_season = override.season if override else None
    inferred = inferred_season(pickups) if registry and registry.season and not site else None
    if site and registry:
        findings["flags"].append(f"{site.reason}, in place of MODEL_OVERRIDES' {registry.status}"
                                 + (f" ({registry.season})" if registry.season else ""))

    row = {
        "table_section": section,
        "customer_id": cid,
        "customer": last["name"],
        "town": last["town"],
        "region_names": "; ".join(regions.get(cid, [])),
        "model_status": status,
        "stage": stage,
        "routing_reason": routing_reason,
        "active_season": configured_season,
        "review_hint": hint,
        "flags": "; ".join(findings["flags"]),
        "last_pickup_date": last["date"].isoformat(),
        "days_since_last_pickup": days_since,
        "last_empty_check": last_check.isoformat() if last_check else None,
        "oil_left_date": left_from[0].isoformat() if left_from else None,
        "oil_left_gallons": left_from[1] if left_from else None,
        # A ranked closer off-season's trickle over its closed days: outside
        # the blend, as an Oil Left level is (the live test adds it back).
        "offseason_gallons": trickle or None,
        "days_accumulating": days_accumulating,
        "avg_collection": avg_collection,
        "avg_collection_all": average_collection_all(pickups),
        "restart_from": pickups[restart[0]]["date"].isoformat() if restart else None,
        "restart_gap_days": restart[1] if restart else None,
        "return_gap_days": returning[1] if returning and rate is not None else None,
        "return_pickups_since": returning[2] if returning and rate is not None else None,
        "collections_per_year": collections_per_year(pickups),
        "oil_rate_gpd_projected": rate,
        "current_projected_gallons": shown(estimate),
        "projected_range_low": shown(low),
        "projected_range_high": shown(high),
        "capacity": capacity,
        "collections_over_capacity_all_time": findings["over_all_time"],
        "display_pct_full": shown(min(raw_pct, 100.0) if raw_pct is not None else None),
        "days_until_75pct": shown(days_until),
        "days_past_75pct": shown(days_past_75),
        "days_past_capacity": shown(days_past_cap),
        "days_past_full": shown(days_past_full),
        "implied_periodicity_days": shown(periodicity),
        # The 50/50 arithmetic on every row, blanked or not. Detail only.
        "model_projected_gallons": projected,
        "line_projected_gallons": line,
        "usual_gap_days": gap,
        "cycle_weight": weight,
        "town_factor": town_factor,
        "exposure_days": exposure_days,
        # Will-call / limited data only: the estimate (also their projection).
        "estimate_gallons": est["gallons"] if est else None,
        "estimate_range_low": est["low"] if est else None,
        "estimate_range_high": est["high"] if est else None,
        "estimate_basis": est["basis"] if est else None,
        "raw_pct_of_listed_capacity": raw_pct,
        "model_days_until_75pct": days_until,
        "model_days_past_75pct": days_past_75,
        "model_days_past_capacity": days_past_cap,
        "inferred_active_season": inferred,
        "override_reason": override.reason if override else None,
        "current_month": MONTHS[asof.month - 1],
        "current_month_index": month_index,
        "top_month": season["peak_month"] if season else None,
        "top_month_index": season["peak_index"] if season else None,
        "bottom_month": season["trough_month"] if season else None,
        "bottom_month_index": season["trough_index"] if season else None,
        "oil_rate_gpd_prev_year": prev_year,
        "oil_rate_gpd_prev_6_pickups": last6,
        "oil_rate_gpd_pooled": pooled,
        "seasonal_last_year_gpd": season_a,
        "seasonal_recent_indexed_gpd": season_b,
        "model_wape_if_available": wape.get(cid),
        "confidence_band_used": band_used,
        # Detail-only, and for sorting.
        "_pickups": len(pickups),
        "_first_pickup": pickups[0]["date"].isoformat(),
        "_season": season,
        "_findings": findings,
        "_recent_gallons": [p["gallons"] for p in pickups[-RECENT_PICKUPS:]],
        "_thefts": [theft_log_entry(day, theft, pickups, rate, capacity)
                    for day, theft in thefts],
    }
    if est:
        # The estimate is this row's projection: shown, ranked and on the ops
        # pages like a ranked row's, with its section as the label.
        row.update({
            "current_projected_gallons": est["gallons"],
            "projected_range_low": est["low"], "projected_range_high": est["high"],
            "display_pct_full": (min(est["raw_pct"], 100.0)
                                 if est["raw_pct"] is not None else None),
            "days_until_75pct": est["days_until"], "days_past_75pct": est["days_past_75"],
            "days_past_capacity": est["days_past_cap"], "days_past_full": est["days_past_full"],
            "implied_periodicity_days": est["periodicity"],
            "model_projected_gallons": est["raw"], "line_projected_gallons": est["line"],
            "usual_gap_days": est["gap"], "cycle_weight": est["weight"],
            "exposure_days": est.get("days", exposure_days),
            "raw_pct_of_listed_capacity": est["raw_pct"],
            "model_days_until_75pct": est["days_until"],
            "model_days_past_75pct": est["days_past_75"],
            "model_days_past_capacity": est["days_past_cap"],
            # The curve's own inputs, so the live test can carry it forward.
            "avg_collection": est["typical"], "oil_rate_gpd_projected": est["rate"],
            "confidence_band_used": est["basis"],
        })
    return row


def held_estimate(pickups, asof, section, level, rate, days, capacity, factor=None):
    """
    The estimate for a will-call or insufficient-data row (ESTIMATE_PRIOR_GAP),
    or None past ESTIMATE_MAX_DAYS. A comeback counts only its pickups since the
    return. Without the ladder's line, the pooled rate over those pickups; a
    single pickup has none, so it is all typical pickup (s = 1), ramped over
    the prior gap. Capped at capacity, as every shown figure is.

    Since 2026-11-02 (Sarge and Jim: projections on as many stops as
    possible) the estimate is also these rows' projected gallons: they are
    ranked and shown on the ops pages with their section as a grey label, and
    stay listed in their own section too. The days to 75% and to full follow
    the same curve.
    """
    if days is None or not 0 <= days <= ESTIMATE_MAX_DAYS:
        return None
    seen = pickups
    back = comeback_hold(pickups)
    if back and section == SECTION_INSUFFICIENT:
        seen = pickups[len(pickups) - back[1]:]
    if rate is None and len(seen) >= 2:
        rate = rate_pooled(seen)
    line = level + rate * days if rate is not None else None
    # A comeback's typical pickup comes from its whole history (Sarge,
    # 2026-11-02): one or two pickups since the return say little about size,
    # and a full barrel after a long gap (West View Meadows, 65 of 65 after
    # 947 days; 12-25 gal before) would otherwise read full 44 days later.
    typical = (average_collection_all(pickups) if seen is not pickups
               else average_collection(seen))
    if typical is None:
        return None
    weight = 1.0 if line is None else sparsity_weight(seen, asof)
    gap = usual_gap(seen) or ESTIMATE_PRIOR_GAP
    key = ("will-call" if section == SECTION_WILL_CALL
           else "1 pickup" if len(seen) == 1 else "2 pickups / comeback")
    lo_f, hi_f = ESTIMATE_RANGE_FACTORS[key]
    return curve_estimate(level, rate, days, gap, typical, weight, capacity, lo_f, hi_f,
                          factor or cycle_factor(asof), f"{key}: lean {weight:.2f} toward the typical pickup over a "
                          f"{gap:g}-day gap; range x{lo_f:.2f} to x{hi_f:.2f}", line)


def curve_estimate(level, rate, days, gap, typical, weight, capacity, lo_f, hi_f, factor,
                   basis, line, timed=True):
    """
    A held row's estimate dict: level_projection after `days`, capped, with
    its range and, when `timed` and there is a capacity, the days to 75% and
    to full along the same curve. `gap` None is the straight line.
    """
    raw = level_projection(level, rate or 0.0, days, gap, typical, weight, factor)
    gallons = min(raw, capacity) if capacity else raw
    high = gallons * hi_f
    est = {"gallons": gallons, "raw": raw, "low": gallons * lo_f,
           "high": min(high, capacity) if capacity else high, "basis": basis,
           "line": line, "rate": rate or 0.0, "typical": typical, "gap": gap,
           "weight": weight, "days": days, "raw_pct": None, "days_until": None,
           "days_past_75": None, "days_past_cap": None, "days_past_full": None,
           "periodicity": None}
    if capacity:
        est["raw_pct"] = raw / capacity * 100
    if capacity and timed:
        def reach(gallons, start=level):
            if rate and rate > 0:
                return days_to_reach(gallons, start, rate, gap, typical, weight, factor)
            # No rate (one pickup): the curve only ramps to the typical pickup.
            curve = lambda d: level_projection(start, 0.0, d, gap, typical, weight, factor)
            if curve(0) >= gallons:
                return 0.0
            if curve(gap) < gallons:
                return None             # never reaches it
            lo, hi = 0.0, gap
            for _ in range(60):
                mid = (lo + hi) / 2
                lo, hi = (mid, hi) if curve(mid) < gallons else (lo, mid)
            return (lo + hi) / 2
        target = capacity * TARGET_FRACTION
        to_target, to_full = reach(target), reach(capacity)
        # A curve that never reaches a level is not past it: 0, not None, or
        # sort_key put the row below every other projection (2026-11-30: 30
        # one-pickup rows up to 61% full sorted last).
        est["days_past_75"] = est["days_past_cap"] = 0.0
        if to_target is not None:
            est["days_until"] = to_target - days
            est["days_past_75"] = abs(est["days_until"]) if raw > target else 0.0
        if to_full is not None:
            est["days_past_full"] = days - to_full
            est["days_past_cap"] = days - to_full if raw > capacity else 0.0
        est["periodicity"] = reach(target, 0)
    return est


def closer_estimate(pickups, asof, season, level, days, capacity, factor=None):
    """
    The estimate for a closer held as a seasonal holdout (CLOSER_RANGE_FACTORS
    has the rule and the evidence), or None. Its projected gallons, ranked and
    on the ops pages with "seasonal holdout" as the grey label, as
    held_estimate's are.

    Closed: its own off-season trickle over the days since the clock started,
    a straight line (no lean, and no days to 75%: it only trickles until the
    season opens). Within ESTIMATE_MAX_DAYS only; 0 without a closed-month rate.
    Season open, no pickup yet: the opening as a pickup, ramping to the typical
    pickup over the usual gap.
    """
    typical = average_collection(pickups)
    if typical is None:
        return None
    opened = season_opened(season, asof)
    if opened is None:
        if not 0 <= days <= ESTIMATE_MAX_DAYS:
            return None
        lo_f, hi_f = CLOSER_RANGE_FACTORS["closed"]
        off = offseason_rate(pickups, season_months(season), asof) or 0.0
        return curve_estimate(level, off, days, None, typical, None, capacity, lo_f, hi_f,
                              factor or cycle_factor(asof), f"closed: its own off-season rate, {off:.2f} gal/day, over "
                              f"{days} days; range x{lo_f:.2f} to x{hi_f:.2f}",
                              level + off * days, timed=False)
    lo_f, hi_f = CLOSER_RANGE_FACTORS["awaiting first pickup"]
    since = (asof - opened).days
    gap = usual_gap(pickups) or ESTIMATE_PRIOR_GAP
    return curve_estimate(level, 0.0, since, gap, typical, 1.0, capacity, lo_f, hi_f,
                          factor or cycle_factor(asof), f"season open since {opened.isoformat()}, no pickup yet: ramping "
                          f"to the typical pickup over a {gap:g}-day gap; range "
                          f"x{lo_f:.2f} to x{hi_f:.2f}", level)


def theft_log_entry(day, theft, pickups, rate, capacity):
    """
    One report-log line per theft. The stolen figure is an estimate for the
    record only -- today's rate x days from the last pickup to the theft,
    capped at capacity, less what was collected that day -- and never enters
    a rate.
    """
    before = [p for p in pickups if p["date"] < day]
    after = next((p for p in pickups if p.get("theft_gap") == day), None)
    collected = sum(p["gallons"] for p in pickups if p["date"] == day)
    stolen = None
    if before and rate is not None:
        held = rate * (day - before[-1]["date"]).days
        stolen = max(0.0, (min(held, capacity) if capacity else held) - collected)
    return {
        "date": day.isoformat(),
        "collected": collected,
        "last_pickup": before[-1]["date"].isoformat() if before else None,
        "stolen_estimate": stolen,
        "gap_left_out": after["date"].isoformat() if after else None,
        "note": theft.note,
    }


def sort_key(row):
    """
    Operational urgency. Missing values sort last within each measure, and
    customer_id breaks every remaining tie so the output is deterministic.
    """
    def desc(value):
        return -value if value is not None else 1.0

    # A will-call row without an estimate: longest since the last pickup first.
    if row["table_section"] == SECTION_WILL_CALL and row["model_projected_gallons"] is None:
        return (-row["days_since_last_pickup"], 0, 0, 0, row["customer_id"])

    # The raw model values, not the display ones: identical for ranked rows,
    # and they keep a sensible order inside the held-out sections too.
    return (
        desc(row["model_days_past_capacity"]),
        desc(row["model_days_past_75pct"]),
        desc(row["raw_pct_of_listed_capacity"]),
        desc(row["model_projected_gallons"]),
        row["customer_id"],
    )


# ─────────────────────────────────────────────
# Output
# ─────────────────────────────────────────────

MAIN_FIELDS = [
    "table_section", "customer_id", "customer", "town", "region_names",
    "model_status", "stage", "routing_reason", "active_season", "review_hint",
    "flags", "shared_members_text", "history_start",
    "last_pickup_date", "days_since_last_pickup",
    "last_empty_check", "days_accumulating",
    "avg_collection", "collections_per_year", "oil_rate_gpd_projected",
    "current_projected_gallons", "projected_range_low", "projected_range_high",
    "capacity", "collections_over_capacity_all_time", "display_pct_full",
    "days_until_75pct", "days_past_75pct", "days_past_capacity", "days_past_full",
    "implied_periodicity_days", "current_month", "current_month_index",
    "top_month", "top_month_index", "bottom_month", "bottom_month_index",
    "oil_rate_gpd_prev_year", "oil_rate_gpd_prev_6_pickups",
    "model_wape_if_available", "confidence_band_used",
]

ROUNDING = {
    "avg_collection": 1, "avg_collection_all": 1, "collections_per_year": 1,
    "oil_rate_gpd_projected": 3, "current_projected_gallons": 1,
    "projected_range_low": 1, "projected_range_high": 1,
    "capacity": 0, "display_pct_full": 1, "days_until_75pct": 1, "days_past_75pct": 1,
    "days_past_capacity": 1, "days_past_full": 1, "implied_periodicity_days": 1,
    "model_projected_gallons": 1, "line_projected_gallons": 1, "usual_gap_days": 1,
    "cycle_weight": 3, "town_factor": 3, "estimate_gallons": 1, "estimate_range_low": 1,
    "estimate_range_high": 1, "offseason_gallons": 1,
    "exposure_days": 1, "raw_pct_of_listed_capacity": 1,
    "model_days_until_75pct": 1, "model_days_past_75pct": 1,
    "model_days_past_capacity": 1,
    "current_month_index": 2, "top_month_index": 2, "bottom_month_index": 2,
    "oil_rate_gpd_prev_year": 3, "oil_rate_gpd_prev_6_pickups": 3,
    "oil_rate_gpd_pooled": 3, "seasonal_last_year_gpd": 3,
    "seasonal_recent_indexed_gpd": 3,
    "model_wape_if_available": 2,
}


def presented(row, fields):
    out = {}
    for key in fields:
        value = row.get(key)
        if isinstance(value, float) and key in ROUNDING:
            digits = ROUNDING[key]
            value = round(value, digits) if digits else round(value)
        out[key] = "" if value is None else value
    return out


def write_main(rows):
    with open(OUT_MAIN, "w", newline="") as f:
        writer = csv.DictWriter(f, fieldnames=MAIN_FIELDS, extrasaction="ignore")
        writer.writeheader()
        for row in rows:
            writer.writerow(presented(row, MAIN_FIELDS))


DETAIL_FIELDS = [
    "customer_id", "customer", "town", "table_section", "model_status", "stage",
    "routing_reason", "active_season", "inferred_active_season",
    "override_reason", "review_hint", "flags",
    "restart_from", "restart_gap_days", "return_gap_days", "return_pickups_since",
    "shared_members_text", "history_start", "registry_note",
    "pickup_count", "first_pickup", "last_pickup_date",
    "days_since_last_pickup", "last_empty_check", "oil_left_date", "oil_left_gallons",
    "offseason_gallons", "days_accumulating",
    "oil_rate_gpd_prev_6_pickups", "oil_rate_gpd_pooled",
    "seasonal_last_year_gpd", "seasonal_recent_indexed_gpd",
    "oil_rate_gpd_prev_year", "oil_rate_gpd_projected",
    "model_projected_gallons", "line_projected_gallons", "usual_gap_days",
    "cycle_weight", "town_factor", "exposure_days", "raw_pct_of_listed_capacity",
    "estimate_gallons", "estimate_range_low", "estimate_range_high", "estimate_basis",
    "model_days_until_75pct", "model_days_past_75pct",
    "model_days_past_capacity", "capacity",
    "collections_over_capacity_all_time", "collections_over_capacity_2y",
    "collections_over_capacity_last_10", "median_last_10", "mean_last_10",
    "recent_gallons", "amplitude", "repeatability", "model_wape_if_available",
    "confidence_band_used",
] + MONTHS


def write_detail(rows):
    with open(OUT_DETAIL, "w", newline="") as f:
        writer = csv.DictWriter(f, fieldnames=DETAIL_FIELDS, extrasaction="ignore")
        writer.writeheader()
        for row in rows:
            season, findings = row["_season"], row["_findings"]
            record = dict(row)
            record.update({
                "pickup_count": row["_pickups"],
                "first_pickup": row["_first_pickup"],
                "collections_over_capacity_2y": findings["over_recent_years"],
                "collections_over_capacity_last_10": findings["over_last_n"],
                "median_last_10": findings["median_recent"],
                "mean_last_10": findings["mean_recent"],
                "recent_gallons": " ".join(str(g) for g in row["_recent_gallons"]),
                "amplitude": round(season["amplitude"], 3) if season else None,
                "repeatability": round(season["repeatability"], 3) if season else None,
            })
            for i, month in enumerate(MONTHS):
                record[month] = round(season["shape"][i], 3) if season else None
            writer.writerow(presented(record, DETAIL_FIELDS))


def write_json(rows, asof):
    """
    oil_projections.json for projections.html.

    Operator fields only, taken from the SAME presented values as the main CSV,
    so the page shows exactly what the table shows: % full is the capped
    display value and held-out rows carry nulls. Rows keep the build's order,
    which is the page's default; the page re-sorts only when the viewer clicks a
    column heading, and never recomputes a projection.
    """
    def value(row, key):
        return presented(row, [key])[key] if row.get(key) is not None else None

    def ranked_value(row, key):
        """A projected row's value: ranked, or a held row's estimate."""
        return value(row, key) if row["current_projected_gallons"] is not None else None

    # The page's ranking is every projected row, in urgency order (estimates
    # interleaved with ranked rows); then everything else in section order.
    rows = sorted(rows, key=lambda r: (0, sort_key(r)) if r["current_projected_gallons"] is not None
                  else (1,))

    edits = load_site_edits()
    customers = [{
        "id": r["customer_id"],
        # A shared barrel's row keeps its group name; anyone else takes a site name edit.
        "name": (r["customer"] if r.get("shared_members")
                 else edits.get(r["customer_id"], {}).get("name") or r["customer"]),
        "town": r["town"],
        "regions": r["region_names"].split("; ") if r["region_names"] else [],
        "section": r["table_section"],
        "status": r["model_status"],
        "stage": r["stage"],
        "reason": r["routing_reason"] or None,
        "season": r["active_season"],
        "last_pickup": r["last_pickup_date"],
        "days_since": r["days_since_last_pickup"],
        "last_empty_check": r["last_empty_check"],
        "oil_left_date": r.get("oil_left_date"),
        "oil_left_gallons": r.get("oil_left_gallons"),
        "offseason_gal": value(r, "offseason_gallons"),
        "days_accumulating": r["days_accumulating"],
        "shared_label": r.get("shared_label"),
        "members": [{"id": m["id"], "name": m["name"]} for m in r["shared_members"]]
                   if r.get("shared_members") else None,
        "history_start": r.get("history_start"),
        "rate_gpd": value(r, "oil_rate_gpd_projected"),
        "avg_collection": value(r, "avg_collection"),
        "avg_collection_all": value(r, "avg_collection_all"),
        "capacity": value(r, "capacity"),
        "projected_gal": value(r, "current_projected_gallons"),
        "range_low": value(r, "projected_range_low"),
        "range_high": value(r, "projected_range_high"),
        "pct_full": value(r, "display_pct_full"),
        "days_until_75": value(r, "days_until_75pct"),
        "days_past_75": value(r, "days_past_75pct"),
        "days_past_capacity": value(r, "days_past_capacity"),
        "days_past_full": value(r, "days_past_full"),
        "periodicity_days": value(r, "implied_periodicity_days"),
        # What the live test needs to carry a ranked row to its pickup date,
        # and the straight line it scores alongside (cycle_weight = sparsity_weight).
        "line_gal": ranked_value(r, "line_projected_gallons"),
        "exposure_days": ranked_value(r, "exposure_days"),
        "usual_gap_days": ranked_value(r, "usual_gap_days"),
        "cycle_weight": ranked_value(r, "cycle_weight"),
        # The town's season on this row's blend (town_season_factor); the
        # blend's factor is the payload's cycle_factor x this.
        "town_factor": ranked_value(r, "town_factor"),
        # Will-call, limited data and seasonal holdout: the estimate (also
        # their projected_gal).
        "estimate_gal": value(r, "estimate_gallons"),
        "estimate_low": value(r, "estimate_range_low"),
        "estimate_high": value(r, "estimate_range_high"),
        "restart_from": r.get("restart_from"),
        "restart_gap_days": r.get("restart_gap_days"),
        "return_gap_days": r.get("return_gap_days"),
        "return_pickups_since": r.get("return_pickups_since"),
        "flags": r["flags"].split("; ") if r["flags"] else [],
    } for r in rows]

    # The scrape this was built from. The page compares it with the live
    # oil_data.json and warns when they differ, i.e. the nightly scraped but the
    # projection build failed. No wall-clock timestamp, so a rerun on unchanged
    # data writes an identical file.
    oil_data = json.loads(OIL_DATA.read_text())

    payload = {
        "as_of": asof.isoformat(),
        "data_last_updated": oil_data.get("last_updated"),
        "beta": True,
        "target_fraction": TARGET_FRACTION,
        "sparsity_k": SPARSITY_K,
        # CYCLE_FACTOR x this build's month factor (MONTH_FACTORS): what the
        # page test and the live test blend with, x each row's town_factor.
        "cycle_factor": cycle_factor(asof),
        # The model version (MODEL_VERSION): the live test logs it per prediction.
        "model_version": MODEL_VERSION,
        "model_note": MODEL_NOTE,
        # Oil Left's level sits outside the blend (level_projection, 2026-11-16);
        # the live test carries a row forward the same way only when this is set.
        "level_outside_blend": True,
        "stale_days": STALE_DAYS,
        "comeback_hold_days": COMEBACK_HOLD_DAYS,
        "section_order": SECTION_ORDER,
        "region_order": list(oil_data.get("region_names", [])) + [oil_data.get("other_region", "Other")],
        "customers": customers,
    }
    # One customer per line: compact, and a nightly diff reads row by row.
    head = json.dumps({k: v for k, v in payload.items() if k != "customers"},
                      ensure_ascii=False, indent=1)
    body = ",\n".join(json.dumps(c, ensure_ascii=False) for c in customers)
    OUT_JSON.write_text(f'{head[:-2]},\n "customers": [\n{body}\n ]\n}}\n')


def fmt(value, digits=1, dash="-"):
    if value is None or value == "":
        return dash
    return f"{value:,.{digits}f}"


def urgent_table(rows, limit):
    lines = [
        "| # | Customer | Town | Status | Projected gal | Range | Capacity | % full "
        "| Days past 75% | Days past full | Rate (gpd) | Last pickup | Days |",
        "|---:|---|---|---|---:|---|---:|---:|---:|---:|---:|---|---:|",
    ]
    for i, r in enumerate(rows[:limit], 1):
        lines.append(
            f"| {i} | {r['customer']} | {r['town']} | {r['model_status']} | "
            f"{fmt(r['current_projected_gallons'])} | "
            f"{fmt(r['projected_range_low'], 0)}-{fmt(r['projected_range_high'], 0)} | "
            f"{fmt(r['capacity'], 0)} | {fmt(r['display_pct_full'])}% | "
            f"{fmt(r['days_past_75pct'])} | {fmt(r['days_past_capacity'])} | "
            f"{fmt(r['oil_rate_gpd_projected'], 2)} | {r['last_pickup_date']} | "
            f"{r['days_since_last_pickup']} |")
    return "\n".join(lines)


def capacity_table(rows, limit):
    lines = [
        "| Customer | Town | Capacity | Avg collection | Median last 10 | Max ever "
        "| Over cap (2y) | Over cap (all) | Flags |",
        "|---|---|---:|---:|---:|---:|---:|---:|---|",
    ]
    for r in rows[:limit]:
        f = r["_findings"]
        lines.append(
            f"| {r['customer']} | {r['town']} | {fmt(r['capacity'], 0)} | "
            f"{fmt(r['avg_collection'])} | {fmt(f['median_recent'])} | "
            f"{fmt(max(r['_recent_gallons']) if r['_recent_gallons'] else None, 0)} | "
            f"{f['over_recent_years']} | {f['over_all_time']} | {r['flags']} |")
    return "\n".join(lines)


def held_out_table(rows):
    """Held-out rows: history and the reason, no capacity urgency."""
    if not rows:
        return "- none"
    lines = [
        "| Customer | Town | Status | Reason | Last pickup | Days | Rate (gpd) "
        "| Avg collection | Capacity | Flags |",
        "|---|---|---|---|---|---:|---:|---:|---:|---|",
    ]
    for r in rows:
        lines.append(
            f"| {r['customer']} | {r['town']} | {r['model_status']} | "
            f"{r['routing_reason'] or '-'} | {r['last_pickup_date']} | "
            f"{r['days_since_last_pickup']} | "
            f"{fmt(r['oil_rate_gpd_projected'], 2)} | {fmt(r['avg_collection'])} | "
            f"{fmt(r['capacity'], 0)} | {r['flags'] or '-'} |")
    return "\n".join(lines)


def overrides_table():
    lines = ["| Id | Customer | Status | Season | Why |", "|---:|---|---|---|---|"]
    for cid, o in sorted(MODEL_OVERRIDES.items(),
                         key=lambda item: (item[1].status, item[1].name)):
        replaced = " **Replaced by the site's type.**" if cid in SITE_OVERRIDES else ""
        lines.append(f"| {cid} | {o.name} | {o.status} | {o.season or '-'} "
                     f"| {o.reason}{replaced} |")
    return "\n".join(lines)


def site_overrides_table(names):
    lines = ["| Id | Customer | Status | Season |", "|---:|---|---|---|"]
    for cid, o in sorted(SITE_OVERRIDES.items()):
        lines.append(f"| {cid} | {names.get(cid, '-')} | {o.status} | {o.season or '-'} |")
    return "\n".join(lines) if len(lines) > 2 else "_none_"


def theft_table(rows):
    lines = ["| Customer | Found | Collected (gal) | Last pickup before | Stolen (est.) "
             "| Gap left out (pickup) | Note |",
             "|---|---|---:|---|---:|---|---|"]
    for r in rows:
        for t in r["_thefts"]:
            lines.append(f"| {r['customer']} ({r['customer_id']}) | {t['date']} "
                         f"| {t['collected']:g} | {t['last_pickup'] or '-'} "
                         f"| {fmt(t['stolen_estimate'], 0)} "
                         f"| {t['gap_left_out'] or 'none yet'} | {t['note']} |")
    return "\n".join(lines) if len(lines) > 2 else "_none_"


def status_counts_table(rows):
    counts = defaultdict(int)
    for r in rows:
        counts[(r["table_section"], r["model_status"])] += 1
    lines = ["| Section | Model status | Customers |", "|---|---|---:|"]
    for (section, status), n in sorted(
            counts.items(), key=lambda kv: (SECTION_ORDER.index(kv[0][0]), kv[0][1])):
        lines.append(f"| {section} | {status} | {n} |")
    return "\n".join(lines)


def write_report(rows, asof, counts):
    ranked = [r for r in rows if r["table_section"] == SECTION_RANKED]
    stale = [r for r in rows if r["table_section"] == SECTION_STALE]
    insufficient = [r for r in rows if r["table_section"] == SECTION_INSUFFICIENT]
    seasonal = [r for r in rows if r["table_section"] == SECTION_SEASONAL]
    on_demand = [r for r in rows if r["table_section"] == SECTION_ON_DEMAND]
    event = [r for r in rows if r["table_section"] == SECTION_EVENT]
    lump_sum = [r for r in rows if r["table_section"] == SECTION_LUMP_SUM]
    will_call = [r for r in rows if r["table_section"] == SECTION_WILL_CALL]

    capacity_problems = sorted(
        (r for r in ranked if FLAG_CAPACITY_STALE in r["flags"]),
        key=lambda r: -(r["_findings"]["over_all_time"]))
    no_capacity = [r for r in rows if r["capacity"] is None]
    low_confidence = [r for r in ranked if r["review_hint"]]
    flagged_overrides = [r for r in ranked if r["model_status"] != STATUS_DEFAULT]

    text = f"""# Oil projection table

Generated by `analysis/build_projection_table.py`. Analysis only -- nothing on
the site reads this folder. Percentages are in percent units.

**As of {asof.isoformat()}**, the latest pickup date in `oil_collections_raw.csv`.

## Methodology

For each active customer, at the as-of date:

- **pooled rate** = gallons over days across at most the last {WINDOW} gaps;
  with {WINDOW + 1}+ pickups this is the previous-6-pickups rate (*x-6* … *x-1*
  over *x-7* to *x-1*, `bt.rate_rolling`). The first pickup a customer ever
  had only marks where the days start: its gallons never enter a rate
- **previous year rate** = gallons since the latest pickup at least
  {YEAR_DAYS} days before the as-of date, over that same span
- **projected rate**, by stage (the ladder, `replay_newcomers.md`):
  *new* (3+ pickups, no previous-year rate) = pooled; *established* = 0.5 x
  previous year + 0.5 x pooled; *seasonal* (passes the seasonal-open test,
  `seasonal_open.py`, scored from complete years before this one) = half
  Sarge's 70/30 (0.7 x last year's rate over the date ±3 weeks + 0.3 x the
  last 2 pickups) + half the last 3 pickups' rate ÷ the month index of the
  days they cover × the index of the days being projected
- **projected gallons** = projected rate x days since the last pickup, or
  since a later empty check (quantity 1 in `oil_non_pickups.csv`),
  whichever is later: the truck looked and found nothing worth pumping
- **target** = {TARGET_FRACTION:.0%} of listed capacity -- the intended pickup
  point, leaving a spillover buffer
- **implied periodicity** = target ÷ projected rate: the cadence that would
  collect at roughly {TARGET_FRACTION:.0%} full

The 50/50 blend is the default chosen in `analysis/README.md`. Both component
formulas are reused from `backtest_steady_rate.py` rather than restated.

**The ladder.** Fewer than {NEW_MIN_PICKUPS} pickups is *limited data*.
A customer not in `MODEL_OVERRIDES` whose gaps over the last
{WILL_CALL_WINDOW_DAYS // 365} years have a median over {WILL_CALL_MEDIAN_GAP}
days, or an sd/mean over {WILL_CALL_GAP_CV} once gaps over
{WILL_CALL_CLOSURE_MULTIPLE}x the median (a closer's off-season) are dropped,
is *will-call*: listed, never projected.

**Supporting definitions.**

- *avg_collection* -- mean gallons of the last {WINDOW} pickups, matching the
  window the rate uses.
- *collections_per_year* -- pickups averaged over complete calendar years
  {COMPLETE_YEARS[0]}-{COMPLETE_YEARS[-1]}, counted from the customer's first
  pickup year so a recent joiner is not divided by three. **2020 is excluded**
  (1,449 pickups against 1,863 in 2019 and 1,895 in 2021 -- a real dip); the
  current year is excluded as incomplete. A year inside the customer's own span
  with no pickups counts as a real zero.
- *confidence range* -- the customer's own backtested 50/50 WAPE where one
  exists and the customer is past the *new* stage ({counts['with_wape']} of the
  {len(ranked)} ranked rows), otherwise the projection x the replay's 20th
  and 80th percentile factors for its stage: {"; ".join(
      f"{k} x{lo:.2f}-x{hi:.2f}" for k, (lo, hi) in RANGE_FACTORS.items())}. The
  low end is clamped at zero, since a few customers score over 100% WAPE.
  The factor ranges are wider above than below on purpose: misses run high
  (a pickup cannot go below zero gallons but can run well above the rate).
  The range is built around the capacity-capped estimate, high end capped.
- *stale* -- no pickup in {STALE_DAYS} days. Every column is still computed,
  but the row is held out of the ranking: `is_active` only means "not dormant
  since 2025-01-01", so it admits customers years past their last pickup and
  rate x days would otherwise put them at the top.

**% full.** The main table shows *display_pct_full*, capped at 100%. The
uncapped *raw_pct_of_listed_capacity* is in the detail CSV, and a ranked row
above 100% carries the flag *{FLAG_ABOVE_CAPACITY}* The shown projected
gallons, and the high end of the range, are capped at listed capacity (since
2026-10-15): rate x days keeps growing after a container is full, and
over-capacity projections ran ~2x what was collected. The uncapped figure is
*model_projected_gallons*; listed capacity is never changed; the ranking and
the days-past columns use the uncapped values, so the cap changes no order.

## Model status and routing

`model_status` is the FINAL status of the rate model for a row. It is
*{STATUS_DEFAULT}* unless the customer is in `MODEL_OVERRIDES`, a
human-reviewed registry keyed by customer id (with the name asserted), or the
data cannot support the model (*limited data*, *stale*). Routing, in
precedence order:

1. **{STATUS_ON_DEMAND}**, **{STATUS_EVENT}** and **{STATUS_LUMP_SUM}** accounts
   never take a daily-rate urgency. Each has its own section. No account is
   assigned *{STATUS_LUMP_SUM}*: nothing in the data justifies one yet.
2. **{STATUS_WILL_CALL}** -- the detector above, for customers NOT in the
   registry and not stale. A human override always wins over it. Listed
   longest-since-pickup first.
3. **limited data** -- fewer than {NEW_MIN_PICKUPS} pickups, or fewer
   than {NEW_MIN_PICKUPS} since a return after more than {COMEBACK_HOLD_DAYS}
   days without one. Back after {STALE_DAYS + 1}-{COMEBACK_HOLD_DAYS} days from a
   closure that repeats an earlier year's, a row is a *{STAGE_RETURN}* until
   then: the 2nd pickup back on its rate at the same time of year (date +/-
   {RETURN_LY_HALF_WIDTH} days, 1-3 years back), the 3rd on half that and half
   the rate from the 1st to the 2nd pickup back. Any other return after {STALE_DAYS + 1}-{COMEBACK_HOLD_DAYS} days,
   or one with no past year at that date, is limited data too.
4. **{STATUS_TRUE_CLOSER}** -- outside its configured month-level season it is
   held out as *off-season*, however long the silence. In season, if the last
   pickup came before the season opened, it is held out as *season open --
   awaiting first pickup*, so the closed months are never counted as
   production. With a pickup this season it is ranked on the 50/50 default.
5. **{STATUS_SEMI_CLOSER}** -- the same, except off-season it is held out only
   once silent longer than max({fringe.SILENCE_FLOOR_DAYS},
   {fringe.SILENCE_GAP_MULTIPLE} x median gap) days -- the fringe table's
   *no recent call signal* rule. A recent off-season call keeps it ranked,
   as *{STAGE_CLOSER_OFF}*: its open-season rate x the open-season days since
   the clock, so the closed months add no oil (`model_research_2026_10/reopening.md`).
   **{STATUS_DETECTED_CLOSER}** -- a customer NOT in the registry whose
   last {seasonal_open.CLOSED_YEARS_BACK} complete years EACH show the same closed
   block of {seasonal_open.CLOSED_MIN_MONTHS}+ months (`seasonal_open.closed_months`,
   `seasonal_closed.md`; leaning steady since 2026-11-18) is routed exactly like
   a semi-closer, with the detected season. In season, every closer (registry
   or detected) is ranked on a pooled rate over its open-season gaps when it
   has {CLOSER_MIN_OPEN_GAPS}+, not the 50/50, which averages in the closed
   months; range x{RANGE_FACTORS[STAGE_CLOSER][0]:.2f}-x{RANGE_FACTORS[STAGE_CLOSER][1]:.2f}.
   On that rate, in season or off, the season's last month accrues at
   x{SEASON_END_TAPER:g} and its closed months add nothing; days to 75% and to
   full count the same way (`season_end_taper.md`).
6. **stale** -- no pickup in {STALE_DAYS} days.
7. Everything else is ranked, on its stage's rate. **{STATUS_OPEN_ISH}**
   customers are ranked like anyone else; those that pass the seasonal-open
   test take the seasonal rate.

Held-out rows keep their rates, averages, history and capacity flags, but the
main CSV leaves projected gallons, range, % full and the day counts blank --
they are not route signals there. The 50/50 arithmetic is still in the detail
CSV (`model_*`, `raw_pct_of_listed_capacity`) for audit.

*review_hint* is the old automatic heuristic -- likely closer (trough index <
{bsm.CLOSED_INDEX}) or likely seasonal (repeatability >=
{ss.SEASONAL_MIN_REPEAT} and amplitude >= {ss.SEASONAL_MIN_AMPLITUDE}) -- for
customers NOT in the registry. It is a prompt to review, and moves nothing.
Capacity problems are reported in *flags*, separately from the model status.

## Counts

| | |
|---|---:|
| Active customers considered | {counts['active']} |
| Model-ready (a stage rate) | {counts['model_ready']} |
| — stage new / established / seasonal / closer in season / closer off-season / return | {counts['stages']} |
| Detected closers (not in the registry) | {counts['detected_closers']} |
| — ranked in the main table | {len(ranked)} |
| — seasonal holdouts | {len(seasonal)} |
| — held out as stale | {len(stale)} |
| Event-driven | {len(event)} |
| On-demand / unlimited | {len(on_demand)} |
| Lump-sum / interval-based | {len(lump_sum)} |
| Will-call (detected) | {len(will_call)} |
| Limited data | {len(insufficient)} |
| Missing capacity | {len(no_capacity)} |
| With a capacity warning | {counts['capacity_warning']} |
| Ranked and projected above listed capacity | {counts['above_capacity']} |
| Past the {TARGET_FRACTION:.0%} target | {counts['past_target']} |
| Past full capacity | {counts['past_capacity']} |

{status_counts_table(rows)}

## Top 25 urgent stops

Ranked rows only. Sorted by days past capacity, then days past the
{TARGET_FRACTION:.0%} target, then percent full, then projected gallons.

{urgent_table(ranked, 25)}

## Seasonal holdouts ({len(seasonal)})

Closers and call-driven seasonal accounts held out of the ranking, so months
of closure do not read as oil accumulating. Seasons are month-level.

{held_out_table(seasonal)}

## On-demand / unlimited ({len(on_demand)})

Bulk accounts collected on request. Capacity-based timing does not apply;
capacity flags stay as review information.

{held_out_table(on_demand)}

## Will-call ({len(will_call)})

Detected from long or irregular gaps; collected on call, so no fill estimate.

{held_out_table(will_call)}

## Event-driven ({len(event)})

Production follows an event calendar, not a daily rate. No event model is
built here.

{held_out_table(event)}

## Thefts ({sum(len(r["_thefts"]) for r in rows)})

Confirmed thefts: `THEFTS` plus those marked on the site (`thefts.csv`). The gap spanning each is left out of every rate;
the clock restarts at the theft. *Stolen (est.)* is today's rate x days from
the last pickup to the theft, capped at capacity, less what was collected that
day: an upper bound, for the record only, never used in a rate.

{theft_table(rows)}

## Model-status overrides ({len(MODEL_OVERRIDES)})

{overrides_table()}

### Set on the site's customer page ({len(SITE_OVERRIDES)})

Each replaces the model's own choice and any entry above for that id.

{site_overrides_table({r["customer_id"]: r["customer"] for r in rows})}

Overridden customers still ranked: {", ".join(
    f"{r['customer']} ({r['model_status']})" for r in flagged_overrides) or "none"}.

## Top capacity problems

Customers whose recent collections do not fit the listed capacity. These are
**review prompts** -- no capacity is changed by this script.

{capacity_table(capacity_problems, 25) if capacity_problems
 else "None flagged."}

## Customers excluded or low confidence

**Limited data ({len(insufficient)}).** Fewer than {NEW_MIN_PICKUPS}
pickups: the first only starts the clock, so a rate needs two more. A customer
back after more than {COMEBACK_HOLD_DAYS} days without a pickup counts its
pickups from the return.

**Stale ({len(stale)}).** Model-ready but no pickup in {STALE_DAYS}+ days. All
columns are in the CSV under `table_section = {SECTION_STALE}`.

{chr(10).join(f"- {r['customer']} ({r['town']}) -- last pickup "
              f"{r['last_pickup_date']}, {r['days_since_last_pickup']} days"
              for r in sorted(stale, key=lambda r: -r['days_since_last_pickup'])[:25])
 if stale else "- none"}

**Review hints ({len(low_confidence)}).** Ranked on the 50/50 default and not
in the registry, but the heuristic says the default may not suit them.

{chr(10).join(f"- {r['customer']} ({r['town']}) -- {r['review_hint']}"
              for r in sorted(low_confidence, key=lambda r: r['customer'])[:25])
 if low_confidence else "- none"}

## Caveats

- **The projection estimates oil produced since the last pickup, not the
  volume a truck will collect.** Pickup volume depends on route timing,
  capacity, partial pickups, multiple containers and data quality.
- **{TARGET_FRACTION:.0%} of capacity is the target pickup threshold**, not a
  limit. It leaves a spillover buffer; past it is not an overflow.
- **Capacity flags are review prompts, not automatic corrections.** No listed
  capacity is overwritten by this script.
- **Monthly indices apply only to seasonal-stage customers**, on a rate with
  the season divided out first. Multiplying the 50/50 by an index double-counts the
  season -- measured and rejected in `customer_factor_model_test.md`. The
  month columns shown for everyone else are diagnostic.
- **The diagnostic seasonality score uses the same years it describes.** The
  seasonal stage does not: it is scored from complete years before this one.
- **Confidence ranges come from a backtest of pickup size**, so they describe
  how wrong the rate has been, not how wrong today's container reading is.
- **Seasons are month-level.** A season is taken to open on the 1st of its
  first month; the data supports nothing finer, and no reopening date is
  implied.
- **An in-season closer is ranked on its open-season gaps** when it has
  {CLOSER_MIN_OPEN_GAPS}+; with fewer it falls back to its stage rate, which
  averages in the closed months and likely understates.
- **A new closer is found only after {seasonal_open.CLOSED_YEARS_BACK}
  complete years.** One year of history put 15% of gallons in wrongly closed
  months. Until then its first closures are ranked, then go stale.
- **Overrides are human decisions, not measurements.** The registry is
  informed by `fringe_seasonal_candidates.md` but does not read it. The two
  Okemo accounts rest on two years of history.
"""
    OUT_REPORT.write_text(text)


# ─────────────────────────────────────────────
# Main
# ─────────────────────────────────────────────

def main():
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--as-of", type=date.fromisoformat, metavar="YYYY-MM-DD",
                        help="projection date (default: latest pickup in the CSV); "
                             "a dated run does not touch oil_projections.json")
    # The live file dated to today, not to the latest pickup, which lags after
    # a day with no pickups (Saturday's file was dated Thursday, 2026-10-25),
    # so My Route showed a 3-day-old figure. Still writes oil_projections.json.
    parser.add_argument("--today", action="store_true",
                        help="date the live projection to today in Vermont (or the latest "
                             "pickup, if later); the nightly uses it")
    parser.add_argument("--refresh-wape", action="store_true",
                        help=f"rebuild analysis/{WAPE_SNAPSHOT.name} from the "
                             "backtest CSVs, then exit")
    args = parser.parse_args()

    if args.refresh_wape:
        refresh_wape_snapshot()
        return

    pickups = bt.load_pickups(ids=None)
    towns = load_towns()
    for cid, ps in pickups.items():
        if cid in towns:
            for p in ps:
                p["town"] = towns[cid]
    active = load_active_ids()
    capacities = load_capacities()
    regions = load_regions()
    wape = load_customer_wape()

    latest = max(p["date"] for ps in pickups.values() for p in ps)
    asof = args.as_of or latest
    if args.today and args.as_of is None:
        asof = max(latest, datetime.now(ZoneInfo("America/New_York")).date())
    if asof < latest:
        print(f"  note: --as-of {asof} is before the latest pickup {latest}; "
              "later pickups are still in the history and will leak")

    empty_checks = load_empty_checks(asof)
    site_edits = load_site_edits()
    SITE_OVERRIDES.clear()
    SITE_OVERRIDES.update(site_overrides(site_edits))

    _check_registries()
    owner_extras = apply_history_starts(pickups, empty_checks)
    shared_extras = combine_shared(pickups, empty_checks, capacities, regions, active)
    thefts, theft_flags = apply_thefts(pickups, asof, theft_registry())
    oil_left = apply_oil_left(pickups, load_oil_left(asof))

    rows = []
    for cid in sorted(active):
        history = pickups.get(cid)
        if not history:
            if cid in owner_extras:
                rows.append(new_owner_row(cid, owner_extras[cid], capacities.get(cid),
                                          regions, asof))
            continue
        hold, reset = site_status_plan(cid, history, asof, site_edits.get(cid))
        checks = sorted({*empty_checks.get(cid, ()), reset}) if reset else empty_checks.get(cid, ())
        row = build_row(cid, history, asof, capacities.get(cid), regions, wape,
                        checks, thefts.get(cid, ()),
                        oil_left.get(cid, ()), site_hold=hold)
        if theft_flags.get(cid):
            row["flags"] = "; ".join(f for f in [row["flags"], *theft_flags[cid]] if f)
        extra = shared_extras.get(cid) or owner_extras.get(cid)
        if extra:
            if extra["flags"]:
                row["flags"] = "; ".join(f for f in [row["flags"], *extra["flags"]] if f)
            row["shared_label"] = extra.get("shared_label")
            row["shared_members"] = extra.get("members")
            row["history_start"] = extra.get("history_start")
            row["registry_note"] = extra["note"]
        rows.append(row)

    for r in rows:
        members = r.get("shared_members")
        r["shared_members_text"] = ("; ".join(f"{m['id']} {m['name']}" for m in members)
                                    if members else None)
        if r.get("history_start"):
            r["history_start"] = r["history_start"].isoformat()

    missing = sorted(set(MODEL_OVERRIDES) - {r["customer_id"] for r in rows})
    for cid in missing:
        print(f"  note: MODEL_OVERRIDES[{cid}] ({MODEL_OVERRIDES[cid].name}) is not "
              "an active customer with pickups; override unused")
    for r in rows:
        if (r["customer_id"] in MODEL_OVERRIDES and r["active_season"]
                and r["inferred_active_season"] != r["active_season"]):
            print(f"  note: {r['customer']} is configured {r['active_season']} but "
                  f"the fringe inference now reads {r['inferred_active_season']}")

    rows.sort(key=sort_key)
    rows.sort(key=lambda r: SECTION_ORDER.index(r["table_section"]))

    ranked = [r for r in rows if r["table_section"] == SECTION_RANKED]
    counts = {
        "active": len(rows),
        "model_ready": sum(1 for r in rows
                           if r["oil_rate_gpd_projected"] is not None),
        "stages": " / ".join(str(sum(1 for r in rows if r["stage"] == st))
                             for st in (STAGE_NEW, STAGE_ESTABLISHED, STAGE_SEASONAL,
                                        STAGE_CLOSER, STAGE_CLOSER_OFF, STAGE_RETURN)),
        "detected_closers": sum(1 for r in rows if r["model_status"] == STATUS_DETECTED_CLOSER),
        "with_wape": sum(1 for r in ranked if r["model_wape_if_available"] is not None),
        "capacity_warning": sum(1 for r in rows if FLAG_OVER_CAPACITY in r["flags"]
                                or FLAG_CAPACITY_STALE in r["flags"]
                                or FLAG_CAPACITY_LOW in r["flags"]),
        "above_capacity": sum(1 for r in ranked if FLAG_ABOVE_CAPACITY in r["flags"]),
        "past_target": sum(1 for r in ranked if (r["days_past_75pct"] or 0) > 0),
        "past_capacity": sum(1 for r in ranked if (r["days_past_capacity"] or 0) > 0),
    }

    write_main(rows)
    write_detail(rows)
    write_report(rows, asof, counts)
    # The website shows the live edge only. A dated run is an analysis
    # question and must never replace what the site is serving.
    if args.as_of is None:
        write_json(rows, asof)

    def in_section(section):
        return sum(1 for r in rows if r["table_section"] == section)

    print(f"As of {asof.isoformat()}\n")
    print(f"  active customers considered   {counts['active']:>4}")
    print(f"  model-ready (a stage rate)    {counts['model_ready']:>4}")
    print(f"    new / established / seasonal / closer in / off season  {counts['stages']}")
    print(f"  detected closers              {counts['detected_closers']:>4}")
    for section in SECTION_ORDER:
        print(f"    {section:28}{in_section(section):>4}")
    print(f"  missing capacity              {sum(1 for r in rows if r['capacity'] is None):>4}")
    print(f"  capacity warnings             {counts['capacity_warning']:>4}")
    print(f"  ranked above listed capacity  {counts['above_capacity']:>4}")
    print(f"  past the {TARGET_FRACTION:.0%} target           {counts['past_target']:>4}")
    print(f"  past full capacity            {counts['past_capacity']:>4}")

    print(f"\n  TOP 10 URGENT")
    head = f"{'CUSTOMER':32}{'TOWN':16}{'PROJ':>7}{'CAP':>6}{'%FULL':>7}{'PAST75':>8}{'PASTCAP':>9}"
    print(f"  {head}")
    print("  " + "-" * len(head))
    for r in ranked[:10]:
        print(f"  {r['customer'][:31]:32}{r['town'][:15]:16}"
              f"{r['current_projected_gallons']:>7.0f}{r['capacity'] or 0:>6.0f}"
              f"{r['display_pct_full'] or 0:>6.0f}%{r['days_past_75pct'] or 0:>8.1f}"
              f"{r['days_past_capacity'] or 0:>9.1f}")

    print(f"\nWrote analysis/{OUT_MAIN.name}, {OUT_REPORT.name} and {OUT_DETAIL.name}"
          + (f", and {OUT_JSON.name}" if args.as_of is None else ""))


if __name__ == "__main__":
    main()
