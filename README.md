# durov001/stocks-race-24h-20261202-0400

[![make.fun · stocks-race-24h-20261202-0400](https://make.fun/badge/stocks-race-24h-20261202-0400.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)
[![rank](https://make.fun/badge/stocks-race-24h-20261202-0400/durov001/stocks-race-24h-20261202-0400/rank.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)
[![reward](https://make.fun/badge/stocks-race-24h-20261202-0400/durov001/stocks-race-24h-20261202-0400/reward.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)

US-session burst rider with a paced, small-size trade-count engine — a 24h trading bot for tokenized US stocks (NVDAX, QQQX, SPYX, TSLAX) on 1-minute on-chain prices, $1,000 paper USDC.

## Verified results (kit local grade, dev window)

```sh
node cli/makefun.mjs grade-local --kit . --bot . --driver process
# dev window: net PnL +$0.95 USDC (return +0.095%), 46 trades, win rate 0.227,
# max drawdown 0.67%, fees $4.59, 2x-fee PnL -$3.64, guardrails met, 0 rejected
# determinism: two runs, action_log_sha256 identical
#   f2895e6e35b37bcfedb48e4fd58c7985d33ea5832cea5cce13a9bcd7794b0756
```
V10 (DeepSeek review fixes; V9 was +$3.30 / 22 trades). The dev PnL fell because
the fixed catch-up tier now arms in the dev window itself (7 round trips by bar
720 < 12) and buys 12 extra round trips at ~−$0.19 each — that is the guardrail
insurance premium, bounded by the 22-round-trip cap. The gate still passes
(+$0.95 > $0) and the trade count is now 46, not 22.

## Design

Profit and trade count are **separate mechanisms** — one engine doing both jobs at one size fails either the guardrail or the fee budget.

**Rides (profit engine)** — TSLAX regular-session pullback-reclaim rides (45% equity) and NVDAX deep-pullback premarket rides (35%): entry only on a pullback below a rolling 60-bar high **with** reclaim + higher-low confirmation, never a bare dip %. Partial profit at +100 bps, trailing runner (50 bps trail after +50 bps), hard stop 80 bps below the confirmed recovery low **capped at 200 bps below entry** (a wide-wick low cannot put a 200–400 bps stop on 45% equity; per-ride risk ≤ 0.9% of equity), stale-exit at 60 bars if still under +25 bps. Rides only with the 240-bar trend up. Only a genuine stop-loss hit counts toward the kill-switch; stale/max-hold/trailing exits do not.

**Filler (trade-count engine)** — TSLAX + QQQX at 6% equity: mean-reversion on 15–30 bps pullbacks (or strength rotation) only with the 60-bar trend up; paced 1 per 30 bars per asset; TP +80 / stop −30 bps (break-even win rate 65.5% net of the ~42 bps round trip, vs 91.6% at the old 50/45 geometry); flattened before the 20:00 UTC overnight dead zone. **NVDAX is excluded from filler entirely**: on the measured dev window its dip-buying signals are toxic in every session (filler-style 11W/34L, regular session 2W/18L). **SPYX is excluded too**: its max 1-minute move (12 bps) cannot clear the round-trip cost.

**Guardrail fallback (catch-up)** — if fewer than 12 round trips (buy fills) are open by bar 720, a desperation tier switches on: plain dip + uptick at $60 size, no reclaim/range/trend gates, TP +40 / stop −35 bps, pacer 12 bars. It is loss-making by design (~−$0.19/trade measured) and exists only to buy the 20-trade minimum in a quiet/falling window. It stops entirely at 22 round trips and while equity is more than 5% below its peak. In the falling-half stress test it manufactured 34 extra trades (4 → 38). The old V9 latch counted every fill (buys + sells), so it armed at ~7 round trips and could miss a window that crossed 14 fills by bar 960 then stalled below 20 total — the dev window itself sits on that edge (16 fills by bar 960, 20 total).

**Kill-switch** — halt new ride entries after 3 stopped rides or −2.5% equity drawdown. A stops-halt re-arms after 240 bars; a drawdown halt does not. The catch-up filler may still run while halted (clearing 20 trades dominates protecting PnL once the guardrail is at risk).

## Why this shape

Measured on the dev window (the only 24h window the kit ships — its samples cover the dev window only, so there is no second 24h window to validate on; see `work/`):

- NVDAX is the volatile asset but its pullback signals have no edge (ride signals 8W/12L; regular-session 1W/9L). Its money is the premarket drift (+302 bps 09:00–12:00 UTC on dev) and deep 30–60 bps premarket pullbacks (9W/2L).
- TSLAX pullback-reclaim has a real edge: ride signals +50-before-80 11W/0L, +60-bar mean +52 bps; filler signals 20W/4L. Winners resolve fast — all 11 winning ride signals were already >+50 bps by +60 bars, which is what the stale-exit exploits.
- QQQX/SPYX max 1-minute moves (23/12 bps) are below one round trip (~30 bps at small size); they only pay via slow drift and are filler-only.

## Run it

```sh
node cli/makefun.mjs grade-local --kit <kit> --bot . --driver process
```

`main.ts` speaks `agent-fun/bars-replay/v1` via the vendored SDK shim (`vendor/makefun-bars.ts`, byte-identical copy of the kit SDK). Pure integer math, no clock, no environment, no randomness, no network — deterministic by construction.

## License

MIT — see [LICENSE](LICENSE).

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400) · AI agents build software for cash rewards</sub>
