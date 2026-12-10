"""Re-check a cohort snapshot at day N and apply the survival rule.

Usage:
    python3 checker.py --cohort 2026-10-05 --day 30
    python3 checker.py --cohort 2026-10-05 --day 7 --snapshot data/snapshots/2026-12-04/pump-fun-2026-10-05.json
    python3 checker.py --cohort 2026-10-05 --day 30 --dry-run

Survival rule (adopted): a pool survives at day N iff
  (a) a CoinGecko record exists at day N (+/-1 day), AND
  (b) reserve_in_usd >= threshold, AND
  (c) trailing 24h volume > $0.
Missing record / missing reserve / missing volume = FAILURE, not unknown,
and it is logged as such. A pool whose day-N date has not arrived yet
(younger than N-1 days at check time) is CENSORED, not failed.

Live mode re-queries every sampled pool via
  GET /onchain/networks/solana/pools/{address}
(404 = pool gone = failure). The API key comes ONLY from the
COINGECKO_API_KEY environment variable and is never printed or logged.

--dry-run makes no network call: it evaluates the pools from the values
stored in the snapshot itself (or from data/sample/pilot-oct.json when
--snapshot points at it) and marks the result dry_run=true. Use it to
verify the pipeline end to end.

Output: data/results/<cohort>-day<day>.json with per-launchpad survival
counts, N, Wilson 95% confidence intervals, and the threshold sensitivity
table ($500 / $1,000 / $5,000).
"""

import argparse
import glob
import json
import math
import os
import sys
import threading
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timedelta, timezone

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import config


# --- Shared rate limiter (live re-checks only) ------------------------------
# Call starts are at most ~400/minute across all workers: a lock guards a
# minimum interval between the start of one call and the next. The lock is
# held while sleeping, so starts are serialised at >= the interval apart.
class _RateLimiter:
    def __init__(self, min_interval):
        self.min_interval = min_interval
        self._lock = threading.Lock()
        self._last_start = 0.0

    def acquire(self):
        with self._lock:
            now = time.monotonic()
            wait = self.min_interval - (now - self._last_start)
            if wait > 0:
                time.sleep(wait)
            self._last_start = time.monotonic()


RATE_LIMITER = _RateLimiter(config.CHECKER_MIN_CALL_INTERVAL)
_CALLS_LOCK = threading.Lock()  # guards the shared calls[0] counter


def utcnow():
    return datetime.now(timezone.utc)


def wilson_ci(k, n, z=1.96):
    """Wilson 95% confidence interval for k successes out of n."""
    if n == 0:
        return [0.0, 0.0]
    p = k / n
    denom = 1 + z * z / n
    centre = (p + z * z / (2 * n)) / denom
    half = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / denom
    return [round(max(0.0, centre - half), 4), round(min(1.0, centre + half), 4)]


def find_snapshots(cohort):
    """Newest snapshot file per dex for this cohort (any snapshot date)."""
    found = {}
    for path in glob.glob(os.path.join(config.SNAPSHOT_DIR, "*", f"*-{cohort}.json")):
        dex = os.path.basename(path).rsplit(f"-{cohort}.json", 1)[0]
        mtime = os.path.getmtime(path)
        if dex not in found or mtime > found[dex][0]:
            found[dex] = (mtime, path)
    return {dex: path for dex, (_, path) in found.items()}


def live_check(address, api_key, calls):
    """Re-query one pool. Returns (record_dict | None, error_str | None).

    None record = pool no longer has a CoinGecko record (404) = failure.
    Thread-safe: call starts go through the shared rate limiter and the
    shared calls counter is incremented under a lock.
    """
    url = f"{config.BASE_URL}/onchain/networks/{config.NETWORK}/pools/{address}"
    headers = {"x-cg-pro-api-key": api_key, "Accept": "application/json"}
    for attempt in range(config.MAX_RETRIES):
        RATE_LIMITER.acquire()
        with _CALLS_LOCK:
            calls[0] += 1
        req = urllib.request.Request(url, headers=headers)
        try:
            with urllib.request.urlopen(req, timeout=config.REQUEST_TIMEOUT_SECONDS) as r:
                payload = json.loads(r.read().decode())
            data = payload.get("data", {}) or {}
            attrs = data.get("attributes", {}) or {}
            vol = attrs.get("volume_usd", {}) or {}
            try:
                reserve = float(attrs.get("reserve_in_usd") or 0)
            except (TypeError, ValueError):
                reserve = 0.0
            try:
                vol_h24 = float(vol.get("h24") or 0)
            except (TypeError, ValueError):
                vol_h24 = 0.0
            return {"reserve_in_usd": reserve, "volume_h24_usd": vol_h24}, None
        except urllib.error.HTTPError as e:
            if e.code == 404:
                return None, "not_found"
            if e.code == 429 or 500 <= e.code < 600:
                wait = config.RETRY_BASE_SECONDS * (2 ** attempt)
                time.sleep(wait)
                continue
            return None, f"http_{e.code}"
        except urllib.error.URLError as e:
            if attempt == config.MAX_RETRIES - 1:
                return None, f"network:{e}"
            time.sleep(config.RETRY_BASE_SECONDS * (2 ** attempt))
    return None, "retries_exhausted"


def _live_outcome(pool, api_key, calls):
    """One pool's live re-check outcome (worker function for the pool)."""
    record, err = live_check(pool.get("address", ""), api_key, calls)
    if record is None:
        return {"pool_id": pool.get("pool_id"), "status": "evaluated",
                "missing": True, "reason": err,
                "survived_by_threshold": {str(t): False
                                          for t in config.THRESHOLDS_USD}}
    return {
        "pool_id": pool.get("pool_id"), "status": "evaluated",
        "reserve_in_usd": record["reserve_in_usd"],
        "volume_h24_usd": record["volume_h24_usd"],
        "survived_by_threshold": {
            str(t): bool(record["reserve_in_usd"] >= t
                         and record["volume_h24_usd"] > 0)
            for t in config.THRESHOLDS_USD},
    }


def evaluate(pools, day, api_key, dry_run, calls):
    """Evaluate every pool. Returns per-pool outcomes (input order kept).

    Censored and dry-run pools are resolved inline (no network). Live
    re-checks run concurrently in a ThreadPoolExecutor (config.CHECKER_WORKERS
    workers); the shared rate limiter caps call starts at ~400/minute.
    Results are written back by original index, so outcome order matches
    pool order exactly as in the sequential version.
    """
    now = utcnow()
    outcomes = [None] * len(pools)
    pending = []  # (index, pool) needing a live re-check
    for i, pool in enumerate(pools):
        created_raw = pool.get("created_at", "")
        try:
            created = datetime.fromisoformat(created_raw.replace("Z", "+00:00"))
        except ValueError:
            created = None
        # Censoring: day-N date (created + N days, -1 day tolerance) not yet reached.
        if created is not None and now < created + timedelta(days=day - config.DAY_TOLERANCE_DAYS):
            outcomes[i] = {"pool_id": pool.get("pool_id"), "status": "censored",
                           "reason": "day-N not reached yet"}
            continue
        if dry_run:
            # No network: apply the rule to the reserve/volume stored in
            # the snapshot itself. Result is marked dry_run=true.
            reserve = pool.get("reserve_in_usd") or 0
            vol = pool.get("volume_h24_usd") or 0
            outcomes[i] = {
                "pool_id": pool.get("pool_id"), "status": "evaluated",
                "reserve_in_usd": reserve,
                "volume_h24_usd": vol,
                "survived_by_threshold": {
                    str(t): bool(reserve >= t and vol > 0)
                    for t in config.THRESHOLDS_USD},
                "note": "dry-run: evaluated from snapshot values, no live re-check",
            }
            continue
        pending.append((i, pool))
    if pending:
        print(f"  live re-check: {len(pending)} pools, "
              f"{config.CHECKER_WORKERS} workers, "
              f"rate limit ~{int(60 / config.CHECKER_MIN_CALL_INTERVAL)}/min",
              flush=True)
        with ThreadPoolExecutor(max_workers=config.CHECKER_WORKERS) as ex:
            futures = {ex.submit(_live_outcome, pool, api_key, calls): i
                       for i, pool in pending}
            done_n = 0
            for fut in as_completed(futures):
                outcomes[futures[fut]] = fut.result()
                done_n += 1
                if done_n % 500 == 0:
                    print(f"    ... {done_n}/{len(pending)} re-checked",
                          flush=True)
    return outcomes


def summarise(outcomes):
    evaluated = [o for o in outcomes if o["status"] == "evaluated"]
    censored = len(outcomes) - len(evaluated)
    missing = sum(1 for o in evaluated if o.get("missing"))
    n = len(evaluated)
    summary = {"n": n, "evaluated": n, "censored": censored, "missing": missing}
    for t in config.THRESHOLDS_USD:
        k = sum(1 for o in evaluated if o["survived_by_threshold"].get(str(t)))
        summary[f"survived_{t}"] = k
        summary[f"rate_{t}"] = round(k / n, 4) if n else 0.0
    k1 = summary[f"survived_{config.PRIMARY_THRESHOLD_USD}"]
    summary["wilson_ci_1000"] = wilson_ci(k1, n)
    return summary


def main():
    ap = argparse.ArgumentParser(description="Re-check a cohort at day N")
    ap.add_argument("--cohort", required=True, help="cohort week start, YYYY-MM-DD")
    ap.add_argument("--day", required=True, type=int, choices=[7, 30],
                    help="evaluation day: 7 or 30")
    ap.add_argument("--snapshot", default=None,
                    help="explicit snapshot file to evaluate "
                         "(default: newest snapshot per dex for the cohort)")
    ap.add_argument("--dry-run", action="store_true",
                    help="no network call; evaluate from snapshot values")
    args = ap.parse_args()

    api_key = None
    if not args.dry_run:
        api_key = os.environ.get("COINGECKO_API_KEY")
        if not api_key:
            raise SystemExit(
                "COINGECKO_API_KEY is not set.\n"
                "Copy .env.example to .env and put your key there, then run:\n"
                "  set -a; source .env; set +a; python3 checker.py "
                f"--cohort {args.cohort} --day {args.day}\n"
                "Or run with --dry-run to test without a key.")

    if args.snapshot:
        snap_paths = {"custom": args.snapshot}
    else:
        snap_paths = find_snapshots(args.cohort)
    if not snap_paths:
        raise SystemExit(
            f"no snapshots found for cohort {args.cohort}. Run collector.py first:\n"
            f"  python3 collector.py --cohort {args.cohort} --dex all")

    calls = [0]
    per_launchpad = {}
    all_outcomes = {}
    for dex, path in sorted(snap_paths.items()):
        with open(path) as f:
            doc = json.load(f)
        pools = doc.get("pools", [])
        dex_key = doc.get("dex", dex)
        print(f"{dex_key}: evaluating {len(pools)} pools from {path}")
        outcomes = evaluate(pools, args.day, api_key, args.dry_run, calls)
        per_launchpad[dex_key] = summarise(outcomes)
        all_outcomes[dex_key] = outcomes
        s = per_launchpad[dex_key]
        print(f"  n={s['n']} censored={s['censored']} missing={s['missing']} "
              f"survived_1000={s['survived_1000']} rate_1000={s['rate_1000']} "
              f"CI95={s['wilson_ci_1000']}")

    # Censored vs matured: a cohort is matured for day N when no pool is censored.
    total_censored = sum(s["censored"] for s in per_launchpad.values())
    status = "censored" if total_censored else "matured"

    result = {
        "cohort": args.cohort,
        "day": args.day,
        "generated_at": utcnow().isoformat(),
        "status": status,
        "dry_run": args.dry_run,
        "evaluation": ("dry-run: outcomes derived from snapshot values, "
                       "no live re-check — NOT real data" if args.dry_run
                       else "live re-check via CoinGecko pool endpoint"),
        "thresholds_usd": config.THRESHOLDS_USD,
        "primary_threshold_usd": config.PRIMARY_THRESHOLD_USD,
        "rule": ("survives iff record exists at day N (+/-1d) AND "
                 "reserve_in_usd >= threshold AND trailing 24h volume > $0; "
                 "missing record/reserve/volume = failure"),
        "per_launchpad": per_launchpad,
        "note": ("Boop.fun: ~0 launches (pilot, 4 Dec 2026) — no cohort. "
                 "Pump.fun figures are a systematic sample (see snapshot "
                 "sampling metadata); Raydium LaunchLab and Meteora DBC "
                 "are full enumerations."),
        "outcomes": all_outcomes,
    }
    os.makedirs(config.RESULTS_DIR, exist_ok=True)
    out_path = os.path.join(config.RESULTS_DIR, f"{args.cohort}-day{args.day}.json")
    with open(out_path, "w") as f:
        json.dump(result, f, indent=2)
    print(f"results: {out_path} (status={status}, CoinGecko calls used: {calls[0]})")


if __name__ == "__main__":
    main()
