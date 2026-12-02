// Quartet Rider — a four-asset trend-and-dip bot for the make.fun stocks race
// (bars-replay/v1: NVDAX, QQQX, SPYX, TSLAX vs USDC, 1-minute bars).
//
// Original strategy, designed from this edition's frozen dev window (1,440
// one-minute bars, 2026-12-01 04:00Z -> 2026-12-02 04:00Z) and from the lessons
// of our BTC races (post-mortems #15 and #19 in the team's lessons file):
//
//   * The dev window is nearly flat overall (equal-weight buy-and-hold nets
//     only +$1.96, and the house momentum baseline loses -$36.40), but its
//     structure is strongly regime-dependent: in the first half of the window
//     60-minute momentum CONTINUES (NVDAX +53 bps, TSLAX +39 bps on average
//     in the 60 minutes after a +30 bps 60-minute rise), while in the second
//     half it REVERSES (NVDAX -27 bps). The edge lives in the morning's
//     trends and in deep dips that bounce, not in all-day churn.
//   * ENTRIES (per asset, independent): while the 240-minute return is at
//     least +50 bps (the longer trend is up — the FLAT-mode guard: never buy
//     into a downtrend), buy when the 60-minute return is +30 bps or better
//     (ride the morning trend) or -80 bps or worse (buy the deep dip).
//     Up to 5 adds per position, at least 10 bars apart (5 bars for an
//     add decided inside an entry hour, round 5), with a growing tranche
//     (pyramiding: each add is 30% larger than the last, so the bot leans
//     hardest into the trends that keep confirming). A 25-bar cooldown
//     after a core sell on the same asset stops the bot re-entering the
//     same whipsaw: in simulation the cooldown alone turned the reversed
//     window from -$8.98 to +$0.97.
//   * ENTRY HOURS (round 4, ladder tightened in round 5): a new position
//     may only OPEN in hours 2, 3, 5 and 6 of the scored window; adds to
//     an open position are free at any hour. The hours were selected from
//     the first half of the dev window alone and validated on the second
//     half (the hour family held it at -$0.11 where the all-hours shape
//     lost -$8.32); across five rounds this concentration is the largest
//     edge found (100-resample bootstrap median -$3.88 against -$11.26
//     all-hours). Its structural cost is fewer positions, so the first
//     add inside an entry hour is a smaller tranche — 4% of equity since
//     round 5 (6% in round 4) with a $100 buy floor (not $110) — and adds
//     decided inside an entry hour follow the previous filled buy after
//     5 bars instead of 10: the ladder stacks from a smaller base, faster,
//     while the trend is still inside its good hour.
//   * EXITS (per asset, in full): take profit at +180 bps from the
//     volume-weighted average entry, hard stop at -60 bps, a 360-bar hold
//     cap, or a trend reversal (240-minute return at -100 bps or worse).
//     No trailing stop and no fast exit: both were tested and lost money.
//   * SIZING: the first add is 10% of equity — 4% for a position opened
//     inside an entry hour — and each later add grows by 30% (10%, 13%,
//     16%, 19%, 22%), still capped by the harness's 50% per-asset weight
//     room, so any single crash stays cheap (the reversed dev window's
//     worst event, NVDAX -375 bps in 4 hours, costs the bot only a few
//     dollars). Each buy is floored at $110 before the cash and weight
//     caps — $100 inside an entry hour, so the smaller first tranche can
//     actually land smaller — so an equity dip below $1,000 can never
//     shrink a tranche under the $100 order minimum and lock the bot out
//     of the rest of the race. The bot is otherwise happy to sit in cash:
//     the first target is "don't lose", the second is to ride the few
//     real trends a 24-hour session offers.
//
// Verified with the kit's own grade-local on the frozen dev window (the
// server's harness and fill model: 10 bps fee, 5 bps slippage,
// constant-product impact against each bar's open depth): net +$26.50 on
// 20 trades, max drawdown 0.58%, +$22.39 at 2x fees. Stress tests (same
// simulator, kit fill model): the detrended (~0 drift) window nets
// +$20.99; the time-reversed window nets -$6.07; the most-trending
// 12-hour sub-window nets +$27.07, the best of all 21 shapes scored.
// This shape was picked over the round-4 version it replaces (net
// +$20.40 on 20 trades, reversed window -$6.51) and every earlier shape
// by the same pre-registered six-component scorecard (real-window
// average, reversed window, 100-resample bootstrap, the most-trending
// 12-hour sub-window, half-window consistency, trade-count headroom),
// now over a pool of 21 candidates from five rounds: it was the lowest
// total among the variants that clear the official 20-filled-order bar.
// The honest costs: exactly 20 dev fills is still a thin headroom over
// the bar (the all-hours version had 26) — round 5 aimed eight variants
// at raising the fill count to 23-28 and every one landed at exactly 20
// (16 core buys + 4 core sells): the ceiling is the number of positions
// the hour concentration opens, not the add mechanics — and the +$47.24
// target set from the best previous edition's winner was NOT reached in
// five rounds either: the dev window's four assets move ~1% in total,
// and no causal shape tested extracts +4.7% from that without foresight.
// See the README.
//
// Determinism: all decisions use integer (bigint) arithmetic on the bars
// the harness sends — no floats, no wall clock, no environment, no
// randomness. Two runs on the same data produce the same orders. The bot
// reads one batch (one bar per asset) per reply and answers with at most
// one order per asset; every order caps slippage at 100 bps from the
// latest close it was decided on.

import { runBars, type BarsState, type Batch, type OrderInput } from './vendor/makefun-bars.ts';

/** Bars of history the momentum / dip trigger looks back over. */
const MOM_LOOKBACK = 60;
/** The core buys on a 60-minute rise of at least this many bps. */
const MOM_THR_BPS = 30;
/** ... or on a 60-minute fall of at least this many bps (the dip buy). */
const DIP_THR_BPS = 80;
/** Bars of history the trend filter looks back over (the FLAT-mode gate). */
const TREND_LOOKBACK = 240;
/** The core buys only while the close over the trend lookback is at least this many bps. */
const TREND_MIN_BPS = 50;
/** Share of equity bought on the first add of a position (10%). */
const TRANCHE_BPS = 1000;
/**
 * Entry hours (round 4): new positions may only OPEN in hours 2, 3, 5 and 6
 * of the scored window (hour = (scored bar / 60) mod 24, scored bar = batch
 * seq minus the warm-up count). Those four hours were picked from the FIRST
 * HALF of the dev window alone (each hour's solo PnL when entries were gated
 * to it: +$11.15, +$4.97, +$3.96, +$1.88) and then validated on the untouched
 * second half, where the hour family held at -$0.11 against the all-hours
 * version's -$8.32. Adds to an already-open position are NOT hour-gated: a
 * trend that starts in a good hour may be ridden to its end. In the dev
 * window the hour concentration is the largest single edge found in four
 * rounds of testing (bootstrap-100 median -$3.88 against -$11.26 all-hours),
 * but it structurally opens fewer positions, which is what the smaller
 * in-hour first tranche below compensates for.
 */
const ENTRY_HOURS: ReadonlySet<number> = new Set([2, 3, 5, 6]);
/**
 * First-add tranche inside an entry hour: 4% of equity instead of 10%
 * (round 5; it was 6% in round 4). The $100 in-hour buy floor still applies,
 * so at ~$1,000 equity the first buy lands at the $100 floor either way —
 * what the smaller tranche changes is the path after the first dip of
 * equity and how the pyramiding ladder stacks from a smaller base: on the
 * dev window the 4% ladder plus the tighter in-hour add gap below lifts
 * the net from +$20.40 to +$26.50 at the same 20 filled orders.
 */
const FIRST_TRANCHE_BPS_IN_HOUR = 400;
/**
 * Pyramiding: each later add's tranche grows by this fraction of the base
 * tranche per filled add already in the position (add k+1 is bought at
 * (1 + PYR_STEP * k) times the base tranche: 10%, 13%, 16%, 19%, 22%).
 * Expressed in tenths so the arithmetic stays integer-exact.
 */
const PYR_STEP_TENTHS = 3n;
/** The most filled core buys in one position. */
const MAX_ADDS = 5;
/** Bars that must pass between two filled core buys on the same asset. */
const ADD_GAP_BARS = 10;
/**
 * Inside an entry hour the add gap is 5 bars instead of 10 (round 5): adds
 * decided in a good hour may follow the previous filled buy sooner, so a
 * trend that confirms inside its entry hour is ridden harder while it is
 * still in that hour. Adds decided outside an entry hour keep the 10-bar
 * gap, and the 25-bar post-sell cooldown is unchanged everywhere — the
 * cooldown, not the add gap, is the bot's whipsaw protection.
 */
const ADD_GAP_BARS_IN_HOUR = 5;
/** The core sells in full when the gain from the average entry reaches this many bps. */
const TP_BPS = 180;
/** ... or when the loss from the average entry reaches this many bps (hard stop). */
const SL_BPS = 60;
/** ... or when the position has been held this many bars since the first filled buy. */
const MAX_HOLD_BARS = 360;
/** ... or when the 240-minute return falls to this many bps (trend reversal). */
const REV_EXIT_BPS = -100;
/** Bars after a core sell on an asset before it may be bought again. */
const COOLDOWN_BARS = 25;
/** A core buy must be at least this many quote units ($100). */
const MIN_CORE_NOTIONAL = 100_000_000n;
/**
 * Floor for a core buy before the cash/room caps ($110). Without it, any dip
 * of equity below $1,000 shrinks the 10% tranche under the $100 minimum and
 * the bot silently stops buying for the rest of the race (a lockout found in
 * post-build simulation, 2026-12-02). The floor keeps every tranche at or
 * above the minimum so the bot keeps trading; the caps still apply after it.
 */
const MIN_BUY_FLOOR = 110_000_000n;
/**
 * Inside an entry hour the buy floor is the bare $100 order minimum instead
 * of $110: the smaller 6% first tranche must be allowed to land at $100 so
 * it stays a genuinely smaller buy (at the $110 floor it would silently
 * become an 11% buy and the extra position openings would vanish). The
 * lockout cannot return at $100: the floor is still at the order minimum,
 * never below it.
 */
const MIN_BUY_FLOOR_IN_HOUR = 100_000_000n;
/** Max slippage vs the latest close, in bps. */
const MAX_SLIPPAGE_BPS = 100;

const BPS = 10_000n;

/** Per-symbol state, in universe order. */
interface SymState {
  symbol: string;
  closes: bigint[];
  /** Filled core buys in the current position. */
  adds: number;
  /** Seq of the batch the first core buy of the position filled on. */
  entryBar: number;
  /** Seq of the batch the latest core sell of the symbol filled on. */
  lastSell: number;
  /** Seq of the batch the latest core buy of the symbol filled on. */
  lastAdd: number;
  /** Volume-weighted average entry price of the position (raw price units). */
  entryPrice: bigint;
  entryPriceQty: bigint;
  entryQty: bigint;
}

const states = new Map<string, SymState>();
let symbols: string[] = [];
let minNotional = 1_000_000n;
/** Monotonic counters so every client_id is unique even across rejected retries. */
let coreAttempts = 0;
let coreSellAttempts = 0;

function stateFor(symbol: string): SymState {
  let s = states.get(symbol);
  if (s === undefined) {
    s = {
      symbol,
      closes: [],
      adds: 0,
      entryBar: -1,
      lastSell: -1_000_000,
      lastAdd: -1_000_000,
      entryPrice: 0n,
      entryPriceQty: 0n,
      entryQty: 0n,
    };
    states.set(symbol, s);
  }
  return s;
}

/** Whether the close moved at least `bps` over the last `lookback` bars (bps may be negative). */
function movedAtLeast(closes: bigint[], lookback: number, bps: number): boolean {
  if (closes.length <= lookback) return false;
  const now = closes[closes.length - 1]!;
  const then = closes[closes.length - 1 - lookback]!;
  return now * BPS >= then * (BPS + BigInt(bps));
}

/** Whether the close fell at least `bps` over the last `lookback` bars. */
function fellOver(closes: bigint[], lookback: number, bps: number): boolean {
  if (closes.length <= lookback) return false;
  const now = closes[closes.length - 1]!;
  const then = closes[closes.length - 1 - lookback]!;
  return (then - now) * BPS >= then * BigInt(bps);
}

await runBars({
  onHello(state) {
    symbols = state.hello.symbols.map((s) => s.symbol);
    minNotional = BigInt(state.hello.fees.min_notional_quote_units);
    for (const symbol of symbols) stateFor(symbol);
  },

  onBatch(state: BarsState, batch: Batch): OrderInput[] {
    // First, fold in this batch's fills: only a fill proves an order landed.
    // State that counts fills (adds, entry bar, cooldown) is updated here,
    // never on the decision — a decided order the harness rejects changes
    // nothing.
    for (const fill of batch.fills) {
      if (fill.status !== 'filled') continue;
      const s = stateFor(fill.symbol);
      if (fill.side === 'buy' && fill.client_id.startsWith('core')) {
        const qty = BigInt(fill.qty);
        s.entryPriceQty += BigInt(fill.price) * qty;
        s.entryQty += qty;
        s.entryPrice = s.entryQty > 0n ? s.entryPriceQty / s.entryQty : 0n;
        if (s.adds === 0) s.entryBar = batch.seq;
        s.adds += 1;
        s.lastAdd = batch.seq;
      }
      if (fill.side === 'sell' && fill.client_id.startsWith('coresell')) {
        s.adds = 0;
        s.entryBar = -1;
        s.entryPrice = 0n;
        s.entryPriceQty = 0n;
        s.entryQty = 0n;
        s.lastSell = batch.seq;
      }
    }

    // Warm-up batches carry history only: any order decided on one is rejected.
    if (state.warmingUp) return [];

    // The scored-window bar index and its hour: the entry-hour gate and the
    // in-hour tranche/floor are functions of this index alone, exactly as in
    // the simulator the strategy was selected on (bar 0 = first scored bar).
    const scoredBar = batch.seq - state.warmupBars;
    const inEntryHour = ENTRY_HOURS.has(Math.floor(scoredBar / 60) % 24);

    const orders: OrderInput[] = [];
    // The buys of one reply may together spend at most the cash held when
    // deciding: track the remaining budget across the symbols of this reply.
    let budget = state.cash;

    for (const symbol of symbols) {
      const s = stateFor(symbol);
      const close = state.close(symbol);
      if (close === null) continue;
      s.closes.push(close);

      const held = state.positions.get(symbol);
      const heldQty = held === undefined ? 0n : held.qty;

      // 1. CORE EXIT: in full, on a +180 bps gain from the average entry, a
      //    -60 bps loss from it (hard stop), after 360 bars, or on a trend
      //    reversal (240-minute return at -100 bps or worse).
      if (s.entryQty > 0n && heldQty > 0n) {
        const gainOk = close * BPS >= s.entryPrice * (BPS + BigInt(TP_BPS));
        const lossHit = close * BPS <= s.entryPrice * (BPS - BigInt(SL_BPS));
        const heldTooLong = batch.seq - s.entryBar >= MAX_HOLD_BARS;
        const reversed = s.closes.length > TREND_LOOKBACK
          && close * BPS <= s.closes[s.closes.length - 1 - TREND_LOOKBACK]! * (BPS + BigInt(REV_EXIT_BPS));
        if (gainOk || lossHit || heldTooLong || reversed) {
          coreSellAttempts += 1;
          orders.push({ side: 'sell', symbol, qty: heldQty, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: `coresell${coreSellAttempts}` });
          continue;
        }
      }

      // 2. CORE ENTRY: while the 240-minute return is at least +50 bps (the
      //    trend is up) and the 25-bar post-sell cooldown has passed, buy
      //    on a 60-minute rise of +30 bps or a 60-minute fall of -80 bps,
      //    up to 5 filled adds per position, at least 10 bars apart — 5
      //    bars for an add decided inside an entry hour — the tranche
      //    growing 30% per filled add (pyramiding). A NEW position may
      //    only open inside an entry hour (2, 3, 5, 6 of the scored
      //    window); adds to a held position are allowed in any hour.
      const trendOk = s.closes.length <= TREND_LOOKBACK
        || movedAtLeast(s.closes, TREND_LOOKBACK, TREND_MIN_BPS);
      const coolOk = batch.seq - s.lastSell >= COOLDOWN_BARS;
      const hourOk = inEntryHour || heldQty > 0n;
      const gapBars = inEntryHour ? ADD_GAP_BARS_IN_HOUR : ADD_GAP_BARS;
      const gapOk = heldQty === 0n || s.adds === 0 || batch.seq - s.lastAdd >= gapBars;
      const canAdd = (heldQty === 0n || s.adds < MAX_ADDS) && gapOk;
      if (canAdd && trendOk && coolOk && hourOk) {
        const mom = movedAtLeast(s.closes, MOM_LOOKBACK, MOM_THR_BPS);
        const dip = fellOver(s.closes, MOM_LOOKBACK, DIP_THR_BPS);
        if (mom || dip) {
          // Inside an entry hour, the FIRST add of a position is 4% of
          // equity (see FIRST_TRANCHE_BPS_IN_HOUR); everywhere else the
          // base tranche is 10%. Pyramiding: while a position is held, the
          // tranche grows by PYR_STEP per filled add — (10 + 3*adds)/10
          // times the base.
          const baseBps = inEntryHour && s.adds === 0 ? FIRST_TRANCHE_BPS_IN_HOUR : TRANCHE_BPS;
          let amt = heldQty > 0n
            ? (state.equity * BigInt(baseBps) * (10n + PYR_STEP_TENTHS * BigInt(s.adds))) / (BPS * 10n)
            : (state.equity * BigInt(baseBps)) / BPS;
          const buyFloor = inEntryHour ? MIN_BUY_FLOOR_IN_HOUR : MIN_BUY_FLOOR;
          if (amt < buyFloor) amt = buyFloor;
          const room = state.weightRoom(symbol);
          if (amt > room) amt = room;
          if (amt > budget) amt = budget;
          if (amt >= MIN_CORE_NOTIONAL && amt >= minNotional) {
            coreAttempts += 1;
            budget -= amt;
            orders.push({ side: 'buy', symbol, notional_quote_units: amt, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: `core${coreAttempts}` });
          }
        }
      }
    }

    return orders;
  },
});
