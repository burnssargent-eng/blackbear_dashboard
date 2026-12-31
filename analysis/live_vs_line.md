# Live test: served blend vs the straight line

Written by `analysis/live_test.py` on every run; not shown on the site (Sarge, 2026-12-01). Blend = the projection the site served (since 2026-10-29); line = the straight line it replaced, carried to the same pickup date. Since 2026-12-01 the blend also carries the month factor (`MONTH_FACTORS`) and the line does not. Route-day = pickup date x geographic region; WAPE and bias as a share of gallons collected (+ = over-projected).

| | Pickups | Route-days | Stop WAPE, blend | Stop WAPE, line | Bias, blend | Bias, line | Route-day WAPE, blend | Route-day WAPE, line |
|---|---|---|---|---|---|---|---|---|
| Current model (2026-12-17) | 119 | 12 | 30.6% | 30.7% | +9.3% | +7.4% | 15.6% | 13.5% |
| Last 7 days | 53 | 3 | 29.7% | 30.7% | +2.7% | +4.1% | 10.7% | 11.9% |
| Last 30 days | 326 | 38 | 28.2% | 29.1% | +6.2% | +6.7% | 13.0% | 11.1% |
| All | 586 | 74 | 29.8% | 29.7% | +6.1% | +4.2% | 14.8% | 12.7% |

By month of pickup:

| | Pickups | Route-days | Stop WAPE, blend | Stop WAPE, line | Bias, blend | Bias, line | Route-day WAPE, blend | Route-day WAPE, line |
|---|---|---|---|---|---|---|---|---|
| 2026-10 | 23 | 5 | 28.5% | 27.3% | -5.4% | -8.7% | 19.6% | 13.5% |
| 2026-11 | 237 | 31 | 31.7% | 30.5% | +7.0% | +2.5% | 16.5% | 14.4% |
| 2026-12 | 326 | 38 | 28.2% | 29.1% | +6.2% | +6.7% | 13.0% | 11.1% |
