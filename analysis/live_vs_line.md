# Live test: served blend vs the straight line

Written by `analysis/live_test.py` on every run; not shown on the site (Sarge, 2026-12-01). Blend = the projection the site served (since 2026-10-29); line = the straight line it replaced, carried to the same pickup date. Since 2026-12-01 the blend also carries the month factor (`MONTH_FACTORS`) and the line does not. Route-day = pickup date x geographic region; WAPE and bias as a share of gallons collected (+ = over-projected).

| | Pickups | Route-days | Stop WAPE, blend | Stop WAPE, line | Bias, blend | Bias, line | Route-day WAPE, blend | Route-day WAPE, line |
|---|---|---|---|---|---|---|---|---|
| Current model (2026-12-05) | 23 | 5 | 25.1% | 22.2% | +0.0% | +2.2% | 14.6% | 10.4% |
| Last 7 days | 64 | 8 | 23.7% | 24.5% | +5.3% | +6.2% | 10.9% | 9.2% |
| Last 30 days | 282 | 36 | 30.0% | 28.7% | +9.9% | +7.4% | 16.0% | 12.9% |
| All | 397 | 50 | 28.9% | 28.5% | +5.1% | +2.8% | 14.3% | 12.4% |

By month of pickup:

| | Pickups | Route-days | Stop WAPE, blend | Stop WAPE, line | Bias, blend | Bias, line | Route-day WAPE, blend | Route-day WAPE, line |
|---|---|---|---|---|---|---|---|---|
| 2026-10 | 23 | 5 | 28.5% | 27.3% | -5.4% | -8.7% | 19.6% | 13.5% |
| 2026-11 | 237 | 31 | 31.7% | 30.5% | +7.0% | +2.5% | 16.5% | 14.4% |
| 2026-12 | 137 | 14 | 23.7% | 25.1% | +3.3% | +5.3% | 9.4% | 8.3% |
