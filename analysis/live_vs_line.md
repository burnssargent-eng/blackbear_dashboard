# Live test: served blend vs the straight line

Written by `analysis/live_test.py` on every run; not shown on the site (Sarge, 2026-12-01). Blend = the projection the site served (since 2026-10-29); line = the straight line it replaced, carried to the same pickup date. Since 2026-12-01 the blend also carries the month factor (`MONTH_FACTORS`) and the line does not. Route-day = pickup date x geographic region; WAPE and bias as a share of gallons collected (+ = over-projected).

| | Pickups | Route-days | Stop WAPE, blend | Stop WAPE, line | Bias, blend | Bias, line | Route-day WAPE, blend | Route-day WAPE, line |
|---|---|---|---|---|---|---|---|---|
| Current model (2026-12-02) | 79 | 6 | 23.5% | 25.6% | +1.8% | +3.3% | 7.6% | 6.0% |
| Last 7 days | 127 | 11 | 26.5% | 28.2% | +7.5% | +8.6% | 11.7% | 11.1% |
| Last 30 days | 296 | 34 | 31.3% | 30.5% | +8.2% | +5.3% | 15.5% | 12.9% |
| All | 374 | 45 | 29.2% | 28.9% | +5.4% | +2.8% | 14.3% | 12.5% |

By month of pickup:

| | Pickups | Route-days | Stop WAPE, blend | Stop WAPE, line | Bias, blend | Bias, line | Route-day WAPE, blend | Route-day WAPE, line |
|---|---|---|---|---|---|---|---|---|
| 2026-10 | 23 | 5 | 28.5% | 27.3% | -5.4% | -8.7% | 19.6% | 13.5% |
| 2026-11 | 237 | 31 | 31.7% | 30.5% | +7.0% | +2.5% | 16.5% | 14.4% |
| 2026-12 | 114 | 9 | 23.4% | 25.7% | +4.1% | +6.0% | 8.2% | 7.9% |
