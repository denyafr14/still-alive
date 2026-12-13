/* Still Alive? checker backend — Cloudflare Worker.
 *
 * Port of server.py's /api/check + verdict.py, so the hosted demo can run
 * live checks: the page is static, CoinGecko sends no CORS headers, and
 * the API key must never reach the browser. This worker holds the key as
 * an env secret (COINGECKO_API_KEY) and proxies CoinGecko onchain
 * endpoints per check. Response JSON is identical in shape to server.py's
 * /api/check, so public/check.js consumes it unchanged.
 *
 * Routes:
 *   GET /api/health           {"ok": true, "checker": "live"|"no-key"}
 *   GET /api/check?mint=...   survival verdict for one Solana token mint
 *   GET /api/compare?q=...    same-name tokens side by side (name search,
 *                             deduped by mint, ranked by total reserve,
 *                             same verdict rule per token; no exit test)
 *   GET /api/wallet?owner=... token mints held by a wallet (read-only;
 *                             the page connects a wallet only to read
 *                             its public key, never to sign anything)
 *
 * Public read-only demo endpoint: CORS open, 60s per-mint cache, and a
 * best-effort per-IP rate limit (20 checks/minute) to protect the key's
 * quota. Cache and limiter live in isolate memory — Cloudflare isolates
 * are ephemeral and per-datacenter, so both are approximations, not
 * guarantees. The key is read from env only: never logged, never in a
 * response, never in this file.
 *
 * Honesty rules (same as verdict.py / the study):
 *   - Survival rule: still indexed AND total reserve >= $1,000 AND 24h
 *     volume > $0. Missing reserve/volume counts as failure.
 *   - "Not indexed" is a first-class verdict, not an error.
 *   - No invented values; absent fields render as "not available".
 *   - Age comes from the OLDEST INDEXED pool (endpoint caps at 20).
 */

const CG_BASE = "https://pro-api.coingecko.com/api/v3";
const SOLANA_RPC = "https://api.mainnet-beta.solana.com";
// Wallet reads try these in order. getTokenAccountsByOwner works on the
// primary endpoint (verified live 13 Dec 2026, unlike
// getTokenLargestAccounts which is rate-limited to zero there).
const SOLANA_RPC_ENDPOINTS = [
  "https://api.mainnet-beta.solana.com",
  "https://api.mainnet.solana.com",
  "https://solana-rpc.publicnode.com",
  "https://solana-mainnet.g.alchemy.com/v2/demo",
  "https://solana.api.onfinality.io/public",
  "https://solana-mainnet.public.blastapi.io",
];
const TOKEN_PROGRAMS = [
  "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",  // SPL Token
  "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",  // Token-2022
];
const RPC_TIMEOUT_MS = 8_000;
const MINT_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const CACHE_TTL_MS = 60_000;
const COMPARE_CACHE_TTL_MS = 300_000;
const COMPARE_CANDIDATES = 12;
const COMPARE_RESULTS = 8;
const COMPARE_RATE_COST = 6;
const QUOTE_MINTS = new Set([
  "So11111111111111111111111111111111111111112",  // wrapped SOL
  "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",  // USDC
  "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB",  // USDT
]);
const FETCH_TIMEOUT_MS = 15_000;
const RATE_LIMIT_PER_MINUTE = 20;

const LAUNCHPADS = {
  "pump-fun": "Pump.fun",
  "meteora-dbc": "Meteora DBC",
  "raydium-launchlab": "Raydium LaunchLab",
  "boop-fun": "Boop.fun",
};

const DEX_LABELS = {
  ...LAUNCHPADS,
  "raydium": "Raydium",
  "orca": "Orca",
  "meteora": "Meteora",
  "meteora-damm-v2": "Meteora DAMM v2",
  "pumpswap": "PumpSwap",
  "raydium-clmm": "Raydium CLMM",
  "meteora-dlmm": "Meteora DLMM",
  "orca-whirlpool": "Orca Whirlpool",
};

const RESERVE_FLOOR_USD = 1000;
const DYING_FLOOR_USD = 100;
const DEV_HOLDING_FLAG_PCT = 10;
const TOP10_FLAG_PCT = 50;

// Measured base rates from the cohort study (Oct 5-12, 2026 launches,
// collected 4 Dec 2026). Sources: data/results/2026-10-05-day30.json and
// ../DECAY.md. Per-launchpad pass rates are SURVIVORS-ONLY: the denominator
// is pools still in the index at day 30, not launches.
const BASE_RATES = {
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
  "caveat": ("Survivors-only: share of still-indexed pools passing at " +
             "day 30, not cohort survival."),
};

/* ------------------------------------------------------------------ */
/* verdict computation (port of verdict.py)                            */
/* ------------------------------------------------------------------ */

function isDict(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function get(obj, key) {
  return isDict(obj) && key in obj ? obj[key] : null;
}

// Coerce an API numeric (number or numeric string) to a number, else null.
function num(value) {
  if (value === null || value === undefined || typeof value === "boolean") {
    return null;
  }
  if (typeof value === "number") return Number.isNaN(value) ? null : value;
  if (typeof value === "string") {
    if (value.trim() === "") return null;
    const parsed = Number(value);
    return Number.isNaN(parsed) ? null : parsed;
  }
  return null;
}

function attrs(doc) {
  if (!isDict(doc)) return {};
  const data = doc.data;
  if (!isDict(data)) return {};
  return isDict(data.attributes) ? data.attributes : {};
}

function parseTs(value) {
  if (!value || typeof value !== "string") return null;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? null : ms;
}

function dexId(pool) {
  const rel = isDict(pool.relationships) ? pool.relationships : {};
  const dex = isDict(rel.dex) ? rel.dex : {};
  const data = isDict(dex.data) ? dex.data : {};
  return get(data, "id");
}

function poolView(pool) {
  const a = isDict(pool.attributes) ? pool.attributes : {};
  const volume = isDict(a.volume_usd) ? a.volume_usd : null;
  const change = isDict(a.price_change_percentage)
    ? a.price_change_percentage : {};
  const txns = isDict(a.transactions) ? a.transactions : {};
  const txnsH24 = isDict(txns.h24) ? txns.h24 : {};
  const id = dexId(pool);
  return {
    "name": get(a, "name"),
    "address": get(a, "address"),
    "dex_id": id,
    "dex_label": id in DEX_LABELS ? DEX_LABELS[id] : id,
    "created_at": get(a, "pool_created_at"),
    "reserve_in_usd": num(get(a, "reserve_in_usd")),
    "reserve_share_percentage": null, // filled in computeVerdict
    "volume_h24_usd": volume ? num(get(volume, "h24")) : null,
    "fdv_usd": num(get(a, "fdv_usd")),
    "price_change_percentage": {
      "h1": num(get(change, "h1")),
      "h6": num(get(change, "h6")),
      "h24": num(get(change, "h24")),
    },
    "transactions_h24": {
      "buys": num(get(txnsH24, "buys")),
      "sells": num(get(txnsH24, "sells")),
      "buyers": num(get(txnsH24, "buyers")),
      "sellers": num(get(txnsH24, "sellers")),
      "unique_traders": num(get(txnsH24, "unique_traders")),
    },
  };
}

// Python's format() rounds half-to-even on the exact binary double; JS
// toFixed/Intl round half-up, and scaling by 10**digits first introduces
// its own binary error (9.65 * 10 === 96.4999...). So: take the exact
// decimal expansion via toFixed(20), then round that string half-to-even.
// Checklist strings then match verdict.py digit for digit.
function fmtFixed(value, digits, group) {
  const abs = Math.abs(value);
  if (abs >= 1e21) { // toFixed switches to exponential; unreachable here
    return (value < 0 ? "-" : "") +
      abs.toLocaleString("en-US", {maximumFractionDigits: digits});
  }
  const [intPart, fracPart = ""] = abs.toFixed(20).split(".");
  const kept = fracPart.slice(0, digits).padEnd(digits, "0");
  const rest = fracPart.slice(digits);
  let roundUp = false;
  if (rest[0] > "5" || (rest[0] === "5" && /[1-9]/.test(rest.slice(1)))) {
    roundUp = true;
  } else if (rest[0] === "5") { // exact tie: half-to-even
    const lastKept = digits ? kept[digits - 1] : intPart[intPart.length - 1];
    roundUp = Number(lastKept) % 2 === 1;
  }
  let combined = intPart + kept;
  if (roundUp) {
    const digitsArr = combined.split("");
    let i = digitsArr.length - 1;
    while (i >= 0 && digitsArr[i] === "9") digitsArr[i--] = "0";
    if (i < 0) digitsArr.unshift("1");
    else digitsArr[i] = String(Number(digitsArr[i]) + 1);
    combined = digitsArr.join("");
  }
  let outInt = digits ? combined.slice(0, -digits) : combined;
  const outFrac = digits ? "." + combined.slice(-digits) : "";
  if (group) outInt = outInt.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return (value < 0 ? "-" : "") + outInt + outFrac;
}

function fmtUsd(value) {
  if (value === null) return "not available";
  if (value >= 1_000_000) return "$" + fmtFixed(value / 1_000_000, 2, true) + "M";
  if (value >= 1_000) return "$" + fmtFixed(value, 0, true);
  if (value >= 1) return "$" + fmtFixed(value, 2, true);
  if (value > 0) return "$" + fmtFixed(value, 4, false);
  return "$0";
}

function fmtPct(value) {
  if (value === null) return "not available";
  return value < 100 ? fmtFixed(value, 1, false) + "%"
                     : fmtFixed(value, 0, true) + "%";
}

function shortAddr(addr) {
  if (!addr || typeof addr !== "string" || addr.length <= 12) return addr;
  return addr.slice(0, 4) + "…" + addr.slice(-4);
}

function check(itemId, label, state, value, note = null) {
  return {"id": itemId, "label": label, "state": state,
          "value": value, "note": note};
}

// uiAmount from an RPC token amount object, else amount / 10^decimals.
function uiAmount(entry) {
  if (!isDict(entry)) return null;
  const ui = num(get(entry, "uiAmount"));
  if (ui !== null) return ui;
  const amount = num(get(entry, "amount"));
  const decimals = num(get(entry, "decimals"));
  if (amount === null || decimals === null) return null;
  return amount / (10 ** decimals);
}

// [top1 %, top5 %, source] concentration, one decimal, or nulls.
// Primary: CoinGecko top_holders percentages (rank order). Fallback:
// Solana RPC largest token accounts over total supply. Either way the
// share includes pool vaults, so it is an upper bound on wallet
// concentration and is labelled as such in the UI. Rounding matches
// verdict.py round(x, 1) via fmtFixed half-to-even.
function topShares(topHoldersDoc, rpcDoc) {
  const listed = get(attrs(topHoldersDoc), "holders");
  if (Array.isArray(listed) && listed.length > 0) {
    const pcts = [];
    for (const entry of listed) {
      if (isDict(entry)) {
        const pct = num(get(entry, "percentage"));
        if (pct !== null) pcts.push(pct);
      }
    }
    if (pcts.length > 0) {
      return [Number(fmtFixed(Math.min(100, pcts[0]), 1, false)),
              Number(fmtFixed(
                Math.min(100, pcts.slice(0, 5).reduce((s, p) => s + p, 0)),
                1, false)),
              "coingecko"];
    }
  }
  if (isDict(rpcDoc)) {
    const largest = get(rpcDoc, "largest_accounts");
    const supply = get(rpcDoc, "supply");
    const supplyUi = isDict(supply) ? uiAmount(supply) : null;
    if (Array.isArray(largest) && largest.length > 0 && supplyUi) {
      const amounts = largest
        .filter(isDict)
        .map(uiAmount)
        .filter((a) => a !== null)
        .sort((a, b) => b - a);
      if (amounts.length > 0) {
        return [Number(fmtFixed(
                  Math.min(100, amounts[0] / supplyUi * 100), 1, false)),
                Number(fmtFixed(
                  Math.min(100, amounts.slice(0, 5)
                    .reduce((s, a) => s + a, 0) / supplyUi * 100),
                  1, false)),
                "solana-rpc"];
      }
    }
  }
  return [null, null, null];
}

// Match Python datetime.isoformat() shape: microseconds (6 digits) when
// nonzero, omitted when zero, "Z" suffix. JS Dates carry milliseconds, so
// the last three microsecond digits are always zero here.
function isoZ(date) {
  const base = date.toISOString().slice(0, 19);
  const ms = date.getUTCMilliseconds();
  return ms ? base + "." + String(ms).padStart(3, "0") + "000Z" : base + "Z";
}


function imageUrl(token, info) {
  for (const value of [get(token, "image_url"), get(info, "image_url")]) {
    if (typeof value === "string" && value.trim()) return value;
  }
  const image = get(info, "image");
  const large = image && typeof image === "object" ? image.large : null;
  return typeof large === "string" && large.trim() ? large : null;
}

export function computeVerdict(mint, tokenDoc, poolsDoc, infoDoc,
                               checkedAt = new Date(),
                               topHoldersDoc = null, rpcDoc = null) {
  const now = checkedAt;
  const token = attrs(tokenDoc);
  const info = attrs(infoDoc);
  let rawPools = [];
  if (isDict(poolsDoc) && Array.isArray(poolsDoc.data)) {
    rawPools = poolsDoc.data.filter(isDict);
  }
  const pools = rawPools.map(poolView);

  const indexed = Object.keys(token).length > 0 && pools.length > 0;

  const volume = isDict(token.volume_usd) ? token.volume_usd : null;
  const reserve = num(get(token, "total_reserve_in_usd"));
  const volumeH24 = volume ? num(get(volume, "h24")) : null;

  // --- status tier (exact study rule; missing = failure) ---
  let status;
  if (!indexed) {
    status = "not-indexed";
  } else if (reserve !== null && reserve >= RESERVE_FLOOR_USD &&
             volumeH24 !== null && volumeH24 > 0) {
    status = "alive";
  } else if (reserve !== null && reserve >= DYING_FLOOR_USD) {
    // $100-$1,000 reserve, or zombie liquidity (reserve present,
    // no 24h volume / volume missing).
    status = "dying";
  } else {
    status = "dead";
  }

  // --- pools: main (max reserve) and oldest indexed ---
  let mainPool = null;
  let oldestPool = null;
  let ageDays = null;
  if (pools.length > 0) {
    mainPool = pools.reduce((best, p) =>
      (p.reserve_in_usd || 0) > (best.reserve_in_usd || 0) ? p : best);
    const dated = pools
      .map((p) => [p, parseTs(p.created_at)])
      .filter(([, t]) => t !== null);
    if (dated.length > 0) {
      const [pool, at] = dated.reduce((best, cur) =>
        cur[1] < best[1] ? cur : best);
      oldestPool = pool;
      ageDays = Math.max(0, (now.getTime() - at) / 86_400_000);
    }
  }

  // Share of the indexed pools' reserve (token total can disagree with
  // pool reserves, so the pool sum is the honest denominator).
  const poolsReserve = pools.reduce(
    (sum, p) => sum + (p.reserve_in_usd || 0), 0);
  for (const pool of pools) {
    if (poolsReserve > 0 && pool.reserve_in_usd !== null) {
      pool.reserve_share_percentage =
        pool.reserve_in_usd / poolsReserve * 100;
    }
  }

  // Three biggest pools by reserve (stable order on ties, matching
  // verdict.py). Compact view for the card; mainPool stays full.
  const topPools = [...pools]
    .sort((a, b) => (b.reserve_in_usd || 0) - (a.reserve_in_usd || 0))
    .slice(0, 3)
    .map((pool) => ({
      "dex_id": pool.dex_id,
      "dex_label": pool.dex_label,
      "address": pool.address,
      "reserve_in_usd": pool.reserve_in_usd,
      "reserve_share_percentage": pool.reserve_share_percentage,
    }));

  let origin = null;
  if (oldestPool !== null) {
    origin = {
      "dex_id": oldestPool.dex_id,
      "dex_label": oldestPool.dex_label,
      "is_launchpad": oldestPool.dex_id in LAUNCHPADS,
      "oldest_pool_created_at": oldestPool.created_at,
      "age_days": ageDays !== null
        ? Number(fmtFixed(ageDays, 2, false)) : null,
      "pools_returned": pools.length,
      "pools_capped": pools.length >= 20,
    };
  }

  // --- launchpad graduation (token doc first, info doc fallback) ---
  let launchpad = null;
  for (const source of [token, info]) {
    const details = source.launchpad_details;
    if (isDict(details) && Object.keys(details).length > 0) {
      launchpad = {
        "graduation_percentage": num(get(details, "graduation_percentage")),
        "completed": get(details, "completed"),
        "completed_at": get(details, "completed_at"),
        "migrated_destination_pool_address":
          get(details, "migrated_destination_pool_address"),
      };
      break;
    }
  }

  // --- age milestone ---
  let milestone;
  if (status === "not-indexed") {
    milestone = "Not in the index";
  } else if (ageDays === null) {
    milestone = "Age not available from indexed pools";
  } else if (ageDays < 1) {
    milestone = "Newborn, untested";
  } else if (status === "alive" && ageDays >= 30) {
    milestone = "Survived day 30";
  } else if (status === "alive" && ageDays >= 7) {
    milestone = "Survived day 7";
  } else if (status === "alive") {
    milestone = "Alive, day 7 still ahead";
  } else if (ageDays >= 30) {
    milestone = "Reached day 30 without real liquidity";
  } else if (ageDays >= 7) {
    milestone = "Past day 7, liquidity gone";
  } else {
    milestone = "Liquidity already gone before day 7";
  }

  // --- checklist ---
  const checklist = [];
  checklist.push(check(
    "indexed", "Still indexed by CoinGecko",
    indexed ? "pass" : "fail",
    indexed ? "yes" : "no",
    indexed ? null
            : "Dead tokens vanish from the index."));
  if (reserve === null) {
    checklist.push(check(
      "liquidity", "Liquidity >= $1,000", "na", "not available",
      "Missing data fails the rule."));
  } else {
    checklist.push(check(
      "liquidity", "Liquidity >= $1,000",
      reserve >= RESERVE_FLOOR_USD ? "pass" : "fail",
      fmtUsd(reserve) + " total reserve"));
  }
  if (volumeH24 === null) {
    checklist.push(check(
      "volume", "24h volume > $0", "na", "not available",
      "Missing data fails the rule."));
  } else {
    checklist.push(check(
      "volume", "24h volume > $0",
      volumeH24 > 0 ? "pass" : "fail",
      fmtUsd(volumeH24) + " in 24h",
      volumeH24 === 0 && reserve !== null && reserve >= DYING_FLOOR_USD
        ? "Parked money, no trades." : null));
  }

  function authorityCheck(itemId, label, field) {
    // CoinGecko returns "no" when the authority is renounced/absent,
    // otherwise the authority address (observed live 13 Dec 2026).
    if (!(field in info)) return check(itemId, label, "na", "not available");
    const value = info[field];
    if (value === null || value === undefined ||
        (typeof value === "string" && value.trim().toLowerCase() === "no")) {
      return check(itemId, label, "pass", "renounced");
    }
    const shown = typeof value === "string" &&
                  value.trim().toLowerCase() === "yes"
      ? "active"
      : "active (" + shortAddr(value) + ")";
    return check(itemId, label, "fail", shown,
                 field === "freeze_authority"
                   ? "Authority can still freeze accounts."
                   : "Authority can still mint new supply.");
  }

  checklist.push(authorityCheck(
    "mint_authority", "Mint authority renounced", "mint_authority"));
  checklist.push(authorityCheck(
    "freeze_authority", "Freeze authority renounced", "freeze_authority"));

  // CoinGecko returns "yes" / "no" / "unknown" (observed live); accept
  // booleans too. "unknown" is reported as unknown, never as a pass.
  const honeypot = get(info, "is_honeypot");
  if (honeypot === true ||
      (typeof honeypot === "string" &&
       honeypot.trim().toLowerCase() === "yes")) {
    checklist.push(check(
      "honeypot", "Not flagged as honeypot", "fail",
      "flagged by CoinGecko"));
  } else if (honeypot === false ||
             (typeof honeypot === "string" &&
              honeypot.trim().toLowerCase() === "no")) {
    checklist.push(check(
      "honeypot", "Not flagged as honeypot", "pass", "not flagged"));
  } else if (typeof honeypot === "string" && honeypot.trim()) {
    checklist.push(check(
      "honeypot", "Not flagged as honeypot", "na",
      honeypot.trim().toLowerCase(),
      "Not classified by CoinGecko."));
  } else {
    checklist.push(check(
      "honeypot", "Not flagged as honeypot", "na", "not available"));
  }

  const devPct = num(get(info, "developer_holding_percentage"));
  if (devPct === null) {
    checklist.push(check(
      "dev_holding", "Developer holding <= 10%", "na", "not available"));
  } else {
    checklist.push(check(
      "dev_holding", "Developer holding <= 10%",
      devPct > DEV_HOLDING_FLAG_PCT ? "fail" : "pass",
      fmtPct(devPct) + " held by developer"));
  }

  const holders = isDict(info.holders) ? info.holders : {};
  const distribution = get(holders, "distribution_percentage");
  let top10Pct = null;
  if (isDict(distribution)) {
    top10Pct = num(get(distribution, "top_10"));
  } else if (distribution !== null) {
    top10Pct = num(distribution);
  }
  if (top10Pct === null) {
    checklist.push(check(
      "holder_concentration", "Top-10 holders <= 50%", "na",
      "not available"));
  } else {
    checklist.push(check(
      "holder_concentration", "Top-10 holders <= 50%",
      top10Pct > TOP10_FLAG_PCT ? "fail" : "pass",
      fmtPct(top10Pct) + " in top 10 wallets"));
  }

  const gtScore = num(get(info, "gt_score"));
  const gtDetailsRaw = get(info, "gt_score_details");
  let gtDetails = null;
  if (isDict(gtDetailsRaw) && Object.keys(gtDetailsRaw).length > 0) {
    gtDetails = {};
    for (const key of ["pool", "transaction", "creation", "info",
                       "holders"]) {
      gtDetails[key] = num(get(gtDetailsRaw, key));
    }
  }

  let distributionDetail = null;
  if (isDict(distribution) && Object.keys(distribution).length > 0) {
    distributionDetail = {};
    for (const key of ["top_10", "11_20", "21_40", "rest"]) {
      distributionDetail[key] = num(get(distribution, key));
    }
  }

  let devAddress = get(info, "developer_address");
  if (typeof devAddress !== "string" || !devAddress.trim()) {
    devAddress = null;
  }
  let developer = null;
  if (devAddress !== null || devPct !== null) {
    developer = {
      "address": devAddress,
      "address_short": shortAddr(devAddress),
      "holding_percentage": devPct,
    };
  }

  const websitesRaw = get(info, "websites");
  const websites = Array.isArray(websitesRaw)
    ? websitesRaw.filter((w) => typeof w === "string" && w.trim()) : [];
  function handleOrNull(field) {
    const value = get(info, field);
    return typeof value === "string" && value.trim() ? value : null;
  }
  let socials = {
    "websites": websites,
    "twitter_handle": handleOrNull("twitter_handle"),
    "telegram_handle": handleOrNull("telegram_handle"),
    "discord_url": handleOrNull("discord_url"),
    "farcaster_url": handleOrNull("farcaster_url"),
    "zora_url": handleOrNull("zora_url"),
  };
  if (!Object.values(socials).some((v) =>
        Array.isArray(v) ? v.length > 0 : v !== null)) {
    socials = null;
  }

  // --- depth ratios (derived; only when the denominator is real) ---
  const marketCap = num(get(token, "market_cap_usd"));
  let liquidityToMcap = null;
  if (reserve !== null && marketCap !== null && marketCap > 0) {
    liquidityToMcap = reserve / marketCap * 100;
  }
  let volumeToLiquidity = null;
  if (volumeH24 !== null && reserve !== null && reserve > 0) {
    volumeToLiquidity = volumeH24 / reserve;
  }

  const [top1Pct, top5Pct, top5Source] = topShares(topHoldersDoc, rpcDoc);

  return {
    "mint": mint,
    "checked_at": isoZ(now),
    "status": status,
    "status_label": {
      "alive": "ALIVE",
      "dying": "DYING",
      "dead": "DEAD",
      "not-indexed": "NOT INDEXED",
    }[status],
    "milestone": milestone,
    "rule": ("Alive = still indexed + reserve >= $1,000 + traded in " +
             "24h. Missing data fails."),
    "token": Object.keys(token).length > 0 ? {
      "name": get(token, "name"),
      "symbol": get(token, "symbol"),
      "image_url": imageUrl(token, info),
      "price_usd": num(get(token, "price_usd")),
      "fdv_usd": num(get(token, "fdv_usd")),
      "market_cap_usd": num(get(token, "market_cap_usd")),
    } : null,
    "origin": origin,
    "launchpad": launchpad,
    "liquidity": {
      "total_reserve_in_usd": reserve,
      "volume_h24_usd": volumeH24,
      "liquidity_to_mcap_percentage": liquidityToMcap,
      "volume_to_liquidity": volumeToLiquidity,
      "main_pool": mainPool,
      "top_pools": topPools,
      "pools_returned": pools.length,
    },
    "holders": (Object.keys(holders).length > 0 || top5Pct !== null) ? {
      "count": get(holders, "count"),
      "top1_accounts_percentage": top1Pct,
      "top5_accounts_percentage": top5Pct,
      "top5_source": top5Source,
      "top10_percentage": top10Pct,
      "distribution_percentage": distributionDetail,
      "last_updated": get(holders, "last_updated"),
    } : null,
    "developer": developer,
    "socials": socials,
    "gt_score": gtScore !== null ? {
      "score": gtScore,
      "details": gtDetails,
      "label": "CoinGecko GT score (CoinGecko's own score, not ours)",
    } : null,
    "checklist": checklist,
    "base_rates": BASE_RATES,
    "attribution": "Data by CoinGecko API",
  };
}

/* ------------------------------------------------------------------ */
/* CoinGecko fetch (port of server.py fetch_coingecko / check_token)   */
/* ------------------------------------------------------------------ */

class UpstreamError extends Error {
  constructor(message, status = null) {
    super(message);
    this.status = status;
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// GET one CoinGecko endpoint. Returns parsed JSON, or null on 404.
// One retry on HTTP 429/5xx or transport error. Error messages contain
// no headers and no key.
async function fetchCoinGecko(path, key) {
  const url = CG_BASE + path;
  let lastError = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await fetch(url, {
        headers: {
          "x-cg-pro-api-key": key,
          "accept": "application/json",
        },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      if (response.status === 404) return null;
      if (!response.ok) {
        lastError = new UpstreamError(
          "CoinGecko returned HTTP " + response.status, response.status);
        if (response.status !== 429 && response.status < 500) {
          throw lastError;
        }
      } else {
        return await response.json();
      }
    } catch (err) {
      if (err instanceof UpstreamError && err.status !== null &&
          err.status !== 429 && err.status < 500) {
        throw err;
      }
      if (!(err instanceof UpstreamError)) {
        lastError = new UpstreamError(
          "CoinGecko request failed (" + (err.name || "Error") + ")");
      }
    }
    if (attempt === 0) await sleep(1000);
  }
  throw lastError;
}

// Solana RPC largest accounts + supply, one batched POST. Supplementary
// fallback for the top-5 share only: any failure (429, method disabled
// on the public endpoint, Token-2022 error, timeout) returns null and
// the verdict is unaffected. Never throws.
async function fetchSolanaRpc(mint) {
  try {
    const response = await fetch(SOLANA_RPC, {
      method: "POST",
      headers: {"Content-Type": "application/json"},
      body: JSON.stringify([
        {"jsonrpc": "2.0", "id": "largest",
         "method": "getTokenLargestAccounts", "params": [mint]},
        {"jsonrpc": "2.0", "id": "supply",
         "method": "getTokenSupply", "params": [mint]},
      ]),
      signal: AbortSignal.timeout(RPC_TIMEOUT_MS),
    });
    if (!response.ok) return null;
    const replies = await response.json();
    if (!Array.isArray(replies)) return null;
    const byId = {};
    for (const reply of replies) {
      if (isDict(reply) && isDict(reply.result)) {
        byId[reply.id] = reply.result.value;
      }
    }
    if (!Array.isArray(byId.largest) || !isDict(byId.supply)) return null;
    return {"largest_accounts": byId.largest, "supply": byId.supply};
  } catch {
    return null;
  }
}

// Token mints a wallet holds, via getTokenAccountsByOwner for both
// token programs in one batched POST. Read-only chain data: the wallet
// itself is never asked to sign anything. Endpoints are tried in order;
// throws UpstreamError when every endpoint fails.
async function fetchWalletTokens(owner) {
  // Sequential single calls, not a JSON-RPC batch: batching this method
  // trips the public endpoint's per-method rate limit (429, observed
  // live 13 Dec 2026), single calls go through.
  const byMint = new Map();
  let lastError = null;
  const attempts = [];
  for (const programId of TOKEN_PROGRAMS) {
    let values = null;
    for (let round = 0; round < 2 && values === null; round++) {
      if (round) await sleep(1500);
      for (const endpoint of SOLANA_RPC_ENDPOINTS) {
        try {
          const response = await fetch(endpoint, {
            method: "POST",
            headers: {"Content-Type": "application/json",
                      "User-Agent": "still-alive-checker"},
            body: JSON.stringify({
              "jsonrpc": "2.0", "id": 1,
              "method": "getTokenAccountsByOwner",
              "params": [owner, {"programId": programId},
                         {"encoding": "jsonParsed"}],
            }),
            signal: AbortSignal.timeout(20_000),
          });
          if (!response.ok) {
            attempts.push(new URL(endpoint).hostname + ":" +
                          response.status);
            lastError = new UpstreamError(
              "Solana RPC returned HTTP " + response.status,
              response.status);
            continue;
          }
          const reply = await response.json();
          if (!isDict(reply) || reply.error || !isDict(reply.result) ||
              !Array.isArray(reply.result.value)) {
            attempts.push(new URL(endpoint).hostname + ":rpc-error");
            lastError = new UpstreamError("Solana RPC returned an error");
            continue;
          }
          values = reply.result.value;
          break;
        } catch (err) {
          attempts.push(new URL(endpoint).hostname + ":" +
                        (err.name || "Error"));
          lastError = err instanceof UpstreamError ? err
            : new UpstreamError(
                "Solana RPC request failed (" + (err.name || "Error") + ")");
        }
      }
    }
    if (values === null) {
      throw new UpstreamError(
        "Solana RPC unavailable (" + attempts.join(", ") + ")");
    }
    for (const entry of values) {
      const info = entry?.account?.data?.parsed?.info;
      if (!isDict(info) || typeof info.mint !== "string") continue;
      const amount = uiAmount(info.tokenAmount);
      if (amount === null || amount <= 0) continue;
      const prev = byMint.get(info.mint);
      if (prev) {
        prev.amount_ui += amount;
      } else {
        byMint.set(info.mint, {
          "mint": info.mint,
          "amount_ui": amount,
          "decimals": num(get(info.tokenAmount, "decimals")),
        });
      }
    }
    await sleep(600);
  }
  const tokens = [...byMint.values()]
    .sort((a, b) => b.amount_ui - a.amount_ui);
  return {"owner": owner, "count": tokens.length,
          "tokens": tokens.slice(0, 50)};
}

// Fetch the token endpoints + RPC fallback concurrently, compute verdict.
async function checkToken(mint, key) {
  const base = "/onchain/networks/solana/tokens/" + mint;
  const settled = await Promise.allSettled([
    fetchCoinGecko(base, key),
    fetchCoinGecko(base + "/pools", key),
    fetchCoinGecko(base + "/info", key),
    fetchCoinGecko(base + "/top_holders", key),
    fetchSolanaRpc(mint),
  ]);
  const docs = {};
  const errors = {};
  ["token", "pools", "info", "top_holders", "rpc"].forEach((name, i) => {
    if (settled[i].status === "fulfilled") {
      docs[name] = settled[i].value;
    } else {
      docs[name] = null;
      errors[name] = settled[i].reason;
    }
  });
  // A 404 on the token itself is a verdict (not indexed), not an error.
  // Hard failures on token/pools make any verdict dishonest -> surface.
  // Info/top_holders/RPC are supplementary: degrade to absent fields.
  if ("token" in errors) throw errors.token;
  if (docs.token !== null && "pools" in errors) throw errors.pools;
  return computeVerdict(mint, docs.token, docs.pools, docs.info,
                        new Date(), docs.top_holders, docs.rpc);
}

/* ------------------------------------------------------------------ */
/* same-name comparison                                                */
/*                                                                     */
/* CoinGecko pool search is fuzzy and its pool-level reserve can be    */
/* spoofed (observed live 13 Dec 2026: a pool claiming $1.12B reserve  */
/* for a token whose total reserve is $113). So candidates come from   */
/* search, but ranking and verdicts use each token's own total         */
/* reserve, exactly like the single-mint checker. Candidates are       */
/* capped at 12 token fetches, results at 8 (pools + info each): at    */
/* most 29 upstream calls per uncached query, cached 5 minutes.        */
/* ------------------------------------------------------------------ */

const SOCIAL_LABELS = {
  "websites": "Website",
  "twitter_handle": "X",
  "telegram_handle": "Telegram",
  "discord_url": "Discord",
  "farcaster_url": "Farcaster",
  "zora_url": "Zora",
};

export function compareCandidates(searchDoc, query) {
  const included = new Map();
  if (isDict(searchDoc) && Array.isArray(searchDoc.included)) {
    for (const entry of searchDoc.included) {
      if (isDict(entry) && typeof entry.id === "string") {
        included.set(entry.id, isDict(entry.attributes)
          ? entry.attributes : {});
      }
    }
  }
  const needle = query.toLowerCase();
  const seen = new Set();
  const candidates = [];
  const pools = isDict(searchDoc) && Array.isArray(searchDoc.data)
    ? searchDoc.data.filter(isDict) : [];
  for (const pool of pools) {
    const rel = isDict(pool.relationships) ? pool.relationships : {};
    const base = isDict(rel.base_token) ? rel.base_token : {};
    const baseId = get(isDict(base.data) ? base.data : {}, "id");
    if (typeof baseId !== "string" || !baseId.startsWith("solana_")) {
      continue;
    }
    const mint = baseId.slice("solana_".length);
    if (!MINT_RE.test(mint) || QUOTE_MINTS.has(mint) || seen.has(mint)) {
      continue;
    }
    const tokenAttrs = included.get(baseId) || {};
    const name = get(tokenAttrs, "name");
    const symbol = get(tokenAttrs, "symbol");
    const haystack = ((name || "") + " " + (symbol || "")).toLowerCase();
    if (!haystack.includes(needle)) continue; // same name, not theme
    seen.add(mint);
    candidates.push({"mint": mint, "name": name, "symbol": symbol,
                     "search_pools": []});
    if (candidates.length >= COMPARE_CANDIDATES) break;
  }
  const byMint = new Map(candidates.map((c) => [c.mint, c]));
  for (const pool of pools) {
    const rel = isDict(pool.relationships) ? pool.relationships : {};
    const base = isDict(rel.base_token) ? rel.base_token : {};
    const baseId = get(isDict(base.data) ? base.data : {}, "id");
    if (typeof baseId !== "string") continue;
    const candidate = byMint.get(baseId.slice("solana_".length));
    if (candidate) candidate.search_pools.push(pool);
  }
  return candidates;
}

function socialLabels(socials) {
  if (!isDict(socials)) return [];
  const labels = [];
  for (const [field, label] of Object.entries(SOCIAL_LABELS)) {
    const value = socials[field];
    if (Array.isArray(value) ? value.length > 0 : value) labels.push(label);
  }
  return labels;
}

async function compareByName(query, key) {
  const searchDoc = await fetchCoinGecko(
    "/onchain/search/pools?query=" + encodeURIComponent(query) +
    "&network=solana&include=base_token", key);
  const candidates = compareCandidates(searchDoc, query);
  const checkedAt = new Date();
  const base = {
    "query": query,
    "checked_at": isoZ(checkedAt),
    "method": ("Solana tokens whose name or symbol contains the search " +
               "term, from CoinGecko pool search, deduped by mint and " +
               "ranked by total reserve. Pool-level reserve in search " +
               "results can be spoofed, so ranking uses each token's " +
               "own total reserve. Age is the oldest pool search " +
               "returned for that token, plus its top pool. " +
               "Same verdict rule as the single-mint checker. " +
               "Not a ranking of what to buy."),
    "attribution": "Data by CoinGecko API",
  };
  if (candidates.length === 0) {
    return {...base, "count": 0, "counts": {}, "results": []};
  }
  // One multi-token call for every candidate: total reserve (the
  // ranking input search pool reserve cannot be trusted for) plus each
  // token's top pool. Age/origin come from the pools search returned
  // for that mint plus its top pool; the method note says so.
  const multiDoc = await fetchCoinGecko(
    "/onchain/networks/solana/tokens/multi/" +
    candidates.map((c) => c.mint).join(",") + "?include=top_pools", key);
  const multiByMint = new Map();
  if (isDict(multiDoc) && Array.isArray(multiDoc.data)) {
    for (const item of multiDoc.data) {
      if (!isDict(item)) continue;
      const itemAttrs = isDict(item.attributes) ? item.attributes : {};
      const address = get(itemAttrs, "address");
      if (typeof address === "string") multiByMint.set(address, item);
    }
  }
  const topPoolsByMint = new Map();
  if (isDict(multiDoc) && Array.isArray(multiDoc.included)) {
    for (const entry of multiDoc.included) {
      if (!isDict(entry) || entry.type !== "pool") continue;
      const rel = isDict(entry.relationships) ? entry.relationships : {};
      const base = isDict(rel.base_token) ? rel.base_token : {};
      const baseId = get(isDict(base.data) ? base.data : {}, "id");
      if (typeof baseId === "string" && baseId.startsWith("solana_")) {
        topPoolsByMint.set(baseId.slice("solana_".length), entry);
      }
    }
  }
  const ranked = [];
  for (const candidate of candidates) {
    const item = multiByMint.get(candidate.mint);
    if (!item) continue;
    const tokenAttrs = isDict(item.attributes) ? item.attributes : {};
    const volume = isDict(tokenAttrs.volume_usd)
      ? tokenAttrs.volume_usd : null;
    const pools = [...candidate.search_pools];
    const topPool = topPoolsByMint.get(candidate.mint);
    if (topPool) {
      const topAddress = get(
        isDict(topPool.attributes) ? topPool.attributes : {}, "address");
      const known = pools.some((p) =>
        get(isDict(p.attributes) ? p.attributes : {}, "address") ===
        topAddress);
      if (!known) pools.push(topPool);
    }
    ranked.push({
      ...candidate,
      "token_doc": {"data": item},
      "pools_doc": {"data": pools},
      "reserve": num(get(tokenAttrs, "total_reserve_in_usd")),
      "volume": volume ? num(get(volume, "h24")) : null,
    });
  }
  ranked.sort((a, b) =>
    (b.reserve ?? -1) - (a.reserve ?? -1) ||
    (b.volume ?? -1) - (a.volume ?? -1));
  const top = ranked.slice(0, COMPARE_RESULTS);

  // Info for the shown eight: holders and socials. Supplementary:
  // a failed info fetch degrades to absent fields, never a fake value.
  const infoSettled = await Promise.allSettled(top.map((entry) =>
    fetchCoinGecko(
      "/onchain/networks/solana/tokens/" + entry.mint + "/info", key)));
  const results = top.map((entry, i) => {
    const infoResult = infoSettled[i];
    const verdict = computeVerdict(
      entry.mint, entry.token_doc, entry.pools_doc,
      infoResult.status === "fulfilled" ? infoResult.value : null,
      checkedAt);
    const labels = socialLabels(verdict.socials);
    return {
      "rank": i + 1,
      "mint": entry.mint,
      "name": verdict.token ? verdict.token.name : entry.name,
      "symbol": verdict.token ? verdict.token.symbol : entry.symbol,
      "image_url": verdict.token ? verdict.token.image_url : null,
      "status": verdict.status,
      "status_label": verdict.status_label,
      "milestone": verdict.milestone,
      // Market cap is often null in CoinGecko onchain data while FDV
      // is present; both pass through so the card can label honestly.
      "market_cap_usd": verdict.token
        ? verdict.token.market_cap_usd : null,
      "fdv_usd": verdict.token ? verdict.token.fdv_usd : null,
      "total_reserve_in_usd": verdict.liquidity.total_reserve_in_usd,
      "volume_h24_usd": verdict.liquidity.volume_h24_usd,
      "age_days": verdict.origin ? verdict.origin.age_days : null,
      "oldest_pool_created_at": verdict.origin
        ? verdict.origin.oldest_pool_created_at : null,
      "origin_dex_label": verdict.origin
        ? verdict.origin.dex_label : null,
      "pools_returned": verdict.liquidity.pools_returned,
      "holders_count": verdict.holders ? verdict.holders.count : null,
      "top10_percentage": verdict.holders
        ? verdict.holders.top10_percentage : null,
      "socials": labels,
      "socials_count": labels.length,
      "is_earliest": false,
    };
  });
  const dated = results
    .map((r) => parseTs(r.oldest_pool_created_at))
    .filter((t) => t !== null);
  if (dated.length >= 2) {
    const earliest = Math.min(...dated);
    for (const result of results) {
      result.is_earliest =
        parseTs(result.oldest_pool_created_at) === earliest;
    }
  }
  const counts = {};
  for (const result of results) {
    counts[result.status] = (counts[result.status] || 0) + 1;
  }
  return {...base, "count": results.length, "counts": counts, "results": results};
}

/* ------------------------------------------------------------------ */
/* cache + rate limit (isolate memory, best-effort)                    */
/* ------------------------------------------------------------------ */

const verdictCache = new Map(); // mint -> {at, verdict}
const walletCache = new Map();  // owner -> {at, wallet}
const compareCache = new Map(); // lowercased query -> {at, compare}
const rateBuckets = new Map();  // ip -> {tokens, last}

function cacheGet(mint) {
  const hit = verdictCache.get(mint);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.verdict;
  return null;
}

function cachePut(mint, verdict) {
  if (verdictCache.size >= 1000) verdictCache.clear();
  verdictCache.set(mint, {at: Date.now(), verdict});
}

// Token bucket: RATE_LIMIT_PER_MINUTE checks/minute/IP. A comparison
// costs COMPARE_RATE_COST tokens (it fans out to many upstream calls).
// Returns 0 when the request may proceed, else seconds to wait.
function rateLimitWaitSeconds(ip, cost = 1) {
  const now = Date.now();
  let bucket = rateBuckets.get(ip);
  if (!bucket) {
    if (rateBuckets.size >= 10000) rateBuckets.clear();
    bucket = {tokens: RATE_LIMIT_PER_MINUTE, last: now};
    rateBuckets.set(ip, bucket);
  }
  const refill = (now - bucket.last) * RATE_LIMIT_PER_MINUTE / 60_000;
  bucket.tokens = Math.min(RATE_LIMIT_PER_MINUTE, bucket.tokens + refill);
  bucket.last = now;
  if (bucket.tokens >= cost) {
    bucket.tokens -= cost;
    return 0;
  }
  return Math.ceil((cost - bucket.tokens) * 60 / RATE_LIMIT_PER_MINUTE);
}

/* ------------------------------------------------------------------ */
/* HTTP handler                                                        */
/* ------------------------------------------------------------------ */

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

function jsonResponse(obj, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: {
      "Content-Type": "application/json",
      ...CORS_HEADERS,
      ...extraHeaders,
    },
  });
}

function clientIp(request) {
  return request.headers.get("cf-connecting-ip") ||
         (request.headers.get("x-forwarded-for") || "").split(",")[0].trim() ||
         "unknown";
}

async function handleCheck(url, request, env) {
  const mint = (url.searchParams.get("mint") || "").trim();
  if (!MINT_RE.test(mint)) {
    return jsonResponse(
      {"error": "invalid mint address: expected a base58 Solana " +
                "address (32-44 characters)"},
      400);
  }
  const key = (env.COINGECKO_API_KEY || "").trim();
  if (!key) {
    return jsonResponse(
      {"error": "live checks are off: COINGECKO_API_KEY secret is not " +
                "set on the worker (wrangler secret put " +
                "COINGECKO_API_KEY). Sample verdicts still work."},
      503);
  }
  const wait = rateLimitWaitSeconds(clientIp(request));
  if (wait > 0) {
    return jsonResponse(
      {"error": "rate limit: too many checks from this IP, " +
                "try again in a moment."},
      429, {"Retry-After": String(wait)});
  }
  const cached = cacheGet(mint);
  if (cached) return jsonResponse(cached);
  let result;
  try {
    result = await checkToken(mint, key);
  } catch (err) {
    if (err instanceof UpstreamError) {
      return jsonResponse(
        {"error": err.message + ". Try again in a moment."}, 502);
    }
    throw err;
  }
  cachePut(mint, result);
  return jsonResponse(result);
}

async function handleCompare(url, request, env) {
  const query = (url.searchParams.get("q") || "").trim().replace(/\s+/g, " ");
  if (query.length < 2 || query.length > 32 || !/[A-Za-z0-9]/.test(query)) {
    return jsonResponse(
      {"error": "invalid name: expected 2-32 characters with at " +
                "least one letter or digit"},
      400);
  }
  const key = (env.COINGECKO_API_KEY || "").trim();
  if (!key) {
    return jsonResponse(
      {"error": "live checks are off: COINGECKO_API_KEY secret is not " +
                "set on the worker (wrangler secret put " +
                "COINGECKO_API_KEY). Sample verdicts still work."},
      503);
  }
  const cacheKey = query.toLowerCase();
  const hit = compareCache.get(cacheKey);
  if (hit && Date.now() - hit.at < COMPARE_CACHE_TTL_MS) {
    return jsonResponse(hit.compare);
  }
  const wait = rateLimitWaitSeconds(clientIp(request), COMPARE_RATE_COST);
  if (wait > 0) {
    return jsonResponse(
      {"error": "rate limit: too many checks from this IP, " +
                "try again in a moment."},
      429, {"Retry-After": String(wait)});
  }
  let result;
  try {
    result = await compareByName(query, key);
  } catch (err) {
    if (err instanceof UpstreamError) {
      return jsonResponse(
        {"error": err.message + ". Try again in a moment."}, 502);
    }
    throw err;
  }
  if (compareCache.size >= 1000) compareCache.clear();
  compareCache.set(cacheKey, {at: Date.now(), compare: result});
  return jsonResponse(result);
}

async function handleWallet(url, request) {
  const owner = (url.searchParams.get("owner") || "").trim();
  if (!MINT_RE.test(owner)) {
    return jsonResponse(
      {"error": "invalid wallet address: expected a base58 Solana " +
                "address (32-44 characters)"},
      400);
  }
  const wait = rateLimitWaitSeconds(clientIp(request));
  if (wait > 0) {
    return jsonResponse(
      {"error": "rate limit: too many checks from this IP, " +
                "try again in a moment."},
      429, {"Retry-After": String(wait)});
  }
  const hit = walletCache.get(owner);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) {
    return jsonResponse(hit.wallet);
  }
  let wallet;
  try {
    wallet = await fetchWalletTokens(owner);
  } catch (err) {
    if (err instanceof UpstreamError) {
      return jsonResponse(
        {"error": "could not read that wallet: " + err.message +
                  ". Try again in a minute."},
        502);
    }
    throw err;
  }
  if (walletCache.size >= 1000) walletCache.clear();
  walletCache.set(owner, {at: Date.now(), wallet});
  return jsonResponse(wallet);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "OPTIONS") {
      return new Response(null, {status: 204, headers: CORS_HEADERS});
    }
    if (request.method !== "GET") {
      return jsonResponse({"error": "method not allowed"}, 405);
    }
    if (url.pathname === "/api/health") {
      return jsonResponse({
        "ok": true,
        "checker": (env.COINGECKO_API_KEY || "").trim() ? "live" : "no-key",
      });
    }
    if (url.pathname === "/api/check") {
      return handleCheck(url, request, env);
    }
    if (url.pathname === "/api/compare") {
      return handleCompare(url, request, env);
    }
    if (url.pathname === "/api/wallet") {
      return handleWallet(url, request);
    }
    return jsonResponse({"error": "not found"}, 404);
  },
};
