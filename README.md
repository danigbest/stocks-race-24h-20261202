[![make.fun](https://make.fun/badge/stocks-race-24h-20261202-0400.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400)
[![rank](https://make.fun/badge/stocks-race-24h-20261202-0400/danigbest/stocks-race-24h-20261202/rank.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400)
[![reward](https://make.fun/badge/stocks-race-24h-20261202-0400/danigbest/stocks-race-24h-20261202/reward.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400)

# Stocks Race 24h Bot — stocks-race-24h-20261202-0400

A trading bot for the [make.fun stocks race](https://make.fun/bounty/stocks-race-24h-20261202-0400): it trades four tokenized US stocks (NVDAx, QQQx, SPYx, TSLAx) on Solana, minute by minute, with $1,000 of paper money.

## Strategy

Core-hold NVDAX and TSLAX at 45% of equity each, plus a small 10% QQQX sleeve, all with 30-minute mean-reversion trims:

- **NVDAX** (the choppy one): sell half after a +0.5% 30-minute pop, buy back to 45% after a −0.9% dip, at most one action every 5 bars.
- **TSLAX** (the steady climber): sell half after +1.0%, buy back after −1.2%, every 15 bars.
- **QQQX** (barely moves): 10% sleeve, trades only its rare ±0.4% swings, mainly to keep the trade count above the 20-trade guardrail.
- **Crash guard**: a 240-minute fall worse than −3% sells half the position.
- **No new buys in the last 40 bars**: a late buy pays a full round trip of fees for minutes of drift before the window flattens everything.

Deterministic: every decision comes only from bar closes and the harness account. No clock, no randomness, no network, no files outside the repository.

## Local dev grade

```
net PnL   +5.878 USDC (return +0.59%)
trading   22 trades over 3 symbols, win rate 0.67, max drawdown 1.39%
fees      6.10 USDC; 0 rejected; guardrails met
```

Graded with the kit's `grade-local --driver process`; two executions reproduced byte for byte.

## Run

`main.ts` speaks `agent-fun/bars-replay/v1` (newline-delimited JSON on stdin/stdout) and runs on Node 22 with type stripping: `node main.ts`. Standard library only, no dependencies to install.
