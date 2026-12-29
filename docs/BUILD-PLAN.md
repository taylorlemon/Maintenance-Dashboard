# StoneAnchor build plan

Written 2026-12-22 from the build brief of 2026-12-21 (Taylor L.), with the changes
Taylor agreed the next day, and updated the same day for the brief's revised
version, which added the executive assistant side project ("Claire"). This is the working plan. `docs/ROADMAP.md` points here.

## The goal

A new building can be set up in StoneAnchor in **one working day, without a code
change**, and then runs to the same standard as the current five.

**The five buildings today:**

| Building | Company | State |
|---|---|---|
| Cove Point (CP) | Lionel Partners | Utah |
| Valencia at Cottonwood Heights (VCH) | Lionel Partners | Utah |
| Draper (VDR) | Lionel Partners | Utah |
| Valencia at the Lakes (VATL) | Lionel Partners | Nevada |
| **Barton Creek (BC)** | **Appian (a separate company)** | *to confirm* |

Barton Creek is extremely important, and it belongs to a different company. So
**every feature below has to work for any company, not just Lionel Partners.**
Anything specific to Lionel, such as ALIC, is a setting that's on for Lionel
and off for everyone else. It is never written into the code.

## Rules for every feature

- **Buildings are data, not code.** Adding a building, vendor, PM, piece of
  equipment or compliance item never needs a developer.
- **Proof or it isn't done.** A compliance item with no document in StoneAnchor
  shows as *missing proof*.
- **Nothing silently looks fine.** No date, no certificate or no owner each
  produces a visible notice. They never count as "All Clear."
- **One entry, one place,** with one agreed exception: ALIC (see step 3).
- **Phone first.** Maintenance staff can finish the common tasks standing in a hallway.
- **No busy work.** Every field needs a person who uses it or a decision it drives.
- **Works for every company.** It's tested with both a Lionel building and Barton Creek.
- **Equipment is built for full use,** even though it isn't used heavily today.

## How we work through it

- One step at a time. Each step is used at a real building before the next starts.
- **Before any database change, StoneAnchor Test is switched on** and the change
  is tried there first. Taylor switches it on in the Supabase website (about
  $10 a month while it runs).
- Every new feature gets its own branch: a separate line of work that doesn't
  touch the live site until it's merged and pushed.
- Each step ends with short browser test steps, and its "done when" test is met
  before the step counts as finished.

## The order at a glance

| # | Step | Why it's here |
|---|---|---|
| 1 | Fix what's there | The screens have to be trustworthy before anything is added |
| 2 | Safety net for files and accounts | Certificates are about to become files; files have no backup today |
| 3 | Compliance proof and notices | Biggest win for all five buildings straight away |
| 4 | Equipment at full capacity | Building equipment, PMs linked to it, depreciation and replacement forecast |
| 5 | New building templates and import | Uses steps 3 and 4 to load a building in a day |
| 6 | Emergency preparedness plan | Needs equipment (generator, fire panel, shutoffs) and works offline |
| 7 | Vendor coverage | Primary, backup and gaps by region |
| 8 | Backup operator | A second person can run everything for two weeks |
| 9 | Readiness view | One screen summarising steps 3–8 for every building |

What changed from the brief: the failed-job email alert moved into step 1; the
file backup and two-step logins moved up to step 2; equipment became its own step,
with depreciation added; floor plans moved into the emergency plan.

**Running alongside: the executive assistant, "Claire"** (see the side project
section near the end). Phase 1 starts as soon as the due-date fix (1a) is done
and tested, so the rundown never repeats wrong dates. It doesn't wait for the
other steps. Phases 2 and 3 wait for the steps they build on.

---

## Step 1. Fix what's there

Three problems make the current screens less trustworthy than they look, plus one
gap that has already caused a silent failure.

**1a. Due dates land a day early.** The Compliance and Work Orders screens read a
date like "2026-12-22" as midnight in London. In Utah and Nevada that's still the
day before, so:
- an item due today shows as overdue;
- the dates on the cards show one day early.

The fix reads each date as a plain calendar day, the way one part of the Work
Orders screen already does. It goes into every screen that shows due dates, not
just the two named in the brief. It's tested with items due yesterday, today and
tomorrow. The Monday email already counts correctly and stays as it is.

**1b. "All Clear" can be wrong.** The Compliance card shows a green All Clear
when a building has no items at all, or has items with no due date. After the fix:
- **No items:** "Not set up," in grey, never green.
- **Some items have no due date:** "Dates needed (N)," in yellow.
- **All Clear** shows only when every item has a date and nothing is overdue or
  due soon.

**1c. Staff logins get a job.** Each Staff login gets a job: **Maintenance, Front
desk or Housekeeping.** Taylor sets it in Admin → Users. A detailed plan comes
before any change and is tried on StoneAnchor Test first. The outline:

| Job | 6 AM work-order email | Work Orders / PM / Room Turns in the app | Housekeeping | Log a new problem |
|---|---|---|---|---|
| Maintenance | Yes, if the building's email switch is on | Full | Yes | Yes |
| Front desk | No | View and add work orders | No | Yes |
| Housekeeping | No | No | Yes | Yes (as a work order) |

- A Staff login with no job set gets the safest option (Housekeeping) until
  Taylor picks one. That way nobody gets maintenance information by accident.
- The "never email Staff" rule from 2026-12-03 becomes "only Maintenance-job
  Staff get maintenance emails."
- Everyone at a building, of every job, will be able to open the emergency plan
  (step 6).

**1d. Email an alert when a scheduled job fails.**
- A small checker runs every morning. If any automatic job failed or didn't run
  in the last day, it emails Taylor, and the backup operator once step 8 exists.
- The automatic jobs are the 6 AM email, the Monday compliance email, contract
  alerts and the work-order numbers.
- Contract alerts failed for about two months without anyone noticing; this
  stops that happening again.

**Done when:**
- an item due today says "due today";
- an empty building can't show green;
- maintenance leads on Staff logins get their 6 AM email again;
- housekeepers can no longer open work orders;
- a deliberately broken test job produces an alert email.

---

## Step 2. Safety net for files and accounts

**Backup done 2026-12-23.** The off-site copy is live: every uploaded file
within the hour, every table nightly, a weekly read-back check, all in a
Cloudflare bucket locked for 90 days. Tested on Test and live: the lock
refused a delete, and all 289 live files read back byte for byte identical.
Restore steps are in `docs/RUNBOOK.md` → "Getting things back from the
off-site backup". (Correction: the database itself already had Supabase's own
nightly backups, kept 7 days, on the Pro plan. The new copy adds the files, a
copy outside Supabase and 90 days of history.) **Still to do:** two-step
logins and the sign-up check, both Taylor's.

Nightly backups cover the database, but **not** uploaded files: receipts,
contracts, photos and, from step 3, compliance certificates. This is part B of the
"never delete files" plan from 2026-11-30; part A is already live.

- **Nightly copy of every uploaded file** to a separate Cloudflare storage
  account (R2) with a lock on it, so the copies can't be deleted even if the
  Supabase account is compromised. It's free under 10 GB; there is about 0.2 GB today.
- **Test a restore:** bring back one file and one day of database data on
  StoneAnchor Test, and write the steps into `docs/RUNBOOK.md`.
- **Two-step login** on GitHub, Supabase, Cloudflare, Resend and the email
  account. Only Taylor can do this, and it takes about 15 minutes.
- **Confirm public sign-up is off** in Supabase (security finding 16).

**Taylor to do:** create the R2 storage area and its key in Cloudflare (Claude
gives click-by-click steps), and choose how long copies are locked. 90 days is
recommended.

**Done when:** a file deleted on StoneAnchor Test has been restored from the copy,
and two-step login is on for all five accounts.

---

## Step 3. Compliance proof and notices

Proof goes onto the **Compliance Tracking list that already exists**; there's no
second list. StoneAnchor becomes the reliable record of every certificate. ALIC
stays Lionel's official system, but the people responsible for ALIC uploads are
struggling to keep up. So StoneAnchor is where the dates, alerts and backup copy
live, and it tracks what still needs copying into ALIC.

**Progress.** Live 2026-12-29: proof documents (PDFs and photos on any item,
newest first, can't be deleted) and the owner, vendor, certificate number and
expiration fields, with the next due date taken from the expiration date.
Still to build: statuses and the notices panel; planned costs; the warning
emails; the inspector packet; the page note; the data cleanup.

**What each compliance item gets:**
- **Proof documents:** PDFs as well as photos. Today the button takes images
  only. Each document is kept forever, and newer ones go on top.
- **Owner:** the person responsible, who must have a StoneAnchor login so they
  can get emails.
- **Vendor:** picked from the Vendors list.
- **Certificate number.**
- **Expiration date,** read from the certificate. The next due date comes from it.
  Today, checking off a repeating item sets the next date from the *old due date
  plus the repeat*. That changes here: when a certificate has an expiration date,
  the next due date comes from that date instead. Claire's document filing
  (phase 3) depends on this.
- **"Waiting on agency"** tick box, with a note (for example "inspection
  requested 12/1, fire marshal hasn't scheduled").
- **"Copy in ALIC"** tick box (Lionel only), which records who ticked it and when.

**Statuses.** Each item shows exactly one:

| Status | Meaning | Color |
|---|---|---|
| Current | Has proof and isn't due within 30 days | Green |
| Due soon | Due within 30 days | Yellow |
| Overdue | Past its due date | Red |
| Missing proof | Marked done, but no document attached | Red |
| Waiting on agency | Requested, and the agency hasn't acted yet | Grey-blue |
| Dates needed | No due date | Yellow |
| No owner | Nobody is responsible | Yellow |

**Notices on the Compliance tab** (the major upgrade). A panel at the top of each
building lists everything that needs a person, with a count for each kind and the
items one tap away:
- items with **no due date**;
- items with **no certificate** (missing proof);
- items with **no owner**;
- items **expiring in 90, 60 or 30 days**;
- items **overdue**;
- certificates **not yet copied into ALIC** (Lionel only), as "ALIC copies owed: N."

The red dot on the Compliance top tab also lights up for missing proof and missing
dates, not just overdue items.

**Checking off an item without proof** asks for the document. If it's skipped,
the item is still marked done but shows *Missing proof* until a file is added.

**Emails:**
- **Owner warnings at 90, 60 and 30 days** before expiration, plus a final
  overdue notice. Each warning goes out once.
- **The Monday email to Admins** grows a summary of missing proof, missing dates
  and ALIC copies owed.
- Staff logins never get compliance emails unless Taylor decides otherwise.

**Inspector packet.** One button produces a single PDF per building for a
surveyor or fire marshal. It has a cover page listing every item with its status
and dates, followed by every current certificate in order. It reuses the
Year-End Report's PDF tools.

**The Compliance page note** gets rewritten for Lionel: "Upload certificates
here first; StoneAnchor tracks dates and alerts. Then copy them to ALIC and tick
'Copy in ALIC'." Other companies see a general version without ALIC.

**Planned compliance costs** (added 2026-12-23 at Taylor's request). Many
compliance items are fixed, recurring bills (elevator inspections, backflow
tests, fire alarm monitoring, license renewals). They are operating costs, not
CapEx, and today they're invisible. Decided:
- **A planned cost on each item** (for example "Elevator annual inspection,
  $850"). Because items repeat, StoneAnchor works out the yearly figure: a $200
  quarterly test counts as $800 a year.
- **An actual cost when it's checked off,** filled in with the planned amount so
  staff only type something if the bill was different. Planned vs. actual is
  kept per item, so price creep shows.
- **Totals per building:** planned compliance spend for the year, paid so far,
  coming due in the next 30, 60 or 90 days, and a list of items with no cost
  entered (alongside the other notices). Shown on the Compliance tab, in the
  Year-End Report, and to Claire.
- **Kept apart from CapEx:** it never counts against CapEx budgets.
- **Built so any list item can carry a cost,** but switched on for compliance
  only at first. PMs done by outside vendors (quarterly HVAC, monthly pest
  control) can be switched on later with no new building work. With the vendor
  link above, costs can also be totalled per vendor.

**Clean up existing data first.** These problems are already known:
- VCH and VATL elevator certificates are overdue.
- VATL has a duplicate state license and a hood suppression item that doesn't repeat.
- CP's Independent elevator certificate is set to yearly instead of every 2 years.
- VDR has a duplicate food permit.
- Barton Creek's 15 items have no dates yet.

**Done when:**
- any certificate can be found from a phone in under 30 seconds;
- every required item at all five buildings shows a real status;
- every Lionel building shows an accurate ALIC-copies-owed count.
- each building shows its planned compliance spend for the year, and which
  items still have no cost.

---

## Step 4. Equipment at full capacity

Today equipment means in-unit appliances listed by room (refrigerator, PTAC,
water heater and so on), with install year, warranty, expected life and
replacement cost. This step makes it cover the whole building and turns it into a
planning tool.

**4a. Building equipment.**
- New starter equipment types: **elevator, generator, boiler, rooftop unit (RTU),
  fire alarm panel, sprinkler system, kitchen hood, nurse/call system,** plus
  backflow, chiller, cooling tower, transfer switch and water softener.
- These attach to common areas such as Mechanical Room, Roof or Kitchen. Each
  building gets standard common areas if it lacks them.
- Each piece of equipment can also have a location note, a photo of its nameplate
  and manuals or documents (PDF).

**4b. PMs linked to equipment.**
- A PM task can be linked to one or more pieces of equipment.
- Opening the equipment shows its PMs and full work-order history. Opening the PM
  shows the equipment.
- When equipment is marked replaced, its PMs move to the new unit, and the
  history stays with both.

**4c. Compliance linked to equipment.** An elevator certificate or generator test
can be linked to the elevator or generator, so the equipment page shows its
compliance status.

**4d. Depreciation and replacement forecast** (never built until now).
- **Straight-line depreciation:** cost spread evenly over expected life. Shown
  for each piece of equipment: age, life used (%), remaining years, current book
  value and replacement year.
- A **cost** field on each piece of equipment, from the purchase or install
  invoice. If it's blank, the equipment type's standard replacement cost is used.
- A **replacement forecast** per building: what's due for replacement this year,
  next year and in five years, in dollars. A "send to CapEx" button turns an item
  into a CapEx project idea.
- Equipment past its expected life is flagged on the building's equipment overview.
- Added to the Year-End Report: an equipment page with total value, the year's
  depreciation and next year's replacements.
- This is for **planning only**, not tax or accounting books (those are out of scope).

**4e. "Year needed" follow-up.** Equipment with no install year or cost shows in a
follow-up list. Unknown values never count as complete.

**Done when:**
- one Lionel building and Barton Creek each have their major building equipment
  loaded, with PMs linked;
- the replacement forecast for both matches a hand check on a spreadsheet.

---

## Step 5. New building templates and import

Add Facility already creates a building's empty lists. This step fills them.

**Starter lists, chosen when the building is added:**
- **Compliance:** Utah, Nevada, the general 15-item list already used at Barton
  Creek, and Barton Creek's state once it's confirmed.
- **Standard PM list:** linked to the building's equipment types where it fits.
- **Equipment:** standard building equipment and the in-unit appliances for each
  unit type.

**Copy a list from an existing building** in the same company: compliance, PMs,
equipment types or common areas. Dates and proof are not copied, so the new
building starts with "Dates needed" rather than a false All Clear.

**Spreadsheet import (Excel)** for rooms, equipment, open work orders, vendors and
compliance dates.
- A downloadable template for each, with the column headings filled in.
- **Errors are shown row by row first** ("Row 14: install year 2205 doesn't look
  right"), and nothing is saved until every row is OK or skipped.
- **Re-running it is safe:** rows already loaded are matched and updated, never
  duplicated.
- Follows the rent-roll rules already agreed: no resident names, move-in dates or
  rents.
- Unknown dates go to the follow-up lists from steps 3 and 4 and never count as
  compliant.

**Done when:** a made-up 80-unit building goes from nothing to live on StoneAnchor
Test in one working day, timed.

---

## Step 6. Emergency preparedness plan

Each building has one current plan that staff can open fast, **with no internet.**

**First, the installable app.** StoneAnchor gets a home-screen icon and opens
full-screen, and the emergency plan is saved on the phone so it opens in airplane
mode. This step was already on the roadmap.

**What's in the plan:**
- emergency contacts, pulled from the Vendors list so they're typed once;
- utility shutoffs (water, gas, electric) with photos and locations, linked to
  equipment where it exists;
- **floor plans** with shutoffs, electrical panels, risers, fire extinguishers
  and the fire panel marked (moved here from the brief's step 3);
- evacuation routes and meeting points, shelter-in-place, relocation sites and
  transport;
- generator (linked to the generator in Equipment) and supplies;
- **action cards** for fire, power loss, water loss, flood, no heat, no cooling,
  elevator entrapment, gas leak, earthquake, severe weather and missing resident;
- a printable binder copy;
- **no resident names or health details.**

**Who can open it:** every login at that building, including housekeeping and
front desk.

**Drill log:** date, type, shift, who ran it and what to fix. Each fix becomes a
work order in one tap.

**Plan review and drills** are items on the Compliance Tracking list, so they get
the same notices and proof as everything else.

**Done when:** a night-shift employee who has never seen it finds the water shutoff
in under a minute, in airplane mode.

---

## Step 7. Vendor coverage

The Vendors page is extended. It stays a directory, not a dispatch tool.

- **Trade becomes a fixed list** (it's free text today, so "HVAC" and "Heating"
  don't match). Existing entries are matched to the new list once, with Taylor
  checking the matches.
- New fields: **region** (Utah, Las Vegas, Barton Creek's area), **primary or
  backup** for each trade and region, **after-hours number**, rates and
  **insurance expiration**. Insurance gets the same 30-day alert as contracts.
- **Critical trades:** fire, elevator, HVAC, plumbing, electrical, generator,
  restoration, roofing, locks and doors, and pest.
- **A gap list:** every critical trade with no primary or no backup in a region.
- **Import the existing 74-type vendor directory** using the step 5 import.
  *Taylor: where does this file live?*

**Done when:** the gaps for Utah, Las Vegas and Barton Creek's region show on one
screen.

---

## Step 8. Backup operator

A second person can run StoneAnchor for two weeks without calling Taylor.

- Give the backup an Executive login, following `docs/NEW-COMPANY-CHECKLIST.md`.
- **Coverage switch:** set the dates, and Taylor's alerts go to the backup
  during them. This includes the failed-job alerts from step 1d.
- Fill in "Who to notify" in `docs/RUNBOOK.md` (it's blank).
- Record who holds the GitHub, Supabase, Cloudflare and Resend accounts, and how
  the backup gets in during an emergency.
- The file backup and restore test are already done in step 2.

**Done when:** the backup has done a restore on StoneAnchor Test, and has covered
one real week.

---

## Step 9. Readiness view

One row per building shows how close it is to standard. The owners should
understand it in 60 seconds without an explanation.

| Column | Comes from |
|---|---|
| Compliance with proof | Step 3: items Current, out of all required items |
| PMs on time | PM list: done on time in the last 90 days |
| Urgent work orders | Open urgent work orders, and any over 2 days old |
| Equipment loaded | Step 4: major equipment with install year and cost |
| Replacements due | Step 4: dollars due for replacement in the next 12 months |
| Critical vendors covered | Step 7: critical trades with a primary and a backup |
| Emergency plan current | Step 6: reviewed within a year, drill within the required period |

- **Tap any number** to see the items behind it.
- **New buildings also show progress** against day-1, day-30 and day-90 targets.
- Each company sees only its own buildings. Taylor and the Executive login see all.

**Done when:** the owners understand it in 60 seconds without an explanation.

---

## Side project: executive assistant ("Claire")

Taylor can ask about any Lionel Partners building by voice or text, add and update
records, and file documents. Reading **and** writing are both required for this
to be finished. "Claire" is a working name.

**How it works:**
- A Claire button inside StoneAnchor, shown only on Taylor's Lionel Partners
  Admin login.
- A new server function gathers the numbers. An AI model turns them into a short
  spoken update, and the phone reads it aloud.

This is Taylor's personal tool. Nothing in normal StoneAnchor use depends on it.
That matches the rule that setting up a company and routine work never need AI.

### Phase 1: read only, Taylor only (starts after step 1a)

**Changed 2026-12-23 (Taylor's decisions):** phase 1 is a **chat**, not one
rundown button. Taylor asks anything about StoneAnchor, typed or spoken, and
"Give me a rundown" is one suggested question. Steps A and B below are built
together. Also decided:
- Claire **can read notes and details** (work orders, rooms, expenses and so
  on; Taylor: "there are virtually no names in there"), plus budgets, projects
  and every expense line. Photos and files stay out; only their count is sent.
- She remembers only the current conversation. Closing the chat wipes it, and
  no question or answer text is stored. Only a usage row is kept (tokens and
  number of lookups).
- Claude Haiku 5.5, a $5-a-month spending limit set in the Anthropic Console,
  and a daily limit of 150 questions (in `assistant_access`).
- Built as `supabase/functions/claire` (lookups run under Taylor's own
  sign-in), `js/claire.js`, and `supabase/fixes/2026-12-23-c-claire-access.sql`.
  Walls are checked by `supabase/test-data/check-claire.mjs`.

**Step A, one-tap rundown.**
- One large button: "Give me the rundown." No talking needed, so it works in the car.
- Covers Cove Point, Cottonwood Heights, Draper and the Lakes, one at a time, in
  about 60–90 seconds.
- For each building:
  - urgent and overdue work orders;
  - PMs overdue, and PMs completed in the last 7 days;
  - the oldest late PM, by name;
  - room turns;
  - compliance items overdue or due within 30 days.
- The same words and numbers show on screen, with Pause, Repeat and Stop.
- If the AI is down, the numbers still show.

**Step B, ask a question.**
- Type or speak a follow-up, such as "Which PMs are late at Draper?"
- Test speech on Taylor's own phone early. Speech recognition has a history of
  failing on iPhones when a site is opened from a Home Screen icon, which is
  what the installable app in step 6 does. Typing, or the keyboard's own
  microphone, is the fallback.

**Keeping Barton Creek (and every other company) out:**
- The button shows only on the one Lionel Admin login. The server function
  checks this too, because hiding a button isn't security.
- The function refuses Executive logins, because those can see every company.
- It reads data as the signed-in person, so StoneAnchor's existing walls between
  companies apply. It never uses the master database key (the "service role
  key"), which skips those walls.
- **Test:** sign in as the Executive, as another Lionel Admin and as a Barton
  Creek user, and confirm all three are refused.

**Other rules:**
- StoneAnchor does all the counting and date math, using each building's time
  zone. The AI only puts the results into words.
- Only counts and a few work order titles are sent to the AI. Notes, details,
  photos and budgets are left out, since notes may mention residents.
- The AI key is stored in Supabase's secret settings, never in the code, because
  the code is public. Taylor creates and saves the key; it's never pasted into
  a chat.
- Model: Claude Haiku 5.5, which should cost under a penny per rundown. Set a
  monthly spending cap and a daily limit.
- Each rundown says when the data was read, and says so if a building fails to load.

### Phase 2: small actions, with a spoken yes (after step 1 is complete)

- Create a work order, add a note or change a due date. Claire reads it back
  before saving.
- Each action is recorded as "Taylor via assistant" in the history.
- **Never available:** deleting, managing users, pausing or removing a company,
  or approving money. Compliance items close only through the document steps in
  phase 3.

### Phase 3: file documents (after step 3, compliance proof)

Taylor adds a permit, and it ends up on the right compliance item with the right
date after one confirmation.

**The document inbox.** Upload a PDF or take a photo without choosing where it
goes. The inbox works with or without Claire, so all staff can use it once step 3
exists.
- A server function sends the file to an AI model, which reads the document
  type, building, permit number, issue date and expiration date.
- It suggests the matching compliance item. Taylor confirms on screen, or tells
  Claire "file the food permit."
- On confirmation, it attaches the file, completes the current item and sets
  the next due date from the expiration date on the document. This uses the
  step 3 change to how next dates are set.

**It asks instead of guessing when:**
- the date is hard to read;
- the building name or address doesn't match;
- no compliance item matches, or more than one does.

Each building keeps a list of its former names, since permits may still use them.

**ALIC:** Claire reminds Taylor when the ALIC copy is still owed, using the step 3
count.

**Why an inbox:** as of December 2026, Claude can't pass chat attachments to a
private connector. That only works for connectors listed in Anthropic's public
directory.

**Known gap:** PM tasks have no assigned person. Claire can report which PMs are
late and who completed them, but not whose job a late one is, until tasks have
an owner.

**Done when:**
- Taylor gets a voice rundown of all four Lionel buildings;
- 10 checked answers in a row match StoneAnchor exactly;
- 10 real certificates are filed to the right item with the right date.

---

## Out of scope

A vendor dispatch tab, accounting or invoice payment (including tax depreciation),
and resident care records.

## Decisions for Taylor

| Decision | Needed by | Claude's recommendation |
|---|---|---|
| Barton Creek's state, for its compliance list | Step 3 | — |
| Does Appian have its own system like ALIC? | Step 3 | Leave "Copy in ALIC" Lionel-only unless they do |
| Who owns each compliance item at each building | Step 3 | Maintenance director for building items, Executive Director for licenses |
| Who copies each building's certificates into ALIC | Step 3 | Keep the Executive Director and Office Manager, with StoneAnchor showing them what's owed |
| How long the file copies are locked | Step 2 | 90 days |
| Depreciation method | Step 4 | Straight-line, planning only |
| Who confirms the Utah, Nevada and Barton Creek compliance lists against current rules | Step 5 | Each building's Executive Director, once a year |
| Who approves each building's emergency plan | Step 6 | Executive Director, with a yearly review item on the Compliance list |
| Where the 74-type vendor directory is | Step 7 | — |
| Who is the backup operator | Step 8 | — |
| Should urgent work orders send a text? | After step 9 | Decide later; work orders need an assigned person first |
| Claire's monthly spending cap and daily limit | Claire phase 1 | **Decided 2026-12-23: $5 a month**, Haiku 5.5 |
| Should PM tasks get an assigned person? | Claire phase 3 / urgent texts | Yes, eventually; it unlocks "whose job is this" for both |
