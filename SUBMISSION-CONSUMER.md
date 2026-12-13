# Still Alive? — Long Tail submission draft (Consumer Apps)

Placeholders to fill before submitting: live demo URL, video URL.

## Project name

Still Alive?

## One-liner

Paste a Solana token, get its survival verdict — alive, dying, dead, or
not indexed — judged against measured data from ~330,000 launchpad
launches.

## Track

Consumer Apps

## Description

Most tokens launched on Solana launchpads are dead within days. The
person thinking about buying one has no easy way to know that. Price
charts still render, the token page still exists, and nothing says
"nobody has traded this in a day and the liquidity is about to vanish."

Still Alive? answers the one question that matters before buying: is
this token still alive? Paste a Solana mint address and you get a single
verdict card in plain language — ALIVE, DYING, DEAD, or NOT INDEXED —
with the reasons as a checklist of real values: liquidity, 24h volume,
launchpad origin and age, graduation state, holder count and
concentration, mint/freeze authority, honeypot flag, developer holding.
No black-box score, no invented probability. If CoinGecko has no record
of the token, that is shown as a verdict too, because the index is live
and dead tokens vanish from it.

What makes it different from a generic token checker is the data behind
the verdict. During the hackathon I ran a cohort study of Solana
launchpad tokens: of ~329,700 tokens launched Oct 5–12, 2026 across
Pump.fun, Meteora DBC, and Raydium LaunchLab, ~494 were still indexed at
day 30 and at most ~241 still had real liquidity (≥ $1,000 reserve and
24h volume > $0) — ≤ ~0.07%. Per-launchpad pass rates among still-indexed
pools at day 30: Meteora DBC 15/44, Pump.fun 3/6 (small n), Raydium
LaunchLab 7/13 — survivors-only, labelled that way in the product. Every
verdict card carries these base rates, so "dying" is not an opinion, it
is what almost always happens next. A small live probe on 13 Dec checked
15 fresh launchpad tokens from the Dec 7 cohort on day 6; all 15 already
had $0 24h volume. That is a 15-token probe, not a cohort statistic.

The survival rule is the same one the study measured with: alive means
still indexed, liquidity ≥ $1,000, and 24h volume > $0. Missing data
counts as failure, never as unknown. Fields the API does not return are
shown as "not available" — honeypot classification is often unknown and
is displayed as unknown, not as a pass. The GT score on the card is
CoinGecko's own and labelled as theirs.

The repo also contains the full cohort dashboard (funnel, index-decay
curve, per-launchpad results, methodology) and the collection pipeline
that produced the numbers, so every figure on the card can be traced to
data in the repo.

## How Coingecko API is used

CoinGecko's onchain API is the entire data source. Per check, the server
calls three endpoints for the mint on the Solana network:
`/onchain/networks/solana/tokens/{mint}` (price, market cap, total
reserve, 24h volume, launchpad graduation details),
`/onchain/networks/solana/tokens/{mint}/pools` (pool creation times,
reserves, dex ids — origin, age, main pool), and
`/onchain/networks/solana/tokens/{mint}/info` (GT score, holders and
concentration, mint/freeze authority, honeypot flag, developer holding).
The cohort study behind the base rates uses `/onchain/pools/megafilter`
to enumerate launch cohorts and `/onchain/networks/solana/pools/{address}`
to re-check pools at day 7 and day 30. The key stays server-side (the
API sends no CORS headers); sample verdicts bundled in the repo let
anyone try the UI without a key. Every screen showing data carries
"Data by CoinGecko API".

## How Solana is used

The product is Solana-native end to end: the input is a Solana mint
address, every query is scoped to the Solana network, origin detection
recognises the Solana launchpads (Pump.fun, Meteora DBC, Raydium
LaunchLab, Boop.fun) versus plain DEXes, graduation state comes from the
bonding-curve lifecycle, and mint/freeze authority plus holder
concentration are Solana token properties. The base rates were measured
on Solana launchpad cohorts.

## Team

Deny Afriyanto — X @bapaknyalord

## Links

- Live demo: <TODO: live demo URL>
- GitHub repo: https://github.com/denyafr14/still-alive
- Demo video (≤ 3 min): <TODO: video URL>
