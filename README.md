# Still Alive?

**Paste a Solana token. Get its survival verdict.**

Most tokens launched on Solana launchpads are dead within days — but nothing
tells a normal person that before they buy. Still Alive? does: paste any
Solana token mint address and you get one plain-language verdict card —
**ALIVE**, **DYING**, **DEAD**, or **NOT INDEXED** — with the reasons shown
as a checklist of real values, and the measured odds behind it.

Built for the Long Tail hackathon (CoinGecko API × Superteam Earn,
Consumer Apps track), 1–15 December 2026.

Data by CoinGecko API.

![Still Alive? landing page](docs/screenshots/01-landing.png)

## What it does

Enter a mint, get a verdict in seconds:

- **The verdict** — alive, dying (liquidity parked, nobody trading: a
  zombie), dead, or not indexed at all. "Not indexed" is a verdict, not an
  error: the CoinGecko index is live and dead tokens vanish from it, so
  absence is itself the answer.
- **Where it came from** — launchpad origin (Pump.fun, Meteora DBC,
  Raydium LaunchLab, Boop.fun) or plain DEX, age of its oldest indexed
  pool, and graduation state if it launched on a bonding curve.
- **The detail ledger** — price and 1h/6h/24h change, market cap, FDV,
  liquidity, 24h volume, liquidity/mcap and volume/liquidity depth
  ratios, buys/sells, origin and age, graduation, main pool and its
  share of indexed reserve, pools indexed, the three biggest pools,
  holder count, top-5 account share (incl. pool vaults), top-10 and
  holder spread, developer holding, GT score with its parts, and
  social links when CoinGecko has them. Absent fields are hidden,
  never invented.
- **Cause of death + age context** — one plain line naming what
  happened ("Never graduated. Bonding curve stalled at 10.9%.",
  "Liquidity drained to $0.2980.", "Still trading: …"), plus where the
  token's age sits against measured indexed-pool decay (basis printed
  on the card; survivors-only rates are never quoted as survival).
- **Copy obituary / Share on X / Download certificate** — copy a
  plain-text summary, post it, or save a 1200×630 death-certificate
  image of the verdict.
- **A transparent checklist**, each item showing the actual value: still
  indexed, liquidity ≥ $1,000, 24h volume > $0, mint authority renounced,
  freeze authority renounced, honeypot flag, developer holding, top-10
  holder concentration. No black-box score. (The GT score shown on the
  card is CoinGecko's own, labelled as theirs.)
- **The base rates** — what usually happens to tokens like this, measured
  by the cohort research below: of ~329,700 launchpad tokens launched
  Oct 5–12, 2026, ~494 were still indexed at day 30 and at most ~241
  still had real liquidity — **≤ ~0.07%**.

Three real verdicts, captured live on 13 Dec 2026:

**BONK — ALIVE.** Survived day 30 and far beyond: $1.26M liquidity,
$160,066 traded in 24h, over a million holders.

![BONK verdict: alive](docs/screenshots/02-verdict-alive-bonk.png)

**Shiba Intelligence (SI) — DYING.** A Pump.fun token 69 days old with
$1,604 of liquidity still parked — and $0 traded in 24h. Four holders;
the top 10 wallets hold 100%. The money is there, nobody is trading:
zombie liquidity.

![Zombie verdict: dying](docs/screenshots/03-verdict-dying-zombie.png)

**Blip — DEAD.** Launched on Meteora DBC, graduated on 7 Dec 2026, and
6.3 days later its liquidity is $0.30 with $0 traded. Liquidity already
gone before day 7.

![Blip verdict: dead](docs/screenshots/04-verdict-dead-blip.png)

**"pepe" — same name, many bodies.** Eight tokens share the name: six
alive, two dying, the earliest marked. One dying card claimed millions
in search liquidity; its real total reserve is $147. The comparison
ranks by the real number.

![Same-name comparison: pepe](docs/screenshots/06-compare-pepe.png)

## Run it

**Live demo: <https://denyafr14.github.io/still-alive/>** — the checker
checks any mint live. The page is static (GitHub Pages, `gh-pages`
branch: a copy of `public/` with the checker as the root page and the
research dashboard at `dashboard.html`) and falls back to a small
public backend at
<https://still-alive-checker.leviabdul03.workers.dev> (a Cloudflare
Worker, rate-limited to 20 checks/minute/IP with a 60-second per-mint
cache; see `backend/`). Paste a mint and the verdict is computed from
live CoinGecko data, labelled with its check time. Deep links work:
`?mint=<mint>` opens a verdict, `?q=pepe` opens the same-name
comparison.

To run everything yourself, no dependencies to install — Python 3.11+
standard library only.

```bash
git clone https://github.com/denyafr14/still-alive.git
cd still-alive

# Sample mode (no key needed): the checker page renders three bundled
# real verdicts (BONK alive, a zombie, a Dec 7 launch already dead),
# labelled with their capture time.
python3 server.py
# open http://127.0.0.1:8000/check.html

# Live checks: add your own CoinGecko API key. It is read from the
# environment only, stays server-side, and is never logged or returned.
cp .env.example .env   # put your key in .env (never commit .env)
set -a; source .env; set +a
python3 server.py
# open http://127.0.0.1:8000/check.html and paste any Solana mint
```

The cohort dashboard that backs the base rates is at
`http://127.0.0.1:8000/` (same server). It serves local cached results
and needs no key.

## How Coingecko API is used

CoinGecko's onchain API is the data source — without it there is
no product. The checker calls four endpoints per mint, server-side
(the API sends no CORS headers and the key must never reach the browser),
via `GET /api/check?mint=<mint>` — on `server.py` for a local run, or on
the hosted backend
(<https://still-alive-checker.leviabdul03.workers.dev>, `backend/`) for
the public demo — with a 60-second per-mint cache:

- `GET /onchain/networks/solana/tokens/{mint}` — name, symbol, price,
  FDV/market cap, total reserve, 24h volume, launchpad graduation
  details;
- `GET /onchain/networks/solana/tokens/{mint}/pools` — pools with
  creation times, reserves, volumes, and dex ids (origin, age, main
  pool);
- `GET /onchain/networks/solana/tokens/{mint}/info` — GT score, holder
  count and concentration, mint/freeze authority, honeypot flag,
  developer holding;
- `GET /onchain/networks/solana/tokens/{mint}/top_holders` — ranked
  holder percentages behind the top-5 account share (the info endpoint
  only carries top-10 distribution).

The cohort research behind the base rates uses two more:

- `GET /onchain/pools/megafilter` (Solana network, one dex at a time,
  sorted by pool creation time) — enumerates every pool created inside a
  weekly launch cohort (`collector.py`);
- `GET /onchain/networks/solana/pools/{address}` — re-checks each sampled
  pool at day 7 / day 30 (`checker.py`).

Every screen that shows data carries the text "Data by CoinGecko API".

## How Solana is used

The product is Solana-native end to end. The input is a Solana mint
address; every query is scoped to the Solana network; origin detection
recognises the Solana launchpads (Pump.fun, Meteora DBC, Raydium
LaunchLab, Boop.fun) versus plain DEXes; graduation state comes from the
launchpad bonding-curve lifecycle; mint/freeze authority and holder
concentration are Solana token properties. Each check also asks the
public Solana RPC (`getTokenLargestAccounts` + `getTokenSupply`) as a
fallback source for the top-5 account share; that method is currently
rate-limited to zero on the public endpoint (observed 13 Dec 2026), so
CoinGecko `top_holders` normally supplies the figure and the RPC answer,
when it comes, is labelled by source in the payload. The base rates the
verdict is judged against were measured on Solana launchpad cohorts.

Wallet scan connects a Phantom or Solflare wallet read-only: the page
reads the wallet's public key and nothing else. Read-only. We never ask
you to sign anything — no transactions, no message signing. The page
then reads the wallet's token accounts from the public Solana RPC
(`getTokenAccountsByOwner`, both token programs, from the visitor's own
browser — the RPC blocks datacenter egress, so the hosted backend's
`/api/wallet` is only a fallback; it works in local runs) and
batch-checks what the wallet holds. Pasting a mint by hand works the
same without a wallet.

Every verdict card also runs an exit test: a read-only Jupiter quote
simulation of selling about $100 (and about $10 when the impact is
material) of the token into USDC, showing the price impact or that
there is no route out at all. Quote only — no swap transaction is
ever built, signed, or sent. Jupiter's lite API answers browser
requests directly (CORS verified 13 Dec 2026), so the page calls it
from the visitor's browser; decimals come from the public Solana
RPC (`getTokenSupply`), with Jupiter's token search as fallback.

Same-name comparison handles the other consumer question: when a name
booms, copycats deploy under it, and the buyer cannot tell which token
is which. Type a name and the checker lines up the Solana tokens whose
name or symbol contains it (CoinGecko pool search, deduped by mint,
at most eight shown), each with the same alive/dying/dead verdict and
the components side by side: total reserve, 24h volume, age from the
oldest pool found, origin DEX, holder count and top-10 share, and
which socials are listed. The earliest of the group is marked. There
is no invented score and it is not a ranking of what to buy; ranking
is by total reserve, because pool-level reserve in search results can
be spoofed (observed 13 Dec 2026: a pool claiming $1.12B reserve for
a token whose total reserve was $113, which the comparison correctly
files as dying). Clicking a card opens the full verdict.

## The survival rule

One rule, used by the checker and the research alike. A token is
**alive** if and only if:

1. a CoinGecko record exists for it (still indexed), **and**
2. total reserve (liquidity) ≥ $1,000, **and**
3. trailing 24h volume > $0.

Below that: **dying** if it is indexed with $100–$1,000 reserve, or with
reserve parked but $0 volume (zombie liquidity); **dead** under $100;
**not indexed** if CoinGecko has no record. Missing reserve or volume
counts as failure, never as unknown. The research reports the rule at
three thresholds ($500 / $1,000 / $5,000) with Wilson 95% confidence
intervals so the sensitivity to the liquidity floor is visible.

### Honesty caveats

- **No fake probability.** The card shows the verdict, the checklist with
  real values, and the measured base rates — nothing invented. Fields the
  API does not return render as "not available"; honeypot classification
  is often `unknown` and is shown as unknown, never as a pass.
- **Age is a floor.** Age comes from the oldest *indexed* pool; the pools
  endpoint caps at 20 pools, so for tokens with many pools the true
  launch may be older. The card says so.
- **Base rates are survivors-only where labelled.** Per-launchpad pass
  rates at day 30 (Meteora DBC 15/44, Pump.fun 3/6 small-n, Raydium
  LaunchLab 7/13) are shares of pools *still indexed* at day 30, not
  cohort survival. The ≤ ~0.07% headline is the honest upper bound:
  ~329,700 launched → ~494 still indexed → at most ~241 passing the rule.
- **GT score is CoinGecko's**, labelled as theirs, not blended into our
  verdict.

## The research behind the base rates

Still Alive? is built on a launchpad survival study run during the
hackathon: follow Solana launchpad tokens from launch and measure how
many still have real liquidity after 7 and 30 days, by launchpad. The
dashboard (`public/index.html`, screenshot:
[docs/screenshots/05-dashboard.png](docs/screenshots/05-dashboard.png))
presents it; the checker turns it into a tool.

What the study found, measured 4 Dec 2026:

- **The CoinGecko megafilter is a live index, not an archive: dead pools
  vanish from it.** Of the Oct 5–12, 2026 launch week (~329,700 launches
  across Pump.fun, Meteora DBC, and Raydium LaunchLab), only ~494 pools
  were still indexed at day 30, and at most ~241 of those passed the
  survival rule — **≤ ~0.07%** of launches still had real liquidity.
  Retrospective cohorts therefore cannot be reconstructed; October rates
  are survivors-only and labelled that way everywhere.
- **The index decays fast.** Indexed pools/hour vs age: Meteora DBC
  ~74/h at 0–24h → ~9/h at 7–14d → ~0.3/h at 30–37d; Pump.fun
  ~1,374/h → ~2,100/h → ~8.7/h; Raydium LaunchLab ~19/h → ~3.4/h →
  ~0.5/h. Only ~0.1–0.4% of Oct 5–12 launches were still indexed at
  collection time.
- **Launch volume is enormous.** Pilot-measured launch rates (4 Dec
  2026): Pump.fun ~31 pools/min (~313,000/week), Meteora DBC ~1.4/min
  (~13,700/week), Raydium LaunchLab ~0.3/min (~3,000/week), Boop.fun
  0 launches in 7 days (3 pools in the whole index, newest 2 May 2025 —
  reported as ~0 launches, no cohort).
- **December forward cohorts**: forward snapshots were collected
  4–7 Dec, then stopped. December cohorts are incomplete and censored
  (the shipped Nov 30 and Dec 7 day-7 files evaluate no pools), so no
  December day-7 survival rate is claimed. A small live probe on 13 Dec checked 15
  fresh launchpad tokens from the Dec 7 cohort on day 6 — all 15 already
  had $0 24h volume. That is a 15-token probe, not a cohort statistic,
  and it is labelled as one wherever it appears.

Method notes: cohorts are weekly (Monday start). Pump.fun's volume makes
full enumeration impractical (~15,600 API pages/week), so its cohorts
are a systematic time-slice sample; Meteora DBC and Raydium LaunchLab
are fully enumerated. Censoring is explicit: a pool whose day-N date has
not arrived is excluded from N, never counted as failed. Stage (bonding
curve vs graduated) is tracked per pool.

Where the numbers live: `data/results/` ships the evaluated cohort
results the base rates are computed from (e.g.
`data/results/2026-10-05-day30.json`); `data/sample/pilot-oct.json` is
the labelled pilot sample. Raw snapshots (`data/snapshots/`, ~18 MB)
are gitignored — `collector.py` reproduces them from the megafilter with
an API key.

## What was built during the hackathon (1–15 Dec 2026)

Everything in this repo was built during the build window:

- **Cohort collection pipeline** (`collector.py`, `checker.py`,
  `config.py`) — megafilter enumeration with systematic time-slice
  sampling for Pump.fun, full enumeration for Meteora DBC and Raydium
  LaunchLab, forward snapshots 4–7 Dec (then stopped), day-7/day-30 survival
  evaluation with Wilson confidence intervals.
- **The survival study itself** — pilot launch-rate measurement, the
  live-index decay finding, the ≤ ~0.07% day-30 upper bound, and the
  survivors-only labelling discipline.
- **Launchpad Survival dashboard** (`public/index.html`, `app.js`,
  `styles.css`) — funnel, decay curve, per-launchpad cards, dot wall,
  threshold sensitivity, methodology.
- **Still Alive? checker** (`verdict.py`, `public/check.html`,
  `check.js`, `check.css`, `/api/check` in `server.py`,
  `capture_samples.py`, `public/sample-checks.json`) — per-mint survival
  verdicts judged by the study's rule against its measured base rates,
  with bundled real sample verdicts for keyless demo.
- **Hosted live backend** (`backend/`) — the same `/api/check` ported to
  a Cloudflare Worker (field-for-field verdict parity, tested offline
  against the sample captures) so the public demo can check any mint
  live, rate-limited with the key held as a worker secret.

## Project layout

```
README.md            this file
.env.example         placeholder for COINGECKO_API_KEY (copy to .env)
.gitignore           .env, data/snapshots/, __pycache__, *.mp4, *.mp3, video/
config.py            dex list, cohorts, thresholds, sampling design
collector.py         megafilter cohort snapshots (needs API key)
checker.py           day-7 / day-30 survival evaluation (needs API key)
verdict.py           Still Alive? verdict for one mint (pure computation)
capture_samples.py   refresh public/sample-checks.json (needs API key)
server.py            dashboard + checker server (/api/check needs API key)
backend/             hosted live backend (Cloudflare Worker, see its README)
public/              paper.css (shared obituary-editorial identity)
                     check.html, check.js, check.css (Still Alive? checker)
                     index.html, app.js, styles.css (cohort dashboard)
                     sample-checks.json (captured sample verdicts + raw data)
docs/screenshots/    README screenshots
data/results/        evaluated cohort results (base-rate evidence)
data/sample/         pilot-oct.json — labelled pilot sample
data/snapshots/      raw snapshots (gitignored, ~18 MB)
```

## Testing without a key

```bash
python3 -m py_compile config.py collector.py checker.py server.py verdict.py
python3 collector.py --cohort 2026-10-05 --dex pump-fun --dry-run
python3 checker.py --cohort 2026-10-05 --day 30 --dry-run
python3 server.py --port 8123   # then curl localhost:8123/api/health
# checker page + sample verdicts work without a key:
#   open http://127.0.0.1:8123/check.html  (local /api/check returns 503,
#   so the page falls back to the hosted live backend)
```

`--dry-run` makes no network calls and writes clearly marked fake data.

## Attribution

Data by CoinGecko API. Built for the Long Tail hackathon (CoinGecko API ×
Superteam Earn), 1–15 December 2026.

Type: Fraunces, IBM Plex Mono, Special Elite and Caveat, all SIL OFL,
loaded from Google Fonts with local serif/mono fallbacks.
