// Learning dialogs: log time, track, milestone, weekly goal, Share (the public
// page) and Reschedule, plus the nudge to move the rest of a track when a
// milestone is finished early or late. Each dialog is built once and reused. Writes go through core/actions.js.
import { state } from "../core/state.js";
import { esc, iso, today, parse, addDays, fmt } from "../core/format.js";
import { KIND_LABEL, STATUS_LABEL, SESSION_LABEL, dur } from "../core/learnmodel.js";
import * as actions from "../core/actions.js";
import { toast } from "./toast.js";

const L = () => state.M?.learn;
const CLOSE = `<button class="btn icon ghost sm" type="button" data-close aria-label="Close" title="Close (Esc)"><svg class="ico" aria-hidden="true" viewBox="0 0 16 16"><path d="M4 4l8 8M12 4l-8 8"/></svg></button>`;
const QUICK_MINUTES = [25, 45, 60, 90, 120];
const LINK_HINTS = [["LinkedIn", "https://www.linkedin.com/in/…"], ["GitHub", "https://github.com/…"], ["Website", "https://…"]];

/** A <dialog class="dlg"> with a form: head, body, foot. onSubmit gets the form; return false to keep it open. */
function makeDialog(id, cls, inner, onSubmit) {
  const dlg = document.createElement("dialog");
  dlg.className = `dlg ${cls}`;
  dlg.setAttribute("aria-labelledby", `${id}-title`);
  dlg.innerHTML = `<form novalidate>${inner}</form>`;
  document.body.append(dlg);
  const form = dlg.querySelector("form");
  const msg = dlg.querySelector(".form-msg");
  const submit = dlg.querySelector('[type="submit"]');
  let busy = false, opener = null;
  for (const b of dlg.querySelectorAll("[data-close]")) b.addEventListener("click", () => dlg.close());
  dlg.addEventListener("click", (e) => { if (e.target === dlg) dlg.close(); });
  dlg.addEventListener("close", () => { opener?.focus?.(); opener = null; });
  form.addEventListener("keydown", (e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); form.requestSubmit(); } });
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (busy) return;
    busy = true; submit.disabled = true; msg.textContent = "";
    try { if ((await onSubmit(form)) !== false) dlg.close(); }
    catch (err) { msg.textContent = err.message || "Couldn't save"; }
    finally { busy = false; submit.disabled = false; }
  });
  return {
    dlg, form, msg,
    show(focusEl) {
      if (!dlg.open) { opener = document.activeElement; msg.textContent = ""; dlg.showModal(); }
      (focusEl || form.querySelector("input, select, textarea"))?.focus();
    },
    /** Run a destructive action from a footer button, with the same busy/error handling. */
    async act(fn) {
      if (busy) return;
      busy = true; msg.textContent = "";
      try { if ((await fn()) !== false) dlg.close(); } catch (err) { msg.textContent = err.message || "Couldn't save"; } finally { busy = false; }
    },
  };
}

const seg = (name, options, labels) => `<div class="seg" role="radiogroup" data-seg="${name}">${options.map((o) =>
  `<button type="button" role="radio" data-v="${o}" aria-checked="false">${esc(labels[o] || o)}</button>`).join("")}</div>`;
function setSeg(form, name, value) {
  for (const b of form.querySelectorAll(`[data-seg="${name}"] [data-v]`)) b.setAttribute("aria-checked", String(b.dataset.v === value));
  form.dataset[name] = value;
}
function wireSeg(form, name, onChange) {
  form.querySelector(`[data-seg="${name}"]`).addEventListener("click", (e) => {
    const b = e.target.closest("[data-v]");
    if (b) { setSeg(form, name, b.dataset.v); onChange?.(b.dataset.v); }
  });
}

// ---------------------------------------------------------------------------
// Log time
// ---------------------------------------------------------------------------
let S = null, editing = null, lastTrack = null;   // lastTrack: the track you last logged against, the default next time

function buildSession() {
  S = makeDialog("ls", "ls-dlg", `
    <div class="dlg-head"><h2 id="ls-title">Log time</h2>${CLOSE}</div>
    <div class="dlg-body">
      <div class="field"><label for="ls-track">Track</label><select class="select" id="ls-track" name="track"></select></div>
      <div class="field-row">
        <div class="field"><label for="ls-date">Date</label><input class="input" type="date" id="ls-date" name="date" required></div>
        <div class="field"><label for="ls-min">Minutes</label><input class="input tnum" type="number" id="ls-min" name="minutes" min="1" max="960" step="5" inputmode="numeric" required></div>
      </div>
      <div class="ls-quick" role="group" aria-label="Quick durations">${QUICK_MINUTES.map((m) => `<button type="button" class="btn sm" data-min="${m}">${dur(m)}</button>`).join("")}</div>
      <div class="field"><span class="label">What kind</span>${seg("kind", ["study", "practice", "build"], SESSION_LABEL)}</div>
      <div class="field-row">
        <div class="field"><label for="ls-ms">Milestone</label><select class="select" id="ls-ms" name="milestone"></select></div>
        <div class="field ls-score"><label for="ls-score">Score</label><div class="ls-pct"><input class="input tnum" type="number" id="ls-score" name="score" min="0" max="100" inputmode="numeric" placeholder="0–100"><span>%</span></div></div>
      </div>
      <div class="field"><label for="ls-note">Note <span class="muted">(private)</span></label><textarea class="textarea" id="ls-note" name="note" rows="2" placeholder="What you covered, what tripped you up"></textarea></div>
    </div>
    <div class="dlg-foot">
      <button class="btn ghost danger" type="button" data-delete hidden>Delete</button>
      <span class="form-msg" role="alert"></span>
      <button class="btn ghost" type="button" data-close>Cancel</button>
      <button class="btn primary" type="submit">Log time</button>
    </div>`, submitSession);
  const f = S.form;
  f.track.addEventListener("change", () => fillMilestones(f.track.value, ""));
  f.milestone.addEventListener("change", () => {
    const m = L().milestoneById[f.milestone.value];
    if (m?.kind === "exam" && f.dataset.kind === "study") setKind("practice");
  });
  f.querySelector(".ls-quick").addEventListener("click", (e) => { const b = e.target.closest("[data-min]"); if (b) { f.minutes.value = b.dataset.min; markQuick(); } });
  f.minutes.addEventListener("input", markQuick);
  wireSeg(f, "kind", () => setKind(f.dataset.kind));
  S.dlg.querySelector("[data-delete]").addEventListener("click", () => S.act(() => actions.deleteSession(editing)));
}
function markQuick() { for (const b of S.form.querySelectorAll("[data-min]")) b.setAttribute("aria-pressed", String(b.dataset.min === S.form.minutes.value)); }
function setKind(k) {
  setSeg(S.form, "kind", k);
  S.form.querySelector(".ls-score").hidden = k !== "practice";
}
function fillMilestones(trackId, selected) {
  const t = L().trackById[String(trackId)];
  const ms = (t?.milestones || []).filter((m) => m.status !== "dropped" && (m.status !== "done" || String(m.id) === String(selected) || m.kind === "exam"));
  S.form.milestone.innerHTML = `<option value="">None</option>` + ms.map((m) => `<option value="${m.id}">${esc(m.title)}</option>`).join("");
  S.form.milestone.value = String(selected || "");
}

/** opts: { trackId, date, session } */
export function openSession(opts = {}) {
  if (!L()?.tracks.length) { openTrack(null); return; }
  if (!S) buildSession();
  const f = S.form, s = opts.session || null;
  editing = s;
  f.reset();
  f.track.innerHTML = L().tracks.map((t) => `<option value="${t.id}">${esc(t.title)}</option>`).join("");
  const trackId = s?.track_id || opts.trackId || lastTrack || L().tracks[0].id;
  f.track.value = String(L().trackById[String(trackId)] ? trackId : L().tracks[0].id);
  fillMilestones(f.track.value, s?.milestone_id || (opts.trackId ? L().trackById[String(trackId)]?.next?.id : "") || "");
  f.date.value = s?.date || opts.date || iso(today());
  f.date.max = iso(today());
  f.minutes.value = s?.minutes || "";
  f.score.value = s?.score ?? "";
  f.note.value = s?.note || "";
  setKind(s?.kind || "study");
  markQuick();
  S.dlg.querySelector("#ls-title").textContent = s ? "Edit session" : "Log time";
  S.dlg.querySelector('[type="submit"]').textContent = s ? "Save" : "Log time";
  S.dlg.querySelector("[data-delete]").hidden = !s;
  S.show(f.minutes);
}

async function submitSession(f) {
  const minutes = Number(f.minutes.value);
  if (!minutes || minutes < 1) { S.msg.textContent = "How many minutes?"; f.minutes.focus(); return false; }
  const kind = f.dataset.kind || "study";
  const body = {
    track_id: Number(f.track.value), date: f.date.value || iso(today()), minutes, kind,
    milestone_id: f.milestone.value ? Number(f.milestone.value) : null,
    score: kind === "practice" && f.score.value !== "" ? Number(f.score.value) : null,
    note: f.note.value.trim(),
  };
  lastTrack = body.track_id;
  if (editing) await actions.updateSession(editing.id, body);
  else await actions.logSession(body);
}

// ---------------------------------------------------------------------------
// Track
// ---------------------------------------------------------------------------
let T = null, track = null;

function buildTrack() {
  T = makeDialog("lt", "lt-dlg", `
    <div class="dlg-head"><h2 id="lt-title">New track</h2>${CLOSE}</div>
    <div class="dlg-body">
      <div class="field"><label for="lt-name">Name</label><input class="input" id="lt-name" name="title" maxlength="120" autocomplete="off" placeholder="Salesforce Platform Administrator" required></div>
      <div class="field"><label for="lt-sum">Summary</label><textarea class="textarea" id="lt-sum" name="summary" rows="3" maxlength="600" placeholder="Why you're doing this, in a sentence or two"></textarea>
        <span class="help">Shows under the name on your public page.</span></div>
      <div class="field"><span class="label" id="lt-color-l">Color</span><div class="lt-swatches" role="radiogroup" aria-labelledby="lt-color-l"></div></div>
      <label class="check"><input type="checkbox" name="public"><span>Show on my public page</span></label>
    </div>
    <div class="dlg-foot">
      <button class="btn ghost danger" type="button" data-delete hidden>Delete</button>
      <span class="lt-move" hidden><button class="btn icon sm ghost" type="button" data-move="-1" aria-label="Move up" title="Move up">↑</button><button class="btn icon sm ghost" type="button" data-move="1" aria-label="Move down" title="Move down">↓</button></span>
      <span class="form-msg" role="alert"></span>
      <button class="btn ghost" type="button" data-close>Cancel</button>
      <button class="btn primary" type="submit">Add track</button>
    </div>`, submitTrack);
  T.dlg.querySelector(".lt-swatches").addEventListener("click", (e) => { const b = e.target.closest("[data-color]"); if (b) setColor(b.dataset.color); });
  T.dlg.querySelector("[data-delete]").addEventListener("click", () => T.act(async () => {
    const n = track.sessions.length;
    if (!confirm(`Delete “${track.title}”, its ${track.milestones.length} milestones${n ? ` and ${n} logged sessions` : ""}? This can't be undone.`)) return false;
    await actions.deleteTrack(track);
  }));
  for (const b of T.dlg.querySelectorAll("[data-move]")) b.addEventListener("click", () => actions.updateTrack(track.id, { move: Number(b.dataset.move) }, "Moved").catch((err) => toast(err.message)));
}
function setColor(c) {
  T.form.dataset.color = c;
  for (const b of T.form.querySelectorAll("[data-color]")) b.setAttribute("aria-checked", String(b.dataset.color === c));
}

export function openTrack(t) {
  if (!T) buildTrack();
  track = t;
  const f = T.form, colors = L()?.colors || ["teal"];
  f.reset();
  T.dlg.querySelector(".lt-swatches").innerHTML = colors.map((c) => `<button type="button" role="radio" class="sw tc-${c}" data-color="${c}" aria-label="${c}" title="${c[0].toUpperCase() + c.slice(1)}"></button>`).join("");
  f.title.value = t?.title || "";
  f.summary.value = t?.summary || "";
  f.public.checked = !!t?.public;
  setColor(t?.color || colors[(L()?.tracks.length || 0) % colors.length]);
  T.dlg.querySelector("#lt-title").textContent = t ? "Edit track" : "New track";
  T.dlg.querySelector('[type="submit"]').textContent = t ? "Save" : "Add track";
  T.dlg.querySelector("[data-delete]").hidden = !t;
  T.dlg.querySelector(".lt-move").hidden = !t || L().tracks.length < 2;
  T.show(f.title);
}

async function submitTrack(f) {
  const title = f.title.value.trim();
  if (!title) { T.msg.textContent = "Give the track a name."; f.title.focus(); return false; }
  const body = { title, summary: f.summary.value.trim(), color: f.dataset.color, public: f.public.checked };
  if (track) await actions.updateTrack(track.id, body);
  else await actions.createTrack(body);
}

// ---------------------------------------------------------------------------
// Milestone
// ---------------------------------------------------------------------------
let Mi = null, ms = null;

function buildMilestone() {
  Mi = makeDialog("lm", "lm-dlg", `
    <div class="dlg-head"><h2 id="lm-title">Milestone</h2>${CLOSE}</div>
    <div class="dlg-body">
      <div class="field"><label for="lm-name">Title</label><input class="input" id="lm-name" name="title" maxlength="160" autocomplete="off" required></div>
      <div class="field"><span class="label">Kind</span>${seg("kind", ["step", "course", "lab", "exam"], KIND_LABEL)}</div>
      <div class="field-row">
        <div class="field"><label for="lm-status">Status</label><select class="select" id="lm-status" name="status">${Object.entries(STATUS_LABEL).map(([v, l]) => `<option value="${v}">${l}</option>`).join("")}</select></div>
        <div class="field lm-target"><label for="lm-target">Target date</label><input class="input" type="date" id="lm-target" name="target"></div>
        <div class="field lm-done"><label for="lm-done">Done on</label><input class="input" type="date" id="lm-done" name="done_on"></div>
      </div>
      <div class="field lm-pass"><label for="lm-pass">Pass mark</label><div class="ls-pct"><input class="input tnum" type="number" id="lm-pass" name="pass_mark" min="1" max="100" inputmode="numeric" placeholder="e.g. 68"><span>%</span></div>
        <span class="help">Practice-test scores are charted against it.</span></div>
      <div class="field"><label for="lm-url">Link</label><input class="input" type="url" id="lm-url" name="url" placeholder="https://" spellcheck="false" autocomplete="off">
        <span class="help">Proof: a credential to verify, a repo, a write-up. Shows as a link on your public page.</span></div>
      <div class="field"><label for="lm-detail">Description</label><textarea class="textarea" id="lm-detail" name="detail" rows="2" maxlength="600" placeholder="What it is or what you built, in a sentence"></textarea>
        <span class="help">Public, if the milestone is.</span></div>
      <label class="check"><input type="checkbox" name="public"><span>Show on my public page <span class="muted">(when the track is public)</span></span></label>
    </div>
    <div class="dlg-foot">
      <button class="btn ghost danger" type="button" data-delete>Delete</button>
      <span class="lt-move"><button class="btn icon sm ghost" type="button" data-move="-1" aria-label="Move up" title="Move up">↑</button><button class="btn icon sm ghost" type="button" data-move="1" aria-label="Move down" title="Move down">↓</button></span>
      <span class="form-msg" role="alert"></span>
      <button class="btn ghost" type="button" data-close>Cancel</button>
      <button class="btn primary" type="submit">Save</button>
    </div>`, submitMilestone);
  const f = Mi.form;
  wireSeg(f, "kind", syncMilestone);
  f.status.addEventListener("change", () => { if (f.status.value === "done" && !f.done_on.value) f.done_on.value = iso(today()); syncMilestone(); });
  Mi.dlg.querySelector("[data-delete]").addEventListener("click", () => Mi.act(async () => {
    if (!confirm(`Delete “${ms.title}”? Sessions logged against it stay on the track.`)) return false;
    await actions.deleteMilestone(ms);
  }));
  for (const b of Mi.dlg.querySelectorAll("[data-move]")) b.addEventListener("click", () => actions.updateMilestone(ms.id, { move: Number(b.dataset.move) }, "Moved").catch((err) => toast(err.message)));
}
function syncMilestone() {
  const f = Mi.form;
  f.querySelector(".lm-pass").hidden = f.dataset.kind !== "exam";
  f.querySelector(".lm-done").hidden = f.status.value !== "done";
  f.querySelector(".lm-target").hidden = f.status.value === "done";
}

export function openMilestone(m) {
  if (!Mi) buildMilestone();
  ms = m;
  const f = Mi.form;
  f.reset();
  f.title.value = m.title;
  setSeg(f, "kind", m.kind);
  f.status.value = m.status;
  f.target.value = m.target || "";
  f.done_on.value = m.done_on || "";
  f.pass_mark.value = m.pass_mark ?? "";
  f.url.value = m.url || "";
  f.detail.value = m.detail || "";
  f.public.checked = !!m.public;
  syncMilestone();
  Mi.show(f.title);
}

async function submitMilestone(f) {
  const title = f.title.value.trim();
  if (!title) { Mi.msg.textContent = "Give it a title."; f.title.focus(); return false; }
  const kind = f.dataset.kind, status = f.status.value;
  const before = ms;
  await actions.updateMilestone(ms.id, {
    title, kind, status, target: f.target.value, url: f.url.value.trim(), detail: f.detail.value.trim(), public: f.public.checked,
    pass_mark: kind === "exam" && f.pass_mark.value !== "" ? Number(f.pass_mark.value) : null,
    ...(status === "done" ? { done_on: f.done_on.value } : {}),
  });
  if (status === "done" && before.status !== "done") nudgeAfterDone({ ...before, target: f.target.value || before.target }, f.done_on.value || iso(today()));
}

// ---------------------------------------------------------------------------
// Weekly goal
// ---------------------------------------------------------------------------
let G = null;
export function openGoal() {
  if (!G) {
    G = makeDialog("lg", "lg-dlg", `
      <div class="dlg-head"><h2 id="lg-title">Weekly goal</h2>${CLOSE}</div>
      <div class="dlg-body"><div class="field"><label for="lg-h">Hours a week</label>
        <input class="input tnum" type="number" id="lg-h" name="hours" min="0" max="100" step="0.5" inputmode="decimal">
        <span class="help">Private. The week chart measures against it. 0 turns it off.</span></div></div>
      <div class="dlg-foot"><span class="form-msg" role="alert"></span><button class="btn ghost" type="button" data-close>Cancel</button><button class="btn primary" type="submit">Save</button></div>`,
      async (f) => { await actions.saveLearningSettings({ goal_minutes: Math.round(Number(f.hours.value || 0) * 60) }, "Goal saved"); });
  }
  G.form.hours.value = (L()?.settings.goal_minutes || 0) / 60;
  G.show(G.form.hours);
  G.form.hours.select();
}

// ---------------------------------------------------------------------------
// Share: the public page
// ---------------------------------------------------------------------------
let Sh = null;

const absolute = (u) => { try { return new URL(u, location.href).href; } catch { return u; } };

function buildShare() {
  Sh = makeDialog("sh", "sh-dlg", `
    <div class="dlg-head"><h2 id="sh-title">Share your learning</h2>${CLOSE}</div>
    <div class="dlg-body">
      <label class="sh-switch"><input type="checkbox" name="published" role="switch"><span class="sh-track" aria-hidden="true"></span>
        <span><strong>Public page</strong><span class="sh-state help"></span></span></label>
      <div class="sh-url">
        <input class="input" name="url" readonly aria-label="Public page address" spellcheck="false">
        <button class="btn" type="button" data-copy>Copy link</button>
        <a class="btn ghost" data-preview target="_blank" rel="noopener">Preview</a>
      </div>
      <fieldset class="sh-group"><legend>Tracks on the page</legend><div class="sh-tracks"></div>
        <p class="help">Notes and individual sessions never appear. Hide single milestones from their edit dialog.</p></fieldset>
      <fieldset class="sh-group"><legend>The page</legend>
        <div class="field"><label for="sh-name">Your name</label><input class="input" id="sh-name" name="name" maxlength="80" autocomplete="name"></div>
        <div class="field"><label for="sh-head">Headline</label><input class="input" id="sh-head" name="headline" maxlength="140" placeholder="What I'm learning right now"></div>
        <div class="field"><label for="sh-intro">Intro</label><textarea class="textarea" id="sh-intro" name="intro" rows="3" maxlength="700" placeholder="Two or three sentences: where you're headed and why these tracks"></textarea></div>
        <div class="field"><span class="label">Links</span><div class="sh-links">${LINK_HINTS.map(([label, ph], i) => `
          <input class="input" name="ll${i}" maxlength="40" placeholder="${label}" aria-label="Link ${i + 1} label">
          <input class="input" type="url" name="lu${i}" placeholder="${esc(ph)}" spellcheck="false" aria-label="Link ${i + 1} address">`).join("")}</div></div>
      </fieldset>
      <fieldset class="sh-group"><legend>Show</legend>
        <label class="check"><input type="checkbox" name="show_hours"><span>Hours logged</span></label>
        <label class="check"><input type="checkbox" name="show_scores"><span>Practice-test scores</span></label>
        <label class="check"><input type="checkbox" name="show_heatmap"><span>Activity map</span></label>
      </fieldset>
    </div>
    <div class="dlg-foot"><span class="form-msg" role="alert"></span><button class="btn ghost" type="button" data-close>Cancel</button><button class="btn primary" type="submit">Save</button></div>`, submitShare);
  const f = Sh.form;
  f.published.addEventListener("change", syncShare);
  Sh.dlg.querySelector("[data-copy]").addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(f.url.value); toast("Link copied"); }
    catch { f.url.select(); toast("Press Ctrl+C to copy"); }
  });
}
function syncShare() {
  const f = Sh.form, on = f.published.checked, saved = L().settings.published;
  f.querySelector(".sh-state").textContent = on
    ? (saved ? "On. Anyone with the link can see the tracks you pick." : "Turns on when you save.")
    : (saved ? "Turns off when you save. The link will stop working." : "Off. Only you can preview it.");
}

export function openShare() {
  if (!Sh) buildShare();
  const f = Sh.form, M = L(), s = M.settings;
  f.reset();
  f.published.checked = s.published;
  f.url.value = absolute(M.publicUrl);
  Sh.dlg.querySelector("[data-preview]").href = M.previewUrl;
  f.name.value = s.name || state.M.owner || "";
  f.headline.value = s.headline;
  f.intro.value = s.intro;
  LINK_HINTS.forEach((_, i) => { f[`ll${i}`].value = s.links[i]?.label || ""; f[`lu${i}`].value = s.links[i]?.url || ""; });
  f.show_hours.checked = s.show_hours; f.show_scores.checked = s.show_scores; f.show_heatmap.checked = s.show_heatmap;
  Sh.dlg.querySelector(".sh-tracks").innerHTML = M.tracks.length
    ? M.tracks.map((t) => `<label class="check tc-${esc(t.color)}"><input type="checkbox" name="t${t.id}" ${t.public ? "checked" : ""}><i class="lt-dot" aria-hidden="true"></i><span>${esc(t.title)}</span></label>`).join("")
    : `<p class="help">No tracks yet.</p>`;
  syncShare();
  Sh.show(f.published);
}

async function submitShare(f) {
  const M = L();
  const links = LINK_HINTS.map((_, i) => ({ label: f[`ll${i}`].value.trim(), url: f[`lu${i}`].value.trim() })).filter((l) => l.url);
  const body = {
    published: f.published.checked, name: f.name.value.trim(), headline: f.headline.value.trim(), intro: f.intro.value.trim(), links,
    show_hours: f.show_hours.checked, show_scores: f.show_scores.checked, show_heatmap: f.show_heatmap.checked,
  };
  // Track visibility first, so the page never goes live showing a track you just unticked.
  for (const t of M.tracks) {
    const want = f[`t${t.id}`]?.checked;
    if (want !== undefined && want !== t.public) await actions.updateTrack(t.id, { public: want }, null);
  }
  const was = M.settings.published;
  await actions.saveLearningSettings(body, body.published && !was ? "Your page is live" : !body.published && was ? "Your page is off" : "Saved");
}

// ---------------------------------------------------------------------------
// Reschedule: move a track's open target dates in one go, and the nudge that
// offers it when a milestone is finished early or late.
// ---------------------------------------------------------------------------
const dayDiff = (a, b) => Math.round((parse(a) - parse(b)) / 864e5);
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const QUICK_SHIFTS = [[-14, "2 weeks sooner"], [-7, "1 week sooner"], [7, "1 week later"]];
const isOpen = (m) => (m.status === "planned" || m.status === "active") && m.target;

let R = null, rTrack = null, rTimer = null, rSeq = 0, rCount = 0, rBase = "";   // rBase: the finish date the dialog opened with

function buildReschedule() {
  R = makeDialog("lr", "lr-dlg", `
    <div class="dlg-head"><h2 id="lr-title">Reschedule</h2>${CLOSE}</div>
    <div class="dlg-body">
      <p class="lr-lead">Moves every open milestone with a target date. Done ones stay where they are, and pulling the plan in won't make anything overdue.</p>
      <div class="field"><span class="label">How</span>${seg("how", ["fit", "shift"], { fit: "Pick a new finish date", shift: "Move every date" })}</div>
      <div class="field lr-fit"><label for="lr-finish">Finish by</label><input class="input" type="date" id="lr-finish" name="finish">
        <span class="help">The last milestone lands on this date. The ones before it keep their spacing, squeezed or stretched to fit.</span></div>
      <div class="field lr-shift"><label for="lr-days">Days</label><div class="ls-pct"><input class="input tnum" type="number" id="lr-days" name="days" min="-366" max="366" step="1" inputmode="numeric"><span>days</span></div>
        <span class="help">Negative pulls the plan in. Positive pushes it out.</span></div>
      <div class="ls-quick lr-quick" role="group" aria-label="Quick moves">${QUICK_SHIFTS.map(([d, l]) => `<button type="button" class="btn sm" data-shift="${d}">${l}</button>`).join("")}</div>
      <div class="lr-preview"></div>
      <p class="sr-only" aria-live="polite" data-lr-summary></p>
    </div>
    <div class="dlg-foot"><span class="form-msg" role="alert"></span><button class="btn ghost" type="button" data-close>Cancel</button><button class="btn primary" type="submit">Move dates</button></div>`,
    submitReschedule);
  const f = R.form;
  wireSeg(f, "how", () => { syncReschedule(); preview(); });
  f.finish.addEventListener("input", () => preview(250));
  f.days.addEventListener("input", () => preview(250));
  // Quick moves are measured from the plan as it stands: "1 week sooner" is always 7 days.
  R.dlg.querySelector(".lr-quick").addEventListener("click", (e) => {
    const b = e.target.closest("[data-shift]");
    if (!b) return;
    const d = Number(b.dataset.shift);
    if (f.dataset.how === "fit") f.finish.value = iso(addDays(d, parse(rBase)));
    else f.days.value = d;
    preview();
  });
}

const lastTarget = () => rTrack.milestones.filter(isOpen).reduce((d, m) => (m.target > d ? m.target : d), "");

function syncReschedule() {
  const f = R.form;
  f.querySelector(".lr-fit").hidden = f.dataset.how !== "fit";
  f.querySelector(".lr-shift").hidden = f.dataset.how !== "shift";
}

function body(dryRun) {
  const f = R.form;
  return f.dataset.how === "fit"
    ? { mode: "fit", finish: f.finish.value, dry_run: dryRun }
    : { mode: "shift", days: Number(f.days.value || 0), dry_run: dryRun };
}

function setSubmit(n) {
  rCount = n;
  const b = R.dlg.querySelector('[type="submit"]');
  b.textContent = n ? `Move ${plural(n, "milestone", "milestones")}` : "Move dates";
  b.disabled = !n;
}

/** Ask the server what would move (dry run) and list it: the server's rule is the only one.
 *  The Move button stays off until the answer for the current inputs is in. */
function preview(wait = 0) {
  clearTimeout(rTimer);
  rSeq += 1;
  setSubmit(0);
  rTimer = setTimeout(async () => {
    const box = R.dlg.querySelector(".lr-preview"), say = R.dlg.querySelector("[data-lr-summary]"), seq = rSeq;
    const open = rTrack.milestones.filter(isOpen);
    let moved = [];
    try {
      moved = (await actions.rescheduleTrack(rTrack.id, body(true))).moved;
    } catch (err) {
      if (seq !== rSeq) return;
      box.innerHTML = `<p class="lr-note">${esc(err.message || "Can't preview that")}</p>`;
      say.textContent = err.message || "Can't preview that";
      return;
    }
    if (seq !== rSeq) return;
    const to = new Map(moved.map((m) => [m.id, m.to]));
    box.innerHTML = `<ol class="lr-list">${open.map((m) => {
      const next = to.get(m.id), d = next ? dayDiff(next, m.target) : 0;
      return `<li class="${next ? "moves" : ""}"><span class="lr-t ellipsis">${esc(m.title)}</span>
        <span class="lr-d tnum">${next ? `<s>${esc(fmt(m.target))}</s> → <b>${esc(fmt(next))}</b> <span class="lr-delta ${d < 0 ? "sooner" : "later"}">${d > 0 ? "+" : ""}${d}d</span>` : esc(fmt(m.target))}</span></li>`;
    }).join("")}</ol>${moved.length ? "" : `<p class="lr-note">Nothing would move.</p>`}`;
    say.textContent = moved.length ? `${plural(moved.length, "milestone", "milestones")} would move` : "Nothing would move";
    setSubmit(moved.length);
  }, wait);
}

export function openReschedule(t) {
  if (!R) buildReschedule();
  rTrack = t;
  const f = R.form;
  f.reset();
  R.dlg.querySelector("#lr-title").textContent = `Reschedule ${t.title}`;
  const tomorrow = iso(addDays(1)), last = lastTarget();
  f.finish.value = rBase = last > tomorrow ? last : tomorrow;
  f.finish.min = tomorrow;
  f.days.value = -7;
  setSeg(f, "how", "fit");
  syncReschedule();
  setSubmit(0);
  R.dlg.querySelector(".lr-preview").innerHTML = "";
  R.dlg.querySelector("[data-lr-summary]").textContent = "";
  R.show(f.finish);
  preview();
}

async function submitReschedule() {
  if (!rCount) return false;
  await actions.rescheduleTrack(rTrack.id, body(false), (n) => `Moved ${plural(n, "milestone", "milestones")} in ${rTrack.title}`);
}

/**
 * After a milestone is marked done: if it was finished before or after its target and
 * open milestones follow it, offer to move the rest of the track by the same number of
 * days. `m` is the milestone as it was before the change.
 */
export function nudgeAfterDone(m, doneOn = iso(today())) {
  if (!m?.target) return;
  const t = L()?.trackById[String(m.trackId ?? m.track_id)];
  if (!t) return;
  const days = dayDiff(doneOn, m.target);
  if (!days || Math.abs(days) > 366) return;
  const i = t.milestones.findIndex((x) => x.id === m.id);
  const rest = t.milestones.slice(i + 1).filter((x) => isOpen(x) && !(days < 0 && x.target < doneOn));   // pulling in leaves overdue ones alone
  if (!rest.length) return;
  const span = plural(Math.abs(days), "day", "days");
  toast(`Done: ${m.title}, ${span} ${days < 0 ? "early" : "late"}.`, {
    action: days < 0 ? `Pull the rest in ${span}` : `Push the rest out ${span}`,
    ms: 8000,
    onAction: () => actions.rescheduleTrack(t.id, { mode: "shift", days, after: m.id },
      (n) => `${days < 0 ? "Pulled in" : "Pushed out"} ${plural(n, "milestone", "milestones")}`),
  });
}
