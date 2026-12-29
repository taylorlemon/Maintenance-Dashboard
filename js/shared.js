// Shared across every tab: the Supabase client, the signed-in user's
// session/profile/permissions, and small helpers more than one tab uses.
// Loaded before the per-tab files (js/workorders.js, js/vendors.js,
// js/admin.js, js/capex.js).

// Every facility the database lets this person see. PROPERTIES is the subset
// the site is working with right now: the same list for everyone except the
// Executive, who sees every company's facilities and works in one picked
// company at a time (see the company picker below).
let ALL_PROPERTIES = [];
let PROPERTIES = [];

async function loadProperties() {
  var res = await sb.from("properties").select("*").order("name");
  if (res.error) { console.error(res.error); return; }
  ALL_PROPERTIES = res.data.map(function(row) {
    return { code: row.code, name: row.name, companyId: row.company_id, timeZone: row.time_zone, capexSection: row.asana_capex_section_name,
      gid: row.asana_project_gid, pmGid: row.asana_pm_section_gid, rtGid: row.asana_rt_section_gid, complianceGid: row.asana_compliance_section_gid,
      taskSource: row.task_source || "asana", dailyEmail: !!row.daily_email };
  });
  applyCompanyScope();
}

// True once a building has been switched off Asana onto StoneAnchor's own task
// lists (see supabase/tasks/03-switch-off-asana.sql).
function onStoneAnchor(prop) {
  return !!prop && prop.taskSource === "stoneanchor";
}

// Staff logins (techs, front desk) can be set up by any Admin, even before a
// building has moved off Asana (they'll see their lists once it does).
function staffRoleAvailable() {
  return true;
}

function applyCompanyScope() {
  PROPERTIES = isExecutive() && activeCompany
    ? ALL_PROPERTIES.filter(function(p) { return p.companyId === activeCompany; })
    : ALL_PROPERTIES;
}

// Records the database sends back can include other companies' facilities for
// the Executive; each tab keeps only the ones in the company being worked in.
function inCurrentCompany(code) {
  return PROPERTIES.some(function(p) { return p.code === code; });
}

// Which database this copy of the site talks to. The live website always uses
// the real one. Any other copy (e.g. index.html opened straight from this
// computer) uses the test project, which holds fake companies only, and shows
// a TEST banner so the two can never be mixed up.
const LIVE_HOSTS = ["my.stoneanchor.app", "taylorlemon.github.io"];
const IS_TEST_DB = LIVE_HOSTS.indexOf(location.hostname) === -1;
const SUPABASE_URL = IS_TEST_DB
  ? "https://ffxlugjlooqdakidradi.supabase.co"
  : "https://yjrcosafkymedmownfny.supabase.co";
const SUPABASE_ANON_KEY = IS_TEST_DB
  ? "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImZmeGx1Z2psb29xZGFraWRyYWRpIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTM0MjE4NTMsImV4cCI6MjEwODk5Nzg1M30.Zh3Z5O6eGmhTST4eA1t2gjDKVAbgES01nsPPfkReM2k"
  : "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InlqcmNvc2Fma3ltZWRtb3duZm55Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODQ1NjMzOTYsImV4cCI6MjEwMDEzOTM5Nn0.7EkVhWlm1RSKdNf9gNYsvtkC8SBO7sHh_fDk8u6VBKU";

if (IS_TEST_DB) {
  document.addEventListener("DOMContentLoaded", function() {
    var banner = document.createElement("div");
    banner.className = "test-db-banner";
    banner.textContent = "TEST COPY — fake companies only. Nothing here touches the live site.";
    document.body.insertBefore(banner, document.body.firstChild);
    document.title = "TEST — " + document.title;
  });
}

// Error tracking: reports JavaScript errors to Sentry so problems can be
// caught without waiting for someone to report them. Does nothing until a
// real DSN (Sentry's project address) replaces the placeholder below.
const SENTRY_DSN = "https://e7524e9c7b498f7f6af7ce7da5754cc8@o4511895472111616.ingest.us.sentry.io/4511895481810944";
if (typeof Sentry !== "undefined" && SENTRY_DSN.indexOf("PASTE_YOUR") === -1) {
  Sentry.init({ dsn: SENTRY_DSN });
}

function daysBetween(d1, d2) {
  return Math.round((new Date(d2) - new Date(d1)) / 86400000);
}

function today0() {
  var d = new Date(); d.setHours(0,0,0,0); return d;
}

// A Staff login's job: "maintenance", "front_desk" or "housekeeping" (no job
// set counts as housekeeping, the safest). Not Staff: null. The database
// enforces the same rules (supabase/fixes/2026-12-22-b-staff-job-rules.sql);
// the page only hides what it would refuse anyway.
function myStaffJob() {
  if (!currentProfile || currentProfile.role !== "staff") return null;
  return currentProfile.job || "housekeeping";
}

// The task lists a Staff login sees, and the ones it can change.
var STAFF_SEE_KINDS  = { maintenance: ["work_orders", "pm", "room_turns"], front_desk: ["work_orders", "room_turns"], housekeeping: [] };
var STAFF_WORK_KINDS = { maintenance: ["work_orders", "pm", "room_turns"], front_desk: ["work_orders"],               housekeeping: [] };

// A due date like "2026-12-22" -> that calendar day at local midnight.
// Never use new Date("2026-12-22") for these: it reads the date as midnight
// in London, which is the evening before in Utah and Nevada, so items due
// today looked overdue and dates showed a day early.
function dateOnly(s) {
  var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(s || ""));
  return m ? new Date(+m[1], +m[2] - 1, +m[3]) : new Date(s);
}

// "Due today" / "Due tomorrow" / "Due Dec 24" for a due date.
function dueLabel(due) {
  var diff = Math.round((dateOnly(due) - today0()) / 86400000);
  if (diff === 0) return "Due today";
  if (diff === 1) return "Due tomorrow";
  return "Due " + dateOnly(due).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

// ── Navigation ───────────────────────────────────────────────────────────────
// Three areas across the top, each with a switch row underneath:
//   Maintenance       — Lists · Charts · Rooms · Equipment
//   Projects & CapEx  — Projects · Vendors
//   Compliance
// plus the ⚙ Admin button in the header. Underneath it's still one screen at
// a time, named by currentTab ("workorders", "rooms", "capex", "vendors",
// "compliance", "admin"); switchTab shows it and renderNav lights up the
// right tab and switch button.

let currentTab = "workorders";
var NAV_GROUP = { workorders: "maintenance", rooms: "maintenance", housekeeping: "housekeeping", capex: "projects", vendors: "projects", compliance: "compliance", admin: "admin" };
var navLastSub = {};   // the switch button last used in each area, to go back to

// The switch row for an area. Lists, Rooms and Equipment need a building
// whose lists are on StoneAnchor (or an Admin / the Executive, who set them up).
function navSubs(group) {
  if (group === "maintenance") {
    var lists = listBuildings().length > 0;
    return (lists ? [["lists", "Lists"]] : []).concat([["charts", "Charts"]])
      .concat(lists ? [["rooms", "Rooms"], ["equipment", "Equipment"]] : []);
  }
  if (group === "housekeeping") return [["hk-board", "Board"], ["hk-schedules", "Schedules"], ["hk-reports", "Reports"]];
  if (group === "projects") return [["projects", "Projects"], ["vendors", "Vendors"]];
  return [];
}

function navCurrentSub() {
  if (currentTab === "workorders") return workOrdersView() === "lists" ? "lists" : "charts";
  if (currentTab === "rooms") return typeof RM !== "undefined" && RM.view === "equipment" ? "equipment" : "rooms";
  if (currentTab === "housekeeping") return typeof HK !== "undefined" && (HK.view === "schedules" || HK.view === "reports") ? "hk-" + HK.view : "hk-board";
  if (currentTab === "capex") return "projects";
  if (currentTab === "vendors") return "vendors";
  return null;
}

// ── Red "something to see here" dots on the top tabs ─────────────────────────
// Maintenance: a building with a red number on Charts (loadCard in
// workorders.js). Compliance: a building with any overdue item
// (compliance.js). Each area keeps a list of building → reasons; the dot
// shows while any building has a reason, and hovering names them. It clears
// when the problem does, not when the tab is clicked. To add another area
// later (Equipment, Housekeeping), call setTabAlert with its group name.
var TAB_ALERTS = { maintenance: {}, compliance: {} };

function setTabAlert(group, code, reasons) {
  if (!TAB_ALERTS[group]) TAB_ALERTS[group] = {};
  var inView = communityProperties().some(function(p) { return p.code === code; });
  if (reasons && reasons.length && inView) TAB_ALERTS[group][code] = reasons;
  else delete TAB_ALERTS[group][code];
  drawTabAlert(group);
}

function clearTabAlerts(group) {
  TAB_ALERTS[group] = {};
  drawTabAlert(group);
}

function drawTabAlert(group) {
  var btn = document.querySelector('.top-tabs [data-group="' + group + '"]');
  if (!btn) return;
  var alerts = TAB_ALERTS[group] || {};
  var lines = Object.keys(alerts).sort().map(function(code) { return code + ": " + alerts[code].join(", "); });
  var dot = btn.querySelector(".tab-alert-dot");
  if (!lines.length) {
    if (dot) dot.remove();
    btn.removeAttribute("title");
    return;
  }
  if (!dot) {
    dot = document.createElement("span");
    dot.className = "tab-alert-dot";
    dot.setAttribute("aria-label", "Needs attention");
    btn.appendChild(dot);
  }
  btn.title = "Needs attention —\n" + lines.join("\n");
}

function renderNav() {
  var group = NAV_GROUP[currentTab];
  // Housekeeping works from the room list, so it's there wherever Rooms is.
  document.getElementById("tabHousekeeping").style.display = listBuildings().length ? "" : "none";
  document.querySelectorAll(".top-tabs [data-group]").forEach(function(b) {
    b.classList.toggle("active", b.getAttribute("data-group") === group);
  });
  document.getElementById("tabAdmin").classList.toggle("active", group === "admin");
  var nav = document.getElementById("subNav");
  var subs = navSubs(group);
  if (subs.length < 2) { nav.style.display = "none"; nav.innerHTML = ""; return; }
  var cur = navCurrentSub();
  navLastSub[group] = cur;
  nav.innerHTML = subs.map(function(s) {
    return '<button type="button" data-sub="' + s[0] + '" class="' + (s[0] === cur ? "active" : "") + '">' + s[1] + '</button>';
  }).join("");
  nav.style.display = "";
}

// A top tab: back to where you last were in that area, or its first screen.
function goNavGroup(group) {
  if (group === "compliance") { switchTab("compliance"); return; }
  var subs = navSubs(group).map(function(s) { return s[0]; });
  var want = navLastSub[group];
  if (subs.indexOf(want) === -1) {
    want = group === "maintenance" && workOrdersView() === "lists" && subs.indexOf("lists") !== -1 ? "lists" : subs[0];
  }
  goNavSub(want);
}

function goNavSub(key) {
  if (key === "lists" || key === "charts") {
    try { localStorage.setItem("woView", key === "lists" ? "lists" : "numbers"); } catch (e) {}
    if (currentTab === "workorders") showWorkOrdersView(); else switchTab("workorders");
  } else if (key === "rooms" || key === "equipment") {
    if (currentTab === "rooms") rmShowSection(key); else switchTab("rooms", key);
  } else if (key === "hk-board" || key === "hk-schedules" || key === "hk-reports") {
    var section = key.slice(3);
    if (currentTab === "housekeeping") hkShowSection(section); else switchTab("housekeeping", section);
  } else if (key === "projects") switchTab("capex");
  else if (key === "vendors") switchTab("vendors");
}

// The header's "Refresh Data" button. It used to reload only the Maintenance
// building cards (loadAll), so the screen actually open (e.g. Compliance) kept
// showing old information. Now it also reloads that screen. Rooms and
// Housekeeping redraw by themselves when something changes (js/live.js), and
// re-opening them would jump back to their first view, so they're left alone.
function refreshData() {
  loadAll();
  if (currentTab === "compliance") loadComplianceData();
  if (currentTab === "vendors") loadVendorsData();
  if (currentTab === "capex") loadCapexData();
  if (currentTab === "workorders" && workOrdersView() === "lists") openTasksTab();
}

// section: for "rooms", which part to open ("rooms" or "equipment").
function switchTab(tab, section) {
  currentTab = tab;
  renderNav();
  if (typeof tkClosePane === "function") tkClosePane();
  if (tab === "workorders") showWorkOrdersView();
  document.getElementById("workOrdersPanel").style.display = tab === "workorders" ? "" : "none";
  document.getElementById("roomsPanel").style.display = tab === "rooms" ? "" : "none";
  if (tab === "rooms") openRoomsTab(section);
  document.getElementById("housekeepingPanel").style.display = tab === "housekeeping" ? "" : "none";
  if (tab === "housekeeping") openHousekeepingTab(section);
  document.getElementById("capexPanel").style.display = tab === "capex" ? "" : "none";
  document.getElementById("vendorsPanel").style.display = tab === "vendors" ? "" : "none";
  document.getElementById("compliancePanel").style.display = tab === "compliance" ? "" : "none";
  document.getElementById("adminPanel").style.display = tab === "admin" ? "" : "none";
  if (tab === "vendors") loadVendorsData();
  if (tab === "compliance") loadComplianceData();
  if (tab === "admin") { loadAdminFacilities(); loadAdminUsers(); renderExpenseAudit(); }
}

let sb = null;
let capexSession = null;
let currentProfile = null;
let myPropertyCodes = []; // facility codes the signed-in person has been given, from profile_properties

// Goes through the "asana-proxy" Supabase Edge Function instead of calling
// Asana directly — the Asana key lives only on that server, never in this
// page, and the function itself checks that whatever project/section this
// path asks for actually belongs to a company the signed-in person can see.
// Used by both the Work Orders and Building Compliance tabs.
async function asanaFetch(path) {
  var res = await sb.functions.invoke("asana-proxy", { body: { path: path } });
  if (res.error) throw new Error("Asana request failed: " + (await edgeFunctionErrorMessage(res.error)));
  return res.data;
}

// Mirrors a CapEx to-do into the shared "CapEx To-Dos" Asana board, filed
// under the section for whichever facility the to-do belongs to. Used by
// addProjectTodo (js/capex.js). Throws on failure — callers should catch
// this and report it to Sentry rather than interrupt the person adding the
// to-do, since the to-do itself already saved successfully in Supabase.
async function asanaCreateCapexTodoTask(propertyCode, title, projectName) {
  var res = await sb.functions.invoke("asana-proxy", {
    body: { action: "createCapexTodoTask", propertyCode: propertyCode, title: title, projectName: projectName }
  });
  if (res.error) throw new Error("Asana task creation failed: " + (await edgeFunctionErrorMessage(res.error)));
  return res.data;
}

// Marks a to-do's matching Asana task complete/incomplete (if it has one —
// to-dos created before this existed, or where the initial Asana sync
// failed, simply have nothing to update). Used by toggleTodo (js/capex.js).
// Throws on failure — callers should catch this and report it to Sentry
// rather than interrupt the person checking the to-do off, since the
// checkbox itself already saved successfully in Supabase.
async function asanaSetCapexTodoCompletion(todoId, completed) {
  var res = await sb.functions.invoke("asana-proxy", {
    body: { action: "completeCapexTodoTask", todoId: todoId, completed: completed }
  });
  if (res.error) throw new Error("Asana task update failed: " + (await edgeFunctionErrorMessage(res.error)));
  return res.data;
}

// The generic wrapper message an Edge Function call fails with ("non-2xx
// status code") hides the actual reason the function rejected the request —
// pull the real one out of the response body it sent back, when there is one.
async function edgeFunctionErrorMessage(error) {
  if (error.context && typeof error.context.json === "function") {
    try {
      var body = await error.context.json();
      // Supabase itself occasionally has a brief hiccup and hands back an
      // error with no real explanation in it — that shows up here as the
      // literal text "{}", which isn't useful to show as-is.
      if (body && body.error && body.error !== "{}") return body.error;
    } catch (e) { /* response wasn't JSON — fall back to the generic message */ }
  }
  return "Supabase might be having a brief issue on their end — wait a minute and try again. (" + error.message + ")";
}

function initSupabase() {
  if (!window.supabase || SUPABASE_URL.indexOf("YOUR_SUPABASE") === 0) return null;
  return window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
}

async function initAuth() {
  sb = initSupabase();
  if (!sb) {
    var note = document.getElementById("loginNote");
    note.textContent = "Supabase isn't configured yet — set SUPABASE_URL / SUPABASE_ANON_KEY near the top of the script in index.html.";
    note.style.color = "var(--danger)";
    return;
  }

  // Invite/reset emails land here with #...&type=invite (or type=recovery) in the
  // address bar. supabase-js reads that automatically and creates a session, but
  // the person still needs to pick a password — show that screen instead of login.
  var hash = window.location.hash;
  var isFirstTimeLink = hash.indexOf("type=invite") !== -1 || hash.indexOf("type=recovery") !== -1;

  var res = await sb.auth.getSession();

  if (isFirstTimeLink && res.data.session) {
    document.getElementById("loginPanel").style.display = "none";
    document.getElementById("setPasswordPanel").style.display = "block";
    if (hash.indexOf("type=recovery") !== -1) {
      document.querySelector("#setPasswordPanel .config-title").textContent = "Set a New Password";
      document.getElementById("setPasswordNote").textContent = "Pick a new password. You'll use it from now on.";
    }
    history.replaceState(null, "", window.location.pathname + window.location.search);
    return;
  }

  if (res.data.session) { capexSession = res.data.session; onAuthed(); }
}

async function doSetPassword() {
  var pw = document.getElementById("newPasswordInput").value;
  var pw2 = document.getElementById("newPasswordInput2").value;
  var note = document.getElementById("setPasswordNote");
  if (!pw || pw.length < 8) { note.textContent = "Password must be at least 8 characters."; note.style.color = "var(--danger)"; return; }
  if (pw !== pw2) { note.textContent = "Those passwords don't match — try again."; note.style.color = "var(--danger)"; return; }
  note.textContent = "Saving…"; note.style.color = "var(--text-muted)";
  var res = await sb.auth.updateUser({ password: pw });
  if (res.error) { note.textContent = res.error.message; note.style.color = "var(--danger)"; return; }
  var sessionRes = await sb.auth.getSession();
  capexSession = sessionRes.data.session;
  document.getElementById("setPasswordPanel").style.display = "none";
  onAuthed();
}

// "Forgot your password?": emails a link that opens the Set a New Password
// screen above. The message is the same whether or not the email has a login,
// so the form can't be used to find out who does.
async function doForgotPassword() {
  var email = document.getElementById("loginEmailInput").value.trim();
  var note = document.getElementById("loginNote");
  if (!email) {
    note.textContent = "Type your email address above first, then click “Forgot your password?” again.";
    note.style.color = "var(--danger)";
    document.getElementById("loginEmailInput").focus();
    return;
  }
  var btn = document.getElementById("forgotPasswordBtn");
  btn.disabled = true;
  // Back to this page (the live site, or the test copy when it's served over the web).
  var back = window.location.protocol.indexOf("http") === 0 ? window.location.origin + window.location.pathname : undefined;
  var res = await sb.auth.resetPasswordForEmail(email, back ? { redirectTo: back } : {});
  btn.disabled = false;
  if (res.error && /rate limit|too many/i.test(res.error.message)) {
    note.textContent = "Too many reset emails were asked for just now. Wait a few minutes and try again.";
    note.style.color = "var(--danger)";
    return;
  }
  note.textContent = "If " + email + " has a StoneAnchor login, an email with a link to set a new password is on its way. Check your spam folder if it doesn't arrive in a few minutes.";
  note.style.color = "var(--success)";
}

async function doLogin() {
  var email = document.getElementById("loginEmailInput").value.trim();
  var password = document.getElementById("loginPasswordInput").value;
  if (!email || !password) { alert("Enter your email and password."); return; }
  var note = document.getElementById("loginNote");
  note.textContent = "Signing in…"; note.style.color = "var(--text-muted)";
  var res = await sb.auth.signInWithPassword({ email: email, password: password });
  if (res.error) { note.textContent = res.error.message; note.style.color = "var(--danger)"; return; }
  capexSession = res.data.session;
  onAuthed();
}

async function doSignOut() {
  if (typeof stopLiveUpdates === "function") stopLiveUpdates();
  await sb.auth.signOut();
  capexSession = null;
  currentProfile = null;
  activeCommunity = null;
  rememberCommunity(null);
  activeCompany = null;
  rememberCompany(null);
  document.getElementById("mainApp").style.display = "none";
  document.getElementById("staffApp").style.display = "none";
  document.body.classList.remove("staff-mode");
  if (typeof tkClosePane === "function") tkClosePane();
  document.getElementById("communityPicker").style.display = "none";
  document.getElementById("companyPicker").style.display = "none";
  document.getElementById("welcomeScreen").style.display = "block";
  document.getElementById("unassignedPanel").style.display = "none";
  document.getElementById("loginPanel").style.display = "block";
  document.getElementById("loginEmailInput").value = "";
  document.getElementById("loginPasswordInput").value = "";
}

// A signed-in person's row in the "profiles" table — their role (admin,
// editor, or viewer). Created automatically when they're invited; see
// supabase/schema.sql. Which facilities they can see lives separately, in
// profile_properties, loaded by loadMyPropertyCodes() below.
async function loadMyProfile() {
  var res = await sb.from("profiles").select("*").eq("id", capexSession.user.id).single();
  if (res.error) { console.error(res.error); return null; }
  return res.data;
}

// The name notes, history and "Created by" are stamped with (see
// supabase/tasks/04-names.sql) — the email until a name is set.
function myDisplayName() {
  return (currentProfile && currentProfile.full_name) || capexSession.user.email;
}

// "Asana settings" links: open or close the Asana fields next to them.
document.addEventListener("click", function(e) {
  var t = e.target.closest && e.target.closest(".asana-toggle");
  if (t) t.closest(".asana-group").classList.toggle("open");
});

function showSignedInAs() {
  var el = document.getElementById("signedInAs");
  el.textContent = "Signed in as " + myDisplayName();
  el.title = capexSession.user.email;
}

// Asked once, the first time someone signs in without a name — it's what
// their notes and history will be stamped with from then on.
function ensureMyName() {
  if (currentProfile.full_name) return Promise.resolve();
  return new Promise(function(resolve) {
    var modal = document.createElement("div");
    modal.className = "tk-modal";
    modal.innerHTML =
      '<form class="tk-modal-box tk-modal-small" role="dialog" aria-label="Your name" autocomplete="off">' +
        '<div class="tk-modal-head"><h3>What’s your name?</h3></div>' +
        '<p>It’s shown on the notes and work orders you add, so everyone (and the state) can see who did what.</p>' +
        '<input class="config-input" name="n" maxlength="80" placeholder="First and last name" required style="width:100%;margin:6px 0 10px;" />' +
        '<p class="modal-error" style="display:none"></p>' +
        '<div class="tk-sd-buttons"><button type="submit" class="config-btn">Save</button></div>' +
      '</form>';
    document.body.appendChild(modal);
    var form = modal.querySelector("form");
    form.n.focus();
    form.addEventListener("submit", async function(e) {
      e.preventDefault();
      var name = form.n.value.trim();
      if (!name) return;
      form.querySelector("button").disabled = true;
      var res = await sb.rpc("set_my_name", { n: name });
      form.querySelector("button").disabled = false;
      if (res.error) {
        var err = modal.querySelector(".modal-error");
        err.textContent = res.error.message;
        err.style.display = "block";
        return;
      }
      currentProfile.full_name = name;
      modal.remove();
      resolve();
    });
  });
}

async function loadMyPropertyCodes() {
  var res = await sb.from("profile_properties").select("property_code").eq("profile_id", capexSession.user.id);
  if (res.error) { console.error(res.error); return []; }
  return res.data.map(function(row) { return row.property_code; });
}

// Everything a signed-in person is allowed to see: every facility for an
// admin, or just the facilities they've been assigned for everyone else.
function visibleProperties() {
  if (!currentProfile || currentProfile.role === "admin") return PROPERTIES;
  return PROPERTIES.filter(function(p) { return myPropertyCodes.indexOf(p.code) !== -1; });
}

// Removes every option from a property dropdown except the facilities a
// non-admin is allowed to see. Locks the dropdown only if that leaves them
// with exactly one choice.
function restrictSelectToProperties(selectEl, codes) {
  Array.prototype.slice.call(selectEl.options).forEach(function(opt) {
    if (opt.value === "all" || opt.value === "") return;
    if (codes.indexOf(opt.value) === -1) opt.remove();
  });
  if (codes.length === 1) {
    selectEl.value = codes[0];
    selectEl.disabled = true;
  } else {
    selectEl.disabled = false;
  }
}

// Viewers can look at every tab except Admin, but can't add, edit, upload,
// or delete anything — hide the two main "add new" forms and the budget
// editor. The mutating functions themselves also refuse to run for a
// Viewer (see requireEditAccess), so this is a convenience, not the only
// thing standing in the way — the database enforces this too.
function applyViewerReadOnly() {
  var isViewer = currentProfile.role === "viewer";
  document.body.classList.toggle("role-viewer", isViewer);
  document.getElementById("projectForm").style.display = isViewer ? "none" : "";
  document.getElementById("vendorForm").style.display = isViewer ? "none" : "";
  var budgetSet = document.querySelector(".annual-budget-set");
  if (budgetSet) budgetSet.style.display = isViewer ? "none" : "";
}

function requireEditAccess() {
  if (currentProfile && currentProfile.role === "viewer") {
    alert("You have view-only access and can't make changes here.");
    return false;
  }
  return true;
}

function applyAccessRestrictions() {
  var isAdmin = currentProfile.role === "admin";
  document.getElementById("tabAdmin").style.display = isAdmin ? "" : "none";
  // Maintenance's Lists / Rooms / Equipment buttons appear once a building
  // has been switched off Asana (renderNav). The Staff role note always shows.
  renderNav();
  document.getElementById("staffRoleNote").style.display = staffRoleAvailable() ? "" : "none";
  if (isAdmin) applyFacilitiesAccess();
  applyViewerReadOnly();
  if (isAdmin) return;
  restrictSelectToProperties(document.getElementById("viewSelect"), myPropertyCodes);
  restrictSelectToProperties(document.getElementById("capexPropertySelect"), myPropertyCodes);
  restrictSelectToProperties(document.getElementById("projPropertyInput"), myPropertyCodes);
  restrictSelectToProperties(document.getElementById("vendorsPropertySelect"), myPropertyCodes);
  if (myPropertyCodes.length === 1) { capexPropertyFilter = myPropertyCodes[0]; vendorsPropertyFilter = myPropertyCodes[0]; }
}

async function onAuthed() {
  document.getElementById("loginPanel").style.display = "none";
  document.getElementById("setPasswordPanel").style.display = "none";
  document.getElementById("signedInAs").textContent = "Signed in as " + capexSession.user.email;

  currentProfile = await loadMyProfile();
  myPropertyCodes = currentProfile ? await loadMyPropertyCodes() : [];
  if (currentProfile && typeof startLiveUpdates === "function") startLiveUpdates();

  // A paused company's people can sign in but see nothing (see
  // 04-pause-and-remove.sql) — tell them why rather than show an empty site.
  var paused = currentProfile && !currentProfile.is_executive && (await sb.rpc("my_company_paused")).data === true;
  document.getElementById("unassignedTitle").textContent = paused ? "Access Paused" : "Almost There";
  document.getElementById("unassignedNote").textContent = paused
    ? "Your company's StoneAnchor access is paused right now. Please contact StoneAnchor to restore it."
    : "Your account is set up, but you haven't been given access to any facilities yet. Ask an administrator to assign you, then sign out and back in.";
  if (paused) {
    document.getElementById("unassignedPanel").style.display = "block";
    document.getElementById("welcomeScreen").style.display = "block";
    document.getElementById("mainApp").style.display = "none";
    return;
  }

  if (!currentProfile || (currentProfile.role !== "admin" && myPropertyCodes.length === 0)) {
    document.getElementById("unassignedPanel").style.display = "block";
    document.getElementById("welcomeScreen").style.display = "block";
    document.getElementById("mainApp").style.display = "none";
    return;
  }

  document.getElementById("unassignedPanel").style.display = "none";
  document.getElementById("welcomeScreen").style.display = "none";
  await ensureMyName();
  showSignedInAs();
  await loadCompanies();
  // The Executive picks a company first, unless this browser tab already did
  // before a refresh.
  var savedCompany = rememberedCompany();
  if (isExecutive()) activeCompany = COMPANIES.some(function(c) { return c.id === savedCompany; }) ? savedCompany : null;
  await loadProperties();
  showCompanyName();
  if (typeof claireInit === "function") claireInit(); // shows "Ask Claire" only if switched on
  // Techs and front desk: their own screen, none of the dashboards.
  if (currentProfile.role === "staff") { showStaffApp(); return; }
  populatePropertySelects();
  applyAccessRestrictions();
  if (isExecutive() && !activeCompany) { showCompanyPicker(); return; }
  pickCommunityOrAsk();
}

// Skip the picker when there's nothing to choose (one community, no "All"),
// or when this browser tab already picked one before a refresh.
function pickCommunityOrAsk() {
  var saved = rememberedCommunity();
  var choices = visibleProperties();
  // A company with no buildings yet (usually one just added): straight to its
  // settings, where the Executive finishes setting it up.
  if (isExecutive() && choices.length === 0) {
    chooseCommunity("all");
    showAdminView("company");
    switchTab("admin");
    return;
  }
  if (saved && isValidCommunityChoice(saved)) chooseCommunity(saved);
  else if (choices.length === 1 && currentProfile.role !== "admin") chooseCommunity(choices[0].code);
  else showCommunityPicker();
}

// ── Company picker (Executive only) ─────────────────────────────────────────
// The Executive can see every company, so after signing in they pick which
// one to work in; the community picker and every tab then show only that
// company's facilities. Everyone else belongs to exactly one company and
// never sees this screen. Remembered for this browser tab, like the community.
// Display only — the database decides who can see what.

let COMPANIES = []; // { id, name } — every company for the Executive, just their own for anyone else
let activeCompany = null; // a company id; only ever set for the Executive
var COMPANY_STORAGE_KEY = "pp.activeCompany";

function isExecutive() {
  return !!(currentProfile && currentProfile.is_executive);
}

async function loadCompanies() {
  var res = await sb.from("companies").select("id, name, paused_at").order("name");
  if (res.error) { console.error(res.error); COMPANIES = []; return; }
  COMPANIES = res.data;
}

// The company the site is showing: the Executive's pick, otherwise your own.
function currentCompanyId() {
  return isExecutive() ? activeCompany : (currentProfile && currentProfile.company_id);
}

function companyName(id) {
  var c = COMPANIES.find(function(x) { return x.id === id; });
  return c ? c.name : "";
}

// The small line above the site title on every screen.
function showCompanyName() {
  var name = companyName(currentCompanyId());
  document.querySelectorAll(".company-eyebrow").forEach(function(el) {
    el.textContent = (name ? name + " — " : "") + "Facilities Management";
  });
  document.getElementById("footerCompany").textContent = (name ? name + " — " : "") + "StoneAnchor";
  // Lionel's own staff instructions (ALIC) on the Compliance tab; other companies don't see them.
  document.getElementById("complianceLionelNote").style.display = name === "Lionel Partners" ? "" : "none";
}

function rememberedCompany() {
  try { return sessionStorage.getItem(COMPANY_STORAGE_KEY); } catch (e) { return null; }
}

function rememberCompany(id) {
  try {
    if (id) sessionStorage.setItem(COMPANY_STORAGE_KEY, id);
    else sessionStorage.removeItem(COMPANY_STORAGE_KEY);
  } catch (e) {}
}

function showCompanyPicker() {
  var html = COMPANIES.map(function(c) {
    var buildings = ALL_PROPERTIES.filter(function(p) { return p.companyId === c.id; });
    var mine = c.id === currentProfile.company_id;
    return '<button type="button" class="company-choice' + (mine ? ' company-choice-mine' : '') + '" data-id="' + escapeHtml(c.id) + '">' +
      '<span class="company-choice-name">' + escapeHtml(c.name) + (mine ? '<span class="company-choice-badge">Your company</span>' : '') +
        (c.paused_at ? '<span class="company-choice-badge company-choice-paused">Paused</span>' : '') + '</span>' +
      '<span class="company-choice-count">' + buildings.length + (buildings.length === 1 ? ' building' : ' buildings') + '</span>' +
      '<span class="company-choice-buildings">' + (buildings.map(function(p) { return escapeHtml(p.name); }).join(" · ") || "No buildings yet") + '</span>' +
      '</button>';
  }).join("");
  document.getElementById("companyChoices").innerHTML = html;
  document.getElementById("companyPickerCount").textContent = COMPANIES.length + (COMPANIES.length === 1 ? " company" : " companies");
  hideNewCompanyForm();

  // Coming from "Switch company" (not a fresh sign-in): offer a way back.
  var back = document.getElementById("companyPickerBack");
  back.style.display = activeCompany ? "" : "none";
  back.textContent = "← Back to " + companyName(activeCompany);

  document.getElementById("mainApp").style.display = "none";
  document.getElementById("communityPicker").style.display = "none";
  document.getElementById("companyPicker").style.display = "block";
}

function hideNewCompanyForm() {
  document.getElementById("newCompanyForm").reset();
  document.getElementById("newCompanyForm").style.display = "none";
  document.getElementById("addCompanyBtn").style.display = "";
}

// The Executive's "+ Add a company". The database creates it (and stores the
// Asana key in the Vault) — see create_company in supabase/multi-company/03-....
async function handleCreateCompany(evt) {
  evt.preventDefault();
  var name = document.getElementById("newCompanyName").value.trim();
  if (!name) return;
  var btn = document.querySelector("#newCompanyForm button[type='submit']");
  btn.textContent = "Creating…"; btn.disabled = true;
  var res = await sb.rpc("create_company", {
    company_name: name,
    asana_token: document.getElementById("newCompanyAsanaKey").value,
    capex_project_gid: document.getElementById("newCompanyCapexGid").value.trim()
  });
  btn.textContent = "Create Company"; btn.disabled = false;
  if (res.error) { alert("Couldn't create the company: " + res.error.message); return; }
  await loadCompanies();
  chooseCompany(res.data);
}

function chooseCompany(id) {
  var changed = id !== activeCompany;
  activeCompany = id;
  rememberCompany(id);
  document.getElementById("companyPicker").style.display = "none";
  if (!changed && activeCommunity) { chooseCommunity(activeCommunity); return; }
  // A different company: start over with its facilities and ask which community.
  activeCommunity = null;
  rememberCommunity(null);
  applyCompanyScope();
  showCompanyName();
  populatePropertySelects();
  pickCommunityOrAsk();
}

// ── Community picker ─────────────────────────────────────────────────────────
// After signing in, everyone picks one community and every tab locks to it.
// Admins can also pick "All communities", which is the side-by-side view with
// each tab's own dropdown. The choice is remembered for this browser tab only,
// so a refresh doesn't ask again but signing out (or closing the tab) does.
// This only changes what's shown — who can see what is still enforced by the
// database.

let activeCommunity = null; // a facility code, or "all"
var COMMUNITY_STORAGE_KEY = "pp.activeCommunity";

function communityLocked() {
  return !!activeCommunity && activeCommunity !== "all";
}

// The facilities a tab should show: just the picked community, or everything
// this person can see under "All communities".
function communityProperties() {
  var props = visibleProperties();
  return communityLocked() ? props.filter(function(p) { return p.code === activeCommunity; }) : props;
}

function rememberedCommunity() {
  try { return sessionStorage.getItem(COMMUNITY_STORAGE_KEY); } catch (e) { return null; }
}

function rememberCommunity(code) {
  try {
    if (code) sessionStorage.setItem(COMMUNITY_STORAGE_KEY, code);
    else sessionStorage.removeItem(COMMUNITY_STORAGE_KEY);
  } catch (e) {}
}

function isValidCommunityChoice(code) {
  if (code === "all") return currentProfile.role === "admin";
  return visibleProperties().some(function(p) { return p.code === code; });
}

// Whether there's ever anything to switch to — decides if the header shows
// the "Switch community" button.
function hasCommunityChoice() {
  return currentProfile.role === "admin" || visibleProperties().length > 1;
}

function communityLabel(code) {
  if (code === "all") return "All Communities";
  var prop = PROPERTIES.find(function(p) { return p.code === code; });
  return prop ? prop.name : (code || "");
}

function showCommunityPicker() {
  var html = visibleProperties().map(function(p) {
    return '<button type="button" class="community-choice" data-code="' + escapeHtml(p.code) + '">' +
      escapeHtml(p.name) + '<small>' + escapeHtml(p.code) + '</small></button>';
  }).join("");
  if (currentProfile.role === "admin") {
    html += '<button type="button" class="community-choice community-choice-all" data-code="all">All Communities<small>Side-by-side</small></button>';
  }
  document.getElementById("communityChoices").innerHTML = html;

  // Coming from "Switch community" (not a fresh sign-in): offer a way back.
  var back = document.getElementById("communityPickerBack");
  back.style.display = activeCommunity ? "" : "none";
  back.textContent = "← Back to " + communityLabel(activeCommunity);
  document.getElementById("communityPickerCompanies").style.display = isExecutive() ? "" : "none";

  document.getElementById("mainApp").style.display = "none";
  document.getElementById("companyPicker").style.display = "none";
  document.getElementById("communityPicker").style.display = "block";
}

function chooseCommunity(code) {
  activeCommunity = code;
  rememberCommunity(code);
  document.getElementById("communityPicker").style.display = "none";
  document.getElementById("mainApp").style.display = "block";
  applyCommunityLock();
  loadCapexData();
  loadAll();
  // Reload whichever screen is open, so it isn't left showing the old community.
  if (currentTab === "vendors") loadVendorsData();
  if (currentTab === "compliance") loadComplianceData();
  if (currentTab === "admin") { loadAdminFacilities(); loadAdminUsers(); renderExpenseAudit(); }
  if (currentTab === "workorders") showWorkOrdersView();
  if (currentTab === "rooms" || currentTab === "housekeeping") {
    // The new community may have no buildings on StoneAnchor's lists.
    if (!listBuildings().length) goNavSub("charts");
    else if (currentTab === "rooms") openRoomsTab(navCurrentSub());
    else openHousekeepingTab();
  }
  renderNav();
}

// Points every tab's community dropdown at the picked community and hides
// those dropdowns, or puts them back for "All communities".
function applyCommunityLock() {
  var locked = communityLocked();
  var value = locked ? activeCommunity : "all";
  var isAdmin = currentProfile.role === "admin";

  document.getElementById("headerCommunity").style.display = "";
  document.getElementById("headerCompanyName").textContent = isExecutive() ? companyName(activeCompany) + " ›" : "";
  document.getElementById("headerCommunityName").textContent = communityLabel(activeCommunity);
  document.getElementById("switchCommunityBtn").style.display = hasCommunityChoice() ? "" : "none";
  document.getElementById("switchCompanyBtn").style.display = isExecutive() ? "" : "none";

  // Work Orders
  document.getElementById("viewSelect").value = value;
  document.getElementById("viewSelector").style.display = locked ? "none" : "flex";

  // Projects & CapEx
  capexPropertyFilter = value;
  var capexSelect = document.getElementById("capexPropertySelect");
  capexSelect.value = value;
  capexSelect.closest(".view-selector").style.display = locked ? "none" : "";

  // Vendors: Admins keep a way to reach vendors with no community attached
  // yet, so they can still be assigned to one.
  vendorsPropertyFilter = value;
  var vendorsSelect = document.getElementById("vendorsPropertySelect");
  if (isAdmin) {
    vendorsSelect.innerHTML = locked
      ? '<option value="' + escapeHtml(activeCommunity) + '">' + escapeHtml(communityLabel(activeCommunity)) + '</option><option value="unassigned">Unassigned</option>'
      : propertyOptionsHtml("All Communities") + '<option value="unassigned">Unassigned</option>';
  }
  vendorsSelect.value = value;
  vendorsSelect.closest(".view-selector").style.display = locked && !isAdmin ? "none" : "";
  renderVendorPropertiesCheckboxes();

  // Admin tab's Expense Audit list
  var auditSelect = document.getElementById("expenseAuditPropertySelect");
  auditSelect.value = value;
  auditSelect.closest(".capex-field").style.display = locked ? "none" : "";
}

function propertyOptionsHtml(allOption) {
  var opts = allOption ? '<option value="all">' + allOption + '</option>' : "";
  return opts + PROPERTIES.map(function(p) { return '<option value="' + escapeHtml(p.code) + '">' + escapeHtml(p.name) + '</option>'; }).join("");
}

// Rebuilds every property dropdown from the current facility list. Called
// after sign-in and again any time a facility is added or removed on the
// Admin tab, so every dropdown across the app stays current.
function populatePropertySelects() {
  document.getElementById("viewSelect").innerHTML = propertyOptionsHtml("All Properties — Overview");
  document.getElementById("capexPropertySelect").innerHTML = propertyOptionsHtml("All Properties");
  document.getElementById("projPropertyInput").innerHTML = propertyOptionsHtml(null);
  // "Unassigned" only means anything to an Admin (it's the master-list vendors
  // with no community attached yet) — restrictSelectToProperties strips it
  // back out for anyone else, same as it does for every other option here.
  document.getElementById("vendorsPropertySelect").innerHTML = propertyOptionsHtml("All Communities") + '<option value="unassigned">Unassigned</option>';
  document.getElementById("expenseAuditPropertySelect").innerHTML = propertyOptionsHtml("All Properties");
  renderVendorPropertiesCheckboxes();
  // Rebuilding the dropdowns (e.g. after a facility is added on the Admin
  // tab) resets them to "All" — put the picked community back.
  if (activeCommunity) applyCommunityLock();
}

// Escapes text pulled from the database (names, notes, uploaded filenames) before it
// gets dropped into innerHTML, so a stray quote or "<" in someone's typed input can't
// break the page or inject markup.
function escapeHtml(str) {
  return String(str == null ? "" : str).replace(/[&<>"']/g, function(c) {
    return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
  });
}

function formatDateOnly(dateStr) {
  return new Date(dateStr + "T00:00:00").toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

// Wraps a value for CSV: quotes it (doubling any inner quotes) whenever it
// contains a comma, quote, or line break, so the file stays one column per field.
function csvField(val) {
  var s = (val === null || val === undefined) ? "" : String(val);
  if (/[",\r\n]/.test(s)) { s = '"' + s.replace(/"/g, '""') + '"'; }
  return s;
}

// Opens a signed (temporary) URL for a private file in Storage — used for both the
// live approval proof link and "View file" links inside History entries.
// Whether a stored file is a picture (shown as a thumbnail) or a document
// (shown as a labelled tile), judged by its name.
function fileLooksLikeImage(name) {
  return /\.(jpe?g|png|gif|webp|heic|heif|bmp|avif)$/i.test(name || "");
}
function fileTypeLabel(name) {
  var m = /\.([a-z0-9]{1,5})$/i.exec(name || "");
  return m ? m[1].toUpperCase() : "FILE";
}

function viewStoredFile(event, el, bucket) {
  event.preventDefault();
  var path = el.getAttribute("data-path");
  if (!path) return;
  sb.storage.from(bucket).createSignedUrl(path, 3600).then(function(res) {
    if (res.data) { window.open(res.data.signedUrl, "_blank"); }
    else { alert("Could not open file."); }
  });
}


// On phones, wide tables (class "mobile-cards") show one card per row, with
// each value labelled by its column heading. This copies the headings onto the
// cells (as data-label) whenever a table's rows are redrawn. Cells under a blank
// heading (the buttons) and full-width rows (colspan) get no label.
function labelTableCells(table) {
  var heads = Array.prototype.map.call(table.querySelectorAll("thead th"), function(th) { return th.textContent.trim(); });
  Array.prototype.forEach.call(table.querySelectorAll("tbody > tr"), function(tr) {
    Array.prototype.forEach.call(tr.children, function(td, i) {
      if (heads[i] && !td.hasAttribute("colspan")) td.setAttribute("data-label", heads[i]);
    });
  });
}
document.querySelectorAll("table.mobile-cards").forEach(function(table) {
  labelTableCells(table);
  new MutationObserver(function() { labelTableCells(table); }).observe(table, { childList: true, subtree: true });
});
