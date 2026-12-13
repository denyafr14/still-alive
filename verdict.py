"""Still Alive? — survival verdict for one Solana token mint.

Pure computation, no network, no key. server.py fetches the three CoinGecko
onchain responses and passes them here; capture_samples.py does the same for
the bundled samples, so live checks and samples share one verdict code path.

Inputs are the raw JSON bodies (or None when an endpoint 404s):
  token       GET /onchain/networks/solana/tokens/{mint}
  pools       GET /onchain/networks/solana/tokens/{mint}/pools
  info        GET /onchain/networks/solana/tokens/{mint}/info
  top_holders GET /onchain/networks/solana/tokens/{mint}/top_holders
  rpc         {"largest_accounts": [...], "supply": {...}} result values
              from Solana JSON-RPC getTokenLargestAccounts +
              getTokenSupply, or None. Fallback for the top-5 share
              only: the public RPC currently disables
              getTokenLargestAccounts (method limit 0, observed
              13 Dec 2026), so CoinGecko top_holders is primary.

Honesty rules (same as the study):
  - Survival rule: still indexed AND total reserve >= $1,000 AND 24h
    volume > $0. Missing reserve/volume counts as failure, never unknown.
  - "Not indexed" is a first-class verdict: the CoinGecko index is live,
    dead tokens vanish from it. Absence is evidence, not an error.
  - No invented values: a field the API does not return renders as
    "not available". No fake probability score — verdict + checklist +
    measured base rates only.
  - Age comes from the OLDEST INDEXED pool (pools endpoint caps at 20),
    labelled as such; it is not claimed to be the true launch time.
"""

from datetime import datetime, timezone

LAUNCHPADS = {
    "pump-fun": "Pump.fun",
    "meteora-dbc": "Meteora DBC",
    "raydium-launchlab": "Raydium LaunchLab",
    "boop-fun": "Boop.fun",
}

DEX_LABELS = dict(LAUNCHPADS, **{
    "raydium": "Raydium",
    "orca": "Orca",
    "meteora": "Meteora",
    "meteora-damm-v2": "Meteora DAMM v2",
    "pumpswap": "PumpSwap",
    "raydium-clmm": "Raydium CLMM",
    "meteora-dlmm": "Meteora DLMM",
    "orca-whirlpool": "Orca Whirlpool",
})

RESERVE_FLOOR_USD = 1000
DYING_FLOOR_USD = 100
DEV_HOLDING_FLAG_PCT = 10
TOP10_FLAG_PCT = 50

# Measured base rates from the cohort study (Oct 5-12, 2026 launches,
# collected 4 Dec 2026). Sources: data/results/2026-10-05-day30.json and
# ../DECAY.md. Per-launchpad pass rates are SURVIVORS-ONLY: the denominator
# is pools still in the index at day 30, not launches.
BASE_RATES = {
    "window": "Solana launchpad launches, Oct 5-12, 2026",
    "launched": 329700,
    "still_indexed_at_day30": 494,
    "with_real_liquidity_at_most": 241,
    "upper_bound_label": "≤ ~0.07%",
    "per_launchpad_survivors_only": [
        {"dex": "meteora-dbc", "label": "Meteora DBC", "passed": 15, "indexed": 44},
        {"dex": "pump-fun", "label": "Pump.fun", "passed": 3, "indexed": 6,
         "note": "small n"},
        {"dex": "raydium-launchlab", "label": "Raydium LaunchLab",
         "passed": 7, "indexed": 13},
    ],
    "caveat": ("Survivors-only: share of still-indexed pools passing at "
               "day 30, not cohort survival."),
}


def _num(value):
    """Coerce an API numeric (number or numeric string) to float, else None."""
    if value is None or isinstance(value, bool):
        return None
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def _attrs(doc):
    if not isinstance(doc, dict):
        return {}
    data = doc.get("data")
    if not isinstance(data, dict):
        return {}
    attrs = data.get("attributes")
    return attrs if isinstance(attrs, dict) else {}


def _parse_ts(value):
    if not value or not isinstance(value, str):
        return None
    try:
        return datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None


def _dex_id(pool):
    rel = pool.get("relationships") or {}
    dex = (rel.get("dex") or {}).get("data") or {}
    return dex.get("id")


def _pool_view(pool):
    attrs = pool.get("attributes") or {}
    volume = attrs.get("volume_usd") or {}
    change = attrs.get("price_change_percentage")
    change = change if isinstance(change, dict) else {}
    txns = attrs.get("transactions")
    txns_h24 = txns.get("h24") if isinstance(txns, dict) else None
    txns_h24 = txns_h24 if isinstance(txns_h24, dict) else {}
    return {
        "name": attrs.get("name"),
        "address": attrs.get("address"),
        "dex_id": _dex_id(pool),
        "dex_label": DEX_LABELS.get(_dex_id(pool), _dex_id(pool)),
        "created_at": attrs.get("pool_created_at"),
        "reserve_in_usd": _num(attrs.get("reserve_in_usd")),
        "reserve_share_percentage": None,  # filled in compute_verdict
        "volume_h24_usd": _num(volume.get("h24")) if isinstance(volume, dict) else None,
        "fdv_usd": _num(attrs.get("fdv_usd")),
        "price_change_percentage": {
            "h1": _num(change.get("h1")),
            "h6": _num(change.get("h6")),
            "h24": _num(change.get("h24")),
        },
        "transactions_h24": {
            "buys": _num(txns_h24.get("buys")),
            "sells": _num(txns_h24.get("sells")),
            "buyers": _num(txns_h24.get("buyers")),
            "sellers": _num(txns_h24.get("sellers")),
            "unique_traders": _num(txns_h24.get("unique_traders")),
        },
    }


def _fmt_usd(value):
    if value is None:
        return "not available"
    if value >= 1_000_000:
        return f"${value / 1_000_000:,.2f}M"
    if value >= 1_000:
        return f"${value:,.0f}"
    if value >= 1:
        return f"${value:,.2f}"
    if value > 0:
        return f"${value:.4f}"
    return "$0"


def _fmt_pct(value):
    if value is None:
        return "not available"
    return f"{value:.1f}%" if value < 100 else f"{value:,.0f}%"


def _short(addr):
    if not addr or not isinstance(addr, str) or len(addr) <= 12:
        return addr
    return f"{addr[:4]}…{addr[-4:]}"


def _check(item_id, label, state, value, note=None):
    return {"id": item_id, "label": label, "state": state,
            "value": value, "note": note}


def _top_shares(top_holders_doc, rpc_doc):
    """(top1 %, top5 %, source) concentration, one decimal, or Nones.

    Primary: CoinGecko top_holders percentages (rank order). Fallback:
    Solana RPC largest token accounts over total supply. Either way the
    share includes pool vaults, so it is an upper bound on wallet
    concentration and is labelled as such in the UI.
    """
    attrs = _attrs(top_holders_doc)
    listed = attrs.get("holders")
    if isinstance(listed, list) and listed:
        pcts = []
        for entry in listed:
            if isinstance(entry, dict):
                pct = _num(entry.get("percentage"))
                if pct is not None:
                    pcts.append(pct)
        if pcts:
            return (round(min(100.0, pcts[0]), 1),
                    round(min(100.0, sum(pcts[:5])), 1),
                    "coingecko")
    if isinstance(rpc_doc, dict):
        largest = rpc_doc.get("largest_accounts")
        supply = rpc_doc.get("supply")
        supply_ui = _ui_amount(supply) if isinstance(supply, dict) else None
        if isinstance(largest, list) and largest and supply_ui:
            amounts = sorted(
                (a for a in (_ui_amount(e) for e in largest
                             if isinstance(e, dict)) if a is not None),
                reverse=True)
            if amounts:
                return (round(min(100.0, amounts[0] / supply_ui * 100), 1),
                        round(min(100.0, sum(amounts[:5]) / supply_ui * 100), 1),
                        "solana-rpc")
    return None, None, None


def _ui_amount(entry):
    """uiAmount from an RPC token amount object, else amount / 10^decimals."""
    if not isinstance(entry, dict):
        return None
    ui = _num(entry.get("uiAmount"))
    if ui is not None:
        return ui
    amount = _num(entry.get("amount"))
    decimals = _num(entry.get("decimals"))
    if amount is None or decimals is None:
        return None
    return amount / (10 ** decimals)


def _image_url(token, info):
    """Token image: token doc first, then info image_url, then the
    info image object's large variant. None when CoinGecko has none."""
    for value in (token.get("image_url"), info.get("image_url")):
        if isinstance(value, str) and value.strip():
            return value
    image = info.get("image")
    if isinstance(image, dict):
        large = image.get("large")
        if isinstance(large, str) and large.strip():
            return large
    return None


def compute_verdict(mint, token_doc, pools_doc, info_doc, checked_at=None,
                    top_holders_doc=None, rpc_doc=None):
    """Build the verdict object for one mint from raw CoinGecko responses.

    token_doc / pools_doc / info_doc / top_holders_doc: parsed JSON
    bodies, or None if the endpoint returned 404. rpc_doc: Solana RPC
    largest-accounts + supply result values, or None. checked_at: aware
    datetime (defaults to now UTC).
    """
    now = checked_at or datetime.now(timezone.utc)
    token = _attrs(token_doc)
    info = _attrs(info_doc)
    raw_pools = []
    if isinstance(pools_doc, dict) and isinstance(pools_doc.get("data"), list):
        raw_pools = [p for p in pools_doc["data"] if isinstance(p, dict)]
    pools = [_pool_view(p) for p in raw_pools]

    indexed = bool(token) and len(pools) > 0

    volume = token.get("volume_usd") or {}
    reserve = _num(token.get("total_reserve_in_usd"))
    volume_h24 = _num(volume.get("h24")) if isinstance(volume, dict) else None

    # --- status tier (exact study rule; missing = failure) ---
    if not indexed:
        status = "not-indexed"
    elif reserve is not None and reserve >= RESERVE_FLOOR_USD \
            and volume_h24 is not None and volume_h24 > 0:
        status = "alive"
    elif reserve is not None and reserve >= DYING_FLOOR_USD:
        # $100-$1,000 reserve, or zombie liquidity (reserve present,
        # no 24h volume / volume missing).
        status = "dying"
    else:
        status = "dead"

    # --- pools: main (max reserve) and oldest indexed ---
    main_pool = None
    oldest_pool = None
    age_days = None
    if pools:
        main_pool = max(pools, key=lambda p: p["reserve_in_usd"] or 0)
        dated = [(p, _parse_ts(p["created_at"])) for p in pools]
        dated = [(p, t) for p, t in dated if t is not None]
        if dated:
            oldest_pool, oldest_at = min(dated, key=lambda pt: pt[1])
            age_days = max(0.0, (now - oldest_at).total_seconds() / 86400)

    # Share of the indexed pools' reserve (token total can disagree with
    # pool reserves, so the pool sum is the honest denominator).
    pools_reserve = 0.0
    for pool in pools:  # naive order, matches worker.js reduce exactly
        pools_reserve += pool["reserve_in_usd"] or 0
    for pool in pools:
        if pools_reserve > 0 and pool["reserve_in_usd"] is not None:
            pool["reserve_share_percentage"] = \
                pool["reserve_in_usd"] / pools_reserve * 100

    # Three biggest pools by reserve (stable order on ties, matching
    # worker.js). Compact view for the card; main_pool stays full.
    top_pools = [
        {
            "dex_id": pool["dex_id"],
            "dex_label": pool["dex_label"],
            "address": pool["address"],
            "reserve_in_usd": pool["reserve_in_usd"],
            "reserve_share_percentage": pool["reserve_share_percentage"],
        }
        for pool in sorted(
            pools, key=lambda p: p["reserve_in_usd"] or 0, reverse=True)[:3]
    ]

    origin = None
    if oldest_pool is not None:
        origin = {
            "dex_id": oldest_pool["dex_id"],
            "dex_label": oldest_pool["dex_label"],
            "is_launchpad": oldest_pool["dex_id"] in LAUNCHPADS,
            "oldest_pool_created_at": oldest_pool["created_at"],
            "age_days": round(age_days, 2) if age_days is not None else None,
            "pools_returned": len(pools),
            "pools_capped": len(pools) >= 20,
        }

    # --- launchpad graduation (token doc first, info doc fallback) ---
    launchpad = None
    for source in (token, info):
        details = source.get("launchpad_details")
        if isinstance(details, dict) and details:
            launchpad = {
                "graduation_percentage": _num(details.get("graduation_percentage")),
                "completed": details.get("completed"),
                "completed_at": details.get("completed_at"),
                "migrated_destination_pool_address":
                    details.get("migrated_destination_pool_address"),
            }
            break

    # --- age milestone ---
    if status == "not-indexed":
        milestone = "Not in the index"
    elif age_days is None:
        milestone = "Age not available from indexed pools"
    elif age_days < 1:
        milestone = "Newborn, untested"
    elif status == "alive" and age_days >= 30:
        milestone = "Survived day 30"
    elif status == "alive" and age_days >= 7:
        milestone = "Survived day 7"
    elif status == "alive":
        milestone = "Alive, day 7 still ahead"
    elif age_days >= 30:
        milestone = "Reached day 30 without real liquidity"
    elif age_days >= 7:
        milestone = "Past day 7, liquidity gone"
    else:
        milestone = "Liquidity already gone before day 7"

    # --- checklist ---
    checklist = []
    checklist.append(_check(
        "indexed", "Still indexed by CoinGecko",
        "pass" if indexed else "fail",
        "yes" if indexed else "no",
        None if indexed else
        "Dead tokens vanish from the index."))
    if reserve is None:
        checklist.append(_check(
            "liquidity", "Liquidity >= $1,000", "na", "not available",
            "Missing data fails the rule."))
    else:
        checklist.append(_check(
            "liquidity", "Liquidity >= $1,000",
            "pass" if reserve >= RESERVE_FLOOR_USD else "fail",
            _fmt_usd(reserve) + " total reserve"))
    if volume_h24 is None:
        checklist.append(_check(
            "volume", "24h volume > $0", "na", "not available",
            "Missing data fails the rule."))
    else:
        checklist.append(_check(
            "volume", "24h volume > $0",
            "pass" if volume_h24 > 0 else "fail",
            _fmt_usd(volume_h24) + " in 24h",
            "Parked money, no trades."
            if volume_h24 == 0 and reserve is not None
            and reserve >= DYING_FLOOR_USD else None))

    def authority_check(item_id, label, field):
        # CoinGecko returns "no" when the authority is renounced/absent,
        # otherwise the authority address (observed live 13 Dec 2026).
        if field not in info:
            return _check(item_id, label, "na", "not available")
        value = info.get(field)
        if value is None or (isinstance(value, str)
                             and value.strip().lower() == "no"):
            return _check(item_id, label, "pass", "renounced")
        shown = "active" if (isinstance(value, str)
                             and value.strip().lower() == "yes") \
            else f"active ({_short(value)})"
        return _check(item_id, label, "fail", shown,
                      "Authority can still freeze accounts."
                      if field == "freeze_authority" else
                      "Authority can still mint new supply.")

    checklist.append(authority_check(
        "mint_authority", "Mint authority renounced", "mint_authority"))
    checklist.append(authority_check(
        "freeze_authority", "Freeze authority renounced", "freeze_authority"))

    # CoinGecko returns "yes" / "no" / "unknown" (observed live); accept
    # booleans too. "unknown" is reported as unknown, never as a pass.
    honeypot = info.get("is_honeypot")
    if honeypot is True or (isinstance(honeypot, str)
                            and honeypot.strip().lower() == "yes"):
        checklist.append(_check(
            "honeypot", "Not flagged as honeypot", "fail",
            "flagged by CoinGecko"))
    elif honeypot is False or (isinstance(honeypot, str)
                               and honeypot.strip().lower() == "no"):
        checklist.append(_check(
            "honeypot", "Not flagged as honeypot", "pass", "not flagged"))
    elif isinstance(honeypot, str) and honeypot.strip():
        checklist.append(_check(
            "honeypot", "Not flagged as honeypot", "na",
            honeypot.strip().lower(),
            "Not classified by CoinGecko."))
    else:
        checklist.append(_check(
            "honeypot", "Not flagged as honeypot", "na", "not available"))

    dev_pct = _num(info.get("developer_holding_percentage"))
    if dev_pct is None:
        checklist.append(_check(
            "dev_holding", "Developer holding <= 10%", "na", "not available"))
    else:
        checklist.append(_check(
            "dev_holding", "Developer holding <= 10%",
            "fail" if dev_pct > DEV_HOLDING_FLAG_PCT else "pass",
            _fmt_pct(dev_pct) + " held by developer"))

    holders = info.get("holders") if isinstance(info.get("holders"), dict) else {}
    distribution = holders.get("distribution_percentage")
    top10_pct = None
    if isinstance(distribution, dict):
        top10_pct = _num(distribution.get("top_10"))
    elif distribution is not None:
        top10_pct = _num(distribution)
    if top10_pct is None:
        checklist.append(_check(
            "holder_concentration", "Top-10 holders <= 50%", "na",
            "not available"))
    else:
        checklist.append(_check(
            "holder_concentration", "Top-10 holders <= 50%",
            "fail" if top10_pct > TOP10_FLAG_PCT else "pass",
            _fmt_pct(top10_pct) + " in top 10 wallets"))

    gt_score = _num(info.get("gt_score"))
    gt_details_raw = info.get("gt_score_details")
    gt_details = None
    if isinstance(gt_details_raw, dict) and gt_details_raw:
        gt_details = {key: _num(gt_details_raw.get(key)) for key in
                      ("pool", "transaction", "creation", "info", "holders")}

    distribution_detail = None
    if isinstance(distribution, dict) and distribution:
        distribution_detail = {
            key: _num(distribution.get(key))
            for key in ("top_10", "11_20", "21_40", "rest")}

    dev_address = info.get("developer_address")
    if not isinstance(dev_address, str) or not dev_address.strip():
        dev_address = None
    developer = None
    if dev_address is not None or dev_pct is not None:
        developer = {
            "address": dev_address,
            "address_short": _short(dev_address),
            "holding_percentage": dev_pct,
        }

    websites = info.get("websites")
    websites = [w for w in websites
                if isinstance(w, str) and w.strip()] \
        if isinstance(websites, list) else []
    socials = {
        "websites": websites,
        "twitter_handle": info.get("twitter_handle")
            if isinstance(info.get("twitter_handle"), str)
            and info.get("twitter_handle").strip() else None,
        "telegram_handle": info.get("telegram_handle")
            if isinstance(info.get("telegram_handle"), str)
            and info.get("telegram_handle").strip() else None,
        "discord_url": info.get("discord_url")
            if isinstance(info.get("discord_url"), str)
            and info.get("discord_url").strip() else None,
        "farcaster_url": info.get("farcaster_url")
            if isinstance(info.get("farcaster_url"), str)
            and info.get("farcaster_url").strip() else None,
        "zora_url": info.get("zora_url")
            if isinstance(info.get("zora_url"), str)
            and info.get("zora_url").strip() else None,
    }
    if not any(socials.values()):
        socials = None

    # --- depth ratios (derived; only when the denominator is real) ---
    market_cap = _num(token.get("market_cap_usd"))
    liquidity_to_mcap = None
    if reserve is not None and market_cap is not None and market_cap > 0:
        liquidity_to_mcap = reserve / market_cap * 100
    volume_to_liquidity = None
    if volume_h24 is not None and reserve is not None and reserve > 0:
        volume_to_liquidity = volume_h24 / reserve

    top1_pct, top5_pct, top5_source = _top_shares(top_holders_doc, rpc_doc)

    return {
        "mint": mint,
        "checked_at": now.astimezone(timezone.utc).isoformat()
                      .replace("+00:00", "Z"),
        "status": status,
        "status_label": {
            "alive": "ALIVE",
            "dying": "DYING",
            "dead": "DEAD",
            "not-indexed": "NOT INDEXED",
        }[status],
        "milestone": milestone,
        "rule": ("Alive = still indexed + reserve >= $1,000 + traded in "
                 "24h. Missing data fails."),
        "token": {
            "name": token.get("name"),
            "symbol": token.get("symbol"),
            "image_url": _image_url(token, info),
            "price_usd": _num(token.get("price_usd")),
            "fdv_usd": _num(token.get("fdv_usd")),
            "market_cap_usd": _num(token.get("market_cap_usd")),
        } if token else None,
        "origin": origin,
        "launchpad": launchpad,
        "liquidity": {
            "total_reserve_in_usd": reserve,
            "volume_h24_usd": volume_h24,
            "liquidity_to_mcap_percentage": liquidity_to_mcap,
            "volume_to_liquidity": volume_to_liquidity,
            "main_pool": main_pool,
            "top_pools": top_pools,
            "pools_returned": len(pools),
        },
        "holders": {
            "count": holders.get("count"),
            "top1_accounts_percentage": top1_pct,
            "top5_accounts_percentage": top5_pct,
            "top5_source": top5_source,
            "top10_percentage": top10_pct,
            "distribution_percentage": distribution_detail,
            "last_updated": holders.get("last_updated"),
        } if holders or top5_pct is not None else None,
        "developer": developer,
        "socials": socials,
        "gt_score": {
            "score": gt_score,
            "details": gt_details,
            "label": "CoinGecko GT score (CoinGecko's own score, not ours)",
        } if gt_score is not None else None,
        "checklist": checklist,
        "base_rates": BASE_RATES,
        "attribution": "Data by CoinGecko API",
    }
