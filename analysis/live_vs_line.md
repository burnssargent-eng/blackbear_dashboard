# Live test: served blend vs the straight line

Written by `analysis/live_test.py` on every run; not shown on the site (Sarge, 2026-12-01). Blend = the projection the site served (since 2026-10-29); line = the straight line it replaced, carried to the same pickup date. Since 2026-12-01 the blend also carries the month factor (`MONTH_FACTORS`) and the line does not. Route-day = pickup date x geographic region; WAPE and bias as a share of gallons collected (+ = over-projected).

| | Pickups | Route-days | Stop WAPE, blend | Stop WAPE, line | Bias, blend | Bias, line | Route-day WAPE, blend | Route-day WAPE, line |
|---|---|---|---|---|---|---|---|---|
| Current model (2026-12-10) | 35 | 7 | 41.0% | 39.5% | +7.9% | +10.0% | 22.5% | 19.5% |
| Last 7 days | 58 | 12 | 33.2% | 31.0% | +4.0% | +6.2% | 18.6% | 15.1% |
| Last 30 days | 284 | 34 | 29.5% | 28.5% | +7.8% | +6.4% | 14.5% | 11.3% |
| All | 432 | 57 | 29.6% | 29.2% | +5.3% | +3.2% | 14.8% | 12.8% |

By month of pickup:

| | Pickups | Route-days | Stop WAPE, blend | Stop WAPE, line | Bias, blend | Bias, line | Route-day WAPE, blend | Route-day WAPE, line |
|---|---|---|---|---|---|---|---|---|
| 2026-10 | 23 | 5 | 28.5% | 27.3% | -5.4% | -8.7% | 19.6% | 13.5% |
| 2026-11 | 237 | 31 | 31.7% | 30.5% | +7.0% | +2.5% | 16.5% | 14.4% |
| 2026-12 | 172 | 21 | 26.4% | 27.3% | +4.1% | +6.0% | 11.4% | 10.1% |
