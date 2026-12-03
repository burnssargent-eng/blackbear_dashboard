# Live test: served blend vs the straight line

Written by `analysis/live_test.py` on every run; not shown on the site (Sarge, 2026-12-01). Blend = the projection the site served (since 2026-10-29); line = the straight line it replaced, carried to the same pickup date. Since 2026-12-01 the blend also carries the month factor (`MONTH_FACTORS`) and the line does not. Route-day = pickup date x geographic region; WAPE and bias as a share of gallons collected (+ = over-projected).

| | Pickups | Route-days | Stop WAPE, blend | Stop WAPE, line | Bias, blend | Bias, line | Route-day WAPE, blend | Route-day WAPE, line |
|---|---|---|---|---|---|---|---|---|
| Current model (2026-12-02) | 38 | 3 | 24.9% | 27.0% | -3.4% | -0.3% | 4.1% | 1.4% |
| Last 7 days | 86 | 8 | 28.8% | 30.3% | +8.3% | +9.8% | 12.3% | 11.8% |
| Last 30 days | 297 | 36 | 30.0% | 29.5% | +5.6% | +2.6% | 14.4% | 12.6% |
| All | 333 | 42 | 30.0% | 29.5% | +5.3% | +2.4% | 14.8% | 12.9% |

By month of pickup:

| | Pickups | Route-days | Stop WAPE, blend | Stop WAPE, line | Bias, blend | Bias, line | Route-day WAPE, blend | Route-day WAPE, line |
|---|---|---|---|---|---|---|---|---|
| 2026-10 | 23 | 5 | 28.5% | 27.3% | -5.4% | -8.7% | 19.6% | 13.5% |
| 2026-11 | 237 | 31 | 31.7% | 30.5% | +7.0% | +2.5% | 16.5% | 14.4% |
| 2026-12 | 73 | 6 | 24.0% | 26.6% | +2.8% | +5.8% | 6.8% | 6.7% |
