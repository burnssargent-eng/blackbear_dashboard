# Black Bear checks for Sarge's 8 AM brief (ET)

Read-only. A scheduled run follows this file each morning at ~7:30 AM ET, after the database's
~1:50 AM nightly and the 7 AM routes run. It lives in the repo (not in a chat's files) so every
run can read it from its own shallow clone. Change nothing in the database, the repo or mail.

- Supabase project: `gaxpuvcfgtebklvwfpik` (SQL: select queries only).
- Clone: `git clone --depth 1 https://github.com/burnssargent-eng/blackbear_dashboard /tmp/bb`
- Scripts: `/tmp/bb/brief-checks/`. Run them by full path with `python3 -I`, from any folder other
  than the clone. `theft_check.py` loads `theft_backtest.py` from beside itself.
- "Yesterday" = the previous calendar day in America/New_York. "Sarge" = the `people` row named Sarge.

## 1. Theft report (clear cases only; say "nothing new" when empty)

    python3 -I /tmp/bb/brief-checks/theft_check.py /tmp/bb <yesterday> <yesterday>   # yesterday's flags
    python3 -I /tmp/bb/brief-checks/theft_check.py /tmp/bb <today-30> <yesterday>    # only to spot a repeat or cluster that includes yesterday

Flag types: Empty barrel, Very low pickup, Falling trend, Cluster. Say which ones are already
recorded as theft on the site (the script marks them).

## 2. Customer status report

a) Failed runs: Gmail `from:notifications@github.com "Run failed" blackbear_dashboard` since the last
   brief; and in SQL, a `sync_reports` row (by `ran_at`) with kind='nightly' since 1:00 AM ET today and kind='routes'
   since 7:00 AM ET today. Missing = say which didn't finish.

b) New pickups entered by Jim or drivers (Sarge's choice, 2026-12-13) = any site entry not by Sarge:

       select c.picked_on, p.name who, coalesce(cu.site_name, cu.name) customer, c.gallons, c.theft
       from collections c
         left join people p on p.user_id = c.entered_by
         left join customers cu on cu.id = c.customer_id
       where c.source = 'site'
         and c.entered_by <> (select user_id from people where name = 'Sarge')
         and c.entered_at >= (yesterday 00:00 ET)
       order by c.entered_at;

   Gallons 0-3 are codes: 1 Empty, 2 Sign-up call, 3 Barrel delivery; 7 is Closing. A new driver
   account is covered automatically. Rows with no `entered_by` (a script or import) are not a
   person's pickups: give them one line with the count, if any.

c) Status changes from the customer page:

       select a.changed_at, p.name who, coalesce(a.new_row->>'site_name', a.new_row->>'name') customer,
         a.old_row->>'site_status' old_status, a.new_row->>'site_status' new_status,
         a.new_row->>'site_status_since' since,
         a.old_row->>'site_model' old_model, a.new_row->>'site_model' new_model,
         a.new_row->>'site_season' season
       from activity_log a left join people p on p.user_id = a.changed_by
       where a.table_name = 'customers' and a.changed_at >= (yesterday 00:00 ET)
         and ((a.old_row->>'site_status') is distinct from (a.new_row->>'site_status')
           or (a.old_row->>'site_model') is distinct from (a.new_row->>'site_model'));

   Statuses: inactive, closed_season (closed for the season), open. For each closed_season mark,
   say whether it matches the last 2 years (status_check.py does this check).

d) Miscategorized (seasonal vs steady):

       python3 -I /tmp/bb/brief-checks/status_check.py /tmp/bb <today>

   Report only flags that are NEW since yesterday's list, which the run keeps in the "## For the
   brief" section of memory. List the full set on Mondays.

## Format

One short synopsis line per report ("Theft: nothing new" / "Theft: 1 empty barrel at X, ~120 gal
expected"), then the full rundown. Never include addresses, notes, phones or door codes.
