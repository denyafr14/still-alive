"""Static dashboard server — serves ONLY local cached data.

Usage:
    python3 server.py            # http://localhost:8000
    python3 server.py --port 8080

This server NEVER calls CoinGecko and NEVER touches the API key.
It serves the dashboard in public/ and the JSON APIs:

  GET /api/health              {"status": "ok", ...}
  GET /api/cohorts             list of data/results/*.json (cohort, day, status)
  GET /api/results?cohort=YYYY-MM-DD&day=7|30
                               one results file (or 404 JSON error)
  GET /api/sample              the labeled pilot sample (data/sample/pilot-oct.json)
  GET /                        the dashboard (public/index.html)

Standard library only.
"""

import argparse
import glob
import json
import os
import urllib.parse
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

ROOT = os.path.dirname(os.path.abspath(__file__))
PUBLIC_DIR = os.path.join(ROOT, "public")
RESULTS_DIR = os.path.join(ROOT, "data", "results")
SAMPLE_PATH = os.path.join(ROOT, "data", "sample", "pilot-oct.json")


def load_json(path):
    with open(path) as f:
        return json.load(f)


def list_results():
    out = []
    for path in sorted(glob.glob(os.path.join(RESULTS_DIR, "*-day*.json"))):
        try:
            doc = load_json(path)
        except (OSError, ValueError):
            continue
        out.append({
            "cohort": doc.get("cohort"),
            "day": doc.get("day"),
            "status": doc.get("status"),
            "dry_run": doc.get("dry_run", False),
            "generated_at": doc.get("generated_at"),
            "file": os.path.basename(path),
        })
    return out


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=PUBLIC_DIR, **kwargs)

    def log_message(self, *args):
        pass  # keep stdout quiet; the dashboard is a local dev server

    def send_json(self, obj, status=200):
        body = json.dumps(obj).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        query = urllib.parse.parse_qs(parsed.query)

        if path == "/api/health":
            self.send_json({"status": "ok",
                            "cohorts": len(list_results()),
                            "note": "serves local cached data only; "
                                    "never calls CoinGecko"})
            return
        if path == "/api/cohorts":
            self.send_json({"cohorts": list_results()})
            return
        if path == "/api/sample":
            if not os.path.exists(SAMPLE_PATH):
                self.send_json({"error": "no pilot sample"}, status=404)
                return
            self.send_json(load_json(SAMPLE_PATH))
            return
        if path == "/api/results":
            cohort = (query.get("cohort") or [None])[0]
            day = (query.get("day") or [None])[0]
            if not cohort or not day:
                self.send_json(
                    {"error": "usage: /api/results?cohort=YYYY-MM-DD&day=7|30"},
                    status=400)
                return
            fpath = os.path.join(RESULTS_DIR, f"{cohort}-day{day}.json")
            if not os.path.exists(fpath):
                self.send_json(
                    {"error": f"no results for cohort {cohort} day {day}; "
                              "run collector.py then checker.py"},
                    status=404)
                return
            self.send_json(load_json(fpath))
            return
        # Everything else: static files from public/ (index.html, app.js, styles.css).
        # Block path traversal outside public/.
        if path == "/":
            path = "/index.html"
        target = os.path.normpath(os.path.join(PUBLIC_DIR, path.lstrip("/")))
        if not target.startswith(PUBLIC_DIR) or not os.path.isfile(target):
            self.send_response(404)
            self.send_header("Content-Type", "text/plain")
            self.end_headers()
            self.wfile.write(b"not found")
            return
        super().do_GET()


def main():
    ap = argparse.ArgumentParser(description="Launchpad survival dashboard server")
    ap.add_argument("--port", type=int, default=int(os.environ.get("PORT", "8000")))
    ap.add_argument("--host", default="127.0.0.1")
    args = ap.parse_args()
    server = ThreadingHTTPServer((args.host, args.port), Handler)
    print(f"dashboard: http://{args.host}:{args.port}/")
    print(f"api:       http://{args.host}:{args.port}/api/health")
    print("serving local cached data only — no CoinGecko calls, no API key used.")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nstopped.")


if __name__ == "__main__":
    main()
