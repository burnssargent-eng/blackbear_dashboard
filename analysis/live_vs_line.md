# Live test: served blend vs the straight line

Written by `analysis/live_test.py` on every run; not shown on the site (Sarge, 2026-12-01). Blend = the projection the site served (since 2026-10-29); line = the straight line it replaced, carried to the same pickup date. Since 2026-12-01 the blend also carries the month factor (`MONTH_FACTORS`) and the line does not. Route-day = pickup date x geographic region; WAPE and bias as a share of gallons collected (+ = over-projected).

| | Pickups | Route-days | Stop WAPE, blend | Stop WAPE, line | Bias, blend | Bias, line | Route-day WAPE, blend | Route-day WAPE, line |
|---|---|---|---|---|---|---|---|---|
| Current model (2026-12-10) | 70 | 12 | 34.1% | 35.1% | +9.4% | +10.9% | 16.6% | 15.8% |
| Last 7 days | 70 | 12 | 34.1% | 35.1% | +9.4% | +10.9% | 16.6% | 15.8% |
| Last 30 days | 302 | 38 | 29.8% | 29.2% | +8.3% | +7.6% | 14.8% | 12.1% |
| All | 467 | 62 | 29.5% | 29.3% | +5.6% | +3.7% | 14.6% | 12.8% |

By month of pickup:

| | Pickups | Route-days | Stop WAPE, blend | Stop WAPE, line | Bias, blend | Bias, line | Route-day WAPE, blend | Route-day WAPE, line |
|---|---|---|---|---|---|---|---|---|
| 2026-10 | 23 | 5 | 28.5% | 27.3% | -5.4% | -8.7% | 19.6% | 13.5% |
| 2026-11 | 237 | 31 | 31.7% | 30.5% | +7.0% | +2.5% | 16.5% | 14.4% |
| 2026-12 | 207 | 26 | 26.7% | 28.0% | +5.1% | +6.9% | 11.5% | 10.5% |
