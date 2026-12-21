// The Learning tab's model, built from the dashboard payload's `learning` block
// (app/learning.py payload()). Pure: no DOM, no fetches.
import { today, iso, addDays, daysSince, parse } from "./format.js";

export const KIND_LABEL = { step: "Step", course: "Course", lab: "Lab", exam: "Exam" };
export const STATUS_LABEL = { planned: "Planned", active: "In progress", done: "Done", dropped: "Dropped" };
export const SESSION_LABEL = { study: "Study", practice: "Practice test", build: "Build" };
/** Clicking a milestone's circle moves it along: planned → in progress → done → planned. */
export const NEXT_STATUS = { planned: "active", active: "done", done: "planned", dropped: "planned" };
export const UPCOMING_WINDOW = 21;   // targets within this many days show under Coming up

/** 45 -> "45m", 90 -> "1h 30m", 120 -> "2h". */
export const dur = (m) => {
  m = Math.round(m || 0);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60), r = m % 60;
  return r ? `${h}h ${r}m` : `${h}h`;
};

export const weekStart = (d) => { const x = new Date(d); x.setHours(0, 0, 0, 0); x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); return x; };

/** Weeks in a row with a session, counting back from this one (an empty current week doesn't break it). Same rule as learning.streak_weeks(). */
export function streakWeeks(dates) {
  const weeks = new Set(dates.map((d) => iso(weekStart(parse(d)))));
  let cur = weekStart(today());
  if (!weeks.has(iso(cur))) cur = addDays(-7, cur);
  let n = 0;
  while (weeks.has(iso(cur))) { n += 1; cur = addDays(-7, cur); }
  return n;
}

/**
 * Model (state.M.learn):
 *  tracks: [{...track, sessions, minutes, weekMinutes, done, total, next, lastDate,
 *            milestones: [{...milestone, practice: [{date, score}], dueIn, overdue}]}]
 *  trackById, milestoneById
 *  sessions: newest first
 *  week: { days: [{date, label, minutes, parts: [{color, minutes}]}], minutes, goal }
 *  streak, minutes (all time), upcoming: [milestone + track], publicCount
 *  settings, colors, publicUrl, previewUrl
 */
export function deriveLearning(L) {
  if (!L) return null;
  const byTrack = {};
  for (const s of L.sessions) (byTrack[s.track_id] ||= []).push(s);
  const t0 = today(), ws = weekStart(t0);
  const weekDates = Array.from({ length: 7 }, (_, i) => iso(addDays(i, ws)));
  const inWeek = (d) => d >= weekDates[0] && d <= weekDates[6];

  const tracks = L.tracks.map((t) => {
    const ss = byTrack[t.id] || [];
    const milestones = t.milestones.map((m) => {
      const open = m.status !== "done" && m.status !== "dropped";
      const dueIn = m.target ? -daysSince(m.target) : null;
      return {
        ...m, trackId: t.id, dueIn, overdue: open && dueIn !== null && dueIn < 0,
        practice: ss.filter((s) => s.milestone_id === m.id && s.kind === "practice" && s.score != null)
          .sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id).map((s) => ({ date: s.date, score: s.score })),
      };
    });
    const counted = milestones.filter((m) => m.status !== "dropped");
    return {
      ...t, milestones, sessions: ss,
      minutes: ss.reduce((n, s) => n + s.minutes, 0),
      weekMinutes: ss.filter((s) => inWeek(s.date)).reduce((n, s) => n + s.minutes, 0),
      done: counted.filter((m) => m.status === "done").length, total: counted.length,
      next: counted.find((m) => m.status !== "done") || null,
      lastDate: ss.reduce((d, s) => (s.date > d ? s.date : d), ""),
    };
  });
  const trackById = Object.fromEntries(tracks.map((t) => [String(t.id), t]));
  const milestoneById = Object.fromEntries(tracks.flatMap((t) => t.milestones.map((m) => [String(m.id), m])));

  const days = weekDates.map((date) => {
    const parts = tracks.map((t) => ({ color: t.color, minutes: t.sessions.filter((s) => s.date === date).reduce((n, s) => n + s.minutes, 0) }))
      .filter((p) => p.minutes);
    return { date, label: parse(date).toLocaleDateString("en-US", { weekday: "short" }), minutes: parts.reduce((n, p) => n + p.minutes, 0), parts };
  });

  const upcoming = tracks.flatMap((t) => t.milestones.filter((m) => m.status !== "done" && m.status !== "dropped" && m.dueIn !== null && m.dueIn <= UPCOMING_WINDOW)
    .map((m) => ({ ...m, track: t })))
    .sort((a, b) => a.dueIn - b.dueIn);

  return {
    tracks, trackById, milestoneById,
    sessions: [...L.sessions].sort((a, b) => b.date.localeCompare(a.date) || b.id - a.id),
    week: { days, minutes: days.reduce((n, d) => n + d.minutes, 0), goal: L.settings.goal_minutes || 0 },
    streak: streakWeeks(L.sessions.map((s) => s.date)),
    minutes: L.sessions.reduce((n, s) => n + s.minutes, 0),
    upcoming,
    publicCount: tracks.filter((t) => t.public).length,
    settings: L.settings, colors: L.colors, publicUrl: L.publicUrl, previewUrl: L.previewUrl,
  };
}
