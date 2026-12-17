// Year-End Report (Admin → Year-End Report): a wrap-up of one building's year,
// or every building in the company.
//
//   Part 1 — a 1–2 page PDF per building for owners and management: the year
//            at a glance compared with last year, work orders by month, busiest
//            rooms and repeat problems, spending vs budget, room turns, PM,
//            compliance status, housekeeping, and a look at the year ahead.
//            No staff names in the PDF.
//   Part 2 — the data logs behind it: one Excel workbook with a tab per area,
//            and the same tabs as separate Excel files in the zip download.
//
// Built entirely in the browser from records the person can already see (the
// same way Admin → Company → Download All Their Data works); nothing is saved.
// Uses the PDF helpers in js/company-report.js (crTable, crHeading,
// crDrawChart…) and js/xlsx-writer.js.
//
// The year is a calendar year in each building's own time zone. If it isn't
// over yet the report runs "year to date", and last year's numbers cover the
// same dates so the comparison is fair. Cancelled tasks (entered by mistake)
// never count.

// A PM round done within this many days of its due date counts as on time.
var YE_PM_GRACE_DAYS = 7;

var YE_TYPE_LABEL = { improvement: "Improvement", repair_replacement: "Repair/Replacement", other: "Other" };

var YE_IMPORT_NAMES = { "asana import": "Asana", "trello import": "Trello" };

// Words too common to point at a repeat problem ("fix the sink" and "sink
// leaking" share "sink", not "fix" or "the").
var YE_STOP_WORDS = ("the and for with from that this not but are was were has have had please pls needs need needed " +
  "fix fixed fixing repair repaired replace replaced replacing check checked look looking broken broke working work works " +
  "issue issues problem problems room rooms unit apt apartment resident residents res new old again still also into onto " +
  "out off its it's per get got make made put set see seems seem when there their they them then than will can cant can't " +
  "won't wont does doesn't dont don't isn't not one two all any some more very just help call called asap today tomorrow " +
  "left right front back side top bottom upper lower near next inside outside area areas general request requested " +
  "maintenance install installed installing remove removed clean cleaned cleaning needs. hung hang").split(/\s+/);

// ── Small helpers ────────────────────────────────────────────────────────────

function yeAddDays(ymd, n) {
  var d = new Date(ymd + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function yeFmt(ymd, short) {
  if (!ymd) return "—";
  return new Date(ymd.slice(0, 10) + "T12:00:00Z").toLocaleDateString("en-US",
    short ? { month: "short", day: "numeric", timeZone: "UTC" } : { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}

function yeLong(ymd) {
  return new Date(ymd + "T12:00:00Z").toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });
}

function yeIn(day, a, b) { return !!day && day >= a && day <= b; }

function yeRepeatText(rule) {
  if (!rule) return "Doesn't repeat";
  return typeof tkRepeatLabel === "function" ? tkRepeatLabel(rule) : "Repeats";
}

// "+12%", "−3%", "same", or "—" when there's nothing to compare with.
function yeChange(cur, prev) {
  if (prev === null || prev === undefined || cur === null || cur === undefined || cur === "—") return "";
  if (!prev) return cur ? "new this year" : "same as last year";
  var pct = Math.round(100 * (cur - prev) / prev);
  if (pct === 0) return "same as last year";
  return (pct > 0 ? "+" : "−") + Math.abs(pct) + "% vs last year";
}

// Compared with last year: a % change, or (when last year's records are
// incomplete) just last year's number with an asterisk. Nothing at all for a
// building with no records yet.
function yeVs(s, cur, prev, shown) {
  if (!s.first || prev === null || prev === undefined) return "";
  if (s.prevPartial) return "last year " + (shown === undefined ? prev : shown) + "*";
  return yeChange(cur, prev);
}

function yePctNum(part, whole) { return whole ? Math.round(100 * part / whole) : null; }

function yeSafeName(s) { return String(s || "").replace(/[\/\\:*?"<>|]/g, "-").trim(); }

// The words in a work order title that could name the problem.
function yeKeywords(title) {
  var words = String(title || "").toLowerCase().replace(/a\/c/g, "ac").replace(/[^a-z0-9 ]+/g, " ").split(/\s+/);
  var out = {};
  words.forEach(function(w) {
    if (!w || /^\d+$/.test(w)) return;
    if (w.length < 3 && w !== "ac" && w !== "tv") return;
    if (w.length > 4 && /[^s]s$/.test(w)) w = w.slice(0, -1);   // "toilets" → "toilet"
    if (YE_STOP_WORDS.indexOf(w) !== -1) return;
    out[w] = true;
  });
  return Object.keys(out);
}

// ── Loading ──────────────────────────────────────────────────────────────────

// The database hands back at most 1,000 rows at a time, so ask page by page
// (in a fixed order, so no row is skipped or repeated between pages).
var YE_ORDER = { properties: "code", vendor_properties: "vendor_id,property_code" };
async function yeAll(table, select, filter) {
  var out = [];
  var order = (YE_ORDER[table] || "id").split(",");
  for (var from = 0; ; from += 1000) {
    var q = filter(sb.from(table).select(select));
    order.forEach(function(c) { q = q.order(c); });
    var res = await q.range(from, from + 999);
    if (res.error) throw new Error(table + ": " + res.error.message);
    out = out.concat(res.data);
    if (res.data.length < 1000) return out;
  }
}

async function yeLoad(codes, year, progress) {
  var cid = currentCompanyId();
  var none = ["__none__"];
  var c = codes.length ? codes : none;
  progress("Gathering work orders, PM and compliance…");
  var d = {
    buildings: await yeAll("properties", "*", function(q) { return q.in("code", c); }),
    lists: await yeAll("task_lists", "*", function(q) { return q.in("property_code", c); }),
    tasks: await yeAll("tasks", "id, property_code, list_id, room, title, details, due_date, urgent, recurrence, created_at, created_by_name, completed_at, completed_by_name, cancelled_at, asana_gid",
      function(q) { return q.in("property_code", c).is("cancelled_at", null); })
  };
  progress("Gathering rooms, equipment and housekeeping…");
  d.rooms = await yeAll("rooms", "id, property_code, name, kind, archived_at", function(q) { return q.in("property_code", c); });
  d.equipment = await yeAll("room_equipment", "*", function(q) { return q.in("property_code", c); });
  d.equipmentTypes = await yeAll("equipment_types", "*", function(q) { return q.eq("company_id", cid); });
  d.cleanings = await yeAll("cleanings", "id, property_code, room_id, clean_date, cleaning_type_id, housekeeper_id, started_at, finished_at, finished_by_name, skipped_at, skip_reason, skipped_by_name, cancelled_at, schedule_id, notes",
    function(q) { return q.in("property_code", c).gte("clean_date", (year - 1) + "-01-01").lte("clean_date", year + "-12-31"); });
  d.cleaningTypes = await yeAll("cleaning_types", "*", function(q) { return q.eq("company_id", cid); });
  d.people = await yeAll("profiles", "id, full_name, email", function(q) { return q.eq("company_id", cid); });
  progress("Gathering CapEx, budgets and vendors…");
  d.projects = await yeAll("projects", "*", function(q) { return q.in("property_code", c); });
  d.expenses = await yeAll("expenses", "*", function(q) { return q.in("property_code", c).is("removed_at", null); });
  d.budgets = await yeAll("annual_budgets", "*", function(q) { return q.in("property_code", c); });
  // Each project's to-do list and history, a few hundred projects at a time.
  d.todos = [];
  d.projectLog = [];
  var pids = d.projects.map(function(p) { return p.id; });
  for (var k = 0; k < pids.length; k += 200) {
    var chunk = pids.slice(k, k + 200);
    d.todos = d.todos.concat(await yeAll("todos", "id, project_id, title, due_date, completed, completed_at, created_at", function(q) { return q.in("project_id", chunk); }));
    d.projectLog = d.projectLog.concat(await yeAll("project_log", "id, project_id, event_type, summary, created_at", function(q) { return q.in("project_id", chunk); }));
  }
  d.vendors = await yeAll("vendors", "id, name", function(q) { return q.eq("company_id", cid); });
  var vids = d.vendors.map(function(v) { return v.id; });
  d.vendorBuildings = vids.length ? await yeAll("vendor_properties", "*", function(q) { return q.in("vendor_id", vids); }) : [];
  d.contracts = vids.length ? await yeAll("vendor_contracts", "id, vendor_id, file_name, expires_on, removed_at", function(q) { return q.in("vendor_id", vids).is("removed_at", null); }) : [];
  return d;
}

// ── The numbers for one building ─────────────────────────────────────────────

function yeBuilding(prop, d, year) {
  var tz = prop.time_zone || "America/Denver";
  var Y = String(year), NY = String(year + 1);
  var today = crDay(new Date().toISOString(), tz);
  var start = Y + "-01-01", yEnd = Y + "-12-31";
  var end = today < yEnd ? today : yEnd;
  var pStart = (year - 1) + "-01-01", pEnd = (year - 1) + end.slice(4);
  var day = function(ts) { return ts ? crDay(ts, tz) : null; };

  var kind = {};
  d.lists.forEach(function(l) { if (l.property_code === prop.code) kind[l.id] = l.kind; });
  var tasks = d.tasks.filter(function(t) { return t.property_code === prop.code && kind[t.list_id]; });
  tasks.forEach(function(t) { t._c = day(t.created_at); t._d = day(t.completed_at); });
  var ofKind = function(k) { return tasks.filter(function(t) { return kind[t.list_id] === k; }); };
  var wo = ofKind("work_orders"), pm = ofKind("pm"), rt = ofKind("room_turns"), comp = ofKind("compliance");
  var openAt = function(t, e) { return t._c <= e && (!t._d || t._d > e); };

  // Work orders.
  function woPeriod(a, b) {
    var opened = wo.filter(function(t) { return yeIn(t._c, a, b); });
    var done = wo.filter(function(t) { return yeIn(t._d, a, b); });
    var days = done.map(function(t) { return (new Date(t.completed_at) - new Date(t.created_at)) / 86400000; });
    return { opened: opened.length, done: done.length,
      avgDays: days.length ? Math.round(10 * days.reduce(function(s, x) { return s + x; }, 0) / days.length) / 10 : null };
  }
  var woY = woPeriod(start, end), woP = woPeriod(pStart, pEnd);
  var months = [], byMonth = {};
  for (var m = 1; m <= 12; m++) { var ym = Y + "-" + String(m).padStart(2, "0"); months.push(ym); byMonth[ym] = { opened: 0, completed: 0 }; }
  wo.forEach(function(t) {
    if (t._c && byMonth[t._c.slice(0, 7)] && t._c <= end) byMonth[t._c.slice(0, 7)].opened++;
    if (t._d && byMonth[t._d.slice(0, 7)] && t._d <= end) byMonth[t._d.slice(0, 7)].completed++;
  });
  var busiestMonth = null;
  months.forEach(function(ym) { if (byMonth[ym].opened && (!busiestMonth || byMonth[ym].opened > byMonth[busiestMonth].opened)) busiestMonth = ym; });
  var woOpenEnd = wo.filter(function(t) { return openAt(t, end); });
  var woOverdueEnd = woOpenEnd.filter(function(t) { return t.due_date && t.due_date < end; });
  var woYear = wo.filter(function(t) { return yeIn(t._c, start, end) || yeIn(t._d, start, end) || openAt(t, end) && t._c <= end; });
  var woUrgent = wo.filter(function(t) { return t.urgent && yeIn(t._c, start, end); }).length;

  // Busiest rooms ("General" means no particular room, so it's left out).
  var roomMap = {};
  wo.forEach(function(t) {
    if (!yeIn(t._c, start, end) || !t.room || t.room.toLowerCase() === "general") return;
    var k = t.room.toLowerCase();
    if (!roomMap[k]) roomMap[k] = { room: t.room, count: 0, last: "", tasks: [] };
    roomMap[k].count++;
    roomMap[k].tasks.push(t);
    if (t._c > roomMap[k].last) roomMap[k].last = t._c;
  });
  var roomsRanked = Object.keys(roomMap).map(function(k) { return roomMap[k]; })
    .sort(function(a, b) { return b.count - a.count || (b.last > a.last ? 1 : -1) || rmCompareNames(a.room, b.room); });

  // Repeat problems: the same room, two or more work orders sharing a word.
  var repeats = [];
  roomsRanked.forEach(function(r) {
    if (r.count < 2) return;
    // The room's own name ("Building Exterior") isn't the problem.
    var ownName = yeKeywords(r.room);
    var byWord = {};
    r.tasks.forEach(function(t) {
      yeKeywords(t.title).forEach(function(w) {
        if (ownName.indexOf(w) === -1) (byWord[w] = byWord[w] || []).push(t);
      });
    });
    var used = {};
    Object.keys(byWord).map(function(w) { return { word: w, tasks: byWord[w] }; })
      .filter(function(x) { return x.tasks.length >= 2; })
      .sort(function(a, b) { return b.tasks.length - a.tasks.length || (a.word < b.word ? -1 : 1); })
      .forEach(function(x) {
        // Skip a word that only repeats work orders already listed for this room.
        var fresh = x.tasks.filter(function(t) { return !used[t.id]; });
        if (fresh.length < 1 || x.tasks.every(function(t) { return used[t.id]; })) return;
        if (repeats.filter(function(rp) { return rp.room === r.room; }).length >= 2) return;
        x.tasks.forEach(function(t) { used[t.id] = true; });
        var sorted = x.tasks.slice().sort(function(a, b) { return a._c < b._c ? -1 : 1; });
        repeats.push({ room: r.room, word: x.word, count: x.tasks.length, tasks: sorted, last: sorted[sorted.length - 1]._c });
      });
  });
  repeats.sort(function(a, b) { return b.count - a.count || (b.last > a.last ? 1 : -1); });

  // Room turns.
  function rtPeriod(a, b) {
    var done = rt.filter(function(t) { return yeIn(t._d, a, b); });
    var days = done.map(function(t) { return (new Date(t.completed_at) - new Date(t.created_at)) / 86400000; });
    return { done: done.length, avgDays: days.length ? Math.round(10 * days.reduce(function(s, x) { return s + x; }, 0) / days.length) / 10 : null };
  }
  var rtY = rtPeriod(start, end), rtP = rtPeriod(pStart, pEnd);
  var rtYear = rt.filter(function(t) { return yeIn(t._c, start, end) || yeIn(t._d, start, end) || openAt(t, end); });
  var rtOpenEnd = rt.filter(function(t) { return openAt(t, end); }).length;

  // PM: every round that was due this year, and how it went. Done within
  // YE_PM_GRACE_DAYS of its due date counts as on time (weekends, a busy week);
  // not done by then is overdue.
  function pmResult(t, e) {
    if (!t.due_date) return t._d ? "Done (no due date)" : "Open (no due date)";
    var graceEnd = yeAddDays(t.due_date, YE_PM_GRACE_DAYS);
    if (t._d && t._d <= e) return t._d <= graceEnd ? "On time" : "Late";
    if (graceEnd < e) return "Overdue";
    return t.due_date < e ? "Due now" : "Coming up";
  }
  function pmPeriod(a, b) {
    var due = pm.filter(function(t) { return yeIn(t.due_date, a, b) && t._c <= b; });
    var r = { due: due.length, onTime: 0, late: 0, overdue: 0 };
    due.forEach(function(t) {
      var x = pmResult(t, b);
      if (x === "On time") r.onTime++; else if (x === "Late") r.late++; else if (x === "Overdue") r.overdue++;
    });
    r.pct = yePctNum(r.onTime, r.onTime + r.late + r.overdue);
    return r;
  }
  var pmY = pmPeriod(start, end), pmP = pmPeriod(pStart, pEnd);
  var pmYear = pm.filter(function(t) { return yeIn(t.due_date, start, end) || yeIn(t._d, start, end) || (!t._d && t.due_date && t.due_date < end); })
    .map(function(t) { return { t: t, result: pmResult(t, end) }; });
  var pmOverdueNow = pm.filter(function(t) { return !t._d && t.due_date && t.due_date < today; }).length;
  var pmNextYear = pm.filter(function(t) { return !t._d && t.due_date && t.due_date > end; });

  // Compliance: where every item stands today, with the last time it was done.
  var lastDone = {};
  comp.forEach(function(t) {
    if (!t._d) return;
    var k = (t.room || "").toLowerCase() + "|" + (t.title || "").toLowerCase();
    if (!lastDone[k] || t._d > lastDone[k]) lastDone[k] = t._d;
  });
  var in30 = yeAddDays(today, 30);
  var compNow = comp.filter(function(t) { return !t._d; }).map(function(t) {
    var status = !t.due_date ? "No date set" : t.due_date < today ? "Overdue" : t.due_date <= in30 ? "Due within 30 days" : "Up to date";
    return { t: t, status: status, last: lastDone[(t.room || "").toLowerCase() + "|" + (t.title || "").toLowerCase()] || null };
  }).sort(function(a, b) {
    var rank = { "Overdue": 0, "Due within 30 days": 1, "Up to date": 2, "No date set": 3 };
    return rank[a.status] - rank[b.status] || ((a.t.due_date || "9") < (b.t.due_date || "9") ? -1 : 1) || (a.t.title < b.t.title ? -1 : 1);
  });
  var compDoneY = comp.filter(function(t) { return yeIn(t._d, start, end); });
  var compDoneP = comp.filter(function(t) { return yeIn(t._d, pStart, pEnd); }).length;
  var compCount = function(s) { return compNow.filter(function(x) { return x.status === s; }).length; };

  // CapEx and spending.
  var archived = {};
  d.projects.forEach(function(p) { if (p.archived_at) archived[p.id] = true; });
  var exp = d.expenses.filter(function(e) { return e.property_code === prop.code && e.expense_date && !(e.project_id && archived[e.project_id]); });
  function spendPeriod(a, b) {
    var r = { capex: 0, other: 0 };
    exp.forEach(function(e) { if (yeIn(e.expense_date, a, b)) r[e.project_id ? "capex" : "other"] += Number(e.amount) || 0; });
    r.total = r.capex + r.other;
    return r;
  }
  var spY = spendPeriod(start, end), spP = spendPeriod(pStart, pEnd);
  var budgetFor = function(y) {
    var b = d.budgets.find(function(x) { return x.property_code === prop.code && String(x.year) === String(y); });
    return b ? Number(b.budget) : null;
  };
  var expYear = exp.filter(function(e) { return yeIn(e.expense_date, start, end); })
    .sort(function(a, b) { return a.expense_date < b.expense_date ? -1 : 1; });
  var projects = d.projects.filter(function(p) { return p.property_code === prop.code && !p.archived_at; }).map(function(p) {
    var spentY = 0, spentAll = 0;
    exp.forEach(function(e) {
      if (e.project_id !== p.id) return;
      spentAll += Number(e.amount) || 0;
      if (yeIn(e.expense_date, start, end)) spentY += Number(e.amount) || 0;
    });
    var doneDay = p.completed_at ? day(p.completed_at) : null;
    return { p: p, spentY: spentY, spentAll: spentAll, doneDay: doneDay,
      expenses: exp.filter(function(e) { return e.project_id === p.id; }).sort(function(a, b) { return a.expense_date < b.expense_date ? -1 : 1; }),
      todos: (d.todos || []).filter(function(t) { return t.project_id === p.id; })
        .sort(function(a, b) { return (a.completed ? 1 : 0) - (b.completed ? 1 : 0) || (a.created_at < b.created_at ? -1 : 1); }),
      log: (d.projectLog || []).filter(function(l) { return l.project_id === p.id; }).sort(function(a, b) { return a.created_at < b.created_at ? -1 : 1; })
        .map(function(l) { return { day: day(l.created_at), summary: l.summary, type: l.event_type }; }) };
  }).filter(function(x) {
    var p = x.p;
    if (x.spentY) return true;
    if (p.status === "completed") return yeIn(x.doneDay, start, end);
    // Still going: counts if it had begun by the end of the year.
    return (p.start_date || day(p.created_at) || "") <= end;
  }).sort(function(a, b) {
    var rank = { in_progress: 0, completed: 1, on_hold: 2, planned: 3 };
    return (rank[a.p.status] || 9) - (rank[b.p.status] || 9) || b.spentY - a.spentY || (a.p.name < b.p.name ? -1 : 1);
  });

  // Housekeeping.
  var roomName = {}, roomKind = {};
  d.rooms.forEach(function(r) { if (r.property_code === prop.code) { roomName[r.id] = r.name; roomKind[r.id] = r.kind; } });
  var typeById = {};
  d.cleaningTypes.forEach(function(t) { typeById[t.id] = t; });
  var personName = {};
  d.people.forEach(function(p) { personName[p.id] = (p.full_name || "").trim() || p.email; });
  var cl = d.cleanings.filter(function(c) { return c.property_code === prop.code && !c.cancelled_at; });
  var hkStatusOf = function(c, e) {
    if (c.finished_at) return "Done";
    if (c.skipped_at) return "Skipped";
    if (c.clean_date < e && c.clean_date < today) return "Missed";
    return c.started_at ? "In progress" : "Not started";
  };
  var hkMins = function(c) { return c.started_at && c.finished_at ? Math.max(0, Math.round((new Date(c.finished_at) - new Date(c.started_at)) / 60000)) : null; };
  var clY = cl.filter(function(c) { return yeIn(c.clean_date, start, end); });
  var clP = cl.filter(function(c) { return yeIn(c.clean_date, pStart, pEnd); });
  var hk = { done: 0, skipped: 0, missed: 0, byType: {}, byRoom: {}, byPerson: {}, reasons: {}, first: null };
  clY.forEach(function(c) {
    var st = hkStatusOf(c, end);
    var tName = (typeById[c.cleaning_type_id] || {}).name || "Cleaning";
    var ty = hk.byType[tName] = hk.byType[tName] || { name: tName, target: (typeById[c.cleaning_type_id] || {}).target_minutes, done: 0, skipped: 0, missed: 0, mins: [] };
    if (!hk.first || c.clean_date < hk.first) hk.first = c.clean_date;
    if (st === "Done") {
      hk.done++; ty.done++;
      var mm = hkMins(c); if (mm !== null) ty.mins.push(mm);
      var rn = roomName[c.room_id] || "?";
      hk.byRoom[rn] = (hk.byRoom[rn] || 0) + 1;
      var who = c.finished_by_name || personName[c.housekeeper_id] || "Unknown";
      var pp = hk.byPerson[who] = hk.byPerson[who] || { name: who, done: 0, skipped: 0, missed: 0, mins: [] };
      pp.done++; if (mm !== null) pp.mins.push(mm);
    } else if (st === "Skipped") {
      hk.skipped++; ty.skipped++;
      hk.reasons[c.skip_reason || "(no reason)"] = (hk.reasons[c.skip_reason || "(no reason)"] || 0) + 1;
      var sw = c.skipped_by_name || personName[c.housekeeper_id] || "Unknown";
      (hk.byPerson[sw] = hk.byPerson[sw] || { name: sw, done: 0, skipped: 0, missed: 0, mins: [] }).skipped++;
    } else if (st === "Missed") {
      hk.missed++; ty.missed++;
      var mw = c.housekeeper_id ? (personName[c.housekeeper_id] || "Someone no longer here") : "Unassigned";
      (hk.byPerson[mw] = hk.byPerson[mw] || { name: mw, done: 0, skipped: 0, missed: 0, mins: [] }).missed++;
    }
  });
  var avg = function(a) { return a.length ? Math.round(a.reduce(function(s, x) { return s + x; }, 0) / a.length) : null; };
  hk.types = Object.keys(hk.byType).map(function(k) { var t = hk.byType[k]; t.avg = avg(t.mins); return t; })
    .sort(function(a, b) { return b.done - a.done; });
  hk.people = Object.keys(hk.byPerson).map(function(k) { var p = hk.byPerson[k]; p.avg = avg(p.mins); return p; })
    .sort(function(a, b) { return b.done - a.done; });
  var roomCounts = Object.keys(hk.byRoom).map(function(k) { return { room: k, count: hk.byRoom[k] }; });
  hk.most = roomCounts.slice().sort(function(a, b) { return b.count - a.count || rmCompareNames(a.room, b.room); }).slice(0, 5);
  hk.least = roomCounts.slice().sort(function(a, b) { return a.count - b.count || rmCompareNames(a.room, b.room); }).slice(0, 5);
  hk.rate = yePctNum(hk.done, hk.done + hk.skipped + hk.missed);
  hk.doneP = clP.filter(function(c) { return c.finished_at; }).length;
  hk.log = clY.slice().sort(function(a, b) { return a.clean_date < b.clean_date ? -1 : a.clean_date > b.clean_date ? 1 : rmCompareNames(roomName[a.room_id] || "", roomName[b.room_id] || ""); })
    .map(function(c) {
      var ty = typeById[c.cleaning_type_id] || {};
      return { c: c, status: hkStatusOf(c, end), room: roomName[c.room_id] || "?", type: ty.name || "Cleaning", target: ty.target_minutes,
        assigned: c.housekeeper_id ? (personName[c.housekeeper_id] || "Someone no longer here") : "Unassigned",
        doneBy: c.finished_by_name || c.skipped_by_name || "", mins: hkMins(c) };
    });

  // Equipment: end of life = year installed + expected life.
  var eqType = {};
  d.equipmentTypes.forEach(function(t) { eqType[t.id] = t; });
  var equipment = d.equipment.filter(function(e) { return e.property_code === prop.code; }).map(function(e) {
    var t = eqType[e.equipment_type_id] || {};
    var eol = e.install_year && t.expected_life_years ? Number(e.install_year) + Number(t.expected_life_years) : null;
    var replacedDay = e.replaced_at ? day(e.replaced_at) : null;
    var status = replacedDay ? (yeIn(replacedDay, start, end) ? "Replaced in " + Y : "Replaced") :
      eol !== null && eol <= year ? "Past expected life" : eol !== null && eol <= year + 1 ? "Reaches end of life in " + NY : "OK";
    return { e: e, type: t.name || "Equipment", life: t.expected_life_years, cost: t.replacement_cost, eol: eol, status: status,
      room: roomName[e.room_id] || "?", replacedDay: replacedDay };
  }).sort(function(a, b) { return rmCompareNames(a.room, b.room) || (a.type < b.type ? -1 : 1); });
  var eqDue = equipment.filter(function(x) { return !x.replacedDay && x.eol !== null && x.eol <= year + 1; });

  // Vendor contracts for vendors who work at this building.
  var vendorHere = {};
  d.vendorBuildings.forEach(function(vp) { if (vp.property_code === prop.code) vendorHere[vp.vendor_id] = true; });
  var vendorName = {};
  d.vendors.forEach(function(v) { vendorName[v.id] = v.name; });
  var contracts = d.contracts.filter(function(k) { return vendorHere[k.vendor_id]; }).map(function(k) {
    var status = !k.expires_on ? "No expiry date" : k.expires_on < today ? "Expired" : k.expires_on <= NY + "-12-31" ? "Renews by end of " + NY : "Current";
    return { k: k, vendor: vendorName[k.vendor_id] || "?", status: status };
  }).sort(function(a, b) { return (a.k.expires_on || "9") < (b.k.expires_on || "9") ? -1 : 1; });
  var contractsDue = contracts.filter(function(x) { return x.k.expires_on && x.k.expires_on <= NY + "-12-31"; });

  // Looking ahead.
  var compAhead = compNow.filter(function(x) { return x.t.due_date && x.t.due_date <= NY + "-12-31"; });

  // Where the history comes from, and how far back it goes.
  var first = tasks.reduce(function(m, t) { return !m || t._c < m ? t._c : m; }, null);
  var imported = {};
  wo.concat(rt, pm, comp).forEach(function(t) {
    if (!(yeIn(t._c, start, end) || yeIn(t._d, start, end))) return;
    var src = YE_IMPORT_NAMES[(t.created_by_name || "").toLowerCase()] || (t.asana_gid ? "Asana" : null);
    if (src) imported[src] = (imported[src] || 0) + 1;
  });
  var notes = [];
  if (!first) notes.push("No work orders, PM, room turns or compliance items are on record for this building yet.");
  else {
    if (first > yeAddDays(start, 31) && first <= end) notes.push("Records for this building start " + yeLong(first) + ", so " + Y + " isn't a full year of history.");
    if (first > yeAddDays(pStart, 31)) notes.push("Last year's numbers " + (first > pEnd ? "aren't available (records start " + yeLong(first) + ")" : "only cover from " + yeLong(first)) + ", so compare with care.");
  }
  Object.keys(imported).forEach(function(src) {
    notes.push(imported[src] + " of this year's records were brought in from " + src + (src === "Trello" ? "; where Trello didn't keep a finish date, the date it was reported is used." : "."));
  });
  if (hk.first && hk.first > yeAddDays(start, 31)) notes.push("Housekeeping was first tracked in StoneAnchor on " + yeLong(hk.first) + ".");
  if (clY.length) notes.push("A cleaning counts as missed only if it was on the schedule and nobody marked it done or skipped.");

  return {
    prop: prop, code: prop.code, name: prop.name, tz: tz, year: year, Y: Y, NY: NY, today: today,
    start: start, end: end, partial: end < yEnd, pStart: pStart, pEnd: pEnd,
    // Last year's records don't cover the whole period, so a % change would mislead.
    prevPartial: !first || first > yeAddDays(pStart, 31), first: first,
    months: months, byMonth: byMonth, busiestMonth: busiestMonth,
    woY: woY, woP: woP, woOpenEnd: woOpenEnd, woOverdueEnd: woOverdueEnd, woYear: woYear, woUrgent: woUrgent,
    roomsRanked: roomsRanked, repeats: repeats,
    rtY: rtY, rtP: rtP, rtYear: rtYear, rtOpenEnd: rtOpenEnd,
    pmY: pmY, pmP: pmP, pmYear: pmYear, pmOverdueNow: pmOverdueNow, pmNextYear: pmNextYear,
    compNow: compNow, compDoneY: compDoneY, compDoneP: compDoneP, compCount: compCount, compAhead: compAhead,
    spY: spY, spP: spP, budgetY: budgetFor(year), budgetP: budgetFor(year - 1), expYear: expYear, projects: projects,
    hk: hk, hkLog: hk.log, equipment: equipment, eqDue: eqDue, contracts: contracts, contractsDue: contractsDue,
    notes: notes
  };
}

// ── Part 1: the PDF ──────────────────────────────────────────────────────────

function yeText(doc, text, x, y, size, color, bold, opts) {
  doc.setFontSize(size);
  doc.setFont(undefined, bold ? "bold" : "normal");
  doc.setTextColor.apply(doc, color || CR_COLORS.ink);
  doc.text(text, x, y, opts || {});
  doc.setFont(undefined, "normal");
}

function yePeriodLabel(s) {
  return s.partial ? "January 1 – " + yeFmt(s.end, true) + ", " + s.Y + " (year to date)" : "January 1 – December 31, " + s.Y;
}

// "$1,234", or "−$704" for a refund.
function yeMoney(n) { n = Number(n) || 0; return (n < 0 ? "−" : "") + crMoney(Math.abs(n)); }

function yeMoneyOrDash(n) { return n === null || n === undefined ? "—" : crMoney(n); }

// A small two-column table: label on the left, number on the right.
function yeFacts(doc, y, left, width, rows, title, valueWidth) {
  if (title) yeText(doc, title, left, y, 9.5, CR_COLORS.accent, true);
  return crTable(doc, y + (title ? 6 : 0), ["", ""], rows, {
    showHead: "never", margin: { left: left }, tableWidth: width,
    styles: { fontSize: 7.5, cellPadding: 2.6, textColor: CR_COLORS.ink, lineColor: CR_COLORS.grid, lineWidth: 0.5 },
    columnStyles: { 1: { halign: "right", cellWidth: valueWidth || 62 } }
  });
}

function yeBuildingPages(doc, s, companyName, first) {
  if (!first) doc.addPage();
  var made = new Date().toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });

  // ── Page 1: the year at a glance ──
  yeText(doc, s.name, 40, 50, 20, CR_COLORS.accent, true);
  yeText(doc, s.Y + " Year-End Report" + (companyName ? " · " + companyName : ""), 40, 66, 10.5, CR_COLORS.ink);
  yeText(doc, yePeriodLabel(s) + " · compared with " + (s.partial ? "the same dates in " : "") + (s.year - 1) + " · made " + made, 40, 79, 8, CR_COLORS.muted);

  var star = s.prevPartial ? "*" : "";
  var vs = function(cur, prev, shown) { return yeVs(s, cur, prev, shown); };
  var tiles = [
    ["Work orders opened", s.woY.opened, vs(s.woY.opened, s.woP.opened)],
    ["Work orders completed", s.woY.done, vs(s.woY.done, s.woP.done)],
    ["Avg days to finish", s.woY.avgDays === null ? "—" : s.woY.avgDays, s.woP.avgDays === null ? "" : "last year " + s.woP.avgDays + star],
    ["Room turns completed", s.rtY.done, vs(s.rtY.done, s.rtP.done)],
    ["PM on time (within " + YE_PM_GRACE_DAYS + " days)", s.pmY.pct === null ? "—" : s.pmY.pct + "%", s.pmP.pct === null ? "" : "last year " + s.pmP.pct + "%" + star],
    ["Spent (CapEx + other)", crMoney(s.spY.total), vs(s.spY.total, s.spP.total, crMoney(s.spP.total))],
    ["Cleanings done", s.hk.done, s.hk.doneP ? vs(s.hk.done, s.hk.doneP) : ""]
  ];
  var tw = 532 / tiles.length;
  doc.setDrawColor.apply(doc, CR_COLORS.grid);
  doc.setLineWidth(0.5);
  doc.line(40, 90, 572, 90);
  tiles.forEach(function(t, i) {
    var tx = 40 + i * tw;
    yeText(doc, String(t[1]), tx, 112, String(t[1]).length > 7 ? 12.5 : 16, CR_COLORS.ink, true);
    doc.setFontSize(6.8);
    doc.setTextColor.apply(doc, CR_COLORS.muted);
    doc.text(doc.splitTextToSize(t[0].toUpperCase(), tw - 6), tx, 123);
    if (t[2]) yeText(doc, doc.splitTextToSize(t[2], tw - 6), tx, 141, 7, CR_COLORS.accent);
  });
  doc.line(40, 156, 572, 156);
  if (s.prevPartial && s.first && s.first <= s.end) {
    yeText(doc, "* Records for this building start " + yeLong(s.first) + ", so last year isn't complete.", 572, 166, 6.8, CR_COLORS.muted, false, { align: "right" });
  }

  crHeading(doc, "Work orders by month", 178);
  var y;
  if (!s.woY.opened && !s.woY.done) {
    yeText(doc, "No work orders were opened or completed this year.", 40, 196, 9, CR_COLORS.muted);
    y = 204;
  } else {
    crLegend(doc, 410, 178);
    crDrawChart(doc, s, 40, 188, 532, 118);
    y = crTable(doc, 322, [""].concat(s.months.map(function(m) { return crMonthLabel(m); })),
      [["Opened"].concat(s.months.map(function(m) { return m <= s.end.slice(0, 7) ? s.byMonth[m].opened : ""; })),
       ["Completed"].concat(s.months.map(function(m) { return m <= s.end.slice(0, 7) ? s.byMonth[m].completed : ""; }))],
      { styles: { fontSize: 7, cellPadding: 2.3, halign: "center", textColor: CR_COLORS.ink, lineColor: CR_COLORS.grid, lineWidth: 0.5 },
        headStyles: { fillColor: [245, 239, 230], textColor: CR_COLORS.muted, fontStyle: "normal" },
        columnStyles: { 0: { halign: "left", fontStyle: "bold" } } });
  }
  var openLabel = s.partial ? "Open right now" : "Open going into " + s.NY;
  y = crTable(doc, y + 10, ["Busiest month", "Avg days to finish", openLabel, "Of those, overdue", "Marked urgent"], [[
    s.busiestMonth ? crMonthLabel(s.busiestMonth) + " (" + s.byMonth[s.busiestMonth].opened + " opened)" : "—",
    s.woY.avgDays === null ? "—" : s.woY.avgDays + " days",
    s.woOpenEnd.length, s.woOverdueEnd.length, s.woUrgent
  ]], { styles: { fontSize: 8, cellPadding: 3, halign: "center", textColor: CR_COLORS.ink, lineColor: CR_COLORS.grid, lineWidth: 0.5 },
        headStyles: { fillColor: [245, 239, 230], textColor: CR_COLORS.muted, fontStyle: "normal", halign: "center" } });

  var colY = y + 26;
  crHeading(doc, "Busiest rooms", colY);
  var leftEnd = crTable(doc, colY + 8, ["Room / location", "Work orders", "Most recent"],
    s.roomsRanked.length ? s.roomsRanked.slice(0, 8).map(function(r) { return [r.room, r.count, yeFmt(r.last)]; }) : [["No room-specific work orders", "", ""]],
    { tableWidth: 250, styles: { fontSize: 7.5, cellPadding: 2.6, textColor: CR_COLORS.ink, lineColor: CR_COLORS.grid, lineWidth: 0.5 },
      columnStyles: { 1: { halign: "center" } } });
  yeText(doc, "Repeat problems", 312, colY, 11, CR_COLORS.accent, true);
  var rightEnd = crTable(doc, colY + 8, ["Room", "Keeps coming up", "Times"],
    s.repeats.length ? s.repeats.slice(0, 8).map(function(r) { return [r.room, r.word, r.count]; }) : [["None spotted", "", ""]],
    { margin: { left: 312, right: 40 }, styles: { fontSize: 7.5, cellPadding: 2.6, textColor: CR_COLORS.ink, lineColor: CR_COLORS.grid, lineWidth: 0.5 },
      columnStyles: { 2: { halign: "center", cellWidth: 40 } } });
  var y2 = Math.max(leftEnd, rightEnd) + 26;
  crHeading(doc, "Room turns, preventative maintenance and housekeeping", y2);
  var c1 = yeFacts(doc, y2 + 16, 40, 166, [
    ["Completed", s.rtY.done],
    ["Avg days per turn", s.rtY.avgDays === null ? "—" : s.rtY.avgDays],
    [s.partial ? "Open right now" : "Open at year end", s.rtOpenEnd],
    ["Last year", s.rtP.done]
  ], "Room turns");
  var c2 = yeFacts(doc, y2 + 16, 223, 166, [
    ["PM rounds due", s.pmY.due],
    ["On time (within " + YE_PM_GRACE_DAYS + " days)", s.pmY.onTime],
    ["Done late", s.pmY.late],
    ["Not done (overdue)", s.pmY.overdue],
    ["On-time rate", s.pmY.pct === null ? "—" : s.pmY.pct + "%"]
  ], "Preventative maintenance");
  var hkRows = s.hk.done + s.hk.skipped + s.hk.missed ? [
    ["Cleanings done", s.hk.done],
    ["Skipped", s.hk.skipped],
    ["Missed", s.hk.missed],
    ["Completion rate", s.hk.rate === null ? "—" : s.hk.rate + "%"],
    ["Most cleaned room", s.hk.most.length ? s.hk.most[0].room + " (" + s.hk.most[0].count + ")" : "—"]
  ] : [[{ content: "Not tracked in StoneAnchor this year", colSpan: 2, styles: { textColor: CR_COLORS.muted } }]];
  var c3 = yeFacts(doc, y2 + 16, 406, 166, hkRows, "Housekeeping", 78);
  var y3 = Math.max(c1, c2, c3);

  // ── Page 2: details and the year ahead ──
  doc.addPage();
  yeText(doc, s.name + " · " + s.Y + " Year-End Report", 40, 44, 12, CR_COLORS.accent, true);

  crHeading(doc, "Spending and CapEx", 68);
  var pct = s.budgetY ? Math.round(100 * s.spY.total / s.budgetY) + "% used" : "";
  var spendEnd = yeFacts(doc, 76, 40, 230, [
    [s.Y + " budget", s.budgetY === null ? "Not set" : crMoney(s.budgetY)],
    ["CapEx project spending", crMoney(s.spY.capex)],
    ["Other expenses", crMoney(s.spY.other)],
    ["Total spent", crMoney(s.spY.total)],
    [s.budgetY ? "Left in budget" : "", s.budgetY ? crMoney(s.budgetY - s.spY.total) + (pct ? " (" + pct + ")" : "") : ""],
    ["Spent in " + (s.year - 1) + (s.partial ? " (same dates)" : ""), crMoney(s.spP.total)]
  ].filter(function(r) { return r[0]; }), null, 105);
  var projRows = s.projects.slice(0, 8).map(function(x) {
    var st = { in_progress: "In progress", completed: "Completed " + yeFmt(x.doneDay, true), on_hold: "On hold", planned: "Planned" }[x.p.status] || x.p.status;
    return [x.p.name, st, crMoney(x.spentY)];
  });
  if (s.projects.length > 8) projRows.push([{ content: "+ " + (s.projects.length - 8) + " more — every project is on the CapEx Projects pages", colSpan: 3, styles: { textColor: CR_COLORS.muted } }]);
  var projEnd = crTable(doc, 76, ["Project", "Status", "Spent " + s.Y], projRows.length ? projRows : [["No CapEx projects this year", "", ""]],
    { margin: { left: 290, right: 40 }, styles: { fontSize: 7.5, cellPadding: 2.6, textColor: CR_COLORS.ink, lineColor: CR_COLORS.grid, lineWidth: 0.5 },
      columnStyles: { 2: { halign: "right", cellWidth: 60 }, 1: { cellWidth: 80 } } });

  var y4 = Math.max(spendEnd, projEnd) + 26;
  crHeading(doc, "Compliance status (as of " + yeFmt(s.today) + ")", y4);
  yeText(doc, s.compCount("Overdue") + " overdue · " + s.compCount("Due within 30 days") + " due within 30 days · " +
    s.compCount("Up to date") + " up to date · " + s.compCount("No date set") + " with no date · " + s.compDoneY.length + " completed in " + s.Y,
    572, y4, 7.5, CR_COLORS.muted, false, { align: "right" });
  var compRows = s.compNow.slice(0, 12).map(function(x) {
    return [(x.t.room && x.t.room.toLowerCase() !== "general" ? x.t.room + " — " : "") + x.t.title, x.last ? yeFmt(x.last) : "—", x.t.due_date ? yeFmt(x.t.due_date) : "—", x.status];
  });
  if (s.compNow.length > 12) compRows.push([{ content: "+ " + (s.compNow.length - 12) + " more in the Excel file", colSpan: 4, styles: { textColor: CR_COLORS.muted } }]);
  var y5 = crTable(doc, y4 + 8, ["Item", "Last done", "Next due", "Status"], compRows.length ? compRows : [["No compliance items set up", "", "", ""]], {
    styles: { fontSize: 7.3, cellPadding: 2.2, textColor: CR_COLORS.ink, lineColor: CR_COLORS.grid, lineWidth: 0.5 },
    columnStyles: { 1: { cellWidth: 70 }, 2: { cellWidth: 70 }, 3: { cellWidth: 92 } },
    didParseCell: function(h) {
      if (h.section === "body" && h.column.index === 3 && h.cell.raw === "Overdue") { h.cell.styles.textColor = CR_COLORS.danger; h.cell.styles.fontStyle = "bold"; }
    }
  });

  // Looking ahead.
  var y6 = y5 + 24;
  if (y6 > 640) { doc.addPage(); y6 = 50; }
  crHeading(doc, "Looking ahead to " + s.NY, y6);
  var ahead = s.compAhead.filter(function(x) { return x.t.due_date >= s.today; }).slice(0, 6)
    .map(function(x) { return [x.t.title, yeFmt(x.t.due_date)]; });
  var a1 = crTable(doc, y6 + 8, ["Compliance coming due", "Due"], ahead.length ? ahead : [["Nothing with a date yet", ""]],
    { tableWidth: 250, styles: { fontSize: 7.3, cellPadding: 2.2, textColor: CR_COLORS.ink, lineColor: CR_COLORS.grid, lineWidth: 0.5 },
      columnStyles: { 1: { cellWidth: 62 } } });
  var aheadFacts = [
    [s.partial ? "Work orders open right now" : "Work orders carried into " + s.NY, s.woOpenEnd.length],
    ["Of those, overdue", s.woOverdueEnd.length],
    ["PM rounds overdue right now", s.pmOverdueNow],
    ["Compliance items overdue right now", s.compCount("Overdue")],
    ["Vendor contracts expired or renewing by end of " + s.NY, s.contractsDue.length],
    ["Equipment at or near end of expected life", s.eqDue.length]
  ];
  var a2 = yeFacts(doc, y6 + 8, 312, 260, aheadFacts);
  if (s.contractsDue.length) {
    a2 = crTable(doc, a2 + 6, ["Contract", "Expires"], s.contractsDue.slice(0, 4).map(function(x) { return [x.vendor, yeFmt(x.k.expires_on)]; }),
      { margin: { left: 312, right: 40 }, styles: { fontSize: 7.3, cellPadding: 2.2, textColor: CR_COLORS.ink, lineColor: CR_COLORS.grid, lineWidth: 0.5 },
        columnStyles: { 1: { cellWidth: 62 } } });
  }

  if (s.notes.length || s.repeats.length) {
    var ny = Math.max(a1, a2) + 18;
    doc.setFontSize(7);
    var lines = doc.splitTextToSize("About this report: " + s.notes.join(" ") +
      (s.repeats.length ? " Repeat problems are work orders in the same room that share a key word (like \"toilet\" or \"AC\"); it's a best guess, and the Excel file lists the work orders behind each one." : ""), 532);
    if (ny + lines.length * 9 > 755) { doc.addPage(); ny = 50; }
    yeText(doc, lines, 40, ny, 7, CR_COLORS.muted);
  }

  yeProjectPages(doc, s);
}

function yeProjectStatus(p) {
  if (p.denied) return "Denied";
  return { in_progress: "In progress", completed: "Completed", on_hold: "On hold", planned: "Planned" }[p.status] || p.status || "";
}

function yeApprovalText(p) {
  var where = function(loc) { return loc ? " (" + loc + ")" : ""; };
  if (p.denied) return "Denied by " + (p.denied_by || "—") + where(p.denied_location) + (p.denied_date ? " on " + yeFmt(p.denied_date) : "");
  if (p.approved) return "Approved by " + (p.approved_by || "—") + where(p.approved_location) + (p.approved_date ? " on " + yeFmt(p.approved_date) : "");
  return "Not yet approved";
}

// One snapshot per CapEx project of the year: what it was, where it stands,
// the money, every expense with its notes, the to-do list and its history.
// Starts on a new page and runs as long as it needs to.
function yeProjectPages(doc, s) {
  if (!s.projects.length) return;
  var typeLabel = YE_TYPE_LABEL, catLabel = YE_TYPE_LABEL;
  var small = { fontSize: 7.3, cellPadding: 2.2, textColor: CR_COLORS.ink, lineColor: CR_COLORS.grid, lineWidth: 0.5, overflow: "linebreak" };
  var light = { fillColor: [245, 239, 230], textColor: CR_COLORS.muted, fontStyle: "normal" };
  var bottom = 750;
  var y;
  var room = function(h) { if (y + h > bottom) { doc.addPage(); y = 50; } };
  var table = function(head, body, opts) {
    return crTable(doc, y, head, body, Object.assign({ margin: { left: 40, right: 40, top: 50, bottom: 42 }, styles: small, headStyles: light }, opts || {}));
  };

  doc.addPage();
  y = 44;
  yeText(doc, s.name + " · " + s.Y + " CapEx Projects", 40, y, 12, CR_COLORS.accent, true);
  var totY = s.projects.reduce(function(n, x) { return n + x.spentY; }, 0);
  var done = s.projects.filter(function(x) { return x.p.status === "completed" && !x.p.denied; }).length;
  y += 14;
  yeText(doc, s.projects.length + " project" + (s.projects.length === 1 ? "" : "s") + " this year · " + done + " completed · " +
    crMoney(totY) + " spent on projects in " + s.Y + (s.budgetY ? " of a " + crMoney(s.budgetY) + " budget" : ""), 40, y, 8.5, CR_COLORS.muted);
  y += 22;

  s.projects.forEach(function(x, i) {
    var p = x.p;
    // Roughly how tall this project will be; if it won't fit in what's left of
    // the page but would fit on a fresh one, start it on a fresh one.
    doc.setFontSize(8.5);
    var est = 120 + doc.splitTextToSize(p.description || "", 532).length * 11 +
      Math.min(x.expenses.length, 21) * 16 + Math.min(x.todos.length, 16) * 16 + (x.log.length ? 24 : 0);
    if (y + est > bottom && est < bottom - 60 && y > 120) { doc.addPage(); y = 50; }
    room(120);
    if (i > 0 && y > 60) {
      doc.setDrawColor.apply(doc, CR_COLORS.accent);
      doc.setLineWidth(1);
      doc.line(40, y - 10, 572, y - 10);
      y += 6;
    }

    // Name, with its status on the right.
    var status = yeProjectStatus(p);
    doc.setFontSize(12);
    doc.setFont(undefined, "bold");
    var nameLines = doc.splitTextToSize(p.name || "Project", 420);
    yeText(doc, nameLines, 40, y, 12, CR_COLORS.ink, true);
    yeText(doc, status.toUpperCase(), 572, y, 8, p.denied ? CR_COLORS.danger : status === "Completed" ? CR_COLORS.completed : CR_COLORS.accent, true, { align: "right" });
    y += nameLines.length * 14;

    var when = [typeLabel[p.project_type] || p.project_type, p.start_date ? "Started " + yeFmt(p.start_date) : "",
      p.target_date ? "Target " + yeFmt(p.target_date) : "", x.doneDay ? "Completed " + yeFmt(x.doneDay) : ""].filter(Boolean).join(" · ");
    if (when) { yeText(doc, when, 40, y, 8, CR_COLORS.muted); y += 11; }
    yeText(doc, yeApprovalText(p), 40, y, 8, p.denied ? CR_COLORS.danger : CR_COLORS.muted);
    y += 14;

    // Description.
    doc.setFontSize(8.5);
    var desc = doc.splitTextToSize(p.description && p.description.trim() ? p.description.trim() : "No description was written for this project.", 532);
    desc.forEach(function(line) {
      room(11);
      yeText(doc, line, 40, y, 8.5, p.description && p.description.trim() ? CR_COLORS.ink : CR_COLORS.muted);
      y += 11;
    });
    y += 2;

    // The money.
    var budget = Number(p.budget) || 0;
    var left = budget - x.spentAll;
    room(40);
    y = table(["Budget", "Spent in " + s.Y, "Spent all time", budget ? (left < 0 ? "Over budget" : "Left") : "Left"],
      [[budget ? crMoney(budget) : "Not set", crMoney(x.spentY), crMoney(x.spentAll), budget ? crMoney(Math.abs(left)) + " (" + Math.round(100 * x.spentAll / budget) + "% used)" : "—"]],
      { styles: Object.assign({}, small, { fontSize: 8, halign: "center" }), headStyles: Object.assign({}, light, { halign: "center" }),
        didParseCell: function(h) { if (h.section === "body" && h.column.index === 3 && budget && left < 0) { h.cell.styles.textColor = CR_COLORS.danger; h.cell.styles.fontStyle = "bold"; } } }) + 8;

    // Every expense, with its notes.
    if (x.expenses.length) {
      room(40);
      var rows = x.expenses.slice(0, 20).map(function(e) {
        return [yeFmt(e.expense_date), e.vendor || "—", catLabel[e.category] || e.category || "", yeMoney(e.amount), e.notes || ""];
      });
      if (x.expenses.length > 20) rows.push([{ content: "+ " + (x.expenses.length - 20) + " more in the Excel file", colSpan: 5, styles: { textColor: CR_COLORS.muted } }]);
      y = table(["Expense date", "Vendor", "Category", "Amount", "Notes"], rows,
        { columnStyles: { 0: { cellWidth: 62 }, 1: { cellWidth: 110 }, 2: { cellWidth: 72 }, 3: { cellWidth: 58, halign: "right" } } }) + 8;
    } else {
      room(14);
      yeText(doc, "No expenses recorded.", 40, y + 2, 7.5, CR_COLORS.muted);
      y += 12;
    }

    // To-do list.
    if (x.todos.length) {
      room(40);
      var open = x.todos.filter(function(t) { return !t.completed; }).length;
      var todoRows = x.todos.slice(0, 15).map(function(t) {
        return [t.title, t.completed ? "Done" + (t.completed_at ? " " + yeFmt(crDay(t.completed_at, s.tz)) : "") : "Open" + (t.due_date ? ", due " + yeFmt(t.due_date) : "")];
      });
      if (x.todos.length > 15) todoRows.push([{ content: "+ " + (x.todos.length - 15) + " more in the Excel file", colSpan: 2, styles: { textColor: CR_COLORS.muted } }]);
      y = table(["To-do list (" + (x.todos.length - open) + " of " + x.todos.length + " done)", ""], todoRows,
        { columnStyles: { 1: { cellWidth: 110 } },
          didParseCell: function(h) { if (h.section === "body" && h.column.index === 1 && /^Open/.test(h.cell.raw || "")) h.cell.styles.textColor = CR_COLORS.accent; } }) + 8;
    }

    // History: approvals, status and budget changes.
    if (x.log.length) {
      doc.setFontSize(7.3);
      var hist = doc.splitTextToSize("History: " + x.log.map(function(l) { return yeFmt(l.day) + " — " + l.summary; }).join(" · "), 532);
      hist.forEach(function(line) {
        room(10);
        yeText(doc, line, 40, y + 2, 7.3, CR_COLORS.muted);
        y += 9.5;
      });
    }
    y += 26;
  });
}

// All the buildings side by side (only in the company-wide report).
function yeOverviewPage(doc, stats, companyName, year) {
  var made = new Date().toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
  yeText(doc, companyName, 40, 52, 20, CR_COLORS.accent, true);
  yeText(doc, year + " Year-End Report · every building", 40, 68, 10.5, CR_COLORS.ink);
  yeText(doc, (stats[0] ? yePeriodLabel(stats[0]) : "") + " · made " + made, 40, 81, 8, CR_COLORS.muted);
  var sum = function(f) { return stats.reduce(function(n, s) { return n + (Number(f(s)) || 0); }, 0); };
  var body = stats.map(function(s) {
    return [s.name, s.woY.opened, s.woY.done, s.woY.avgDays === null ? "—" : s.woY.avgDays, s.rtY.done,
      s.pmY.pct === null ? "—" : s.pmY.pct + "%", s.compCount("Overdue"), s.hk.done, crMoney(s.spY.total), s.budgetY === null ? "Not set" : crMoney(s.budgetY)];
  });
  if (stats.length > 1) {
    var pmOn = sum(function(s) { return s.pmY.onTime; }), pmAll = sum(function(s) { return s.pmY.onTime + s.pmY.late + s.pmY.overdue; });
    body.push(["All buildings", sum(function(s) { return s.woY.opened; }), sum(function(s) { return s.woY.done; }), "", sum(function(s) { return s.rtY.done; }),
      pmAll ? Math.round(100 * pmOn / pmAll) + "%" : "—", sum(function(s) { return s.compCount("Overdue"); }), sum(function(s) { return s.hk.done; }),
      crMoney(sum(function(s) { return s.spY.total; })), crMoney(sum(function(s) { return s.budgetY || 0; }))]);
  }
  var y = crTable(doc, 98, ["Building", "Work orders opened", "Completed", "Avg days", "Room turns", "PM on time", "Compliance overdue", "Cleanings done", "Spent", "Budget"], body, {
    styles: { fontSize: 7.8, cellPadding: 3.2, halign: "center", textColor: CR_COLORS.ink, lineColor: CR_COLORS.grid, lineWidth: 0.5 },
    columnStyles: { 0: { halign: "left", fontStyle: "bold" }, 8: { halign: "right" }, 9: { halign: "right" } },
    didParseCell: function(h) { if (h.section === "body" && h.row.index === stats.length) h.cell.styles.fontStyle = "bold"; }
  });
  var lastYear = stats.map(function(s) {
    return [s.name, yeVs(s, s.woY.opened, s.woP.opened) || "—", yeVs(s, s.rtY.done, s.rtP.done) || "—", yeVs(s, s.spY.total, s.spP.total, crMoney(s.spP.total)) || "—"];
  });
  crHeading(doc, "Compared with " + (year - 1) + (stats[0] && stats[0].partial ? " (same dates)" : ""), y + 28);
  var y2 = crTable(doc, y + 36, ["Building", "Work orders opened", "Room turns", "Spending"], lastYear, {
    styles: { fontSize: 7.8, cellPadding: 3.2, halign: "center", textColor: CR_COLORS.ink, lineColor: CR_COLORS.grid, lineWidth: 0.5 },
    columnStyles: { 0: { halign: "left", fontStyle: "bold" } }
  });
  var partial = stats.filter(function(s) { return s.first && s.prevPartial; });
  if (partial.length) {
    yeText(doc, doc.splitTextToSize("* Last year's records are incomplete for " + partial.map(function(s) { return s.name + " (they start " + yeLong(s.first) + ")"; }).join(", ") +
      ", so last year's number is shown instead of a % change.", 532), 40, y2 + 14, 7, CR_COLORS.muted);
  }
}

function yeBuildPdf(stats, companyName, year, title) {
  var doc = new window.jspdf.jsPDF({ unit: "pt", format: "letter" });
  var companyWide = stats.length > 1;
  if (companyWide) yeOverviewPage(doc, stats, companyName, year);
  stats.forEach(function(s, i) { yeBuildingPages(doc, s, companyName, !companyWide && i === 0); });
  var pages = doc.getNumberOfPages();
  for (var p = 1; p <= pages; p++) {
    doc.setPage(p);
    yeText(doc, title + " · StoneAnchor · page " + p + " of " + pages, 40, 772, 7.5, CR_COLORS.muted);
  }
  return doc.output("blob");
}

// ── Part 2: the data logs (Excel) ────────────────────────────────────────────

function yeCol(header, width, type) { return { header: header, width: width, type: type || "text" }; }

function yeSource(t) {
  return YE_IMPORT_NAMES[(t.created_by_name || "").toLowerCase()] || (t.asana_gid ? "Asana" : "StoneAnchor");
}

function yeWoStatus(t, s) {
  if (t._d && t._d <= s.end) return "Done";
  return t.due_date && t.due_date < s.end ? "Overdue" : "Open";
}

function yeDaysToFinish(t) {
  return t.completed_at ? Math.round(10 * (new Date(t.completed_at) - new Date(t.created_at)) / 86400000) / 10 : null;
}

// Every tab, in order. Each has a Building column so the company-wide file can
// be sorted and filtered by building.
function yeSheets(stats) {
  var B = yeCol("Building", 24);
  var sheets = [];
  var rows = function(f) { return stats.reduce(function(out, s) { return out.concat(f(s)); }, []); };

  sheets.push({ name: "Summary", columns: [B, yeCol("Area", 18), yeCol("Measure", 40), yeCol("This year", 14, "dec1"), yeCol("Last year", 14, "dec1"), yeCol("Change", 20)],
    rows: rows(function(s) {
      var r = function(area, label, cur, prev, money) {
        return [s.name, area, label + (money ? " ($)" : ""), cur === null ? null : cur, prev === null ? null : prev, prev === null || prev === undefined ? "" : yeChange(cur, prev)];
      };
      return [
        r("Work orders", "Opened", s.woY.opened, s.woP.opened),
        r("Work orders", "Completed", s.woY.done, s.woP.done),
        r("Work orders", "Average days to finish", s.woY.avgDays, s.woP.avgDays),
        r("Work orders", s.partial ? "Open right now" : "Open at year end", s.woOpenEnd.length, null),
        r("Work orders", "Overdue at " + (s.partial ? "today" : "year end"), s.woOverdueEnd.length, null),
        r("Work orders", "Marked urgent", s.woUrgent, null),
        r("Room turns", "Completed", s.rtY.done, s.rtP.done),
        r("Room turns", "Average days per turn", s.rtY.avgDays, s.rtP.avgDays),
        r("PM", "Rounds due", s.pmY.due, s.pmP.due),
        r("PM", "Done on time (within " + YE_PM_GRACE_DAYS + " days of due)", s.pmY.onTime, s.pmP.onTime),
        r("PM", "Done late", s.pmY.late, s.pmP.late),
        r("PM", "Not done (overdue)", s.pmY.overdue, s.pmP.overdue),
        r("PM", "On-time rate (%)", s.pmY.pct, s.pmP.pct),
        r("Compliance", "Items completed", s.compDoneY.length, s.compDoneP),
        r("Compliance", "Overdue today", s.compCount("Overdue"), null),
        r("Compliance", "Due within 30 days", s.compCount("Due within 30 days"), null),
        r("Spending", "Budget", s.budgetY, s.budgetP, true),
        r("Spending", "CapEx project spending", s.spY.capex, s.spP.capex, true),
        r("Spending", "Other expenses", s.spY.other, s.spP.other, true),
        r("Spending", "Total spent", s.spY.total, s.spP.total, true),
        r("Housekeeping", "Cleanings done", s.hk.done, s.hk.doneP || null),
        r("Housekeeping", "Skipped", s.hk.skipped, null),
        r("Housekeeping", "Missed", s.hk.missed, null),
        r("Housekeeping", "Completion rate (%)", s.hk.rate, null),
        r("Looking ahead", "Equipment at or near end of life", s.eqDue.length, null),
        r("Looking ahead", "Vendor contracts expired or renewing by end of " + s.NY, s.contractsDue.length, null)
      ];
    }) });

  sheets.push({ name: "Work Orders", columns: [B, yeCol("Room / location", 16), yeCol("Work order", 40), yeCol("Description", 40), yeCol("Opened", 12, "date"),
    yeCol("Opened by", 20), yeCol("Due", 12, "date"), yeCol("Completed", 12, "date"), yeCol("Completed by", 20), yeCol("Days to finish", 13, "dec1"),
    yeCol("Status", 10), yeCol("Urgent", 8), yeCol("Source", 12)],
    rows: rows(function(s) {
      return s.woYear.slice().sort(function(a, b) { return a._c < b._c ? -1 : 1; }).map(function(t) {
        return [s.name, t.room, t.title, t.details, t._c, t.created_by_name, t.due_date, t._d, t.completed_by_name, yeDaysToFinish(t),
          yeWoStatus(t, s), t.urgent ? "Yes" : "", yeSource(t)];
      });
    }) });

  sheets.push({ name: "Monthly Totals", columns: [B, yeCol("Month", 12), yeCol("Opened", 10, "int"), yeCol("Completed", 11, "int")],
    rows: rows(function(s) {
      return s.months.filter(function(m) { return m <= s.end.slice(0, 7); })
        .map(function(m) { return [s.name, crMonthLabel(m, true), s.byMonth[m].opened, s.byMonth[m].completed]; });
    }) });

  sheets.push({ name: "Busiest Rooms", columns: [B, yeCol("Room / location", 18), yeCol("Work orders", 12, "int"), yeCol("Most recent", 12, "date")],
    rows: rows(function(s) { return s.roomsRanked.map(function(r) { return [s.name, r.room, r.count, r.last]; }); }) });

  sheets.push({ name: "Repeat Problems", columns: [B, yeCol("Room / location", 16), yeCol("Keeps coming up", 18), yeCol("Times", 8, "int"),
    yeCol("Work orders", 70), yeCol("Dates", 40)],
    rows: rows(function(s) {
      return s.repeats.map(function(r) {
        return [s.name, r.room, r.word, r.count, r.tasks.map(function(t) { return t.title; }).join(" | "), r.tasks.map(function(t) { return yeFmt(t._c); }).join(", ")];
      });
    }) });

  sheets.push({ name: "CapEx Projects", columns: [B, yeCol("Project", 34), yeCol("Type", 14), yeCol("Status", 12), yeCol("Budget", 12, "money"),
    yeCol("Spent this year", 14, "money"), yeCol("Spent all time", 14, "money"), yeCol("Start", 12, "date"), yeCol("Target", 12, "date"), yeCol("Completed", 12, "date"),
    yeCol("Approval", 44), yeCol("To-dos done", 11, "int"), yeCol("To-dos open", 11, "int"), yeCol("Description", 60)],
    rows: rows(function(s) {
      return s.projects.map(function(x) {
        var p = x.p;
        var todosDone = x.todos.filter(function(t) { return t.completed; }).length;
        return [s.name, p.name, YE_TYPE_LABEL[p.project_type] || p.project_type, yeProjectStatus(p),
          p.budget, x.spentY, x.spentAll, p.start_date, p.target_date, x.doneDay, yeApprovalText(p), todosDone, x.todos.length - todosDone, p.description];
      });
    }) });

  var projName = {};
  stats.forEach(function(s) { s.projects.forEach(function(x) { projName[x.p.id] = x.p.name; }); });
  sheets.push({ name: "Expenses", columns: [B, yeCol("Date", 12, "date"), yeCol("Project", 30), yeCol("Vendor", 24), yeCol("Category", 18),
    yeCol("Amount", 12, "money"), yeCol("Status", 10), yeCol("Notes", 40)],
    rows: rows(function(s) {
      return s.expYear.map(function(e) {
        return [s.name, e.expense_date, e.project_id ? (projName[e.project_id] || "(project)") : "Other expense (no project)", e.vendor, YE_TYPE_LABEL[e.category] || e.category,
          Number(e.amount), e.status, e.notes];
      });
    }) });

  sheets.push({ name: "Project Expenses", columns: [B, yeCol("Project", 30), yeCol("Date", 12, "date"), yeCol("Vendor", 24), yeCol("Category", 18),
    yeCol("Amount", 12, "money"), yeCol("Status", 10), yeCol("Notes", 50)],
    rows: rows(function(s) {
      return s.projects.reduce(function(out, x) {
        return out.concat(x.expenses.map(function(e) {
          return [s.name, x.p.name, e.expense_date, e.vendor, YE_TYPE_LABEL[e.category] || e.category, Number(e.amount), e.status, e.notes];
        }));
      }, []);
    }) });

  sheets.push({ name: "Project To-Dos", columns: [B, yeCol("Project", 30), yeCol("To-do", 50), yeCol("Done", 8), yeCol("Completed", 12, "date"), yeCol("Due", 12, "date"), yeCol("Added", 12, "date")],
    rows: rows(function(s) {
      return s.projects.reduce(function(out, x) {
        return out.concat(x.todos.map(function(t) {
          return [s.name, x.p.name, t.title, t.completed ? "Yes" : "No", t.completed_at ? crDay(t.completed_at, s.tz) : null, t.due_date, crDay(t.created_at, s.tz)];
        }));
      }, []);
    }) });

  sheets.push({ name: "Project History", columns: [B, yeCol("Project", 30), yeCol("Date", 12, "date"), yeCol("What happened", 80)],
    rows: rows(function(s) {
      return s.projects.reduce(function(out, x) {
        return out.concat(x.log.map(function(l) { return [s.name, x.p.name, l.day, l.summary]; }));
      }, []);
    }) });

  sheets.push({ name: "Budget", columns: [B, yeCol("Year", 8, "int"), yeCol("Budget", 14, "money"), yeCol("CapEx spending", 15, "money"),
    yeCol("Other expenses", 15, "money"), yeCol("Total spent", 14, "money"), yeCol("Left in budget", 14, "money"), yeCol("% of budget used", 15, "int")],
    rows: rows(function(s) {
      return [[s.Y, s.budgetY, s.spY], [String(s.year - 1) + (s.partial ? " (same dates)" : ""), s.budgetP, s.spP]].map(function(r) {
        return [s.name, parseInt(r[0], 10), r[1], r[2].capex, r[2].other, r[2].total, r[1] === null ? null : r[1] - r[2].total, r[1] ? Math.round(100 * r[2].total / r[1]) : null];
      });
    }) });

  sheets.push({ name: "Compliance", columns: [B, yeCol("Item", 44), yeCol("Room / location", 14), yeCol("Status", 18), yeCol("Next due", 12, "date"),
    yeCol("Last done", 12, "date"), yeCol("Repeats", 18)],
    rows: rows(function(s) {
      return s.compNow.map(function(x) { return [s.name, x.t.title, x.t.room, x.status, x.t.due_date, x.last, yeRepeatText(x.t.recurrence)]; });
    }) });

  sheets.push({ name: "Compliance Completed", columns: [B, yeCol("Item", 44), yeCol("Room / location", 14), yeCol("Was due", 12, "date"),
    yeCol("Completed", 12, "date"), yeCol("Completed by", 20), yeCol("On time", 9)],
    rows: rows(function(s) {
      return s.compDoneY.slice().sort(function(a, b) { return a._d < b._d ? -1 : 1; }).map(function(t) {
        return [s.name, t.title, t.room, t.due_date, t._d, t.completed_by_name, t.due_date ? (t._d <= t.due_date ? "Yes" : "No") : ""];
      });
    }) });

  sheets.push({ name: "Room Turns", columns: [B, yeCol("Room", 12), yeCol("Room turn", 40), yeCol("Opened", 12, "date"), yeCol("Due", 12, "date"),
    yeCol("Completed", 12, "date"), yeCol("Completed by", 20), yeCol("Days", 8, "dec1"), yeCol("Status", 10), yeCol("Source", 12)],
    rows: rows(function(s) {
      return s.rtYear.slice().sort(function(a, b) { return a._c < b._c ? -1 : 1; }).map(function(t) {
        return [s.name, t.room, t.title, t._c, t.due_date, t._d, t.completed_by_name, yeDaysToFinish(t), yeWoStatus(t, s), yeSource(t)];
      });
    }) });

  sheets.push({ name: "PM", columns: [B, yeCol("Room / location", 16), yeCol("PM task", 44), yeCol("Due", 12, "date"), yeCol("Completed", 12, "date"),
    yeCol("Completed by", 20), yeCol("Result", 18), yeCol("Repeats", 20)],
    rows: rows(function(s) {
      return s.pmYear.slice().sort(function(a, b) { return (a.t.due_date || a.t._d || "") < (b.t.due_date || b.t._d || "") ? -1 : 1; }).map(function(x) {
        return [s.name, x.t.room, x.t.title, x.t.due_date, x.t._d, x.t.completed_by_name, x.result, yeRepeatText(x.t.recurrence)];
      });
    }) });

  sheets.push({ name: "Housekeeping Log", columns: [B, yeCol("Date", 12, "date"), yeCol("Room", 10), yeCol("Cleaning", 18), yeCol("Assigned to", 22),
    yeCol("Done / skipped by", 22), yeCol("Status", 12), yeCol("Minutes", 9, "int"), yeCol("Target", 8, "int"), yeCol("Skip reason", 22),
    yeCol("From", 10), yeCol("Notes", 30)],
    rows: rows(function(s) {
      return s.hkLog.map(function(x) {
        return [s.name, x.c.clean_date, x.room, x.type, x.assigned, x.doneBy, x.status, x.mins, x.target, x.c.skip_reason, x.c.schedule_id ? "Schedule" : "One-off", x.c.notes];
      });
    }) });

  sheets.push({ name: "Housekeeping Summary", columns: [B, yeCol("Cleaning type", 20), yeCol("Done", 8, "int"), yeCol("Skipped", 9, "int"),
    yeCol("Missed", 9, "int"), yeCol("Avg minutes", 11, "int"), yeCol("Target minutes", 13, "int")],
    rows: rows(function(s) { return s.hk.types.map(function(t) { return [s.name, t.name, t.done, t.skipped, t.missed, t.avg, t.target]; }); }) });

  sheets.push({ name: "Housekeeping by Person", columns: [B, yeCol("Housekeeper", 24), yeCol("Done", 8, "int"), yeCol("Skipped", 9, "int"),
    yeCol("Missed (assigned)", 16, "int"), yeCol("Avg minutes", 11, "int")],
    rows: rows(function(s) { return s.hk.people.map(function(p) { return [s.name, p.name, p.done, p.skipped, p.missed, p.avg]; }); }) });

  sheets.push({ name: "Rooms Cleaned", columns: [B, yeCol("Room", 12), yeCol("Cleanings done", 15, "int")],
    rows: rows(function(s) {
      return Object.keys(s.hk.byRoom).sort(function(a, b) { return s.hk.byRoom[b] - s.hk.byRoom[a] || rmCompareNames(a, b); })
        .map(function(r) { return [s.name, r, s.hk.byRoom[r]]; });
    }) });

  sheets.push({ name: "Equipment", columns: [B, yeCol("Room", 12), yeCol("Equipment", 18), yeCol("Brand", 14), yeCol("Model", 14), yeCol("Serial", 14),
    yeCol("Installed", 10, "int"), yeCol("Expected life (yrs)", 16, "int"), yeCol("End of life", 11, "int"), yeCol("Replacement cost", 15, "money"),
    yeCol("Warranty until", 13, "date"), yeCol("Status", 26)],
    rows: rows(function(s) {
      return s.equipment.map(function(x) {
        var e = x.e;
        return [s.name, x.room, x.type, e.brand, e.model, e.serial, e.install_year, x.life, x.eol, x.cost, e.warranty_until, x.status];
      });
    }) });

  sheets.push({ name: "Vendor Contracts", columns: [B, yeCol("Vendor", 26), yeCol("File", 30), yeCol("Expires", 12, "date"), yeCol("Status", 24)],
    rows: rows(function(s) { return s.contracts.map(function(x) { return [s.name, x.vendor, x.k.file_name, x.k.expires_on, x.status]; }); }) });

  sheets.push({ name: "Looking Ahead", columns: [B, yeCol("Area", 16), yeCol("Item", 44), yeCol("Date", 12, "date"), yeCol("Detail", 30)],
    rows: rows(function(s) {
      var out = [];
      s.compAhead.forEach(function(x) { out.push([s.name, "Compliance", x.t.title, x.t.due_date, x.status]); });
      s.pmNextYear.slice().sort(function(a, b) { return a.due_date < b.due_date ? -1 : 1; }).forEach(function(t) {
        out.push([s.name, "PM", (t.room && t.room.toLowerCase() !== "general" ? t.room + " — " : "") + t.title, t.due_date, yeRepeatText(t.recurrence)]);
      });
      s.contractsDue.forEach(function(x) { out.push([s.name, "Vendor contract", x.vendor + (x.k.file_name ? " (" + x.k.file_name + ")" : ""), x.k.expires_on, x.status]); });
      s.eqDue.forEach(function(x) { out.push([s.name, "Equipment", x.room + " — " + x.type, x.eol + "-01-01", x.status]); });
      s.woOpenEnd.slice().sort(function(a, b) { return a._c < b._c ? -1 : 1; }).forEach(function(t) {
        out.push([s.name, "Open work order", t.room + " — " + t.title, t.due_date, t.due_date && t.due_date < s.end ? "Overdue" : "Open since " + yeFmt(t._c)]);
      });
      return out;
    }) });

  sheets.push({ name: "Notes", columns: [B, yeCol("Note", 120)],
    rows: rows(function(s) {
      return [[s.name, "Covers " + yePeriodLabel(s) + ", compared with " + (s.partial ? "the same dates in " : "") + (s.year - 1) + ". Days and months are in the building's own time zone (" + s.tz + ")."]]
        .concat(s.notes.map(function(n) { return [s.name, n]; }))
        .concat([[s.name, "A PM round counts as on time if it was done within " + YE_PM_GRACE_DAYS + " days of its due date, and overdue if it still wasn't done after that."]])
        .concat([[s.name, "Work orders entered by mistake (cancelled) are left out everywhere. Repeat problems are a best guess: work orders in the same room sharing a key word."]]);
    }) });
  return sheets;
}

function yeXlsxBlob(sheets) {
  return buildXlsxWorkbookSheets(JSZip, sheets).generateAsync({ type: "blob", compression: "DEFLATE",
    mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
}

function yeSave(blob, fileName) {
  var a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(function() { URL.revokeObjectURL(a.href); }, 2000);
}

// ── The Admin screen ─────────────────────────────────────────────────────────

function renderYearEndPanel() {
  var yearSel = document.getElementById("yeYear"), bSel = document.getElementById("yeBuilding");
  if (!yearSel || !bSel) return;
  var thisYear = new Date().getFullYear();
  if (!yearSel.options.length) {
    for (var y = thisYear; y >= thisYear - 4; y--) yearSel.add(new Option(y === thisYear ? y + " (year to date)" : String(y), String(y)));
  }
  var keep = bSel.value;
  var buildings = PROPERTIES.slice().sort(function(a, b) { return a.name.localeCompare(b.name); });
  bSel.innerHTML = buildings.map(function(p) { return '<option value="' + escapeHtml(p.code) + '">' + escapeHtml(p.name) + '</option>'; }).join("") +
    (buildings.length > 1 ? '<option value="__all">All buildings (company-wide)</option>' : "");
  var want = keep || (typeof activeCommunity !== "undefined" && activeCommunity && activeCommunity !== "all" ? activeCommunity : "");
  if (want && Array.prototype.some.call(bSel.options, function(o) { return o.value === want; })) bSel.value = want;
}

async function runYearEndReport(what) {
  var status = document.getElementById("yeStatus");
  var buttons = document.querySelectorAll(".ye-btn");
  var year = parseInt(document.getElementById("yeYear").value, 10);
  var pick = document.getElementById("yeBuilding").value;
  var codes = pick === "__all" ? PROPERTIES.map(function(p) { return p.code; }) : [pick];
  if (!codes.length || !pick) return;
  buttons.forEach(function(b) { b.disabled = true; });
  status.style.color = "";
  var progress = function(t) { status.textContent = t; };
  try {
    var d = await yeLoad(codes, year, progress);
    progress("Working out the numbers…");
    var stats = d.buildings.slice().sort(function(a, b) { return a.name.localeCompare(b.name); }).map(function(p) { return yeBuilding(p, d, year); });
    var company = companyName(currentCompanyId());
    var who = pick === "__all" ? company : stats[0].name;
    var title = who + " - " + year + " Year-End Report";
    if (what === "pdf" || what === "zip") progress("Building the PDF…");
    var pdf = what === "pdf" || what === "zip" ? yeBuildPdf(stats, company, year, who + " · " + year + " Year-End Report") : null;
    if (what === "pdf") { yeSave(pdf, yeSafeName(title) + ".pdf"); }
    else {
      progress("Building the Excel file…");
      var sheets = yeSheets(stats);
      var book = await yeXlsxBlob(sheets);
      if (what === "xlsx") yeSave(book, yeSafeName(title) + " - Data.xlsx");
      else {
        progress("Building the zip file…");
        var zip = new JSZip();
        zip.file("1 - " + yeSafeName(title) + ".pdf", pdf);
        zip.file("2 - " + yeSafeName(title) + " - All Data.xlsx", book);
        for (var i = 0; i < sheets.length; i++) {
          zip.file("3 - Data by area/" + String(i + 1).padStart(2, "0") + " " + sheets[i].name + ".xlsx", await yeXlsxBlob([sheets[i]]));
        }
        zip.file("README.txt", title + "\r\n\r\n" +
          "1 - the PDF: the year at a glance, 1-2 pages per building.\r\n" +
          "2 - All Data.xlsx: every log behind the report, one tab per area.\r\n" +
          "3 - Data by area: the same tabs as separate Excel files, for sharing just one part.\r\n");
        yeSave(await zip.generateAsync({ type: "blob", compression: "DEFLATE" }), yeSafeName(title) + ".zip");
      }
    }
    status.textContent = "Done — check your downloads.";
  } catch (err) {
    console.error(err);
    status.style.color = "var(--danger)";
    status.textContent = "Couldn't make the report: " + (err && err.message ? err.message : err);
  } finally {
    buttons.forEach(function(b) { b.disabled = false; });
  }
}
