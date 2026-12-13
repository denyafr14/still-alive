# Still Alive? — final submission preview (Superteam Earn, Long Tail)

Exact field contents as they will be entered in the form. Source:
SUBMISSION-CONSUMER.md, video URL filled 13 Dec 2026. Not yet
submitted; awaiting owner validation.

## Project name

Still Alive?

## One-liner

Paste a Solana token, get its survival verdict: alive, dying, dead, or
not indexed. Judged against measured data from ~330,000 launchpad
launches.

## Track

Consumer Apps

## Description

Most Solana launchpad tokens die within days. Their price chart may
still render, but nothing tells a normal buyer: nobody traded this
today, and the liquidity is almost gone.

Still Alive? answers one question before you buy: is this token still
alive? Paste a mint address. You get one verdict card:

- **ALIVE, DYING, DEAD, or NOT INDEXED**, in plain language.
- The detail behind it: price, market cap, liquidity, 24h volume,
  depth ratios, buys and sells, age, launchpad origin, graduation
  state, biggest pools, holder count, top-5 account share, developer
  holding, and CoinGecko's GT score.
- A checklist with real values, not a black-box score: still indexed,
  liquidity at least $1,000, 24h volume above $0, mint and freeze
  authority, honeypot flag, developer holding, holder concentration.
- A cause-of-death line on every card ("Never graduated. Bonding
  curve stalled at 10.9%.") and an age-context line set against
  measured indexed-pool decay, basis printed on the card.
- "Copy obituary", "Share on X", and "Download certificate" (a
  1200×630 death-certificate image) for sharing the verdict anywhere.
- Batch check: paste up to 20 mints, get one verdict row each.
- Wallet scan: connect Phantom or Solflare read-only (public key only;
  we never ask you to sign anything) and every token the wallet holds
  is checked, with a summary of how many are still alive.
- Exit test on every verdict card: a read-only Jupiter quote
  simulation of selling about $100 into USDC. "Selling ~$100 moves
  the price under 0.01%" for a liquid token; "no Jupiter route out"
  for a dead one. Quote only, never a transaction.
- Same-name comparison: type a name (pepe, cat, dog) and every Solana
  token carrying that name lines up side by side, up to eight, each
  with the same verdict and the components visible: market cap (or FDV,
  labelled as FDV when market cap is not returned), reserve, volume,
  age, origin, holders, socials listed, earliest of the group marked.
  When a name booms and copycats deploy under it, this shows which
  ones are still alive. No invented score, not a ranking of what to
  buy. Clicking a card opens the full verdict.

"Not indexed" is a verdict, not an error. CoinGecko's index is live:
dead tokens vanish from it. Absence is part of the answer.

The difference is the data behind the verdict. I measured Solana
launchpad cohorts during the hackathon. Of ~329,700 tokens launched
Oct 5–12, 2026 across Pump.fun, Meteora DBC, and Raydium LaunchLab,
~494 were still indexed at day 30. At most ~241 still had real
liquidity (reserve at least $1,000 and 24h volume above $0):
**≤ ~0.07%**. Among still-indexed pools, pass rates were Meteora DBC
15/44, Pump.fun 3/6 (small n), and Raydium LaunchLab 7/13. These are
survivors-only rates, labelled that way in the product.

A live probe on 13 Dec checked 15 fresh Dec 7 launchpad tokens on
day 6. All 15 already had $0 24h volume. That is a 15-token probe,
not a cohort statistic.

Missing data counts as failure, never as a pass. If CoinGecko does
not return a field, the card hides it or says "not available".
Honeypot status is often unknown, and is shown as unknown.

The repo includes the cohort dashboard and collection pipeline, so
every number on the card can be traced back to data in the repo.

## How Coingecko API is used

CoinGecko's onchain API is the entire data source. Each live check
calls four Solana endpoints server-side:

- `/onchain/networks/solana/tokens/{mint}` — price, market cap, FDV,
  total reserve, 24h volume, launchpad graduation.
- `/onchain/networks/solana/tokens/{mint}/pools` — pool age, reserves,
  volumes, DEX, origin, main pool, biggest pools.
- `/onchain/networks/solana/tokens/{mint}/info` — GT score, holders,
  concentration, mint/freeze authority, honeypot flag, developer
  holding, socials.
- `/onchain/networks/solana/tokens/{mint}/top_holders` — top-5 account
  share, labelled as including pool vaults.

Same-name comparison adds `/onchain/search/pools` (Solana, name
search with base-token include) to find candidates, one
`/onchain/networks/solana/tokens/multi/{mints}` call for every
candidate's total reserve, and `/info` for the eight shown. Ranking
uses total reserve, never search pool reserve, which can be spoofed:
on 13 Dec 2026 a search pool claimed $1.12B reserve for a token whose
total reserve was $113. The comparison files it as dying, correctly.

The cohort study uses `/onchain/pools/megafilter` to enumerate launch
cohorts and `/onchain/networks/solana/pools/{address}` to re-check
pools at day 7 and day 30.

The public demo checks any mint live through a small rate-limited
backend. The API key stays server-side; it never reaches the browser.
Bundled sample verdicts let anyone try the UI without a key. Every
screen showing data carries "Data by CoinGecko API".

## How Solana is used

The product is Solana-native: the input is a Solana mint, every query
is scoped to Solana, origin detection recognises Pump.fun, Meteora
DBC, Raydium LaunchLab, and Boop.fun, graduation comes from the
bonding-curve lifecycle, and mint/freeze authority and holder
concentration are Solana token properties. Wallet scan connects
Phantom or Solflare read-only — public key only, never a signature —
and reads the wallet's token accounts from the Solana RPC
(`getTokenAccountsByOwner`) to check everything it holds. The exit
test quotes a simulated sale through Jupiter, Solana's main
aggregator, read-only. The base rates were measured on Solana
launchpad cohorts.

## Team

Deny Afriyanto — X @bapaknyalord

## Links

- Live demo: https://denyafr14.github.io/still-alive/
- GitHub repo: https://github.com/denyafr14/still-alive
- Demo video (≤ 3 min): https://x.com/bapaknyalord/status/2132071548937015538
