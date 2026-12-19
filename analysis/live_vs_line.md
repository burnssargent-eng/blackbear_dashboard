# Live test: served blend vs the straight line

Written by `analysis/live_test.py` on every run; not shown on the site (Sarge, 2026-12-01). Blend = the projection the site served (since 2026-10-29); line = the straight line it replaced, carried to the same pickup date. Since 2026-12-01 the blend also carries the month factor (`MONTH_FACTORS`) and the line does not. Route-day = pickup date x geographic region; WAPE and bias as a share of gallons collected (+ = over-projected).

| | Pickups | Route-days | Stop WAPE, blend | Stop WAPE, line | Bias, blend | Bias, line | Route-day WAPE, blend | Route-day WAPE, line |
|---|---|---|---|---|---|---|---|---|
| Current model (2026-12-17) | 50 | 6 | 28.1% | 27.5% | +8.6% | +8.6% | 14.7% | 13.7% |
| Last 7 days | 104 | 14 | 29.7% | 30.4% | +8.8% | +10.2% | 16.6% | 15.7% |
| Last 30 days | 327 | 39 | 29.0% | 28.6% | +8.7% | +8.5% | 14.3% | 12.1% |
| All | 517 | 68 | 29.4% | 29.1% | +5.9% | +4.2% | 14.6% | 12.9% |

By month of pickup:

| | Pickups | Route-days | Stop WAPE, blend | Stop WAPE, line | Bias, blend | Bias, line | Route-day WAPE, blend | Route-day WAPE, line |
|---|---|---|---|---|---|---|---|---|
| 2026-10 | 23 | 5 | 28.5% | 27.3% | -5.4% | -8.7% | 19.6% | 13.5% |
| 2026-11 | 237 | 31 | 31.7% | 30.5% | +7.0% | +2.5% | 16.5% | 14.4% |
| 2026-12 | 257 | 32 | 27.0% | 27.9% | +5.8% | +7.3% | 12.1% | 11.1% |
