# Live test: served blend vs the straight line

Written by `analysis/live_test.py` on every run; not shown on the site (Sarge, 2026-12-01). Blend = the projection the site served (since 2026-10-29); line = the straight line it replaced, carried to the same pickup date. Since 2026-12-01 the blend also carries the month factor (`MONTH_FACTORS`) and the line does not. Route-day = pickup date x geographic region; WAPE and bias as a share of gallons collected (+ = over-projected).

| | Pickups | Route-days | Stop WAPE, blend | Stop WAPE, line | Bias, blend | Bias, line | Route-day WAPE, blend | Route-day WAPE, line |
|---|---|---|---|---|---|---|---|---|
| Current model (2026-12-01) | 35 | 3 | 23.0% | 26.0% | +10.0% | +12.9% | 10.0% | 12.9% |
| Last 7 days | 50 | 7 | 32.3% | 32.2% | +16.4% | +16.9% | 20.4% | 20.5% |
| Last 30 days | 272 | 34 | 30.8% | 30.0% | +7.3% | +3.6% | 15.8% | 14.3% |
| All | 295 | 39 | 30.6% | 29.8% | +6.3% | +2.7% | 16.1% | 14.2% |

By month of pickup:

| | Pickups | Route-days | Stop WAPE, blend | Stop WAPE, line | Bias, blend | Bias, line | Route-day WAPE, blend | Route-day WAPE, line |
|---|---|---|---|---|---|---|---|---|
| 2026-10 | 23 | 5 | 28.5% | 27.3% | -5.4% | -8.7% | 19.6% | 13.5% |
| 2026-11 | 237 | 31 | 31.7% | 30.5% | +7.0% | +2.5% | 16.5% | 14.4% |
| 2026-12 | 35 | 3 | 23.0% | 26.0% | +10.0% | +12.9% | 10.0% | 12.9% |
