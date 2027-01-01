# Live test: served blend vs the straight line

Written by `analysis/live_test.py` on every run; not shown on the site (Sarge, 2026-12-01). Blend = the projection the site served (since 2026-10-29); line = the straight line it replaced, carried to the same pickup date. Since 2026-12-01 the blend also carries the month factor (`MONTH_FACTORS`) and the line does not. Route-day = pickup date x geographic region; WAPE and bias as a share of gallons collected (+ = over-projected).

| | Pickups | Route-days | Stop WAPE, blend | Stop WAPE, line | Bias, blend | Bias, line | Route-day WAPE, blend | Route-day WAPE, line |
|---|---|---|---|---|---|---|---|---|
| Current model (2026-12-17) | 125 | 13 | 29.8% | 30.0% | +7.5% | +6.3% | 15.6% | 13.0% |
| Last 7 days | 59 | 4 | 28.3% | 29.3% | -0.1% | +2.4% | 11.5% | 11.1% |
| Last 30 days | 297 | 36 | 28.6% | 29.3% | +5.1% | +5.6% | 13.4% | 10.8% |
| All | 592 | 75 | 29.7% | 29.5% | +5.8% | +4.0% | 14.8% | 12.6% |

By month of pickup:

| | Pickups | Route-days | Stop WAPE, blend | Stop WAPE, line | Bias, blend | Bias, line | Route-day WAPE, blend | Route-day WAPE, line |
|---|---|---|---|---|---|---|---|---|
| 2026-10 | 23 | 5 | 28.5% | 27.3% | -5.4% | -8.7% | 19.6% | 13.5% |
| 2026-11 | 237 | 31 | 31.7% | 30.5% | +7.0% | +2.5% | 16.5% | 14.4% |
| 2026-12 | 332 | 39 | 28.0% | 28.9% | +5.6% | +6.3% | 13.0% | 11.0% |
