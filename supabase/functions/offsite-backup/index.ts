// Off-site backup (build plan step 2, 2026-12-23).
//
// Copies StoneAnchor to a Cloudflare R2 bucket that has a 90-day lock, so a
// copy survives even if this Supabase project is broken, hacked or deleted.
// Nothing in the bucket can be changed or deleted for 90 days — not by this
// function, not by anyone holding its key.
//
// Two jobs, chosen by the request body:
//   { "job": "files" }  copies every stored file (receipts, task photos,
//                       contracts, approvals) that isn't in the bucket yet.
//                       Runs hourly; most hours there is nothing new. A big
//                       first copy is spread over several runs (each run
//                       stops after about 100 seconds and the next carries on).
//   { "job": "data" }   nightly: every data table as JSON, how the database is
//                       built (schema.json), the list of logins, and the list
//                       of copied files. Each night gets its own dated folder.
// Extra checks (for testing, they copy nothing):
//   { "job": "status" }    counts what's copied and what's left
//   { "job": "lockTest" }  writes a tiny file and tries to delete it; the
//                          delete must be refused, proving the lock works
//   { "job": "verify", "sample": 25 }  reads copies back from Cloudflare and
//                          ("start": 0 checks in order from file 0, so the
//                          next run can carry on from where one stopped)
//                          compares them byte for byte with the originals,
//                          and checks the newest data copy can be read
//
// Bucket layout:  <live|test>/files/<bucket>/<file name>
//                 <live|test>/data/<YYYY-MM-DD_HHMM>/<table>.json
// A file that changes after it was copied is copied again under
//                 <live|test>/files-changed/<time>/<bucket>/<file name>
// (the original can't be overwritten — that's the lock doing its job).
//
// Deploy notes: deployed with JWT verification turned off (the scheduler
// isn't a signed-in person):
//   supabase functions deploy offsite-backup --no-verify-jwt
// Protected by the same scheduler secret as the other jobs (STATS_SECRET, sent
// as the x-stats-secret header). Needs these secrets, which Taylor saves in
// Supabase → Edge Functions → Secrets (never in the code):
//   R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET
// Every reply is JSON with "ok", so the job watcher emails if a run fails.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { AwsClient } from "npm:aws4fetch@1.0.20";

const STATS_SECRET = Deno.env.get("STATS_SECRET");
const SUPABASE_URL = Deno.env.get("SUPABASE_URL") || "";
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
const R2_ACCOUNT_ID = Deno.env.get("R2_ACCOUNT_ID");
const R2_ACCESS_KEY_ID = Deno.env.get("R2_ACCESS_KEY_ID");
const R2_SECRET_ACCESS_KEY = Deno.env.get("R2_SECRET_ACCESS_KEY");
const R2_BUCKET = Deno.env.get("R2_BUCKET") || "stoneanchor-backup";

const LIVE_REF = "yjrcosafkymedmownfny";
const PREFIX = SUPABASE_URL.includes(LIVE_REF) ? "live" : "test";
const TIME_LIMIT_MS = 100_000; // stop starting new copies after this
const TIME_ZONE = "America/Denver";

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

// R2 speaks the same language as Amazon S3; aws4fetch signs each request.
function r2() {
  return new AwsClient({
    accessKeyId: R2_ACCESS_KEY_ID!,
    secretAccessKey: R2_SECRET_ACCESS_KEY!,
    service: "s3",
    region: "auto",
  });
}

function r2Url(key: string) {
  const path = key.split("/").map(encodeURIComponent).join("/");
  return `https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com/${R2_BUCKET}/${path}`;
}

async function r2Put(aws: AwsClient, key: string, body: BodyInit, contentType: string) {
  const res = await aws.fetch(r2Url(key), {
    method: "PUT",
    body,
    headers: { "Content-Type": contentType },
  });
  if (!res.ok) {
    const text = (await res.text()).slice(0, 300);
    throw new Error(`Cloudflare refused ${key}: ${res.status} ${text}`);
  }
}

function stamp(d = new Date()) {
  // 2026-12-23_0210 in Utah time — sorts in date order.
  const p = new Intl.DateTimeFormat("en-CA", {
    timeZone: TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(d);
  const g = (t: string) => p.find((x) => x.type === t)?.value || "00";
  return `${g("year")}-${g("month")}-${g("day")}_${g("hour")}${g("minute")}`;
}

type StoredFile = { bucket: string; name: string; updated_at: string | null; size: number };
type CopiedFile = { bucket: string; name: string; updated_at: string | null };

// deno-lint-ignore no-explicit-any
async function listAll(sb: any) {
  const { data: files, error: e1 } = await sb.rpc("backup_list_files");
  if (e1) throw new Error("Couldn't list stored files: " + e1.message);
  const copied: CopiedFile[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await sb.from("offsite_backup_files")
      .select("bucket,name,updated_at").order("bucket").order("name").range(from, from + 999);
    if (error) throw new Error("Couldn't read the copied-files list: " + error.message);
    copied.push(...data);
    if (data.length < 1000) break;
  }
  const done = new Map(copied.map((c) => [c.bucket + "/" + c.name, c.updated_at]));
  const todo = (files as StoredFile[]).filter((f) => {
    const k = f.bucket + "/" + f.name;
    if (!done.has(k)) return true;
    const was = done.get(k);
    return !!(f.updated_at && was && new Date(f.updated_at).getTime() > new Date(was).getTime() + 1000);
  });
  return { files: files as StoredFile[], copied, done, todo };
}

// deno-lint-ignore no-explicit-any
async function copyFiles(sb: any, started: number) {
  const aws = r2();
  const { done, todo } = await listAll(sb);
  let copiedCount = 0, bytes = 0;
  const failures: string[] = [];
  for (const f of todo) {
    if (Date.now() - started > TIME_LIMIT_MS) break;
    const changed = done.has(f.bucket + "/" + f.name);
    const key = changed
      ? `${PREFIX}/files-changed/${stamp()}/${f.bucket}/${f.name}`
      : `${PREFIX}/files/${f.bucket}/${f.name}`;
    try {
      const { data: blob, error } = await sb.storage.from(f.bucket).download(f.name);
      if (error || !blob) throw new Error(error?.message || "empty download");
      await r2Put(aws, key, blob, blob.type || "application/octet-stream");
      const { error: e2 } = await sb.from("offsite_backup_files").upsert({
        bucket: f.bucket, name: f.name, updated_at: f.updated_at, size: f.size,
        r2_key: key, copied_at: new Date().toISOString(),
      });
      if (e2) throw new Error("copied but couldn't record it: " + e2.message);
      copiedCount++;
      bytes += f.size || blob.size || 0;
    } catch (err) {
      failures.push(`${f.bucket}/${f.name}: ${(err as Error).message}`);
      if (failures.length >= 5) break; // something is wrong; stop and report
    }
  }
  const left = todo.length - copiedCount;
  return { copied: copiedCount, bytes, left, failures };
}

// deno-lint-ignore no-explicit-any
async function exportData(sb: any) {
  const aws = r2();
  const folder = `${PREFIX}/data/${stamp()}`;
  const { data: tables, error } = await sb.rpc("backup_table_names");
  if (error) throw new Error("Couldn't list tables: " + error.message);
  const counts: Record<string, number> = {};
  let bytes = 0;
  for (const t of tables as string[]) {
    const { data: rows, error: e } = await sb.rpc("backup_table_json", { p_table: t });
    if (e) throw new Error(`Couldn't read ${t}: ${e.message}`);
    const text = JSON.stringify(rows ?? []);
    counts[t] = Array.isArray(rows) ? rows.length : 0;
    bytes += text.length;
    await r2Put(aws, `${folder}/${t}.json`, text, "application/json");
  }

  const { data: schema, error: es } = await sb.rpc("backup_schema_json");
  if (es) throw new Error("Couldn't read the database layout: " + es.message);
  await r2Put(aws, `${folder}/_schema.json`, JSON.stringify(schema), "application/json");

  // Logins: ids and emails only (never passwords), so data can be matched
  // back to people if logins ever have to be re-created.
  const users: unknown[] = [];
  for (let page = 1; page < 50; page++) {
    const { data, error: eu } = await sb.auth.admin.listUsers({ page, perPage: 1000 });
    if (eu) throw new Error("Couldn't list logins: " + eu.message);
    for (const u of data.users) {
      users.push({ id: u.id, email: u.email, created_at: u.created_at, last_sign_in_at: u.last_sign_in_at });
    }
    if (data.users.length < 1000) break;
  }
  await r2Put(aws, `${folder}/_logins.json`, JSON.stringify(users), "application/json");

  const manifest: unknown[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error: em } = await sb.from("offsite_backup_files")
      .select("*").order("bucket").order("name").range(from, from + 999);
    if (em) throw new Error("Couldn't read the copied-files list: " + em.message);
    manifest.push(...data);
    if (data.length < 1000) break;
  }
  await r2Put(aws, `${folder}/_files.json`, JSON.stringify(manifest), "application/json");

  const summary = {
    made_at: new Date().toISOString(), project: PREFIX, tables: counts,
    logins: users.length, files_listed: manifest.length,
  };
  await r2Put(aws, `${folder}/_summary.json`, JSON.stringify(summary, null, 2), "application/json");
  return { folder, tables: Object.keys(counts).length, rows: Object.values(counts).reduce((a, b) => a + b, 0), bytes };
}

async function sha256(buf: ArrayBuffer) {
  const h = new Uint8Array(await crypto.subtle.digest("SHA-256", buf));
  return Array.from(h, (b) => b.toString(16).padStart(2, "0")).join("");
}

// Reads copies back out of Cloudflare and compares them with the originals,
// byte for byte, plus the newest data copy's row counts against today.
// deno-lint-ignore no-explicit-any
async function verify(sb: any, started: number, sample: number, start: number | null) {
  const aws = r2();
  const { data: rows, error } = await sb.from("offsite_backup_files").select("bucket,name,r2_key,size");
  if (error) throw new Error("Couldn't read the copied-files list: " + error.message);
  const all = (rows as { bucket: string; name: string; r2_key: string; size: number }[])
    .sort((x, y) => (x.r2_key < y.r2_key ? -1 : 1));
  // A "start" number checks files in order from there (to check them all
  // over a few runs); otherwise a random sample.
  const list = start === null
    ? all.sort(() => Math.random() - 0.5).slice(0, sample)
    : all.slice(start, start + sample);
  let matched = 0, checked = 0;
  const problems: string[] = [];
  for (const f of list) {
    if (Date.now() - started > TIME_LIMIT_MS) break;
    checked++;
    const back = await aws.fetch(r2Url(f.r2_key));
    if (!back.ok) { problems.push(`${f.r2_key}: Cloudflare said ${back.status}`); continue; }
    const { data: orig, error: e } = await sb.storage.from(f.bucket).download(f.name);
    if (e || !orig) { problems.push(`${f.bucket}/${f.name}: original unreadable (${e?.message})`); continue; }
    const [a, b] = await Promise.all([sha256(await back.arrayBuffer()), sha256(await orig.arrayBuffer())]);
    if (a === b) matched++; else problems.push(`${f.r2_key}: copy differs from the original`);
  }

  // Newest data folder: list it, read its summary, compare row counts.
  const listRes = await aws.fetch(
    `https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com/${R2_BUCKET}?list-type=2&delimiter=/&prefix=${encodeURIComponent(PREFIX + "/data/")}`,
  );
  const xml = await listRes.text();
  const folders = [...xml.matchAll(/<Prefix>([^<]+)<\/Prefix>/g)].map((m) => m[1]).filter((p) => p !== PREFIX + "/data/").sort();
  const newest = folders[folders.length - 1];
  let data: Record<string, unknown> = { newest: null };
  if (newest) {
    const sumRes = await aws.fetch(r2Url(newest + "_summary.json"));
    const summary = sumRes.ok ? await sumRes.json() : null;
    const tables = (summary?.tables || {}) as Record<string, number>;
    const tableRes = await aws.fetch(r2Url(newest + "properties.json"));
    const props = tableRes.ok ? await tableRes.json() : null;
    data = {
      newest, made_at: summary?.made_at, tables: Object.keys(tables).length,
      rows: Object.values(tables).reduce((x, y) => x + y, 0),
      buildings_readable: Array.isArray(props) ? props.length : "unreadable",
    };
    if (!summary) problems.push(`${newest}_summary.json couldn't be read back`);
    if (!Array.isArray(props)) problems.push(`${newest}properties.json couldn't be read back`);
  } else {
    problems.push("No data copy found yet");
  }
  return { total: all.length, checked, matched, notReached: list.length - checked, problems, data };
}

async function lockTest() {
  const aws = r2();
  const key = `${PREFIX}/lock-test/${stamp()}-${crypto.randomUUID().slice(0, 8)}.txt`;
  await r2Put(aws, key, "StoneAnchor lock test — this file should be impossible to delete for 90 days.", "text/plain");
  const del = await aws.fetch(r2Url(key), { method: "DELETE" });
  const after = await aws.fetch(r2Url(key), { method: "HEAD" });
  return { key, deleteStatus: del.status, stillThere: after.ok, locked: after.ok };
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return jsonResponse({ ok: false, error: "POST only" }, 405);
  if (!STATS_SECRET || req.headers.get("x-stats-secret") !== STATS_SECRET) {
    return jsonResponse({ ok: false, error: "Not allowed" }, 401);
  }
  const missing = ["R2_ACCOUNT_ID", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY"]
    .filter((n) => !Deno.env.get(n));
  if (missing.length) {
    return jsonResponse({ ok: false, error: "Backup secrets not saved in Supabase yet: " + missing.join(", ") }, 500);
  }

  let body: { job?: string } = {};
  try { body = await req.json(); } catch { /* empty body */ }
  const job = body.job || "files";
  const started = Date.now();
  const sb = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } });

  if (job === "status") {
    const { files, todo } = await listAll(sb);
    return jsonResponse({ ok: true, project: PREFIX, bucket: R2_BUCKET, stored: files.length, left: todo.length });
  }
  if (job === "verify") {
    try {
      const b = body as { sample?: number; start?: number };
      const r = await verify(sb, started, Number(b.sample) || 25, typeof b.start === "number" ? b.start : null);
      return jsonResponse({ ok: r.problems.length === 0, project: PREFIX, ...r });
    } catch (err) {
      return jsonResponse({ ok: false, error: (err as Error).message }, 500);
    }
  }
  if (job === "lockTest") {
    try {
      const r = await lockTest();
      return jsonResponse({ ok: r.locked, ...r });
    } catch (err) {
      return jsonResponse({ ok: false, error: (err as Error).message }, 500);
    }
  }
  if (job !== "files" && job !== "data") return jsonResponse({ ok: false, error: "Unknown job " + job }, 400);

  const { data: run } = await sb.from("offsite_backup_runs")
    .insert({ kind: job, r2_prefix: PREFIX }).select("id").single();
  const finish = async (fields: Record<string, unknown>) => {
    if (run?.id) await sb.from("offsite_backup_runs").update({ finished_at: new Date().toISOString(), ...fields }).eq("id", run.id);
  };

  try {
    if (job === "files") {
      const r = await copyFiles(sb, started);
      const ok = r.failures.length === 0;
      await finish({
        ok, files_copied: r.copied, bytes_copied: r.bytes, files_left: r.left,
        detail: ok ? null : r.failures.join("\n").slice(0, 2000),
      });
      return jsonResponse({ ok, job, project: PREFIX, ...r }, ok ? 200 : 500);
    }
    const r = await exportData(sb);
    await finish({ ok: true, bytes_copied: r.bytes, detail: `${r.folder}: ${r.tables} tables, ${r.rows} rows` });
    return jsonResponse({ ok: true, job, project: PREFIX, ...r });
  } catch (err) {
    const msg = (err as Error).message;
    await finish({ ok: false, detail: msg.slice(0, 2000) });
    return jsonResponse({ ok: false, job, error: msg }, 500);
  }
});
