# Live test: served blend vs the straight line

Written by `analysis/live_test.py` on every run; not shown on the site (Sarge, 2026-12-01). Blend = the projection the site served (since 2026-10-29); line = the straight line it replaced, carried to the same pickup date. Since 2026-12-01 the blend also carries the month factor (`MONTH_FACTORS`) and the line does not. Route-day = pickup date x geographic region; WAPE and bias as a share of gallons collected (+ = over-projected).

| | Pickups | Route-days | Stop WAPE, blend | Stop WAPE, line | Bias, blend | Bias, line | Route-day WAPE, blend | Route-day WAPE, line |
|---|---|---|---|---|---|---|---|---|
| Current model (2026-12-02) | 63 | 5 | 22.9% | 23.0% | -1.3% | +1.1% | 6.9% | 4.7% |
| Last 7 days | 111 | 10 | 26.7% | 27.2% | +6.8% | +8.3% | 12.0% | 11.3% |
| Last 30 days | 280 | 33 | 31.8% | 30.2% | +8.0% | +5.0% | 15.9% | 13.1% |
| All | 358 | 44 | 29.4% | 28.7% | +5.1% | +2.4% | 14.6% | 12.6% |

By month of pickup:

| | Pickups | Route-days | Stop WAPE, blend | Stop WAPE, line | Bias, blend | Bias, line | Route-day WAPE, blend | Route-day WAPE, line |
|---|---|---|---|---|---|---|---|---|
| 2026-10 | 23 | 5 | 28.5% | 27.3% | -5.4% | -8.7% | 19.6% | 13.5% |
| 2026-11 | 237 | 31 | 31.7% | 30.5% | +7.0% | +2.5% | 16.5% | 14.4% |
| 2026-12 | 98 | 8 | 22.9% | 24.0% | +2.5% | +5.1% | 7.9% | 7.5% |
