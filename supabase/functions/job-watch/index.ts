// Job watch: emails the Executive login(s) when an automatic job fails or
// stops running (build plan step 1d, 2026-12-22).
//
// The database finds the problems (job_watch_collect() in
// supabase/fixes/2026-12-22-e-job-watch.sql) and its hourly job then calls
// this function, which:
//   * emails anything not yet alerted about, as one email, and marks it sent;
//   * on Monday mornings (from 7am Utah time) sends a short weekly note that
//     every job ran fine, or a reminder of last week's problems. If that note
//     ever stops arriving, the watcher itself has stopped.
// Nothing at all is sent when everything is fine on other days.
//
// Only the Executive login(s) get these emails, never Staff. A backup
// operator can be added later (build plan step 8).
//
// Deploy notes: deployed with JWT verification turned off (the scheduler
// isn't a signed-in person):
//   supabase functions deploy job-watch --no-verify-jwt
// Protected by the same scheduler secret as the other jobs (STATS_SECRET, sent
// as the x-stats-secret header). RESEND_API_KEY is the same secret the other
// email functions use.
//
// Request body (all optional):
//   { "dryRun": true }      sends nothing and marks nothing, just reports
//   { "heartbeat": true }   send the weekly note now (for testing)

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const STATS_SECRET = Deno.env.get("STATS_SECRET");
const RESEND_API_KEY = Deno.env.get("RESEND_API_KEY");
const SUPABASE_URL = Deno.env.get("SUPABASE_URL");
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");

// Same sender as the other email functions — keep them in step.
const FROM_ADDRESS = "StoneAnchor <reports@stoneanchor.app>";
const TIME_ZONE = "America/Denver";
// The friendly names for the scheduled jobs (cron.job names).
const JOB_NAMES: Record<string, string> = {
  "tasks-daily-email": "the 6 AM work order email",
  "work-order-daily-stats": "the hourly work order numbers",
  "work-order-monthly-email": "the monthly work order email",
  "compliance-daily-email": "the Monday compliance email",
  "contract-expiration-alerts": "the contract expiration alerts",
  "job-watch": "this job watcher",
  "offsite-backup-files": "the hourly off-site file backup",
  "offsite-backup-data": "the nightly off-site data backup",
  "offsite-backup-verify": "the weekly off-site backup check",
};

type Problem = { id: number; happened_at: string; job_name: string; kind: string; detail: string };

function jsonResponse(body: unknown, status: number) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function escapeHtml(s: string) {
  return String(s).replace(/[&<>"']/g, (c) => (
    { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] as string
  ));
}

function jobLabel(name: string) {
  return name.split(" or ").map((n) => JOB_NAMES[n] || n).join(" or ");
}

function when(iso: string) {
  return new Date(iso).toLocaleString("en-US", { timeZone: TIME_ZONE, weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

function problemRows(list: Problem[]) {
  return list.map((p) => `<tr>
<td style="padding:6px 10px 6px 0;vertical-align:top;white-space:nowrap;color:#8a8574">${escapeHtml(when(p.happened_at))}</td>
<td style="padding:6px 10px 6px 0;vertical-align:top"><b>${escapeHtml(jobLabel(p.job_name))}</b> ${p.kind === "late" ? "is late" : "failed"}<br>
<span style="color:#5c5747;font-size:12px">${escapeHtml(p.detail)}</span></td></tr>`).join("");
}

function shell(title: string, inner: string) {
  return `<div style="font-family:Arial,sans-serif;font-size:14px;color:#29261a">
<h2 style="margin:0 0 10px;font-size:18px">${escapeHtml(title)}</h2>${inner}
<p style="margin:18px 0 0;color:#8a8574;font-size:12px">From StoneAnchor's job watcher. It checks every hour that the automatic emails and numbers ran, and emails only when one didn't. A short all-clear note comes every Monday morning; if that stops arriving, the watcher itself has stopped. What to do: docs/RUNBOOK.md → "Scheduled jobs and emails".</p>
</div>`;
}

async function send(to: string[], subject: string, html: string) {
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: "Bearer " + RESEND_API_KEY, "Content-Type": "application/json" },
    body: JSON.stringify({ from: FROM_ADDRESS, to, subject, html }),
  });
  return res.ok ? null : `send failed (${res.status}): ${(await res.text()).slice(0, 200)}`;
}

// Monday (in Utah) and the Monday's date, for the weekly note.
function mondayInfo(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: TIME_ZONE, weekday: "short", year: "numeric", month: "2-digit", day: "2-digit", hour: "numeric", hour12: false })
    .formatToParts(now).reduce((m: Record<string, string>, p) => (m[p.type] = p.value, m), {});
  return { isMonday: parts.weekday === "Mon", hour: Number(parts.hour) % 24, date: `${parts.year}-${parts.month}-${parts.day}` };
}

Deno.serve(async (req) => {
  try {
    if (!STATS_SECRET) return jsonResponse({ ok: false, error: "STATS_SECRET secret isn't set yet." }, 500);
    if (req.headers.get("x-stats-secret") !== STATS_SECRET) return jsonResponse({ ok: false, error: "Not authorized." }, 401);
    let body: { dryRun?: boolean; heartbeat?: boolean } = {};
    try { body = await req.json(); } catch (_) { /* empty body = defaults */ }
    if (!RESEND_API_KEY && !body.dryRun) return jsonResponse({ ok: false, error: "RESEND_API_KEY secret isn't set yet." }, 500);

    const sb = createClient(SUPABASE_URL!, SUPABASE_SERVICE_ROLE_KEY!);
    const { data: execs, error: eErr } = await sb.from("profiles").select("email").eq("is_executive", true);
    if (eErr) return jsonResponse({ ok: false, error: "Couldn't read the Executive logins: " + eErr.message }, 500);
    const to = [...new Set((execs ?? []).map((e: { email: string }) => e.email).filter(Boolean))];
    if (!to.length) return jsonResponse({ ok: false, error: "No Executive login to email." }, 500);

    const results: string[] = [];
    let anyFailed = false;

    // 1. New problems.
    const { data: fresh, error: pErr } = await sb.from("job_watch_problems")
      .select("id, happened_at, job_name, kind, detail").is("alerted_at", null).order("happened_at");
    if (pErr) return jsonResponse({ ok: false, error: "Couldn't read the problems: " + pErr.message }, 500);
    if (fresh && fresh.length) {
      const subject = fresh.length === 1
        ? `StoneAnchor: ${jobLabel(fresh[0].job_name)} ${fresh[0].kind === "late" ? "is late" : "failed"}`
        : `StoneAnchor: ${fresh.length} automatic job problems`;
      const html = shell("An automatic job needs a look",
        `<table style="border-collapse:collapse;max-width:640px">${problemRows(fresh)}</table>`);
      if (body.dryRun) results.push(`would send "${subject}" to ${to.length} Executive login(s)`);
      else {
        const err = await send(to, subject, html);
        if (err) { anyFailed = true; results.push(err); }
        else {
          await sb.from("job_watch_problems").update({ alerted_at: new Date().toISOString() }).in("id", fresh.map((p: Problem) => p.id));
          results.push(`sent "${subject}"`);
        }
      }
    } else results.push("no new problems");

    // 2. The Monday note, once a week, from 7am Utah time.
    const m = mondayInfo();
    if (body.heartbeat || (m.isMonday && m.hour >= 7)) {
      const { data: done } = await sb.from("job_watch_heartbeats").select("week_start").eq("week_start", m.date).maybeSingle();
      if (!done || body.heartbeat) {
        const since = new Date(Date.now() - 7 * 86400000).toISOString();
        const { data: week } = await sb.from("job_watch_problems")
          .select("id, happened_at, job_name, kind, detail").gte("happened_at", since).order("happened_at");
        const list = (week ?? []) as Problem[];
        const subject = list.length ? `StoneAnchor weekly check: ${list.length} job problem${list.length === 1 ? "" : "s"} last week` : "StoneAnchor weekly check: all automatic jobs ran fine";
        const html = shell(list.length ? "Last week's automatic job problems" : "All automatic jobs ran fine last week",
          list.length ? `<p>These were emailed when they happened:</p><table style="border-collapse:collapse;max-width:640px">${problemRows(list)}</table>`
            : `<p>The 6 AM work order email, the hourly work order numbers, the Monday compliance email, the contract alerts and the monthly email all ran without a problem in the last 7 days.</p>`);
        if (body.dryRun) results.push(`would send "${subject}"`);
        else {
          const err = await send(to, subject, html);
          if (err) { anyFailed = true; results.push("weekly note: " + err); }
          else {
            if (!body.heartbeat) await sb.from("job_watch_heartbeats").insert({ week_start: m.date });
            results.push(`sent "${subject}"`);
          }
        }
      }
    }

    return jsonResponse({ ok: !anyFailed, dryRun: !!body.dryRun, results }, anyFailed ? 500 : 200);
  } catch (err) {
    return jsonResponse({ ok: false, error: String((err as Error)?.message ?? err) }, 500);
  }
});
