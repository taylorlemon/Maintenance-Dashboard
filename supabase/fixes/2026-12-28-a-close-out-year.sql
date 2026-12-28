-- Close out a year's completed projects (2026-12-28).
--
-- The "Close out 2026" button on Projects → Completed Projects moves that
-- year's finished projects into a "2026 completed projects" folder, so the
-- Completed list starts the new year empty. It only records which year a
-- project was closed out in: nothing is deleted or hidden from the numbers.
-- Closed-out projects keep counting in the yearly budget totals, the
-- Year-End Report and Claire's answers. (Archived — "not counted" — is the
-- separate place for test or mistaken projects, and is unchanged.)
--
-- Uses the existing project rules: whoever can edit a building's projects
-- can change this too; the site shows the button to Admins only.
-- Safe to re-run. Apply to Test first, then live.

alter table projects add column if not exists closed_out_year int
  check (closed_out_year is null or closed_out_year between 2000 and 2100);
