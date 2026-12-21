"""SQLite storage. One file, WAL mode, schema created on startup."""
import json
import sqlite3
from contextlib import contextmanager
from pathlib import Path

SCHEMA = """
CREATE TABLE IF NOT EXISTS applications (
    id          INTEGER PRIMARY KEY,
    kind        TEXT NOT NULL CHECK (kind IN ('active', 'closed', 'history')),
    found       TEXT NOT NULL DEFAULT '',
    company     TEXT NOT NULL,
    role        TEXT NOT NULL DEFAULT '',
    comp        TEXT NOT NULL DEFAULT '',
    source      TEXT NOT NULL DEFAULT '',
    status      TEXT NOT NULL DEFAULT '',
    next_step   TEXT NOT NULL DEFAULT '',
    lesson      TEXT NOT NULL DEFAULT '',
    folder      TEXT NOT NULL DEFAULT '',
    posting_url TEXT NOT NULL DEFAULT '',
    verdict     TEXT NOT NULL DEFAULT '',
    files       TEXT NOT NULL DEFAULT '[]',
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);
CREATE TABLE IF NOT EXISTS events (
    id             INTEGER PRIMARY KEY,
    application_id INTEGER NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
    date           TEXT NOT NULL,
    text           TEXT NOT NULL,
    kind           TEXT NOT NULL DEFAULT 'timeline' CHECK (kind IN ('timeline', 'note', 'status', 'debrief')),
    source         TEXT NOT NULL DEFAULT 'app',
    created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    -- debriefs only: the round it was about, and 1-5 for how it went
    -- (how confident you feel about moving on). text holds the comment.
    round          TEXT NOT NULL DEFAULT '',
    rating         INTEGER CHECK (rating IS NULL OR rating BETWEEN 1 AND 5)
);
CREATE INDEX IF NOT EXISTS events_app ON events (application_id, date);
-- Learning tracks (app/learning.py): a track holds milestones and study sessions.
CREATE TABLE IF NOT EXISTS tracks (
    id         INTEGER PRIMARY KEY,
    title      TEXT NOT NULL,
    summary    TEXT NOT NULL DEFAULT '',
    color      TEXT NOT NULL DEFAULT 'teal',
    position   INTEGER NOT NULL DEFAULT 0,
    public     INTEGER NOT NULL DEFAULT 0 CHECK (public IN (0, 1)),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);
CREATE TABLE IF NOT EXISTS milestones (
    id         INTEGER PRIMARY KEY,
    track_id   INTEGER NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
    title      TEXT NOT NULL,
    kind       TEXT NOT NULL DEFAULT 'step' CHECK (kind IN ('step', 'course', 'lab', 'exam')),
    status     TEXT NOT NULL DEFAULT 'planned' CHECK (status IN ('planned', 'active', 'done', 'dropped')),
    target     TEXT NOT NULL DEFAULT '',
    done_on    TEXT NOT NULL DEFAULT '',
    url        TEXT NOT NULL DEFAULT '',
    detail     TEXT NOT NULL DEFAULT '',
    pass_mark  INTEGER CHECK (pass_mark IS NULL OR pass_mark BETWEEN 1 AND 100),
    position   INTEGER NOT NULL DEFAULT 0,
    public     INTEGER NOT NULL DEFAULT 1 CHECK (public IN (0, 1)),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);
CREATE INDEX IF NOT EXISTS milestones_track ON milestones (track_id, position);
CREATE TABLE IF NOT EXISTS sessions (
    id           INTEGER PRIMARY KEY,
    track_id     INTEGER NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
    milestone_id INTEGER REFERENCES milestones(id) ON DELETE SET NULL,
    date         TEXT NOT NULL,
    minutes      INTEGER NOT NULL CHECK (minutes BETWEEN 1 AND 960),
    kind         TEXT NOT NULL DEFAULT 'study' CHECK (kind IN ('study', 'practice', 'build')),
    score        INTEGER CHECK (score IS NULL OR score BETWEEN 0 AND 100),
    note         TEXT NOT NULL DEFAULT '',
    source       TEXT NOT NULL DEFAULT 'app',
    created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);
CREATE INDEX IF NOT EXISTS sessions_date ON sessions (date);
CREATE TABLE IF NOT EXISTS meta (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
"""


def connect(path: str, init: bool = False) -> sqlite3.Connection:
    """Open a connection. The app opens one per request (SQLite connections are
    cheap, and sharing one across FastAPI's worker threads lets overlapping
    transactions collide). init=True also creates the schema; do that once at startup."""
    if init:
        Path(path).parent.mkdir(parents=True, exist_ok=True)
    # check_same_thread=False: FastAPI may set up a dependency on one worker thread
    # and run the endpoint on another. Each connection is still used by one request.
    conn = sqlite3.connect(path, check_same_thread=False, isolation_level=None, timeout=10)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    conn.execute("PRAGMA busy_timeout = 10000")
    if init:
        conn.execute("PRAGMA journal_mode = WAL")   # persistent: set once on the file
        conn.executescript(SCHEMA)
        migrate(conn)
    return conn


def migrate(conn: sqlite3.Connection) -> None:
    """Bring an older database file up to SCHEMA. Runs at startup; each step is a no-op once done."""
    sql = conn.execute("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'events'").fetchone()[0]
    if "'debrief'" not in sql:
        # Debriefs (2026-12): a new event kind plus round and rating columns. SQLite
        # can't change a CHECK constraint in place, so copy the table over.
        with transaction(conn):
            conn.execute("ALTER TABLE events RENAME TO events_old")
            conn.execute("DROP INDEX IF EXISTS events_app")
            start = SCHEMA.index("CREATE TABLE IF NOT EXISTS events")
            end = SCHEMA.index("CREATE TABLE IF NOT EXISTS tracks")
            for stmt in SCHEMA[start:end].split(";"):
                if stmt.strip():
                    conn.execute(stmt)
            conn.execute(
                "INSERT INTO events (id, application_id, date, text, kind, source, created_at) "
                "SELECT id, application_id, date, text, kind, source, created_at FROM events_old"
            )
            conn.execute("DROP TABLE events_old")


@contextmanager
def transaction(conn: sqlite3.Connection):
    conn.execute("BEGIN IMMEDIATE")
    try:
        yield conn
        conn.execute("COMMIT")
    except BaseException:
        conn.execute("ROLLBACK")
        raise


def get_meta(conn, key, default=None):
    row = conn.execute("SELECT value FROM meta WHERE key = ?", (key,)).fetchone()
    return json.loads(row["value"]) if row else default


def set_meta(conn, key, value) -> None:
    conn.execute(
        "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        (key, json.dumps(value)),
    )


def bump_revision(conn) -> None:
    """Every write increments a revision; the dashboard polls it to know when to re-render."""
    set_meta(conn, "revision", get_meta(conn, "revision", 0) + 1)
