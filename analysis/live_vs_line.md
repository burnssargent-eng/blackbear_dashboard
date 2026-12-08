# Live test: served blend vs the straight line

Written by `analysis/live_test.py` on every run; not shown on the site (Sarge, 2026-12-01). Blend = the projection the site served (since 2026-10-29); line = the straight line it replaced, carried to the same pickup date. Since 2026-12-01 the blend also carries the month factor (`MONTH_FACTORS`) and the line does not. Route-day = pickup date x geographic region; WAPE and bias as a share of gallons collected (+ = over-projected).

| | Pickups | Route-days | Stop WAPE, blend | Stop WAPE, line | Bias, blend | Bias, line | Route-day WAPE, blend | Route-day WAPE, line |
|---|---|---|---|---|---|---|---|---|
| Current model (2026-12-05) | 10 | 2 | 45.8% | 43.0% | +34.0% | +23.4% | 34.0% | 26.7% |
| Last 7 days | 89 | 8 | 24.9% | 26.6% | +3.8% | +4.5% | 9.2% | 7.2% |
| Last 30 days | 269 | 33 | 30.8% | 29.6% | +11.3% | +8.2% | 16.5% | 13.5% |
| All | 384 | 47 | 29.4% | 29.1% | +5.8% | +3.1% | 14.6% | 12.7% |

By month of pickup:

| | Pickups | Route-days | Stop WAPE, blend | Stop WAPE, line | Bias, blend | Bias, line | Route-day WAPE, blend | Route-day WAPE, line |
|---|---|---|---|---|---|---|---|---|
| 2026-10 | 23 | 5 | 28.5% | 27.3% | -5.4% | -8.7% | 19.6% | 13.5% |
| 2026-11 | 237 | 31 | 31.7% | 30.5% | +7.0% | +2.5% | 16.5% | 14.4% |
| 2026-12 | 124 | 11 | 24.4% | 26.5% | +5.4% | +6.8% | 9.4% | 8.7% |
