# Oil-rate modelling and pickup projections

**Start here for any projection, capacity or seasonality work.** This file is
the methodology and the decision history; [`ROADMAP.md`](ROADMAP.md) is what
comes next and what is in flight. The site reads exactly one thing produced from
this folder — `oil_projections.json` at the repo root — and nothing reads the
folder itself.

## The pipeline as it runs today

The nightly (`.github/workflows/nightly-update.yml`, 07:00 UTC) runs steps 1,
1b and 2 and commits the results to `main`. Everything else is run by hand.

| # | Step | Code | Output |
|---|---|---|---|
| 1 | Scrape pickups, drop `EMPTY_QTYS` {0,1,2,3} from totals but keep them as events; read each page's **Capacity** and **Periodicity** | `oil_scraper.py --rescrape` | `oil_collections_raw.csv`, `oil_collections.json`, `oil_data.json`, `capacity_cache.csv`, `oil_non_pickups.csv` |
| 1b | Live test: score the new pickups against the projections the site was serving (before step 2 replaces them) | `analysis/live_test.py` | `analysis/live_test_log.csv`, `oil_live_test.json` (both committed nightly) |
| 2 | Build the projection table and the website file | `analysis/build_projection_table.py` | `oil_projections.json` (committed nightly), `analysis/oil_projection_table.md` (tracked, but only committed by hand, so it lags), `.csv` + `_detail.csv` (gitignored) |
| 3 | Page | `projections.html` | displays `oil_projections.json`; never recomputes (viewer-chosen column sorts only) |
| — | Review tool for seasonal classification (manual) | `analysis/build_fringe_seasonal_candidates.py` | `fringe_seasonal_candidates.md` (+ gitignored csv) |
| — | Rate-model research (manual, rarely rerun) | the backtest scripts, [below](#rate-study-2026-09-11-to-09-15) | the `*_report.md`, `seasonal_models.md`, etc. |

**What step 2 computes, per active customer (`is_active` from the source site):**

```
rate       = by stage (the ladder, since 2026-10-08):
             new          pooled gallons ÷ days over ≤ the last 6 gaps (3+ pickups); also a
                          customer back after a gap > 180 d inside a rate window, counted
                          from the reopening (dormant_restart, since 2026-10-09)
             established  0.5 × previous-year rate + 0.5 × pooled (= last 6 once 7+ pickups)
             seasonal     ½ × (0.7 × last year ±3 wk + 0.3 × last 2) + ½ × last 3 ÷ index × coming index
                          (seasonal_open.py passes)
             closer       in season: pooled over open-season gaps only (registry or detected closer)
clock      = the last pickup, or a later empty check (qty 1; 0 since 2026-10-29 is not one) or theft, whichever is later
line       = rate × days since the clock started                         (the straight line)
projected  = 1.04 × ((1 − w) × line + w × typical pickup),  w = s × min(1, days ÷ usual gap)
             s = 8 ÷ (8 + gaps in the last 365 days)   (sparsity weight, since 2026-11-02;
             was a fixed 0.5 from 2026-10-29; exported per row as cycle_weight)
             (the cycle blend; typical = mean of the last 6 pickups,
             usual gap = their median gap; line kept as line_gal for the live test)
estimate   = the same formula for will-call and limited-data rows, clock ≤ 180 days:
             line from the ladder's rate, else the pooled rate (since the return, for a
             comeback; its typical pickup from the whole history); one pickup: no line,
             s = 1, gap 44 days. Since 2026-11-02 it is these rows' projection: ranked,
             on the ops pages, in route totals, labelled with the section in grey; none
             for a seasonal closer while closed; range × ESTIMATE_RANGE_FACTORS
             shown capped at listed capacity; uncapped in model_projected_gallons
target     = 0.75 × listed capacity                                      (the pickup point)
% full     = projected ÷ capacity, capped at 100 for display (raw kept in _detail.csv)
band       = ± the customer's own backtested WAPE (analysis/customer_wape.json) once past
             "new", else projection × RANGE_FACTORS (20th–80th pct, replay_newcomers.md);
             built on the capped estimate, high end capped at capacity
```

Before routing, accounts in `SHARED_CONTAINERS` are folded into one row per
barrel (gallons summed by date, the members' common capacity), and accounts
in `HISTORY_STARTS` lose the pickups before their new owner's start. A gap
that spans a confirmed theft (`THEFTS`) is left out of every rate.

Then every row is **routed** to one section, in this order:

1. `MODEL_OVERRIDES` (in the builder, keyed by customer id, name asserted) sends
   **on-demand** (Perrigo), **event-driven** (Champlain Valley Expo, Tunbridge
   Fair) and **lump-sum** accounts to their own sections, with no fill estimate.
2. **Will-call** (detected, never for an override, not once stale) — median
   gap over 120 days in the last 3 years, or gap sd/mean over 0.8 once gaps
   over 3× the median are dropped as closures. Listed, no fill estimate.
3. **Insufficient data** — fewer than 3 pickups.
4. **True closers** (registry) and **detected closers** (`seasonal_open.closed_months`: a 3+ month block closed in each of the last 2 complete years; routed like semi-closers) are held out whenever the month is outside their
   month-level season; **semi-closers** only when off-season *and* silent past
   max(60, 2 × median gap) days; ranked off-season on a recent call, it accrues
   on open-season days only (*closer off-season*). On its open-season rate, in
   season or off, a closer's last open month accrues at ×0.8 (`SEASON_END_TAPER`). Either is held out as *season
   open — awaiting first pickup* until it gets a pickup inside the current season.
5. **Stale** — no pickup in 180 days.
6. Everything else is **ranked** on its stage's rate, including *seasonal open-ish* overrides,
   most urgent first (days past capacity, days past 75%, % full).

The automatic seasonality heuristic survives only as a `review_hint` column.
Customers are added to `MODEL_OVERRIDES` by a human, informed by
`fringe_seasonal_candidates.md` — never read from it.

**Dependencies between scripts.** The builder imports `backtest_steady_rate`
(both rates), `seasonality_score` (monthly shape), `backtest_seasonal_models`
(`CLOSED_INDEX`, `rate_span`), `backtest_customer_factors` / `customer_factors`
(the seasonal level and index), `seasonal_open` (the seasonal-open test, shared
with `backtest_phase2_rates`) and `build_fringe_seasonal_candidates` (season helpers and
the silence rule). The fringe script in turn reads `oil_projection_table.csv`
for its `projection_status` column, so run the builder first.

**Capacity** is read from the source site, never edited in the repo. A wrong
capacity is fixed on the site and arrives with the next nightly. See
`CLAUDE.md` and [`ROADMAP.md`](ROADMAP.md) for the capacity cleanup in progress.

## Decision log

| Date | Decision | Where |
|---|---|---|
| 2026-09-11 | Last 6 pickups as the first rate; windows 3–7 tie, averaging interval rates rejected | [below](#rate-study-2026-09-11-to-09-15), `model_comparison.md` |
| 2026-09-11 | **50/50 last 6 + previous year** as the default rate; seasonal blend unproven out of sample; no rate survives a closure | `seasonal_models.md`, `routing_rule_test.md` |
| 2026-09-15 | Customer month/quarter factors **rejected** as a blanket adjustment — the baseline already carries the season, a factor double-counts it | `customer_factor_model_test.md` |
| 2026-09-17 | Fringe/closer candidate table built as a **review tool**, not a classifier; elapsed silence in a seasonal account is evidence against accumulation, not for it | `fringe_seasonal_candidates.md` |
| 2026-09-29 | **`MODEL_OVERRIDES`** (18 customers) routes closers, call-driven, event and on-demand accounts around the 50/50 ranking; operator % full capped at 100; 50/50 arithmetic unchanged for everyone else | `build_projection_table.py`, PR #24 |
| 2026-09-29 | Beta `projections.html`, hidden from the nav, built nightly; bands frozen in committed `customer_wape.json` so CI and local agree byte for byte | PR #24 |
| 2026-10-01 | Capacities refreshed nightly from the source site (the April snapshot was 47 customers stale); corrections are made on the site | `oil_scraper.py`, PR #25 |
| 2026-10-05 | Jim's capacity review received; 103 to enter on the site, 9 to confirm with him | [`ROADMAP.md`](ROADMAP.md) |
| 2026-10-06 | **Shared barrels shown as one stop** (`SHARED_CONTAINERS`, 15 groups). Each account records only its share of the gallons, so the barrel is the members' gallons summed by date; combined rate = sum of member rates. Capacity convention with Jim: the full barrel on every member. `HISTORY_STARTS` for new owners on old accounts (JJ's, 2026-09-22) | builder |
| 2026-10-05 | **Empty checks (qty 0 / 1) restart the oil clock.** On 651 intervals with a 1 between two pickups, counting from the pickup over-projected the next pickup by +115% (WAPE 134%); counting from the 1, +11% (WAPE 81%). Rate unchanged. 3 (barrel delivery) tested as only a partial reset (+213% → −34%) and left out | `oil_scraper.py` (`RESET_QTYS`, `oil_non_pickups.csv`), builder `load_empty_checks` |
| 2026-10-07 | **Phase 2 rate tests** (research only, builder unchanged). Seasonal-open customers (29, scored from prior years only, with a 1000-shuffle noise test): season-free **level × month index** −14.5 WAPE points vs 50/50 on the 2025–26 holdout (−20.3 to −9.6), bias −6%; last 3 ÷ index × coming index −13.1, bias +0%; Sarge's last-year ±3 wk + last 2 at 70/30 −7.6, 50/50 −5.3. **Recency gate rejected** (last 2–3 vs the 3 before, >30/50/75%): −0.6 in choose, **+0.6 worse** confirmed, +1.9 on the pickups it fired on. EWMA −0.4: real, too small to adopt. Adoption of the index model for seasonal-open customers pending | `backtest_phase2_rates.py`, `phase2_rate_models.md` |
| 2026-10-08 | Newcomer design agreed with Sarge: **lumpy accounts are will-call** (last pickup X days ago, never projected); a customer's **first pickup is a starting point only**, never a rate; ≥ 3 pickups → "new" projection with a wide band; lean toward the high side via a band, never by inflating the estimate; shared-barrel members modelled separately in research. Partial pickups (truck nearly full) are absorbed by the pooled last-6 rate — not modelled. Code 2 is the sign-up call, not a fullness call | [`ROADMAP.md`](ROADMAP.md) |
| 2026-10-08 | **Newcomer replay** (research; 354 customers starting 2021+, pickups > `STALE_DAYS` apart left out). Pooled-rate error falls from ~53% at 2 measured gaps (the 3-pickup rule) to ~42% at 3–4 and ~37% by 7+; **3 pickups kept**, with a wider band. Promotion to 50/50 at one year −1.1 points (−1.7 to −0.6). Calibrated high-side factors (80th pct of actual ÷ projected, chosen 2021–23): new ×1.64 / ×1.49 / ×1.35 at 2 / 3 / 4–6 gaps, established ×1.45; holdout coverage 75–82%. Today's ±20% default band is far too narrow for newcomers. **Will-call rule: median gap > 120 d or gap sd/mean > 0.8** — 81% of Jim's labels caught; flagged pickups ~70% WAPE and −20% bias vs 29% for the rest. It also flags seasonal closers (off-season gap); a robust IQR variant did worse. Seasonal stage reached by 4 newcomers only, so learned shapes (Phase 3b) are not needed now. **Revised same day:** the sd/mean rule pulled 62 ranked customers, mostly summer businesses; the **season-aware** rule (gaps > 3× the median count as closures and are dropped first; median gap > 120 d or remaining sd/mean > 0.8) was chosen on 2021–23 gaps (F1 0.52, confirm 0.47) and moves 25. Likely range for rows without their own WAPE: projection × 20th–80th pct factors, new ×0.60–1.64 / ×0.71–1.49 / ×0.70–1.35, established ×0.75–1.45 |
| 2026-10-08 | **Ladder in the builder.** Stages new / established / seasonal placed automatically; will-call detector (overrides win; stale wins); calibrated ranges replace ±20% for rows without their own WAPE. Established rates unchanged; seasonal-open customers (19 ranked) move to level × month index. The seasonal-open test moved to `seasonal_open.py` (phase 2 report regenerates identically) | builder, `projections.html` |
| 2026-10-08 | **Seasonal-closed detector** (research). A closed block (2+ months under 10% of an average month) in the 2 complete years before Y predicts Y: 89% of flagged customer-years really close, 84% of predicted months right, 5 real pickups in predicted-closed months (1.9% of gallons) on 2024–25. One year of history is unsafe (70 pickups, 15%); three adds nothing. Finds 9 of 11 registry closers plus 7 new (Thunder Road, White Cottage, TCs, Cravens, Gondola's Morrisville, Grand Summit, Mad Taco Middlebury). **In-season closer rate**: pooled over open-season gaps only beats 50/50 by 20.9 points (−24.8 to −16.8), bias −7%; range ×0.62–×1.64. **Bug found:** `cf.factor_from_years` sets all-zero months to 1.0, so closers passed the seasonal-open test (Thunder Road, TCs ranked on the seasonal rate) — the shape must keep zeros | `backtest_seasonal_closed.py`, `seasonal_closed.md` |
| 2026-10-08 | **Shape fix and closers in the builder.** `seasonal_open` now keeps zero months (closers no longer pass the seasonal-open test: 29 → 21 customers). Detected closers routed like semi-closers; every in-season closer ranked on its open-season gaps (×0.62–×1.64). **Phase 2 re-run on the fixed shape changes its ranking:** on 2025–26 the seasonal-open gain over 50/50 is level × month index −8.9 (bias −10%), last 3 ÷ index × coming −9.4 (−2%), Sarge 70/30 −10.9 (−9%), which also wins 2023–24 (−12.8). The index model's earlier −14.5 was helped by closers it should not have scored. Recency gate still rejected | `seasonal_open.py`, builder, `phase2_rate_models.md` |
| 2026-10-08 | **Seasonal formulas, wider sample** (11,072 pickups; choose 2021–23, confirm 2024–26). Seasonal formulas **hurt** customers whose swing is moderate but not repeatable (wide group: every one worse than 50/50 in the holdout) — the strict seasonal-open gate is essential. On the strict group (21 customers, 374 holdout pickups) every option beats 50/50 by 9–13 points and pairs with Sarge's 70/30 lead by ~1 (not significant). New options: season-corrected 50/50 solid (−10.6), same days past years biased −18%, YoY growth weak (−5.2). Weight sweep, last year vs last 2 at 30/70–80/20: more last-year weight = more accurate but more biased low; paired with last 3 ÷ index, 60/40–80/20 all within 0.8 points. **Chosen by Sarge: ½ × 70/30 + ½ × last 3 ÷ index** (−12.4, bias −5.3%), replacing level × month index in the builder | `backtest_seasonal_formulas.py`, `seasonal_formulas.md`, builder |
| 2026-10-08 | **Growth on last year's rate.** Last year alone runs −12.6% (bias is exactly linear in the 70/30 weight: the sweep is w × −12.6 + (1−w) × +1.2). Scaling it by last 12 months ÷ the 12 before (clamped 0.5–2) moves the chosen formula from −12.4 / bias −5.3% to −11.2 / −1.2%. Accuracy loss is all high-side; every overflow measure improves in **both** windows (2024–26: badly-low projections 26.5% → 25.1%, real pickup above the range top 21.1% → 19.0%, low-side gallons missed 17.3% → 15.9%; 2021–23 the same direction). **Adopted** by Sarge: overflow is the costlier error, and the correction is unbiased, not inflation. Per-year growth overshoots (+4.4%) — rejected | `seasonal_formulas.md`, builder |
| 2026-10-08 | **Growth removed again; frequency override rejected.** Live, Skinny Pancake Quechee projected 151 gal (100%) against ~100: the 12-month growth (1.72) is computed over a window containing last fall's burst, the same burst that makes "last year, same dates" high — one autumn counted twice. A non-overlapping 6-month growth was worse (2.39 for Quechee; −0.9 accuracy 2024–26, +11% bias 2021–23). Seasonal stage back to ½ × 70/30 + ½ × last 3 ÷ index (most accurate in both windows). **Recent-rate override for frequent pickups** (Sarge's idea: median of last 4 gaps ≤ 14/21/30 d → last 3, last 4 or 75/25): worse on the customers it fires for in 2024–26 by 1.4–5.3 points, over-projecting 2–6%, neutral 2021–23. Short gaps mean small pickups dominated by timing noise, and the 50/50's last-6 half already spans only ~3 months for them | `backtest_recent_override.py`, `recent_override.md`, builder | `backtest_replay_newcomers.py`, `replay_newcomers.md` |
| 2026-10-08 | **Projections page formatting.** Five header boxes (total projected oil, route candidates, past 75%, past 50%, seasonally closed / will-call / stale / insufficient); sortable columns, default still the builder's order; projected gallons with the range beside it; days past pickup point negative until reached; Periodicity (0.75 × capacity ÷ gal/day, exported as `periodicity_days`) and Avg Collection over all pickups (`avg_collection_all`) replace Days building; search; 250 rows then Show all | `projections.html`, builder `write_json` |
| 2026-10-09 | **Projections in the nav** as "Projections", second after Dashboard, on the homepage and every detail page | `index.html`, `dashboard-utils.js` |
| 2026-10-09 | **Live test** on the Projections page: every scraped pickup scored against the frozen projection served before it (advanced to the pickup date at the row's rate, range scaled with it); held-out rows logged as not projected. Backfilled from the 19 served versions since 2026-09-21: 169 scored, WAPE 25.5%, bias −6.1%, 52% inside range | `live_test.py`, nightly, `projections.html` |
| 2026-10-09 | Live test reports **net proj − actual** (misses summed so they cancel; a Total row per day) and **% error** per pickup. Inside-range figures dropped at Sarge's request | `live_test.py`, `projections.html` |
| 2026-10-09 | **Dormant-gap restart adopted; consistency gate rejected.** Schaffers projected 17 gal vs 100: a 448-day closure sat inside both 50/50 windows. A gap > 180 d (`STALE_DAYS`) inside a rate window with 3+ pickups since → the new-customer pooled rate from the reopening: confirm −0.13 WAPE (−0.25 to −0.02, customer bootstrap); where it fires (2% of pickups) WAPE 50 → 41, bias −38% → +1%. Sarge's gate (last 3–5 gaps within 60–120 d, interval-rate CV ≤ 0.25/0.4 → their pooled rate): all 18 variants worse on confirm (+0.2 to +1.0), over-projecting where fired. 26 ranked customers move today, several summer-only — closer-registry candidates | `backtest_dormant_restart.py`, `dormant_restart.md`, builder |
| 2026-10-11 | **Off-season calls accrue on open days only.** A semi- or detected closer ranked off-season on a recent call was projected at its stage rate × every day since the clock, closed months included: in weekly replays (2018–26) 88% of the off-season rows it flagged had no pickup within 30 days, against 34% in season. Now it takes the open-season rate × open-season days since the clock (stage *closer off-season*; days to 75% count the closed days first). Flags fall 214 → 59 and the no-pickup share to 75% (confirm 87% → 62%); on the 17 off-season pickups that happened, WAPE 182% → 85%. Partially observed: no pickup does not prove an empty barrel. Part of a wider study (A–K) that found no rate-formula change worth adopting | [`model_research_2026_10/`](model_research_2026_10/model_recommendations.md), `build_projection_table.py` |
| 2026-10-15 | **Projection capped at listed capacity.** Rate × days keeps growing after a container is full (Cafe Hot: 337 gal on a 150 barrel, average pickup 72). Phase 2 backtest, 50/50 scored with today's capacities: 196 of 9,749 pickups projected over capacity, 39,200 gal projected vs 18,947 collected (32 actually exceeded capacity); capped, 27,905. WAPE 32.1% → 30.7%, live test 25.8% → 25.5%. Aggregate bias −3.6% → −5.1% (live −5.3% → −5.6%): the removed overprojection was offsetting underprojection elsewhere, no row gets more under-projected. The range is built on the capped estimate, high end capped. **Asymmetric factor ranges kept**: a symmetric ±60th-pct band (new ±51/37/32%, established ±33%) holds 60% coverage but puts ~25% of pickups above the high end and ~15% below, because misses run high. Ranking and days-past columns stay uncapped (no order change; 22 rows changed today) | builder, `live_test.py`, `projections.html` values |
| 2026-10-15 | **Comeback hold.** A customer back after more than 365 days without a pickup is *insufficient data* until 3 pickups since the return (`COMEBACK_HOLD_DAYS`), only where it would otherwise be ranked — stale and will-call keep their label. Before, the restart could not fire until pickup 3, so pickups 1–2 after a return were projected from rates spread over the dead stretch: 80% WAPE, −77% bias, actual 4–5× projected (2019–26, 132 pickups; South Village Mobile 0.9 gal vs 50). The pre-gap rate beat production in both periods (−24.5 / −15.4 points) but still missed by ~56% and stayed near zero for accounts sparse before the gap; a one-gap rate (hold until 2) won on confirm only (17 pickups) and over-projected on choose. Gaps of 181–365 d (58% WAPE, −49%, mostly seasonal reopenings) keep their projection: no alternative held in both periods. 7 ranked rows move today. `dormant_restart.md` | builder, `projections.html` rows |
| 2026-10-15 | **Mad Moose history restarts at 2026-01-01** (`HISTORY_STARTS`, customer 208). Mad Moose opened 2025-12-26 in the closed Blue Stone, same account (Sarge); the 129-day gap to 2026-02-05 is the changeover. The 50/50 was blending Blue Stone's ~1.5–2 gal/day into Mad Moose's: live test 2026-10-15 projected 63, collected 185. Now *new* on its own pickups: 1.56 → 2.19 gal/day, 61 → 86 gal on today's data | builder |
| 2026-10-15 | **Hot-fall index — not adopted** (research only; scratch script, not committed). Rule: a customer whose Sep–Nov rate beat its own calendar-year rate by > T in each of the 3 prior years gets a light multiplier on fall pickups (T 1.1 / 1.2 / 1.3; ×1.10, half the median excess, full median excess), on the `backtest_dormant_restart` walk, choose 2021–23, confirm 2024–26. Every variant worse on choose (+4 to +48 WAPE points on the qualifiers' fall pickups, which were already +22% biased); best confirm −1.3 points on 61 pickups = −0.02 overall, noise. A hot fall does not predict the next: year-to-year correlation of the fall ratio 0.07 (1,908 pairs); 3 hot falls in a row (T 1.1) in 3.2% of customer-years against ~2.1% by chance. Fourth result the same way: a mild seasonal swing does not repeat reliably; only the strict seasonal stage earns its place. Prompted by Prohibition Pig (160 gal vs 105 on 2026-10-15), which would not qualify: fall ÷ year 1.31, 1.13, 1.23, 1.00, 0.90 for 2021–25 | — |
| 2026-10-18 | **Return stage for seasonal reopenings after 181–365 days** (Sarge's rule, gated to reopenings). Until the dormant restart takes over at 3 pickups since the return, a customer whose gap repeats an earlier year's closure (a gap > 120 d at least 300 d before, midpoint within a month; `repeats_closure`) is a *return*: the 2nd pickup back on its rate at the same time of year (date ± 15 d, 1–3 years back, averaged; `rate_same_time_last_year`), the 3rd on ½ that + ½ the rate from the 1st to the 2nd pickup back. Any other 181–365 d return, or no past year at that date (or zero in every year read), is held as insufficient data. Closers and the seasonal stage unchanged. Prompted by the first build (10-17, the same rule for every return): What Ales You at 133 gal (a fading account, its 2023 rate propping up “same time last year”). Oct-15 replay, eval years, `comeback_level_shift_research/return_guards.md` V2: on reopenings WAPE 60.3% → 39.4% (−20.9, −26.5 to −14.0), bias −57% → −16%, 7 of 8 years (2021 +0.8), dev 2021–23 alone −13.7 (−23.0 to −0.6), 2018–19 −31 and −28. Weekly snapshots in the return window: flagged with no pickup in 30 d 77% → 51%; pickup-weeks flagged 149 → 178 of 1,457. 181 pickups held (99 customers), which the 50/50 had at 57% WAPE / −43%, catching 102 of their 758 pickup-weeks at 78% false. The ungated rule was no better than the 50/50 on non-reopenings (+2.8, bias +9%), and so were the pre-gap rate (+18.8, bias +27%) and a pre-gap blend (+8.7). An open-months calendar for small seasonal accounts (V3/V4) was built and dropped for parsimony: 8 closed-month flags in 8 years, at −2.4 points of accuracy, and a second closed-months definition beside the detector's; such accounts (Sugarbush Resort Golf Course, Enosburgh Falls CC: under the detector's 300 gal/yr floor) belong in `MODEL_OVERRIDES`. The reopening split was suggested by numbers already seen, so 2024–26 is not independent. Range ×0.64–1.99 (dev, 55 pickups: thin). Today: 5 rows *return*, 15 held (What Ales You, Saigon Kitchen, High Thai, both Hannafords, Burger King-Claremont, Tata, …) | builder, `projections.html` rows and notes |
| 2026-10-18 | **Sugarbush Resort Golf Course (1059) and Enosburgh Falls Country Club (517) are true closers, Jun–Oct** (`MODEL_OVERRIDES`, Sarge). Golf courses under the closer detector's 300 gal/yr floor (~150 and ~100 gal/yr), so nothing stopped their projections growing through the winter: Sugarbush was a *return* at 57 gal, which would have climbed until stale in February. Seasons from pickup months (Jun–Oct since 2018/2022; Sugarbush's one November pickup was its first); the builder notes that the index inference reads May–Oct and Apr–Sep, as it does for Okemo-Jackson Gore Inn. Today both rank in season on their open-season rate (Sugarbush 55 gal; Enosburgh 8, from held); from November both are held off-season | `MODEL_OVERRIDES`, `projections.html` rows |
| 2026-10-23 | **Thefts leave their gap out of every rate** (`THEFTS`, keyed by customer id + date found, name checked; Sarge's rule). Drivers record a robbed barrel as an empty (qty 1). The clock already restarted there, but the next pickup's gallons were divided over the whole gap from the pickup before the theft, dragging the rate down for ~6 pickups and a year later the previous-year rate. Now that gap is dropped from last 6/pooled (5 gaps, not reaching further back), previous year, both seasonal halves (theft-gap days out of the window), open-season and return; no stolen gallons are estimated into a rate. The clock restarts at the theft from zero: what the driver enters is what was collected (a 1 = nothing left; x gal = x left and pumped). The stolen estimate (today's rate × days from the last pickup to the theft, capped at capacity, less what was collected that day; an upper bound) is a report-log line only. Planted-theft replay (274 customers, one theft mid-gap in 2024-07..2025-06, next 6 pickups): projected vs collected +10.0% with no theft, +1.8% today, +10.2% with the rule — the rule restores the no-theft model (the harness scores uncapped figures, hence +10%). Farmhouse (325, 2026-10-21, qty 1) what-if, next pickup 226 gal on 11-08: 11.49 → 12.55 gal/day. Today's build byte-identical (no pickup since the theft). Past qty-1s are never labelled automatically: a review list for Jim is drafted, not built | builder, `oil_projection_table.md` Thefts section |
| 2026-10-26 | **Season-end taper: a closer's last open month accrues at ×0.8** (`SEASON_END_TAPER`, Sarge). Prompted by Toziers and Quechee Gorge Snack Bar on 2026-10-26 (projected 180 and 149, collected 40 and 60). Closer pickups replayed on the builder's open-season rate: in confirm (2024–26) 16 of 17 closers were over-projected in the last month (bias +46%). Chosen on 2019, 2021–23 among whole last month × f, days 16–end × f and a ramp to f; whole month ×0.8 won on dev and confirmed: all closer pickups WAPE 36.0 → 34.1 (−1.9, CI −2.7 to −1.2), last-month WAPE 53 → 43 and bias +46% → +30%; overall bias −2% → −5%. Sarge's spillover shape (×0.7 for days 16–end, then 0.7 → 0 over the next month's first 7 days) helped only in confirm (−1.0; dev −0.1, CI crosses 0): pickups just after the season were already over-projected (Mt. Snow lodges ~2× actual), so extra days there hurt. Applies to *closer in season* and *closer off-season* rows; their days to 75% and to full now also count closed months as no oil (in-season rows previously ignored the coming closure). 10 rows change; before their 2026-10-26 pickups Toziers would have read 190 → 152 and Quechee Gorge 160 → 128; the range factors are unchanged | `backtest_season_end_taper.py`, `season_end_taper.md` |
| 2026-10-29 | **Cycle blend adopted; window-trimming rules rejected** (Sarge). Prompted by Gondola's Downtown Morrisville at 127 gal on 2026-10-27: a 215-gal pickup on a 165 barrel in a 9-day gap sat in its 6-gap window. All tested with `build_row` at every pickup 2018–26 (and the research replay), choose 2021–23, confirm 2024–26. **Rejected, all within ±0.2 WAPE points:** trim the highest and lowest gap rate of the last 6 or 7; drop the lowest only (+0.7, bias to +3%: the low gap is usually a long real slow stretch); a spike cap at 2–8× the window's pooled rate (−0.0 to −0.1, the pickups it fires on go to −14 to −27% bias: spikes carry into the next gap); drop the lowest only when under ÷2–÷5 the average and of normal length (neutral to +0.2); each gap's gallons capped at listed capacity (−0.12, but rejected by Sarge: it is still oil collected); slow fillers on a 12-month rate (+0.1, it equals the builder's rate); a start-of-season multiplier for closers (the first in-season pickup is almost never ranked). **The −5% bias is timing:** against the customer's own usual gap, early pickups ran −24%, on time −5%, late +8%, very late +39%, in every speed tercile; fast fillers overall −1%. **Adopted:** `CYCLE_BLEND` 0.5 and `CYCLE_FACTOR` 1.04 — w = 0.5 × min(1, days ÷ usual gap), projected = 1.04 × ((1 − w) × line + w × typical pickup). Dev WAPE 31.8 → 30.2 (−2.1 to −1.2), bias −5.0% → −1.0%; confirm 29.3 → 28.8 (−0.99 to −0.04), −3.2% → −0.2%; 2018–19 33.3 → 30.2, −2.1% → −1.9%. Route-day stops alone (≥ 4 others in the region that day, 79% of pickups): bias −3.5% → +0.3%, so not only call-ins. Without ×1.04 the blend is as accurate but stays ~4% low; a flat ×1.04 alone fixes bias but costs accuracy (confirm +0.2). A full blend from day 0 tested better still but put ~30% of a typical pickup in a just-emptied barrel. Days to 75%, to full and periodicity follow the curve (past the usual gap it grows at half the rate). **Caveat:** only pickups that happened are scored; a snapshot early in a cycle is not — on 2026-10-29 ranked rows read +14% in total over the line (+41% under half their usual gap, +5% near it); every row that changed the due list sat at ≥ 0.73× its gap. The line is logged beside the blend in the live test (`projected_line`), with a side-by-side on the page; revert if after 3–4 weeks the blend's live bias is not better than about −2% or its WAPE is worse. **Also rejected:** starting the lean at half the usual gap (0 before, ramping to 0.5 at the gap) — at ×1.04 it brings the bias back (dev −3.7%, confirm −2.5%, 2018–19 −4.1%) and is less accurate (dev +0.16 to +0.47, 2018–19 +0.30 to +0.73, confirm ±0.1); at ×1.08 (zeroes dev bias) it is less accurate than the blend in all three periods (+0.3 to +0.7). Real pickups under half the usual gap ran −39% on the line, −21% on the blend. **Pre-merge checks:** the blend is more accurate in 8 of 8 years, but the gain shrinks (2018 −3.6, 2021 −3.9, 2024–26 −0.5, −0.7, −0.2). It is better for 264 of 386 customers with 10+ pickups (sign test p ≈ 5e−13) and closer on 54% of untied pickups. The 20 biggest customers barely move (24.5 → 24.2). On the live log (213 pickups 10-05..10-28, rebuilt from the served files) WAPE is 30.6 → 29.2 (−3.5 to +0.4); timing bias early −11% → −1%, late +16% → +3%; but the line's live bias in that window was already +0.0% (blend +0.7%). **Very regular customers** (gap sd/mean < 0.25) gain nothing (25.8 → 25.7) and go to +2.2% bias. The gain is in irregular, fullness-timed accounts (40.6 → 36.5), which fits part of it being when the truck is sent. Merged knowing this; the live check decides. **Pending:** a Mar–Apr ×1.05 (spring dip under the blend in 8 of 8 years, −2 to −15%; chosen on dev, neutral on accuracy, halves the spring bias) as its own PR before March | `backtest_cycle_blend.py`, `cycle_blend.md`, builder, `live_test.py`, `projections.html` |
| 2026-10-29 | **A 0 is written by Jamaal, not a person** (Jim: "Jamaal gives out zeros, I never do"; one appeared when he switched Woodbelly, 1289, inactive → active). It is not an empty check: of 151 zeros, 114 precede the customer's first pickup (109 of them in 2025–26, 69 within 30 days of a 2) and 8 fall on the same day as a pickup. The 2026-10-05 reset evidence was on 1s only; 0 was bundled in untested. **0 dropped from `RESET_QTYS`** (Sarge), on its meaning rather than accuracy: `build_row` at all 21,781 pickups since 2018 changed 25 predictions. On the 13 ranked ones, WAPE 51.7% → 44.8%, bias −43% → +2%, 8 closer / 5 worse (a coin flip at n = 13); on 7 stale ones dropping it overshoots (The Lobby, 810-day gap: 502 vs 50 gal). Today's registry and capacities on every date. No served row changes today (the one 0 after a customer's last pickup is East Burke School, insufficient); a reactivated customer's clock no longer restarts at reactivation | `RESET_QTYS` in `oil_scraper.py` and the builder |
| 2026-11-02 | **Sparsity-weighted lean adopted; held rows get an estimate** (Sarge). Asked for estimates on the ~70 insufficient-data and 34 will-call rows (Jim: many will-calls are not will-calls), with no half-pickup right after a pickup, then a general rule: lean toward the typical pickup by how sparse the data are. `build_row` at every pickup 2018–26 (19,513 ranked / will-call / insufficient, clock 1–180), choose 2021–23, confirm 2024–26 and 2018–19. **Round 1** (`sparse_estimates.md`): ½ line + ½ typical from day 0 won on accuracy but put half a pickup in a just-emptied barrel (rejected by Sarge). **Round 2** (`sparsity_blend.md`): 169 rules (credibility k ÷ (k + gaps) over 1 or 3 years, gap-count and median-gap ramps, floors, linear vs √ ramp, ×1.0/1.04). Chosen: **s = 8 ÷ (8 + gaps in the last year), linear ramp, ×1.04** — ranked rows tie the fixed 0.5 (confirm 28.8 → 28.5, CI −0.46 to −0.10; 2018–19 −0.38 to +0.25; dev −0.22 to +0.14), today's ranked total 15,882 → 15,916. Sarge's premise that frequent customers want s ≈ 0 does not hold: the straight line alone lost 1.4 points for 8+ gaps a year (dev 29.2 vs 27.8, 2018–19 30.7 vs 28.1); k = 8 gives them 0.13–0.4. The √ ramp fit held rows better (will-call bias −6% vs −15%) but added 44% to ranked rows under ¼ of their gap today — rejected for the same reason as round 1. **Live log rebuilt** (373 pickups Sep 21–Oct 30): 27.5% / +0.2% overall; ranked 27.3% vs production 27.3%; the 20 held rows −20%. **Step 2, alternatives** (scratch, not in the repo): a gamma-Poisson rate shrunk to a capacity prior (0.0168 gal/day per gallon of capacity) lost on confirm (+1.3 to +2.6) and preferred no shrinkage (K = 0); gradient boosting (scikit-learn, Poisson loss, 21 as-of features, trained 2021–23) tied on ranked rows (confirm −0.5 to +0.9 vs k8) — the ranked model is at its ceiling. Boosting was 5–12 points better on held rows, but **step 3** found that gain is the call-in: held-row pickups before half their usual gap ran −41% (1 pickup), −62% (2 / comeback), −37% (will-call, 44% of its pickups) and land near the typical pickup; at half a gap or later k8 is about right (−0.5%, +9%, +2%). 156 simple held-row rules (typical as last pickup, mixes, shrunk to a share of capacity; lean 0.75/1; prior gap 44 d / periodicity / typical ÷ rate) all lost out of sample once calibrated. So the estimate is shown with the average pickup beside it ("when they call, expect about this"). Calibration (10 equal groups, confirm): the middle 80% within ±2 gal; the smallest projections run ~30% low (early pickups, the same selection) and the largest ~5% high. Range factors: 20th/80th pct of actual ÷ estimate on 2021–23 (inside on confirm 57–64%). Days to full past the usual gap now grow at (1 − s) of the rate, so sparse customers sit further from full (shown [days], capped at ±90: 24 of 329 rows move > 14 days; top 100 by urgency 97 shared) | `backtest_sparse_estimates.py`, `sparse_estimates.md`, `backtest_sparsity_blend.py`, `sparsity_blend.md`, builder (`SPARSITY_K`, `held_estimate`), `live_test.py`, `projections.html` |
| 2026-11-02 | **Will-call and limited-data estimates become projections** (Sarge and Jim: "as many spots to have projections on assign/my/active route as possible"). "Insufficient data" renamed **limited data** everywhere (the live-test log's frozen rows keep the old name; the page maps it). Their estimate is now their `projected_gal` with % full and days to 75% / full on the same curve: ranked with everyone (the export lists every projected row first, in urgency order), on My Route, Assign, the customer page and the planner as "(~x gal / cap)" with the section in grey, and in route totals; still listed in their own sections. No "est." or other hedge (Sarge). The live test scores them, as their section. **Snapshot vs main (2026-11-02):** ranking 330 rows / 15,543 gal → 409 / 18,356 (79 added: 34 will-call, 45 limited data; 6 in the top 25, 14 in the top 100). The first cut put five one-pickup rows at the top at 100% full; Sarge chose to (a) add overrides — Champlain Valley Fairgrounds, Lot P (1509) event-driven, Barre Country Club-Plainfield (1498) a May–Oct true closer — and give a seasonal closer no estimate while closed (a 1–2 pickup row routes as limited data before its season is checked), and (b) take a comeback's typical pickup from its whole history, not its pickups since the return (West View Meadows 65 → 29 gal). (b) on the 93 comeback pickups in the replay: WAPE 51.0 → 46.7, bias −8.2% → −8.5%; dev 50.0 → 45.8, confirm 54.5 → 52.3, 2018–19 49.4 → 42.9 (thin). Way Out Wax (55/55, 1 pickup, 159 days) and Thingz from Yaad (100/100, 60 days) still top the ranking | builder (`held_estimate`, `MODEL_OVERRIDES`), `live_test.py`, `projections.html`, `ops-common.js`, `route-utils.js`, `ops-customer.html`, `planner.html`, tests |
| 2026-11-18 | **Closer detector leans steady** (Sarge: "more false negatives than false positives like Roadhouse"). Texas Roadhouse (1130), a year-round restaurant, was a detected Jan–Oct closer and projected 0 gal on 2026-11-18, when 70 gal were collected: its Nov–Dec 2025 oil arrived with the 2026-01-06 pickup, after the detector's 1 January cutoff, and Oct 2024–Feb 2025 was one long gap, so the averaged 2-year shape read Nov–Dec as closed. Now (`seasonal_open.closed_months`): a month is closed only if below 0.10 of an average month in **every one** of the last 2 complete years (not on their average), the block must be **3+ months** (was 2), the year of the first pickup is never one of the 2 (its months before the first pickup read as closed), and **the first pickup on or after 1 January counts once the build date reaches it** (it only adds production, so it can only reopen months). Texas Roadhouse also gets a year-round `MODEL_OVERRIDES` entry (#125). Sarge's first idea, every year of the whole history, was rejected on evidence: on 2024–25 it caught 36% of closers vs 52% today (one odd old year cancels a recent closure: Grand Summit open in 2019). Confirm 2024–25 (closer years, at least 2 closed months that year): averaged 2 yr, 2 months 52% caught / 88% right / 6 pickups wrongly held out (2.2% of gal); every year, 2 yr, 3 months **43% / 92% / 4 (1.9%)**; false closers 2 → 1. **Today's build:** Mad Taco-Middlebury 0 → 9.5 gal and Cravens Food Truck 39.5 → 51.5 / Gondola's 58.0 → 60.6 (one complete year each) leave the detector; White Cottage's season shrinks Apr–Oct → Mar–Nov (its reopening oil spreads back into March–April, and Nov 2025 just clears 0.10), so it is in season in November, 20.5 → 71.7 gal. **Registry entries the same day (Sarge, 2026-11-19):** Cravens a Jun–Nov true closer (closed Dec 1 – Jun 1), Gondola's an Apr–Nov semi-closer (the old detector's season), White Cottage an Apr–Nov semi-closer, Mad Taco year-round | `seasonal_open.py`, builder (`detected_closer`), `backtest_seasonal_closed.py`, `seasonal_closed.md` |
| 2026-11-19 | **Long-gap oil guard for the closer detector rejected** (Sarge: does the 2-year rule stop sparse customers looking closed?). The existing guards (300+ gal/yr, 4+ pickups in the 2 years, median gap ≤ 60 days) keep a sparse customer out, but one long gap in a frequent customer blanks every month before the 60-day spread, which reads exactly like a closure. Tested: a month read as closed stays closed only if each long gap blanking it ended with a pickup below F × (open-season rate over gaps ≤ 60 d × gap days), F = 0.25, 0.5, 0.75, 1.0, on the production rule (every one of the last 2 years, 3+ months). **No change at any F** on choose 2022–23 or confirm 2024–25 (same caught, right, false closers, 4 pickups wrongly held out); the guard switched off matched production on every customer-year. Why: real closers' long gaps end at 0.02–0.18 of expected, and Texas Roadhouse's damaging Sep 2024 → Feb 2025 gap at **0.15** (50 gal over 157 days), so the oil cannot tell it from a closure (under the old averaged rule the guard still read it Nov–Dec closed); its Oct 2025 → Jan 2026 gap (0.80) is what the January pickup already fixes. The every-year and 3-month rules are what fixed it. Only Grand Summit Hotel (900) changed today, at F = 0.25 (summer gaps 0.35–0.63 of expected): made an Aug–Apr semi-closer in the registry instead (Sarge) | scratch only (not in the repo); builder (`MODEL_OVERRIDES` 900) |
| 2026-11-20 | **7 is a closing code from 2024-05-01** (Jim confirmed: "7 means last entry / closed"; the Butchery, 255, got 15 + 7 on 2026-11-19). Of 44 7-gallon entries, the 30 since 2024-05-01 were 26 last entries (23 now-inactive accounts, plus The Manor, Mobil Station and Asiana Noodle) and 4 others the same day as or 2 days after a real pickup (Schaffers, Big Spruce, Olsens, Black Radish: seasonal closes). The 14 earlier ones mix real small pickups (Elainchi 6, 7, 5) and possible closings, so they stay gallons. The 30 moved from `oil_collections_raw.csv` to `oil_non_pickups.csv`; not a reset. **Projections** (today's build vs main): 7 rows move, none by more than 1.5 gal (Asiana Noodle 15.4 → 16.9, its clock back at its 11-03 90 gal; Olsens 5.5 → 5.8; Schaffers' restart gap 448 → 450 d; The Manor and Mobil Station back to 1 pickup). **Totals:** all-time −210 gal, 2026 −56 gal, 809 customers (GuiltyPlate 2's only entry was a 7). **Retention:** 5 accounts' last real pickup is years before the closing 7 (Dedalus 2019, Kingdom Grille and Quarry Hill and Als Pizza 2023, Rocket J's 2024), so they now end in that year; churn-high moves ≤ 0.8 points a year, avg churn unchanged | `oil_scraper.py` (`is_non_pickup`), `supabase_sync.py`, `backtest_steady_rate.py`, `validate_data.py`, `ops-common.js` |
| 2026-11-30 | **Closers between seasons get a figure** (Sarge: route-total accuracy; Jim would rather have a light number on every stop than none). Until now a closer held out as a seasonal holdout showed nothing, so its route-day ran short. Two rules (`closer_estimate`, `CLOSER_RANGE_FACTORS`): **closed (H1)**, its own off-season trickle, mean daily production on closed-month days over the last 2 years (60+ such days, else 0) × days since the clock started, within 180 days, a straight line; a ranked closer off-season adds the same trickle for its closed days; **season open, awaiting its first pickup (J4)**, the opening as a pickup, the typical pickup reached over the usual gap, ×1.04. Neither for a row marked closed on the site. `build_row` at every pickup 2018–26, scored on route-days (date × geographic region; every visited stop with a clock ≤ 180 days), before = both rules off (`backtest_closer_estimates.py`, `closer_estimates.md`; 144 of 21,967 pickups change, nothing else). **J4**, 103 pickups / 75 route-days: route-day WAPE 30.6 → 20.6, −10.0 [−15.9, −4.1]; route-day bias −26% → +1%; confirm 2024–26 −10.8 [−20.2, −3.5], 2018–19 −22.5 [−38.9, −3.3], dev 2021–23 −3.8 (CI crosses 0); 24 customers better, 1 worse. Its misses: the first 15 days of a season run ~50% under (opening clean-outs), days 30–60 ~40% over (seasons open on the 1st of the month, so a late opening shows oil early). Rejected: open-season rate × days since opening (+43% over at stops, +14% on route-days) and its cycle blend (+41%). **H1**, 41 pickups / 31 route-days: −4.0 [−7.0, −1.8]; dev −6.6 [−11.2, −3.7], confirm −3.2 [−9.1, +0.02], 2018–19 a tie; closer stops still run ~38% under. Heavier rules (a quarter of the open-season rate × days; half a typical pickup) gained more on dev but ran confirm route-days 10–13% over: lean steady, as the closer detector. Ranges: 20th/80th percentile of actual / estimate on dev, J4 ×0.55–×2.16; H1 ×1.83–×11.83, its low end set to the estimate. On 2026-11-30's data 11 rows change (7 ski areas awaiting their first pickup, e.g. Main Lodge 183 and Cousins 157 at 55 days into an October season; 3 closed; Okemo-Jackson Gore Inn 0 → 71 gal ranked off-season) | `build_projection_table.py`, `backtest_closer_estimates.py`, `about.html`, `projections.html` |
| 2026-12-01 | **One-off: 2026-12-01's pickups scored by the new model, not the served file** (Sarge: "i want the new model applied to today in the live test log"). The file served that morning was 2026-11-30's (×1.04, before #158 / #162 / #165). Instead, the 29 barrels collected on 2026-12-01 (33 pickups, entered from the day's sheet before the scrape) were logged against `oil_projections.json` built with the 2026-12-01 model from data through 2026-11-30 (as_of 2026-12-01, model_version 2026-12-01): a real prediction (it had not seen the day's pickups) that was never served. That file was published the same day, so the "Current model" row starts with them: 1,987 projected vs 1,790 collected (+11.0%; the served file would have been +20.6%), typical miss 23.2%. Rows added, none of the 652 earlier rows changed; the nightly refreshes their actual gallons from the scrape. Not a precedent: every other pickup is scored against the file served before it | `analysis/live_test_log.csv`, `oil_live_test.json`, `oil_projections.json` |
| 2026-12-01 | **Cycle blend kept; the line comparison leaves the site** (Sarge: "want trust in my current model"). The blend-vs-line table is gone from projections.html and its `vs_line` figures from `oil_live_test.json`; `live_test.py` keeps logging `projected_line` and rewrites `analysis/live_vs_line.md` each run (stops and route-days by window, the current model, and by month; committed by the nightly). At the switch, live since 2026-10-29: 260 paired pickups, 36 route-days; stop WAPE blend 31.5% vs line 30.2%, bias +5.9% vs +1.5%, **route-day WAPE 16.8% vs 14.3%** (November's overshoot, before the month factor). The 2026-10-29 choice was on stop WAPE, so it was rerun on route-days (`backtest_line_vs_blend.py`, `line_vs_blend.md`; production replay, 4,330 route-days): **the blend wins** — route-day WAPE 17.06 vs 19.40, −2.34 [−2.63, −2.03]; dev −2.52 [−3.06, −2.02], confirm −1.73 [−2.16, −1.29], 2018–19 −2.79 [−3.69, −1.88]; every year 2018–26 (each CI excludes 0), every month (May's CI crosses 0); route-day bias −2.3% vs −5.5%. Not the factors: against a line given the month factor −2.14, given ×1.04 and the month factor −1.82; the blend without the month factor −1.93. In the live window (29 Oct – 30 Nov) the blend won 7 of 8 past years; 2022 (blend +11.9%) was the exception, as 2026 is live | `live_test.py`, `projections.html`, `nightly-update.yml`, `about.html`, `backtest_line_vs_blend.py` |
| 2026-12-01 | **Live test scores the current model on its own** (Sarge). Predictions are frozen, so after a model change the 7-day / 30-day / all-time rows mix versions for weeks (the 30-day row holds late November's ×1.04 pickups, +16%, until ~Dec 31). The builder exports `MODEL_VERSION` / `MODEL_NOTE` (2026-12-01: closers between seasons, month factor with Dec 0.92 / Jan 0.93, the estimate sort fix; first served by the 2026-12-01 nightly); `live_test.py` logs `model_version` per prediction (blank for the 652 earlier rows, their values untouched) and puts a "Current model" row first, over the pickups whose version matches the served file's. The blend-vs-line table notes that the blend carries the month factor from December and the line does not. Not a model change | `build_projection_table.py`, `live_test.py`, `projections.html`, `tests/projections_test.js` |
| 2026-12-01 | **December 0.92, January 0.93** in place of 0.95 (Sarge, after the case was shown; November stays 0.95). Asked: a factor for every month, without chasing noise, and a deeper winter cut. Production replay with every month's factor fitted on route-day WAPE (scratch study): **a free factor per month chased noise** (leave-one-year-out +0.09 vs the two-season factor; fitted on 2021–23, 2024–26 worse +0.42 [+0.17, +0.63]: its summer factors 1.05–1.07 did not hold); shrunk halfway +0.14; a 2-parameter seasonal curve +0.20. The folds agree only on winter and spring: Dec 0.90–0.94, Jan 0.92–0.93, Nov 0.94–0.98, Mar 1.06–1.08, Apr 1.04–1.06, the rest 0.97–1.03. **Fall-oil correction rejected** (Sarge's leaf-peeping idea: winter rates inflated by Sep–Oct): Nov–Jan pickups whose 6-gap window is over 60% Aug–Oct run +10.5% at ×1.04 against +5.4% under 30%, but discounting by that share (k fitted 0.05), or leaving Aug–Oct gaps out of a winter rate (or half-weighting them) tied or lost on route-days, and leaving them out barely moved winter route bias (+2.0% → +1.5%): the signal is long, sparse gaps, not fall oil. **Dec 0.92 / Jan 0.93** (`backtest_month_factors.py --before 12=0.95,1=0.95`, `month_factors_dec_jan.md`): every leave-one-year-out fit chose Dec 0.90–0.94 (0.92 in 6 of 8) and Jan 0.93 (8 of 9), and route-day WAPE bottoms there over 2018–26. December route-days −0.23 [−0.71, +0.25] (dev +0.16, confirm −0.38, 2018–19 −0.42), bias +4.2% → +1.0% (2024–26 +8.7% → +5.3%), better in 5 of 8 years, its left-out years +0.14 (worse). January −0.20 [−0.49, +0.08] (dev −0.22, confirm −0.10, 2018–19 −0.47), bias +0.6% → −1.5%, better in 7 of 9, left-out years −0.12. The overshoot is broad (Dec+Jan stops at 0.95: established +2.3%, new +4.1%, limited data +8.0%, will-call +8.5%; seasonal-stage and in-season closers already under, −6.0% and −2.9%, go further under); 282 customers better, 186 worse. **Weak on accuracy, no CI excludes 0**; adopted on the consistent direction and the live overshoot (November 2026 +7.2%, its last 14 days +15.9% on ×1.04 files). The whole month factor against ×1.04 is now dev −0.95 [−1.57, −0.34], confirm −1.11 [−1.63, −0.57], 2018–19 −0.89 [−1.67, −0.12] (`month_factors.md`). Today: December projections ×0.957 instead of ×0.988, total −3.1% (19,909 → 19,300 gal), 18 rows move at most 6 places | `build_projection_table.py`, `backtest_month_factors.py`, `about.html` |
| 2026-11-30 | **Month factor: Nov–Jan ×0.95, Mar–Apr ×1.05 on top of ×1.04** (`MONTH_FACTORS`, `cycle_factor(asof)`; Sarge). Prompted by the live test running high (7 days +17.6%, 30 days +4.8%; the line +10.0% / +0.3%). The replay shows it every year: on 2024–26 stop bias by month Dec +14.4%, Nov +4.9%, Jan +5.1%, Mar −12.4%, Apr −5.4%, the rest within ±4.3%; Dec 1–15 was over in 7 of 8 years. ×1.04 itself is unbiased over the year (×1.00 runs ~−4%), so the fix is by month, not a lower factor. By the build day's month, on the blend only (not an Oil Left level or a closed closer's trickle); exported as `cycle_factor`, which the live test now carries per served file. `build_row` at every pickup 2018–26, factor on vs off (`backtest_month_factors.py`, `month_factors.md`; 8,583 of 21,967 pickups move, all in those months), route-days (date × geographic region) in the factor months: dev 2021–23 −0.95 points [−1.45, −0.47], confirm 2024–26 −1.04 [−1.48, −0.59], 2018–19 −0.73 [−1.37, −0.09]; better in 8 of 9 years (2021 +0.27); 359 customers better, 199 worse. Nov–Jan route-day bias +7.3% → +2.0% (confirm), Mar–Apr −8.8% → −4.3%. Chosen on the item-1 scratch study (factor on shown projections); replaced the planned spring-only ×1.05. Today (2026-11-30): every projection ×0.95 (−4.8% total, 20,403 → 19,425 gal); 45 rows change position, by at most 14 | `build_projection_table.py`, `live_test.py`, `backtest_month_factors.py`, `about.html` |
| 2026-11-30 | **An estimate that never reaches 75% or full is not past it** (`curve_estimate`). Its days past 75% / capacity were None, and `sort_key` read None as below every other projection: 30 projected rows on 2026-11-30, up to 61% full (one-pickup rows whose typical pickup is under capacity, and the ski areas awaiting their first pickup), sorted last. Now 0.0; days to 75% / full stay None. Order only; no gallons move. Found when the ×0.988 month factor pushed East West Cafe (99% full) from 5th to 385th | `build_projection_table.py` |
| 2026-11-30 | **Season-open first-pickup cap rejected.** Cousins (Mt. Snow, 903) read 157 against first pickups of a season averaging ~90 (J4 ran 1,403 vs 725 on its 8 seasons; Main Lodge 983 vs 1,180; the other 22 closers −9%). Tested on the production replay against J4, route-days: cap at the customer's own mean first-of-season pickup (2+ seasons) −1.06 [−5.88, +2.83] overall, dev −9.5 (CI crosses 0), **confirm +2.81 [−0.03, +5.42]**, customers 6 better / 6 worse; season-open stop bias −2.9% → −12.3%. Variants (×1.04, median, 3+ seasons, the mean as the ramp's target) all worse on confirm (+1.6 to +2.8). Cousins-specific, not a rule | scratch `cap_test.py`; `about.html` |
| 2026-11-12 | **In-route adjustment rejected** (Sarge: "rising tide lifts all boats" — nudge the rest of a town's or region's stops by how the first ones ran). `build_row` at every pickup 2018–26 (ranked, limited data, will-call; gap 1–180; Perrigo out), grouped by day × town, day × region and day; stops in random order, 40–100 shuffles per day (Jamaal has no stop order), each later stop scaled by (A + K) ÷ (P + K) of the stops before it, capped at capacity; choose 2021–23, confirm 2024–26 and 2018–19, 95% intervals resampling whole days. **The tide is real but small:** when a town's first 3 stops ran < 0.7× / > 1.3×, the rest ran 0.90 / 1.08 (monotone in every grouping and in 2018–20; Stowe Dec–Mar the same, 0.93 / 1.10), about a fifth of the deviation. Correlation of log(actual ÷ projected) between two stops the same day: same town 0.07, same region 0.04, other region 0.02 (a customer's own previous pickup: 0.14). **Per-stop accuracy:** best K = 800–1,600 gal (a +30% start over 3 stops moves the rest ~+5%) gains 0.3–0.5 WAPE points (town, confirm −0.51 to −0.16); K ≤ 200 is worse in every period (+1 to +5). **Remaining-route total:** 13–16% error unadjusted, best −0.3 to −0.5. The model's day-level bias is already within ±1%, so there is little to correct. Not worth numbers that move on drivers mid-route. Site pickups carry `entered_at`, so real stop order exists going forward | scratch only (not in the repo) |
| 2026-12-02 | **Town season from the state's restaurant sales** (Sarge: "think way out of the box" for covariates). Each town's Vermont Meals and Rooms meals receipts, monthly filers, Jan 2019 – Aug 2026 (`town_meals.csv`, 34 of our towns; the state suppresses towns with under 10 restaurants; Essex + Essex Junction as one). `town_season_factor`: (last year's receipts over the gap so far ÷ last year's over the 120 days before it) ^ `TOWN_SEASON_EXPONENT` on the blend, as the month factor. Quick test first (cached replay): log(actual ÷ projected) rises ~0.2 per log unit of the town's sales over the gap against the 120 days before (statewide month removed; same without 2020–21); **year-over-year growth adds nothing** (slope +0.04, CI −0.09 to +0.17), only the shape; last year's shape does as well as the actual receipts. **Production replay** (`backtest_town_meals.py`, `town_meals.md`; 13,667 of 17,533 scored stops move): exponent 0.15 best on dev and confirm; route-day WAPE dev 2021–23 −0.32 [−0.60, −0.08], confirm 2024–26 −0.28 [−0.43, −0.12]; lower every year 2021–26, 2020 +0.18 (COVID; its last year was 2019); December +0.01 (the month factor already does December). Today's build: 266 rows take a factor ≠ 1 (0.87–1.04; Dover, Cambridge, Stowe lowest), projected total 11,187 → 10,837 gal on the rows that move. **Rejected the same day** (scratch, not in the repo): a looser capacity cap for overflow jugs (every setting worse; confirm capacity 15.0 vs ×1.1 15.7, none 18.5); a fixed oil-change weekday (best-weekday count lost to days +2.9 points, the same as a random weekday; the best weekday repeated for 13 of 90 customers, chance); cold weather (NOAA Burlington; no dose-response, a summer slope as large as winter's, no rebound, empty checks flat by temperature); oil left in barrels (consecutive misses correlate +0.13 and compound, ratio 1.21, rather than cancel); a region "running hot or cold" (corr 0.007). Refresh: tax.vermont.gov refuses scripts, so `town_meals.csv` is pulled through a browser once a year (Town Data sheet, Meals column, the 180-day update where published); the factor is 1 once last year's months are missing | `build_projection_table.py`, `town_meals.csv`, `backtest_town_meals.py`, `live_test.py`, `about.html`, `tests/projections_test.js` |
| 2026-12-05 | **Town season removed** (Sarge: "too negligible, external-data reliant, and gratuitous to include"). The whole factor comes out (`town_season_factor`, `town_meals.csv`, `backtest_town_meals.py`, the exported `town_factor`); projections are back to the 2026-12-02 shop-change model. Its gain was −0.28 route-day points on confirm, and the variants tried on 2026-12-02 (by pickup frequency, region, town swing, per customer, institutions exempt, state-relative, state only, 60/240-day windows, clipped, one-sided) none beat it on confirm; per-customer overfit (dev −0.53, confirm −0.18). The one lead, a stronger setting for the southern tourist and ski regions, is not pursued. `live_test.py` still multiplies a served row's `town_factor` when present, so files served 2026-12-03 to 05 are scored as they were shown | `about.html` |
| 2026-12-07 | **Jamaal's 1 is DNC, did not collect** (Jim: empty to ~25% left, or a task job done), shown as "DNC" (`sourceCodeText`, ops-common.js); a 1 entered on the site still means Empty (Sarge: told apart by SOURCE, files vs site entries; site 1s mean Empty now too). **The clock rule is kept** (rejected: changing it). Replay of every pickup 2018-26 with and without the 1-reset (scratch, not in the repo): 1s exist from 2021; 936 of 21,164 scored stops have one since the last pickup, stop bias −15% with the reset, +18% without. Route-days vs today: no reset dev 2021-23 −0.16 [−0.41, +0.07], confirm 2024-26 **+0.22 [+0.02, +0.41]** (worse every year 2024-26); reset + 0.15 × typical pickup left dev −0.11 [−0.20, −0.02], confirm 0.00 [−0.06, +0.07], stop bias −1.5%, customers 148 / 143; fitted 0.30 × typical and 70% of the no-reset move both flat on confirm. Pickups after a 1 run over 1.25× typical 36% vs 26%, but only for gaps under 30 days (44% vs 19%); longer gaps reverse. Not adopted: a 1 only sets the clock until the next pickup, so the effect ends one cycle after the cutover; today 55 rows sit on a 1 (1,246 of 15,487 gal, ~190 gal under). From the cutover, oil left behind is entered as Oil Left (the Add entry help says so). **Cutover:** once site 1s reach `oil_non_pickups.csv`, a file 1 from the cutover day on is a site Empty, not DNC (label) | `ops-common.js`, `ops-customer.html`, `ops-calendar.html`, `projections.html`, `about.html` |
| 2026-12-10 | **Barre Country Club-Plainfield (1498) is no longer a true closer** (Sarge). The 2026-11-02 override (May-Oct, "golf course", the old account 602's 2015-19 seasons) left it with no estimate off-season; the account started 2026-05 with no winter on record, and it pumped 110 of 150 gal on 2026-12-09. Rule from here: a true closer needs closed seasons on the account itself (or its business through customer_eras.csv) and a documented closure, never a business type alone. Only that row changes (limited data, estimate 1.6 gal the day after a pickup) | builder (`MODEL_OVERRIDES`, `MODEL_VERSION`), `about.html` |
| 2026-12-10 | **Will-calls stay projected to 1.5× their usual gap** (Sarge: "will call still gets a basic projection"; 20 of 34 will-calls have usual gaps over 180 days, so the stale cut dropped them as their barrels neared a pickup). `will_call_stale_days`: max(180, min(365, 1.5 × usual gap)); the held estimate runs to the same limit. `backtest_will_call_stale.py` (build_row at every pickup 2018-26, route-days = date × geographic region, paired bootstrap): 1.5× / cap 365 changes 95 pickups (55 customers); route-day WAPE on those days dev 2021-23 17.8 → 12.7 (−5.05 [−8.39, −2.05]), confirm 2024-26 20.5 → 13.0 (−7.52 [−11.68, −4.22]), 2018-19 19.9 → 14.5 (−5.40 [−10.69, −1.41]); 77 route-days better, 18 worse; stop bias −8.6%. 1.0× helped less (−4.08), 2.0× about the same (−5.82) with 28 worse; no cap ≈ the same. Caveats: small sample; scored only on days the pickup happened (a figure on a stop nobody visits is not scored); today's registry (hindsight). Today: 5 rows stale → will-call, +399 gal (Sarkys part 2 ~203/300, The Hatchery ~99/150, Maple Soul, Fox Farm, Essex HS) | builder (`will_call_stale_days`, `held_estimate`, `route`), `about.html`, `backtest_will_call_stale.py` |
| 2026-12-17 | **Suicide 6 + Fox Farm one barrel** (16th `SHARED_CONTAINERS` group; Fox Farm's account says "Shared with Suicide 6 Ski", and 3 of its 5 pickups match Suicide 6's gallons that day). A `MODEL_OVERRIDES` entry is now allowed on a group's LOWEST id, where the row is filed (817's Nov-Apr closer routes the barrel); on any other member it still stops the build. Size unconfirmed (150 vs 50), flagged | builder |

## Known weaknesses of the current model

- **An in-season closer is ranked on a rate that includes its closed months**,
  so it likely understates the in-season rate. A seasonal rate needs its own
  backtest before it replaces 50/50 for them.
- **Seasons are month-level.** A season opens on the 1st of its first month;
  no reopening date is implied.
- **Two Okemo overrides rest on two years of history.**
- **Seasonality scores use the same years they describe** (2023–2025). A
  production classifier would score from history before each prediction.
- **Projected gallons are oil produced, not what the truck will collect.**
- **A dated `--as-of` run leaks later pickups**; it never writes the site file.

---

# Rate study (2026-09-11 to 09-15)

**The question:** before building any accumulation or fullness projection, how
well does a plain gallons-per-day rate predict the size of the next pickup, for
customers we already believe are steady?

Every model predicts the same way —

```
predicted gallons at x = rate × (date(x) − date(x-1))
```

— and they differ only in how the rate is estimated.

## Where it stands (2026-09-11)

**Last 6 pickups** was the first pick —

```
rate = gallons at x-6 … x-1  ÷  days from x-7 to x-1
```

— chosen from a flat field: windows of 3 to 7 pickups all score 22.9–23.0%
WAPE, the previous-year rate ties at 22.8%, and 1 or 2 pickups are worse.

Later rounds, [below](#seasonal-customers-and-the-routing-rule), point to
routing each customer to a rate by its seasonality:

| Customer | Rate | Evidence |
|---|---|---|
| Default | **50/50 last 6 + previous year** | −0.8 points WAPE vs last 6 on the steady 11 (interval −1.3 to −0.3). Beats the seasonal blend on 90 of 103 held-out customers. |
| Repeatable seasonal pattern (repeatability ≥ 0.6) | **seasonal blend** | −13.8 points vs last 6 on 6 seasonal customers. On 7 held-out ones, −1.6 vs 50/50 with an interval of −5.7 to +1.8: inconclusive. |
| Closes for part of the year | **unsolved** | No rate works across a closure (79–185% WAPE). Needs a reopening rule. |

Not yet adopted: the seasonal branch is unproven out of sample, and its
threshold is not settled.

**Customer month and quarter factors were tested on top of this and rejected**
for steady and erratic customers — the baseline already carries their season, so
a factor double-counts it. They remain worth having only inside the seasonal
branch. See [below](#do-customer-month-factors-add-anything-2026-09-15).

## Results

Every eligible pickup from 2023 on, scored by every model — 962 pickups, no
sampling. Full breakdown in [`model_comparison.md`](model_comparison.md).

| Model | Median APE | WAPE | MAPE | MAE (gal) | Bias |
|---|---:|---:|---:|---:|---:|
| last 1 | 20.6% | 29.3% | 37.4% | 32.8 | +3.8% |
| last 2 | 18.0% | 23.5% | 29.9% | 26.3 | +0.9% |
| last 3 | 18.5% | 22.9% | 29.3% | 25.6 | +0.4% |
| last 4 | 18.2% | 22.9% | 29.2% | 25.6 | +0.3% |
| last 5 | 18.0% | 22.9% | 29.1% | 25.6 | +0.2% |
| **last 6** | 17.7% | 22.9% | 29.3% | 25.6 | −0.0% |
| last 7 | 18.0% | 23.0% | 29.4% | 25.7 | −0.1% |
| prev year | 16.7% | 22.8% | 30.1% | 25.5 | −0.1% |

- **WAPE** is total error ÷ total gallons — the steadiest single number here.
- **Median APE** is the typical miss on one pickup.
- **MAPE** is dragged up by a few small pickups, where a 20-gallon miss on a
  15-gallon pickup reads as 133%.

**The noise floor.** A benchmark that is allowed to see pickups *after* the
one being predicted — every pickup within ±45 days, total gallons ÷ total days —
reaches only 16.0% median APE and 21.7% WAPE (on 959 pickups). Even with the
true local rate the error barely moves, so most of what remains comes from the
pickup itself — how full the container happened to be when the truck arrived
— not from how the rate is estimated. A cleverer window will not fix it.

**Averaging rates is the wrong way to combine them.** The same ±45-day window
as a plain mean of each interval's rate scores 24.6% WAPE with +6.0% bias:
back-to-back pickups produce extreme one-interval rates that pull a plain mean
up. Rates here are always total gallons ÷ total days.

## What last 6 gets wrong

- **Seasonal turns.** It trails the season by a few weeks: pooled bias runs
  +13% in May, +14% in November, +15% in December and −10% in July (by-month
  table in `model_comparison.md`). The Stowe customers drive most of it.
- **Long gaps.** When a pickup comes much later than usual the prediction
  scales with the gap but the container does not. The largest misses in every
  report are long-gap pickups.
- **New customers.** It needs 7 prior pickups; a customer with fewer needs a
  fallback.

## Where the previous-year rate differs

- **Better** for Mulligans-Barre (18.4% vs 21.0% WAPE) and Piecasso (22.5% vs
  24.9%), with intervals that exclude zero — Piecasso only just.
- **Leans worse** for Three Penny and Leunigs (about +4 points), with intervals
  that only just include zero.
- **Misses in different months.** September–October bias is about −8% for the
  previous-year rate against +1% for last 6. Because the two go wrong at
  different times, a blend of the two may beat either. Untested.

## Seasonal customers and the routing rule

**Seasonality score** (`seasonality_score.py` → `seasonality_scores.md`). Each
customer's production by month over 2023–25, spreading each pickup's gallons
over the days since the previous pickup:

- **amplitude** — how far a typical month sits from the annual average
- **repeatability** — whether the same months are high every year

Seasonal means amplitude ≥ 0.25 and repeatability ≥ 0.6. Of the 59 customers
averaging 1,000+ gallons a year, 10 are seasonal, 4 erratic (big swings that do
not repeat) and 45 steady. Most of the hand-picked steady 11 score at the very
bottom.

**Four models** (`backtest_seasonal_models.py` → `seasonal_models.md`), WAPE on
every pickup, all four scored on the same pickups:

| Group | last 6 | 50/50 | seasonal blend | ratio |
|---|---:|---:|---:|---:|
| Steady (11 customers) | 22.9% | **22.1%** | 22.2% | 25.7% |
| Seasonal, open all year (6) | 49.7% | 46.5% | **36.0%** | 37.5% |
| Closes seasonally (3) | 185% | 166% | **79%** | 166% |

- **50/50** — the average of last 6 and the previous-year rate.
- **Seasonal blend** — equal weight on the recent rate (the last *n* pickups,
  *n* = pickups in the last 60 days, at most 6, at least 3) and last year's
  rate around the same date (the 3 pickups either side of date − 365). With
  fewer than 3 recent pickups it uses last year's rate alone, which is the
  usual case for customers collected every 3–6 weeks.
- **Ratio** — last 6 scaled by last year's seasonal change. Dropped: dividing
  one noisy rate by another amplifies the noise.

**Out-of-sample test** (`test_routing_rule.py` → `routing_rule_test.md`). The
rule was fixed first, then scored on 117 customers averaging 500+ gallons a
year that played no part in finding it:

| Approach — 110 customers, 4,925 pickups | WAPE | Rule minus this (95% interval) |
|---|---:|---|
| routing rule | 38.1% | — |
| last 6 for everyone | 38.7% | −0.6 (−1.3 to +0.1) |
| 50/50 for everyone | 38.2% | −0.1 (−0.3 to +0.1) |
| seasonal blend for everyone | 44.6% | −6.5 (−10.5 to −3.9) |

- **The 50/50 branch is right.** 90 of 103 customers do better on 50/50 than on
  the blend.
- **The blend branch is unproven.** 7 customers, 4 better on the blend. The
  three most repeatable (0.78–0.88) gain 6–12 points over 50/50; the two just
  over 0.6 lose 6–8. Raising the threshold on this evidence would fit it to the
  holdout, so it stays at 0.6 until more seasonal customers can be tested.
- **So far the rule is roughly 50/50 for everyone.** Only 5% of held-out
  pickups route to the blend.
- **Closers** (7 held out) sit at 66–138% WAPE on every model.
- Holdout WAPE runs higher across the board because these are smaller
  customers.

**Caveat:** a customer's score is computed from the same years its pickups are
scored on. A production version would score from history before each
prediction.

## Do customer month factors add anything? (2026-09-15)

`customer_factors.py` → `customer_cyclicality.md`,
`backtest_customer_factors.py` → `customer_factor_model_test.md`.

**No, not as a blanket adjustment — and the reason is double-counting.** last6
spans a median of 131 days against the 21-day gap it predicts, so it already
carries a third of a year of season; the previous-year rate carries the same
season a year earlier. Multiplying that baseline by a month index applies the
swing twice.

Measured directly: the **residual** factor (actual ÷ baseline prediction, by
customer and month, built only from earlier pickups) has a median of **exactly
1.000** for steady, seasonal and erratic customers. There is no leftover
monthly bias for a factor to correct.

WAPE on 5,492 held-out pickups from 104 open customers, everything
no-lookahead:

| Model | All open | Steady (73) | Seasonal (12) | Erratic (19) | Closers (10) |
|---|---:|---:|---:|---:|---:|
| 50/50 baseline | **37.3%** | **25.1%** | 45.9% | 75.6% | 138.3% |
| season-free level × month index | 40.2% | 32.1% | **31.4%** | 75.4% | **62.7%** |
| baseline × month index (naive) | 40.4% | 30.5% | 38.4% | 77.3% | 112.7% |
| baseline × residual month factor, w=0.5 | 39.4% | 26.1% | 41.4% | 86.3% | 136.5% |
| baseline × residual quarter factor, w=0.25 | 37.2% | 25.1% | 42.6% | 77.0% | 221.3% |

- **Steady and erratic customers:** nothing beats the plain baseline. The best
  model chosen on 2023–24 came back at +0.1 points on 2025–26 — a null.
- **Seasonal customers:** the explicit model wins hugely, −16.9 points on the
  confirm period (interval −22.3 to −12.0). This is the same routing answer as
  the seasonal blend, reached a different way.
- **Closers:** −82.6 points, but still 54% WAPE. Better, not usable.
- **Raw factors overfit as expected:** every shrinkage step from 0.25 to 1.00
  makes the residual models worse (37.2% → 39.5% quarterly, 38.1% → 43.3%
  monthly), and caps only limit the damage rather than producing a win.
- **Quarterly is the safer of the two for open customers** — roughly neutral
  where monthly actively hurts — but neutral is not a reason to add a term, and
  on closers it is the worse of the two by a wide margin (221% against the
  baseline's 138%).

## Scope and data rules

- **11 hand-picked customers**, pinned by `customer_id` in `SAMPLE` at the top of
  `backtest_steady_rate.py`. Chosen because they look steady, so these results
  are a best case, not an estimate for the whole customer base.
- **Test pickups** are 2023-01-01 onward, each with at least 8 prior pickups.
- **Input** is `oil_collections_raw.csv`, which holds only qualifying pickups.
  The script *asserts* that `EMPTY_QTYS` {0,1,2,3} are absent rather than
  re-filtering, and 4-gallon records count as 4.

## Files

| File | What it is |
|---|---|
| `backtest_steady_rate.py` | One model per run. Writes a report and CSVs named for its settings |
| `compare_models.py` | Every model on the same pickups, with a paired bootstrap for last 6 vs previous year. Writes `model_comparison.md` |
| `model_comparison.md` | The side-by-side tables the decision rests on |
| `backtest_steady_rate_*_report.md` | One report per run: method, per-customer table, largest misses |
| `seasonality_score.py` → `seasonality_scores.md` | Seasonality score and class for the 59 customers averaging 1,000+ gallons a year |
| `backtest_seasonal_models.py` → `seasonal_models.md` | Last 6, 50/50, seasonal blend and ratio on the steady, seasonal and closing groups |
| `test_routing_rule.py` → `routing_rule_test.md` | The routing rule scored on 117 held-out customers |
| `customer_factors.py` → `customer_cyclicality.md` | Per-customer monthly/quarterly factors and the screen of who has a repeating pattern |
| `backtest_customer_factors.py` → `customer_factor_model_test.md` | Whether those factors beat the 50/50 baseline — explicit, naive and residual forms |
| `build_fringe_seasonal_candidates.py` → `fringe_seasonal_candidates.md` | Review table of seasonal / closer / call-driven / event / on-demand candidates. Labels are prompts, not classifications |
| `backtest_phase2_rates.py` → `phase2_rate_models.md` | Phase 2: seasonal-open detection from prior years (with a shuffle noise test), Sarge's last-year ±3 wk formula, month-index models, recency gates and EWMA; choose 2023–24, confirm 2025–26 |
| `backtest_replay_newcomers.py` → `replay_newcomers.md` | Phase 3: every newcomer replayed from its first pickup through the insufficient / new / established / seasonal ladder; learning curve, calibrated high-side bands, will-call rule |
| `backtest_recent_override.py` → `recent_override.md` | Recent-rate override for frequently collected customers, and non-overlapping growth (both rejected) |
| `backtest_seasonal_formulas.py` → `seasonal_formulas.md` | Seasonal formulas on a wider sample: strict / wide / all-open groups, blends, and the last-year weight sweep |
| `backtest_dormant_restart.py` → `dormant_restart.md` | Sarge's consistency gate (rejected) and the dormant-gap restart (adopted), customer-level bootstrap |
| `backtest_seasonal_closed.py` → `seasonal_closed.md` | Seasonal-closed detection from prior years (1/2/3 years, thresholds), its safety (pickups that would be held out), and the in-season closer rate |
| `backtest_cycle_blend.py` → `cycle_blend.md` | The cycle blend against the straight line at every pickup, by period, by timing against the usual gap, and route stops vs likely call-ins |
| `backtest_sparse_estimates.py` → `sparse_estimates.md` | Round 1 for will-call / insufficient-data estimates: ladder, 3-year line, flat typical, half-and-half, model-B leans; 1-pickup options (fleet, periodicity) |
| `backtest_sparsity_blend.py` → `sparsity_blend.md` | The sparsity-weighted lean: 169 rules (credibility, gap-count, median-gap; floors; linear vs √; ×1.0/1.04) by period and by data density, with customer-resampled CIs |
| `backtest_season_end_taper.py` → `season_end_taper.md` | The season-end taper: last-month shapes for closers on their open-season rate, chosen on 2019/2021–23, confirmed on 2024–26, plus Sarge's spillover shape |
| `build_projection_table.py` → `oil_projection_table.md`, `../oil_projections.json` | The production projection: 50/50 rate, `MODEL_OVERRIDES`, routing, capped % full. Run nightly |
| `customer_wape.json` | Committed snapshot of per-customer 50/50 WAPE for the confidence bands. Rebuild with `--refresh-wape` after rerunning `test_routing_rule.py` / `backtest_seasonal_models.py` |

The CSVs (per-pickup detail and summaries) are gitignored. Every script is
deterministic, so rerunning regenerates them byte for byte.

## Rerun

Standard library only; run from the repo root.

```
python3 analysis/compare_models.py                                      # the comparison
python3 analysis/backtest_steady_rate.py --window 6 --sample all        # last 6, every pickup
python3 analysis/backtest_steady_rate.py --prev-year --sample all       # previous year
python3 analysis/backtest_steady_rate.py --window 3 --sample 50 --full  # any window, sampled
python3 analysis/backtest_steady_rate.py --around 45 --rate pooled --sample 50   # benchmark
python3 analysis/seasonality_score.py                                   # seasonality scores
python3 analysis/backtest_seasonal_models.py                            # four models by group
python3 analysis/test_routing_rule.py                                   # held-out rule test
python3 analysis/customer_factors.py                                    # per-customer factors
python3 analysis/backtest_customer_factors.py                           # do the factors help?
python3 analysis/backtest_phase2_rates.py                               # phase 2 rate tests (a few minutes)
python3 analysis/backtest_replay_newcomers.py                           # newcomer replay (seconds)
python3 analysis/backtest_seasonal_closed.py                            # closer detector (seconds)
python3 analysis/backtest_seasonal_formulas.py                          # seasonal formulas, wide sample (~1 min)
python3 analysis/backtest_recent_override.py                            # frequency override test (~1 min)
python3 analysis/build_projection_table.py                              # projections (the nightly runs this)
python3 analysis/build_projection_table.py --as-of 2026-06-30           # what-if date; never writes the site file
python3 analysis/build_projection_table.py --refresh-wape               # rebuild customer_wape.json
python3 analysis/build_fringe_seasonal_candidates.py                    # seasonal review table (after the builder)
```

The nightly scrape adds pickups, so figures will drift slightly from those
above on a later rerun.

**Known quirk, benchmark only:** the ±45-day window skips a pickup made the same
day as the one before it, gallons included. One instance in scope (Doc Ponds,
2024-04-19). Left as is, since that window is not a candidate model.
