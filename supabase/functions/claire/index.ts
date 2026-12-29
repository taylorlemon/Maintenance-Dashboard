// Claire — StoneAnchor's read-only assistant (Claire phase 1, 2026-12-23).
//
// The site sends the conversation so far; Claire answers the newest question.
// To answer, Claude (the AI) asks for lookups — "open work orders at VDR",
// "room 214's history" — and this function runs each one and hands back the
// result, until Claude has what it needs to answer.
//
// Safety rules (from the build plan):
//   * Every lookup runs with the asking person's OWN sign-in, so the
//     database's normal rules decide what can be seen. The server's master
//     key (service role) is never used here.
//   * Only logins listed in assistant_access, switched on, may ask; the
//     Executive login is refused (it can see every company). The database
//     checks this (assistant_start) before every question.
//   * Lookups are limited to the person's own company's buildings — so Barton
//     Creek (Appian) is never read from Taylor's Lionel login.
//   * Read-only: there is no lookup that changes anything.
//   * Notes and details are included (Taylor's decision, 2026-12-23).
//     Photos and files are not: only how many there are.
//   * Nothing is kept after the answer: no question or answer text is stored,
//     only a usage row (tokens, number of lookups).
// If the AI can't be reached, the reply still carries plain counts per
// building so the numbers show.
//
// Deploy (JWT verification ON — only signed-in people can call it):
//   supabase functions deploy claire
// Needs the secret ANTHROPIC_API_KEY, which Taylor saves in Supabase → Edge
// Functions → Secrets (never in the code, which is public).
// Turn off for everyone:  update assistant_access set enabled = false;

import Anthropic from "npm:@anthropic-ai/sdk@1.25.0";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SUPABASE_ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY")!;
const ANTHROPIC_API_KEY = Deno.env.get("ANTHROPIC_API_KEY");

const MODEL = "claude-haiku-5-5";
const MAX_ROUNDS = 10;          // lookups-then-answer rounds per question
const MAX_HISTORY = 30;         // earlier messages kept from the conversation
const MAX_MESSAGE_CHARS = 4000; // per message sent from the site
const ROW_LIMIT = 60;           // rows returned by one lookup

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
  });
}

// deno-lint-ignore no-explicit-any
type Sb = any;
type Building = { code: string; name: string; time_zone: string; today: string };

function todayIn(tz: string, offsetDays = 0) {
  const d = new Date(Date.now() + offsetDays * 86400000);
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

function clip(s: unknown, n: number) {
  if (s === null || s === undefined) return s;
  const t = String(s);
  return t.length > n ? t.slice(0, n) + "…" : t;
}

function str(v: unknown) { return typeof v === "string" && v.trim() ? v.trim() : undefined; }
function num(v: unknown, dflt: number, min: number, max: number) {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : dflt;
}

// ── What Claire can look up ────────────────────────────────────────────────

const TOOLS: Anthropic.Tool[] = [
  {
    name: "search_tasks",
    description:
      "Find work orders, PM (preventive maintenance) tasks, room turns or compliance items. " +
      "Returns each item's list, section, room, title, details (shortened), due date, urgent flag, repeat rule, " +
      "who created/finished it and when, plus a total count. Use status 'overdue' for items past due, " +
      "'no_due_date' for undated items (important for compliance), 'completed' with completed_since for recent work.",
    input_schema: {
      type: "object",
      properties: {
        building: { type: "string", description: "Building code, e.g. VDR. Leave out for all buildings." },
        kind: { type: "string", enum: ["work_orders", "pm", "room_turns", "compliance", "any"], description: "Which kind of list. Default any." },
        status: { type: "string", enum: ["open", "overdue", "due_soon", "no_due_date", "completed", "cancelled", "any"], description: "Default open." },
        due_within_days: { type: "integer", description: "With status due_soon: due from today through this many days ahead. Default 7." },
        completed_since: { type: "string", description: "With status completed: YYYY-MM-DD. Default 7 days ago." },
        urgent_only: { type: "boolean" },
        room: { type: "string", description: "Room name or number, exact match, e.g. 214." },
        text: { type: "string", description: "Words to find in the title or details." },
        limit: { type: "integer", description: "Max items to list (counts are always complete). Default 40, max 60." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "get_task",
    description: "Everything about one item from search_tasks: full details, every note, its history of changes, and how many photos it has.",
    input_schema: {
      type: "object",
      properties: { id: { type: "string", description: "The item's id from search_tasks." } },
      required: ["id"],
      additionalProperties: false,
    },
  },
  {
    name: "room_info",
    description: "One room's record: its notes, unit type, equipment (with install year and warranty), open and recent items, recent history, and recent housekeeping.",
    input_schema: {
      type: "object",
      properties: {
        building: { type: "string", description: "Building code." },
        room: { type: "string", description: "Room name or number." },
      },
      required: ["building", "room"],
      additionalProperties: false,
    },
  },
  {
    name: "housekeeping",
    description: "Housekeeping cleanings between two dates: counts by status (done, skipped, cancelled, in progress, not started) and type, plus the skipped/cancelled ones with reasons.",
    input_schema: {
      type: "object",
      properties: {
        building: { type: "string", description: "Building code. Leave out for all." },
        from: { type: "string", description: "YYYY-MM-DD. Default today." },
        to: { type: "string", description: "YYYY-MM-DD. Default same as from." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "work_order_trends",
    description: "Daily work order numbers over time per building: added, completed, open count, overdue count, average days to complete.",
    input_schema: {
      type: "object",
      properties: {
        building: { type: "string", description: "Building code. Leave out for all." },
        days: { type: "integer", description: "How many days back. Default 30, max 400." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "budgets_and_spending",
    description: "Yearly CapEx budgets, projects (status, budget, dates, approval, spent so far, open to-dos) and expenses (vendor, category, amount, date, status, notes).",
    input_schema: {
      type: "object",
      properties: {
        building: { type: "string", description: "Building code. Leave out for all." },
        year: { type: "integer", description: "Default this year." },
        project: { type: "string", description: "Words in a project's name, to narrow down." },
        include_expense_lines: { type: "boolean", description: "List individual expenses (up to 60). Default false: totals only." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "vendors",
    description: "Vendors: name, trade, contact, phone, email, notes, which buildings they serve, and contract end dates.",
    input_schema: {
      type: "object",
      properties: {
        building: { type: "string", description: "Building code. Leave out for all." },
        text: { type: "string", description: "Words in the name, trade or notes." },
      },
      additionalProperties: false,
    },
  },
];

const TASK_FIELDS =
  "id, property_code, room, title, details, due_date, urgent, recurrence, created_at, created_by_name, " +
  "completed_at, completed_by_name, cancelled_at, cancelled_by_name, cancel_reason, project_id, certificate_number, expires_on, " +
  "task_lists!inner(name, kind), task_sections(name)";

// deno-lint-ignore no-explicit-any
function taskRow(t: any, detailChars: number) {
  return {
    id: t.id, building: t.property_code, list: t.task_lists?.name, kind: t.task_lists?.kind,
    section: t.task_sections?.name ?? undefined, room: t.room ?? undefined, title: t.title,
    details: clip(t.details, detailChars) ?? undefined, due: t.due_date ?? undefined,
    urgent: t.urgent || undefined, repeats: t.recurrence ?? undefined,
    created: t.created_at?.slice(0, 10), created_by: t.created_by_name ?? undefined,
    completed: t.completed_at ? t.completed_at.slice(0, 16) : undefined, completed_by: t.completed_by_name ?? undefined,
    cancelled: t.cancelled_at ? t.cancelled_at.slice(0, 10) : undefined, cancel_reason: t.cancel_reason ?? undefined,
    certificate_number: t.certificate_number ?? undefined, certificate_expires: t.expires_on ?? undefined,
  };
}

class ToolError extends Error {}

function pickBuildings(all: Building[], code: unknown): Building[] {
  const c = str(code);
  if (!c) return all;
  const lc = c.toLowerCase();
  const hit = all.filter((b) => b.code.toLowerCase() === lc || b.name.toLowerCase() === lc ||
    b.name.toLowerCase().includes(lc));
  if (!hit.length) throw new ToolError(`No building "${c}". Buildings: ${all.map((b) => b.code + " (" + b.name + ")").join(", ")}`);
  return hit;
}

// deno-lint-ignore no-explicit-any
async function searchTasks(sb: Sb, all: Building[], a: any) {
  const bs = pickBuildings(all, a.building);
  const codes = bs.map((b) => b.code);
  const status = str(a.status) || "open";
  const kind = str(a.kind) || "any";
  const limit = num(a.limit, 40, 1, ROW_LIMIT);
  const latestToday = bs.map((b) => b.today).sort().slice(-1)[0];

  let q = sb.from("tasks").select(TASK_FIELDS, { count: "exact" }).in("property_code", codes);
  if (kind !== "any") q = q.eq("task_lists.kind", kind);
  const open = () => { q = q.is("completed_at", null).is("cancelled_at", null); };
  if (status === "open") open();
  else if (status === "overdue") { open(); q = q.lt("due_date", latestToday); }
  else if (status === "due_soon") {
    open();
    const ahead = num(a.due_within_days, 7, 0, 365);
    q = q.gte("due_date", bs.map((b) => b.today).sort()[0]).lte("due_date", todayIn(bs[0].time_zone, ahead));
  } else if (status === "no_due_date") { open(); q = q.is("due_date", null); }
  else if (status === "completed") {
    const since = str(a.completed_since) || todayIn(bs[0].time_zone, -7);
    q = q.not("completed_at", "is", null).gte("completed_at", since);
  } else if (status === "cancelled") q = q.not("cancelled_at", "is", null);
  if (a.urgent_only === true) q = q.eq("urgent", true);
  if (str(a.room)) q = q.eq("room", str(a.room));
  if (str(a.text)) {
    const t = str(a.text)!.replace(/[%,()]/g, " ");
    q = q.or(`title.ilike.%${t}%,details.ilike.%${t}%`);
  }
  q = status === "completed"
    ? q.order("completed_at", { ascending: false })
    : q.order("urgent", { ascending: false }).order("due_date", { ascending: true, nullsFirst: false });
  const { data, error, count } = await q.limit(status === "overdue" ? 1000 : limit);
  if (error) throw new ToolError("Lookup failed: " + error.message);

  // deno-lint-ignore no-explicit-any
  let rows = data as any[];
  let total = count ?? rows.length;
  if (status === "overdue") {
    // Each building's own "today" decides what is overdue.
    const today = new Map(bs.map((b) => [b.code, b.today]));
    rows = rows.filter((t) => t.due_date && t.due_date < (today.get(t.property_code) || latestToday));
    total = rows.length;
  }
  const byBuilding: Record<string, number> = {};
  for (const t of rows) byBuilding[t.property_code] = (byBuilding[t.property_code] || 0) + 1;
  return {
    status, kind, total,
    by_building: status === "overdue" || rows.length === total ? byBuilding : undefined,
    shown: Math.min(rows.length, limit),
    items: rows.slice(0, limit).map((t) => taskRow(t, 300)),
  };
}

// deno-lint-ignore no-explicit-any
async function getTask(sb: Sb, all: Building[], a: any) {
  const id = str(a.id);
  if (!id) throw new ToolError("Need an id.");
  const { data: t, error } = await sb.from("tasks").select(TASK_FIELDS).eq("id", id)
    .in("property_code", all.map((b) => b.code)).maybeSingle();
  if (error) throw new ToolError("Lookup failed: " + error.message);
  if (!t) throw new ToolError("No item with that id in your buildings.");
  const [notes, events, photos] = await Promise.all([
    sb.from("task_notes").select("body, author_name, created_at").eq("task_id", id).order("created_at"),
    sb.from("task_events").select("event_type, detail, actor_name, created_at").eq("task_id", id).order("created_at", { ascending: false }).limit(40),
    sb.from("task_photos").select("id", { count: "exact", head: true }).eq("task_id", id),
  ]);
  return {
    ...taskRow(t, 4000),
    // deno-lint-ignore no-explicit-any
    notes: (notes.data || []).map((n: any) => ({ when: n.created_at?.slice(0, 16), by: n.author_name, note: clip(n.body, 2000) })),
    // deno-lint-ignore no-explicit-any
    history: (events.data || []).map((e: any) => ({ when: e.created_at?.slice(0, 16), what: e.event_type, detail: clip(typeof e.detail === "string" ? e.detail : JSON.stringify(e.detail), 300), by: e.actor_name })),
    photo_count: photos.count ?? 0,
  };
}

// deno-lint-ignore no-explicit-any
async function roomInfo(sb: Sb, all: Building[], a: any) {
  const b = pickBuildings(all, a.building)[0];
  const name = str(a.room);
  if (!name) throw new ToolError("Need a room.");
  const { data: rooms, error } = await sb.from("rooms")
    .select("id, name, kind, floor, notes, archived_at, unit_types(name)")
    .eq("property_code", b.code).ilike("name", name).limit(3);
  if (error) throw new ToolError("Lookup failed: " + error.message);
  let room = rooms?.[0];
  if (!room) {
    const { data: alias } = await sb.from("room_aliases").select("room_id").eq("property_code", b.code)
      .ilike("alias", name).is("archived_at", null).limit(1);
    if (alias?.[0]) {
      const { data: r2 } = await sb.from("rooms").select("id, name, kind, floor, notes, archived_at, unit_types(name)").eq("id", alias[0].room_id).maybeSingle();
      room = r2;
    }
  }
  if (!room) throw new ToolError(`No room "${name}" at ${b.code}.`);
  const since = todayIn(b.time_zone, -60);
  const [equip, openTasks, doneTasks, events, cleans] = await Promise.all([
    sb.from("room_equipment").select("install_year, brand, model, serial, warranty_until, notes, replaced_at, equipment_types(name, expected_life_years)").eq("room_id", room.id),
    sb.from("tasks").select(TASK_FIELDS).eq("property_code", b.code).eq("room", room.name).is("completed_at", null).is("cancelled_at", null).limit(30),
    sb.from("tasks").select(TASK_FIELDS).eq("property_code", b.code).eq("room", room.name).not("completed_at", "is", null).order("completed_at", { ascending: false }).limit(15),
    sb.from("room_events").select("event_type, detail, actor_name, created_at").eq("room_id", room.id).order("created_at", { ascending: false }).limit(30),
    sb.from("cleanings").select("clean_date, finished_at, skipped_at, skip_reason, cancelled_at, notes, cleaning_types(name)").eq("room_id", room.id).gte("clean_date", since).order("clean_date", { ascending: false }).limit(20),
  ]);
  return {
    building: b.code, room: room.name, kind: room.kind, floor: room.floor, unit_type: room.unit_types?.name,
    archived: room.archived_at ? room.archived_at.slice(0, 10) : undefined, notes: clip(room.notes, 3000),
    // deno-lint-ignore no-explicit-any
    equipment: (equip.data || []).map((e: any) => ({ type: e.equipment_types?.name, installed: e.install_year, expected_life_years: e.equipment_types?.expected_life_years, brand: e.brand, model: e.model, serial: e.serial, warranty_until: e.warranty_until, notes: clip(e.notes, 300), replaced: e.replaced_at?.slice(0, 10) })),
    // deno-lint-ignore no-explicit-any
    open_items: (openTasks.data || []).map((t: any) => taskRow(t, 300)),
    // deno-lint-ignore no-explicit-any
    recently_done: (doneTasks.data || []).map((t: any) => taskRow(t, 150)),
    // deno-lint-ignore no-explicit-any
    history: (events.data || []).map((e: any) => ({ when: e.created_at?.slice(0, 16), what: e.event_type, detail: clip(typeof e.detail === "string" ? e.detail : JSON.stringify(e.detail), 300), by: e.actor_name })),
    // deno-lint-ignore no-explicit-any
    housekeeping_last_60_days: (cleans.data || []).map((c: any) => ({ date: c.clean_date, type: c.cleaning_types?.name, status: c.finished_at ? "done" : c.skipped_at ? "skipped" : c.cancelled_at ? "cancelled" : "not done", skip_reason: c.skip_reason ?? undefined, notes: clip(c.notes, 200) })),
  };
}

// deno-lint-ignore no-explicit-any
async function housekeeping(sb: Sb, all: Building[], a: any) {
  const bs = pickBuildings(all, a.building);
  const from = str(a.from) || bs[0].today;
  const to = str(a.to) || from;
  const { data, error } = await sb.from("cleanings")
    .select("property_code, clean_date, started_at, finished_at, skipped_at, skip_reason, cancelled_at, cancel_reason, notes, rooms(name), cleaning_types(name)")
    .in("property_code", bs.map((b) => b.code)).gte("clean_date", from).lte("clean_date", to).limit(5000);
  if (error) throw new ToolError("Lookup failed: " + error.message);
  const counts: Record<string, Record<string, number>> = {};
  const problems: unknown[] = [];
  // deno-lint-ignore no-explicit-any
  for (const c of data as any[]) {
    const s = c.finished_at ? "done" : c.skipped_at ? "skipped" : c.cancelled_at ? "cancelled" : c.started_at ? "in progress" : "not started";
    const key = c.property_code + " · " + (c.cleaning_types?.name || "cleaning");
    counts[key] = counts[key] || {};
    counts[key][s] = (counts[key][s] || 0) + 1;
    if ((s === "skipped" || s === "cancelled") && problems.length < ROW_LIMIT) {
      problems.push({ building: c.property_code, date: c.clean_date, room: c.rooms?.name, type: c.cleaning_types?.name, status: s, reason: c.skip_reason || c.cancel_reason, notes: clip(c.notes, 200) });
    }
  }
  return { from, to, total: (data || []).length, counts_by_building_and_type: counts, skipped_or_cancelled: problems };
}

// deno-lint-ignore no-explicit-any
async function trends(sb: Sb, all: Building[], a: any) {
  const bs = pickBuildings(all, a.building);
  const days = num(a.days, 30, 1, 400);
  const { data, error } = await sb.from("work_order_daily_stats")
    .select("property_code, stat_date, added, completed, open_count, overdue_count, completed_days_total")
    .in("property_code", bs.map((b) => b.code)).gte("stat_date", todayIn(bs[0].time_zone, -days)).order("stat_date");
  if (error) throw new ToolError("Lookup failed: " + error.message);
  // deno-lint-ignore no-explicit-any
  const rows = (data as any[]).map((r) => ({ b: r.property_code, d: r.stat_date, added: r.added, done: r.completed, open: r.open_count, overdue: r.overdue_count, avg_days_to_done: r.completed && r.completed_days_total ? Math.round(r.completed_days_total / r.completed * 10) / 10 : undefined }));
  // Long ranges: weekly rows keep it readable.
  if (days > 60) {
    return { note: "One day per week shown (that day's numbers), to keep it short.", rows: rows.filter((_, i, arr) => (arr.length - 1 - i) % 7 === 0) };
  }
  return { rows };
}

// deno-lint-ignore no-explicit-any
async function budgets(sb: Sb, all: Building[], a: any) {
  const bs = pickBuildings(all, a.building);
  const codes = bs.map((b) => b.code);
  const year = num(a.year, Number(bs[0].today.slice(0, 4)), 2000, 2100);
  const [bud, projs, exps] = await Promise.all([
    sb.from("annual_budgets").select("property_code, year, budget").in("property_code", codes).eq("year", year),
    sb.from("projects").select("id, property_code, name, description, status, project_type, budget, start_date, target_date, completed_at, approved, approved_date, denied, archived_at")
      .in("property_code", codes).is("archived_at", null),
    sb.from("expenses").select("property_code, project_id, vendor, category, amount, expense_date, status, notes")
      .in("property_code", codes).is("removed_at", null).gte("expense_date", `${year}-01-01`).lte("expense_date", `${year}-12-31`).order("expense_date", { ascending: false }).limit(5000),
  ]);
  for (const r of [bud, projs, exps]) if (r.error) throw new ToolError("Lookup failed: " + r.error.message);
  // deno-lint-ignore no-explicit-any
  let projects = projs.data as any[];
  if (str(a.project)) projects = projects.filter((p) => p.name.toLowerCase().includes(str(a.project)!.toLowerCase()));
  const projIds = new Set(projects.map((p) => p.id));
  // deno-lint-ignore no-explicit-any
  const expenses = (exps.data as any[]).filter((e) => !str(a.project) || projIds.has(e.project_id));
  const spentBy = (f: (e: { property_code: string; project_id: string; category: string }) => string) => {
    const m: Record<string, number> = {};
    for (const e of expenses) m[f(e)] = Math.round(((m[f(e)] || 0) + Number(e.amount || 0)) * 100) / 100;
    return m;
  };
  const projSpent = spentBy((e) => e.project_id || "none");
  const todos = projects.length
    ? (await sb.from("todos").select("project_id, title, due_date, completed").in("project_id", projects.map((p) => p.id)).eq("completed", false).limit(500)).data || []
    : [];
  const projName = new Map(projects.map((p) => [p.id, p.name]));
  return {
    year,
    // deno-lint-ignore no-explicit-any
    yearly_budgets: (bud.data as any[]).map((b) => ({ building: b.property_code, budget: b.budget })),
    spent_this_year_by_building: spentBy((e) => e.property_code),
    spent_this_year_by_category: spentBy((e) => (e.property_code + " · " + (e.category || "uncategorized"))),
    projects: projects.slice(0, ROW_LIMIT).map((p) => ({
      building: p.property_code, name: p.name, description: clip(p.description, 400), status: p.status, type: p.project_type,
      budget: p.budget, spent_this_year: projSpent[p.id] || 0, start: p.start_date, target: p.target_date,
      completed: p.completed_at?.slice(0, 10), approved: p.approved ? (p.approved_date || true) : undefined, denied: p.denied || undefined,
      // deno-lint-ignore no-explicit-any
      open_todos: (todos as any[]).filter((t) => t.project_id === p.id).map((t) => t.title + (t.due_date ? ` (due ${t.due_date})` : "")).slice(0, 10),
    })),
    expense_lines: a.include_expense_lines === true
      ? expenses.slice(0, ROW_LIMIT).map((e) => ({ building: e.property_code, project: projName.get(e.project_id), vendor: e.vendor, category: e.category, amount: e.amount, date: e.expense_date, status: e.status, notes: clip(e.notes, 300) }))
      : undefined,
    expense_count: expenses.length,
  };
}

// deno-lint-ignore no-explicit-any
async function vendorsLookup(sb: Sb, all: Building[], a: any, companyId: string) {
  const bs = pickBuildings(all, a.building);
  const codes = new Set(bs.map((b) => b.code));
  const { data, error } = await sb.from("vendors")
    .select("id, name, trade, contact_name, phone, email, notes, vendor_properties(property_code), vendor_contracts(expires_on, file_name, removed_at)")
    .eq("company_id", companyId).is("removed_at", null).order("name").limit(1000);
  if (error) throw new ToolError("Lookup failed: " + error.message);
  const t = str(a.text)?.toLowerCase();
  // deno-lint-ignore no-explicit-any
  const rows = (data as any[]).filter((v) => {
    // deno-lint-ignore no-explicit-any
    const serves = (v.vendor_properties || []).map((p: any) => p.property_code);
    if (str(a.building) && !serves.some((c: string) => codes.has(c))) return false;
    if (t && ![v.name, v.trade, v.notes].some((x) => (x || "").toLowerCase().includes(t))) return false;
    return true;
  });
  return {
    total: rows.length,
    vendors: rows.slice(0, ROW_LIMIT).map((v) => ({
      name: v.name, trade: v.trade, contact: v.contact_name, phone: v.phone, email: v.email, notes: clip(v.notes, 300),
      // deno-lint-ignore no-explicit-any
      buildings: (v.vendor_properties || []).map((p: any) => p.property_code),
      // deno-lint-ignore no-explicit-any
      contracts: (v.vendor_contracts || []).filter((c: any) => !c.removed_at).map((c: any) => ({ file: c.file_name, ends: c.expires_on })),
    })),
  };
}

async function runTool(sb: Sb, all: Building[], name: string, input: unknown, companyId: string) {
  const a = (input && typeof input === "object") ? input : {};
  switch (name) {
    case "search_tasks": return await searchTasks(sb, all, a);
    case "get_task": return await getTask(sb, all, a);
    case "room_info": return await roomInfo(sb, all, a);
    case "housekeeping": return await housekeeping(sb, all, a);
    case "work_order_trends": return await trends(sb, all, a);
    case "budgets_and_spending": return await budgets(sb, all, a);
    case "vendors": return await vendorsLookup(sb, all, a, companyId);
    default: throw new ToolError("Unknown lookup " + name);
  }
}

// Plain numbers per building — shown when the AI can't be reached.
async function plainCounts(sb: Sb, all: Building[]) {
  const out: Record<string, unknown> = {};
  for (const b of all) {
    const base = () => sb.from("tasks").select("id", { count: "exact", head: true }).eq("property_code", b.code).is("completed_at", null).is("cancelled_at", null);
    const [open, urgent, overdue] = await Promise.all([base(), base().eq("urgent", true), base().lt("due_date", b.today)]);
    out[b.code] = { name: b.name, open: open.count ?? 0, urgent: urgent.count ?? 0, overdue: overdue.count ?? 0 };
  }
  return out;
}

// ── How Claire behaves ─────────────────────────────────────────────────────
// Kept the same on every question (dates go in the question instead) so the
// AI service can reuse it, which makes each question cheaper.

const SYSTEM = `You are Claire, the assistant inside StoneAnchor, a facilities management system for senior living buildings. You help Taylor, who runs facilities for the company, by answering questions about what is in StoneAnchor.

What StoneAnchor holds, per building:
- Work orders (repairs), PM tasks (preventive maintenance, usually repeating), room turns (getting a room ready for a new resident) and compliance items (inspections, certificates, licenses — each should have a due date). These are all "items" on lists; an item is open until completed or cancelled. Urgent is a flag on an item.
- Rooms, each with notes, equipment and a history; housekeeping cleanings per room; daily work order numbers; CapEx budgets, projects and expenses; vendors and their contracts.

How to answer:
- Use the lookups to get facts before answering. Never guess or invent a number, name, date or item. If a lookup can't answer it, say what you'd need.
- Your answers are read aloud as well as shown, so write the way a sharp assistant talks: lead with the answer, short sentences, the few numbers that matter. Use a short bulleted list only when listing several items. No tables, no headings, no emoji.
- Refer to buildings by their full name from the list in the question, not the code, and to dates as words ("Tuesday the 22nd", "5 days overdue").
- When a list is long, give the count and the most important few (urgent first, then most overdue), and offer to go further.
- Earlier answers in this conversation were made from lookups whose results aren't repeated to you. Treat them as checked; don't apologize for them or call them unverified. Run new lookups for anything you need now, and if a new result contradicts an earlier answer, just say what's correct.
- You can only read. If asked to create, change, assign or delete something, say you can't do that yet and point to where in StoneAnchor it's done.
- Notes and details can mention residents. Only repeat personal details when they are needed to answer the question.

A rundown ("give me a rundown", "how are things", "morning briefing"): for each building, in a few sentences, cover urgent and overdue work orders (count and the worst one or two), overdue PMs, room turns due or overdue, compliance items overdue, due within 30 days, or missing a due date, and anything finished in the last day worth knowing. Start with whatever most needs Taylor's attention across all buildings. Keep the whole rundown under about 200 words unless asked for more.`;

// ── The request ────────────────────────────────────────────────────────────

type Turn = { role: "user" | "assistant"; content: string };

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS_HEADERS });
  if (req.method !== "POST") return jsonResponse({ ok: false, error: "POST only" }, 405);

  const sb = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } },
    auth: { persistSession: false },
  });
  const { data: userData, error: userErr } = await sb.auth.getUser();
  if (userErr || !userData.user) return jsonResponse({ ok: false, error: "Please sign in again." }, 401);

  const { data: profile } = await sb.from("profiles").select("id, company_id, is_executive, full_name").eq("id", userData.user.id).single();
  if (!profile) return jsonResponse({ ok: false, error: "No StoneAnchor profile for this login." }, 403);
  if (profile.is_executive) {
    return jsonResponse({ ok: false, error: "Claire is turned off for the Executive login, because it can see every company." }, 403);
  }

  // deno-lint-ignore no-explicit-any
  let body: any = {};
  try { body = await req.json(); } catch { /* empty */ }

  // The site asks "may I show Claire?" with { check: true }.
  if (body.check === true) {
    const { data: acc } = await sb.from("assistant_access").select("enabled").eq("profile_id", profile.id).maybeSingle();
    return jsonResponse({ ok: true, allowed: !!acc?.enabled, ready: !!ANTHROPIC_API_KEY });
  }

  if (typeof body.lookup === "string") body.messages = [{ role: "user", content: "(lookup test)" }];
  const history: Turn[] = (Array.isArray(body.messages) ? body.messages : [])
    // deno-lint-ignore no-explicit-any
    .filter((m: any) => (m?.role === "user" || m?.role === "assistant") && typeof m.content === "string" && m.content.trim())
    // deno-lint-ignore no-explicit-any
    .map((m: any) => ({ role: m.role, content: m.content.slice(0, MAX_MESSAGE_CHARS) }))
    .slice(-MAX_HISTORY);
  while (history.length && history[0].role !== "user") history.shift();
  if (!history.length || history[history.length - 1].role !== "user") {
    return jsonResponse({ ok: false, error: "No question to answer." }, 400);
  }

  const { data: usageId, error: startErr } = await sb.rpc("assistant_start", { p_model: MODEL });
  if (startErr) return jsonResponse({ ok: false, error: startErr.message }, 403);

  // Only this person's own company's buildings, as the database lets them see.
  const { data: props, error: propErr } = await sb.from("properties")
    .select("code, name, time_zone").eq("company_id", profile.company_id).order("code");
  if (propErr) return jsonResponse({ ok: false, error: "Couldn't read your buildings." }, 500);
  const buildings: Building[] = (props || []).map((p: { code: string; name: string; time_zone: string | null }) => {
    const tz = p.time_zone || "America/Denver";
    return { code: p.code, name: p.name, time_zone: tz, today: todayIn(tz) };
  });
  if (!buildings.length) return jsonResponse({ ok: false, error: "This login can't see any buildings." }, 403);

  // Testing aid: { lookup: "search_tasks", input: {...} } runs one lookup with
  // no AI, under the same sign-in and checks (and counts toward the limit).
  if (typeof body.lookup === "string") {
    try {
      const out = await runTool(sb, buildings, body.lookup, body.input, profile.company_id);
      await sb.rpc("assistant_finish", { p_id: usageId, p_input: 0, p_output: 0, p_lookups: 1, p_ok: true });
      return jsonResponse({ ok: true, result: out });
    } catch (err) {
      return jsonResponse({ ok: false, error: (err as Error).message }, 400);
    }
  }

  if (!ANTHROPIC_API_KEY) {
    return jsonResponse({ ok: false, error: "Claire's AI key isn't saved in Supabase yet.", counts: await plainCounts(sb, buildings) }, 503);
  }

  const now = new Date();
  const context = `[For reference — today: ${new Intl.DateTimeFormat("en-US", { timeZone: buildings[0].time_zone, weekday: "long", month: "long", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }).format(now)}. ` +
    `Your buildings: ${buildings.map((b) => `${b.code} = ${b.name} (${b.time_zone}, today ${b.today})`).join("; ")}. ` +
    `Asked by ${profile.full_name || userData.user.email}.]`;

  const messages: Anthropic.MessageParam[] = history.map((m, i) => (
    i === history.length - 1
      ? { role: "user", content: [{ type: "text", text: context }, { type: "text", text: m.content }] }
      : { role: m.role, content: m.content }
  ));

  const client = new Anthropic({ apiKey: ANTHROPIC_API_KEY });
  let inputTokens = 0, outputTokens = 0, lookups = 0;
  const finish = (ok: boolean) => sb.rpc("assistant_finish", { p_id: usageId, p_input: inputTokens, p_output: outputTokens, p_lookups: lookups, p_ok: ok });

  try {
    for (let round = 0; round < MAX_ROUNDS; round++) {
      const lastRound = round === MAX_ROUNDS - 1;
      const response = await client.messages.create({
        model: MODEL,
        max_tokens: 8000,
        system: SYSTEM,
        tools: TOOLS,
        // On the last round, no more lookups: answer with what's known.
        tool_choice: lastRound ? { type: "none" } : { type: "auto" },
        output_config: { effort: "medium" },
        cache_control: { type: "ephemeral" },
        messages,
      });
      inputTokens += (response.usage.input_tokens || 0) + (response.usage.cache_read_input_tokens || 0) + (response.usage.cache_creation_input_tokens || 0);
      outputTokens += response.usage.output_tokens || 0;

      if (response.stop_reason === "refusal") {
        await finish(false);
        return jsonResponse({ ok: true, answer: "I can't help with that one.", lookups });
      }

      const toolUses = response.content.filter((b): b is Anthropic.ToolUseBlock => b.type === "tool_use");
      if (response.stop_reason !== "tool_use" || !toolUses.length) {
        const text = response.content.filter((b): b is Anthropic.TextBlock => b.type === "text").map((b) => b.text).join("\n").trim();
        await finish(true);
        const cut = response.stop_reason === "max_tokens" ? "\n\n(That answer got cut off — ask me to continue.)" : "";
        return jsonResponse({ ok: true, answer: (text || "I couldn't find an answer to that.") + cut, lookups });
      }

      messages.push({ role: "assistant", content: response.content });
      const results: Anthropic.ToolResultBlockParam[] = [];
      for (const tu of toolUses) {
        lookups++;
        try {
          const out = await runTool(sb, buildings, tu.name, tu.input, profile.company_id);
          results.push({ type: "tool_result", tool_use_id: tu.id, content: JSON.stringify(out) });
        } catch (err) {
          results.push({ type: "tool_result", tool_use_id: tu.id, is_error: true, content: (err as Error).message });
        }
      }
      messages.push({ role: "user", content: results });
    }
    await finish(false);
    return jsonResponse({ ok: true, answer: "That needed more looking up than I can do in one go. Try asking a narrower question.", lookups });
  } catch (err) {
    await finish(false);
    let why = "Claire couldn't reach the AI just now.";
    if (err instanceof Anthropic.AuthenticationError) why = "Claire's AI key was refused. It may need replacing in Supabase.";
    else if (err instanceof Anthropic.RateLimitError) why = "Claire is being asked too much at once (or the monthly spending limit was reached). Try again shortly.";
    else if (err instanceof Anthropic.BadRequestError) why = "Claire's AI said the request was invalid: " + (err as Error).message;
    else if (err instanceof Anthropic.APIError) why = `Claire's AI had a problem (${(err as Anthropic.APIError).status}). Try again shortly.`;
    console.error("claire:", err);
    return jsonResponse({ ok: false, error: why, counts: await plainCounts(sb, buildings) }, 502);
  }
});
