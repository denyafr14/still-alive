# Launchpad Survival — Demo video script (max 3:00)

Record in English, screen-record the dashboard (the "Launchpad Survival" Space
or local `python3 server.py` → http://127.0.0.1:8000/). One continuous take is
fine; pause between sections. Total: ~2:50.

## 0:00–0:20 — Hook

> "Launching a token on Solana is easy. Lasting is different.
> We followed every token launched from four Solana launchpads and asked one
> question: how many still have real liquidity after 7 and 30 days?
> The honest answer: at most about one in a thousand."

Show: hero headline, "≤ ~0.07%".

## 0:20–1:00 — The finding

> "This is the decay curve. The CoinGecko index itself decays — dead pools
> vanish from it. Of roughly 330,000 launches in one October week, only about
> 500 were still indexed at day 55. Of those, at most 241 still passed our
> survival rule. That is why the headline is an upper bound, not an exact rate.
> October rates — Meteora 34%, Pump.fun 50%, Raydium 54% — are shares of
> still-indexed pools, and the dashboard labels them exactly that."

Show: funnel (329,700 launches → ~494 still indexed → ≤ ~241 pass), decay
curve (indexed pools/hour vs age), the survivors-only labels.

## 1:00–1:50 — Dashboard tour

> "Four launchpads: Pump.fun, Raydium LaunchLab, Meteora DBC, Boop.fun.
> Boop had zero launches in the pilot week — the dashboard says so instead of
> drawing an empty chart. Each card shows the survival rate at the selected
> threshold — five hundred, one thousand, or five thousand dollars. The Wilson
> 95% interval appears only on Meteora; the other samples are under thirty, so
> theirs is suppressed. The dot wall is real pools: 63 of them, filled dots
> survived."

Show: 4 launchpad cards, threshold toggle ($500 / $1,000 / $5,000), CI whiskers,
dot wall, Boop "0 launches".

## 1:50–2:30 — Methodology (the honest part)

> "A token survives at day N if its CoinGecko record still exists, its reserve
> is above the threshold, and its trailing 24-hour volume is above zero.
> Missing record, missing reserve, missing volume — that counts as a failure,
> never as unknown. December cohorts are forward cohorts, snapshotted daily
> from launch, so their denominator is real launches. Day 7 becomes measurable
> December 11 to 14; day 30 for December launches lands in January, after the
> hackathon — and the dashboard says so, labelled censored."

Show: survival-rule section, censored labels on the December cohorts.

## 2:30–2:50 — How to run it

> "Everything runs from the public repo with Python's standard library only —
> no dependencies. `python3 server.py` and the dashboard is live. All data is
> by the CoinGecko API, and the study is Solana-native end to end."

Show: README quick start, `python3 server.py`, "Data by CoinGecko API" on screen.
End card: project name, repo URL, "Data by CoinGecko API".

## Recording checklist

- [ ] Dashboard open, real numbers visible (not the pilot sample)
- [ ] "Data by CoinGecko API" visible on screen at least once
- [ ] Keep it under 3:00 (aim 2:50)
- [ ] Upload (YouTube unlisted or direct upload, per the form) and paste the link
      into SUBMISSION.md
