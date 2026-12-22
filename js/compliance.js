// Building Compliance tab: pulls overdue and upcoming compliance tasks per
// community from Asana (via the asana-proxy Supabase Edge Function), the
// same way the Work Orders tab does — or, for a building switched off Asana,
// from its Compliance Tracking list in StoneAnchor (saListIds / saTasks in
// workorders.js). The cards are view-only; the Compliance Tracking list under
// them (openComplianceTasks in js/tasks.js) is where items are checked off.

function complianceDaysOverdue(due) {
  var today = today0();
  return Math.round((today - dateOnly(due)) / 86400000);
}

async function getComplianceTasks(sectionGid) {
  var fields = "name,due_on,completed";
  var tasks = [], offset = null;
  while (true) {
    var url = "/tasks?section=" + sectionGid + "&opt_fields=" + fields + "&limit=100";
    if (offset) url += "&offset=" + offset;
    var data = await asanaFetch(url);
    tasks = tasks.concat(data.data);
    if (data.next_page) { offset = data.next_page.offset; } else { break; }
  }
  return tasks.filter(function(t) { return !t.completed; });
}

// A building's open compliance items, from StoneAnchor or Asana.
async function complianceOpenTasks(prop) {
  return onStoneAnchor(prop)
    ? await saTasks(await saListIds(prop.code, "compliance"), true)
    : await getComplianceTasks(prop.complianceGid);
}

function complianceOverdue(tasks) {
  var now = today0();
  return tasks.filter(function(t) { return t.due_on && dateOnly(t.due_on) < now; });
}

function complianceAlertReasons(overdue) {
  return overdue.length ? [overdue.length + " overdue item" + (overdue.length === 1 ? "" : "s")] : [];
}

// The red dot on the Compliance tab: any building with any overdue item.
// Runs at sign-in and on Refresh (from loadAll in workorders.js), without
// drawing the Compliance page. checkComplianceAlert does one building (live
// updates). A slow answer from an older check is ignored.
var complianceAlertSeq = 0;
async function checkComplianceAlerts() {
  var seq = ++complianceAlertSeq;
  clearTabAlerts("compliance");
  await Promise.all(communityProperties().map(function(prop) { return checkComplianceAlert(prop, seq); }));
}

async function checkComplianceAlert(prop, seq) {
  if (!prop.complianceGid && !onStoneAnchor(prop)) return;
  try {
    var overdue = complianceOverdue(await complianceOpenTasks(prop));
    if (seq && seq !== complianceAlertSeq) return;
    setTabAlert("compliance", prop.code, complianceAlertReasons(overdue));
  } catch (err) {
    console.warn("Compliance check for the tab dot failed:", prop.code, err);
  }
}

function buildComplianceCard(prop, index) {
  var card = document.createElement("div");
  card.className = "card";
  card.id = "compliance-card-" + prop.code;
  card.innerHTML =
    '<div class="card-header">' +
      '<div>' +
        '<div class="property-code">' + escapeHtml(prop.code) + '</div>' +
        '<div class="property-name">' + escapeHtml(prop.name) + '</div>' +
      '</div>' +
      '<div class="card-status-pill pill-loading" id="compliance-pill-' + prop.code + '">Loading…</div>' +
    '</div>' +
    '<div class="metrics">' +
      '<div class="metric"><div class="metric-value" id="compliance-overdue-' + prop.code + '">—</div><div class="metric-label">Overdue</div></div>' +
      '<div class="metric"><div class="metric-value" id="compliance-upcoming-' + prop.code + '">—</div><div class="metric-label">Due Next<br>30 Days</div></div>' +
    '</div>' +
    '<div class="section-block">' +
      '<div class="section-title">Overdue</div>' +
      '<div id="compliance-overdue-list-' + prop.code + '"><div class="skeleton" style="height:12px;width:80%;margin-bottom:6px;"></div><div class="skeleton" style="height:12px;width:60%;"></div></div>' +
    '</div>' +
    '<div class="section-block">' +
      '<div class="section-title">Due in Next 30 Days</div>' +
      '<div id="compliance-upcoming-list-' + prop.code + '"><div class="skeleton" style="height:12px;width:70%;"></div></div>' +
    '</div>';

  document.getElementById("complianceGrid").appendChild(card);
  setTimeout(function() { card.classList.add("loaded"); }, 50 + index * 80);
}

async function loadComplianceCard(prop) {
  if (!prop.complianceGid && !onStoneAnchor(prop)) {
    var pill = document.getElementById("compliance-pill-" + prop.code);
    if (pill) { pill.textContent = "Not Connected"; pill.className = "card-status-pill pill-alert"; }
    var list = document.getElementById("compliance-overdue-list-" + prop.code);
    if (list) { list.innerHTML = '<div style="font-size:11px;color:var(--text-muted)">This facility isn\'t connected to the compliance board yet — add its Asana section ID on the Admin tab.</div>'; }
    var upcoming = document.getElementById("compliance-upcoming-list-" + prop.code);
    if (upcoming) upcoming.innerHTML = "";
    return;
  }
  try {
    var tasks = await complianceOpenTasks(prop);
    var now = today0();
    var in30 = new Date(now); in30.setDate(in30.getDate() + 30);

    var overdue = tasks
      .filter(function(t) { return t.due_on && dateOnly(t.due_on) < now; })
      .sort(function(a, b) { return dateOnly(a.due_on) - dateOnly(b.due_on); });

    var upcoming = tasks
      .filter(function(t) { return t.due_on && dateOnly(t.due_on) >= now && dateOnly(t.due_on) <= in30; })
      .sort(function(a, b) { return dateOnly(a.due_on) - dateOnly(b.due_on); });

    setTabAlert("compliance", prop.code, complianceAlertReasons(overdue));
    document.getElementById("compliance-overdue-" + prop.code).textContent = overdue.length;
    document.getElementById("compliance-upcoming-" + prop.code).textContent = upcoming.length;

    // Items with no due date can't be checked, so they never count as clear.
    var undated = tasks.filter(function(t) { return !t.due_on; });
    var notSetUp = tasks.length === 0;

    var overdueEl = document.getElementById("compliance-overdue-" + prop.code);
    overdueEl.className = "metric-value " + (notSetUp ? "" : overdue.length === 0 ? (undated.length ? "warn" : "success") : overdue.length <= 3 ? "warn" : "danger");

    // Green "All Clear" only when the building has items, every one has a
    // date, and none is overdue. Otherwise: Not Set Up (grey), N Overdue, or
    // Dates Needed (yellow).
    var card = document.getElementById("compliance-card-" + prop.code);
    var pill = document.getElementById("compliance-pill-" + prop.code);
    card.classList.remove("all-clear", "has-overdue");
    if (notSetUp) {
      pill.textContent = "Not Set Up"; pill.className = "card-status-pill pill-loading";
    } else if (overdue.length > 0) {
      if (overdue.length > 3) card.classList.add("has-overdue");
      pill.textContent = overdue.length + " Overdue";
      pill.className = "card-status-pill " + (overdue.length <= 3 ? "pill-warn" : "pill-alert");
    } else if (undated.length > 0) {
      pill.textContent = "Dates Needed (" + undated.length + ")"; pill.className = "card-status-pill pill-warn";
    } else {
      card.classList.add("all-clear");
      pill.textContent = "All Clear"; pill.className = "card-status-pill pill-ok";
    }

    var overdueListEl = document.getElementById("compliance-overdue-list-" + prop.code);
    var undatedHtml = undated.length === 0 ? "" :
      '<div style="font-size:11px;color:var(--warn);margin-top:6px">' + undated.length + ' item' + (undated.length === 1 ? ' has' : 's have') + ' no due date:</div>' +
      '<ul class="overdue-list">' + undated.slice(0, 5).map(function(t) {
        return '<li class="overdue-item"><div class="overdue-dot" style="background:var(--warn)"></div><div class="overdue-name">' + escapeHtml(t.name) + '</div>' +
          '<div style="font-family:\'Share Tech Mono\',monospace;font-size:10px;color:var(--text-dim);white-space:nowrap">Date needed</div></li>';
      }).join("") +
      (undated.length > 5 ? '<li class="overdue-item"><div style="font-family:\'Share Tech Mono\',monospace;font-size:10px;color:var(--text-muted)">+ ' + (undated.length - 5) + ' more…</div></li>' : '') +
      '</ul>';
    overdueListEl.innerHTML = notSetUp
      ? '<div style="font-size:11px;color:var(--text-muted)">No compliance items yet. Add them in the Compliance Tracking list below.</div>'
      : (overdue.length === 0
          ? (undated.length ? "" : '<div class="no-overdue">✓ No overdue items</div>')
          : '<ul class="overdue-list">' + overdue.map(function(t) {
              return '<li class="overdue-item"><div class="overdue-dot"></div><div class="overdue-name">' + escapeHtml(t.name) + '</div>' +
                '<div style="font-family:\'Share Tech Mono\',monospace;font-size:10px;color:var(--text-dim);white-space:nowrap">' + complianceDaysOverdue(t.due_on) + 'd overdue</div></li>';
            }).join("") + '</ul>') +
        undatedHtml;

    var upcomingListEl = document.getElementById("compliance-upcoming-list-" + prop.code);
    upcomingListEl.innerHTML = notSetUp ? "" : upcoming.length === 0
      ? '<div class="no-overdue">✓ Nothing due soon</div>'
      : '<ul class="overdue-list">' + upcoming.map(function(t) {
          return '<li class="overdue-item"><div class="overdue-dot" style="background:var(--series-1)"></div><div class="overdue-name">' + escapeHtml(t.name) + '</div>' +
            '<div style="font-family:\'Share Tech Mono\',monospace;font-size:10px;color:var(--text-dim);white-space:nowrap">' + dueLabel(t.due_on) + '</div></li>';
        }).join("") + '</ul>';

  } catch (err) {
    console.error(prop.code, err);
    var pill = document.getElementById("compliance-pill-" + prop.code);
    if (pill) { pill.textContent = "Error"; pill.className = "card-status-pill pill-alert"; }
    var list = document.getElementById("compliance-overdue-list-" + prop.code);
    if (list) { list.innerHTML = '<div style="font-size:11px;color:var(--danger)">Failed to load: ' + escapeHtml(err.message) + '</div>'; }
  }
}

async function loadComplianceData() {
  document.getElementById("complianceGrid").innerHTML = "";
  communityProperties().forEach(function(prop, i) { buildComplianceCard(prop, i); });
  openComplianceTasks();
  await Promise.all(communityProperties().map(function(prop) { return loadComplianceCard(prop); }));
}
