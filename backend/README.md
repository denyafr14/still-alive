# Still Alive? checker backend (Cloudflare Worker)

The hosted demo page is static, CoinGecko sends no CORS headers, and the
API key must never reach the browser — so live checks need a small
server-side proxy. This Worker is that proxy: a faithful port of
`../server.py`'s `/api/check` handler and `../verdict.py`'s verdict
logic. The response JSON is identical in shape to the local server's,
so `../public/check.js` works against either backend unchanged: it
tries the same-origin `/api/check` first (local `server.py` run) and
falls back to this worker on static hosting or a keyless local server.

**Deployed 13 Dec 2026** at
<https://still-alive-checker.leviabdul03.workers.dev> — verified live:
`/api/health` reports `"checker": "live"`, and `/api/check` returns
alive / dying / dead / not-indexed verdicts with CORS `*`. Rate limit
20 checks/minute/IP, 60-second per-mint cache (below). The CoinGecko
key is held only as the `COINGECKO_API_KEY` worker secret.

## Routes

- `GET /api/health` → `{"ok": true, "checker": "live" | "no-key"}`
- `GET /api/check?mint=<base58>` → survival verdict for one Solana token
  mint (alive / dying / dead / not-indexed, checklist, base rates).
  - `400` invalid or missing mint
  - `429` rate limited (see below)
  - `502` CoinGecko upstream failure after one retry
  - `503` `COINGECKO_API_KEY` secret not set on the worker
  - A CoinGecko 404 is a verdict (`not-indexed`, HTTP 200), not an error:
    dead tokens vanish from the live index, and absence is the finding.
- `GET /api/compare?q=<name>` → same-name Solana tokens side by side:
  `{query, checked_at, method, count, counts, results[]}`, at most 8
  results ranked by total reserve, each with the single-mint verdict
  status, reserve, 24h volume, age from the oldest pool search
  returned (plus top pool), origin DEX, holders, top-10 share, socials
  listed, and `is_earliest` on the earliest of the group. Candidates
  come from `/onchain/search/pools` (name/symbol must contain the
  term, deduped by mint, cap 12), one `tokens/multi` call supplies
  total reserve for ranking (search pool reserve can be spoofed:
  $1.12B claimed vs $113 real, observed 13 Dec 2026), and `/info`
  covers the eight shown: at most 10 upstream calls, 5-minute cache,
  rate-limit cost 6 tokens. `400` invalid name, `429`/`502`/`503` as
  `/api/check`. An empty `results` is an honest empty state, HTTP 200.
- `GET /api/wallet?owner=<base58>` → token mints a wallet holds:
  `{"owner", "count", "tokens": [{"mint", "amount_ui", "decimals"}]}`
  sorted by amount descending, capped at 50 (`count` is the full
  number). Read from the public Solana RPC
  (`getTokenAccountsByOwner`, both token programs, endpoints tried in
  order: `api.mainnet-beta.solana.com`, `api.mainnet.solana.com`,
  `solana-rpc.publicnode.com`, Alchemy demo, OnFinality public,
  BlastAPI public). Sequential single calls, not a JSON-RPC batch:
  batching trips the per-method rate limit. Note the public RPC
  answers browser/residential IPs but returns 403 to Cloudflare
  egress (observed live 13 Dec 2026), so the page reads holdings from
  the visitor's browser first and this route is the fallback; it works
  in local `server.py` runs. Same rate-limit bucket and 60-second
  cache (per owner) as `/api/check`. `400` invalid owner, `502` when
  every RPC endpoint fails. Read-only chain data: connecting a wallet
  on the page only reads its public key; nothing is ever signed.

Per check, the worker fetches four CoinGecko Pro onchain endpoints
concurrently (`tokens/{mint}`, `.../pools`, `.../info`,
`.../top_holders`) with the key in the `x-cg-pro-api-key` header, one
retry on 429/5xx/transport errors, plus a Solana public-RPC fallback
(`getTokenLargestAccounts` + `getTokenSupply`, one batched POST) for
the top-5 account share. That RPC method is currently rate-limited to
zero on the public endpoint (observed 13 Dec 2026), so CoinGecko
`top_holders` normally supplies the figure; RPC failure just omits the
fallback. Info/top_holders failure degrades to absent fields;
token/pools hard failure surfaces as 502 rather than a dishonest verdict.

## Abuse controls

This is a public read-only demo endpoint (CORS `*`), so the key's quota
needs protection:

- **Rate limit:** 20 checks/minute/IP (token bucket, `429` +
  `Retry-After` beyond that). Counts every validated check, cached or not.
- **Cache:** 60 seconds per mint, so repeat checks cost no upstream calls.

Both live in isolate memory. Cloudflare isolates are ephemeral and
per-datacenter, so these are best-effort approximations, not hard
guarantees — enough to stop casual quota burn, not a determined attacker
with many IPs. The key itself is an env secret: never logged, never in a
response, never in this repo.

## Deploy

```sh
cd backend
npx wrangler login
npx wrangler secret put COINGECKO_API_KEY   # paste the key when prompted
npx wrangler deploy
```

`wrangler.toml` carries no `account_id` and no secrets. The checker
page already points at the deployed worker as its fallback backend
(`LIVE_BACKEND` in `../public/check.js`); after a redeploy, verify:

```sh
curl https://still-alive-checker.leviabdul03.workers.dev/api/health
curl "https://still-alive-checker.leviabdul03.workers.dev/api/check?mint=DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263"
```

## Tests

Offline exactness — recomputes the three bundled sample verdicts from
their stored raw CoinGecko responses and requires a field-for-field
match with what `verdict.py` produced:

```sh
node backend/test-verdict.mjs
```

One deliberate exception: `checked_at`. Python stamps microseconds; JS
Dates carry milliseconds, so the worker's stamp ends in `000Z` where
Python's may not. Same format, last three digits always zero.

## Parity notes vs verdict.py / server.py

- Checklist strings match digit for digit, including Python's
  round-half-to-even formatting (implemented on the exact decimal
  expansion; see `fmtFixed` in `worker.js`).
- The 503 message names the worker secret instead of the local
  `python3 server.py` restart; shape (`{"error": ...}`) is unchanged.
- `/api/health` is the slim `{"ok", "checker"}` shape; the local server
  additionally reports cohort counts for the dashboard.
- Edge cases that cannot occur in real CoinGecko JSON (numeric strings
  like `"1_000"` or `"nan"`, naive timestamps without timezone) follow
  JS semantics instead of Python's.
