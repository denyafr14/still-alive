"""Configuration for the Launchpad survival study.

All values are plain data — no secrets here. The CoinGecko API key is
never stored in this project; it is read only from the environment
variable COINGECKO_API_KEY at runtime (see collector.py).
"""

# --- CoinGecko API -----------------------------------------------------------
BASE_URL = "https://pro-api.coingecko.com/api/v3"
NETWORK = "solana"

# --- Launchpads (CoinGecko dex IDs on Solana) --------------------------------
# Pilot (4 Dec 2026, ../PILOT.md): launch rates measured from megafilter
# page 1 -> page 10 timestamp spans.
DEXES = {
    # dex id: (display name, sampling mode, target sample / week, est. pools/week)
    "pump-fun": {
        "name": "Pump.fun",
        "mode": "sample",          # ~313k pools/week: full enumeration is ~15,600 pages
        "target_sample": 1500,     # nominal target; time-slice sampling (below)
        "est_pools_per_week": 313_000,  # yields ~1,300 pools per weekly cohort
        "rate_per_min": 31.0,
    },
    "meteora-dbc": {
        "name": "Meteora DBC",
        "mode": "full",            # ~13.7k pools/week (~685 pages): enumerable
        "target_sample": None,
        "est_pools_per_week": 13_700,
        "rate_per_min": 1.4,
    },
    "raydium-launchlab": {
        "name": "Raydium LaunchLab",
        "mode": "full",            # ~3k pools/week (~150 pages): enumerable
        "target_sample": None,
        "est_pools_per_week": 3_000,
        "rate_per_min": 0.3,
    },
    "boop-fun": {
        "name": "Boop.fun",
        "mode": "none",            # 0 launches in last 7 days (pilot); only 3 pools
        "target_sample": None,     # total in index, newest created 2 May 2025.
        "est_pools_per_week": 0,   # Report as ~0 launches, no cohort.
        "rate_per_min": 0.0,
    },
}

# Dexes whose pools are still on a bonding curve at creation (vs. a
# graduated AMM pool). Heuristic, documented in README methodology:
# pump.fun / Meteora DBC / Boop.fun create bonding-curve pools; Raydium
# LaunchLab pools are AMM pools. The collector stores the stage per pool
# so results can be split all-launch vs. graduated-only.
BONDING_DEXES = {"pump-fun", "meteora-dbc", "boop-fun"}

# --- Cohorts ------------------------------------------------------------------
# Weekly cohorts, Monday-start (YYYY-MM-DD). Oct 1-31 2026 cohorts are the
# matured day-30 cohorts; Dec 2026 cohorts are live day-7 only (censored
# for day-30). A cohort is "matured" for day N when the youngest pool in it
# is at least N-1 days old at check time; otherwise it is "censored".
OCT_COHORTS = ["2026-10-05", "2026-10-12", "2026-10-19", "2026-10-26"]
COHORT_DAYS = 7
EVAL_DAYS = (7, 30)

# --- Survival rule (adopted, see README) --------------------------------------
# A token/pool survives at day N iff:
#   (a) a CoinGecko record exists at day N (+/-1 day), AND
#   (b) reserve_in_usd >= threshold, AND
#   (c) trailing 24h volume > $0.
# Missing reserve/volume = failure, not unknown.
THRESHOLDS_USD = [500, 1_000, 5_000]
PRIMARY_THRESHOLD_USD = 1_000
DAY_TOLERANCE_DAYS = 1

# --- Collection limits ---------------------------------------------------------
MEGAFILTER_PAGE_SIZE = 20          # CoinGecko returns 20 pools/page, no total
MAX_PAGES_PER_DEX = 900            # safety cap per collector run (full mode)
MAX_RETRIES = 5                    # on HTTP 429 / 5xx
RETRY_BASE_SECONDS = 2.0           # exponential backoff base
REQUEST_TIMEOUT_SECONDS = 30

# --- Pump.fun time-slice sampling ---------------------------------------------
# Whole-week stride sampling is broken for pump-fun: stride 208 across the
# week needs ~15,600 megafilter pages to reach 1,500 pools, but the per-dex
# cap is 900, so it would stop with only ~86 pools. Instead, divide the
# cohort week into 168 one-hour slices and sample 7 of them, one per day,
# at staggered UTC hours; keep every 10th pool inside each slice. At the
# pilot rate (~31 pools/min) a slice holds ~1,860 pools, so expected yield
# is ~7 x 186 = ~1,300 pools per weekly cohort.
PUMP_SLICE_HOURS = [3, 9, 15, 21, 6, 12, 18]  # UTC hour, one per cohort day
PUMP_SLICE_STRIDE = 10             # keep every 10th pool inside a slice
MAX_PAGES_PER_SLICE = 400          # per-slice page cap: the integer-hour
                                   # age window spans 3h (widened 1h each
                                   # side, see collector.py), so a slice
                                   # scan covers up to ~3h of launches
                                   # (~279 pages at the pilot rate) before
                                   # paging stops at the slice start; 400
                                   # leaves margin for rate spikes
# --- Checker concurrency -------------------------------------------------------
CHECKER_WORKERS = 10               # ThreadPoolExecutor workers for re-checks
CHECKER_MIN_CALL_INTERVAL = 0.15   # min seconds between call starts across
                                   # all workers -> at most ~400 calls/minute

# --- Paths (relative to project root) ------------------------------------------
SNAPSHOT_DIR = "data/snapshots"
RESULTS_DIR = "data/results"
SAMPLE_DIR = "data/sample"
