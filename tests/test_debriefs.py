"""Debriefs: a rating and comment after a screen or interview."""
import sqlite3

from conftest import H, TOKEN, make
from test_api import AUTH, find


def debrief(client, a, **body):
    return client.post(f"/api/applications/{a['id']}/debriefs", json=body, headers=H)


def test_debrief_keeps_stage_and_sets_waiting_step(seeded):
    a = find(seeded, "Atlas Freight")   # Recruiter screen, next step is the screen itself
    r = debrief(seeded, a, rating=4, comment="Good rapport; range is $105-120K", date="2026-12-09")
    assert r.status_code == 201, r.text
    b = r.json()
    ev = b["timeline"][-1]
    assert ev["kind"] == "debrief" and ev["rating"] == 4 and ev["round"] == "Recruiter screen"
    assert ev["text"] == "Good rapport; range is $105-120K" and ev["source"] == "dashboard"
    assert b["status"] == "Recruiter screen" and b["kind"] == "active"
    # Wed 2026-12-09 + 5 business days = Wed 2026-12-16
    assert b["next_step"] == "Waiting to hear back; follow up if no word by 2026-12-16"


def test_business_days_skip_weekends():
    from app.tracker import add_business_days
    assert add_business_days("2026-12-11", 1) == "2026-12-14"   # Fri -> Mon
    assert add_business_days("2026-12-12", 5) == "2026-12-18"   # Sat -> next Fri


def test_debrief_next_step_override_and_keep(seeded):
    a = find(seeded, "Kestrel Credit Union")
    b = debrief(seeded, a, rating=3, next_step="Hiring manager call 2026-12-15").json()
    assert b["next_step"] == "Hiring manager call 2026-12-15"
    b = debrief(seeded, a, rating=5, round="Hiring manager", next_step=None).json()
    assert b["next_step"] == "Hiring manager call 2026-12-15"
    assert b["timeline"][-1]["round"] == "Hiring manager"


def test_debrief_validation(seeded):
    a = find(seeded, "Atlas Freight")
    for bad in (None, 0, 6, 4.5, "four", True):
        r = debrief(seeded, a, rating=bad)
        assert r.status_code == 422, bad
    assert debrief(seeded, a, rating="4").status_code == 201
    closed = find(seeded, "Quillfeather")
    assert debrief(seeded, closed, rating=2).status_code == 422          # no stage to default the round to
    r = debrief(seeded, closed, rating=2, round="Panel")
    assert r.status_code == 201 and r.json()["next_step"] == closed["next"]   # closed: next step untouched


def test_debrief_edit_and_delete(seeded):
    a = find(seeded, "Atlas Freight")
    b = debrief(seeded, a, rating=4).json()
    ev, step = b["timeline"][-1], b["next_step"]
    url = f"/api/applications/{a['id']}/debriefs/{ev['id']}"
    r = seeded.patch(url, json={"comment": "Asked about the Zendesk migration", "rating": 3}, headers=H)
    assert r.status_code == 200, r.text
    e2 = next(t for t in r.json()["timeline"] if t["id"] == ev["id"])
    assert e2["rating"] == 3 and e2["text"] == "Asked about the Zendesk migration" and r.json()["next_step"] == step
    assert seeded.patch(url, json={"rating": 9}, headers=H).status_code == 422
    assert seeded.patch(url, json={}, headers=H).status_code == 422
    # only debriefs through this route
    note = seeded.patch(f"/api/applications/{a['id']}", json={"note": "x"}, headers=H).json()["timeline"][-1]
    assert seeded.patch(f"/api/applications/{a['id']}/debriefs/{note['id']}", json={"rating": 2}, headers=H).status_code == 404
    r = seeded.delete(f"/api/applications/{a['id']}/events/{ev['id']}", headers=H)
    assert r.status_code == 200 and all(t["id"] != ev["id"] for t in r.json()["timeline"])


def test_only_debriefs_carry_rating(seeded):
    a = find(seeded, "Atlas Freight")
    debrief(seeded, a, rating=4)
    tl = find(seeded, "Atlas Freight")["timeline"]
    assert all(("rating" in t) == (t["kind"] == "debrief") for t in tl)


def test_debrief_report(seeded):
    a = find(seeded, "Atlas Freight")
    debrief(seeded, a, rating=4, comment="fine", date="2026-12-08")
    seeded.patch(f"/api/applications/{a['id']}", json={"status": "Rejected", "date": "2026-12-12"}, headers=H)
    rows = [r for r in seeded.get("/api/debriefs", headers=AUTH).json() if r["application_id"] == a["id"]]
    assert rows == [{"id": rows[0]["id"], "application_id": a["id"], "date": "2026-12-08", "round": "Recruiter screen",
                     "rating": 4, "comment": "fine", "source": "dashboard", "company": "Atlas Freight",
                     "role": a["role"], "stage_now": "Rejected"}]


def test_debrief_survives_export_import(seeded):
    a = find(seeded, "Atlas Freight")
    debrief(seeded, a, rating=5, comment="great")
    export = seeded.get("/api/export", headers=AUTH).json()
    assert seeded.post("/api/import", json=export, headers=AUTH).status_code == 200
    ev = find(seeded, "Atlas Freight")["timeline"][-1]
    assert (ev["kind"], ev["rating"], ev["round"], ev["text"]) == ("debrief", 5, "Recruiter screen", "great")


def test_debrief_round_counts_for_flow_path():
    from app.tracker import path_of
    tl = [{"text": "Added as Applied", "kind": "status"}, {"text": "", "kind": "debrief", "round": "Interviewing: panel"}]
    assert path_of({"kind": "active", "stage": "Applied", "timeline": tl})["reached"] == ["Applied", "Interviewing"]


def test_old_database_migrates(tmp_path):
    """A database made before debriefs existed gets the new kind and columns, keeping its events."""
    path = tmp_path / "t.db"
    old = sqlite3.connect(path)
    old.executescript("""
        CREATE TABLE applications (id INTEGER PRIMARY KEY, kind TEXT NOT NULL, found TEXT NOT NULL DEFAULT '',
            company TEXT NOT NULL, role TEXT NOT NULL DEFAULT '', comp TEXT NOT NULL DEFAULT '',
            source TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT '', next_step TEXT NOT NULL DEFAULT '',
            lesson TEXT NOT NULL DEFAULT '', folder TEXT NOT NULL DEFAULT '', posting_url TEXT NOT NULL DEFAULT '',
            verdict TEXT NOT NULL DEFAULT '', files TEXT NOT NULL DEFAULT '[]',
            created_at TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL DEFAULT '');
        CREATE TABLE events (id INTEGER PRIMARY KEY, application_id INTEGER NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
            date TEXT NOT NULL, text TEXT NOT NULL,
            kind TEXT NOT NULL DEFAULT 'timeline' CHECK (kind IN ('timeline', 'note', 'status')),
            source TEXT NOT NULL DEFAULT 'app', created_at TEXT NOT NULL DEFAULT '');
        CREATE INDEX events_app ON events (application_id, date);
        INSERT INTO applications (id, kind, company, status, next_step) VALUES (7, 'active', 'Old Co', 'Recruiter screen', 'Screen 2026-12-08');
        INSERT INTO events (id, application_id, date, text, kind) VALUES (41, 7, '2026-12-01', 'Status: Applied → Recruiter screen', 'status');
    """)
    old.commit(); old.close()
    client = make(tmp_path)          # startup runs the migration on t.db
    a = client.get("/api/applications/7").json()
    assert a["timeline"] == [{"id": 41, "date": "2026-12-01", "text": "Status: Applied → Recruiter screen", "kind": "status", "source": "app"}]
    r = client.post("/api/applications/7/debriefs", json={"rating": 4}, headers={"Authorization": f"Bearer {TOKEN}"})
    assert r.status_code == 201 and r.json()["timeline"][-1]["id"] == 42
    make(tmp_path)                   # second start: nothing to do, nothing lost
    assert len(client.get("/api/applications/7").json()["timeline"]) == 2
