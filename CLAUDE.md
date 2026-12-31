# Black Bear Biodiesel dashboard

Static site showing waste-oil collection analytics. No build step, no
dependencies at runtime — the pages fetch committed JSON and render it. Python
generates that JSON; the browser does everything else.

Live from `main`. **Merging a PR deploys.**

## Since the cutover from Jamaal (CUTOVER.md)

Switched 2026-12-30 (#269). What is still open: CUTOVER.md, "Status".

**The site is the source of every pickup.** The nightly no longer reads the
source site: `supabase_sync.py --export-collections --since 2026-10-26` writes
the site's pickups and 0-3 codes into `oil_collections_raw.csv` and
`oil_non_pickups.csv` (history before that day stays as scraped), then a plain
`oil_scraper.py` rebuilds the dashboard. The 7am route reset, the source-site
sync (customers, active flags, routes, history), the Sunday sweep, the photo
copy and the routes/outgoing reads are OFF. `jamaal_routes.json`,
`outgoing.json` and `capacity_cache.csv` are frozen at the cutover: the
shadow pages start from that roster, and customers, statuses, routes and
capacities come from the database. A customer marked Inactive on the site is
inactive in the dashboard's data too (`site_inactive_ids`, oil_scraper.py),
since no source-site list turns the account off any more; its row stays in the
builder's "inactive" section. Passages below that describe the nightly
scrape, `--rescrape`, `--routes`, the 7am reset, the sweep or copying from
Jamaal describe the time before the cutover; they stay for the record and a
rollback (CUTOVER.md, "Going back").

**Projection, capacity or seasonality work: read `analysis/README.md` first**
(the pipeline, the method and every decision so far), then
`analysis/ROADMAP.md` (what is in flight and what comes next). Update the
roadmap's "In flight" section when a step finishes.

## Shape of the thing

```
oil_scraper.py ──> oil_data.json          (aggregates: regions, towns, counties, projection)
               └─> oil_collections.json   (27k pickup records + 796-customer roster)
               └─> ops_pickups.json       (the same pickups, compact: roster + {id: [date, gal, ...]};
                                           ~0.7 MB for the Ops customer page and Calendar; validate_data.py OP)
               └─> oil_collections_raw.csv (the local cache — committed)
               └─> oil_collection_report.xlsx
               └─> capacity_cache.csv     (capacity + site periodicity; --rescrape only)
               └─> oil_non_pickups.csv    (the 0-3 entries totals drop; --rescrape only)

early_totals.csv ──(oil_scraper.py)──> oil_data.json early_totals   (Apr 2013 - Dec 2014 company totals by month, from
                     the "2014 Gallons Collected" workbook; Sarge, 2026-12-29). Beside the totals, NEVER in them:
                     all_time_total etc. stay the sum of the pickup records; index.html and year.html add it for
                     display. 11,158 / 39,003; Jamaal's Yearly Totals page says 11,058 / 38,503 (2014: it is 500
                     lower, the size of one entry, 8 Aug 2014; the 100 in 2013 is unexplained).

export_schmootz.py ──> schmootz_data.json  (from data/Schmootz.xlsx, gitignored)

analysis/build_projection_table.py ──> oil_projections.json  (beta pickup projections)
                                   └─> analysis/oil_projection_table.* (csv gitignored)

analysis/live_test.py ──> analysis/live_test_log.csv  (projected vs collected, per pickup)
                      └─> oil_live_test.json          (the Live test section of projections.html)

jamaal_routes.py ──> jamaal_routes.json   (source site's assigned routes, route names and Assign list; GET only)
jamaal_outgoing.py ──> outgoing.json      (source site's outgoing log: stillage runs, Shop→Gebbie Schmutz; GET only)
jamaal_customers.py ──> customer_details.json (address + map position per active customer; NO phones).
                     NOT committed since step 6 (2026-10-24): the nightly writes it from the database
                     (supabase_sync.py --export-details), reads only new customers, and the sync writes back.

supabase_sync.py ──> the shared database (Supabase; db/schema.sql). Nightly: source-site customers and
                     route names, the source site's whole history (every pickup, 0-3 code and outgoing run, as
                     rows with source='jamaal'; the last 90 days refreshed each night, --history redoes all), and
                     a sync_reports row on where routes and pickups differ. 'jamaal' rows and the site's own
                     'site' rows record the SAME pickups: never add them together; the pages read only 'site'.
                     Never writes a site pickup. Stops: --routes (refresh-routes.yml, started at 7am Vermont
                     time by the database's pg_cron, since GitHub schedules ran hours late) sets every source-site
                     route to Jamaal's Today's Routes, EXCEPT a route a person edited on the site since the last 7am run
                     (activity_log; kept whole and listed in the report; Sarge, 2026-11-19). A kept route stays
                     kept on later mornings until Jamaal's stops for it change (the report records them) or a
                     person releases it (refresh-routes.yml's "release" box); Sarge, 2026-12-14.
                     The first fill (--seed, supabase-seed.yml) was deleted 2026-12-30: run now, it would have put
                     Jamaal's names, capacities, notes and active flags over the site's own.
                     --sweep (Sundays, after the sync; jamaal_customers.py --sweep reads every page first): address,
                     notes and phone edits made in Jamaal later follow into the database only while ours still matches
                     Jamaal's old value (`jamaal_address`/`_notes`/`_phone`); an edit made here is kept and listed in
                     sync_reports. A customer with no phone takes Jamaal's (how new customers get one).
                     On a first sweep an EMPTY field takes Jamaal's (address with its pin; 2026-11-17).
                     inactive-contacts.yml (by hand: dry-run, then write) runs that sweep over the INACTIVE
                     customers' pages (jamaal_customers.py --sweep --inactive) to fill their empty contacts.
                     A customer taken over on the site (Add customer's "Taking over from";
                     customers.replaced_by) stays inactive whatever Jamaal says, and --routes puts its new
                     account in its place; the Ops pages hide it and show its photos on the new account.
jamaal_photos.py ──> the shared database's private `photos` bucket: the source site's uploads/ photos (GET only),
                     shrunk like the phone does (1600 px + 400 px thumb), blank caption, `photos.jamaal_file` = the
                     source file name (unique: copied once; removed on the site stays removed). First copy by hand
                     (jamaal-photos.yml: dry-run, then copy); the nightly then copies new ones (--nightly does
                     nothing before that first copy). Photos of customers not yet in the database wait a night.
supabase_sync.py --export-site-edits ──> customer_edits.csv  (committed: customer id, name, town, capacity,
                     region, themes, status, status day, set on the customer page; nightly, BEFORE the scrape). A site edit beats the source
                     site's: the scraper takes its town (regions, map, county; ahead of CITY_TOWN_BY_CUSTOMER
                     and OUT_OF_STATE_BY_CUSTOMER) and roster name, the builder its capacity and name. Pickup
                     records keep the scraped name, so MODEL_OVERRIDES' name check never trips on a rename.
                     The database keeps the source site's values in name/city/capacity and the edits in
                     site_name/site_town/site_capacity; saving the source site's own value clears an edit.
                     --place-pins (after the sync) re-pins an address edited on the site.
                     Region: a site region replaces the town's geographic region(s), site themes replace
                     Ski Slopes / Summer Snack Stops, the composites follow (oil_scraper.region_labels).
                     Status (site_status): inactive = the builder's "inactive" section, no projection, grouped
                     last on Assign and out of ~Oil (the urgent sort); closed_season = held until the usual season start
                     (MODEL_OVERRIDES or detected season), then the oil clock starts there; open = the clock
                     starts that day. A pickup after the status's day ends it (the sync clears it).
customer_eras.csv ──(oil_scraper.py, customer_eras.py)──> customer_history.json (eras + businesses)
                     └─> oil_data.json retention_by_year / retention_summary. See "Retention is
                     counted in businesses" below. The nightly also lists source-site RENAMES in
                     its sync_reports row: a possible new owner, to check against the registry.
rebuild-edits.yml    ALSO the day's pickups, Oil Left and thefts (Sarge, 2026-12-30: everything updates by itself): pg_cron
                     `day-rebuild` starts it at :10 and :40, 6am-10pm Vermont, if one was saved in the last 35 min
                     (dispatch_day_rebuild, db/schema.sql). So the committed files change during the day: the nightly's
                     live test scores against the LAST NIGHTLY's projections, read from git (last_nightly_projections;
                     the commit subject "Nightly oil data update" is how it finds them), never the file on disk.
                     And: a customer page save that changes an exported edit (customers_edit_rebuild trigger,
                     db/schema.sql; signed-in saves only) starts it: --export-site-edits, then oil_scraper.py
                     (no scrape) and the builder --today, committed in ~5-7 min (2 min settle first, so a burst is one commit; no Excel, and no file whose only change is last_updated) (Sarge, 2026-12-10: Jim marks
                     Inactive and expects it off Projections). Own concurrency group (a burst = one rebuild;
                     in data-commits it could cancel a waiting nightly); waits out a running nightly and skips
                     its push if one started meanwhile. Never the live test, Oil Left or thefts. Publishes
                     nothing if validate_data.py has a FAIL the data before it did not have (a FAIL
                     already there does not block it; Sarge, 2026-12-10, after a rebuild shipped 0 businesses).
supabase_sync.py --export-oil-left ──> oil_left.csv  (committed: customer id, day, gallons left; nightly,
                     before the projection build). Oil Left = gallons a driver saw left in a barrel and did
                     not collect; its own table, never a collection. The builder starts the barrel's level
                     from it and adds it back into the gap's rate (analysis/ROADMAP.md, Oil Left).
                     Tallow / Ice/Food (Jim and Sarge, 2026-12-15): two independent tags on a reading
                     (oil_left.tallow / ice_food); with a tag the gallons may be blank. Never exported: a
                     blank-gallons reading is skipped by the export, so the model never sees tags. My Route shows
                     them until the next pickup (marks.js), with Today's note and the permanent note, under every
                     stop's name, open or not (notesPhotosHtml; Sarge, 2026-12-30). A waiting Today note puts a purple
                     dot before the route's title and the stop's name on My Route, until the stop is logged (opsOpenNotes; Jim, 2026-12-30). Photos: the open stop only.
supabase_sync.py --export-thefts ──> thefts.csv  (committed: customer id, day, gallons collected; never the
                     note; nightly, before the build). Every theft marked on the site (My Route or the
                     customer page) joins the builder's THEFTS: its gap leaves the rate, its clock restarts.
db/schema.sql        the database's whole definition. Idempotent: change it, then paste ALL of it into
                     Supabase's SQL editor. Every table is login-only (RLS + `people`); nothing is open to the
                     public key. The secret key lives only in GitHub secrets (SUPABASE_SERVICE_KEY).
                     `activity_log` (Sarge, 2026-11-16): every change a signed-in person makes to pickups, Oil
                     Left, today's notes, route stops, customers, tasks and trucks (row before/after, who, when).
                     PRIVATE: no policy or grant, so no page can read it; the SQL editor only. Never show it on the site.
jamaal_leftovers.py  nightly until 2027-01-31: fails the run (email) when Jamaal holds a pickup or outgoing run since
                     2026-12-28 that the site lacks (Dec 29's 22 pickups were typed only there). GET only, writes nothing.
supabase_backup.py ──> the PRIVATE repo burnssargent-eng/blackbear-backup (backup.yml, nightly 09:30 UTC):
                     every table as JSON + every photo file; its git history is the nightly copies. The free
                     plan has no backups. This repo's Actions logs are public: print counts, never contents.
                     A new table in db/schema.sql must join TABLES there (its test fails until it does).
export_workbooks.py  Erin and Jim's master Excel copies (Sarge, 2026-12-16; they have no GitHub): Pickups,
                     Customers, Schmutz + a Photos folder, from that private backup, into
                     a folder outside every git repo. Weekly since 2026-12-29 (fetches only what is new; full copy every 60 days):
                     weekly_export.sh, a job on Sarge's Mac (Mondays 9am; --install), builds it, then
                     drive_copy.py writes over the workbooks in the Drive folder "Black Bear data", shared with them
                     only (Google Drive app, Sarge's Gmail; never deletes there). Also on request. PRIVATE output.

marks.js             Oil Left (with Tallow / Ice/Food) and thefts UNTIL THE NEXT PICKUP (Sarge, 2026-12-29): a line with the
                     permanent Notes on My Route and the customer page (drawn, never written into customers.notes), and two
                     regions, Tallow/Ice (most gallons first) and Theft (all, those with no pickup since first), last in
                     Assign's region filter and on region.html. Lists of records, not places: in no region config, export or
                     total. A pickup on a LATER day ends a mark; a code (0-3, 7) does not. Read from the database at any age
                     (the store holds 60 days), never a published file. Est. stolen only where projections show.
                     A third region, Swap tote (longest waiting first): every open Replace, below.
Barrel (My Route)    (Sarge, 2026-12-29) More ▾'s Barrel button opens Dropped · Swapped · Replace. Dropped and Swapped save the
                     same 3 beside the day (`extra`; `collections.swap` only picks the words, siteCodeText). Replace is a
                     route task of kind 'barrel_replace' on the Swap tote route (made if missing), never in the Tasks block:
                     "Replace barrel · why" on the stop, on any route, with Undo; the customer joins Swap tote's stops and
                     region. Dropped or Swapped there closes it, an oil pickup does not. The stop leaves Swap tote at once,
                     or at 3am if Swap tote is the route being driven (pg_cron `swap-tote-clear`). A stop taken off the
                     route by hand stays in the region.
Calendar day list    (Sarge, 2026-12-29) grouped by route · driver, each with its total, in the order ENTERED on the site
                     (dayGroups, ops-calendar.html). A pickup takes the route its customer was a stop on that day, wherever it is
                     typed (stopForPickup, ops-common.js; the collections_route trigger, db/schema.sql); a barrel drop joins the
                     stop's own line ("30 · Barrel dropped"; Jim, 2026-12-30). No route: "Other pickups", last, A to Z, never guessed; a day with
                     none is the plain list. The driver shows only when picked that day (route_drivers), never carried
                     forward. Days past the store's 60 are read on opening (opsSiteDay).
                     One green figure per day, LIVE (Sarge, 2026-12-30; the yellow boxes and "only on this site" notes are
                     gone): grid, month total and day list all read dayLines, so they agree. Signed in, the store's 60
                     days are this site's entries as they stand (isLive), not last night's file; older days are the
                     files. Outgoing likewise: outgoing.json plus the site's runs it lacks, one in both once (dayLog).
site-gate.js         the sign-in card in front of EVERY page (email + password, team list in `people`; one
                     sign-in per device until Sign out). Analytics pages load it with data-protect and stay
                     hidden until a member signs in. A screen, not a lock: the JSON files are still public.
                     Accounts: Supabase > Authentication > Users > Add user (Auto Confirm), then the `people` insert.
back-link.js         "← <page>" under a page's header, ONLY after one of the clicks in its BACK_LINKS (Sarge's
                     picklist, 2026-12-10): customer names, towns, years, former businesses, About's links,
                     a search result's ›. Never onto a former business page (it keeps "← All former customers"), never from a menu, never between My Route/Assign/Calendar. Goes
                     back by history (the page returns as left); green on the dashboard, blue on Ops. A
                     sessionStorage note left by the click; a scripted jump arms it with bbBackArm(url). The
                     customer page's Save no longer jumps to My Route; its back link does. The old "← My Route"/
                     "← Assign Routes" and green "← Back to the dashboard" links went with it. A new page loads
                     it and joins PAGE_NAMES (tests/back_link_test.js).
views by role        (Sarge and Jim, 2026-12-15; redone 2026-12-22) people.role is admin (Sarge), office (Jim, Erin),
                     manager (SJ; the same name in office_phones, route_drivers and any login's people.name), driver (Patrick; Madelyn, a shop helper treated as a driver, not in office_phones, 2026-12-30) or driver_basic (Greg). OPS_VIEWS (ops-common.js) says what each
                     sees: tabs, More's tiles, projections, Stats, linked accounts, pages, maps app, Call ▾ order.
                     Admin: My Route · Assign · Calendar + More. Office and manager: Assign · My Route · Calendar ·
                     Projections + More (Outgoing, Dashboard, Historical's three, Inactive, Schmutz, About).
                     Patrick and Greg (the same since 2026-12-29): My Route · Outgoing · Clock · Dashboard + search, no More.
                     Their My Route list (routes: "go", opsRoutesGoOnly) is the same bars without the ›: a tap opens the active route, no
                     unfolding, crew pickers, ⋯, dragging or removing. The active route is everyone's.
                     Routes with no stops are on My Route's list for admin and office only (emptyRoutes, opsShowEmptyRoutes).
                     So the office must set a route's driver, or the Calendar shows none.
                     Projected gallons: a stop's own estimate shows SJ only on projections.html, the drivers nowhere (stop lines
                     "(300)", nothing on Assign's or search's bars); My Route's route totals and truck % show to all
                     (Sarge, 2026-12-23); the yearly forecast on Dashboard/Regions shows to all who open them.
                     The [28] days beside a stop: Sarge and Jim only on the Ops pages (OPS_VIEWS days, opsShowDays, Sarge
                     2026-12-30); Jim by name, since Erin shares his role. projections.html keeps its days column.
                     Stats: SJ's has averages and region only. "Earlier account" / "Also collected as" / "Now on"
                     under a customer's name: not for the drivers. Display only: each account keeps its own pickups and projection.
                     The drivers' Dashboard links on to regions, years and towns: those OPEN (former customers do not),
                     but no menu or search lists them (opsPageSearchable = own tabs; opsPageAllowed = may open).
                     site-gate.js keeps copies (GATE_PAGES sends a driver elsewhere to My Route; GATE_NAV is the drivers'
                     dashboard top links), dash-search.js others; tests/ops_test.js checks all.
                     Maps links go through opsMapsUrl: Apple for SJ, Google for the rest (Patrick asked, 2026-12-23). Call ▾ is
                     OPS_VIEWS calls matched by name to office_phones ("Towing" = LaRoche; everyone but Sarge), minus the person signed in.
                     A later feature joins a role by a change to OPS_VIEWS; a new per-stop projected figure checks
                     opsShowProjections() first. "View as" (More, admin/office only; bbb-view-as, until Exit) previews
                     SJ's, Patrick's or Greg's view; saves are real.
ops-db.js            the shadow pages' database link. Signed in, a page's store comes from the database;
                     saveStore diffs it against the last copy sent and queues the writes (kept in localStorage
                     until sent, so offline saves wait). Signed out, the page shows site-gate.js's card; only if
                     the library fails to load does it fall back to the browser copy. ?debug shows a sync log.
                     A route's stops go as what that device changed (`route-stops`: taken off, put on, moved),
                     never the whole list, so a stop another phone added meanwhile survives (2026-12-02).
                     Each queued change carries `by`, who made it (Sarge, 2026-12-30): opsDb.queue is the signed-in
                     person's, opsDb.held anyone else's on this phone, kept until they sign in again or someone taps
                     Send now under the banner (never their shifts). Sign out keeps unsent and refused changes. Always
                     write them with opsKeepQueue(), never opsDb.queue alone, or the held ones are lost.
                     A cleared driver or truck is a row with "" for that day, never a missing row (the latest row shows).

about.html           how the site works and the whole projection model: data flow, architecture, the codes,
                     every classification and variable, and the modelling log (Sarge, 2026-11-30). PUBLIC
                     (the HTML is readable without signing in): no addresses, notes, contacts, database
                     rules or keys, source-site action pages or upload folders. Each quoted constant is a
                     <b data-const="file NAME">; tests/about_test.js fails when one drifts from the code.
                     A model change updates its section and adds a log row. Nav: last; Ops menu too.
projections.html     pickup projections ("beta" dropped 2026-11-17). Links about.html#model as a jump link
                     beside "View live test" (2026-11-30). Region + search on one line, NOT pinned (Sarge, 2026-12-15);
                     boxes 13px/30px on a computer, 16px typed on a phone (no zoom); the list opens at the top 50; the live test caption is one line + "Details…". In the nav as "Projections", after Dashboard. The Total Projected Oil box's subline sums EVERY row's capacity in the region
                     (held-out and inactive included; Sarge, 2026-11-17), not just the route candidates.
former-list.js       former customers: every ended BUSINESS (not account) with how it ended and the
                     headline retention figures, drawn at the foot of customers.html (#former, below the
                     lifecycle summary) since 2026-11-17, when "Former" left the nav. Only displays
                     customer_history.json and oil_data.json's retention_summary.
former.html          ?b=<id>: one business's eras, months and site timeline (nav: Customers). A bare
                     former.html redirects to customers.html#former.
customer names       on Projections, Regions, Years, Customers (and Town) link to ops-customer.html?id=
                     (customerLink, dashboard-utils.js). A customer not on the source site's Assign list
                     (inactive there) opens VIEW-ONLY from the dashboard roster: history, region, photos,
                     notes; no Home entry, Assign or edits. Its Collections tab still takes entries
                     (Add entry, edit links), signed in (Sarge, 2026-11-20: Jamaal closes an account
                     on its last pickup, so that pickup could not be entered here). Its status chip is how its business ended
                     (Lost, Closed, Changed hands, ..., Unclassified), from customer_history.json: the
                     former list's classification, so it follows customer_eras.csv.
planner.html         route planner beta. UNLISTED (not in the nav). Reads the two JSONs above.
ops-assign.html  ops-myroute.html  ops-calendar.html  ops-outgoing.html  ops-customer.html   SHADOW site: the source site's workflow on a copy of its
                     data, kept in each browser. Light Bootstrap look, own nav (ops-common.js),
                     ops.css. Linked from the dashboard nav as "Ops" (last), which opens My Route.
dashboard nav        (navHtml, dashboard-utils.js; inline copy in index.html) six items since 2026-11-30:
                     Dashboard, Projections, Historical ▸ (opens Regions, Years, Customers), Schmutz, Ops, About.
                     Its phone sizes and the team photo hidden under 860px live in dash-search.css. Under 1200px
                     these pages also draw the Ops tab bar, dark (dash-search.js tabBar; see "tab bar" below).
dash-search.js/.css  every dashboard page (index.html too): the Historical dropdown, and search (top right on a
                     phone, a box above "Updated" on a computer) opening search-frame.html in a frame: the Ops
                     search and + in dark colours. A frame because index.html's inline helpers and
                     projections.html's own notesHtml/formatWhole clash with the Ops scripts.
                     Route maths for both betas: route-utils.js.
ops header (ops-common.js opsNavHtml): from 1200px every link in one row (the search button is its
                     icon alone below 1400px, or the links ran off the edge). TAB BAR (Sarge and Jim, 2026-12-15):
                     under 1200px the header is the logo and a search box, and the role's tabs sit in a frosted bar
                     at the foot (icons over words; five tabs take 11px words). Admin/office: More is the last tab,
                     the rest as TILES three across in a card above the bar (never a dropdown inside it: a row that
                     moves under a finger), blue while one of its pages is open; no ☰ anywhere. The dashboard pages
                     draw the same bar dark; dash-search.js copies OPS_VIEWS' lists and the icons (tests/ops_test.js
                     fails when they differ) and skips search-frame.html. Bars pinned to the foot sit at
                     var(--ops-lift); a new one does too. A phone's keyboard up (focus in a text box,
                     html.ops-typing / dash-typing): the bar steps aside. My Route's drag scrolls above the bar
                     (opsBottomBarHeight). Not secrecy:
                     search still finds every page and any URL still opens. The role is kept on the device
                     (bbb-gate-role, written at sign-in by site-gate.js and on each check by ops-db.js; cleared at
                     sign-out), so the header never flashes the full menu; a changed role redraws it once.
Barr Hill Tanks      the top of ops-outgoing.html (Jim and Sarge, 2026-12-30): the big and small stillage tanks'
                     ("Biggie" and "Smalls" on the page) % full, by eye, entered by anyone (`tank_levels`, one row per reading, added only). A run
                     never lowers a level; the page lists the runs logged since the reading. ~Gallons
                     and the total come from TANK_SIZES there (big 2,500, small 2,000; Sarge, 2026-12-30);
                     Update takes either, the other fills in, and only the % is saved.
ops-search.js        the header's search on every Ops page: customers (id, name, town; inactive accounts too),
                     then routes, places, pages (+ aliases), actions; one typo only when nothing matches.
                     Each customer has + (Assign Routes' own bar: the route set as My Route first, Must get,
                     + New Route, + Task; the stop goes at the END of the route) and ›.
                     The + bar's top row logs TODAY's entry as on the customer page (gallons, Save, Oil Left,
                     Theft; same codes and bars, Undo); the row then shows "Today: 55 gal" in place of the
                     projection (Sarge, 2026-12-05). Theft always shows, there and on the customer
                     page (Sarge, 2026-12-31: it left once a theft was in); with a theft entered today it opens
                     that one filled in, and saving edits it, so its videos stay. My Route has Edit there. It changes the page's
                     own `store` and redraws through opsDb.onRemote, never a second copy.
                     Since 2026-12-15 (Sarge, phone-tested; same on the dashboard frame): first 30 customers
                     then "Show all N"; recents expire 24 h after use; ‹ empties the box; typing closes an
                     open + bar (no Clear button). The + bar sits at the panel's foot, other rows greyed.
                     iPhone CENTRES a tapped box above the keyboard by sliding the view (measured): never
                     follow or correct that slide (a late correction jolts), and never resize the panel
                     while the keyboard moves. The page under search is held still (body fixed). Lists
                     preload 1.5 s after page load so recents unroll with the panel (0.15 s motion).
sw.js + ops.webmanifest  the installable app (Sarge, 2026-11-30): "Black Bear" on the home screen, opens My
                     Route full-screen. The Ops pages link the manifest; ops-common.js registers sw.js (scope:
                     the whole site). Pages: the kept copy at once, refreshed behind it, so a merge shows on the
                     SECOND open (Sarge, 2026-11-30: speed over first-open freshness); a changed page refreshes
                     every kept page with its files. Data: the network for up to 1 s, then the kept copy. ?v=
                     files and pinned CDN libraries cache-first. Database rows are read alongside the JSON
                     (opsPrefetchRows, ops-db.js). Every Ops page draws FIRST from this device's copies
                     (the worker's kept JSON + the last rows, localStorage `bbb-ops-rows-v1`, member-only, cleared
                     by Sign out), then refresh and redraw only if something changed (Sarge, 2026-11-30). Until
                     the fresh rows land, taps on the page are held ("Updating… one moment"): no save is ever made
                     against a stale copy. No answer in 8 s: the copy stands as offline. A page's own files go through
                     opsLoadFiles (ops-common.js), which redraws when GitHub's copy differs. The search frame: as before. The database, photos,
                     map tiles and POSTs pass through and are NEVER cached (tests/pwa_test.js). Changing sw.js:
                     bump its VERSION. A new Ops page joins sw.js PAGES (the test fails until it does).
route names          our own names for source-site routes: OPS_ROUTE_NAMES (ops-common.js) = ROUTE_NAMES
                     (supabase_sync.py), tests/ops_test.js checks they match. Route 4 is "Stowe/Waterbury"
                     (Jim, 2026-11-30; the source site's "MamaBear" / "Stowe/Wtbry/MRV" stay as aliases).
                     Since 2026-12-20 (Jim) every route carries a region name and the dropdowns list exactly
                     the Assign region filter (minus South/Ski Combined), then Drop tote, Pickup tote, Swap tote (site-made, 2026-12-29), "+ Add
                     Route…": 14 Central, 2 Route 2 East/Route 5, 7 Burlington/South Burlington, 6 Outer
                     Burlington, 5 Northwest, 12 Central South, 11 South, 3 North-Northeast (picked from the
                     stops' regions, Oct-Dec 2026). OPS_ROUTE_HIDDEN (8 HOT LIST, 13 E. Rt. 9/NH) is out
                     while empty. A new region means a route for it here too (tests/ops_test.js).
                     MRV (Waitsfield/Warren) is a route MADE ON THE SITE (+ New Route…), never one in
                     route_rows: --routes clears every listed route's stops that the source site lacks.
route editing        (Sarge, 2026-12-01) My Route, an open route: the top row is Driver… · Truck… · Set My Route · ⋯
                     (Sarge, 2026-12-07: ONE line, never wrapping; 2026-12-10: the truck box fits "Mamma Bear", the driver box
                     takes the rest, the button reads "Set route" under 400px, no "Also called" line; the ⋯
                     the stops' › size, right over them; the ⋯ in that row is not negotiable). Drivers (OPS_DRIVERS,
                     ops-common.js; route_drivers, text, latest choice stands like route_trucks) and trucks show as
                     grey boxes, driver then truck, on the route's bar, only what is set. Tundy is a pickup: no tank,
                     so no gallons, %, fill bar or Outgoing button. The driver view: "← All routes" link above the
                     route name; the stop's call button is "Call Stop". Customer page: the oil figures + "Region:"
                     sit behind "Stats ▸" under the phones, closed on every open; no routes line.
                     FINISHED STOPS (Sarge, 2026-12-30): a stop logged today leaves the list of all routes ("15 of 22
                     left", then "All 22 done") and stays, green, in the active route to see and edit; the route
                     itself stays listed. The rule is stopFinished (ops-common.js; tote routes need their own job
                     done), and pg_cron `done-stops-clear` (db/schema.sql, 12:05am and 3:05am) takes those stops off the route
                     for good: change both together. Only an entry made AFTER the stop went on counts (stop.on_at =
                     route_stops.updated_at, kept through Undo; a move never sends it), so a finished stop assigned
                     again is for the next visit; a sign-up call (2) finishes one only when logged on the active route (elsewhere it is saved with no route). In that list a line's number is not its place in the route:
                     change a route by customer id (reorderStops).
                     No + Task on My Route (Jim, 2026-12-10: tasks are added from Assign Routes' route dropdown,
                     not by drivers; search's + bar, a copy of Assign's, keeps + Task). A listed route's foot is
                     the stop search; the driver view's is a blue "+ Add stop" link opening a small search box
                     (Sarge, 2026-12-10), then the total: gallons and stops only, 14px. The ⋯ opens Clear route, Rename, and Remove
                     route for a site-made route only; each with Undo.
                     Rename of a source-site route is routes.site_name (beats OPS_ROUTE_NAMES; the sync
                     never writes it); Remove sets routes.removed_at (hidden, never deleted). Clear route
                     on a source-site route holds one morning only (activity_log); Jamaal's stops return
                     the next unless cleared there too, until the cutover. A computer (hover + fine
                     pointer) shows a faint ✕ at a stop's far left (and Delete); phones swipe. Assign and
                     search: "+ New Route…" opens a Route name box (blank: "New route"), unfocused, and stays put.
                     Every route dropdown follows OPS_ROUTE_ORDER (ops-common.js: by area, busiest first,
                     no headings; site routes matched by NAME; unlisted ones last). My Route's own list
                     still sorts by most stops.
ops-time.html        Time Clock (Sarge, 2026-12-29; ops-time.js has the sums and the rollers): punch in / out at now or a
                     time set on rollers (they open on a tap, so a scroll never changes a time),
                     summary/notes, hours by week (Monday-Sunday) or month, by the day a shift started. Total run
                     time: no breaks, no overtime (Sarge, 2026-12-29). Edit any of your own shifts, any age; add
                     (bottom right, beside Download), delete, Undo. The form opens mid-screen, once (centreEdit); closing
                     it puts the shift back where it was tapped. Pay is monthly: Sarge (admin; since 2026-12-30), Jim and Erin (office) never punch and are not listed, open on everyone's month and
                     Erin pays from the CSV (totals, then shifts). Table `time_entries`: PRIVATE, a person's own
                     rows; admin/office/manager read everyone's (sees_hours()), only admin/office change them
                     (is_office()): policies, not the page.
                     Never deleted (removed_at); every change in activity_log. Saves go through ops-db.js's
                     queue (time-new, time-edit: only the changed fields). On the clock past 16 h asks for the
                     real stop time and counts in no total. Every role has it: a tab ("Clock", with a
                     green dot on every page while on the clock: opsClockMark, dash-search.js) for the drivers,
                     in More for the rest.
ops-inactive.html    Inactive Accounts (nav: "Inactive"): every account off the source site's Assign list,
                     from customer_history.json (name, town, last pickup, gallons, how it ended), plus Assign-list
                     customers marked Inactive on the customer page. "Needs a reason": a Why? button per
                     unclassified account (ops-endings.js).
ops-endings.js       why an inactive business ended (Sarge, 2026-12-10): the picker asked by Edit info's Mark
                     inactive, the customer page's inactive band (Why? / Change why) and the Inactive page.
                     Saved on customers.end_reason/_detail/_next/_note/_set_on; --export-site-edits writes all
                     but the PRIVATE note to customer_endings.csv (a takeover's replaced_by too, as changed_hands),
                     and customer_eras.py uses it where customer_eras.csv gives no reason, only while the account
                     is inactive or dormant and not past a later pickup. Reopening clears it.
                     A typed 7 (closing) offers "Mark inactive…" on its bar (My Route, search's quick entry,
                     the customer page): ops-customer.html?inactive=<day> (closingHref) opens Edit info at
                     Mark inactive, Since that day, the Why? boxes showing.
route tasks          checklist rows on a route that are not pickups (route_tasks, db/schema.sql; the 7am reset and
                     the nightly never touch it; Sarge, 2026-11-14): a Tasks block at the top of My Route (ticked
                     there, never added there), "+ Task…" in Assign Routes' route list. Never in a route total. An unticked
                     task carries over ("from Wed") until ticked or removed (Remove only sets removed_at); a ticked
                     one shows to the end of that day. A "Barrel drop" task records a barrel delivery when ticked.
route note           (Jim's ask via Sarge, 2026-12-30) a note for a whole route: ⋯ > Route note on My Route's list
                     (drivers have no ⋯, so they only read it), a purple box at the top of the route. A route_tasks row
                     of kind route_note (routeNote, saveRouteNote, settleRouteNotes; ops-common.js). One rule, no options
                     (Jim, 2026-12-30): once ANY stop is logged on the route it is gone the next day; until then it carries
                     over. Only entries made AFTER the note was written count (route_tasks.created_at against
                     collections.entered_at, routeLoggedDay), so one written in the evening waits for the next run.
                     Clear route takes it too.
                     The route list's purple dot is one for both, a stop's Today note or this; this one's goes at the first
                     entry. In the list of all routes it swipes right to remove, by the stops' own swipe
                     (Undo after); the form's Delete does it too. No ✕, and nothing on the active route (Sarge,
                     2026-12-30).
ops-photos.js        customer photos (barrel, spot, lock): private bucket `photos` + table, members only. The phone
                     shrinks each to a 1600 px JPEG + 400 px thumbnail (free plan: 1 GB, no server resizing).
                     Added on ops-customer's Home tab and by My Route's Photo button; removed on ops-customer. Remove only hides
                     (`removed_at`): a theft photo is evidence. Videos too (Jim, 2026-12-30): MP4 or MOV as picked, never
                     shrunk, 50 MB at most (the free plan's limit), read only when opened. "+ Photo or video" on a theft
                     (today's on Home, any site one in Collections; My Route's button at a theft stop) ties it to that theft
                     (its client_id in the file's path, `theft-<client_id>/`, so a delete + Undo keeps it); it shows under PHOTOS as well. ops-customer's Collections tab edits/deletes
                     SITE pickups of any age (gallons, date, Theft + note), lists Oil Left ("Left: 75", editable), and
                     "+ Add entry" adds a pickup, theft or Oil Left for any day up to today (2026-11-16); Jamaal's
                     are fixed in Jamaal and arrive overnight.
```

**`projections.html` only displays `oil_projections.json`.** It never
recomputes a projection or re-derives a section — the maths lives once, in
`build_projection_table.py`, and a per-customer value the page needs is
exported there, not derived in the page (the header boxes only count and sum
exported rows). Rows show in the builder's order by default; the only
re-sort is one the viewer picks by clicking a column heading (`#` restores the
builder's order). The nightly runs that builder
after the scraper; a build failure is tolerated (the old JSON stays) and the
page warns when its `data_last_updated` no longer matches `oil_data.json`.
Its confidence bands come from the committed `analysis/customer_wape.json`, not
the gitignored backtest CSVs, so the nightly and a local run agree byte for
byte. After re-running those backtests, refresh it with
`python3 analysis/build_projection_table.py --refresh-wape` and commit it.

**Live test predictions are frozen.** `analysis/live_test.py` scores each new
pickup against the `oil_projections.json` the site was serving before it, so the
nightly runs it AFTER the scrape and BEFORE the projection build — swap those
steps and every pickup is scored by a file that already contains it. Never
rescore or edit old rows in `analysis/live_test_log.csv` (committed, unlike the
other analysis CSVs): they cannot be regenerated once the served files move on.
Only actual gallons are refreshed, from the scrape, plus any Oil Left the same day (actual =
pumped + left, the left part in `oil_left`; Sarge, 2026-12-02: the projection is what the barrel
holds). Oil Left is exported after the live test step, so a reading reaches its row the next night. `--backfill` rebuilds from
git history (first-parent `main`) and is a one-off. Each served file carries the
builder's `MODEL_VERSION` (since 2026-12-01), logged per prediction
(`model_version`, blank before); the page's "Current model" row scores only the
served version. **Bump `MODEL_VERSION` and `MODEL_NOTE` in every model-change PR**
(never for a data or display change), or the new model's pickups count as the old one's.

**The source site is read-only to us.** Jamaal belongs to a third party.
`jamaal_routes.py` and `oil_scraper.py` only GET. Never POST, and never request
an action page (`delete_routes.php`, `update_order.php`, ...): its forms load
without a login, so a stray request would change the real routes. A route
assignment stays until someone removes it, so "Today's Routes" means "currently
assigned", not today's. `planner.html` only adds exported per-customer figures:
a shared barrel counts once, and a held-out customer's average pickup is shown
as "typical", outside the projected total. Will-call and limited-data rows are
NOT held out there since 2026-11-02: their estimate is their projection.


**Addresses, notes, door codes and phone numbers never go in the repo.** They
live only in the shared database, behind the login (`customers.address`,
`customers.notes`, codes included), and the pages read them from there.
`customer_details.json` and `customer_notes.local.json` are working files the
nightly writes from the database and never commits; both are gitignored, and
`tests/ops_test.js` and `validate_data.py` fail if either is ever tracked.
Before 2026-10-24 `customer_details.json` WAS committed (addresses and cut
notes, no codes), so it is still in the public git history.

## Regenerating data

```
python3 supabase_sync.py --export-collections --since 2026-10-26   # the site's pickups (needs the secret key)
python3 oil_scraper.py            # reuses the committed CSV — no network
python3 analysis/build_projection_table.py   # after it: rebuilds oil_projections.json
```

The nightly builds with `--today`: the file is dated today (Vermont), not the
latest pickup, which lags after a day with no pickups (Saturday 2026-10-25's
file was dated Thursday, so My Route showed a 3-day-old figure). A plain local
run dates it to the latest pickup, so it matches the nightly only on a day
that had pickups.

A plain run rewrites the CSV, the Excel report and both JSONs, and is
idempotent. `.github/workflows/nightly-update.yml` runs the site export and a plain
run (`--rescrape` until the cutover) at 1:50am
Vermont time, started by the database's pg_cron (`dispatch_nightly`, db/schema.sql;
Sarge, 2026-12-10: GitHub's 07:00 UTC schedule ran 9-15 h late). That schedule stays
as a fallback and its "due" job skips it once the database's run that day succeeded or is running.
It commits straight to `main`, so expect a data diff most mornings.
Its steps carry on when they fail, so one never blocks the commit; since
2026-11-15 each step that matters after the cutover records its failure, and
the last step ("Report failed steps", after the commit) fails the run so
GitHub emails. A new failure-tolerant step must record its failure too
(`tests/nightly_alerts_test.py` fails otherwise).

## Rendering rules

Every glitch fixed on 2026-12-01 (a saved stop flicking back to plain, a keyboard popping up and
dropping, typed gallons vanishing, the page jumping on Save) came from one of these broken.
`tests/rendering_rules_test.js` checks each where it can; the save race itself is replayed with a
fake database in `tests/ops_db_test.js`. The tests cannot see a page move: check in a browser.

- **A remote redraw never overwrites an unacknowledged local write.** A database read returns the
  rows as they were when it BEGAN. Every local write bumps `opsWriteGen` (made and acknowledged);
  a read's rows are used only if `opsReadIsStale(mark)` is false, else it reads again. A new write
  path sent straight to the database (not the queue) goes through `opsDirectWrite`.
- **A save error never stops anyone** (Sarge, 2026-12-30: a lost edit or pickup is better than a delayed
  app). A change the database refuses, or fails 5 times while it answers reads (`OPS_STUCK_TRIES`), is set
  aside with no warning, the rest go on, and the page redraws from the database. No signal or an outage
  drops nothing. `?debug` on an Ops page shows what that device set aside (Review, Try again).
- **No redraw nobody asked for lands while someone types or holds.** `opsRefresh` checks
  `opsRefreshWhenFree()` before it reads AND when its rows arrive; a page with gestures defines
  `opsGestureBusy()` and calls `opsGestureDone()` when the finger lifts.
- **A redraw that must happen keeps what the person is doing:** wrap it in `opsRedraw(draw)`
  (focus, cursor, typed-but-unsaved boxes, by id or form + name, and by `data-pick` line). Live
  updates, timers and late loads (photos, older pickups) all go through it.
- **Redraw only the part that changed while it is in use:** a bar or form being used is patched
  with `opsPatch(el, html)`, never `innerHTML`; a timer's end removes only its own bar
  (`undoExpired`).
- **Long lists redraw by line:** Assign Routes' list replaces only the lines whose markup changed
  (`drawnList`), none when nothing did; a full rebuild of ~600 lines held up taps (Select all).
- **Focus never scrolls:** `opsFocus(el)` (or `focus({ preventScroll: true })`); never plain `focus()`.
  Never focus a box straight after a dropdown choice ("+ New Route…"): iPhone's closing picker takes
  the keyboard down again. Show the box; the person taps it.
- **Nothing moves when data or a status arrives:** a line filled late keeps its height from the
  first paint (`.last-updated`, `.page-name[data-named]`, `#nav:empty`, `html.ops-member #banner:empty`); status text
  never wraps (the banner is one 29px line; the name gives way first). Anything read AFTER the first draw
  (Call ▾'s numbers, stop photos, a customer's other phones, endings) starts from this device's last copy
  (`opsLateKept` / `opsLateKeep`, ops-db.js; cleared by Sign out) and redraws only if it changed (Sarge, 2026-12-30);
  photos of stops just assigned are read ahead (`opsPhotosAhead`).
- **A tap that opens a page answers at once** (Sarge, 2026-12-17): iPhone keeps the old page up until
  the new one has drawn, so a search row tapped into the customer page sat there with no sign of the
  tap. A row that opens a page goes grey 70 ms after the touch and stays grey until the page leaves
  (`OPS_PRESS` / `data-press` + `.ops-pressed`, ops-common.js; `touch-action: manipulation`). A tap that
  turns out to open nothing calls `opsPressClear()`. `?debug` on ops-customer.html logs each load stage
  in ms, and ms since the tap (`opsPageMark`).
- **A tap acts on the lift, once:** ticks on `pointerup` (a scroll cancels the pointer); a press
  that logs something ignores a repeat within 1.5 s.
- **Boxes on a phone are 16px or more** (an iPhone zooms in on smaller ones).
- **A search box with matches below it stays above the keyboard:** `opsKeyboardLift` (ops-common.js;
  My Route's "+ Add stop" and its list's stop search, 2026-12-10). The keyboard is not up yet when a box
  is focused, so a box near the bottom looked visible and was then covered. As the keyboard rises the
  page moves up JUST enough for the box + ~3 matches (Sarge: the box at the very top was too much of a
  lurch); a short page gets only the missing pixels below it; the matches run down the page, never in
  a scroll box of their own. A new search box like it calls it too, and `opsKeyboardDone()` when it closes.
- **No signal is not signed out, and no answer is not an empty table** (2026-12-30): `getSession()` returns no session
  AND an error when the hour-long login lapsed in a dead zone (`opsDbSession`, `gateMember`: work on, offline); a read
  with no answer keeps the page's copy (`opsFetchRows`' fallbacks are only for a missing table or column).
- **Going Back can show a page the phone kept whole**, its queue and store as it left them: `opsPageShown` reloads it when
  this device's copies have moved on, or its next save drops the other page's.
- **A box for a stop is named by its customer id**, never its place in the route, and `renderDriver` keeps unsaved gallons.
- **A new bottom-fixed bar uses the safe-area inset** (see `.ops-assign-bar`) **and `--foot-gap`** (or `--ops-lift`,
  which includes it): an iPhone can leave the page shifted after its keyboard closes, and a bar at `bottom: 0` then
  sits mid-screen (Jim, 2026-12-30). `foot-bar.js`, on every page, measures the shift. A box is blurred before a
  redraw that removes it.

## Rules that are easy to break

**Changed a .css or .js a page loads? Run `python3 asset_versions.py`** and commit the
pages with it. Every page's own file link carries a content fingerprint (`ops.css?v=cd13d451`)
because GitHub Pages lets browsers keep files 10 minutes or more: on 2026-11-19 Jim's phone drew
the new My Route with the old ops.css. `tests/asset_versions_test.js` fails while one is stale.

**Retention is counted in businesses, not accounts.** A source-site account is
a barrel at a place; when a restaurant closes and the next tenant keeps the
barrel, both run on one account. `customer_eras.csv` (committed; names, dates,
reasons and public links only) splits an account into eras at their `end`
dates and says how each ended: `lost` (still open, stopped using us: the only
churn), `dropped` (we closed the account: not churn, its own line; Sarge,
2026-12-08), `idle` (still ours with a barrel out, or bringing oil to the shop, but
too little to collect: not churn, its own line, current again on a pickup; Sarge,
2026-12-10), `closed` (also a place that stopped frying: no oil to collect is not
churn; Sarge, 2026-12-07), `changed_hands` (a successor took the site and is our
customer), `moved`, `continued` (duplicate account or a partner leaving a
shared barrel), `non_recurring`. An ended era nobody classified is `unknown`,
never lost. `moved`/`continued` chain eras into one business across accounts.
Churn = lost / businesses active on 1 January (Sarge, 2026-11-03); the
"to" figure adds unknowns and moves we did not follow. Reviewed by Sarge
2026-11-03 for the slash-name handovers; Jim classified the rest on
2026-12-07 (his "Closed" sometimes meant "closed to us": web-check it first). `validate_data.py` (section H) fails on a bad row, on a pickup
outside every business, and on a `HISTORY_STARTS` date that starts no era (the
projection builder still keeps its own copy; moving it onto the registry would
change ~25 customers' projections, so it is a model change, not done).

**`EMPTY_QTYS = {0, 1, 2, 3}`** (`oil_scraper.py:36`). Quantities 0–3 mean
"nothing collected" — 2 is the sign-up call (the day Jim enters a new client;
nothing to do with fullness), 3 is a barrel delivery. **4 is NOT
excluded**: it is a data-entry quirk that counts as exactly 4 gallons and is
never rounded up. `validate_data.py` fails if either changes.

**7 is a closing code from 2024-05-01** (Jim, 2026-11-20): the last entry he
makes when an account closes or stops. `CLOSING_QTY`/`CLOSING_FROM` and
`is_non_pickup()` (`oil_scraper.py`; copies in `supabase_sync.py` and
`analysis/backtest_steady_rate.py`, the first asserted by
`tests/export_collections_test.py`). It goes to `oil_non_pickups.csv` beside the
0-3s, never a reset, shown as "Closing". A 7 before 2024-05-01 stays 7 gallons
(a mix of real small pickups and possible closings). `EMPTY_QTYS` is unchanged.
On the site a typed 7 saves as 7, shows as "Closing" and is in no total
(`isCodeQty`, ops-common.js); a bar says it does not set the customer inactive
(the customer page's status does), with Undo (Sarge, 2026-11-20). So a real
7-gallon pickup cannot be entered as 7.

**On the site the codes have names, never numbers** (Sarge, 2026-11-14): Empty,
Sign-up call, Barrel delivery (`codeText`, ops-common.js); a source-site 0 is
hidden. Underneath they are still the 0-3 in `collections.gallons`. A typed 0
or 1 saves as 1, a typed 2 saves with a "Did you mean 1 (empty)?" bar, a typed
3 closes the stop as a delivery. My Route's Barrel drop button (and a ticked
Barrel drop task) saves a 3 with `collections.extra`, BESIDE the day's entry:
it never closes the stop, and `todaysCollection` skips it.

**Dropped from totals is not thrown away.** Since 2026-10-05 every 0–3 entry is
kept in `oil_non_pickups.csv` (merged on each `--rescrape`, like the capacity
cache). A 1 means the truck checked and found the container empty, so the
projection restarts its oil clock at the latest `RESET_QTYS` entry after the
last pickup — the rate itself is unchanged. **A 0 is not an empty check:
Jamaal writes it itself, never a person** (Jim, 2026-10-29; one appeared when
he reactivated a customer), so `RESET_QTYS = {1}` since 2026-10-29; see the
comment at `oil_scraper.py` `RESET_QTYS`. 2 (sign-up call) and 3 (barrel
delivery) are kept but not used yet. The builder keeps its own copy of
`RESET_QTYS`; `validate_data.py` asserts the two match. Never put a 0–3 into
`oil_collections_raw.csv`: `backtest_steady_rate.load_pickups` refuses it.

**A missing month is a real zero, not missing data.** Months with no pickups
produce no row at all. Southern Ski Slopes has never had a 12-row year — it
shuts down in summer. Never use "has 12 months of rows" as a completeness test;
use "is a past calendar year".

**Regions overlap and are not exhaustive.** Region totals sum to MORE than
`all_time_total` while also excluding the catch-all bucket (`Falcor`, `Other` before 2026-11-30). The overlap is
deliberate and is now entirely the theme regions': `Ski Slopes`,
`South/Ski Combined`, `Summer Snack Stops` and `Winter/Summer Combined`
are overlays drawn from customers who also sit in their own geography, and
`South/Ski Combined` is built from the South and Southern Ski Slopes rules.
There are FOUR of them — `THEME_REGIONS` is the list, and this file named only
three until 2026-09-21. `Perrigo` is id-based too but is NOT one: it is
exclusive, so it ranks among the geography instead of being pinned after it. No geographic town belongs
to two regions any more — Newport City was in both Northwest and
North-Northeast until Jim made it North-Northeast only on 2026-09-20, and
`EXPECTED_SHARED_TOWNS` in `validate_data.py` is empty as a result, so any new
shared town warns. All of it is asserted in `validate_data.py`. Do not "fix" it.

**The catch-all `Falcor` is not the count of unassigned customers.** Called `Other` until
Jim renamed it on 2026-11-30 (`OTHER_REGION`, `oil_scraper.py`; exported as `other_region`,
which every consumer reads). It means matched NO
region at all (`oil_scraper.py:953-955`), theme regions included, so a customer
with no geography but a theme tag never reaches the bucket and the dashboard's
figure reads low. On 2026-09-21: 13 in `Other`, but 17 with no geographic
region — Arlington, Pittsford, Rockingham and Roxbury were masked by
`Winter/Summer Combined` + `Summer Snack Stops`. Five of the 17 are
out-of-state and will never take a Vermont region, so the list actually worth
sending Jim was 12. To count them, subtract the union of the non-theme regions
from the roster; do not read `Other`.

**Theme regions are not places.** They are listed in `THEME_REGIONS`, exported as
`theme_regions`, pinned after every geographic region in the display order, and
left out of the homepage's Top Regions — where they would rank beside the
regions they are drawn from. Membership is by customer id, never by name match:
"Winooski" contains "ski" and "Blodgett" contains "lodge".

**Region membership is config, not code.** `REGION_TOWNS` in `oil_scraper.py`
maps a region to official town names, matched on the normalised `geo_town` with
a fallback to raw `city` (that fallback is what reaches out-of-state places like
Plattsburgh). Add a town there and every consumer follows. Town spelling
variants belong in `GEO_TOWN_NAME_MAP`, not in the region config.

**Region rules are additive — except one (and the customer page's Region).** A row takes EVERY label it matches,
so adding a town to a region can never remove a customer from another.
`REGION_EXCLUDED_IDS` (`oil_scraper.py`) is the single subtractive rule: it
keeps named customer ids out of a town-based region they would otherwise match.
Today it holds only Perrigo (customer 423), split out of Northwest on
2026-09-21 because a bulk on-demand account was 54% of that region and made its
numbers a reading of one contract rather than a route. Milton stays in
Northwest for its six other customers. If an exclusion is ever dropped without
dropping the id-based region that replaces it, the customer silently rejoins
and the region inflates — so it is asserted from the EXPORTED membership by
`REQUIRED_CUSTOMER_REGION` and `FORBIDDEN_CUSTOMER_REGION` in
`validate_data.py`, not from the config that produced it.

**The source site's City field is often wrong; correct it by id.** Many
customers carry City "Burlington" whatever their real town (Erin and Jim,
2026-11-01). `CITY_TOWN_BY_CUSTOMER` (`oil_scraper.py`) sets the official
town by customer id, and the county follows it; `OUT_OF_STATE_BY_CUSTOMER`
does the same for out-of-state customers (`Place, ST`, used in place of the
raw city for region matching). Ids and town names only, never an address.
Since 2026-11-02 a town picked in the customer page's Edit does the same job
without a code change (`customer_edits.csv`) and beats both registries; the
county comes from the town map's own county code when `COUNTY_MAP` lacks the
official name (eight Barre/Rutland/Saint Albans Town customers were "Unknown" until then).
Check each town against an address first (the private lookup files, the
site's page, or its map position): two guesses from names alone were wrong on
2026-11-02. The raw `city` column stays as scraped. The town to SHOW is the
roster's `town` in `oil_collections.json` (official town, else the out-of-state
place, else the city); the projection builder copies it into
`oil_projections.json`, which is where the Ops pages and the planner read a
customer's town (falling back to the source site's Assign-list city for a
customer with no projection row).

**A customer added on the site (negative id) is a full customer** (Sarge, 2026-12-29, the Barn at
Peacefield: no Region field, in no region). Every page offers it what any other gets; never gate a
feature on `id > 0` (`tests/ops_db_test.js` fails if one does). Its edits save to the same row
(`opsSaveCustomer`; its own `name`/`city`/`capacity`, since there is no source site to follow), and
`opsPatchCustomer` keeps the store's copy in step. With no pickup it has no projection row, so
`opsRegionsOf` (ops-common.js) places it by town from `town_regions` (`REGION_TOWNS`, exported in
`oil_data.json` and `oil_projections.json`). Ask that function for a customer's regions, not `row.regions`.

**Barre is one town in labels, two on the map.** `townLabel()`
(`dashboard-utils.js`, inline copy in `index.html`) shows Barre City and Barre
Town as "Barre" in every town list and label; `town.html?town=Barre` covers
both. The map, the data and the region config keep the official names.

**Excel sheet names reject `/`.** Region display names contain slashes, so
`region_sheet_names()` sanitises them. Never pass a display name to
`sheet_name=`.

**The projection formula exists twice.** `compute_projection()` in
`oil_scraper.py:926` and `regionProjection()` in `region.html` — the second is
per-region, which the export does not provide. If one changes, change both.
Both are commented to say so.

**`render()` in region.html runs exactly once** and its three Chart instances
are never destroyed. `updateRegionCustomers()` must never call it, or the charts
leak. Anything re-rendered on a filter change must be scoped to its own element.

**`index.html` does not link `dashboard.css`.** It keeps a duplicate inline copy
on purpose, so the homepage cannot be broken by a shared-stylesheet edit. A
change meant for every page goes in both. `dashboard.css` is shared by the other
five, so prefix new classes distinctly.

**Capacities come from the source site; fix them there — or on the customer page.**
Since 2026-11-02 the customer page's Edit sets a capacity that beats the
source site's (`customer_edits.csv`, above); never hand-edit either CSV. Each customer page
shows `Capacity:` and `Periodicity:`; every `--rescrape` (so every nightly)
rewrites `capacity_cache.csv` from them. Never hand-edit the cache: a wrong
capacity is corrected on the site and arrives overnight. The write is a merge —
a page that fails to load, or shows no Capacity label, keeps its old row, and
if most pages lose the label the file is left alone. Until 2026-10-01 nothing
refreshed it: the April 2026 snapshot was 47 customers out of date, including
27 with no capacity at all.

**Shared barrels: the full barrel capacity goes on EVERY member.** Some
accounts share one barrel, and each records only its own share of the gallons
(Three Penny/Namaste split 67/33 on every pickup). Convention agreed with Jim
on 2026-10-06: each member lists the WHOLE barrel's capacity on the site, and
the split lives in the names — for people; no code reads a % from a name.
`SHARED_CONTAINERS` in `analysis/build_projection_table.py` (keyed by id)
folds each group into one row under its lowest id: gallons summed by date,
capacity = the members' common value, flagged while they disagree. Never add
member capacities together — some were per-share, some full-barrel.
`HISTORY_STARTS` there restarts a renamed account's history for a new owner
(JJ's on the old Langdon Street Tavern account, 2026-09-22; Mad Moose on the
old Blue Stone account, 2026-01-01 — opened 2025-12-26). Renames in either
registry are flagged on the row, never fatal, so they cannot stop the nightly.

**The projection model's rules live in `analysis/CLAUDE.md`** (overrides, the ladder, will-call
and limited-data estimates, closers): it loads whenever you work in `analysis/`. Read it before any
projection change, along with `analysis/README.md`.

## Checks

```
python3 validate_data.py          # ~82 checks on the generated data
python3 check_town_mismatches.py  # town names vs the GeoJSON; exits non-zero on a real mismatch
node tests/run_all.js             # every front-end suite; see tests/README.md
python3 tests/run_checks.py       # all of the above + the Python tests, side by side (~30 s)
```

GitHub runs `tests/run_checks.py` on every PR (`pr-checks.yml`).

One standing warning, a town configured ahead of its first customer:
`Northwest:Alburgh`. (The check reads towns through `region_key`, so an
out-of-state place such as `Berlin, NH` counts as matched.) Expected. (`Route 7:New Haven` cleared on 2026-11-02, when
Tourterelle was moved there.)

**The tests cannot see layout.** They evaluate the real functions and templates
against real JSON, which catches broken maths and markup, but every layout
problem in this project was found by opening a browser. Connect Claude in Chrome
early rather than trusting a green suite.

## Run safeguards (Sarge, 2026-12-13)

- The nightly's retries at 4:30 and 6:15am Vermont live in Supabase, not in any workflow file: pg_cron jobs `nightly-retry-430` and `nightly-retry-615` calling `public.dispatch_nightly_retry()` (source in db/schema.sql; see them with `select * from cron.job`). A retry skips itself when a run that day already succeeded.
- A nightly whose "Export site collections" says "nothing written" refused on purpose: the database held under 90% of the pickups published for the last 90 days (`export_collections`, supabase_sync.py). The last good data stays up and the run fails, so GitHub emails. If many were really deleted on the site, run the nightly by hand with "Allow fewer pickups" ticked. (Until the cutover the scrape had this check: `check_customer_lists` / `check_pickup_window`.)
- The live site is checked after every Pages deploy and every hour (site-check.yml, Sarge 2026-12-14). A deploy is caught by a push to main, by a dispatch at the end of each workflow that commits data (a push made with the workflow token starts no workflow), and by the end of the Pages run where GitHub sends that event (it did not for the Dec 14 merge): `site_check.py --live` fetches every top-level page, script, style and data file and compares it byte for byte with the repo. Broken files get one republish (at most twice in three hours) and the run fails, so GitHub emails. Every workflow that commits runs `site_check.py --local` first, so an empty or unparseable site file is never committed. Why: on Dec 14 a deploy that reported success served six files empty for half an hour. The app's service worker (sw.js) also never keeps or serves an empty file.
- requirements.txt is pinned on purpose; raise versions in a PR. watchdog.yml fails (and emails) when the nightly goes 26 hours without a success, usually an expired `github_dispatch_token`. NEVER delete that token: the nightly, its retries and the edit rebuild all start with it.

## Working here

Feature branch off current `main`, stage by name, PR, merge. Never commit to
`main` directly — and note that `gh pr merge --delete-branch` drops you back
onto `main`, so re-check the branch before the next commit.

**Before every merge** (Sarge, 2026-12-30; merging deploys, and GitHub does not block a failing PR):

1. Run the `code-review` skill on the branch's diff against `origin/main`: medium, or high when it touches
   saving (`ops-db.js`), `sw.js`, `db/schema.sql`, sign-in, the workflows or the projection model. A change
   to docs or comments only skips this step.
2. Fix the real bugs it finds that this change caused. List older bugs, and anything left unfixed, for Sarge;
   do not widen the PR. No general cleanup: `/simplify` only when Sarge asks.
3. Run `python3 tests/run_checks.py` and push.
4. Wait for GitHub on the latest commit: `gh pr checks <number> --watch`. Merge only when it passes. "No checks
   reported" is not a pass: if none shows after two minutes, look at `gh pr view <number> --json mergeable`.
   GitHub starts no checks on a CONFLICTING PR: merge `origin/main` into the branch (regenerate data files,
   never hand-merge them), then steps 3 and 4 again. If a failure is already on `main`, say so and ask Sarge.
5. Tell Sarge in a line or two what the review found, and what still needs a phone or browser check.

This says how to merge, not when: Sarge's go-ahead is still needed.

A new file and whatever references it belong in the same commit; the data files
and the config that generated them likewise.

**Stage explicitly, and verify the staged set in a separate step.** `git checkout
<branch> -- <paths>` and `git rm` both leave their changes STAGED, so a later
`git add` for a different commit silently inherits them and one commit swallows
the other's files. Check `git diff --cached --name-only` before committing, in
its own command — printing it inside the same chain as the commit is too late.

## Open follow-ups

Questions raised by the data and still waiting on Jim: `analysis/ROADMAP.md`, "Open follow-ups for Jim".

## People

**Jim** sets business direction, including the regional taxonomy. His groupings
are the source of truth for what a region means; when he names some towns and
omits others, ask rather than assume the omission is deliberate.
