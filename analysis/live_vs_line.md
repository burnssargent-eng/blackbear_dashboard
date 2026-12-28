# Live test: served blend vs the straight line

Written by `analysis/live_test.py` on every run; not shown on the site (Sarge, 2026-12-01). Blend = the projection the site served (since 2026-10-29); line = the straight line it replaced, carried to the same pickup date. Since 2026-12-01 the blend also carries the month factor (`MONTH_FACTORS`) and the line does not. Route-day = pickup date x geographic region; WAPE and bias as a share of gallons collected (+ = over-projected).

| | Pickups | Route-days | Stop WAPE, blend | Stop WAPE, line | Bias, blend | Bias, line | Route-day WAPE, blend | Route-day WAPE, line |
|---|---|---|---|---|---|---|---|---|
| Current model (2026-12-17) | 66 | 9 | 31.3% | 30.7% | +14.7% | +10.1% | 19.6% | 14.8% |
| Last 7 days | 83 | 13 | 30.9% | 31.4% | +12.6% | +9.9% | 16.9% | 14.0% |
| Last 30 days | 303 | 40 | 28.9% | 28.8% | +8.7% | +8.3% | 14.7% | 12.4% |
| All | 533 | 71 | 29.7% | 29.5% | +6.6% | +4.4% | 15.1% | 13.0% |

By month of pickup:

| | Pickups | Route-days | Stop WAPE, blend | Stop WAPE, line | Bias, blend | Bias, line | Route-day WAPE, blend | Route-day WAPE, line |
|---|---|---|---|---|---|---|---|---|
| 2026-10 | 23 | 5 | 28.5% | 27.3% | -5.4% | -8.7% | 19.6% | 13.5% |
| 2026-11 | 237 | 31 | 31.7% | 30.5% | +7.0% | +2.5% | 16.5% | 14.4% |
| 2026-12 | 273 | 35 | 27.8% | 28.6% | +7.3% | +7.7% | 13.4% | 11.5% |
