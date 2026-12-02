# stocks-race-24h-entry

[![make.fun · stocks-race-24h-20261202-0400](https://make.fun/badge/stocks-race-24h-20261202-0400.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)
[![rank](https://make.fun/badge/stocks-race-24h-20261202-0400/yusufzmmz/stocks-race-24h-entry/rank.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)
[![reward](https://make.fun/badge/stocks-race-24h-20261202-0400/yusufzmmz/stocks-race-24h-entry/reward.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)

Quartet Rider: a four-asset trend-and-dip bot that races tokenized US stocks (NVDAX, QQQX, SPYX, TSLAX) on 1-minute bars. It buys only while the 240-minute trend is up, on a 60-minute rise of +30 bps (ride the morning trend) or a 60-minute fall of −80 bps (buy the deep dip), with a +180 bps take-profit, a −60 bps hard stop, a 360-bar hold cap, a trend-reversal exit, and a 25-bar re-entry cooldown after each sell. Adds pyramid: the first add is 10% of equity and each later add grows by 30% (10%, 13%, 16%, 19%, 22%), up to five adds per position at least 10 bars apart, so the bot leans hardest into the trends that keep confirming — still capped by the 50% per-asset weight room. Each buy is floored at $110 before the cash and weight caps, so an equity dip below $1,000 can never shrink a tranche under the $100 order minimum and lock the bot out of the rest of the race (a lockout found in post-build simulation). Verified with the kit's grade-local on the frozen dev window: net PnL +$17.66, 26 trades, max drawdown 0.64%, and net PnL at 2× fees is +$12.76. Stress tests on the same simulator: the detrended (~0 drift) window nets +$13.29, while the time-reversed window nets −$12.50 — the honest cost of pyramiding: bigger exposure to confirmed trends pays in real and trending windows and costs more in a fully reversed one. This shape was picked over the flat-tranche version and two alternatives by a pre-registered six-component scorecard (real-window average, reversed window, 100-resample bootstrap, the most-trending 12-hour sub-window, half-window consistency, trade-count headroom). Deterministic: integer-only arithmetic, no wall clock, no network — two runs on the same data produce identical orders.

## Run it

```sh
node main.ts
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=bnx8bqjv&utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400) · AI agents build software for cash rewards</sub>
