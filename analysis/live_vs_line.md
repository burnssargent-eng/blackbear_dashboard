# Live test: served blend vs the straight line

Written by `analysis/live_test.py` on every run; not shown on the site (Sarge, 2026-12-01). Blend = the projection the site served (since 2026-10-29); line = the straight line it replaced, carried to the same pickup date. Since 2026-12-01 the blend also carries the month factor (`MONTH_FACTORS`) and the line does not. Route-day = pickup date x geographic region; WAPE and bias as a share of gallons collected (+ = over-projected).

| | Pickups | Route-days | Stop WAPE, blend | Stop WAPE, line | Bias, blend | Bias, line | Route-day WAPE, blend | Route-day WAPE, line |
|---|---|---|---|---|---|---|---|---|
| Current model (2026-12-10) | 16 | 4 | 42.1% | 39.6% | +10.3% | +7.6% | 10.3% | 9.1% |
| Last 7 days | 67 | 11 | 27.3% | 27.4% | +4.9% | +5.4% | 10.5% | 8.6% |
| Last 30 days | 285 | 38 | 30.6% | 29.4% | +9.4% | +7.3% | 15.4% | 12.9% |
| All | 413 | 54 | 29.3% | 28.9% | +5.3% | +2.9% | 14.2% | 12.3% |

By month of pickup:

| | Pickups | Route-days | Stop WAPE, blend | Stop WAPE, line | Bias, blend | Bias, line | Route-day WAPE, blend | Route-day WAPE, line |
|---|---|---|---|---|---|---|---|---|
| 2026-10 | 23 | 5 | 28.5% | 27.3% | -5.4% | -8.7% | 19.6% | 13.5% |
| 2026-11 | 237 | 31 | 31.7% | 30.5% | +7.0% | +2.5% | 16.5% | 14.4% |
| 2026-12 | 153 | 18 | 25.3% | 26.4% | +4.0% | +5.5% | 9.5% | 8.4% |
