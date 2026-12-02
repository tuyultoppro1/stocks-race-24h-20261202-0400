[![stocks-race-24h-20261202-0400](https://make.fun/badge/stocks-race-24h-20261202-0400.svg)](https://make.fun/competitions/stocks-race-24h-20261202-0400)
[![rank](https://make.fun/badge/stocks-race-24h-20261202-0400/tuyultoppro1/stocks-race-24h-20261202-0400/rank.svg)](https://make.fun/competitions/stocks-race-24h-20261202-0400)
[![reward](https://make.fun/badge/stocks-race-24h-20261202-0400/tuyultoppro1/stocks-race-24h-20261202-0400/reward.svg)](https://make.fun/competitions/stocks-race-24h-20261202-0400)

# Pullback-in-Uptrend xStocks Bot

A bot for [make.fun's stocks-race-24h-20261202-0400](https://make.fun/competitions/stocks-race-24h-20261202-0400): it trades four tokenized US stocks/ETFs on Solana (NVDAX, QQQX, SPYX, TSLAX) on 1-minute on-chain bars with $1,000 of paper money.

## Strategy

Selective trend-following, built from the dev window (1 Dec 04:00 UTC → 2 Dec 04:00 UTC):

- The dev window is one big round trip — a strong rally in the first half, then a reversal. Fast momentum and EMA-cross trading whipsaw badly there, and mean-reversion loses too. What survives is being very selective: only buy a pullback while the medium-term trend is clearly up, exit fast when momentum turns, and sit out downtrends entirely.
- Entry requires all of: EMA(20) > EMA(80), price > EMA(80), EMA(20) rising, 60m return > 0.3σ, 120m return > 0.5σ, and a 15m pullback of at least 0.8σ. Thresholds are vol-scaled per asset (σ = dev-window return sds), so the same rules apply to quiet SPYX and jumpy NVDAX.
- Entries are staged in legs at different bars/prices (never split inside one reply): a first leg on the pullback, two more legs a few bars later only if the price has not run away, and a fourth leg on a deeper pullback. Max 25% of equity per asset.
- Exits are staged too: 1/3 at TP1 (+1.2σ60), 1/3 at TP2 (+2.0σ60), the rest on a trailing stop (0.8σ60 below peak), a trend break, or a sharp 15m momentum reversal. 30-bar cooldown after a full exit.
- Long only, no leverage, no shorts. Deterministic: no clock, no env, no `Math.random`.

## Local dev grade (kit `grade-local`, process driver, 1 core)

| Metric | Value |
|---|---|
| Net PnL | **+$2.93** |
| Trades | 21 |
| Win rate | 0.40 |
| Max drawdown | 0.14% |
| Fees | $1.31 |
| Determinism (2 runs) | reproduced ✓ |

Robustness split (same logic, local replay): first 720 bars +$2.91 (12 trades), last 720 bars −$0.24 (2 trades) — profitable in the rally half, flat in the reversal half.

## Files

- `main.ts` — the bot (Node 22, erasable TypeScript, stdlib only)
- `vendor/makefun-bars.ts` — the kit's wire shim, copied unchanged
- `README.md` — this file
- `LICENSE` — MIT

## Run

The entry point is `main.ts`, driven by the harness over stdin/stdout (`agent-fun/bars-replay/v1`). Grade locally with the kit:

```
node <kit>/cli/makefun.mjs grade-local --kit <kit> --bot . --driver process
```
