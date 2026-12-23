# StoneAnchor — Growth & Robustness Plan

Started 2026-07-30, last updated 2026-12-22. This is a living planning document —
update it as decisions get made or priorities change, rather than keeping that
context only in chat history.

**The goal (as of 2026-10-24):** get StoneAnchor ready to roll out to other
buildings at other companies — more robust, faster, and feeling like a real app.

## Where things stand today

- **The site:** `index.html` plus companion files (`js/` for each tab's logic,
  `css/styles.css` for the look). No build step — opens directly in a browser.
- **Hosting:** free on GitHub Pages, at `my.stoneanchor.app` (custom domain, set up 2026-10-28).
  Every push to the `main` branch goes live within a minute or two — there's
  still **no test copy of the site**.
- **Data:** Supabase (database + logins + file storage), project
  `yjrcosafkymedmownfny`, on **Supabase Pro since 2026-11-30 — automatic daily database backups, kept
  7 days** (files in Storage are not included). The
  GitHub repository is public, so the database's permission rules (RLS) are the
  only thing protecting the data — see `docs/SECURITY-AUDIT.md`.
- **Server-side jobs (Edge Functions):** `asana-proxy` (talks to Asana for the
  page), `contract-alerts` (daily contract expiration email), `compliance-alerts`
  (daily compliance reminder email), `manage-users` (Admin tab invites), and
  `work-order-stats` (hourly work order history + monthly email). What runs
  when, and how to tell if one stopped: `docs/RUNBOOK.md` → "Scheduled jobs and
  emails". Claude can deploy these directly via the Supabase CLI.
- **Email:** sent through Resend, still on its test sender
  (`onboarding@resend.dev`). Until a domain is verified (step 2 below), Resend
  only delivers to the address that owns the Resend account — other Admins may
  not receive the monthly reports, compliance reminders or contract alerts.
- **Everything is built for one company.** Admins see every building, there's a
  single Asana connection shared by all buildings, and some Cove Point–specific
  details are written into the code (e.g. the Asana section names for CapEx
  to-dos in `supabase/functions/asana-proxy`).

## Current plan — build order agreed 2026-12-22

**The full plan is in `docs/BUILD-PLAN.md`.** It replaces the "Next up" list
below as the plan of record. Goal: a new building set up in one working day with
no code change, running to the same standard as the current five (four Lionel
Partners buildings plus Barton Creek, which belongs to Appian).

1. ✅ Fix what's there (done 2026-12-22): due dates, false "All Clear", Staff jobs, failed-job alert email (`job-watch`)
2. Safety net: ✅ off-site backup live 2026-12-23 (files hourly, data nightly, locked 90 days in Cloudflare R2, `offsite-backup`); two-step logins still to do
3. Compliance proof and notices: certificates, owners, missing-date and missing-proof notices, ALIC copies owed, inspector packet
4. Equipment at full capacity: building equipment, PMs linked to equipment, depreciation and replacement forecast
5. New building templates and spreadsheet import
6. Emergency preparedness plan (with the installable, works-offline app)
7. Vendor coverage: primary, backup and gaps by region
8. Backup operator
9. Readiness view

Side project, running alongside: **"Claire,"** an executive assistant on
Taylor's Lionel Admin login only. Phase 1 ✅ LIVE 2026-12-23: an "Ask
Claire" chat that reads, never changes, typed or spoken, answers read aloud
in the most natural voice the device has (with a Voice menu); "Give me a
rundown" is one suggested question.

The "Smaller known issues" below still apply. Staff jobs and unpausing the Test
copy are now part of steps 1 and 2.

## Earlier plan of record (2026-10-24)

Agreed order, 2026-10-24. Each step makes the next one safer. Steps 1, 2 (domain),
3 (Supabase Pro) and 4 (multi-company) are done; the installable app is now part
of step 6 of the current plan, and the staging copy is StoneAnchor Test.

### 1. Treat Asana work order names as plain text — security fix — ✅ Done 2026-10-24

Work order names, room-turn notes, building names and error messages are now
shown as plain text, so text from Asana can never run as code in the
dashboard ("cross-site scripting"). See the done log.

### 2. Own domain name + installable phone app — domain ✅ done 2026-10-28, app next

**Domain done:** the product is now **StoneAnchor** (renamed from Property Pulse
on 2026-10-28; "Tendwell" was considered first, but tendwell.com was taken).
`stoneanchor.app` was bought through Cloudflare, which also runs its DNS. The
dashboard lives at `my.stoneanchor.app` (GitHub Pages custom domain, HTTPS on),
and the old github.io link forwards there. The plain `stoneanchor.app` is kept
free for a future public front page. Emails send from `reports@stoneanchor.app`
once the domain is verified in Resend, which lifts the limit where only the
Resend account owner received them. stoneanchor.com belongs to someone else
(parked since 2007), and we're not pursuing it.

**Being findable online:** a domain alone won't put StoneAnchor in search
results — the dashboard is behind a login, so search engines can't see it. That
needs a simple public front page (what it is, who it's for, a sign-in button).

**Installable app ("Progressive Web App"):** add an app icon, app name, and a
small file that makes the site load fast. People open the site and tap "Add to
Home Screen" — it gets its own icon and opens full-screen like a normal app. No
App Store, no $99/year Apple fee, no review process. If App Store / Google Play
listings are wanted later, the same site can be wrapped into a store app.

### 3. Safety net: staging (test) environment + Supabase Pro

**Staging:** a second, separate copy of the site — a second Supabase project
holding sample data, plus a second web address — where changes get tried out
before they touch the real site. Changes get tested there first, then promoted
to the real site once confirmed good.

**Supabase Pro (~$25/month): ✅ done 2026-11-30.** Daily backups confirmed
running (one every night around 12:30am Eastern, kept 7 days). Leaked-password
protection: see `docs/SECURITY-AUDIT.md` #7. Note: all projects share one Supabase
organization, so each *extra* project that is switched on (StoneAnchor Test,
RopeAndRoute — both paused today) adds about $10/month while it's running.

**Why before step 4:** step 4 rewrites every permission rule on live data.
That should be proven on a test copy first, with backups in place in case
anything goes wrong.

### 4. Company level above buildings (multi-company)

The biggest change on this list. **Planned in full in `docs/archive/MULTI-COMPANY-PLAN.md`
(2026-10-28)** — decisions made, the step-by-step order, and how it gets
tested. That file supersedes the notes and open questions below. What it involves:

- **A "Company" layer:** buildings and users belong to a company; nobody ever
  sees another company's data. Taylor sits above all companies as the overall
  owner.
- **Company admins:** someone at each company who can invite and manage their
  own staff without Taylor doing it.
- **Per-company settings instead of code:** each company's own Asana
  connection and Asana section names; each building's time zone (the work
  order history currently assumes Utah time for every building).
- **Every permission rule rewritten** to separate companies from each other.

Questions for the planning session:
- Who are the customers — separate property management companies, each with
  their own Asana account?
- How does a new company get set up — Taylor sets it up, or they sign up?
- Will companies be charged, and how?
- What's the agreement with them about their data (privacy, terms of use)?
- Should the code stay in a public GitHub repository once outside companies'
  data is involved? (Free hosting options exist for private repositories too.)
- **The Asana question — the biggest one for market size.** Today every
  customer would need Asana, set up exactly like ours. Options: (1) stay
  Asana-based but let each company map its own Asana setup (recommended
  starting point, 2026-10-24); (2) build StoneAnchor's own simple work order
  system so Asana isn't required; (3) connect to several systems (Asana,
  AppFolio, etc.). Test with one or two friendly companies before deciding.

**Name:** **StoneAnchor** (since 2026-10-28). `stoneanchor.app` is for a future
public page and `my.stoneanchor.app` for the dashboard.

### Smaller known issues (fix along the way)

- ✅ **Staff jobs** (done 2026-12-22, build plan step 1c): every Staff login
  has a job, which decides what it sees and whether it gets the 6 AM email.
  Findings 20–22 in `docs/SECURITY-AUDIT.md`. The 6 AM email is still switched
  off for CP, VCH and VDR (Admin → Facilities), so their maintenance leads
  get it only once those are switched on.
- **Executive login on Lionel Partners:** Taylor's Executive login
  is also an Admin of Lionel Partners, so Taylor gets two
  copies of each Admin email (one per login). Harmless; tidy up if it's annoying.
- **Housekeeping changes of 2026-12-03 not yet checked in a browser:** real-day
  and real-person cleanings, the PRN button, the Quick pick tick box, the
  Print / PDF calendar and daily schedules all went live tested only in code
  and with database checks. Run the test steps from that session.
- **Printing future weeks** of the housekeeping calendar fills in those weeks'
  scheduled cleanings ahead of time (as clicking forward on the board already
  does). Not harmful, just worth knowing.
- **Phone Back button** should go to the previous screen, not leave the site
  (parked since 2026-11-16).

- **Counting limits:** the "Avg Days to Complete (30d)" number on each card,
  and the Room Turns lists, only ever look at the first 100 items Asana sends
  back. A busier building would quietly get wrong numbers. (The work order
  history table counts everything correctly — this is only the cards.)
- **Consistent look:** colors are now one system (done 2026-10-24). Still to
  do: fonts (three typefaces, including a typewriter-style one in ~40 places),
  and a clear "loading / failed — try again" state on every tab.
- **Graph's dashed "net" line:** the dotted line on the work order graph is a
  running total that's capped at zero, so it usually sits flat on the bottom
  and doesn't tell you much. Either make it meaningful or remove it.

## Done log

### 2026-10-24 (later) — Security fix, new colors, compliance emails, contract alerts fixed
- **Asana text shown as plain text** (roadmap step 1) — verified with a booby-
  trapped task name that ran code before the fix and doesn't after.
- **New color system** (green and gold): one brand color, a colorblind-checked
  gold/green pair for charts and CapEx, and status colors used only for
  good / watch / problem. All defined once at the top of `css/styles.css`.
- **Daily compliance reminder email:** every morning, each Admin gets one email
  per building with compliance items overdue or due within 7 days.
- **Contract expiration alerts fixed** — they had never successfully sent. The
  job read a vendor column removed in the multi-community change, and sent one
  message to all Admins at once (rejected under Resend's test sender). Now
  reads `vendor_properties` and emails each Admin separately; a contract only
  counts as alerted once someone actually received the email.
- `docs/RUNBOOK.md` now lists every scheduled job and how to tell if one stopped.

### 2026-10-24 — Work order history, faster trend chart, backups of the history
- **Trend chart now loads in about a second** instead of waiting on Asana. A new
  `work-order-stats` Edge Function saves one row per building per day (added,
  completed, open, overdue, days-to-complete) into the `work_order_daily_stats`
  table, every hour. Two years were rebuilt from Asana's records; those rebuilt
  days are marked "≈" on screen and "Rebuilt from Asana (estimate)" in files.
- **History section under the chart:** four headline numbers that follow the
  chosen range and compare with the period before, then a month → week → day
  list that opens one level per click.
- **Fixed:** the chart's range buttons were being reset by the CapEx / Admin tab
  toggles, which broke the chart's next load.
- **Download history button** (Admins and Editors): the building being viewed,
  for a chosen time range, as an Excel file.
- **Monthly email:** on the 1st of each month, every Admin gets one email per
  building covering the month that just ended, with an Excel file attached.
  First real run: 2026-11-01. Check the second Admin actually receives theirs
  (see the email limit under "Where things stand").
- Details: `supabase/fixes/2026-10-24-a-*.sql` and `-b-*.sql`.

### 2026-07-30 to 2026-09 — Foundations
- **Supabase CLI access** — Claude can push database and Edge Function changes
  directly instead of Taylor copy-pasting into the Supabase website.
- **Code split into files** (`js/shared.js`, one file per tab, `css/styles.css`)
  — no behavior change; makes each tab safer and cheaper to change.
- **Permission (RLS) audit** — see `docs/SECURITY-AUDIT.md`. Six issues found and
  fixed; leaked-password protection deferred (needs Pro).
- **Error tracking (Sentry)** and an incident guide (`docs/RUNBOOK.md`).

## Cost roadmap

| Item | Free tier limit | Cost once you outgrow it |
|---|---|---|
| Supabase Pro plan | — | ✅ On since 2026-11-30. ~$25/month — **daily backups**, removes the "project pauses after a week idle" risk, unlocks leaked-password protection (`docs/SECURITY-AUDIT.md` #7), raises every limit below |
| Database size | 500 MB | Included up to 8 GB on Pro. The work order history adds only a few hundred KB a year — not a concern |
| File storage (contracts, receipts) | 1 GB | Included up to 100 GB on Pro, then ~$0.021/GB/month — the one to actually watch, since PDFs/photos add up faster than data rows |
| Bandwidth ("egress") | 2 GB/month | Included up to 250 GB/month on Pro, then ~$0.09/GB |
| Outgoing email (Resend) | Free for a few thousand emails/month | Fine for now; needs a verified domain (step 2) to reach every Admin |
| Custom domain (step 2) | — | ~$12–20/year |
| Apple App Store listing (optional, later) | — | $99/year — not needed for the installable web app |
| Error monitoring (Sentry) | Free tier | Likely $0 for a while |

**The real trigger point isn't storage — it's backups.** Upgrade to Pro before
other companies' data is on the system, not when a storage number turns red.

## Reusable prompts for future sessions

- *"Make the site an installable app (home-screen icon, full-screen, fast to load)."*
- *"Set up a staging Supabase project and staging deployment, and describe how to
  promote a tested change to production."*
- *"Let's plan the company level above buildings — walk me through the questions
  in docs/ROADMAP.md step 4."*
- *"Pull current Supabase storage and database usage and tell me how close we are
  to the free-tier limits."*
