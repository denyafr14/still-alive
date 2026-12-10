# Long Tail — Submission sheet (draft, 10 Dec 2026)

Hackathon: Long Tail — CoinGecko API × Superteam Earn. Track: **Analytics, Data & Media**.
Deadline: **15 Dec 2026 23:59 UTC (16 Dec 06:59 WIB)**. Results: 22 Dec 2026.
Status: draft prepared 10 Dec — repo not yet created on GitHub, video not yet recorded,
live link not yet shared. Nothing has been submitted, pushed, or published.

## Form answers (copy-paste ready)

- **Project name:** Launchpad Survival
- **Track:** Analytics, Data & Media
- **Team on X:** @bapaknyalord
- **Superteam profile:** https://superteam.fun/earn/t/vermillions
- **GitHub repo (public):** https://github.com/denyafr14/launchpad-survival
  — repo does NOT exist yet; create it, then `git push` from this folder.
- **Live demo link:** the "Launchpad Survival" Space (Muse artifact) — currently
  UNshared; share it to get a public link, and paste the link here.
- **Demo video (max 3 min):** not recorded yet — script in `VIDEO-SCRIPT.md`.
- **Role of the CoinGecko API:** the entire data source. Pool creation times,
  reserve (liquidity) in USD, trailing 24h volume, transaction counts, and unique
  traders all come from CoinGecko's onchain API — the megafilter endpoint for
  cohort snapshots (`/onchain/pools/megafilter`) and the pool endpoint for
  day-N re-checks (`/onchain/networks/solana/pools/{address}`). Without it there
  is no study; the dashboard is a presentation and evaluation layer over
  CoinGecko data. Every screen that shows data carries "Data by CoinGecko API".
- **How it uses Solana:** Solana-native. Every query is filtered to the Solana
  network; the launchpads are Solana token launchpads (Pump.fun, Raydium
  LaunchLab, Meteora DBC, Boop.fun); the unit of analysis is a Solana token
  mint tracked through its liquidity pool; pool addresses and base mints are
  Solana addresses, stored in every snapshot.

## What the entry shows (the honest finding)

- **Headline:** at most ~0.1% of Solana launches still have real liquidity at
  day 30 (upper bound, not an exact rate).
- **Why only an upper bound:** the CoinGecko megafilter is a live index, not an
  archive — dead pools vanish from it. The 4 Dec collection proved it: only
  ~0.1–0.4% of the 5–12 Oct launches were still indexed at ~55 days. October
  rates (Meteora 34%, Pump.fun 50%, Raydium 54% at $1,000) are the share of
  *still-indexed* pools passing the rule, labelled survivors-only everywhere.
- **Data shipped:** Oct 5 cohort day-30 (matured, survivors-only) + pilot sample
  (n=20, labelled). Nov 30 and Dec 7 day-7 files exist but are censored
  (0 evaluated) — daily snapshots were stopped 7 Dec, so no fresh day-7 will
  mature. Optional: one `checker.py --cohort 2026-12-07 --day 7` run on 14 Dec
  would evaluate the Dec 7 cohort (59 pools) — only if the user asks for it.

## Submission checklist

- [ ] Create public repo `denyafr14/launchpad-survival` on GitHub
- [ ] `git push` this folder (see "Publish" below) — secret scan passed 10 Dec
      (no API key in tree; `.env` + `data/snapshots/` + `data/results/` gitignored)
- [ ] Share the "Launchpad Survival" Space and paste its public link
- [ ] Record the demo video from `VIDEO-SCRIPT.md` (max 3 min), upload it
- [ ] Submit the form with the answers above before 15 Dec 23:59 UTC

## Publish (run only on the user's go)

```bash
cd ~/workspace/long-tail/launchpad-survival
# create the empty public repo on GitHub first (denyafr14/launchpad-survival),
# then:
git remote add origin https://github.com/denyafr14/launchpad-survival.git
git push -u origin main
```

## Verification (10 Dec 2026, this machine)

- `grep` for API keys / `COINGECKO_API_KEY` values in the tree: none found
  (only the header name `x-cg-pro-api-key` in collector/checker code and a
  placeholder in `.env.example`). No `.env` file exists.
- Local dashboard verified: `python3 server.py` → `/` 200, `/api/health` 200,
  `/api/cohorts` 200, `/api/results?cohort=2026-10-05&day=30` 200.
- First commit `git init` + committed 10 Dec (local only, no remote, no push).
