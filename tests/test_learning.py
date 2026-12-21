"""Learning tracks: the rules, the API, and above all what the public page may show."""
from datetime import date, timedelta

import pytest
from fastapi.testclient import TestClient

from app import learning
from tests.conftest import TOKEN, H

BEARER = {"Authorization": f"Bearer {TOKEN}"}
TODAY = date.today().isoformat()


def ago(n: int) -> str:
    return (date.today() - timedelta(days=n)).isoformat()


@pytest.fixture
def anon(client):
    """A visitor: no login, no token."""
    return TestClient(client.app)


def track(client, **kw) -> dict:
    r = client.post("/api/learning/tracks", json={"title": "Salesforce Admin", **kw}, headers=H)
    assert r.status_code == 201, r.text
    return r.json()


def milestone(client, track_id, **kw) -> dict:
    r = client.post(f"/api/learning/tracks/{track_id}/milestones", json={"title": "Step", **kw}, headers=H)
    assert r.status_code == 201, r.text
    return r.json()


def session(client, track_id, **kw) -> dict:
    r = client.post("/api/learning/sessions", json={"track_id": track_id, "minutes": 60, **kw}, headers=H)
    assert r.status_code == 201, r.text
    return r.json()


def publish(client, **kw):
    r = client.patch("/api/learning/settings", json={"published": True, **kw}, headers=H)
    assert r.status_code == 200, r.text


# ---------- rules ----------

def test_tracks_get_colors_in_turn_and_can_be_reordered(client):
    a, b, c = track(client, title="A"), track(client, title="B"), track(client, title="C")
    assert [a["color"], b["color"], c["color"]] == list(learning.COLORS[:3])
    assert a["public"] is False   # private until you say otherwise
    client.patch(f"/api/learning/tracks/{c['id']}", json={"move": -1}, headers=H)
    titles = [t["title"] for t in client.get("/api/learning").json()["tracks"]]
    assert titles == ["A", "C", "B"]


def test_track_needs_a_title_and_a_known_color(client):
    assert client.post("/api/learning/tracks", json={"title": " "}, headers=H).status_code == 422
    assert client.post("/api/learning/tracks", json={"title": "X", "color": "plaid"}, headers=H).status_code == 422


def test_done_milestones_get_a_date_and_lose_it_when_reopened(client):
    t = track(client)
    m = milestone(client, t["id"], title="Exam", kind="exam", pass_mark=68)
    assert m["status"] == "planned" and m["done_on"] == "" and m["public"] is True
    m = client.patch(f"/api/learning/milestones/{m['id']}", json={"status": "done"}, headers=H).json()
    assert m["done_on"] == TODAY
    m = client.patch(f"/api/learning/milestones/{m['id']}", json={"done_on": ago(3)}, headers=H).json()
    assert m["done_on"] == ago(3)
    m = client.patch(f"/api/learning/milestones/{m['id']}", json={"title": "Exam passed"}, headers=H).json()
    assert m["done_on"] == ago(3)   # an unrelated edit keeps the date
    m = client.patch(f"/api/learning/milestones/{m['id']}", json={"status": "active"}, headers=H).json()
    assert m["done_on"] == ""


@pytest.mark.parametrize("url", ["javascript:alert(1)", "data:text/html,hi", "/relative", "ftp://x.y", "https://"])
def test_links_must_be_http(client, url):
    t = track(client)
    r = client.post(f"/api/learning/tracks/{t['id']}/milestones", json={"title": "X", "url": url}, headers=H)
    assert r.status_code == 422
    r = client.patch("/api/learning/settings", json={"links": [{"label": "x", "url": url}]}, headers=H)
    assert r.status_code == 422


def test_sessions_validate_minutes_dates_scores_and_milestones(client):
    a, b = track(client, title="A"), track(client, title="B")
    mb = milestone(client, b["id"])
    post = lambda body: client.post("/api/learning/sessions", json=body, headers=H)
    assert post({"track_id": a["id"], "minutes": 0}).status_code == 422
    assert post({"track_id": a["id"], "minutes": 961}).status_code == 422
    assert post({"track_id": a["id"], "minutes": 30, "date": ago(-5)}).status_code == 422   # future
    assert post({"track_id": a["id"], "minutes": 30, "milestone_id": mb["id"]}).status_code == 422  # other track
    assert post({"track_id": a["id"], "minutes": 30, "score": 80}).status_code == 422       # study has no score
    assert post({"track_id": 999, "minutes": 30}).status_code == 404
    s = session(client, a["id"], kind="practice", score=72)
    assert s["date"] == TODAY and s["score"] == 72 and s["source"] == "dashboard"
    s = client.patch(f"/api/learning/sessions/{s['id']}", json={"kind": "study"}, headers=H).json()
    assert s["score"] is None   # no longer a practice test: the score goes


def test_moving_a_session_to_another_track_drops_its_milestone(client):
    a, b = track(client, title="A"), track(client, title="B")
    ma = milestone(client, a["id"])
    s = session(client, a["id"], milestone_id=ma["id"])
    s = client.patch(f"/api/learning/sessions/{s['id']}", json={"track_id": b["id"]}, headers=H).json()
    assert s["track_id"] == b["id"] and s["milestone_id"] is None


def test_deleting_a_track_takes_its_milestones_and_sessions(client):
    t = track(client)
    milestone(client, t["id"])
    session(client, t["id"])
    assert client.delete(f"/api/learning/tracks/{t['id']}", headers=H).status_code == 200
    data = client.get("/api/learning").json()
    assert data["tracks"] == [] and data["sessions"] == []


def test_agents_log_sessions_under_their_own_name(client):
    t = track(client)
    r = client.post("/api/learning/sessions", json={"track_id": t["id"], "minutes": 45}, headers=BEARER)
    assert r.status_code == 201 and r.json()["source"] == "claude"


def test_writes_bump_the_dashboard_version(client):
    v = client.get("/api/dashboard").json()["version"]
    track(client)
    d = client.get("/api/dashboard").json()
    assert d["version"] != v and d["learning"]["tracks"][0]["title"] == "Salesforce Admin"


def test_settings_merge_and_reject_unknown_keys(client):
    r = client.patch("/api/learning/settings", json={"headline": "Hi", "goal_minutes": 600}, headers=H).json()
    assert r["headline"] == "Hi" and r["goal_minutes"] == 600 and r["published"] is False
    assert client.patch("/api/learning/settings", json={"bogus": 1}, headers=H).status_code == 422
    assert client.patch("/api/learning/settings", json={"published": "yes"}, headers=H).status_code == 422


def test_streak_counts_whole_weeks_back_from_this_one():
    monday = date(2026, 12, 21)
    days = {"2026-12-15", "2026-12-08", "2026-12-01", "2026-11-17"}
    assert learning.streak_weeks(days, monday) == 3           # this week empty: doesn't break it
    assert learning.streak_weeks(days | {"2026-12-21"}, monday) == 4
    assert learning.streak_weeks(set(), monday) == 0


# ---------- security ----------

def test_learning_api_needs_a_login(anon):
    assert anon.get("/api/learning").status_code == 401
    assert anon.post("/api/learning/tracks", json={"title": "x"}, headers=H).status_code == 401


def test_browser_writes_need_the_csrf_header(client):
    assert client.post("/api/learning/tracks", json={"title": "x"}).status_code == 403
    assert client.patch("/api/learning/settings", json={"published": True}).status_code == 403


def test_unpublished_page_is_a_404_for_visitors_and_a_preview_for_you(client, anon):
    t = track(client, public=True)
    milestone(client, t["id"], title="Visible step")
    assert anon.get("/learning").status_code == 404
    assert anon.get("/learning?preview=1").status_code == 404
    assert anon.get("/api/public/learning").status_code == 404
    r = client.get("/learning?preview=1")
    assert r.status_code == 200 and "Preview only" in r.text and "Visible step" in r.text
    assert "noindex" in r.text and r.headers["cache-control"] == "private, no-store"


def test_public_page_shows_only_what_is_public(client, anon):
    pub = track(client, title="Public track", public=True, summary="Out loud")
    hidden = track(client, title="Secret track")
    shown = milestone(client, pub["id"], title="Shown step", url="https://example.com/proof")
    milestone(client, pub["id"], title="Hidden step", public=False)
    milestone(client, pub["id"], title="Dropped step", status="dropped")
    milestone(client, hidden["id"], title="Secret step")
    session(client, pub["id"], minutes=90, note="private note about my day", date=ago(1))
    session(client, hidden["id"], minutes=300, note="secret session")
    publish(client, headline="Learning out loud", links=[{"label": "GitHub", "url": "https://github.com/x"}])

    r = anon.get("/learning")
    assert r.status_code == 200
    html = r.text
    for text in ("Learning out loud", "Public track", "Out loud", "Shown step", "https://example.com/proof", "GitHub"):
        assert text in html, text
    for text in ("Secret track", "Secret step", "Hidden step", "Dropped step", "private note", "secret session"):
        assert text not in html, text
    assert "<script" not in html and "style=" not in html   # works under the CSP below
    assert "default-src 'none'" in r.headers["content-security-policy"]

    j = anon.get("/api/public/learning").json()
    blob = str(j)
    assert "secret" not in blob.lower() and "private note" not in blob and "'id'" not in blob
    assert j["stats"]["minutes"] == 90                      # the hidden track's 300 minutes don't count
    assert [t["title"] for t in j["tracks"]] == ["Public track"]
    assert [m["title"] for m in j["tracks"][0]["milestones"]] == ["Shown step"]
    assert shown["title"] == "Shown step"


def test_public_page_answers_head_like_get(client, anon):
    track(client, public=True)
    assert anon.head("/learning").status_code == 404            # unpublished: same answer as GET
    assert anon.head("/api/public/learning").status_code == 404
    publish(client)
    r = anon.head("/learning")
    assert r.status_code == 200 and r.content == b""
    assert r.headers["content-type"].startswith("text/html")
    assert "default-src 'none'" in r.headers["content-security-policy"]
    assert anon.head("/api/public/learning").status_code == 200


def test_public_page_escapes_everything(client, anon):
    t = track(client, title="<script>alert(1)</script>", public=True)
    milestone(client, t["id"], title="<img src=x onerror=alert(1)>")
    publish(client, intro='"><b>bold</b>')
    html = anon.get("/learning").text
    assert "<script>alert" not in html and "<img src=x" not in html and "<b>bold</b>" not in html
    assert "&lt;script&gt;" in html


def test_hiding_hours_and_scores(client, anon):
    t = track(client, public=True)
    m = milestone(client, t["id"], title="Exam", kind="exam", pass_mark=70)
    session(client, t["id"], kind="practice", score=81, milestone_id=m["id"], minutes=95)
    publish(client)
    j = anon.get("/api/public/learning").json()
    assert j["stats"]["minutes"] == 95 and j["tracks"][0]["milestones"][0]["practice"][0]["score"] == 81
    publish(client, show_hours=False, show_scores=False, show_heatmap=False)
    j = anon.get("/api/public/learning").json()
    assert j["stats"]["minutes"] is None and j["tracks"][0]["minutes"] is None
    assert j["tracks"][0]["milestones"][0]["practice"] == [] and j["heatmap"] is None
    assert "95" not in anon.get("/learning").text


def test_rest_of_the_app_stays_closed(anon):
    for path in ("/", "/api/dashboard", "/api/export", "/api/learning"):
        assert anon.get(path).status_code == 401, path


# ---------- import / export ----------

def test_export_import_round_trip_keeps_learning(client):
    t = track(client, public=True)
    m = milestone(client, t["id"], title="Exam", kind="exam", status="done", done_on=ago(2))
    session(client, t["id"], kind="practice", score=88, milestone_id=m["id"])
    client.patch("/api/learning/settings", json={"headline": "Kept"}, headers=H)
    dump = client.get("/api/export").json()
    client.delete(f"/api/learning/tracks/{t['id']}", headers=H)
    assert client.post("/api/import", json=dump, headers=BEARER).status_code == 200
    data = client.get("/api/learning").json()
    assert data["tracks"][0]["milestones"][0]["done_on"] == ago(2)
    assert data["sessions"][0]["milestone_id"] == data["tracks"][0]["milestones"][0]["id"]
    assert data["settings"]["headline"] == "Kept"


def test_import_without_learning_leaves_it_alone(client):
    track(client)
    assert client.post("/api/import", json={"applications": []}, headers=BEARER).status_code == 200
    assert len(client.get("/api/learning").json()["tracks"]) == 1


def test_bad_learning_import_changes_nothing(client):
    track(client, title="Before")
    bad = {"applications": [], "learning": {"tracks": [{"title": "X", "milestones": [{"title": "M", "url": "javascript:x"}]}]}}
    assert client.post("/api/import", json=bad, headers=BEARER).status_code == 422
    assert [t["title"] for t in client.get("/api/learning").json()["tracks"]] == ["Before"]


# ---------- reschedule ----------

def ahead(n: int) -> str:
    return (date.today() + timedelta(days=n)).isoformat()


def targets(client, track_id) -> list:
    t = next(x for x in client.get("/api/learning", headers=H).json()["tracks"] if x["id"] == track_id)
    return [m["target"] for m in t["milestones"]]


def plan(client):
    """Done, then four open milestones a week apart, then a dropped one."""
    t = track(client)
    ms = [milestone(client, t["id"], title="Done", status="done", target=ago(3))]
    ms += [milestone(client, t["id"], title=f"Week {i}", target=ahead(7 * i)) for i in range(1, 5)]
    ms.append(milestone(client, t["id"], title="Dropped", status="dropped", target=ahead(40)))
    return t, ms


def resched(client, track_id, **body):
    return client.post(f"/api/learning/tracks/{track_id}/reschedule", json=body, headers=H)


def test_shift_moves_open_milestones_only(client):
    t, ms = plan(client)
    r = resched(client, t["id"], mode="shift", days=-3)
    assert r.status_code == 200, r.text
    assert [m["title"] for m in r.json()["moved"]] == ["Week 1", "Week 2", "Week 3", "Week 4"]
    assert targets(client, t["id"]) == [ago(3), ahead(4), ahead(11), ahead(18), ahead(25), ahead(40)]


def test_shift_after_a_milestone_moves_only_the_rest(client):
    t, ms = plan(client)
    resched(client, t["id"], mode="shift", days=-4, after=ms[2]["id"])
    assert targets(client, t["id"]) == [ago(3), ahead(7), ahead(14), ahead(17), ahead(24), ahead(40)]


def test_pulling_in_never_lands_before_today(client):
    t, ms = plan(client)
    resched(client, t["id"], mode="shift", days=-10)
    assert targets(client, t["id"])[1:5] == [TODAY, ahead(4), ahead(11), ahead(18)]


def test_fit_respaces_to_the_new_finish(client):
    t, ms = plan(client)
    r = resched(client, t["id"], mode="fit", finish=ahead(14))
    assert r.status_code == 200, r.text
    # 7, 14, 21, 28 days out squeezed to end at 14: x0.5
    assert targets(client, t["id"]) == [ago(3), ahead(4), ahead(7), ahead(11), ahead(14), ahead(40)]


def test_fit_can_stretch_and_keeps_order(client):
    t, ms = plan(client)
    resched(client, t["id"], mode="fit", finish=ahead(42))
    got = targets(client, t["id"])[1:5]
    assert got == [ahead(11), ahead(21), ahead(32), ahead(42)] and got == sorted(got)


def test_dry_run_writes_nothing(client):
    t, ms = plan(client)
    before = targets(client, t["id"])
    r = resched(client, t["id"], mode="fit", finish=ahead(10), dry_run=True)
    assert len(r.json()["moved"]) == 4
    assert targets(client, t["id"]) == before


def test_set_undoes_a_reschedule(client):
    t, ms = plan(client)
    before = targets(client, t["id"])
    moved = resched(client, t["id"], mode="shift", days=-10).json()["moved"]
    r = resched(client, t["id"], mode="set", dates=[{"id": m["id"], "target": m["from"]} for m in moved])
    assert r.status_code == 200, r.text
    assert targets(client, t["id"]) == before


def test_reschedule_rejects_bad_input(client):
    t, ms = plan(client)
    other = track(client, title="Other")
    stray = milestone(client, other["id"], target=ahead(5))
    for body in ({"mode": "warp"}, {"mode": "shift", "days": 400}, {"mode": "shift", "days": 1.5},
                 {"mode": "fit", "finish": TODAY}, {"mode": "fit", "finish": "soon"},
                 {"mode": "shift", "days": 2, "after": stray["id"]},
                 {"mode": "set", "dates": [{"id": stray["id"], "target": TODAY}]}, {"mode": "set", "dates": []}):
        assert resched(client, t["id"], **body).status_code == 422, body
    empty = track(client, title="Empty")
    milestone(client, empty["id"], title="No date")
    assert resched(client, empty["id"], mode="fit", finish=ahead(5)).status_code == 422
    assert resched(client, 9999, mode="shift", days=1).status_code == 404


def test_reschedule_needs_a_writer(client, anon):
    t, ms = plan(client)
    assert anon.post(f"/api/learning/tracks/{t['id']}/reschedule", json={"mode": "shift", "days": 1}).status_code == 401


def test_fit_spreads_out_a_plan_that_has_slipped(client):
    t = track(client)
    ms = [milestone(client, t["id"], title=f"Late {i}", target=ago(n)) for i, n in enumerate((20, 10, 2))]
    r = resched(client, t["id"], mode="fit", finish=ahead(18))
    assert r.status_code == 200, r.text
    # 20, 10 and 2 days ago span 18 days; mapped onto today..18 days out
    assert targets(client, t["id"]) == [TODAY, ahead(10), ahead(18)]


def test_fit_with_one_milestone_lands_on_the_finish(client):
    t = track(client)
    milestone(client, t["id"], title="Exam", target=ahead(30))
    resched(client, t["id"], mode="fit", finish=ahead(12))
    assert targets(client, t["id"]) == [ahead(12)]


def test_pulling_in_leaves_overdue_milestones_alone(client):
    t = track(client)
    milestone(client, t["id"], title="Overdue", target=ago(5))
    milestone(client, t["id"], title="Soon", target=ahead(2))
    resched(client, t["id"], mode="shift", days=-3)
    assert targets(client, t["id"]) == [ago(5), TODAY]
    resched(client, t["id"], mode="shift", days=4)
    assert targets(client, t["id"]) == [ahead(-1), ahead(4)]


def test_reschedule_uses_the_callers_today_within_a_day(client):
    t = track(client)
    milestone(client, t["id"], title="Soon", target=ahead(3))
    resched(client, t["id"], mode="shift", days=-10, today=ago(1))
    assert targets(client, t["id"]) == [ago(1)]
    resched(client, t["id"], mode="shift", days=2, today=ahead(20))   # too far off: server's date
    assert targets(client, t["id"]) == [ahead(1)]
