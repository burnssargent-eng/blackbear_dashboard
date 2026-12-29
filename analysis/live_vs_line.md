# Live test: served blend vs the straight line

Written by `analysis/live_test.py` on every run; not shown on the site (Sarge, 2026-12-01). Blend = the projection the site served (since 2026-10-29); line = the straight line it replaced, carried to the same pickup date. Since 2026-12-01 the blend also carries the month factor (`MONTH_FACTORS`) and the line does not. Route-day = pickup date x geographic region; WAPE and bias as a share of gallons collected (+ = over-projected).

| | Pickups | Route-days | Stop WAPE, blend | Stop WAPE, line | Bias, blend | Bias, line | Route-day WAPE, blend | Route-day WAPE, line |
|---|---|---|---|---|---|---|---|---|
| Current model (2026-12-17) | 82 | 10 | 28.1% | 27.9% | +8.7% | +5.3% | 17.4% | 13.7% |
| Last 7 days | 32 | 4 | 28.2% | 28.6% | +9.0% | +0.1% | 21.7% | 13.8% |
| Last 30 days | 302 | 38 | 28.3% | 29.0% | +7.6% | +7.6% | 14.5% | 12.7% |
| All | 549 | 72 | 29.3% | 29.1% | +6.0% | +3.9% | 15.0% | 12.9% |

By month of pickup:

| | Pickups | Route-days | Stop WAPE, blend | Stop WAPE, line | Bias, blend | Bias, line | Route-day WAPE, blend | Route-day WAPE, line |
|---|---|---|---|---|---|---|---|---|
| 2026-10 | 23 | 5 | 28.5% | 27.3% | -5.4% | -8.7% | 19.6% | 13.5% |
| 2026-11 | 237 | 31 | 31.7% | 30.5% | +7.0% | +2.5% | 16.5% | 14.4% |
| 2026-12 | 289 | 36 | 27.1% | 28.0% | +6.1% | +6.5% | 13.2% | 11.4% |
