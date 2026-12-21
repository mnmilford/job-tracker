// Fake API for the GitHub Pages demo.
//
// The demo is the real front end (app/static, copied in at build time) with this
// script loaded first. It answers every /api/* fetch from memory, following the
// same rules as app/tracker.py, so nothing leaves the browser and everything
// resets on reload. The starting data (demo-data.json) is the real
// tracker.dashboard() output for site/demo/dataset.json, made by
// scripts/build_site.py; every date in it is shifted so the data stays "current"
// whenever someone visits.
(() => {
  "use strict";
  const STAGES = ["Drafting", "Applied", "Recruiter screen", "Interviewing", "Offer"];
  const OUTCOMES = ["Rejected", "Withdrawn", "Ghosted", "Hired"];
  const ALL = [...STAGES, ...OUTCOMES];
  const PREF_SLOTS = ["desktop", "mobile"];
  const DATE_G = /\d{4}-\d{2}-\d{2}/g;
  const DATE_1 = /\d{4}-\d{2}-\d{2}/;
  // API field -> dashboard key
  const FIELDS = [["found", "found"], ["company", "company"], ["role", "role"], ["comp", "comp"], ["source", "source"],
    ["next_step", "next"], ["lesson", "lesson"], ["folder", "folder"], ["posting_url", "url"], ["verdict", "verdict"]];

  // A clean slate on every load: per-browser view state, the since-last-look
  // snapshot and the theme cache would otherwise outlive the in-memory data.
  try {
    for (const k of ["jt-seen", "jt-view2", "jt-prefs", "jt-prefs-dirty", "jt-theme", "jt-theme-css", "jt-theme-attrs", "jt-sankey"]) localStorage.removeItem(k);
  } catch {}

  // ---- dates ----
  const pad = (n) => String(n).padStart(2, "0");
  const todayIso = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
  const dayNum = (s) => { const [y, m, d] = s.split("-").map(Number); return Date.UTC(y, m - 1, d) / 864e5; };
  const fromDayNum = (n) => { const d = new Date(n * 864e5); return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`; };
  const plusDays = (n) => fromDayNum(dayNum(todayIso()) + n);
  const FOLLOW_UP_BUSINESS_DAYS = 5;
  function addBusinessDays(day, n) {
    let d = dayNum(day);
    while (n > 0) { d += 1; const w = new Date(d * 864e5).getUTCDay(); if (w !== 0 && w !== 6) n -= 1; }
    return fromDayNum(d);
  }
  const waitingStep = (day) => `Waiting to hear back; follow up if no word by ${addBusinessDays(day, FOLLOW_UP_BUSINESS_DAYS)}`;

  // ---- errors and helpers ----
  class ApiError extends Error { constructor(status, detail) { super(detail); this.status = status; } }
  const clean = (v, limit = 600) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, limit);
  const clone = (x) => JSON.parse(JSON.stringify(x));
  function validDate(v) {
    if (!v) return todayIso();
    const s = String(v);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(Date.parse(s))) throw new ApiError(422, `Not a date: '${s}' (use YYYY-MM-DD)`);
    return s;
  }
  function validRating(v) {
    const r = Number(v);
    if (typeof v === "boolean" || v === null || v === "" || !Number.isInteger(r) || r < 1 || r > 5) throw new ApiError(422, "rating must be a whole number from 1 to 5");
    return r;
  }
  function stageOf(status) {
    const s = (status || "").toLowerCase();
    for (const st of ALL) if (s.startsWith(st.toLowerCase())) return st;
    return (status || "").split(/[(,;]/)[0].trim() || "Unknown";
  }
  function startsWithStage(text) {
    const low = text.toLowerCase();
    for (const st of STAGES) {
      const s = st.toLowerCase();
      if (low.startsWith(s) && (low.length === s.length || !/[a-z]/i.test(low[s.length]))) return st;
    }
    return "";
  }
  // Same rule as tracker.path_of(): only recorded evidence counts.
  function pathOf(a) {
    const reached = new Set();
    let exitKnown = false;
    for (const t of a.timeline) {
      const text = (t.text || "").trim();
      const m = t.kind === "status" ? text.match(/^Status:\s*(.+?)\s*→\s*(.+?)\s*$/) : null;
      const added = t.kind === "status" ? text.match(/^Added as\s+(.+?)\s*$/) : null;
      if (m) {
        const [, src, dst] = m;
        if (STAGES.includes(src)) reached.add(src);
        if (STAGES.includes(dst)) reached.add(dst);
        if (OUTCOMES.includes(dst)) exitKnown = STAGES.includes(src);
        else if (STAGES.includes(dst)) exitKnown = false;
      } else if (added) {
        if (STAGES.includes(added[1])) reached.add(added[1]);
      } else if (t.kind === "debrief") {
        const st = startsWithStage(t.round || "");
        if (st) reached.add(st);
      } else {
        const st = startsWithStage(text);
        if (st) reached.add(st);
      }
    }
    if (a.kind === "active" && STAGES.includes(a.stage)) reached.add(a.stage);
    return { reached: STAGES.filter((s) => reached.has(s)), exitKnown: a.kind === "closed" && exitKnown };
  }

  // ---- state ----
  let meta = null;      // everything in the dashboard payload except the three lists
  let apps = [];        // every application, in id order
  let version = 1, maxEvent = 0;

  function refresh(a) {
    a.timeline.sort((x, y) => x.date.localeCompare(y.date) || x.id - y.id);
    a.stage = a.kind === "history" ? "" : stageOf(a.status);
    a.nextDate = (String(a.next || "").match(DATE_1) || [""])[0];
    const dates = [a.found, a.status, ...a.timeline.map((t) => t.date)].join(" ").match(DATE_G) || [];
    a.lastActivity = dates.length ? dates.sort().at(-1) : "";
    a.path = pathOf(a);
  }
  const byId = (id) => apps.find((a) => String(a.id) === String(id));
  const mustGet = (id) => { const a = byId(id); if (!a) throw new ApiError(404, `No application ${id}`); return a; };
  const addEvent = (a, date, text, kind, source, extra) => { a.timeline.push({ id: ++maxEvent, date, text, kind, source, ...extra }); };
  const bump = () => { version += 1; };

  function load(text) {
    const raw = JSON.parse(text);
    const delta = dayNum(todayIso()) - dayNum(raw.asOf);
    const D = JSON.parse(text.replace(DATE_G, (m) => fromDayNum(dayNum(m) + delta)));
    const { active, closed, history, asOf, version: _v, ...rest } = D;
    meta = rest;
    apps = [...active, ...closed, ...history].sort((x, y) => x.id - y.id);
    maxEvent = Math.max(0, ...apps.flatMap((a) => a.timeline.map((t) => t.id)));
    apps.forEach(refresh);
    loadLearning();
  }

  function dashboard() {
    const pick = (k) => apps.filter((a) => a.kind === k);
    // meta.learning rides along: the Learning tab reads it from the dashboard, like the real one.
    return clone({ ...meta, version: String(version), active: pick("active"), closed: pick("closed"), history: pick("history") });
  }

  function update(id, data, source = "dashboard") {
    const a = mustGet(id);
    let kind = a.kind, status = a.status;
    const oldStage = kind === "history" ? "History" : stageOf(status);
    const changes = {};
    const when = validDate(data.date);
    const events = [];
    const target = clean(data.status);
    if (target) {
      if (!ALL.includes(target)) throw new ApiError(422, `Unknown status: ${target}. Use one of: ${ALL.join(", ")}`);
      if (target !== oldStage) {
        if (STAGES.includes(target)) {
          kind = "active"; status = target;
          if (!("next_step" in data) && a.kind !== "active") changes.next = "";
        } else {
          kind = "closed"; status = `${target} (${when})`;
        }
        events.push([when, `Status: ${oldStage} → ${target}`, "status"]);
      }
    }
    for (const [api, key] of FIELDS) if (api in data && data[api] != null) changes[key] = clean(data[api], 1000);
    if ("company" in changes && !changes.company) throw new ApiError(422, "company can't be empty");
    const note = clean(data.note, 2000);
    if (note) events.push([when, note, "note"]);
    if (!(target && target !== oldStage) && !Object.keys(changes).length && !note) throw new ApiError(422, "Nothing to change");
    Object.assign(a, changes, { kind, status });
    for (const [d, t, k] of events) addEvent(a, d, t, k, source);
    refresh(a); bump();
    return clone(a);
  }

  function create(data, source = "dashboard") {
    const company = clean(data.company, 120);
    if (!company) throw new ApiError(422, "company is required");
    const stage = stageOf(clean(data.status) || "Drafting");
    if (!ALL.includes(stage)) throw new ApiError(422, `Unknown status: ${data.status}`);
    const kind = STAGES.includes(stage) ? "active" : "closed";
    const status = kind === "closed" ? `${stage} (${validDate(data.date)})` : stage;
    const a = { id: Math.max(0, ...apps.map((x) => x.id)) + 1, kind, status, files: [], timeline: [] };
    for (const [api, key] of FIELDS) a[key] = clean(data[api], 1000);
    a.company = company;
    a.found = a.found || todayIso();
    addEvent(a, a.found, `Added as ${stage}`, "status", source);
    refresh(a); apps.push(a); bump();
    return clone(a);
  }

  function addNote(id, data, source = "dashboard") {
    const a = mustGet(id);
    const text = clean(data.text, 2000);
    if (!text) throw new ApiError(422, "text is required");
    const kind = data.kind || "timeline";
    if (!["timeline", "note"].includes(kind)) throw new ApiError(422, "kind must be timeline or note");
    addEvent(a, validDate(data.date), text, kind, source);
    refresh(a); bump();
    return clone(a);
  }

  // Same rules as tracker.add_debrief / update_debrief.
  function addDebrief(id, data, source = "dashboard") {
    const rating = validRating(data.rating);
    const comment = clean(data.comment, 2000);
    const when = validDate(data.date);
    const a = mustGet(id);
    const round = clean(data.round, 120) || (a.kind === "active" ? stageOf(a.status) : "");
    if (!round) throw new ApiError(422, "round is required (which screen or interview was it?)");
    addEvent(a, when, comment, "debrief", source, { round, rating });
    if ("next_step" in data) { if (data.next_step != null) a.next = clean(data.next_step, 1000); }
    else if (a.kind === "active") a.next = waitingStep(when);
    refresh(a); bump();
    return clone(a);
  }

  function updateDebrief(id, eid, data) {
    const a = mustGet(id);
    const ev = a.timeline.find((t) => String(t.id) === String(eid) && t.kind === "debrief");
    if (!ev) throw new ApiError(404, "No such debrief on this application");
    const changes = {};
    if (data.rating != null) changes.rating = validRating(data.rating);
    if (data.comment != null) changes.text = clean(data.comment, 2000);
    if (data.round != null) { changes.round = clean(data.round, 120); if (!changes.round) throw new ApiError(422, "round can't be empty"); }
    if (data.date != null) changes.date = validDate(data.date);
    if (!Object.keys(changes).length) throw new ApiError(422, "Nothing to change");
    Object.assign(ev, changes);
    refresh(a); bump();
    return clone(a);
  }

  function debriefs() {
    return apps.flatMap((a) => a.timeline.filter((t) => t.kind === "debrief").map((t) => ({
      id: t.id, application_id: a.id, date: t.date, round: t.round, rating: t.rating, comment: t.text, source: t.source,
      company: a.company, role: a.role, stage_now: a.kind === "history" ? "" : stageOf(a.status),
    }))).sort((x, y) => x.date.localeCompare(y.date) || x.id - y.id);
  }

  function deleteNote(id, eid) {
    const a = mustGet(id);
    const i = a.timeline.findIndex((t) => String(t.id) === String(eid) && (t.kind === "note" || t.kind === "debrief"));
    if (i < 0) throw new ApiError(404, "No such note or debrief on this application (only those can be deleted)");
    a.timeline.splice(i, 1);
    refresh(a); bump();
    return clone(a);
  }

  function setPrefs(slot, prefs) {
    if (!PREF_SLOTS.includes(slot)) throw new ApiError(422, `Unknown prefs slot: '${slot}'`);
    if (!prefs || typeof prefs !== "object" || Array.isArray(prefs)) throw new ApiError(422, "prefs must be a JSON object");
    if (JSON.stringify(prefs).length > 16000) throw new ApiError(422, "prefs are too large (limit 16000 bytes)");
    meta.prefs = { ...meta.prefs, [slot]: prefs };
    bump();
    return { slot, prefs };
  }

  // ---- learning tracks: same rules as app/learning.py ----
  const KINDS = ["step", "course", "lab", "exam"];
  const MS_STATUSES = ["planned", "active", "done", "dropped"];
  const SESSION_KINDS = ["study", "practice", "build"];
  const COLORS = ["teal", "blue", "violet", "rose", "amber", "green"];
  const SETTING_KEYS = ["published", "name", "headline", "intro", "links", "show_hours", "show_scores", "show_heatmap", "goal_minutes"];
  const L = () => meta.learning;
  const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  const ids = { track: 0, milestone: 0, session: 0 };
  function whole(v, name, lo, hi) {
    const n = typeof v === "boolean" || v === null || v === undefined || v === "" ? NaN : Number(v);
    if (!Number.isInteger(n) || n < lo || n > hi) throw new ApiError(422, `${name} must be a whole number from ${lo} to ${hi}`);
    return n;
  }
  function choice(v, options, name) {
    const x = clean(v, 40).toLowerCase();
    if (!options.includes(x)) throw new ApiError(422, `${name} must be one of: ${options.join(", ")}`);
    return x;
  }
  function validUrl(v) {
    const u = clean(v, 500);
    if (u && !/^https?:\/\/[^\s/?#]+/i.test(u)) throw new ApiError(422, "Links must start with https:// or http://");
    return u;
  }
  function flag(v, name) {
    if (typeof v === "boolean" || v === 0 || v === 1) return !!v;
    throw new ApiError(422, `${name} must be true or false`);
  }
  const optDate = (v) => (v == null || v === "" ? "" : validDate(v));
  const findTrack = (id) => { const t = L().tracks.find((x) => String(x.id) === String(id)); if (!t) throw new ApiError(404, `No track ${id}`); return t; };
  const allMilestones = () => L().tracks.flatMap((t) => t.milestones);
  const findMilestone = (id) => { const m = allMilestones().find((x) => String(x.id) === String(id)); if (!m) throw new ApiError(404, `No milestone ${id}`); return m; };
  const findSession = (id) => { const x = L().sessions.find((y) => String(y.id) === String(id)); if (!x) throw new ApiError(404, `No session ${id}`); return x; };
  const sortSessions = () => L().sessions.sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id);
  const renumber = (list) => list.forEach((x, i) => { x.position = i; });
  function move(list, item, delta) {
    const step = whole(delta, "move", -1, 1), i = list.indexOf(item), j = i + step;
    if (step && j >= 0 && j < list.length) [list[i], list[j]] = [list[j], list[i]];
    renumber(list);
  }
  function loadLearning() {
    meta.learning ||= { tracks: [], sessions: [], settings: {}, colors: COLORS, publicUrl: "learning.html", previewUrl: "learning.html" };
    ids.track = Math.max(0, ...L().tracks.map((t) => t.id));
    ids.milestone = Math.max(0, ...allMilestones().map((m) => m.id));
    ids.session = Math.max(0, ...L().sessions.map((x) => x.id));
  }

  function trackFields(d, partial) {
    const out = {};
    if (!partial || has(d, "title")) { out.title = clean(d.title, 120); if (!out.title) throw new ApiError(422, "title is required"); }
    if (d.summary != null) out.summary = clean(d.summary, 600);
    if (d.color != null) out.color = choice(d.color, COLORS, "color");
    if (d.public != null) out.public = flag(d.public, "public");
    return out;
  }
  function createTrack(d) {
    const f = trackFields(d, false);
    const t = { id: ++ids.track, title: f.title, summary: f.summary || "", color: f.color || COLORS[L().tracks.length % COLORS.length],
      position: L().tracks.length, public: f.public || false, milestones: [] };
    L().tracks.push(t); bump();
    return clone(t);
  }
  function updateTrack(id, d) {
    const f = trackFields(d, true), t = findTrack(id);
    if (!Object.keys(f).length && !has(d, "move")) throw new ApiError(422, "Nothing to change");
    Object.assign(t, f);
    if (has(d, "move")) move(L().tracks, t, d.move);
    bump();
    return clone(t);
  }
  function deleteTrack(id) {
    const t = findTrack(id);
    L().tracks.splice(L().tracks.indexOf(t), 1);
    L().sessions = L().sessions.filter((x) => x.track_id !== t.id);
    bump();
    return { deleted: t.id };
  }

  function milestoneFields(d, partial) {
    const out = {};
    if (!partial || has(d, "title")) { out.title = clean(d.title, 160); if (!out.title) throw new ApiError(422, "title is required"); }
    if (d.kind != null) out.kind = choice(d.kind, KINDS, "kind");
    if (d.status != null) out.status = choice(d.status, MS_STATUSES, "status");
    if (has(d, "target")) out.target = optDate(d.target);
    if (has(d, "done_on")) out.done_on = optDate(d.done_on);
    if (d.url != null) out.url = validUrl(d.url);
    if (d.detail != null) out.detail = clean(d.detail, 600);
    if (has(d, "pass_mark")) out.pass_mark = d.pass_mark == null || d.pass_mark === "" ? null : whole(d.pass_mark, "pass_mark", 1, 100);
    if (d.public != null) out.public = flag(d.public, "public");
    return out;
  }
  function settleDone(f, before) {
    const status = f.status || (before ? before.status : "planned");
    if (status === "done") {
      if (f.done_on) return;
      if (before && before.status === "done" && before.done_on && !has(f, "done_on")) return;
      f.done_on = todayIso();
    } else if (f.done_on || (before && before.done_on)) f.done_on = "";
  }
  function createMilestone(trackId, d) {
    const t = findTrack(trackId), f = milestoneFields(d, false);
    settleDone(f, null);
    const m = { id: ++ids.milestone, track_id: t.id, kind: "step", status: "planned", target: "", done_on: "", url: "", detail: "",
      pass_mark: null, public: true, ...f, position: t.milestones.length };
    t.milestones.push(m); bump();
    return clone(m);
  }
  function updateMilestone(id, d) {
    const m = findMilestone(id), f = milestoneFields(d, true);
    if (!Object.keys(f).length && !has(d, "move")) throw new ApiError(422, "Nothing to change");
    settleDone(f, m);
    Object.assign(m, f);
    if (has(d, "move")) move(findTrack(m.track_id).milestones, m, d.move);
    bump();
    return clone(m);
  }
  // Same rules as learning.reschedule_track(): shift, fit or set; open milestones only; an on-time one never lands before today, and pulling in leaves overdue ones alone.
  function rescheduleTrack(trackId, d) {
    const t = findTrack(trackId), mode = choice(d.mode, ["shift", "fit", "set"], "mode");
    const rows = [...t.milestones].sort((a, b) => a.position - b.position || a.id - b.id);
    const byId = new Map(rows.map((r) => [r.id, r]));
    const plan = new Map();
    const inTrack = (v, name) => { const id = whole(v, name, 1, Number.MAX_SAFE_INTEGER); if (!byId.has(id)) throw new ApiError(422, `Milestone ${id} isn't in this track`); return id; };
    const own = todayIso(), asked = typeof d.today === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d.today) && !Number.isNaN(Date.parse(d.today)) ? d.today : own;
    const t0 = Math.abs(dayNum(asked) - dayNum(own)) <= 1 ? dayNum(asked) : dayNum(own);
    if (mode === "set") {
      if (!Array.isArray(d.dates) || !d.dates.length) throw new ApiError(422, "dates must be a list of {id, target}");
      for (const item of d.dates) {
        if (!item || typeof item !== "object") throw new ApiError(422, "dates must be a list of {id, target}");
        plan.set(inTrack(item.id, "id"), optDate(item.target));
      }
    } else {
      let scope = rows;
      if (d.after != null && d.after !== "") { const a = inTrack(d.after, "after"); scope = rows.slice(rows.findIndex((r) => r.id === a) + 1); }
      scope = scope.filter((r) => (r.status === "planned" || r.status === "active") && r.target);
      if (mode === "shift") {
        const days = whole(d.days, "days", -366, 366);
        for (const r of scope) if (!(days < 0 && dayNum(r.target) < t0)) plan.set(r.id, fromDayNum(dayNum(r.target) + days));
      } else {
        const finish = dayNum(validDate(d.finish));
        if (finish <= t0) throw new ApiError(422, "Pick a finish date after today");
        if (!scope.length) throw new ApiError(422, "Nothing in this track is open with a target date");
        const dates = scope.map((r) => dayNum(r.target));
        const start = Math.min(t0, ...dates), span = Math.max(...dates) - start;
        scope.forEach((r, i) => plan.set(r.id, fromDayNum(t0 + (span ? Math.round((dates[i] - start) * (finish - t0) / span) : finish - t0))));
      }
      const floor = fromDayNum(t0);
      for (const [id, day] of plan) if (day < floor && byId.get(id).target >= floor) plan.set(id, floor);
    }
    const moved = rows.filter((r) => plan.has(r.id) && plan.get(r.id) !== r.target)
      .map((r) => ({ id: r.id, title: r.title, from: r.target, to: plan.get(r.id) }));
    if (moved.length && !d.dry_run) { for (const m of moved) byId.get(m.id).target = m.to; bump(); }
    return { track_id: t.id, moved };
  }
  function deleteMilestone(id) {
    const m = findMilestone(id), t = findTrack(m.track_id);
    t.milestones.splice(t.milestones.indexOf(m), 1);
    renumber(t.milestones);
    for (const x of L().sessions) if (x.milestone_id === m.id) x.milestone_id = null;
    bump();
    return { deleted: m.id };
  }

  function sessionFields(d, before) {
    const out = {};
    if (!before || has(d, "track_id")) {
      if (d.track_id == null || d.track_id === "") throw new ApiError(422, "track_id is required");
      out.track_id = findTrack(whole(d.track_id, "track_id", 1, Number.MAX_SAFE_INTEGER)).id;
    }
    if (!before || has(d, "minutes")) out.minutes = whole(d.minutes, "minutes", 1, 960);
    if (!before || has(d, "date")) {
      out.date = validDate(d.date);
      if (dayNum(out.date) > dayNum(todayIso()) + 1) throw new ApiError(422, "A session can't be in the future");
    }
    if (d.kind != null) out.kind = choice(d.kind, SESSION_KINDS, "kind");
    if (d.note != null) out.note = clean(d.note, 1000);
    if (has(d, "score")) out.score = d.score == null || d.score === "" ? null : whole(d.score, "score", 0, 100);
    if (has(d, "milestone_id")) out.milestone_id = d.milestone_id == null || d.milestone_id === "" ? null : whole(d.milestone_id, "milestone_id", 1, Number.MAX_SAFE_INTEGER);
    const trackId = has(out, "track_id") ? out.track_id : before?.track_id;
    let milestoneId = has(out, "milestone_id") ? out.milestone_id : before?.milestone_id ?? null;
    if (has(out, "track_id") && before && !has(out, "milestone_id") && before.milestone_id && findMilestone(before.milestone_id).track_id !== trackId) {
      out.milestone_id = milestoneId = null;
    }
    if (milestoneId != null && findMilestone(milestoneId).track_id !== trackId) throw new ApiError(422, "That milestone belongs to another track");
    const kind = out.kind || before?.kind || "study";
    const score = has(out, "score") ? out.score : before?.score ?? null;
    if (kind !== "practice" && score != null) {
      if (has(out, "score")) throw new ApiError(422, "Only a practice test has a score");
      out.score = null;
    }
    return out;
  }
  function addSession(d, source = "dashboard") {
    const f = sessionFields(d, null);
    const x = { id: ++ids.session, milestone_id: null, kind: "study", score: null, note: "", ...f, source };
    L().sessions.push(x); sortSessions(); bump();
    return clone(x);
  }
  function updateSession(id, d) {
    const x = findSession(id), f = sessionFields(d, x);
    if (!Object.keys(f).length) throw new ApiError(422, "Nothing to change");
    Object.assign(x, f); sortSessions(); bump();
    return clone(x);
  }
  function deleteSession(id) {
    const x = findSession(id);
    L().sessions.splice(L().sessions.indexOf(x), 1); bump();
    return { deleted: x.id };
  }
  function setLearningSettings(d) {
    if (!d || typeof d !== "object" || Array.isArray(d)) throw new ApiError(422, "settings must be a JSON object");
    const unknown = Object.keys(d).filter((k) => !SETTING_KEYS.includes(k));
    if (unknown.length) throw new ApiError(422, `Unknown setting: ${unknown.sort().join(", ")}`);
    const c = {};
    for (const k of ["published", "show_hours", "show_scores", "show_heatmap"]) if (has(d, k)) c[k] = flag(d[k], k);
    if (has(d, "name")) c.name = clean(d.name, 80);
    if (has(d, "headline")) c.headline = clean(d.headline, 140);
    if (has(d, "intro")) c.intro = clean(d.intro, 700);
    if (has(d, "goal_minutes")) c.goal_minutes = whole(d.goal_minutes, "goal_minutes", 0, 6000);
    if (has(d, "links")) {
      if (!Array.isArray(d.links)) throw new ApiError(422, "links must be a list of {label, url}");
      c.links = d.links.map((l) => ({ label: clean(l?.label, 40), url: validUrl(l?.url) })).filter((l) => l.url)
        .map((l) => ({ label: l.label || l.url.replace(/^https?:\/\/(www\.)?/, "").split("/")[0], url: l.url }));
      if (c.links.length > 4) throw new ApiError(422, "At most 4 links");
    }
    Object.assign(L().settings, c); bump();
    return clone(L().settings);
  }
  function learningRoute(method, path, body) {
    let m;
    if (method === "GET" && path === "/api/learning") return clone(L());
    if (method === "POST" && path === "/api/learning/tracks") return createTrack(body);
    if ((m = path.match(/^\/api\/learning\/tracks\/(\d+)$/))) {
      if (method === "PATCH") return updateTrack(m[1], body);
      if (method === "DELETE") return deleteTrack(m[1]);
    }
    if (method === "POST" && (m = path.match(/^\/api\/learning\/tracks\/(\d+)\/milestones$/))) return createMilestone(m[1], body);
    if (method === "POST" && (m = path.match(/^\/api\/learning\/tracks\/(\d+)\/reschedule$/))) return rescheduleTrack(m[1], body);
    if ((m = path.match(/^\/api\/learning\/milestones\/(\d+)$/))) {
      if (method === "PATCH") return updateMilestone(m[1], body);
      if (method === "DELETE") return deleteMilestone(m[1]);
    }
    if (method === "POST" && path === "/api/learning/sessions") return addSession(body);
    if ((m = path.match(/^\/api\/learning\/sessions\/(\d+)$/))) {
      if (method === "PATCH") return updateSession(m[1], body);
      if (method === "DELETE") return deleteSession(m[1]);
    }
    if (method === "PATCH" && path === "/api/learning/settings") return setLearningSettings(body);
    return undefined;
  }

  function route(method, path, body) {
    let m;
    if (path.startsWith("/api/learning")) {
      const out = learningRoute(method, path, body || {});
      if (out !== undefined) return out;
    }
    if (method === "GET" && path === "/api/dashboard") return dashboard();
    if (method === "GET" && path === "/api/prefs") return clone(meta.prefs);
    if (method === "GET" && path === "/api/applications") return clone(apps);
    if (method === "GET" && path === "/api/debriefs") return debriefs();
    if (method === "POST" && path === "/api/applications") return create(body || {});
    if ((m = path.match(/^\/api\/applications\/(\d+)$/))) {
      if (method === "GET") return clone(mustGet(m[1]));
      if (method === "PATCH") return update(m[1], body || {});
    }
    if (method === "POST" && (m = path.match(/^\/api\/applications\/(\d+)\/events$/))) return addNote(m[1], body || {});
    if (method === "POST" && (m = path.match(/^\/api\/applications\/(\d+)\/debriefs$/))) return addDebrief(m[1], body || {});
    if (method === "PATCH" && (m = path.match(/^\/api\/applications\/(\d+)\/debriefs\/(\d+)$/))) return updateDebrief(m[1], m[2], body || {});
    if (method === "DELETE" && (m = path.match(/^\/api\/applications\/(\d+)\/events\/(\d+)$/))) return deleteNote(m[1], m[2]);
    if (method === "PUT" && (m = path.match(/^\/api\/prefs\/([^/]+)$/))) return setPrefs(decodeURIComponent(m[1]), (body || {}).prefs);
    if (path.includes("/files/")) throw new ApiError(404, "Documents aren't part of the demo.");
    throw new ApiError(404, "Not in the demo");
  }

  // ---- fetch shim ----
  const realFetch = window.fetch.bind(window);
  const here = document.currentScript ? document.currentScript.src : location.href;
  const ready = realFetch(new URL("demo-data.json", here)).then((r) => {
    if (!r.ok) throw new Error(`demo-data.json: HTTP ${r.status}`);
    return r.text();
  }).then(load);
  const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

  window.fetch = async (input, init = {}) => {
    const url = new URL(typeof input === "string" ? input : input.url, location.href);
    const at = url.pathname.indexOf("/api/");
    if (url.origin !== location.origin || at < 0) return realFetch(input, init);
    await ready;
    const method = String(init.method || (typeof input === "string" ? "GET" : input.method) || "GET").toUpperCase();
    let body = null;
    if (init.body) { try { body = JSON.parse(init.body); } catch { return reply(422, { detail: "Body must be JSON" }); } }
    try {
      const out = route(method, url.pathname.slice(at), body);
      return reply(method === "POST" ? 201 : 200, out);
    } catch (err) {
      if (err instanceof ApiError) return reply(err.status, { detail: err.message });
      console.error(err);
      return reply(500, { detail: String(err) });
    }
  };

  // ---- a little life ----
  // A few seconds in, "Claude" updates two applications the way the real /inbox
  // and /status skills do, so the "Since you last looked" panel has something to
  // show. The app picks it up as it would a real change: on its next refresh.
  ready.then(() => {
    setTimeout(() => {
      try {
        const series = apps.find((a) => a.company === "Series Z Robotics" && a.kind === "active");
        if (series) update(series.id, { status: "Recruiter screen", next_step: `Recruiter screen ${plusDays(2)} 14:00 CT`, note: "Recruiter reached out by email. Screen booked." }, "claude");
        const vapor = apps.find((a) => a.company === "Vaporware Ventures" && a.kind === "active");
        if (vapor) {
          update(vapor.id, { note: "Recruiter replied: \"let's circle back after the holidays.\" Still no date." }, "claude");
          meta.inboxReview = [];
        }
        meta.inboxChecked = todayIso();
        bump();
        document.dispatchEvent(new Event("visibilitychange"));
      } catch (e) { console.error(e); }
    }, 7000);
  }).catch((e) => console.error(e));
})();
