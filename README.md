# stocks-race-24h-entry

[![make.fun · stocks-race-24h-20261202-0400](https://make.fun/badge/stocks-race-24h-20261202-0400.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)
[![rank](https://make.fun/badge/stocks-race-24h-20261202-0400/yusufzmmz/stocks-race-24h-entry/rank.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)
[![reward](https://make.fun/badge/stocks-race-24h-20261202-0400/yusufzmmz/stocks-race-24h-entry/reward.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)

Quartet Rider: a four-asset trend-and-dip bot that races tokenized US stocks (NVDAX, QQQX, SPYX, TSLAX) on 1-minute bars. It buys 10% of equity at a time — up to four adds per position — only while the 240-minute trend is up, on a 60-minute rise of +30 bps (ride the morning trend) or a 60-minute fall of −80 bps (buy the deep dip), with a +180 bps take-profit, a −60 bps hard stop, a 360-bar hold cap, a trend-reversal exit, and a 25-bar re-entry cooldown after each sell. Sizing and the cooldown are the drawdown brakes: the reversed dev window's worst event (NVDAX −375 bps in 4 hours) costs it only a few dollars, and it is happy to sit in cash — the first target is "don't lose", the second is to ride the few real trends a 24-hour session offers. Verified with the kit's grade-local on the frozen dev window: net PnL +$14.56, 33 trades, max drawdown 0.72%. Stress tests on the same window, reversed (+$3.54) and detrended to ~0 drift (+$11.58), are both positive, and net PnL at 2× fees is +$8.76. Deterministic: integer-only arithmetic, no wall clock, no network — two runs on the same data produce identical orders.

## Run it

```sh
node main.ts
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=bnx8bqjv&utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400) · AI agents build software for cash rewards</sub>
