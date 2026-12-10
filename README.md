# Launchpad Survival

**How many Solana tokens still have real liquidity after 7 and 30 days, by launchpad?**

A live dashboard for the Long Tail hackathon (CoinGecko API × Superteam Earn,
Analytics track). It tracks weekly cohorts of newly launched Solana tokens from
four launchpads — Pump.fun, Raydium LaunchLab, Meteora DBC, Boop.fun — and
reports what share still has real liquidity at day 7 and day 30.

Data by CoinGecko API.

## Quick start

```bash
# 1. No dependencies to install — Python 3.11+ standard library only.
python3 --version

# 2. View the dashboard with the labeled pilot sample (no key needed):
python3 server.py
# open http://127.0.0.1:8000/

# 3. To collect real data, add your key (never commit it):
cp .env.example .env   # put your CoinGecko API key in .env
set -a; source .env; set +a

# 4. Collect one weekly cohort, then evaluate it at day 30:
python3 collector.py --cohort 2026-10-05 --dex all
python3 checker.py --cohort 2026-10-05 --day 30

# 5. Refresh the dashboard — real results replace the pilot sample.
```

## How it works

```
collector.py  ──► data/snapshots/<date>/<dex>-<cohort>.json   (daily forward snapshots)
checker.py    ──► data/results/<cohort>-day<7|30>.json        (survival evaluation)
server.py     ──► public/ dashboard + /api/*                  (local cached data only)
```

- **collector.py** pages the CoinGecko megafilter endpoint
  (`/onchain/pools/megafilter`, Solana network, one dex at a time, sorted by
  pool creation time) and records every pool created inside one weekly cohort.
  It retries HTTP 429 with exponential backoff and logs the number of API
  calls used.
- **checker.py** re-queries every sampled pool at day N via the pool endpoint
  (`/onchain/networks/solana/pools/{address}`) and applies the survival rule.
- **server.py** is a stdlib `http.server` that serves the dashboard and the
  cached JSON results. It **never calls CoinGecko and never touches the API
  key** — the key is only used by the collector/checker, from the
  `COINGECKO_API_KEY` environment variable.

## Role of the CoinGecko API

CoinGecko's onchain API is the entire data source: pool creation times,
reserve (liquidity) in USD, trailing 24h volume, transaction counts, and
unique traders all come from it. Without it there is no study — the
dashboard is a presentation and evaluation layer over CoinGecko data.
Every screen that shows data carries the text "Data by CoinGecko API".

## How it uses Solana

The study is Solana-native: every query is filtered to the Solana network,
the launchpads are Solana token launchpads (Pump.fun, Raydium LaunchLab,
Meteora DBC, Boop.fun), and the unit of analysis is a Solana token mint
tracked through its liquidity pool. Pool addresses and base mints are
Solana addresses, stored in every snapshot.

## The survival rule

A token/pool **survives at day N** if and only if:

1. a CoinGecko record exists at day N (±1 day), **and**
2. `reserve_in_usd >= threshold`, **and**
3. trailing 24h volume > $0.

Missing record, missing reserve, or missing volume counts as a **failure**,
not as unknown. The dashboard reports the rule at three reserve thresholds
($500 / $1,000 / $5,000) so you can see how sensitive the answer is to the
liquidity floor, and stores per-pool trade counts for robustness checks
against thin or wash liquidity. Rates are reported with Wilson 95%
confidence intervals.

## Cohorts, sampling, and censoring

- **Cohorts are weekly** (Monday start). October 1–31, 2026 cohorts were
  collected retrospectively and are **survivors-only** (see the index-decay
  section above): their rates are shares of still-indexed pools, not cohort
  survival. December 2026 cohorts are forward cohorts, snapshotted daily
  from launch; they are live day-7 only and are labelled **censored** for
  day-30.
- **Pump.fun launches ~31 pools/minute (~313k/week, measured 4 Dec 2026)**,
  so its weekly cohorts are a **systematic sample of ~1,500 pools** — full
  enumeration would be ~15,600 API pages per week and is deliberately not
  attempted. Raydium LaunchLab (~3k/week) and Meteora DBC (~13.7k/week) are
  **fully enumerated**. Boop.fun had **0 launches in the 7 days before the
  pilot** and only 3 pools total in the index (newest created 2 May 2025),
  so it is reported as ~0 launches with no cohort.
- **Stage is tracked per pool** (bonding-curve vs. graduated), and results
  are split into all-launch vs. graduated-only once graduated cohorts exist.
- **Censoring is explicit:** a pool whose day-N date has not arrived yet is
  censored — excluded from N, never counted as failed.
- **Survivorship bias is the central trap:** a present-day pool listing only
  shows pools that still exist, so dead pools vanish and naive survival
  rates are biased upward. This study snapshots the created-pool list daily
  going forward; a pool ID missing at re-check counts as a failure.
  Historical October cohorts are therefore **upper bounds**, not exact rates.
- **Measured 4 Dec 2026 — the index itself decays (see `../DECAY.md`):**
  indexed pools/hour vs age: Meteora DBC ~74/h at 0–24h, ~9/h at 7–14d,
  ~0.3/h at 30–37d; Pump.fun ~1,374/h at 0–24h, ~2,100/h at 7–14d,
  ~8.7/h at 30–37d; Raydium LaunchLab ~19/h, ~3.4/h, ~0.5/h. The Oct 5–12
  cohort snapshot (4 Dec) found only Meteora 44 pools (of ~13,700 launched),
  Pump.fun ~2.6/h in time slices (of ~1,860/h launched), Raydium 13 (of
  ~3,000 launched) — **~0.1–0.4% of launches are still indexed at ~55 days**.
  Retrospective October cohorts therefore **cannot be reconstructed**: the
  rates in `data/results/2026-10-05-day30.json` are the share of
  **still-indexed** pools passing the rule (survivors-only), not cohort
  survival. The honest day-30 result is the **upper bound** — indexed
  fraction × pass rate among indexed, order **~0.1%** — and the decay curve
  itself. The deliverable pivots to **forward cohorts**: December launches
  snapshotted daily from 4 Dec, day-7 survival measurable Dec 11–14
  (before the 15 Dec deadline); day-30 for December launches lands in
  January, after the hackathon.

## Index decay and the honest day-30 headline (read this first)

**The CoinGecko megafilter is a live index, not an archive: dead pools vanish
from it.** The live Oct 5–12 collection (4 Dec 2026) proved it: only
~0.1–0.4% of that week's launches were still indexed at age ~55 days
(Meteora DBC 44 of ~13,700 launched; Pump.fun ~2.6/hour in time slices vs
~1,860/hour launched; Raydium LaunchLab 13 of ~3,000 launched). Full numbers
in `../DECAY.md`; the dashboard renders them as the decay curve
(indexed pools/hour vs age: 0–24h, 7–14d, 30–37d).

Consequences, applied everywhere in the dashboard:

- **October rates (Meteora 34%, Pump.fun 50%, Raydium 54% at $1,000) are the
  share of still-indexed pools passing the rule — NOT cohort survival.**
  They are labelled exactly that wherever they appear:
  *"share of still-indexed pools passing the rule (survivors-only —
  denominator is not launches)"*.
- **The honest day-30 headline is an upper bound:** indexed fraction × pass
  rate among indexed, order **~0.1%** (e.g. Meteora ≈ 0.32% × 34% ≈ 0.11%).
  True day-30 survival cannot exceed it and is likely lower. The hero and
  funnel tell this story; the decay curve is the day-30 evidence for the demo.
- **Forward cohorts are the fix.** December 2026 launches are snapshotted
  daily from 4 Dec, so their denominator is real launches. Day-7 survival
  becomes measurable Dec 11–14; day-30 for December launches lands in
  January, after the hackathon.

## Pilot numbers (what the dashboard shows before real collection)

Measured 4 Dec 2026 (see `../PILOT.md`):

| Launchpad | Launch rate | Per week |
|---|---|---|
| Pump.fun | ~31 pools/min | ~313,000 |
| Meteora DBC | ~1.4 pools/min | ~13,700 |
| Raydium LaunchLab | ~0.3 pools/min | ~3,000 |
| Boop.fun | 0 in last 7 days | ~0 |

Pump.fun October cohort, page-1 sample: **3 of 20** pools passed the $1,000
survival rule at day 30 (15% — an upper bound, see bias note above). The
dashboard shows this as a clearly labelled **PILOT SAMPLE — n=20, not
representative** until real cohort results exist.

## Project layout

```
README.md            this file
.env.example         placeholder for COINGECKO_API_KEY (copy to .env)
.gitignore           .env, data/snapshots/, data/results/, __pycache__
config.py            dex list, cohorts, thresholds, sampling design
collector.py         megafilter cohort snapshots (needs API key)
checker.py           day-7 / day-30 survival evaluation (needs API key)
server.py            dashboard server (no key, no CoinGecko calls)
public/              index.html, app.js, styles.css (no framework)
data/sample/         pilot-oct.json — labeled pilot sample (shipped)
data/snapshots/      runtime snapshots (gitignored)
data/results/        runtime results (gitignored)
```

## Testing without a key

```bash
python3 -m py_compile config.py collector.py checker.py server.py
python3 collector.py --cohort 2026-10-05 --dex pump-fun --dry-run
python3 checker.py --cohort 2026-10-05 --day 30 --dry-run
python3 server.py --port 8123   # then curl localhost:8123/api/health
```

`--dry-run` makes no network calls and writes clearly marked fake data.

## Attribution

Data by CoinGecko API. Built for the Long Tail hackathon (CoinGecko API ×
Superteam Earn), 1–15 December 2026.
