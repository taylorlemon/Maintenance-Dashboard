// Claire — the "Ask Claire" chat (Claire phase 1, 2026-12-23).
//
// A button in the header opens a chat panel. Type or speak a question; Claire
// answers on screen and reads it aloud. She can only read — the server
// function (supabase/functions/claire) does the looking-up with this
// person's own sign-in, so she sees exactly what they can see.
//
// The button appears only for logins switched on in assistant_access (the
// server says so; this file never decides who may use her). The conversation
// lives only in this page: closing the panel or "New chat" wipes it, and
// nothing is saved anywhere.

var CL = { messages: [], busy: false, open: false, speakOn: true, lastAnswer: "", recog: null };

async function claireInit() {
  var btn = document.getElementById("claireBtn");
  if (!btn || !sb || !currentProfile || currentProfile.role === "staff" || currentProfile.is_executive) return;
  try {
    var res = await sb.functions.invoke("claire", { body: { check: true } });
    if (!res.error && res.data && res.data.allowed) btn.style.display = "";
  } catch (e) { /* Claire just doesn't show */ }
  try { CL.speakOn = localStorage.getItem("claire.speak") !== "off"; } catch (e) {}
}

function claireOpen() {
  var p = document.getElementById("clairePanel");
  if (!p) return;
  CL.open = true;
  p.style.display = "flex";
  document.getElementById("claireSpeakToggle").checked = CL.speakOn;
  claireRender();
  setTimeout(function() { document.getElementById("claireInput").focus(); }, 50);
}

function claireClose() {
  CL.open = false;
  claireStopSpeaking();
  if (CL.recog) { try { CL.recog.stop(); } catch (e) {} }
  document.getElementById("clairePanel").style.display = "none";
  CL.messages = []; // nothing kept once the chat is closed
  CL.lastAnswer = "";
}

function claireNewChat() {
  claireStopSpeaking();
  CL.messages = [];
  CL.lastAnswer = "";
  claireRender();
  document.getElementById("claireInput").focus();
}

// Light formatting: **bold**, and lines starting "- " or "• " become a list.
function claireFormat(text) {
  var lines = escapeHtml(text).split(/\n/);
  var html = "", inList = false;
  lines.forEach(function(line) {
    var b = line.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
    var m = /^\s*(?:[-•*]|\d+\.)\s+(.*)$/.exec(b);
    if (m) {
      if (!inList) { html += "<ul>"; inList = true; }
      html += "<li>" + m[1] + "</li>";
    } else {
      if (inList) { html += "</ul>"; inList = false; }
      if (b.trim()) html += "<p>" + b + "</p>";
    }
  });
  if (inList) html += "</ul>";
  return html;
}

var CLAIRE_STARTERS = [
  "Give me a rundown",
  "What's urgent or overdue right now?",
  "Which compliance items are missing a due date?",
  "How is CapEx spending tracking this year?",
];

function claireRender() {
  var list = document.getElementById("claireMessages");
  if (!list) return;
  if (!CL.messages.length) {
    list.innerHTML = '<div class="claire-empty"><p>Ask me anything about what\'s in StoneAnchor — work orders, PMs, room turns, compliance, rooms, housekeeping, budgets or vendors. I can look things up but can\'t change anything.</p>' +
      '<div class="claire-starters">' + CLAIRE_STARTERS.map(function(s) {
        return '<button type="button" class="claire-starter">' + escapeHtml(s) + "</button>";
      }).join("") + "</div></div>";
    list.querySelectorAll(".claire-starter").forEach(function(b) {
      b.addEventListener("click", function() { claireAsk(b.textContent); });
    });
    return;
  }
  list.innerHTML = CL.messages.map(function(m, i) {
    if (m.role === "user") return '<div class="claire-msg claire-me">' + escapeHtml(m.content) + "</div>";
    var cls = "claire-msg claire-her" + (m.failed ? " claire-failed" : "");
    var isLast = i === CL.messages.length - 1;
    var tools = isLast && !m.failed && "speechSynthesis" in window
      ? '<div class="claire-voice"><button type="button" data-v="pause">Pause</button><button type="button" data-v="repeat">Repeat</button><button type="button" data-v="stop">Stop</button></div>'
      : "";
    return '<div class="' + cls + '">' + (m.html || claireFormat(m.content)) + tools + "</div>";
  }).join("") + (CL.busy ? '<div class="claire-msg claire-her claire-thinking">Looking that up…</div>' : "");
  list.querySelectorAll(".claire-voice button").forEach(function(b) {
    b.addEventListener("click", function() { claireVoice(b.getAttribute("data-v"), b); });
  });
  list.scrollTop = list.scrollHeight;
}

async function claireAsk(question) {
  question = (question || "").trim();
  if (!question || CL.busy) return;
  claireStopSpeaking();
  CL.messages.push({ role: "user", content: question });
  CL.busy = true;
  document.getElementById("claireInput").value = "";
  claireSetBusy(true);
  claireRender();

  // Only real questions and answers go back as the conversation so far.
  var convo = CL.messages.filter(function(m) { return !m.failed; })
    .map(function(m) { return { role: m.role, content: m.content }; });
  var reply;
  try {
    var res = await sb.functions.invoke("claire", { body: { messages: convo } });
    reply = res.data;
    if (res.error && (!reply || reply.ok !== false)) {
      // Error replies carry their reason in the response body.
      try { reply = await res.error.context.json(); } catch (e) { reply = { ok: false, error: "Claire couldn't be reached. Check the connection and try again." }; }
    }
  } catch (e) {
    reply = { ok: false, error: "Claire couldn't be reached. Check the connection and try again." };
  }
  CL.busy = false;
  claireSetBusy(false);

  if (reply && reply.ok && reply.answer) {
    CL.messages.push({ role: "assistant", content: reply.answer });
    CL.lastAnswer = reply.answer;
    claireRender();
    if (CL.speakOn) claireSpeak(reply.answer);
  } else {
    var why = (reply && reply.error) || "Something went wrong.";
    var html = "<p>" + escapeHtml(why) + "</p>";
    if (reply && reply.counts) {
      html += "<p>Here are the plain numbers meanwhile:</p><ul>" + Object.keys(reply.counts).map(function(code) {
        var c = reply.counts[code];
        return "<li><strong>" + escapeHtml(c.name || code) + "</strong>: " + c.open + " open, " + c.urgent + " urgent, " + c.overdue + " overdue</li>";
      }).join("") + "</ul>";
    }
    CL.messages.push({ role: "assistant", content: why, html: html, failed: true });
    claireRender();
  }
  if (CL.open) document.getElementById("claireInput").focus();
}

function claireSetBusy(on) {
  document.getElementById("claireSend").disabled = on;
  document.getElementById("claireInput").disabled = on;
}

// ── Reading aloud ──────────────────────────────────────────────────────────

function claireSpeak(text) {
  if (!("speechSynthesis" in window)) return;
  claireStopSpeaking();
  var plain = text.replace(/\*\*/g, "").replace(/^\s*[-•*]\s+/gm, "").replace(/\n+/g, ". ").replace(/\.\s*\./g, ".");
  var u = new SpeechSynthesisUtterance(plain);
  u.rate = 1.05;
  var voices = window.speechSynthesis.getVoices();
  var pick = voices.find(function(v) { return /en-US/i.test(v.lang) && /Samantha|Aria|Jenny|Google US English|Female/i.test(v.name); }) ||
             voices.find(function(v) { return /^en/i.test(v.lang); });
  if (pick) u.voice = pick;
  window.speechSynthesis.speak(u);
}

function claireStopSpeaking() {
  if ("speechSynthesis" in window) window.speechSynthesis.cancel();
}

function claireVoice(what, btn) {
  if (!("speechSynthesis" in window)) return;
  var s = window.speechSynthesis;
  if (what === "stop") { s.cancel(); return; }
  if (what === "repeat") { claireSpeak(CL.lastAnswer); return; }
  if (s.paused) { s.resume(); btn.textContent = "Pause"; }
  else if (s.speaking) { s.pause(); btn.textContent = "Resume"; }
}

// ── Speaking a question (where the browser supports it) ────────────────────

function claireMic() {
  var Rec = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!Rec) return;
  var mic = document.getElementById("claireMic");
  if (CL.recog) { try { CL.recog.stop(); } catch (e) {} return; }
  claireStopSpeaking();
  var r = new Rec();
  r.lang = "en-US";
  r.interimResults = true;
  r.continuous = false;
  var input = document.getElementById("claireInput");
  var finalText = "";
  r.onresult = function(ev) {
    var interim = "";
    for (var i = ev.resultIndex; i < ev.results.length; i++) {
      if (ev.results[i].isFinal) finalText += ev.results[i][0].transcript;
      else interim += ev.results[i][0].transcript;
    }
    input.value = (finalText + interim).trim();
  };
  r.onend = function() {
    CL.recog = null;
    mic.classList.remove("claire-listening");
    if (finalText.trim()) claireAsk(finalText);
  };
  r.onerror = function() { CL.recog = null; mic.classList.remove("claire-listening"); };
  CL.recog = r;
  mic.classList.add("claire-listening");
  r.start();
}

document.addEventListener("DOMContentLoaded", function() {
  var btn = document.getElementById("claireBtn");
  if (!btn) return;
  btn.addEventListener("click", claireOpen);
  document.getElementById("claireClose").addEventListener("click", claireClose);
  document.getElementById("claireNew").addEventListener("click", claireNewChat);
  document.getElementById("claireForm").addEventListener("submit", function(e) {
    e.preventDefault();
    claireAsk(document.getElementById("claireInput").value);
  });
  document.getElementById("claireInput").addEventListener("keydown", function(e) {
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); claireAsk(this.value); }
  });
  document.getElementById("claireSpeakToggle").addEventListener("change", function() {
    CL.speakOn = this.checked;
    if (!CL.speakOn) claireStopSpeaking();
    try { localStorage.setItem("claire.speak", CL.speakOn ? "on" : "off"); } catch (e) {}
  });
  var mic = document.getElementById("claireMic");
  if (window.SpeechRecognition || window.webkitSpeechRecognition) mic.addEventListener("click", claireMic);
  else mic.style.display = "none";
  document.addEventListener("keydown", function(e) { if (e.key === "Escape" && CL.open) claireClose(); });
  if ("speechSynthesis" in window) window.speechSynthesis.getVoices(); // loads the voice list early
});
