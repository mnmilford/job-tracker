"""HTTP layer. Run: uvicorn app.main:app --host 127.0.0.1 --port 8300 --no-proxy-headers"""
import hmac
import json
import os
import sqlite3
import tempfile
from pathlib import Path

from fastapi import Body, Depends, FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles

from . import docs, learning, learning_page, tracker
from .config import Settings
from .db import connect

STATIC = Path(__file__).parent / "static"


class RevalidatedStatic(StaticFiles):
    """Static files that browsers re-check on every load (cheap: the ETag turns
    it into a 304). The front end is many ES modules at fixed URLs, so without
    this a browser could pair a fresh index.html with a stale cached module after
    a deploy. The vendored PDF.js never changes and can be cached for a day."""

    async def get_response(self, path, scope):
        response = await super().get_response(path, scope)
        if response.status_code in (200, 304):
            response.headers["Cache-Control"] = "public, max-age=86400" if path.startswith("vendor/") else "no-cache"
        return response
DEMO_SEED = Path(__file__).parent.parent / "demo" / "seed.json"


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or Settings()
    settings.check()
    if settings.demo_mode:
        # Fresh copy of the fake data on every start; visitors can click around freely.
        settings.db_path = os.path.join(tempfile.mkdtemp(prefix="job-tracker-demo-"), "demo.db")
    setup = connect(settings.db_path, init=True)
    if settings.demo_mode and DEMO_SEED.exists():
        tracker.import_all(setup, json.loads(DEMO_SEED.read_text()))
    setup.close()

    app = FastAPI(title="Job Tracker", docs_url=None, redoc_url=None, openapi_url="/api/openapi.json")
    app.state.settings = settings

    def db():
        """One connection per request: overlapping requests run on different
        threads, and SQLite (WAL + busy timeout) serializes their writes safely."""
        conn = connect(settings.db_path)
        try:
            yield conn
        finally:
            conn.close()

    # ---- auth ----
    def caller(request: Request) -> str:
        """Who is calling: a token name, 'browser' (passed the proxy login), or 'demo'."""
        header = request.headers.get("authorization", "")
        if header.lower().startswith("bearer "):
            token = header[7:].strip()
            for known, name in settings.api_tokens.items():
                if hmac.compare_digest(token, known):
                    return name
            raise HTTPException(401, "Invalid API token")
        if settings.demo_mode:
            return "demo"
        # No token: only requests that went through the proxy's login carry the
        # secret it injects. Other local processes and direct hits on the port don't.
        sent = request.headers.get("x-proxy-secret", "").strip()
        if sent and hmac.compare_digest(sent, settings.proxy_secret):
            return "browser"
        raise HTTPException(401, "Sign in through the site, or send an API token")

    def writer(request: Request, who: str = Depends(caller)) -> str:
        """Writes from a browser must be same-origin fetches. A cross-site form or
        image can't set this header, and a cross-site fetch that sets it needs a
        CORS preflight we never answer, so the proxy's login can't be ridden (CSRF)."""
        if who in ("browser", "demo") and request.headers.get("x-requested-with") != "job-tracker":
            raise HTTPException(403, "Missing X-Requested-With: job-tracker")
        return who

    def signed_in(request: Request) -> bool:
        """caller() without the 401: for the public pages, which answer everyone
        but show a preview of an unpublished page only to you."""
        try:
            caller(request)
            return True
        except HTTPException:
            return False

    def source_of(who: str) -> str:
        return "dashboard" if who in ("browser", "demo") else who

    @app.exception_handler(docs.DocsError)
    async def _docs(_, exc):
        return JSONResponse({"detail": exc.detail}, status_code=exc.status)

    @app.exception_handler(tracker.NotFound)
    async def _nf(_, exc):
        return JSONResponse({"detail": str(exc)}, status_code=404)

    @app.exception_handler(tracker.Invalid)
    async def _inv(_, exc):
        return JSONResponse({"detail": str(exc)}, status_code=422)

    # ---- pages ----
    @app.get("/healthz")
    def healthz(conn: sqlite3.Connection = Depends(db)):
        conn.execute("SELECT 1")
        return {"ok": True}

    @app.get("/", include_in_schema=False)
    def index(_: str = Depends(caller)):
        return FileResponse(STATIC / "index.html", headers={"Cache-Control": "no-cache"})

    app.mount("/static", RevalidatedStatic(directory=STATIC), name="static")

    # ---- reads ----
    @app.get("/api/dashboard")
    def get_dashboard(_: str = Depends(caller), conn=Depends(db)):
        return tracker.dashboard(conn, settings)

    @app.get("/api/applications")
    def list_apps(kind: str | None = None, _: str = Depends(caller), conn=Depends(db)):
        return tracker.list_applications(conn, kind)

    @app.get("/api/applications/{app_id}")
    def get_app(app_id: int, _: str = Depends(caller), conn=Depends(db)):
        return tracker.get_application(conn, app_id)

    @app.get("/api/applications/{app_id}/files/{name}")
    def get_file(app_id: int, name: str, download: int = 0, _: str = Depends(caller), conn=Depends(db)):
        """A PDF or .docx from the application's folder, read live from the documents repo."""
        path, ctype = docs.resolve(tracker.get_application(conn, app_id), name)
        data = docs.fetch(settings, path)
        disposition = "inline" if ctype == "application/pdf" and not download else "attachment"
        return Response(data, media_type=ctype, headers={
            "Content-Disposition": f'{disposition}; filename="{name}"',
            "Cache-Control": "private, no-store",
            "X-Content-Type-Options": "nosniff",
        })

    @app.get("/api/debriefs")
    def debriefs(_: str = Depends(caller), conn=Depends(db)):
        """Every debrief as a flat row, for reporting."""
        return tracker.list_debriefs(conn)

    @app.get("/api/export")
    def export(_: str = Depends(caller), conn=Depends(db)):
        return tracker.export_all(conn)

    # ---- public: the learning page ----
    # The only routes that answer without a login or a token. They return what
    # learning.public_view() builds (public tracks and milestones, totals, no notes)
    # and only once the page is published; until then they 404 for everyone but you
    # (?preview=1). deploy/Caddyfile.example serves just these on a separate host.
    PUBLIC_HEADERS = {"Cache-Control": "public, max-age=60", "X-Content-Type-Options": "nosniff",
                      "Referrer-Policy": "strict-origin-when-cross-origin"}

    # HEAD too: some link checkers and preview bots ask with HEAD before (or instead of) GET.
    @app.api_route("/learning", methods=["GET", "HEAD"], include_in_schema=False)
    def public_page(request: Request, preview: int = 0, conn=Depends(db)):
        published = learning.get_settings(conn)["published"]
        previewing = bool(preview) and signed_in(request)
        if not published and not previewing:
            return HTMLResponse(learning_page.not_found(), status_code=404, headers={"Cache-Control": "no-store"})
        html = learning_page.render(learning.public_view(conn, settings), preview=previewing, published=published,
                                    url=settings.public_learning_url)
        headers = {**PUBLIC_HEADERS, "Content-Security-Policy": learning_page.CSP}
        if previewing:
            headers["Cache-Control"] = "private, no-store"
        return HTMLResponse(html, headers=headers)

    @app.api_route("/api/public/learning", methods=["GET", "HEAD"])
    def public_learning(conn=Depends(db)):
        if not learning.get_settings(conn)["published"]:
            raise HTTPException(404, "Not published")
        return JSONResponse(learning.public_view(conn, settings), headers=PUBLIC_HEADERS)

    # ---- writes ----
    @app.post("/api/applications", status_code=201)
    def create(data: dict = Body(...), who: str = Depends(writer), conn=Depends(db)):
        return tracker.create_application(conn, data, source_of(who))

    @app.patch("/api/applications/{app_id}")
    def update(app_id: int, data: dict = Body(...), who: str = Depends(writer), conn=Depends(db)):
        return tracker.update_application(conn, app_id, data, source_of(who))

    @app.post("/api/applications/{app_id}/events", status_code=201)
    def add_event(app_id: int, data: dict = Body(...), who: str = Depends(writer), conn=Depends(db)):
        return tracker.add_event(conn, app_id, data.get("text"), data.get("date"), data.get("kind") or "timeline", source_of(who))

    @app.delete("/api/applications/{app_id}/events/{event_id}")
    def delete_note(app_id: int, event_id: int, _: str = Depends(writer), conn=Depends(db)):
        return tracker.delete_event(conn, app_id, event_id)

    @app.post("/api/applications/{app_id}/debriefs", status_code=201)
    def add_debrief(app_id: int, data: dict = Body(...), who: str = Depends(writer), conn=Depends(db)):
        return tracker.add_debrief(conn, app_id, data, source_of(who))

    @app.patch("/api/applications/{app_id}/debriefs/{event_id}")
    def update_debrief(app_id: int, event_id: int, data: dict = Body(...), _: str = Depends(writer), conn=Depends(db)):
        return tracker.update_debrief(conn, app_id, event_id, data)

    # ---- learning tracks ----
    @app.get("/api/learning")
    def get_learning(_: str = Depends(caller), conn=Depends(db)):
        return learning.payload(conn, settings)

    @app.post("/api/learning/tracks", status_code=201)
    def create_track(data: dict = Body(...), _: str = Depends(writer), conn=Depends(db)):
        return learning.create_track(conn, data)

    @app.patch("/api/learning/tracks/{track_id}")
    def update_track(track_id: int, data: dict = Body(...), _: str = Depends(writer), conn=Depends(db)):
        return learning.update_track(conn, track_id, data)

    @app.delete("/api/learning/tracks/{track_id}")
    def delete_track(track_id: int, _: str = Depends(writer), conn=Depends(db)):
        return learning.delete_track(conn, track_id)

    @app.post("/api/learning/tracks/{track_id}/milestones", status_code=201)
    def create_milestone(track_id: int, data: dict = Body(...), _: str = Depends(writer), conn=Depends(db)):
        return learning.create_milestone(conn, track_id, data)

    @app.post("/api/learning/tracks/{track_id}/reschedule")
    def reschedule_track(track_id: int, data: dict = Body(...), _: str = Depends(writer), conn=Depends(db)):
        return learning.reschedule_track(conn, track_id, data)

    @app.patch("/api/learning/milestones/{milestone_id}")
    def update_milestone(milestone_id: int, data: dict = Body(...), _: str = Depends(writer), conn=Depends(db)):
        return learning.update_milestone(conn, milestone_id, data)

    @app.delete("/api/learning/milestones/{milestone_id}")
    def delete_milestone(milestone_id: int, _: str = Depends(writer), conn=Depends(db)):
        return learning.delete_milestone(conn, milestone_id)

    @app.post("/api/learning/sessions", status_code=201)
    def add_session(data: dict = Body(...), who: str = Depends(writer), conn=Depends(db)):
        return learning.add_session(conn, data, source_of(who))

    @app.patch("/api/learning/sessions/{session_id}")
    def update_session(session_id: int, data: dict = Body(...), _: str = Depends(writer), conn=Depends(db)):
        return learning.update_session(conn, session_id, data)

    @app.delete("/api/learning/sessions/{session_id}")
    def delete_session(session_id: int, _: str = Depends(writer), conn=Depends(db)):
        return learning.delete_session(conn, session_id)

    @app.patch("/api/learning/settings")
    def learning_settings(data: dict = Body(...), _: str = Depends(writer), conn=Depends(db)):
        return learning.set_settings(conn, data)

    @app.put("/api/inbox")
    def put_inbox(data: dict = Body(...), _: str = Depends(writer), conn=Depends(db)):
        return tracker.set_inbox(conn, data.get("checked"), data.get("review"))

    @app.get("/api/prefs")
    def get_prefs(_: str = Depends(caller), conn=Depends(db)):
        return tracker.get_prefs(conn)

    @app.put("/api/prefs/{slot}")
    def put_prefs(slot: str, data: dict = Body(...), _: str = Depends(writer), conn=Depends(db)):
        return tracker.set_prefs(conn, slot, data.get("prefs"))

    @app.post("/api/import")
    def do_import(data: dict = Body(...), who: str = Depends(writer), conn=Depends(db)):
        if who in ("browser", "demo"):
            raise HTTPException(403, "Import replaces everything; only an API token can do it")
        return tracker.import_all(conn, data)

    return app


app = create_app() if os.environ.get("JOB_TRACKER_NO_AUTOAPP") != "1" else None
