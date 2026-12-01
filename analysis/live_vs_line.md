# Live test: served blend vs the straight line

Written by `analysis/live_test.py` on every run; not shown on the site (Sarge, 2026-12-01). Blend = the projection the site served (since 2026-10-29); line = the straight line it replaced, carried to the same pickup date. Since 2026-12-01 the blend also carries the month factor (`MONTH_FACTORS`) and the line does not. Route-day = pickup date x geographic region; WAPE and bias as a share of gallons collected (+ = over-projected).

| | Pickups | Route-days | Stop WAPE, blend | Stop WAPE, line | Bias, blend | Bias, line | Route-day WAPE, blend | Route-day WAPE, line |
|---|---|---|---|---|---|---|---|---|
| Current model (2026-12-01) | 29 | 3 | 23.2% | 27.5% | +11.0% | +14.4% | 12.0% | 15.3% |
| Last 7 days | 44 | 7 | 33.4% | 33.8% | +17.7% | +18.3% | 22.8% | 22.9% |
| Last 30 days | 266 | 34 | 30.9% | 30.2% | +7.4% | +3.6% | 16.1% | 14.5% |
| All | 289 | 39 | 30.7% | 30.0% | +6.4% | +2.7% | 16.3% | 14.4% |

By month of pickup:

| | Pickups | Route-days | Stop WAPE, blend | Stop WAPE, line | Bias, blend | Bias, line | Route-day WAPE, blend | Route-day WAPE, line |
|---|---|---|---|---|---|---|---|---|
| 2026-10 | 23 | 5 | 28.5% | 27.3% | -5.4% | -8.7% | 19.6% | 13.5% |
| 2026-11 | 237 | 31 | 31.7% | 30.5% | +7.0% | +2.5% | 16.5% | 14.4% |
| 2026-12 | 29 | 3 | 23.2% | 27.5% | +11.0% | +14.4% | 12.0% | 15.3% |
