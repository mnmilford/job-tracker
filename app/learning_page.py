"""The public learning page: server-rendered HTML from learning.public_view().

No JavaScript, no inline styles and nothing from other sites, so it loads fast,
reads the same in LinkedIn's in-app browser, prints cleanly, and can run under a
strict Content-Security-Policy (CSP below). Styles: static/tokens.css and
static/css/public.css. Everything that comes from the database is escaped here.
"""
from datetime import date as Date
from html import escape

CSP = ("default-src 'none'; style-src 'self'; img-src 'self' data:; base-uri 'none'; "
       "form-action 'none'; frame-ancestors 'none'")
FAVICON = ("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' "
           "height='32' rx='7' fill='%233A7D7B'/%3E%3Cpath d='M9 21.5 14 16l3.5 3.5L23 12' fill='none' stroke='%23fff' "
           "stroke-width='2.6' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E")
KIND = {"exam": "Exam", "lab": "Lab", "course": "Course", "step": ""}
PROOF = {"exam": "Verify credential", "lab": "See the work", "course": "Course page", "step": "Link"}
TRACK_STATUS = {"active": "In progress", "complete": "Complete", "planned": "Up next"}
REPO = "https://github.com/mnmilford/job-tracker"


def e(value) -> str:
    return escape(str(value if value is not None else ""), quote=True)


def day(iso: str, today: str, with_weekday: bool = False) -> str:
    if not iso:
        return ""
    d, t = Date.fromisoformat(iso), Date.fromisoformat(today)
    text = f"{d:%b} {d.day}" + ("" if d.year == t.year else f", {d.year}")
    return f"{d:%a}, {text}" if with_weekday else text


def duration(minutes: int) -> str:
    if minutes < 60:
        return f"{minutes} min"
    h, m = divmod(minutes, 60)
    return f"{h} h" if not m else f"{h} h {m} min"


def hours(minutes: int) -> str:
    """Rounded hours for headline numbers: 0.5 under 10 hours, whole hours above."""
    h = minutes / 60
    if h < 10:
        return f"{round(h * 2) / 2:g}"
    return f"{round(h):,}"


def initials(name: str) -> str:
    parts = [p for p in name.replace("-", " ").split() if p[:1].isalpha()]
    return "".join(p[0] for p in parts[:2]).upper() or "•"


# ---------- pieces ----------

def stats(v: dict) -> str:
    s = v["stats"]
    items = []
    if s["minutes"] is not None:
        items.append((hours(s["minutes"]), "hours logged"))
        items.append((hours(s["minutes30"]), "hours in the last 30 days"))
    if s["streak"]:
        items.append((str(s["streak"]), "week in a row" if s["streak"] == 1 else "weeks in a row"))
    if s["total"]:
        items.append((f"{s['done']}<span class='of'>/{s['total']}</span>", "milestones done"))
    if s["exams"]:
        items.append((str(s["exams"]), "certification earned" if s["exams"] == 1 else "certifications earned"))
    if s["labs"]:
        items.append((str(s["labs"]), "lab shipped" if s["labs"] == 1 else "labs shipped"))
    if not items:
        return ""
    cells = "".join(f"<div class='stat'><dt>{label}</dt><dd>{num}</dd></div>" for num, label in items)
    return f"<section class='pub-stats' aria-label='At a glance'><dl>{cells}</dl></section>"


def heatmap(v: dict) -> str:
    h = v["heatmap"]
    if not h:
        return ""
    pitch, cell, left, top = 14, 11, 24, 14
    start = Date.fromisoformat(h["start"])
    weeks = (len(h["days"]) + 6) // 7
    width, height = left + weeks * pitch, top + 7 * pitch
    rects, months, last_month = [], [], None
    for i, d in enumerate(h["days"]):
        col, row = divmod(i, 7)
        x, y = left + col * pitch, top + row * pitch
        when = day(d["date"], v["today"], with_weekday=True)
        if d["level"] == 0:
            tip = f"{when}: no study logged"
        else:
            tip = f"{when}: {duration(d['minutes'])}" if d["minutes"] is not None else f"{when}: studied"
        rects.append(f"<rect class='hc l{d['level']}' x='{x}' y='{y}' width='{cell}' height='{cell}' rx='2.5'>"
                     f"<title>{e(tip)}</title></rect>")
        if row == 0:
            m = Date.fromisoformat(d["date"]).month
            if m != last_month and (col > 0 or Date.fromisoformat(d["date"]).day <= 7):
                label = Date.fromisoformat(d["date"]).strftime("%b")
                if col < weeks - 1:
                    months.append(f"<text class='hm-label' x='{x}' y='{top - 5}' font-size='7'>{label}</text>")
                last_month = m
            elif last_month is None:
                last_month = m
    days = "".join(f"<text class='hm-label' x='0' y='{top + r * pitch + cell - 1}' font-size='7'>{n}</text>"
                   for r, n in ((0, "Mon"), (2, "Wed"), (4, "Fri")))
    active = h["activeDays"]
    total = v["stats"]["minutes"]
    label = (f"Study activity, {weeks} weeks from {day(h['start'], v['today'])} to {day(h['end'], v['today'])}: "
             f"{active} days with study logged.")
    legend = "".join(f"<i class='lg l{n}'></i>" for n in range(5))
    caption = f"{active} {'day' if active == 1 else 'days'} with study in the last {weeks} weeks"
    if total is not None and v["stats"]["minutes30"]:
        caption += f", {hours(v['stats']['minutes30'])} hours in the last 30"
    return f"""
<section class="pub-activity" aria-labelledby="act-h">
  <div class="sec-head"><h2 id="act-h" class="pub-h2">Activity</h2>
    <p class="legend" aria-hidden="true"><span>Less</span>{legend}<span>More</span></p></div>
  <div class="hm-scroll"><svg class="hm" viewBox="0 0 {width} {height}" width="{width * 1.75:.0f}" height="{height * 1.75:.0f}" role="img" aria-label="{e(label)}">
    {''.join(months)}{days}{''.join(rects)}</svg></div>
  <p class="caption">{e(caption)}. Each square is a day; time is logged as it happens.</p>
</section>"""


def practice_chart(m: dict) -> str:
    pts = m["practice"]
    if not pts:
        return ""
    pass_mark = m["pass_mark"]
    first, last = pts[0]["score"], pts[-1]["score"]
    if len(pts) == 1:
        text = f"Practice test: {last}%" + (f" <span class='muted'>· pass mark {pass_mark}%</span>" if pass_mark else "")
        return f"<div class='pc'><p class='pc-text'>{text}</p></div>"
    # Scale to the scores and the pass mark, with a little room, so progress shows.
    values = [p["score"] for p in pts] + ([pass_mark] if pass_mark else [])
    lo, hi = max(0, min(values) - 6), min(100, max(values) + 6)
    w, h, pad = 168, 48, 5
    span = max(1, hi - lo)
    xs = [pad + (w - 2 * pad) * (i / (len(pts) - 1) if len(pts) > 1 else 0.5) for i in range(len(pts))]
    ys = [pad + (h - 2 * pad) * (1 - (p["score"] - lo) / span) for p in pts]
    path = " ".join(f"{'M' if i == 0 else 'L'}{x:.1f},{y:.1f}" for i, (x, y) in enumerate(zip(xs, ys)))
    dots = "".join(f"<circle class='pc-dot' cx='{x:.1f}' cy='{y:.1f}' r='2.6'><title>{e(day(p['date'], p['date']))}: {p['score']}%</title></circle>"
                   for x, y, p in zip(xs, ys, pts))
    line = ""
    if pass_mark:
        py = pad + (h - 2 * pad) * (1 - (pass_mark - lo) / span)
        line = f"<line class='pc-pass' x1='0' x2='{w}' y1='{py:.1f}' y2='{py:.1f}'/>"
    text = f"{len(pts)} practice tests: {first}% to {last}%"
    if pass_mark:
        text += f" <span class='muted'>· pass mark {pass_mark}%</span>"
    aria = f"Practice-test scores in order: {', '.join(str(p['score']) + '%' for p in pts)}" + (f". Pass mark {pass_mark}%." if pass_mark else ".")
    return (f"<div class='pc'><svg class='pc-svg' viewBox='0 0 {w} {h}' role='img' aria-label='{e(aria)}'>{line}"
            f"<path class='pc-line' d='{path}'/>{dots}</svg><p class='pc-text'>{text}</p></div>")


def milestone(m: dict, today: str) -> str:
    status = m["status"]
    if status == "done":
        when = f"Done {day(m['done_on'], today)}" if m["done_on"] else "Done"
    elif m["target"]:
        when = f"{'In progress · ' if status == 'active' else ''}Target {day(m['target'], today)}"
    else:
        when = "In progress" if status == "active" else ""
    sr = {"done": "Done", "active": "In progress", "planned": "Planned"}[status]
    kind = KIND[m["kind"]]
    proof = (f"<a class='ms-proof' href='{e(m['url'])}' rel='noopener' target='_blank'>{PROOF[m['kind']]}"
             f"<span aria-hidden='true'> ↗</span></a>") if m["url"] else ""
    return f"""<li class="ms ms-{status}">
  <span class="ms-node" aria-hidden="true"></span>
  <div class="ms-body">
    <div class="ms-line"><span class="sr">{sr}: </span><span class="ms-title">{e(m['title'])}</span>{f"<span class='ms-kind'>{kind}</span>" if kind else ""}<span class="ms-when">{e(when)}</span></div>
    {f"<p class='ms-detail'>{e(m['detail'])}</p>" if m['detail'] else ""}{practice_chart(m)}{proof}
  </div>
</li>"""


def track(t: dict, today: str) -> str:
    segs = "".join(f"<i class='seg seg-{m['status']}'></i>" for m in t["milestones"])
    meta = []
    if t["total"]:
        meta.append(f"{t['done']} of {t['total']} done")
    if t["minutes"]:
        meta.append(f"{hours(t['minutes'])} hours logged")
    if t["lastDate"] and t["status"] != "complete":
        meta.append(f"last studied {day(t['lastDate'], today)}")
    bar = (f"<div class='pt-bar' role='img' aria-label='{t['done']} of {t['total']} milestones done'>{segs}</div>"
           if t["total"] else "")
    items = "".join(milestone(m, today) for m in t["milestones"])
    return f"""
<article class="pub-track tc-{e(t['color'])}">
  <header class="pt-head">
    <h3><span class="pt-dot" aria-hidden="true"></span>{e(t['title'])}</h3>
    <span class="pt-status st-{t['status']}">{TRACK_STATUS[t['status']]}</span>
  </header>
  {f"<p class='pt-summary'>{e(t['summary'])}</p>" if t['summary'] else ""}
  {bar}
  {f"<p class='pt-meta'>{e(' · '.join(meta))}</p>" if meta else ""}
  {f"<ol class='pt-ms'>{items}</ol>" if items else ""}
</article>"""


# ---------- page ----------

def render(v: dict, *, static: str = "/static/", preview: bool = False, published: bool = True, url: str = "") -> str:
    name = v["name"] or "Learning"
    title = f"{name}: learning in public" if v["name"] else "Learning in public"
    headline = v["headline"] or "What I'm learning right now"
    names = [t["title"] for t in v["tracks"]]
    desc_bits = []
    if v["stats"]["minutes"]:
        desc_bits.append(f"{hours(v['stats']['minutes'])} hours logged")
    if names:
        desc_bits.append(", ".join(names[:3]) + (" and more" if len(names) > 3 else ""))
    desc = v["intro"] or (f"{headline}. " + ". ".join(desc_bits) + "." if desc_bits else headline)
    if len(desc) > 200:
        desc = desc[:197].rsplit(" ", 1)[0] + "…"
    links = "".join(f"<a href='{e(l['url'])}' rel='me noopener'>{e(l['label'])}</a>" for l in v["links"])
    banner = ""
    if preview:
        banner = ("<div class='pub-preview' role='status'>"
                  + ("Preview. This is exactly what visitors see." if published else
                     "Preview only. The page isn't public yet: turn it on in the tracker under Learning, then Share.")
                  + "</div>")
    updated = f"<span aria-hidden='true'>·</span> Updated {day(v['updated'], v['today'])}" if v["updated"] else ""
    tracks = "".join(track(t, v["today"]) for t in v["tracks"]) or "<p class='pub-empty'>Nothing shared here yet.</p>"
    og_url = f"<meta property='og:url' content='{e(url)}'>\n<link rel='canonical' href='{e(url)}'>" if url else ""
    robots = "<meta name='robots' content='noindex'>" if preview or not published else ""
    return f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{e(title)}</title>
<meta name="description" content="{e(desc)}">
{robots}
<meta property="og:type" content="profile">
<meta property="og:title" content="{e(title)}">
<meta property="og:description" content="{e(desc)}">
{og_url}
<meta name="twitter:card" content="summary">
<meta name="theme-color" content="#f9f9f7" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#0d0d0d" media="(prefers-color-scheme: dark)">
<link rel="icon" type="image/svg+xml" href="{FAVICON}">
<link rel="stylesheet" href="{static}tokens.css">
<link rel="stylesheet" href="{static}css/public.css">
</head>
<body class="pub">
{banner}
<header class="pub-top">
  <span class="pub-id"><span class="pub-mono" aria-hidden="true">{e(initials(name))}</span><span>{e(name)}</span></span>
  {f"<nav class='pub-links' aria-label='Elsewhere'>{links}</nav>" if links else ""}
</header>
<main class="pub-main">
  <section class="pub-hero">
    <p class="pub-eyebrow">Learning in public {updated}</p>
    <h1>{e(headline)}</h1>
    {f"<p class='pub-intro'>{e(v['intro'])}</p>" if v['intro'] else ""}
  </section>
  {stats(v)}
  {heatmap(v)}
  <section class="pub-tracks" aria-labelledby="tracks-h">
    <h2 id="tracks-h" class="pub-h2">Tracks</h2>
    {tracks}
  </section>
</main>
<footer class="pub-foot">
  <p>Generated live from <a href="{REPO}">Job Tracker</a>, an open-source tracker that runs on my own server.
  Every number here comes from a logged session or a finished milestone; nothing is typed in twice.</p>
</footer>
</body>
</html>
"""


def not_found() -> str:
    return """<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="robots" content="noindex">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>Not here</title></head>
<body><p>Nothing here.</p></body></html>"""
