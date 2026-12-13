"""Capture the three bundled sample verdicts for the Still Alive? checker.

Usage:
    COINGECKO_API_KEY=... python3 capture_samples.py
    COINGECKO_API_KEY=... python3 capture_samples.py --fresh-mint <mint>

Fetches the CoinGecko token endpoints (+ Solana RPC fallback) per mint, computes
the verdict through verdict.compute_verdict (the exact code path the live
/api/check route uses), and writes public/sample-checks.json with the
computed verdict plus the raw API responses, so the checker page can render
real sample verdicts on static hosting or without a key. Samples are
labelled with their capture time in the UI.

The key is read from the environment only and is never written anywhere.
"""

import argparse
import json
import os
import sys
from datetime import datetime, timezone

import server as server_module
import verdict as verdict_module

ROOT = os.path.dirname(os.path.abspath(__file__))
OUTPUT_PATH = os.path.join(ROOT, "public", "sample-checks.json")

BONK_MINT = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263"
ZOMBIE_MINT = "5eXEFwU23bq2EKr5RXLzgBVJHtr7ZcCpRtDq7a6Epump"
# Fresh launchpad token from the Dec 7, 2026 forward-cohort snapshot
# (data/snapshots/2026-12-07/meteora-dbc-2026-12-07.json).
DEFAULT_FRESH_MINT = "GUbr6aE38J3Gn3c6kVgfk3o6M7bPKpLy5J5APYvCbX7a"


def capture(mint, key, now):
    base = f"/onchain/networks/solana/tokens/{mint}"
    token = server_module.fetch_coingecko(base, key)
    pools = server_module.fetch_coingecko(base + "/pools", key)
    info = server_module.fetch_coingecko(base + "/info", key)
    top_holders = server_module.fetch_coingecko(base + "/top_holders", key)
    rpc = server_module.fetch_solana_rpc(mint)
    result = verdict_module.compute_verdict(
        mint, token, pools, info, checked_at=now,
        top_holders_doc=top_holders, rpc_doc=rpc)
    return result, {"token": token, "pools": pools, "info": info,
                    "top_holders": top_holders, "rpc": rpc}


def main():
    ap = argparse.ArgumentParser(description="Capture checker sample verdicts")
    ap.add_argument("--fresh-mint", default=DEFAULT_FRESH_MINT,
                    help="fresh launchpad mint for the third sample")
    args = ap.parse_args()

    key = os.environ.get("COINGECKO_API_KEY", "").strip()
    if not key:
        raise SystemExit("COINGECKO_API_KEY is not set; export it first "
                         "(see .env.example).")

    now = datetime.now(timezone.utc)
    plan = [
        ("BONK — the survivor", BONK_MINT),
        ("Zombie — liquidity, no trades", ZOMBIE_MINT),
        ("Fresh launch — Dec 7 cohort", args.fresh_mint),
    ]
    samples = []
    for label, mint in plan:
        result, raw = capture(mint, key, now)
        liq = result["liquidity"]
        print(f"{label}: {mint} -> {result['status']} "
              f"(reserve={liq['total_reserve_in_usd']}, "
              f"volume_h24={liq['volume_h24_usd']})")
        samples.append({
            "label": label,
            "mint": mint,
            "verdict": result,
            "raw": raw,
        })

    doc = {
        "captured_at": now.isoformat().replace("+00:00", "Z"),
        "note": ("Real CoinGecko responses captured with capture_samples.py; "
                 "verdicts computed by verdict.py, the same code path as "
                 "live /api/check. Data by CoinGecko API."),
        "samples": samples,
    }
    with open(OUTPUT_PATH, "w") as f:
        json.dump(doc, f, indent=2)
        f.write("\n")
    print(f"wrote {OUTPUT_PATH} ({os.path.getsize(OUTPUT_PATH)} bytes)")


if __name__ == "__main__":
    main()
