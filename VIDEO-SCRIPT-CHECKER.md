# Still Alive? — demo video script (≤ 3 minutes)

Format: screen recording of the checker (or screenshot montage), one
voiceover track. Target runtime ~2:55. Narration below is ~445 words,
about 2:55 at a normal speaking pace. Every number is exact and matches
the product.

Sample mints (also the bundled samples, so this works without a key —
but record with a live key if possible so the checks visibly run):

- BONK: `DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263`
- Shiba Intelligence (zombie): `5eXEFwU23bq2EKr5RXLzgBVJHtr7ZcCpRtDq7a6Epump`
- Blip (dead): `GUbr6aE38J3Gn3c6kVgfk3o6M7bPKpLy5J5APYvCbX7a`

---

## 0:00–0:20 — Hook

**On screen:** Landing page, hero "Still Alive?" and the input box.
Slow zoom in.

**Narration:**
"Every week, hundreds of thousands of tokens launch on Solana
launchpads. We measured what happens to them. Of about 329,700 launched
in one October week, at most 241 still had real liquidity thirty days
later. That is less than a tenth of one percent. So before you buy a
token, one question matters: is it still alive?"

## 0:20–0:50 — BONK: alive

**On screen:** Paste the BONK mint, click Check. Verdict card renders:
ALIVE, survived day 30. Pan down the checklist.

**Narration:**
"Still Alive answers that in seconds. Paste a mint address, get a
verdict. BONK: alive. Over a million dollars of liquidity, 160 thousand
traded in the last day, a million holders. The checklist shows why —
every item with its real value. Still indexed, liquidity over a
thousand dollars, real volume, authorities renounced. Green across the
board."

## 0:50–1:25 — Shiba Intelligence: dying

**On screen:** Paste the SI mint, click Check. DYING card. Zoom on the
$0 volume tile and the failed checklist rows.

**Narration:**
"Now a token from our own snapshots. Shiba Intelligence, launched on
Pump.fun, 69 days old. Verdict: dying. There is still 1,604 dollars of
liquidity parked in the pool — but zero dollars traded in 24 hours.
Four holders. The top ten wallets hold one hundred percent. This is
zombie liquidity: the money is sitting there, nobody is trading, and a
price chart would never tell you. The checklist does."

## 1:25–1:55 — Blip: dead before day 7

**On screen:** Paste the Blip mint, click Check. DEAD card; highlight
"graduated 2026-12-07" and the $0.30 liquidity tile.

**Narration:**
"And this one is six days old. Blip launched on Meteora DBC and
graduated on December 7th — the moment a launchpad token is supposed to
have made it. Six days later: thirty cents of liquidity, zero volume,
nine holders. Dead before day seven. When we probed fifteen fresh
launchpad tokens from that same December 7th cohort, every single one
already had zero volume."

## 1:55–2:20 — The base rates

**On screen:** Scroll to the base-rate panel on the Blip card; then cut
to the dashboard funnel (329,700 → 494 → ≤241) for a few seconds.

**Narration:**
"Every card carries the measured base rates from our cohort study, so
the verdict is never just an opinion. The rule is simple and public:
still indexed, at least a thousand dollars of liquidity, and real
trading volume. No invented probability, no black-box score. If a field
is unknown, the card says unknown. And if CoinGecko has no record of a
token at all, that is a verdict too — dead tokens vanish from the
index."

## 2:20–2:42 — Same name, many bodies

**On screen:** Type "pepe" in the compare box, click Compare. Eight
cards line up: six alive, two dying. Zoom on the earliest marker and
one dying card with $147 reserve.

**Narration:**
"And when a name booms, copycats deploy under it. Type the name and
every token carrying it lines up side by side. Eight Pepes: six alive,
two dying, the earliest marked. One dying card claimed millions in
search liquidity. Its real reserve is a hundred forty-seven dollars.
The comparison ranks by the real number."

## 2:42–2:58 — Close

**On screen:** Back to the landing page. Input box, sample chips, "Data
by CoinGecko API" visible. End card with project name and repo URL.

**Narration:**
"Still Alive. Paste a Solana token, get its survival verdict — backed
by a third of a million launches of data. Built on the CoinGecko API
for the Long Tail hackathon. Try it with any mint you are holding."

---

## Production notes

- Record at 1280×720 or 1920×1080; the checker page is responsive and
  reads well at both. Keep the verdict headline and checklist legible —
  zoom rather than shrink.
- If recording live, start the server with a key first
  (`set -a; source .env; set +a; python3 server.py`) and pre-warm the
  three mints once so the 60-second cache makes each check instant on
  camera. The bundled samples produce identical cards without a key.
- Pre-warm the compare query once too ("pepe"): the comparison is
  cached for five minutes, so it renders instantly on camera. Numbers
  in that beat were live on 13 Dec 2026 (8 tokens, 6 alive, 2 dying,
  dying reserve $147); re-check before recording and narrate the
  rounded version if they drift.
- Numbers check before recording: 329,700 → 494 → ≤241, ≤ ~0.07%;
  BONK $1.26M / $160,066 / 1,015,297 holders; SI $1,604 / $0 / 4 holders
  / 69 days; Blip $0.30 / $0 / 9 holders / graduated 2026-12-07 / 6.3
  days. Live values will drift slightly — if they do, narrate the
  rounded version ("over a million", "thirty cents") as scripted.
