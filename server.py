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
  GET /api/compare?q=<name>    same-name tokens side by side (name search,
                               deduped by mint, ranked by total reserve,
                               same verdict rule per token; no exit test)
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
COMPARE_CACHE_TTL_SECONDS = 300
COMPARE_CANDIDATES = 12
COMPARE_RESULTS = 8
QUOTE_MINTS = {
    "So11111111111111111111111111111111111111112",  # wrapped SOL
    "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",  # USDC
    "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB",  # USDT
}
SOCIAL_LABELS = {
    "websites": "Website",
    "twitter_handle": "X",
    "telegram_handle": "Telegram",
    "discord_url": "Discord",
    "farcaster_url": "Farcaster",
    "zora_url": "Zora",
}
FETCH_TIMEOUT_SECONDS = 15
RPC_TIMEOUT_SECONDS = 8

_cache = {}
_wallet_cache = {}
_compare_cache = {}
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


def _num(value):
    if isinstance(value, bool) or value is None:
        return None
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def _attrs(doc):
    if isinstance(doc, dict) and isinstance(doc.get("data"), dict):
        attrs = doc["data"].get("attributes")
        if isinstance(attrs, dict):
            return attrs
    return {}


def compare_candidates(search_doc, query):
    """Same-name candidate mints from a CoinGecko pool-search response.

    Search is fuzzy (theme matches included), so a candidate only counts
    when the term appears in the token's name or symbol. Deduped by
    mint, quote mints excluded, search order kept, capped.
    """
    included = {}
    if isinstance(search_doc, dict) \
            and isinstance(search_doc.get("included"), list):
        for entry in search_doc["included"]:
            if isinstance(entry, dict) and isinstance(entry.get("id"), str):
                attrs = entry.get("attributes")
                included[entry["id"]] = attrs if isinstance(attrs, dict) else {}
    needle = query.lower()
    seen = set()
    candidates = []
    pools = search_doc.get("data") if isinstance(search_doc, dict) else None
    for pool in pools if isinstance(pools, list) else []:
        if not isinstance(pool, dict):
            continue
        rel = pool.get("relationships") or {}
        base = rel.get("base_token") or {}
        base_id = (base.get("data") or {}).get("id")
        if not isinstance(base_id, str) or not base_id.startswith("solana_"):
            continue
        mint = base_id[len("solana_"):]
        if not MINT_RE.match(mint) or mint in QUOTE_MINTS or mint in seen:
            continue
        token_attrs = included.get(base_id) or {}
        name = token_attrs.get("name")
        symbol = token_attrs.get("symbol")
        haystack = f"{name or ''} {symbol or ''}".lower()
        if needle not in haystack:
            continue
        seen.add(mint)
        candidates.append({"mint": mint, "name": name, "symbol": symbol,
                           "search_pools": []})
        if len(candidates) >= COMPARE_CANDIDATES:
            break
    by_mint = {c["mint"]: c for c in candidates}
    for pool in pools if isinstance(pools, list) else []:
        if not isinstance(pool, dict):
            continue
        rel = pool.get("relationships") or {}
        base = rel.get("base_token") or {}
        base_id = (base.get("data") or {}).get("id")
        if not isinstance(base_id, str):
            continue
        candidate = by_mint.get(base_id[len("solana_"):])
        if candidate:
            candidate["search_pools"].append(pool)
    return candidates


def _social_labels(socials):
    if not isinstance(socials, dict):
        return []
    labels = []
    for field, label in SOCIAL_LABELS.items():
        value = socials.get(field)
        if value:
            labels.append(label)
    return labels


def compare_by_name(query, key):
    """Same-name comparison. Mirrors backend/worker.js compareByName.

    Pool-level reserve in search results can be spoofed (observed live
    13 Dec 2026: a pool claiming $1.12B for a token whose total reserve
    is $113), so candidates come from search but ranking and verdicts
    use each token's own total reserve. One multi-token call covers up
    to 12 candidates; results cap at 8 with an info fetch each: at most
    10 upstream calls per uncached query (the API serializes per key at
    ~1.3s a call, measured 13 Dec 2026). Age uses the oldest pool
    search returned for the mint plus its top pool.
    """
    from datetime import datetime, timezone
    search_doc = fetch_coingecko(
        "/onchain/search/pools?query="
        + urllib.parse.quote(query)
        + "&network=solana&include=base_token", key)
    candidates = compare_candidates(search_doc, query)
    checked_at = datetime.now(timezone.utc)
    base = {
        "query": query,
        "checked_at": checked_at.isoformat().replace("+00:00", "Z"),
        "method": ("Solana tokens whose name or symbol contains the "
                   "search term, from CoinGecko pool search, deduped by "
                   "mint and ranked by total reserve. Pool-level reserve "
                   "in search results can be spoofed, so ranking uses "
                   "each token's own total reserve. Age is the oldest "
                   "pool search returned for that token, plus its top "
                   "pool. Same verdict rule as the single-mint "
                   "checker. Not a ranking of what to buy."),
        "attribution": "Data by CoinGecko API",
    }
    if not candidates:
        return {**base, "count": 0, "counts": {}, "results": []}
    # One multi-token call for every candidate: total reserve (the
    # ranking input search pool reserve cannot be trusted for) plus
    # each token's top pool.
    multi_doc = fetch_coingecko(
        "/onchain/networks/solana/tokens/multi/"
        + ",".join(c["mint"] for c in candidates)
        + "?include=top_pools", key)
    multi_by_mint = {}
    if isinstance(multi_doc, dict) \
            and isinstance(multi_doc.get("data"), list):
        for item in multi_doc["data"]:
            if isinstance(item, dict):
                address = (item.get("attributes") or {}).get("address")
                if isinstance(address, str):
                    multi_by_mint[address] = item
    top_pools_by_mint = {}
    if isinstance(multi_doc, dict) \
            and isinstance(multi_doc.get("included"), list):
        for entry in multi_doc["included"]:
            if not isinstance(entry, dict) or entry.get("type") != "pool":
                continue
            rel = entry.get("relationships") or {}
            base_rel = rel.get("base_token") or {}
            base_id = (base_rel.get("data") or {}).get("id")
            if isinstance(base_id, str) and base_id.startswith("solana_"):
                top_pools_by_mint[base_id[len("solana_"):]] = entry
    ranked = []
    for candidate in candidates:
        item = multi_by_mint.get(candidate["mint"])
        if not item:
            continue
        token_attrs = item.get("attributes") or {}
        volume = token_attrs.get("volume_usd") or {}
        pools = list(candidate["search_pools"])
        top_pool = top_pools_by_mint.get(candidate["mint"])
        if top_pool:
            top_address = (top_pool.get("attributes") or {}).get("address")
            known = any(
                (p.get("attributes") or {}).get("address") == top_address
                for p in pools)
            if not known:
                pools.append(top_pool)
        ranked.append({
            **candidate,
            "token_doc": {"data": item},
            "pools_doc": {"data": pools},
            "reserve": _num(token_attrs.get("total_reserve_in_usd")),
            "volume": _num(volume.get("h24"))
            if isinstance(volume, dict) else None,
        })
    ranked.sort(key=lambda e: (
        e["reserve"] if e["reserve"] is not None else -1,
        e["volume"] if e["volume"] is not None else -1), reverse=True)
    top = ranked[:COMPARE_RESULTS]
    # Info for the shown eight: holders and socials. Supplementary:
    # a failed info fetch degrades to absent fields.
    with ThreadPoolExecutor(max_workers=8) as pool:
        info_futures = [
            pool.submit(fetch_coingecko,
                        f"/onchain/networks/solana/tokens/{e['mint']}/info",
                        key)
            for e in top]
        infos = []
        for future in info_futures:
            try:
                infos.append(future.result())
            except UpstreamError:
                infos.append(None)
    results = []
    for i, entry in enumerate(top):
        verdict = verdict_module.compute_verdict(
            entry["mint"], entry["token_doc"], entry["pools_doc"],
            infos[i], checked_at=checked_at)
        labels = _social_labels(verdict.get("socials"))
        token = verdict.get("token") or {}
        origin = verdict.get("origin") or {}
        holders = verdict.get("holders") or {}
        results.append({
            "rank": i + 1,
            "mint": entry["mint"],
            "name": token.get("name") or entry["name"],
            "symbol": token.get("symbol") or entry["symbol"],
            "image_url": token.get("image_url"),
            "status": verdict["status"],
            "status_label": verdict["status_label"],
            "milestone": verdict["milestone"],
            # Market cap is often null in CoinGecko onchain data
            # while FDV is present; both pass through so the card
            # can label honestly.
            "market_cap_usd": token.get("market_cap_usd"),
            "fdv_usd": token.get("fdv_usd"),
            "total_reserve_in_usd":
                verdict["liquidity"]["total_reserve_in_usd"],
            "volume_h24_usd": verdict["liquidity"]["volume_h24_usd"],
            "age_days": origin.get("age_days"),
            "oldest_pool_created_at": origin.get("oldest_pool_created_at"),
            "origin_dex_label": origin.get("dex_label"),
            "pools_returned": verdict["liquidity"]["pools_returned"],
            "holders_count": holders.get("count"),
            "top10_percentage": holders.get("top10_percentage"),
            "socials": labels,
            "socials_count": len(labels),
            "is_earliest": False,
        })
    dated = [r["oldest_pool_created_at"] for r in results
             if r["oldest_pool_created_at"]]
    if len(dated) >= 2:
        earliest = min(dated)
        for result in results:
            result["is_earliest"] = \
                result["oldest_pool_created_at"] == earliest
    counts = {}
    for result in results:
        counts[result["status"]] = counts.get(result["status"], 0) + 1
    return {**base, "count": len(results), "counts": counts,
            "results": results}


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

    def handle_compare(self, query):
        name = " ".join((query.get("q") or [""])[0].split())
        if not 2 <= len(name) <= 32 or not any(c.isalnum() for c in name):
            self.send_json(
                {"error": "invalid name: expected 2-32 characters with "
                          "at least one letter or digit"},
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
            cached = _compare_cache.get(name.lower())
            if cached and now - cached[0] < COMPARE_CACHE_TTL_SECONDS:
                self.send_json(cached[1])
                return
        try:
            result = compare_by_name(name, key)
        except UpstreamError as e:
            self.send_json(
                {"error": f"{e}. Try again in a moment."}, status=502)
            return
        with _cache_lock:
            _compare_cache[name.lower()] = (now, result)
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
        if path == "/api/compare":
            self.handle_compare(query)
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
