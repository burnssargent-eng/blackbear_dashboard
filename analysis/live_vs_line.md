# Live test: served blend vs the straight line

Written by `analysis/live_test.py` on every run; not shown on the site (Sarge, 2026-12-01). Blend = the projection the site served (since 2026-10-29); line = the straight line it replaced, carried to the same pickup date. Since 2026-12-01 the blend also carries the month factor (`MONTH_FACTORS`) and the line does not. Route-day = pickup date x geographic region; WAPE and bias as a share of gallons collected (+ = over-projected).

| | Pickups | Route-days | Stop WAPE, blend | Stop WAPE, line | Bias, blend | Bias, line | Route-day WAPE, blend | Route-day WAPE, line |
|---|---|---|---|---|---|---|---|---|
| Current model (2026-12-17) | 27 | 3 | 19.4% | 21.2% | +6.3% | +8.1% | 6.3% | 8.1% |
| Last 7 days | 81 | 11 | 26.9% | 28.9% | +8.0% | +10.5% | 13.9% | 14.2% |
| Last 30 days | 318 | 39 | 28.5% | 28.2% | +8.2% | +7.9% | 13.9% | 11.7% |
| All | 494 | 65 | 29.0% | 28.9% | +5.6% | +4.0% | 14.2% | 12.5% |

By month of pickup:

| | Pickups | Route-days | Stop WAPE, blend | Stop WAPE, line | Bias, blend | Bias, line | Route-day WAPE, blend | Route-day WAPE, line |
|---|---|---|---|---|---|---|---|---|
| 2026-10 | 23 | 5 | 28.5% | 27.3% | -5.4% | -8.7% | 19.6% | 13.5% |
| 2026-11 | 237 | 31 | 31.7% | 30.5% | +7.0% | +2.5% | 16.5% | 14.4% |
| 2026-12 | 234 | 29 | 25.8% | 27.2% | +5.2% | +7.1% | 10.9% | 10.2% |
