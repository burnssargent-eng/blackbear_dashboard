# Cutover from Jamaal

The switch that makes this site the only place pickups are entered, and the
nightly build the dashboard and projections from the site's own records.
Prepared 2026-11-15 on the branch `cutover`; switched 2026-12-30.

## Status, 2026-12-30

- [x] Merged to `main` at 12:48am (#269). The 7am reset cannot run: its workflow is gone.
- [x] First nightly from the site, by hand at 12:52am: every step green, 658 pickups
      and 100 codes since 2026-10-26, `validate_data.py` without a FAIL.
- [x] `db/schema.sql` pasted into Supabase, 1am: `morning-routes` gone, the other four timers there.
- [ ] The next automatic nightly green. Until then Jim keeps the Jamaal account.
- [ ] Patrick, Greg and Erin signed in on their own phones.
- [ ] Remove route on every route (its own PR, with a phone test).
- [ ] PR #245 (retry the morning routes) is pointless now: close it on Sarge's yes.

## Ready when

Updated 2026-12-29 from the checklist call (Jim, Stacey, Sarge). Pickups are no
longer entered in Jamaal: from 2026-12-30 every stop is logged on the site only.
So the 14 days of MATCH are dropped (they needed entry in both places), and the
switch happens as soon as this branch is up to date and tested.

- [x] This branch brought up to date with `main` and re-tested (2026-12-30).
- [x] The 20 test entries from Dec 5, 28 and 29 deleted from the site (2026-12-29).
- [ ] Patrick, Greg and Erin have logins (made) and each has signed in on their
      own phone. Sarge handles all logins; the switch does not wait for this.
- [x] A last copy of Jamaal's data taken before its account is cancelled (2026-12-29).
- [ ] The nightly and the backup green that morning.
- [x] Dec 16, 18, 22 and 28 filled in on the site from Jamaal (75 pickups added,
      3 amounts corrected, 2026-12-29).
- [x] Field tests on real phones: offline save, two phones on one stop, two
      phones editing one route, a pickup after 8pm (Sarge, 2026-12-29).
- [x] 0, 1 and DNC all mean the barrel was empty; the site already saves them so.
- [x] The shop pump-out (BBB- Pump oil @ Shop, 1078): whoever pumps it logs it.
- [x] To-dos kept as "BBB-..." customers stay for now; made site tasks later.
- [x] Supabase usage: database 25 MB of 500 MB, files 73 MB of 1 GB.

## On the day

The first morning the list above is done; Sarge gives the final yes. The steps
take about 30 minutes; nothing changes for drivers.

1. **Last check.** The list above is done. The Takeover Dry Run no longer tells
   us anything after 2026-12-29: nobody enters in Jamaal.
2. **Merge the `cutover` branch.** This changes the nightly, and removes the
   7am route workflow, its watchdog check and the dry run. Never merge while a
   nightly is running. Straight after the switch, as its own PR with a phone
   test: **Remove route on every route** in My Route's ⋯ menu (Sarge,
   2026-12-01). Today only routes made on the site have it (`route.shadow` in
   ops-myroute.html `routeMenuHtml`; `removeRoute` in ops-common.js looks only
   in `store.newRoutes`), because the 7am reset would bring a Jamaal route
   back. With it off, a Jamaal route is hidden the same way
   (`routes.removed_at`, same Undo).
3. **Turn off the 7am reset in the database.** Paste ALL of `db/schema.sql`
   into Supabase's SQL editor and run it. Then check, in the same editor:
   `select jobname from cron.job;` must not list `morning-routes`, and must
   still list `nightly-update`, `nightly-retry-430`, `nightly-retry-615` and
   `swap-tote-clear`.
4. **Keep the token.** Do NOT delete `github_dispatch_token` from the Vault or
   revoke it on GitHub: the nightly, its two retries and the edit rebuild all
   start with it.
5. **Run the nightly by hand** (Actions > Nightly Oil Data Update > Run
   workflow) and check:
   - every step green, and "Report failed steps" says no failures;
   - "Export site collections" says `Site collections since 2026-10-26: N pickup(s)`;
   - the dashboard and My Route show yesterday's pickups.
6. **Tell Jim it worked.** He may cancel Jamaal within days (his call); ask him
   to wait for this step, because Going back needs it.

## The morning after

- No failure email from the nightly; the run is green.
- The backup repo has a new "Backup YYYY-MM-DD" commit.
- Routes planned on the site yesterday are still there at 7:30 (no reset).
- Yesterday's pickups are on the dashboard, and My Route's projections are
  dated today.
- Two or three customers' Collections tabs show yesterday's entries in blue.

## What stays frozen

- `jamaal_routes.json`: the shadow pages' starting roster. New customers come
  from Add customer; leaving customers are marked Inactive on their page. A
  customer already inactive in Jamaal at the cutover is not on the roster: add
  them again with Add customer.
- `outgoing.json`: Jamaal's outgoing history; new runs are entered on the site.
- `capacity_cache.csv`: Jamaal's last capacities; a capacity changed on a
  customer page wins.
- `planner.html` (unlisted beta) keeps showing Jamaal's last routes.
- The `jamaal_*.py` scripts and the source-site parts of `supabase_sync.py`
  stay in the repo, unused, for going back.

## Going back

Possible only while the Jamaal account still exists.

Only if the site cannot be used for entry, or the nightly cannot build from it
and a fix is not quick. The backup repo (`blackbear-backup`) holds every
night's database.

1. Revert the cutover merge on `main` (Claude: `git revert -m 1 <merge>`,
   PR, merge). The nightly scrapes Jamaal again from the next run.
2. Restore the 7am reset: paste the `db/schema.sql` from before the cutover
   (git history), which uses the same
   `github_dispatch_token`, still in the Vault.
3. Enter in Jamaal every pickup made on the site since the cutover (Claude
   can list them from the database).
4. Drivers go back to entering in Jamaal (and on the site, to keep the dry
   run meaningful for the next attempt).
