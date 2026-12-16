# Live test: served blend vs the straight line

Written by `analysis/live_test.py` on every run; not shown on the site (Sarge, 2026-12-01). Blend = the projection the site served (since 2026-10-29); line = the straight line it replaced, carried to the same pickup date. Since 2026-12-01 the blend also carries the month factor (`MONTH_FACTORS`) and the line does not. Route-day = pickup date x geographic region; WAPE and bias as a share of gallons collected (+ = over-projected).

| | Pickups | Route-days | Stop WAPE, blend | Stop WAPE, line | Bias, blend | Bias, line | Route-day WAPE, blend | Route-day WAPE, line |
|---|---|---|---|---|---|---|---|---|
| Current model (2026-12-10) | 53 | 8 | 35.8% | 35.6% | +11.1% | +11.6% | 20.2% | 17.6% |
| Last 7 days | 66 | 11 | 30.5% | 29.5% | +4.6% | +6.7% | 16.7% | 13.8% |
| Last 30 days | 302 | 35 | 29.4% | 28.5% | +8.3% | +6.9% | 14.6% | 11.5% |
| All | 450 | 58 | 29.5% | 29.2% | +5.6% | +3.6% | 14.9% | 12.8% |

By month of pickup:

| | Pickups | Route-days | Stop WAPE, blend | Stop WAPE, line | Bias, blend | Bias, line | Route-day WAPE, blend | Route-day WAPE, line |
|---|---|---|---|---|---|---|---|---|
| 2026-10 | 23 | 5 | 28.5% | 27.3% | -5.4% | -8.7% | 19.6% | 13.5% |
| 2026-11 | 237 | 31 | 31.7% | 30.5% | +7.0% | +2.5% | 16.5% | 14.4% |
| 2026-12 | 190 | 22 | 26.5% | 27.5% | +5.1% | +6.7% | 11.9% | 10.5% |
