# Crowd-Gated Reserve Ladder — Pump.fun 6H Paper Sprint (Dec 15)

[![make.fun](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815/marzukymavlogig-cloud/u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815/marzukymavlogig-cloud/u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815)

Bounty: https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815

A deterministic paper-trading bot for make.fun's `pumpfun-replay/v2` harness:
10 SOL paper capital, at most 5 open positions, buys capped at 1% of a
curve's real SOL reserve per batch, 2-slot fill latency, ~1.25% curve fees
per side. Ranked by net PnL against a hold-cash baseline of 0 SOL, with
guardrails of >= 0.01 SOL round trips on >= 20 coins and <= 50% drawdown.

## Strategy

Most pump.fun curves die, and chasing a single pump buys the top. This bot
only enters crowd-confirmed curves already well on the way to graduation:

- **Entry gate:** real reserve >= 25 SOL, >= 50 distinct buyers since
  creation with >= 15 first-time buyers in the last 60 slots, net inflow
  >= 12 SOL over those 60 slots, price near its window high, no single
  buyer dominating the tape.
- **Ladder sizing:** stake cap 6% of equity per position; first buy at the
  per-batch size cap, then slow add-ons (15% of the stake cap) on traded
  batches only while the position is at/above cost and inflow stays
  non-negative. Larger/faster deployment lost in every offline sweep —
  own price impact and hammering into dumps dominate.
- **Exits:** 20% stop versus cost, wide 45% trailing stop from the best
  close value (valued on harness marks, which include our own impact),
  hard fade in 60-slot net flow, or a 300-slot time limit. Failed/rejected
  exit sells are retried. Completing curves are closed by the replay.
- **Guardrails:** tiny probe round trips on liquid curves keep the
  distinct-coin count on pace; total exposure capped at 18% of equity.

Deterministic: no clock, no randomness, no network, no environment reads.

## Dev-window results (local replay, kit dataset)

The dev kit is a 24h calibration window; the final is a fresh 6h window.

- Full dev window: **+4.86 SOL net PnL** (baseline 0), 239 fills,
  64 coins, 66 round trips (20 wins), max drawdown 12.0%.
  Without failed txs +4.83 SOL; at 2x fees +3.62 SOL.
- Four 6-hour folds (capital reset each): +0.34 / -0.04 / +1.07 / +3.18 SOL,
  26-31 coins per fold, drawdown <= 10.1% per fold.

## Run

The grader runs the entrypoint directly (Node >= 22.18, no install):

```sh
node main.ts
```

It speaks `agent-fun/replay/v2` on stdin/stdout via the vendored kit SDK
shim in `vendor/makefun-bot.ts`; the strategy itself is `strategy.ts`.

Offline backtest / parameter sweep against a downloaded kit:

```sh
node tools/backtest.ts <kit dir>                  # default params
node tools/backtest.ts <kit dir> '{"stakeFrac":0.04}'
node tools/backtest.ts <kit dir> --sweep '{}' '{"minNetSol":[8,12,16]}'
```

`tools/sim.ts` is a local port of the kit's replay market model used only
for these offline sweeps; the bot never imports it.

## Layout

- `main.ts` — entrypoint
- `strategy.ts` — the strategy and its parameters
- `vendor/makefun-bot.ts` — kit SDK shim, vendored byte for byte
- `tools/` — offline backtest/sweep tooling (not run by the grader)
- `LICENSE` — MIT
