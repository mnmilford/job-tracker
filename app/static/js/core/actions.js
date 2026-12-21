// Every write the UI makes. Each one calls the API, reloads (forced, so it
// applies even while a view holds refresh), and acknowledges the change in the
// since-last-look snapshot so your own edits don't show up there.
import { api } from "./api.js";
import { state, load, emit, rederive } from "./state.js";
import { acknowledge, markSeen } from "./changes.js";
import { iso, addDays, today, withDate } from "./format.js";
import { toast } from "../ui/toast.js";

async function after(appId, message, undo) {
  await load({ force: true });
  if (appId != null) { acknowledge(state.D, appId); rederive(); }
  if (message) toast(message, undo ? { action: "Undo", onAction: undo } : undefined);
}

/** PATCH an application. body: any of status, date, next_step, lesson, note, company, role, comp, source, posting_url, verdict, found, folder. */
export async function patch(appId, body, message = "Saved") {
  await api("PATCH", `/api/applications/${appId}`, body);
  await after(appId, message);
}

/** Create an application. body: company (required), role, status, date, next_step, comp, source, posting_url... Returns the new id. */
export async function create(body, note) {
  const created = await api("POST", "/api/applications", { found: iso(today()), ...body });
  if (note) await api("POST", `/api/applications/${created.id}/events`, { text: note, kind: "note", date: body.date });
  await after(created.id, `Added ${created.company}`);
  return String(created.id);
}

/** Move to a stage or outcome. Outcomes take an optional lesson; date defaults to today. */
export async function setStatus(app, status, { date, lesson, note } = {}) {
  const body = { status };
  if (date) body.date = date;
  if (lesson) body.lesson = lesson;
  if (note) body.note = note;
  await patch(app.key, body, `${app.company} → ${status}`);
}

export async function addNote(appId, text, date) {
  await api("POST", `/api/applications/${appId}/events`, { text, kind: "note", date: date || undefined });
  await after(appId, "Note added");
}

/** Log how a screen or interview went. body: rating (1-5), comment, round, date,
 *  next_step (leave out for the server's "Waiting to hear back" step; null keeps the current one). */
export async function addDebrief(appId, body) {
  await api("POST", `/api/applications/${appId}/debriefs`, body);
  await after(appId, "Debrief logged");
}

/** Edit a debrief's rating, comment, round or date. The next step stays as it is. */
export async function updateDebrief(appId, eventId, body) {
  await api("PATCH", `/api/applications/${appId}/debriefs/${eventId}`, body);
  await after(appId, "Debrief saved");
}

/** Delete a note or debrief, with an Undo that re-creates it (same content and date). */
export async function deleteNote(appId, ev) {
  const debrief = ev.kind === "debrief";
  await api("DELETE", `/api/applications/${appId}/events/${ev.id}`);
  await after(appId, debrief ? "Debrief deleted" : "Note deleted", async () => {
    if (debrief) {
      await api("POST", `/api/applications/${appId}/debriefs`,
        { rating: ev.rating, comment: ev.text, round: ev.round, date: ev.date, next_step: null });
    } else {
      await api("POST", `/api/applications/${appId}/events`, { text: ev.text, kind: "note", date: ev.date });
    }
    await after(appId, debrief ? "Debrief restored" : "Note restored");
  });
}

// ---- Today quick actions ----
export const markDone = (app) =>
  patch(app.key, { next_step: "", note: `Done: ${app.next}` }, "Marked done");
export const snooze = (app, days = 3) =>
  patch(app.key, { next_step: withDate(app.next, iso(addDays(days))) }, `Snoozed ${days} days`);
export const followedUp = (app) =>
  patch(app.key, { note: "Followed up", next_step: `Follow up again by ${iso(addDays(7))}` }, "Logged follow-up");
export const ghosted = (app) => setStatus(app, "Ghosted", { lesson: app.lesson || "No reply after applying." });

export function markAllSeen() { markSeen(state.D); rederive(); emit("seen"); }

// ---- Learning tracks ----
async function learn(method, path, body, message, undo) {
  const out = await api(method, `/api/learning${path}`, body);
  await after(null, message, undo);
  return out;
}

/** Log study time. body: track_id, minutes, date, kind (study|practice|build), score (practice only), milestone_id, note. */
export const logSession = (body) => learn("POST", "/sessions", body, "Time logged");
export const updateSession = (id, body) => learn("PATCH", `/sessions/${id}`, body, "Session saved");
/** Delete a session, with an Undo that logs it again. */
export const deleteSession = (s) => learn("DELETE", `/sessions/${s.id}`, undefined, "Session deleted", async () => {
  const { id, source, ...rest } = s;
  await learn("POST", "/sessions", rest, "Session restored");
});

export const createTrack = (body) => learn("POST", "/tracks", body, `Added ${body.title}`);
/** body: title, summary, color, public, move (-1 | 1). */
export const updateTrack = (id, body, message = "Saved") => learn("PATCH", `/tracks/${id}`, body, message);
export const deleteTrack = (t) => learn("DELETE", `/tracks/${t.id}`, undefined, `Deleted ${t.title}`);

export const createMilestone = (trackId, body) => learn("POST", `/tracks/${trackId}/milestones`, body, "Milestone added");
/** body: title, kind, status, target, done_on, url, detail, pass_mark, public, move (-1 | 1). */
export const updateMilestone = (id, body, message = "Saved") => learn("PATCH", `/milestones/${id}`, body, message);
export const deleteMilestone = (m) => learn("DELETE", `/milestones/${m.id}`, undefined, "Milestone deleted");

/**
 * Move a track's target dates in one go (learning.reschedule_track). body: mode "shift" (days, after?),
 * "fit" (finish) or "set" (dates: [{id, target}]); dry_run previews without saving.
 * A real move toasts with an Undo that puts every date back. message: text, or (n moved) => text.
 */
export async function rescheduleTrack(trackId, body, message) {
  const path = `/api/learning/tracks/${trackId}/reschedule`;
  body = { ...body, today: iso(today()) };   // your date, not the server's (it may be on UTC)
  if (body.dry_run) return api("POST", path, body);
  const out = await api("POST", path, body);
  const n = out.moved.length;
  const undo = n ? async () => {
    await api("POST", path, { mode: "set", dates: out.moved.map((m) => ({ id: m.id, target: m.from })) });
    await after(null, "Dates put back");
  } : undefined;
  await after(null, n ? (typeof message === "function" ? message(n) : message) || `Moved ${n} ${n === 1 ? "milestone" : "milestones"}` : "Nothing to move", undo);
  return out;
}

/** Public page and weekly goal. Any of: published, name, headline, intro, links, show_hours, show_scores, show_heatmap, goal_minutes. */
export const saveLearningSettings = (body, message = "Saved") => learn("PATCH", "/settings", body, message);
