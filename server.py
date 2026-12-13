"""Dashboard + "Still Alive?" checker server.

Usage:
    python3 server.py                          # http://localhost:8000
    COINGECKO_API_KEY=... python3 server.py    # + live token checks

Dashboard routes serve ONLY local cached data and never call CoinGecko.
The one live route is the token checker, which proxies CoinGecko
server-side (the API sends no CORS headers, and the key must never reach
the browser):

  GET /api/health              {"status": "ok", "checker": "live"|"no-key", ...}
  GET /api/cohorts             list of data/results/*.json (cohort, day, status)
  GET /api/results?cohort=YYYY-MM-DD&day=7|30
                               one results file (or 404 JSON error)
  GET /api/sample              the labeled pilot sample (data/sample/pilot-oct.json)
  GET /api/check?mint=<mint>   survival verdict for one Solana token mint.
                               Needs COINGECKO_API_KEY in the environment;
                               without it, returns 503 and the checker page
                               falls back to bundled sample verdicts.
  GET /api/wallet?owner=<pubkey>
                               token mints held by a wallet, read from the
                               public Solana RPC. Read-only: connecting a
                               wallet on the page only reads its public
                               key; nothing is ever signed.
  GET /                        the dashboard (public/index.html)
  GET /check.html              the Still Alive? checker (public/check.html)

The API key is read from the environment only. It is never logged, never
returned to the browser, and never written to disk by this server.
Standard library only.
"""

import argparse
import glob
import http.client
import json
import os
import re
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

import verdict as verdict_module

ROOT = os.path.dirname(os.path.abspath(__file__))
PUBLIC_DIR = os.path.join(ROOT, "public")
RESULTS_DIR = os.path.join(ROOT, "data", "results")
SAMPLE_PATH = os.path.join(ROOT, "data", "sample", "pilot-oct.json")

CG_BASE = "https://pro-api.coingecko.com/api/v3"
SOLANA_RPC = "https://api.mainnet-beta.solana.com"
# Wallet reads try these in order. getTokenAccountsByOwner works on the
# primary endpoint (verified live 13 Dec 2026, unlike
# getTokenLargestAccounts which is rate-limited to zero there).
SOLANA_RPC_ENDPOINTS = [
    "https://api.mainnet-beta.solana.com",
    "https://api.mainnet.solana.com",
    "https://solana-rpc.publicnode.com",
    "https://solana-mainnet.g.alchemy.com/v2/demo",
    "https://solana.api.onfinality.io/public",
    "https://solana-mainnet.public.blastapi.io",
]
TOKEN_PROGRAMS = [
    "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",  # SPL Token
    "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",  # Token-2022
]
MINT_RE = re.compile(r"^[1-9A-HJ-NP-Za-km-z]{32,44}$")
CACHE_TTL_SECONDS = 60
FETCH_TIMEOUT_SECONDS = 15
RPC_TIMEOUT_SECONDS = 8

_cache = {}
_wallet_cache = {}
_cache_lock = threading.Lock()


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


class UpstreamError(Exception):
    """CoinGecko fetch failed after retry (never carries the key)."""

    def __init__(self, message, status=None):
        super().__init__(message)
        self.status = status


def fetch_coingecko(path, key):
    """GET one CoinGecko endpoint. Returns parsed JSON, or None on 404.

    One retry on HTTP 429/5xx or transport error. Raises UpstreamError
    otherwise. Error messages contain no headers and no key.
    """
    url = CG_BASE + path
    last_error = None
    for attempt in range(2):
        request = urllib.request.Request(url, headers={
            "x-cg-pro-api-key": key,
            "accept": "application/json",
        })
        try:
            with urllib.request.urlopen(
                    request, timeout=FETCH_TIMEOUT_SECONDS) as response:
                return json.loads(response.read().decode("utf-8"))
        except urllib.error.HTTPError as e:
            if e.code == 404:
                return None
            last_error = UpstreamError(
                f"CoinGecko returned HTTP {e.code}", status=e.code)
            if e.code != 429 and e.code < 500:
                raise last_error
        except (urllib.error.URLError, http.client.HTTPException,
                TimeoutError, ConnectionError, ValueError) as e:
            last_error = UpstreamError(
                f"CoinGecko request failed ({type(e).__name__})")
        if attempt == 0:
            time.sleep(1.0)
    raise last_error


def fetch_solana_rpc(mint):
    """Largest token accounts + supply from the public Solana RPC.

    Supplementary fallback for the top-5 share only: any failure (429,
    method disabled on the public endpoint, Token-2022 error, timeout)
    returns None and the verdict is unaffected. Never raises.
    """
    payload = json.dumps([
        {"jsonrpc": "2.0", "id": "largest",
         "method": "getTokenLargestAccounts", "params": [mint]},
        {"jsonrpc": "2.0", "id": "supply",
         "method": "getTokenSupply", "params": [mint]},
    ]).encode()
    request = urllib.request.Request(SOLANA_RPC, data=payload, headers={
        "Content-Type": "application/json",
    })
    try:
        with urllib.request.urlopen(
                request, timeout=RPC_TIMEOUT_SECONDS) as response:
            replies = json.loads(response.read().decode("utf-8"))
    except Exception:
        return None
    if not isinstance(replies, list):
        return None
    by_id = {}
    for reply in replies:
        if isinstance(reply, dict) and isinstance(reply.get("result"), dict):
            by_id[reply.get("id")] = reply["result"].get("value")
    if not isinstance(by_id.get("largest"), list) \
            or not isinstance(by_id.get("supply"), dict):
        return None
    return {"largest_accounts": by_id["largest"], "supply": by_id["supply"]}


def fetch_wallet_tokens(owner):
    """Token mints a wallet holds, via getTokenAccountsByOwner for both
    token programs. Read-only chain data: the wallet itself is never
    asked to sign anything. Sequential single calls, not a JSON-RPC
    batch: batching this method trips the public endpoint's per-method
    rate limit (429, observed live 13 Dec 2026), single calls go
    through. Endpoints tried in order, two rounds per program; raises
    UpstreamError when a program cannot be read. Mirrors
    backend/worker.js fetchWalletTokens.
    """
    by_mint = {}
    last_error = None
    for program_id in TOKEN_PROGRAMS:
        payload = json.dumps({
            "jsonrpc": "2.0", "id": 1,
            "method": "getTokenAccountsByOwner",
            "params": [owner, {"programId": program_id},
                       {"encoding": "jsonParsed"}],
        }).encode()
        values = None
        for round_ in range(2):
            if round_:
                time.sleep(1.5)
            for endpoint in SOLANA_RPC_ENDPOINTS:
                request = urllib.request.Request(
                    endpoint, data=payload, headers={
                        "Content-Type": "application/json",
                        "User-Agent": "still-alive-checker",
                    })
                try:
                    with urllib.request.urlopen(
                            request, timeout=20) as response:
                        reply = json.loads(response.read().decode("utf-8"))
                except urllib.error.HTTPError as e:
                    last_error = UpstreamError(
                        f"Solana RPC returned HTTP {e.code}", status=e.code)
                    continue
                except Exception as e:
                    last_error = UpstreamError(
                        f"Solana RPC request failed ({type(e).__name__})")
                    continue
                if not isinstance(reply, dict) or reply.get("error") \
                        or not isinstance(reply.get("result"), dict) \
                        or not isinstance(reply["result"].get("value"), list):
                    last_error = UpstreamError(
                        "Solana RPC returned an error")
                    continue
                values = reply["result"]["value"]
                break
            if values is not None:
                break
        if values is None:
            raise last_error or UpstreamError("Solana RPC unavailable")
        for entry in values:
            try:
                info = entry["account"]["data"]["parsed"]["info"]
                mint = info["mint"]
                token_amount = info["tokenAmount"]
                amount = token_amount.get("uiAmount")
                if amount is None:
                    amount = (float(token_amount["amount"])
                              / 10 ** int(token_amount["decimals"]))
            except (KeyError, TypeError, ValueError):
                continue
            if not isinstance(mint, str) or not amount or amount <= 0:
                continue
            if mint in by_mint:
                by_mint[mint]["amount_ui"] += amount
            else:
                by_mint[mint] = {
                    "mint": mint,
                    "amount_ui": amount,
                    "decimals": token_amount.get("decimals"),
                }
        time.sleep(0.6)
    tokens = sorted(by_mint.values(),
                    key=lambda t: t["amount_ui"], reverse=True)
    return {"owner": owner, "count": len(tokens), "tokens": tokens[:50]}


def check_token(mint, key):
    """Fetch token endpoints + RPC fallback concurrently, compute verdict."""
    base = f"/onchain/networks/solana/tokens/{mint}"
    with ThreadPoolExecutor(max_workers=5) as pool:
        futures = {
            "token": pool.submit(fetch_coingecko, base, key),
            "pools": pool.submit(fetch_coingecko, base + "/pools", key),
            "info": pool.submit(fetch_coingecko, base + "/info", key),
            "top_holders": pool.submit(
                fetch_coingecko, base + "/top_holders", key),
            "rpc": pool.submit(fetch_solana_rpc, mint),
        }
        docs = {}
        errors = {}
        for name, future in futures.items():
            try:
                docs[name] = future.result()
            except UpstreamError as e:
                docs[name] = None
                errors[name] = e
    # A 404 on the token itself is a verdict (not indexed), not an error.
    # Hard failures on token/pools make any verdict dishonest -> surface.
    # Info/top_holders/RPC are supplementary: degrade to absent fields.
    if "token" in errors:
        raise errors["token"]
    if docs["token"] is not None and "pools" in errors:
        raise errors["pools"]
    return verdict_module.compute_verdict(
        mint, docs["token"], docs["pools"], docs["info"],
        top_holders_doc=docs["top_holders"], rpc_doc=docs["rpc"])


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=PUBLIC_DIR, **kwargs)

    def log_message(self, *args):
        pass  # keep stdout quiet; also keeps request URLs out of logs

    def send_json(self, obj, status=200):
        body = json.dumps(obj).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def handle_check(self, query):
        mint = (query.get("mint") or [""])[0].strip()
        if not MINT_RE.match(mint):
            self.send_json(
                {"error": "invalid mint address: expected a base58 Solana "
                          "address (32-44 characters)"},
                status=400)
            return
        key = os.environ.get("COINGECKO_API_KEY", "").strip()
        if not key:
            self.send_json(
                {"error": "live checks are off: COINGECKO_API_KEY is not set "
                          "on the server. Restart with "
                          "COINGECKO_API_KEY=<your key> python3 server.py "
                          "(see .env.example). Sample verdicts still work."},
                status=503)
            return
        now = time.time()
        with _cache_lock:
            cached = _cache.get(mint)
            if cached and now - cached[0] < CACHE_TTL_SECONDS:
                self.send_json(cached[1])
                return
        try:
            result = check_token(mint, key)
        except UpstreamError as e:
            self.send_json(
                {"error": f"{e}. Try again in a moment."}, status=502)
            return
        with _cache_lock:
            _cache[mint] = (now, result)
        self.send_json(result)

    def handle_wallet(self, query):
        owner = (query.get("owner") or [""])[0].strip()
        if not MINT_RE.match(owner):
            self.send_json(
                {"error": "invalid wallet address: expected a base58 "
                          "Solana address (32-44 characters)"},
                status=400)
            return
        now = time.time()
        with _cache_lock:
            cached = _wallet_cache.get(owner)
            if cached and now - cached[0] < CACHE_TTL_SECONDS:
                self.send_json(cached[1])
                return
        try:
            result = fetch_wallet_tokens(owner)
        except UpstreamError as e:
            self.send_json(
                {"error": f"could not read that wallet: {e}. "
                          "Try again in a minute."},
                status=502)
            return
        with _cache_lock:
            _wallet_cache[owner] = (now, result)
        self.send_json(result)

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        query = urllib.parse.parse_qs(parsed.query)

        if path == "/api/health":
            self.send_json({
                "status": "ok",
                "cohorts": len(list_results()),
                "checker": "live" if os.environ.get("COINGECKO_API_KEY")
                           else "no-key",
                "note": "dashboard serves local cached data; /api/check "
                        "proxies CoinGecko when a key is configured",
            })
            return
        if path == "/api/check":
            self.handle_check(query)
            return
        if path == "/api/wallet":
            self.handle_wallet(query)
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
        # Everything else: static files from public/ (index.html, check.html,
        # app.js, check.js, styles.css, sample-checks.json, ...).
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
        # SimpleHTTPRequestHandler serves self.path; rewrite "/" -> index.
        self.path = path
        super().do_GET()


def main():
    ap = argparse.ArgumentParser(description="Launchpad survival dashboard server")
    ap.add_argument("--port", type=int, default=int(os.environ.get("PORT", "8000")))
    ap.add_argument("--host", default="127.0.0.1")
    args = ap.parse_args()
    server = ThreadingHTTPServer((args.host, args.port), Handler)
    print(f"dashboard: http://{args.host}:{args.port}/")
    print(f"checker:   http://{args.host}:{args.port}/check.html")
    if os.environ.get("COINGECKO_API_KEY"):
        print("live token checks: ON (key read from environment, never logged)")
    else:
        print("live token checks: OFF (set COINGECKO_API_KEY to enable; "
              "sample verdicts still work)")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nstopped.")


if __name__ == "__main__":
    main()
