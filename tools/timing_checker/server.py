"""Timing Checker: a small page on this computer for checking, by ear, where each pasuk
and word starts in Rabbi Fessel's recordings (HANDOFF.md section 6.2).

Start it by double-clicking "Timing Checker.bat" in the project folder. It opens the page
in the browser. Every change is saved straight into data/timings.json (a copy of the
previous version is kept in tools/timing_checker/backups/).

Uses only the Python standard library.
"""
import json
import shutil
import sys
import threading
import time
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent.parent
HERE = Path(__file__).resolve().parent
TIMINGS = ROOT / "data" / "timings.json"
BACKUPS = HERE / "backups"
PORT = 8790
# For testing: --timings <file> --port <n> check a copy instead of the real file.
if "--timings" in sys.argv:
    TIMINGS = Path(sys.argv[sys.argv.index("--timings") + 1]).resolve()
    BACKUPS = TIMINGS.parent / "backups"
if "--port" in sys.argv:
    PORT = int(sys.argv[sys.argv.index("--port") + 1])

FILES = {
    "/": (HERE / "checker.html", "text/html; charset=utf-8"),
    "/data.json": (ROOT / "data" / "data.json", "application/json"),
    "/timings.json": (TIMINGS, "application/json"),
    "/Taamey_D.woff2": (ROOT / "data" / "Taamey_D.woff2", "font/woff2"),
}


def write_timings(obj):
    """Write timings.json in a compact, diff-friendly layout: one line per pasuk."""
    BACKUPS.mkdir(exist_ok=True)
    if TIMINGS.exists():
        shutil.copy2(TIMINGS, BACKUPS / f"timings-{time.strftime('%Y%m%d-%H%M%S')}.json")
        # keep the 50 newest backups
        for old in sorted(BACKUPS.glob("timings-*.json"))[:-50]:
            old.unlink()
    lines = ['{ "version": %d,' % obj.get("version", 1), '  "aliyos": {']
    keys = sorted(obj["aliyos"], key=int)
    for ki, k in enumerate(keys):
        a = obj["aliyos"][k]
        head = {x: a[x] for x in a if x != "pesukim"}
        lines.append(f'    "{k}": {json.dumps(head)[:-1]}, "pesukim": [')
        ps = a["pesukim"]
        for pi, p in enumerate(ps):
            lines.append("      " + json.dumps(p, ensure_ascii=False) + ("," if pi < len(ps) - 1 else ""))
        lines.append("    ]}" + ("," if ki < len(keys) - 1 else ""))
    lines.append("  }", )
    lines.append("}")
    tmp = TIMINGS.with_suffix(".tmp")
    tmp.write_text("\n".join(lines) + "\n", encoding="utf-8")
    json.loads(tmp.read_text(encoding="utf-8"))  # never replace the file with something unreadable
    tmp.replace(TIMINGS)


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def send_bytes(self, data, ctype, status=200, extra=None):
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        path = self.path.split("?")[0]
        if path in FILES:
            f, ctype = FILES[path]
            if not f.exists():
                return self.send_bytes(b"not found", "text/plain", 404)
            return self.send_bytes(f.read_bytes(), ctype)
        if path.startswith("/audio/") and path.endswith(".mp3"):
            name = path.rsplit("/", 1)[1]
            f = ROOT / "audio" / name
            if not name[:-4].isdigit() or not f.exists():
                return self.send_bytes(b"recording not downloaded", "text/plain", 404)
            return self.send_bytes(f.read_bytes(), "audio/mpeg")
        self.send_bytes(b"not found", "text/plain", 404)

    def do_POST(self):
        if self.path != "/save":
            return self.send_bytes(b"not found", "text/plain", 404)
        try:
            body = self.rfile.read(int(self.headers.get("Content-Length", 0)))
            obj = json.loads(body)
            assert isinstance(obj.get("aliyos"), dict)
            write_timings(obj)
            self.send_bytes(b'{"ok":true}', "application/json")
        except Exception as e:  # report the problem on the page
            self.send_bytes(json.dumps({"ok": False, "error": str(e)}).encode(), "application/json", 500)


def main():
    if not TIMINGS.exists():
        print("data/timings.json is missing. Nothing to check yet.")
        input("Press Enter to close.")
        sys.exit(1)
    server = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    url = f"http://127.0.0.1:{PORT}/"
    print(f"Timing Checker is running at {url}")
    print("Leave this window open while you check. Close it when you are done.")
    if "--no-browser" not in sys.argv:
        threading.Timer(0.8, lambda: webbrowser.open(url)).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
