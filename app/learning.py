"""Learning tracks: what you're studying, the milestones on the way, and the time you put in.

A track ("Salesforce Platform Administrator") holds milestones (steps, courses,
labs, exams) and study sessions (a date, minutes, and for a practice test, a score).

Privacy has three switches, and the public page shows something only when all of
them are on:
  - the page as a whole: settings.published (off until you turn it on)
  - each track: track.public (off by default)
  - each milestone: milestone.public (on by default, so a public track shows its
    whole plan unless you hide a step)
Sessions never appear one by one. The public page gets their minutes added up per
day and per track, and practice-test scores when settings.show_scores is on. Notes,
sources and ids stay private. public_view() is the only thing the public page reads.
"""
import math
import re
from datetime import date as Date
from datetime import timedelta

from .db import bump_revision, get_meta, set_meta, transaction
from .tracker import Invalid, NotFound, clean, valid_date

KINDS = ("step", "course", "lab", "exam")
STATUSES = ("planned", "active", "done", "dropped")
SESSION_KINDS = ("study", "practice", "build")
COLORS = ("teal", "blue", "violet", "rose", "amber", "green")
MAX_MINUTES = 960            # one session: 16 hours
MAX_LINKS = 4
HEATMAP_WEEKS = 26          # the activity map shows at most this many weeks
HEATMAP_MIN_WEEKS = 12      # ...and at least this many
SETTINGS_KEY = "learning_settings"
DEFAULT_SETTINGS = {
    "published": False,       # the public page answers at all
    "name": "",               # shown on the public page; falls back to OWNER_NAME
    "headline": "",
    "intro": "",
    "links": [],              # [{"label": "LinkedIn", "url": "https://..."}]
    "show_hours": True,       # hours on the public page (totals, per track)
    "show_scores": True,      # practice-test scores on the public page
    "show_heatmap": True,     # the activity map on the public page
    "goal_minutes": 720,      # weekly goal, private
}


# ---------- validation ----------

def valid_url(value) -> str:
    """"" or an http(s) URL. Anything else (javascript:, data:, relative) is refused,
    because these links are rendered on a public page."""
    url = clean(value, 500)
    if not url:
        return ""
    if not re.match(r"^https?://[^\s/?#]+", url, re.IGNORECASE):
        raise Invalid("Links must start with https:// or http://")
    return url


def optional_date(value) -> str:
    return "" if value in (None, "") else valid_date(value)


def flag(value, name: str) -> int:
    if isinstance(value, bool) or value in (0, 1):
        return int(bool(value))
    raise Invalid(f"{name} must be true or false")


def whole(value, name: str, lo: int, hi: int) -> int:
    if isinstance(value, bool):
        raise Invalid(f"{name} must be a whole number from {lo} to {hi}")
    try:
        n = int(value)
    except (TypeError, ValueError):
        raise Invalid(f"{name} must be a whole number from {lo} to {hi}")
    if n != value and str(value).strip() not in (str(n), f"{n}.0"):
        raise Invalid(f"{name} must be a whole number from {lo} to {hi}")
    if not lo <= n <= hi:
        raise Invalid(f"{name} must be a whole number from {lo} to {hi}")
    return n


def choice(value, options: tuple, name: str) -> str:
    v = clean(value, 40).lower()
    if v not in options:
        raise Invalid(f"{name} must be one of: {', '.join(options)}")
    return v


# ---------- reads ----------

def _track_row(conn, track_id) -> dict:
    row = conn.execute("SELECT * FROM tracks WHERE id = ?", (track_id,)).fetchone()
    if not row:
        raise NotFound(f"No track {track_id}")
    return dict(row)


def _milestone_row(conn, milestone_id) -> dict:
    row = conn.execute("SELECT * FROM milestones WHERE id = ?", (milestone_id,)).fetchone()
    if not row:
        raise NotFound(f"No milestone {milestone_id}")
    return dict(row)


def _session_row(conn, session_id) -> dict:
    row = conn.execute("SELECT * FROM sessions WHERE id = ?", (session_id,)).fetchone()
    if not row:
        raise NotFound(f"No session {session_id}")
    return dict(row)


def _milestone(m: dict) -> dict:
    m = dict(m)
    m["public"] = bool(m["public"])
    m.pop("created_at", None)
    return m


def list_tracks(conn) -> list[dict]:
    """Every track in order, each with its milestones in order."""
    ms: dict[int, list] = {}
    for r in conn.execute("SELECT * FROM milestones ORDER BY position, id"):
        ms.setdefault(r["track_id"], []).append(_milestone(r))
    out = []
    for r in conn.execute("SELECT * FROM tracks ORDER BY position, id"):
        t = dict(r)
        t["public"] = bool(t["public"])
        t.pop("created_at", None)
        t["milestones"] = ms.get(t["id"], [])
        out.append(t)
    return out


def list_sessions(conn) -> list[dict]:
    return [dict(r) for r in conn.execute(
        "SELECT id, track_id, milestone_id, date, minutes, kind, score, note, source FROM sessions ORDER BY date, id")]


def get_settings(conn) -> dict:
    stored = get_meta(conn, SETTINGS_KEY, {}) or {}
    return {**DEFAULT_SETTINGS, **{k: v for k, v in stored.items() if k in DEFAULT_SETTINGS}}


def payload(conn, settings) -> dict:
    """What the Learning tab renders. Part of /api/dashboard, so it polls with everything else."""
    return {
        "tracks": list_tracks(conn),
        "sessions": list_sessions(conn),
        "settings": get_settings(conn),
        "colors": list(COLORS),
        "publicUrl": settings.public_learning_url or "/learning",
        "previewUrl": "/learning?preview=1",
    }


# ---------- writes: tracks ----------

def _next_position(conn, table: str, where: str = "", args: tuple = ()) -> int:
    row = conn.execute(f"SELECT COALESCE(MAX(position), -1) + 1 FROM {table} {where}", args).fetchone()
    return row[0]


def _track_fields(data: dict, partial: bool) -> dict:
    out = {}
    if not partial or "title" in data:
        title = clean(data.get("title"), 120)
        if not title:
            raise Invalid("title is required")
        out["title"] = title
    if "summary" in data and data["summary"] is not None:
        out["summary"] = clean(data["summary"], 600)
    if "color" in data and data["color"] is not None:
        out["color"] = choice(data["color"], COLORS, "color")
    if "public" in data and data["public"] is not None:
        out["public"] = flag(data["public"], "public")
    return out


def create_track(conn, data: dict) -> dict:
    fields = _track_fields(data, partial=False)
    with transaction(conn):
        if "color" not in fields:
            used = conn.execute("SELECT COUNT(*) FROM tracks").fetchone()[0]
            fields["color"] = COLORS[used % len(COLORS)]
        fields["position"] = _next_position(conn, "tracks")
        cur = conn.execute(
            f"INSERT INTO tracks ({', '.join(fields)}) VALUES ({', '.join('?' * len(fields))})", tuple(fields.values()))
        bump_revision(conn)
        track_id = cur.lastrowid
    return get_track(conn, track_id)


def get_track(conn, track_id) -> dict:
    _track_row(conn, track_id)
    return next(t for t in list_tracks(conn) if t["id"] == int(track_id))


def _move(conn, table: str, row: dict, delta, scope: str = "", args: tuple = ()) -> None:
    """Swap a row with its neighbor above (-1) or below (1), then renumber 0..n."""
    step = whole(delta, "move", -1, 1)
    ids = [r[0] for r in conn.execute(f"SELECT id FROM {table} {scope} ORDER BY position, id", args)]
    i = ids.index(row["id"])
    j = i + step
    if step and 0 <= j < len(ids):
        ids[i], ids[j] = ids[j], ids[i]
    for pos, rid in enumerate(ids):
        conn.execute(f"UPDATE {table} SET position = ? WHERE id = ?", (pos, rid))


def update_track(conn, track_id, data: dict) -> dict:
    fields = _track_fields(data, partial=True)
    with transaction(conn):
        row = _track_row(conn, track_id)
        if not fields and "move" not in data:
            raise Invalid("Nothing to change")
        if fields:
            conn.execute(f"UPDATE tracks SET {', '.join(f'{k} = ?' for k in fields)} WHERE id = ?",
                         (*fields.values(), row["id"]))
        if "move" in data:
            _move(conn, "tracks", row, data["move"])
        bump_revision(conn)
    return get_track(conn, track_id)


def delete_track(conn, track_id) -> dict:
    """Deletes the track with its milestones and sessions."""
    with transaction(conn):
        _track_row(conn, track_id)
        conn.execute("DELETE FROM tracks WHERE id = ?", (track_id,))
        bump_revision(conn)
    return {"deleted": int(track_id)}


# ---------- writes: milestones ----------

def _milestone_fields(data: dict, partial: bool) -> dict:
    out = {}
    if not partial or "title" in data:
        title = clean(data.get("title"), 160)
        if not title:
            raise Invalid("title is required")
        out["title"] = title
    if "kind" in data and data["kind"] is not None:
        out["kind"] = choice(data["kind"], KINDS, "kind")
    if "status" in data and data["status"] is not None:
        out["status"] = choice(data["status"], STATUSES, "status")
    if "target" in data:
        out["target"] = optional_date(data["target"])
    if "done_on" in data:
        out["done_on"] = optional_date(data["done_on"])
    if "url" in data and data["url"] is not None:
        out["url"] = valid_url(data["url"])
    if "detail" in data and data["detail"] is not None:
        out["detail"] = clean(data["detail"], 600)
    if "pass_mark" in data:
        out["pass_mark"] = None if data["pass_mark"] in (None, "") else whole(data["pass_mark"], "pass_mark", 1, 100)
    if "public" in data and data["public"] is not None:
        out["public"] = flag(data["public"], "public")
    return out


def _settle_done(fields: dict, before: dict | None) -> None:
    """A milestone marked done gets today's date unless one is given, and keeps the
    date it has if it was already done. One that leaves done loses its date."""
    status = fields.get("status", before["status"] if before else "planned")
    if status == "done":
        if fields.get("done_on"):
            return
        if before and before["status"] == "done" and before["done_on"] and "done_on" not in fields:
            return
        fields["done_on"] = Date.today().isoformat()
    elif fields.get("done_on") or (before and before["done_on"]):
        fields["done_on"] = ""


def create_milestone(conn, track_id, data: dict) -> dict:
    fields = _milestone_fields(data, partial=False)
    _settle_done(fields, None)
    with transaction(conn):
        _track_row(conn, track_id)
        fields["track_id"] = int(track_id)
        fields["position"] = _next_position(conn, "milestones", "WHERE track_id = ?", (int(track_id),))
        cur = conn.execute(
            f"INSERT INTO milestones ({', '.join(fields)}) VALUES ({', '.join('?' * len(fields))})", tuple(fields.values()))
        bump_revision(conn)
        mid = cur.lastrowid
    return _milestone(_milestone_row(conn, mid))


def update_milestone(conn, milestone_id, data: dict) -> dict:
    fields = _milestone_fields(data, partial=True)
    with transaction(conn):
        row = _milestone_row(conn, milestone_id)
        if not fields and "move" not in data:
            raise Invalid("Nothing to change")
        _settle_done(fields, row)
        fields = {k: v for k, v in fields.items() if row.get(k) != v}
        if fields:
            conn.execute(f"UPDATE milestones SET {', '.join(f'{k} = ?' for k in fields)} WHERE id = ?",
                         (*fields.values(), row["id"]))
        if "move" in data:
            _move(conn, "milestones", row, data["move"], "WHERE track_id = ?", (row["track_id"],))
        bump_revision(conn)
    return _milestone(_milestone_row(conn, milestone_id))


RESCHEDULE_MODES = ("shift", "fit", "set")
MAX_SHIFT_DAYS = 366


def _round_half_up(x: float) -> int:
    """Rounds .5 up, like JavaScript's Math.round, so the demo's mock API agrees."""
    return math.floor(x + 0.5)


def _callers_today(value) -> Date:
    """The browser's date, if it sent one within a day of the server's (the server may
    run on UTC, a day ahead of the evening in the US); otherwise the server's."""
    server = Date.today()
    try:
        d = Date.fromisoformat(valid_date(value)) if value not in (None, "") else server
    except Invalid:
        return server
    return d if abs((d - server).days) <= 1 else server


def reschedule_track(conn, track_id, data: dict, today: Date | None = None) -> dict:
    """Move a track's target dates in one go.

    mode "shift": every open milestone with a target moves by `days` (negative pulls
      the plan in). With `after` (a milestone id in this track), only the ones listed
      after it move: that's the "finished early, pull the rest in" nudge.
    mode "fit": re-space the open milestones between today and a new `finish` date.
      The latest target lands on `finish`; the rest keep their proportions. Overdue
      ones count from their own dates, so a plan that's slipped gets spread out again.
    mode "set": `dates` is a list of {id, target}; used to undo either of the above.

    Open means planned or in progress; done and dropped milestones never move. A
    milestone that's on time never gets pulled into the past, and pulling the plan in
    leaves overdue ones where they are. `today` is the caller's date (see
    _callers_today). With
    `dry_run`, nothing is written: the reply says what would move.
    Returns {"track_id", "moved": [{id, title, from, to}]}.
    """
    today = today or _callers_today(data.get("today"))
    mode = choice(data.get("mode"), RESCHEDULE_MODES, "mode")
    dry_run = bool(data.get("dry_run"))
    with transaction(conn):
        track = _track_row(conn, track_id)
        rows = [dict(r) for r in conn.execute(
            "SELECT * FROM milestones WHERE track_id = ? ORDER BY position, id", (track["id"],))]
        by_id = {r["id"]: r for r in rows}
        plan: dict[int, str] = {}

        if mode == "set":
            dates = data.get("dates")
            if not isinstance(dates, list) or not dates:
                raise Invalid("dates must be a list of {id, target}")
            for item in dates:
                if not isinstance(item, dict):
                    raise Invalid("dates must be a list of {id, target}")
                mid = whole(item.get("id"), "id", 1, 2**62)
                if mid not in by_id:
                    raise Invalid(f"Milestone {mid} isn't in this track")
                plan[mid] = optional_date(item.get("target"))
        else:
            scope = rows
            if data.get("after") not in (None, ""):
                after = whole(data["after"], "after", 1, 2**62)
                if after not in by_id:
                    raise Invalid(f"Milestone {after} isn't in this track")
                scope = rows[[r["id"] for r in rows].index(after) + 1:]
            scope = [r for r in scope if r["status"] in ("planned", "active") and r["target"]]
            if mode == "shift":
                days = whole(data.get("days"), "days", -MAX_SHIFT_DAYS, MAX_SHIFT_DAYS)
                for r in scope:
                    if days < 0 and r["target"] < today.isoformat():
                        continue
                    plan[r["id"]] = (Date.fromisoformat(r["target"]) + timedelta(days=days)).isoformat()
            else:
                finish = Date.fromisoformat(valid_date(data.get("finish")))
                if finish <= today:
                    raise Invalid("Pick a finish date after today")
                dates = [Date.fromisoformat(r["target"]) for r in scope]
                if not dates:
                    raise Invalid("Nothing in this track is open with a target date")
                # The plan runs from today (or its earliest overdue target) to its last
                # target; that span is stretched or squeezed onto today..finish.
                start, last = min(min(dates), today), max(dates)
                span = (last - start).days
                for r, d in zip(scope, dates):
                    offset = _round_half_up((d - start).days * (finish - today).days / span) if span else (finish - today).days
                    plan[r["id"]] = (today + timedelta(days=offset)).isoformat()
            # Pulling the plan in never makes an on-time milestone overdue.
            floor = today.isoformat()
            plan = {mid: (max(d, floor) if by_id[mid]["target"] >= floor else d) for mid, d in plan.items()}

        moved = [{"id": r["id"], "title": r["title"], "from": r["target"], "to": plan[r["id"]]}
                 for r in rows if r["id"] in plan and plan[r["id"]] != r["target"]]
        if moved and not dry_run:
            for m in moved:
                conn.execute("UPDATE milestones SET target = ? WHERE id = ?", (m["to"], m["id"]))
            bump_revision(conn)
    return {"track_id": track["id"], "moved": moved}


def delete_milestone(conn, milestone_id) -> dict:
    """Its sessions stay on the track, unlinked."""
    with transaction(conn):
        _milestone_row(conn, milestone_id)
        conn.execute("DELETE FROM milestones WHERE id = ?", (milestone_id,))
        bump_revision(conn)
    return {"deleted": int(milestone_id)}


# ---------- writes: sessions ----------

def _session_fields(conn, data: dict, before: dict | None) -> dict:
    out = {}
    if before is None or "track_id" in data:
        if data.get("track_id") in (None, ""):
            raise Invalid("track_id is required")
        out["track_id"] = _track_row(conn, whole(data["track_id"], "track_id", 1, 2**62))["id"]
    if before is None or "minutes" in data:
        out["minutes"] = whole(data.get("minutes"), "minutes", 1, MAX_MINUTES)
    if before is None or "date" in data:
        day = valid_date(data.get("date"))
        if Date.fromisoformat(day) > Date.today() + timedelta(days=1):
            raise Invalid("A session can't be in the future")
        out["date"] = day
    if "kind" in data and data["kind"] is not None:
        out["kind"] = choice(data["kind"], SESSION_KINDS, "kind")
    if "note" in data and data["note"] is not None:
        out["note"] = clean(data["note"], 1000)
    if "score" in data:
        out["score"] = None if data["score"] in (None, "") else whole(data["score"], "score", 0, 100)
    if "milestone_id" in data:
        out["milestone_id"] = None if data["milestone_id"] in (None, "") else whole(data["milestone_id"], "milestone_id", 1, 2**62)

    track_id = out.get("track_id", before["track_id"] if before else None)
    milestone_id = out.get("milestone_id", before["milestone_id"] if before else None)
    if "track_id" in out and before and "milestone_id" not in out and before["milestone_id"]:
        # moved to another track: the old milestone can't come along
        if _milestone_row(conn, before["milestone_id"])["track_id"] != track_id:
            out["milestone_id"] = milestone_id = None
    if milestone_id is not None and _milestone_row(conn, milestone_id)["track_id"] != track_id:
        raise Invalid("That milestone belongs to another track")

    kind = out.get("kind", before["kind"] if before else "study")
    score = out.get("score", before["score"] if before else None)
    if kind != "practice" and score is not None:
        if "score" in out:
            raise Invalid("Only a practice test has a score")
        out["score"] = None          # changed away from practice: drop the old score
    return out


def add_session(conn, data: dict, source: str = "app") -> dict:
    with transaction(conn):
        fields = _session_fields(conn, data, None)
        fields["source"] = clean(source, 60) or "app"
        cur = conn.execute(
            f"INSERT INTO sessions ({', '.join(fields)}) VALUES ({', '.join('?' * len(fields))})", tuple(fields.values()))
        bump_revision(conn)
        sid = cur.lastrowid
    return _session_row(conn, sid)


def update_session(conn, session_id, data: dict) -> dict:
    with transaction(conn):
        row = _session_row(conn, session_id)
        fields = _session_fields(conn, data, row)
        if not fields:
            raise Invalid("Nothing to change")
        conn.execute(f"UPDATE sessions SET {', '.join(f'{k} = ?' for k in fields)} WHERE id = ?",
                     (*fields.values(), row["id"]))
        bump_revision(conn)
    return _session_row(conn, session_id)


def delete_session(conn, session_id) -> dict:
    with transaction(conn):
        _session_row(conn, session_id)
        conn.execute("DELETE FROM sessions WHERE id = ?", (session_id,))
        bump_revision(conn)
    return {"deleted": int(session_id)}


# ---------- settings ----------

def _links(value) -> list[dict]:
    if not isinstance(value, list):
        raise Invalid("links must be a list of {label, url}")
    out = []
    for item in value:
        if not isinstance(item, dict):
            raise Invalid("links must be a list of {label, url}")
        label, url = clean(item.get("label"), 40), valid_url(item.get("url"))
        if not url:
            continue
        out.append({"label": label or re.sub(r"^https?://(www\.)?", "", url).split("/")[0], "url": url})
    if len(out) > MAX_LINKS:
        raise Invalid(f"At most {MAX_LINKS} links")
    return out


def set_settings(conn, data: dict) -> dict:
    """Change any of the settings; the rest stay as they are."""
    if not isinstance(data, dict):
        raise Invalid("settings must be a JSON object")
    unknown = set(data) - set(DEFAULT_SETTINGS)
    if unknown:
        raise Invalid(f"Unknown setting: {', '.join(sorted(unknown))}")
    changes = {}
    for k in ("published", "show_hours", "show_scores", "show_heatmap"):
        if k in data:
            changes[k] = bool(flag(data[k], k))
    if "name" in data:
        changes["name"] = clean(data["name"], 80)
    if "headline" in data:
        changes["headline"] = clean(data["headline"], 140)
    if "intro" in data:
        changes["intro"] = clean(data["intro"], 700)
    if "links" in data:
        changes["links"] = _links(data["links"])
    if "goal_minutes" in data:
        changes["goal_minutes"] = whole(data["goal_minutes"], "goal_minutes", 0, 100 * 60)
    with transaction(conn):
        set_meta(conn, SETTINGS_KEY, {**get_settings(conn), **changes})
        bump_revision(conn)
    return get_settings(conn)


# ---------- import / export ----------

def export_data(conn) -> dict:
    return {"tracks": list_tracks(conn), "sessions": list_sessions(conn), "settings": get_settings(conn)}


def import_data(conn, data: dict) -> None:
    """Replace every track, milestone, session and the settings. Runs inside the
    caller's transaction (tracker.import_all), so a bad row rolls back everything.
    Ids are kept, so sessions stay linked to their milestones."""
    if not isinstance(data, dict):
        raise Invalid("learning must be an object")
    conn.execute("DELETE FROM sessions")
    conn.execute("DELETE FROM milestones")
    conn.execute("DELETE FROM tracks")
    for pos, t in enumerate(data.get("tracks") or []):
        f = _track_fields(t, partial=False)
        f.setdefault("color", COLORS[pos % len(COLORS)])
        f["position"] = pos
        if t.get("id") is not None:
            f["id"] = whole(t["id"], "track id", 1, 2**62)
        cur = conn.execute(f"INSERT INTO tracks ({', '.join(f)}) VALUES ({', '.join('?' * len(f))})", tuple(f.values()))
        for mpos, m in enumerate(t.get("milestones") or []):
            mf = _milestone_fields(m, partial=False)
            _settle_done(mf, None)
            mf.update(track_id=cur.lastrowid, position=mpos)
            if m.get("id") is not None:
                mf["id"] = whole(m["id"], "milestone id", 1, 2**62)
            conn.execute(f"INSERT INTO milestones ({', '.join(mf)}) VALUES ({', '.join('?' * len(mf))})", tuple(mf.values()))
    for s in data.get("sessions") or []:
        sf = {
            "track_id": _track_row(conn, whole(s.get("track_id"), "track_id", 1, 2**62))["id"],
            "milestone_id": None if s.get("milestone_id") in (None, "") else whole(s["milestone_id"], "milestone_id", 1, 2**62),
            "date": valid_date(s.get("date")),
            "minutes": whole(s.get("minutes"), "minutes", 1, MAX_MINUTES),
            "kind": choice(s.get("kind") or "study", SESSION_KINDS, "kind"),
            "score": None if s.get("score") in (None, "") else whole(s["score"], "score", 0, 100),
            "note": clean(s.get("note"), 1000),
            "source": clean(s.get("source"), 60) or "import",
        }
        if sf["milestone_id"] is not None and _milestone_row(conn, sf["milestone_id"])["track_id"] != sf["track_id"]:
            raise Invalid("a session's milestone belongs to another track")
        if sf["kind"] != "practice":
            sf["score"] = None
        conn.execute(f"INSERT INTO sessions ({', '.join(sf)}) VALUES ({', '.join('?' * len(sf))})", tuple(sf.values()))
    if isinstance(data.get("settings"), dict):
        stored = {k: v for k, v in data["settings"].items() if k in DEFAULT_SETTINGS}
        set_meta(conn, SETTINGS_KEY, {**DEFAULT_SETTINGS, **stored})


# ---------- the public page ----------

def week_start(day: Date) -> Date:
    return day - timedelta(days=day.weekday())


def streak_weeks(days_with_time: set[str], today: Date) -> int:
    """Weeks in a row (Monday to Sunday) with at least one session, counting back
    from this week. A week that hasn't had a session yet doesn't break the streak."""
    weeks = {week_start(Date.fromisoformat(d)) for d in days_with_time}
    cur = week_start(today)
    if cur not in weeks:
        cur -= timedelta(weeks=1)
    n = 0
    while cur in weeks:
        n += 1
        cur -= timedelta(weeks=1)
    return n


def heat_level(minutes: int) -> int:
    if minutes <= 0:
        return 0
    return 1 if minutes <= 30 else 2 if minutes <= 60 else 3 if minutes <= 120 else 4


def public_view(conn, settings, today: Date | None = None) -> dict:
    """Everything the public page shows, and nothing it doesn't. Built only from
    public tracks and their public, not-dropped milestones."""
    today = today or Date.today()
    s = get_settings(conn)
    tracks = [t for t in list_tracks(conn) if t["public"]]
    ids = {t["id"] for t in tracks}
    sessions = [x for x in list_sessions(conn) if x["track_id"] in ids and x["date"] <= today.isoformat()]
    by_day: dict[str, int] = {}
    for x in sessions:
        by_day[x["date"]] = by_day.get(x["date"], 0) + x["minutes"]
    since30 = (today - timedelta(days=29)).isoformat()

    out_tracks = []
    for t in tracks:
        ms = [m for m in t["milestones"] if m["public"] and m["status"] != "dropped"]
        mine = [x for x in sessions if x["track_id"] == t["id"]]
        shown_ids = {m["id"] for m in ms}
        practice = {}
        if s["show_scores"]:
            for x in mine:
                if x["kind"] == "practice" and x["score"] is not None and x["milestone_id"] in shown_ids:
                    practice.setdefault(x["milestone_id"], []).append({"date": x["date"], "score": x["score"]})
        done = sum(m["status"] == "done" for m in ms)
        upcoming = [m for m in ms if m["status"] != "done"]
        status = ("complete" if ms and done == len(ms)
                  else "active" if done or mine or any(m["status"] == "active" for m in ms) else "planned")
        out_tracks.append({
            "title": t["title"], "summary": t["summary"], "color": t["color"], "status": status,
            "done": done, "total": len(ms),
            "minutes": sum(x["minutes"] for x in mine) if s["show_hours"] else None,
            "next": ({"title": upcoming[0]["title"], "target": upcoming[0]["target"]} if upcoming else None),
            "lastDate": max((x["date"] for x in mine), default=""),
            "milestones": [{
                "title": m["title"], "kind": m["kind"], "status": m["status"], "target": m["target"],
                "done_on": m["done_on"], "url": m["url"], "detail": m["detail"], "pass_mark": m["pass_mark"],
                "practice": practice.get(m["id"], []),
            } for m in ms],
        })

    heat = None
    if s["show_heatmap"]:
        # Up to HEATMAP_WEEKS, but no more than you've been at it (plus a little
        # lead-in), so a new learner's map isn't mostly empty squares.
        first = min((x["date"] for x in sessions), default=today.isoformat())
        weeks_in = (week_start(today) - week_start(Date.fromisoformat(first))).days // 7 + 1
        weeks = max(HEATMAP_MIN_WEEKS, min(HEATMAP_WEEKS, weeks_in + 2))
        start = week_start(today) - timedelta(weeks=weeks - 1)
        heat = {
            "start": start.isoformat(), "end": today.isoformat(), "weeks": weeks,
            "days": [{"date": (start + timedelta(days=i)).isoformat(),
                      "level": heat_level(by_day.get((start + timedelta(days=i)).isoformat(), 0)),
                      "minutes": by_day.get((start + timedelta(days=i)).isoformat(), 0) if s["show_hours"] else None}
                     for i in range((today - start).days + 1)],
            "activeDays": sum(1 for d, mins in by_day.items() if d >= start.isoformat() and mins > 0),
        }

    all_ms = [m for t in out_tracks for m in t["milestones"]]
    dates = [x["date"] for x in sessions] + [m["done_on"] for m in all_ms if m["done_on"]]
    return {
        "name": s["name"] or settings.owner_name,
        "headline": s["headline"], "intro": s["intro"], "links": s["links"],
        "showHours": s["show_hours"], "showScores": s["show_scores"],
        "today": today.isoformat(),
        "updated": max(dates, default=""),
        "stats": {
            "minutes": sum(by_day.values()) if s["show_hours"] else None,
            "minutes30": sum(m for d, m in by_day.items() if d >= since30) if s["show_hours"] else None,
            "streak": streak_weeks({d for d, m in by_day.items() if m > 0}, today),
            "done": sum(m["status"] == "done" for m in all_ms),
            "total": len(all_ms),
            "exams": sum(m["status"] == "done" and m["kind"] == "exam" for m in all_ms),
            "labs": sum(m["status"] == "done" and m["kind"] == "lab" for m in all_ms),
        },
        "heatmap": heat,
        "tracks": out_tracks,
    }
