// The Learning tab: this week against your goal, one card per track with its
// milestones, what's coming up, and recent sessions. Every write goes through
// core/actions.js; the dialogs live in learnforms.js.
//
//   init(el)   mount into #learn
import { state, on } from "../core/state.js";
import { esc, fmt, rel, today, iso } from "../core/format.js";
import { KIND_LABEL, STATUS_LABEL, SESSION_LABEL, NEXT_STATUS, dur } from "../core/learnmodel.js";
import * as actions from "../core/actions.js";
import * as forms from "./learnforms.js";
import { toast } from "./toast.js";

let root = null;
let showAllSessions = false;
const RECENT = 8;
const busy = new Set();

const ICON = {
  plus: `<svg class="ico" aria-hidden="true" viewBox="0 0 16 16"><path d="M8 3v10M3 8h10"/></svg>`,
  share: `<svg class="ico" aria-hidden="true" viewBox="0 0 16 16"><path d="M6.5 9.5 13 3M9 3h4v4M12 9.5V13H3V4h3.5"/></svg>`,
  more: `<svg class="ico" aria-hidden="true" viewBox="0 0 16 16"><circle cx="3.5" cy="8" r=".6"/><circle cx="8" cy="8" r=".6"/><circle cx="12.5" cy="8" r=".6"/></svg>`,
  eyeOff: `<svg class="ico" aria-hidden="true" viewBox="0 0 16 16"><path d="M2 2l12 12M6.6 6.7a2 2 0 0 0 2.7 2.7M4.2 4.4C2.8 5.3 1.8 6.6 1.5 8c.8 2.6 3.5 4.5 6.5 4.5 1.3 0 2.5-.3 3.5-.9M7 3.6c.3 0 .7-.1 1-.1 3 0 5.7 1.9 6.5 4.5-.3.9-.7 1.6-1.3 2.3"/></svg>`,
  globe: `<svg class="ico" aria-hidden="true" viewBox="0 0 16 16"><circle cx="8" cy="8" r="6"/><path d="M2 8h12M8 2c1.8 1.7 2.6 3.7 2.6 6s-.8 4.3-2.6 6c-1.8-1.7-2.6-3.7-2.6-6S6.2 3.7 8 2Z"/></svg>`,
  lock: `<svg class="ico" aria-hidden="true" viewBox="0 0 16 16"><rect x="3.5" y="7" width="9" height="6.5" rx="1.5"/><path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2"/></svg>`,
  link: `<svg class="ico" aria-hidden="true" viewBox="0 0 16 16"><path d="M6.5 9.5 13 3M9 3h4v4M12 9.5V13H3V4h3.5"/></svg>`,
  calendar: `<svg class="ico" aria-hidden="true" viewBox="0 0 16 16"><rect x="2.5" y="3.5" width="11" height="10" rx="1.5"/><path d="M2.5 6.5h11M5.5 2v3M10.5 2v3M6 10h4M8.5 8.5 10 10l-1.5 1.5"/></svg>`,
  check: `<svg class="lm-svg" aria-hidden="true" viewBox="0 0 16 16"><circle class="lm-ring" cx="8" cy="8" r="6.2"/><circle class="lm-fill" cx="8" cy="8" r="3.4"/><path class="lm-tick" d="m5.2 8.2 1.9 1.9 3.8-4"/></svg>`,
};

export function init(el) {
  root = el;
  root.addEventListener("click", onClick);
  root.addEventListener("submit", onSubmit);
  root.addEventListener("keydown", (e) => { if (e.key === "Escape" && e.target.matches(".lt-add input")) { e.target.value = ""; e.target.blur(); } });
  on("data", render);
  on("view", render);
}

const L = () => state.M?.learn;

// ---------- render ----------
function render() {
  if (!root || !L() || state.view.tab !== "learn") return;
  const ae = document.activeElement;
  const f = root.contains(ae) ? ae.dataset.f : null;
  const draft = [...root.querySelectorAll(".lt-add input")].filter((i) => i.value).map((i) => [i.dataset.f, i.value]);
  root.innerHTML = `<div class="ln">${head(L())}${L().tracks.length ? week(L()) + grid(L()) : empty()}</div>`;
  for (const [key, value] of draft) { const i = root.querySelector(`[data-f="${CSS.escape(key)}"]`); if (i) i.value = value; }
  if (f) root.querySelector(`[data-f="${CSS.escape(f)}"]`)?.focus({ preventScroll: true });
}

function head(M) {
  const s = M.settings;
  const status = !M.tracks.length ? "Track what you're studying, and share the parts you want employers to see."
    : s.published ? `Public page is on · ${M.publicCount} of ${M.tracks.length} ${M.tracks.length === 1 ? "track" : "tracks"} shared`
    : "Public page is off";
  return `<header class="ln-head">
    <div class="ln-hgroup"><h2 class="ln-title">Learning</h2>
      <p class="ln-sub">${s.published ? `<span class="dot good" aria-hidden="true"></span>` : ""}${esc(status)}</p></div>
    <div class="ln-actions">
      <button type="button" class="btn ghost" data-act="share" data-f="share" aria-label="Share page">${ICON.share}<span>Share page</span></button>
      <button type="button" class="btn" data-act="new-track" data-f="new-track" aria-label="New track">${ICON.plus}<span>New track</span></button>
      ${M.tracks.length ? `<button type="button" class="btn primary" data-act="log" data-f="log" title="Log time (L)">${ICON.plus}<span>Log time</span></button>` : ""}
    </div>
  </header>`;
}

function empty() {
  return `<section class="panel ln-empty">
    <h3>Start your first track</h3>
    <p>A track is one thing you're working toward: a certification, a set of portfolio labs, a course. Give it milestones, log time as you go, and the page keeps score.</p>
    <ul>
      <li><strong>Milestones</strong> are the steps: a course, a lab, a practice test, the exam.</li>
      <li><strong>Sessions</strong> are time you put in. A practice test can carry a score, so you can watch it climb toward the pass mark.</li>
      <li><strong>Share</strong> turns on a public page with only the tracks you pick. Notes stay private.</li>
    </ul>
    <button type="button" class="btn primary" data-act="new-track" data-f="new-track-empty">${ICON.plus}<span>Start a track</span></button>
  </section>`;
}

function week(M) {
  const w = M.week, goal = w.goal, pct = goal ? Math.min(100, Math.round((w.minutes / goal) * 100)) : 0;
  const max = Math.max(120, ...w.days.map((d) => d.minutes));
  const t = iso(today());
  const days = w.days.map((d) => {
    const future = d.date > t;
    const segs = d.parts.map((p) => `<i class="tc-${esc(p.color)}" style="flex-grow: ${p.minutes}"></i>`).join("");
    return `<button type="button" class="lw-day${d.date === t ? " is-today" : ""}${future ? " is-future" : ""}" data-act="log-day" data-date="${d.date}" data-f="day:${d.date}"
      ${future ? "disabled" : ""} title="${esc(fmt(d.date))}${d.minutes ? `: ${dur(d.minutes)}` : ""}${future ? "" : ". Click to log time on this day."}">
      <span class="lw-n tnum">${d.minutes ? dur(d.minutes) : ""}</span>
      <span class="lw-col"><span class="lw-stack" style="height: ${Math.round((d.minutes / max) * 100)}%">${segs}</span></span>
      <span class="lw-d">${esc(d.label)}</span></button>`;
  }).join("");
  const meta = [M.streak ? `${M.streak}-week streak` : "", M.minutes ? `${dur(M.minutes)} all time` : ""].filter(Boolean).join(" · ");
  return `<section class="panel ln-week" aria-label="This week">
    <div class="lw-sum">
      <h3 class="eyebrow">This week</h3>
      <p class="lw-big"><span class="tnum">${dur(w.minutes)}</span>${goal ? `<span class="lw-goal"> of ${dur(goal)}</span>` : ""}</p>
      ${goal ? `<div class="lw-meter${pct >= 100 ? " full" : ""}" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}" aria-label="Weekly goal"><i style="width: ${pct}%"></i></div>` : ""}
      <p class="lw-meta">${esc(meta)}${meta ? " · " : ""}<button type="button" class="linkbtn" data-act="goal" data-f="goal">${goal ? "Change goal" : "Set a weekly goal"}</button></p>
    </div>
    <div class="lw-days">${days}</div>
  </section>`;
}

function grid(M) {
  return `<div class="ln-grid"><div class="ln-tracks">${M.tracks.map(trackCard).join("")}</div>
    <aside class="ln-side">${upcoming(M)}${recent(M)}</aside></div>`;
}

function trackCard(t) {
  const segs = t.milestones.filter((m) => m.status !== "dropped").map((m) => `<i class="seg seg-${m.status}"></i>`).join("");
  return `<article class="panel ln-track tc-${esc(t.color)}" data-track="${t.id}" aria-labelledby="lt-${t.id}">
    <header class="lt-head">
      <span class="lt-dot" aria-hidden="true"></span>
      <h3 class="lt-title" id="lt-${t.id}"><button type="button" class="lt-name" data-act="edit-track" data-f="tname:${t.id}" title="Edit track">${esc(t.title)}</button></h3>
      <button type="button" class="lt-vis${t.public ? " on" : ""}" data-act="track-public" data-f="tvis:${t.id}" aria-pressed="${t.public}"
        title="${t.public ? "On your public page. Click to make it private." : "Private. Click to put it on your public page."}">${t.public ? ICON.globe : ICON.lock}<span>${t.public ? "Public" : "Private"}</span></button>
      <span class="spacer"></span>
      ${t.minutes ? `<span class="lt-hours tnum" title="Time logged on this track">${dur(t.minutes)}</span>` : ""}
      ${t.milestones.some((m) => (m.status === "planned" || m.status === "active") && m.target)
        ? `<button type="button" class="btn icon sm ghost" data-act="reschedule" data-f="tres:${t.id}" aria-label="Reschedule ${esc(t.title)}" title="Reschedule: move the dates">${ICON.calendar}</button>` : ""}
      <button type="button" class="btn sm ghost" data-act="log" data-f="tlog:${t.id}" title="Log time on this track" aria-label="Log time on ${esc(t.title)}">${ICON.plus}<span>Log</span></button>
      <button type="button" class="btn icon sm ghost" data-act="edit-track" data-f="tedit:${t.id}" aria-label="Edit ${esc(t.title)}" title="Edit track">${ICON.more}</button>
    </header>
    ${t.summary ? `<p class="lt-summary">${esc(t.summary)}</p>` : ""}
    ${t.total ? `<div class="lt-progress"><div class="lt-bar" aria-hidden="true">${segs}</div><span class="lt-count tnum">${t.done} of ${t.total} done</span></div>` : ""}
    ${t.milestones.length ? `<ol class="lt-ms">${t.milestones.map(milestoneRow).join("")}</ol>` : ""}
    <form class="lt-add" data-track="${t.id}" autocomplete="off">
      <span class="lt-add-ico" aria-hidden="true">${ICON.plus}</span>
      <input class="input" name="title" data-f="tadd:${t.id}" maxlength="160" placeholder="Add a milestone and press Enter" aria-label="New milestone for ${esc(t.title)}">
    </form>
  </article>`;
}

function when(m) {
  if (m.status === "done") return { text: m.done_on ? `Done ${fmt(m.done_on)}` : "Done", tone: "" };
  if (m.status === "dropped" || !m.target) return { text: "", tone: "" };
  if (m.overdue) return { text: `Due ${fmt(m.target)}`, tone: "overdue", title: `${-m.dueIn} days past the target` };
  if (m.dueIn <= 14) return { text: rel(m.target) === "Today" ? "Due today" : `Due ${rel(m.target)}`, tone: "soon", title: fmt(m.target) };
  return { text: fmt(m.target), tone: "", title: "Target date" };
}

function milestoneRow(m) {
  const w = when(m);
  const next = NEXT_STATUS[m.status];
  const pend = busy.has(`m${m.id}`);
  return `<li class="lm lm-${m.status}${pend ? " busy" : ""}" data-ms="${m.id}">
    <button type="button" class="lm-check" data-act="cycle" data-f="mc:${m.id}" ${pend ? "disabled" : ""}
      aria-label="${esc(m.title)}: ${STATUS_LABEL[m.status]}. Mark ${STATUS_LABEL[next].toLowerCase()}." title="${STATUS_LABEL[m.status]}. Click for ${STATUS_LABEL[next].toLowerCase()}.">${ICON.check}</button>
    <div class="lm-main">
      <div class="lm-line">
        <button type="button" class="lm-title" data-act="edit-ms" data-f="mt:${m.id}" title="Edit milestone">${esc(m.title)}</button>
        ${m.kind !== "step" ? `<span class="tag neutral lm-kind">${KIND_LABEL[m.kind]}</span>` : ""}
        ${m.public ? "" : `<span class="lm-hidden" title="Hidden from the public page">${ICON.eyeOff}<span class="sr-only">Hidden from the public page</span></span>`}
        ${m.url ? `<a class="lm-link" href="${esc(m.url)}" target="_blank" rel="noopener" title="${esc(m.url)}">${ICON.link}<span class="sr-only">Open link</span></a>` : ""}
        <span class="lm-when tnum ${w.tone}"${w.title ? ` title="${esc(w.title)}"` : ""}>${esc(w.text)}</span>
      </div>
      ${m.practice.length ? practice(m) : ""}
    </div>
  </li>`;
}

function practice(m) {
  const pts = m.practice, pm = m.pass_mark;
  const first = pts[0].score, last = pts[pts.length - 1].score;
  const label = pts.length === 1 ? `Practice test ${last}%` : `${pts.length} practice tests · ${first}% → ${last}%`;
  const passed = pm ? (last >= pm ? `<span class="tag good">At or above ${pm}% pass mark</span>` : `<span class="tag warn">${pm - last} under the ${pm}% pass mark</span>`) : "";
  let svg = "";
  if (pts.length > 1) {
    const vals = pts.map((p) => p.score).concat(pm ? [pm] : []);
    const lo = Math.max(0, Math.min(...vals) - 6), hi = Math.min(100, Math.max(...vals) + 6), span = Math.max(1, hi - lo);
    const W = 120, H = 30, P = 4;
    const x = (i) => P + ((W - 2 * P) * i) / (pts.length - 1), y = (v) => P + (H - 2 * P) * (1 - (v - lo) / span);
    const d = pts.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(p.score).toFixed(1)}`).join(" ");
    svg = `<svg class="lm-spark" viewBox="0 0 ${W} ${H}" aria-hidden="true">${pm ? `<line class="sp-pass" x1="0" x2="${W}" y1="${y(pm).toFixed(1)}" y2="${y(pm).toFixed(1)}"/>` : ""}
      <path class="sp-line" d="${d}"/><circle class="sp-end" cx="${x(pts.length - 1).toFixed(1)}" cy="${y(last).toFixed(1)}" r="2.6"/></svg>`;
  }
  return `<div class="lm-practice">${svg}<span class="tnum">${esc(label)}</span>${passed}</div>`;
}

function upcoming(M) {
  const items = M.upcoming;
  const body = items.length
    ? `<ul class="lu">${items.map((m) => {
        const tone = m.overdue ? "critical" : m.dueIn <= 3 ? "warn" : "accent";
        const label = m.overdue ? `${-m.dueIn}d late` : rel(m.target);
        return `<li class="lu-i tc-${esc(m.track.color)}"><span class="tag ${tone} tnum" title="${esc(fmt(m.target))}">${esc(label)}</span>
          <button type="button" class="lu-t" data-act="edit-ms" data-ms="${m.id}" data-f="lu:${m.id}">${esc(m.title)}</button>
          <span class="lu-track"><i class="lt-dot" aria-hidden="true"></i>${esc(m.track.title)}</span></li>`;
      }).join("")}</ul>`
    : `<p class="rail-empty">No targets in the next three weeks. Give a milestone a target date and it shows up here.</p>`;
  return `<section class="panel rail-panel" aria-labelledby="lu-h"><header class="rail-h"><h2 id="lu-h">Coming up</h2>${items.length ? `<span class="count tnum">${items.length}</span>` : ""}</header>${body}</section>`;
}

function recent(M) {
  const all = M.sessions;
  const shown = showAllSessions ? all : all.slice(0, RECENT);
  const body = all.length
    ? `<ul class="ls">${shown.map((s) => {
        const t = M.trackById[String(s.track_id)];
        const m = s.milestone_id ? M.milestoneById[String(s.milestone_id)] : null;
        const kind = s.kind === "practice" && s.score != null ? `Practice test · ${s.score}%` : SESSION_LABEL[s.kind];
        return `<li><button type="button" class="ls-i tc-${esc(t?.color || "teal")}" data-act="edit-session" data-session="${s.id}" data-f="ls:${s.id}" title="Edit session">
          <span class="ls-top"><i class="lt-dot" aria-hidden="true"></i><span class="ls-track ellipsis">${esc(t?.title || "")}</span><span class="ls-min tnum">${dur(s.minutes)}</span></span>
          <span class="ls-sub"><span class="tnum">${esc(rel(s.date))}</span> · ${esc(kind)}${m ? ` · ${esc(m.title)}` : ""}${s.source && s.source !== "dashboard" ? ` · via ${esc(s.source)}` : ""}</span>
          ${s.note ? `<span class="ls-note">${esc(s.note)}</span>` : ""}</button></li>`;
      }).join("")}</ul>${all.length > RECENT ? `<button type="button" class="linkbtn rail-more" data-act="more" data-f="more">${showAllSessions ? "Show fewer" : `Show all ${all.length}`}</button>` : ""}`
    : `<p class="rail-empty">Nothing logged yet. Log time and it shows up here, and on the week chart.</p>`;
  return `<section class="panel rail-panel" aria-labelledby="ls-h"><header class="rail-h"><h2 id="ls-h">Recent sessions</h2></header>${body}</section>`;
}

// ---------- events ----------
async function run(key, fn) {
  if (busy.has(key)) return;
  busy.add(key);
  render();
  try { await fn(); } catch (err) { toast(err.message || "Couldn't save"); } finally { busy.delete(key); render(); }
}

async function onClick(e) {
  const b = e.target.closest("[data-act]");
  if (!b || b.disabled || !L()) return;
  const card = b.closest("[data-track]"), row = b.closest("[data-ms]");
  const t = card ? L().trackById[card.dataset.track] : null;
  const m = row ? L().milestoneById[row.dataset.ms] : b.dataset.ms ? L().milestoneById[b.dataset.ms] : null;
  switch (b.dataset.act) {
    case "share": forms.openShare(); break;
    case "new-track": forms.openTrack(null); break;
    case "edit-track": if (t) forms.openTrack(t); break;
    case "reschedule": if (t) forms.openReschedule(t); break;
    case "log": forms.openSession({ trackId: t?.id }); break;
    case "log-day": forms.openSession({ date: b.dataset.date }); break;
    case "goal": forms.openGoal(); break;
    case "edit-ms": if (m) forms.openMilestone(m); break;
    case "edit-session": {
      const s = L().sessions.find((x) => String(x.id) === b.dataset.session);
      if (s) forms.openSession({ session: s });
      break;
    }
    case "more": showAllSessions = !showAllSessions; render(); break;
    case "track-public":
      if (t) run(`t${t.id}`, () => actions.updateTrack(t.id, { public: !t.public }, t.public ? `${t.title} is private` : `${t.title} is on your public page`));
      break;
    case "cycle":
      if (m) {
        const next = NEXT_STATUS[m.status];
        run(`m${m.id}`, async () => {
          await actions.updateMilestone(m.id, next === "done" ? { status: next, done_on: iso(today()) } : { status: next },
            next === "done" ? `Done: ${m.title}` : `${m.title}: ${STATUS_LABEL[next].toLowerCase()}`);
          if (next === "done") forms.nudgeAfterDone(m);
        });
      }
      break;
  }
}

async function onSubmit(e) {
  const form = e.target.closest(".lt-add");
  if (!form) return;
  e.preventDefault();
  const input = form.elements.title, title = input.value.trim();
  if (!title) return;
  const trackId = form.dataset.track;
  input.disabled = true;
  try {
    await actions.createMilestone(trackId, { title });
    const again = root.querySelector(`.lt-add[data-track="${CSS.escape(trackId)}"] input`);
    if (again) { again.value = ""; again.focus(); }
  } catch (err) {
    toast(err.message || "Couldn't add it");
    input.disabled = false;
  }
}
