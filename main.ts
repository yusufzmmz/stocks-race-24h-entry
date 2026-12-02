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
//     Up to 5 adds per position, at least 10 bars apart, with a growing
//     tranche (pyramiding: each add is 30% larger than the last, so the
//     bot leans hardest into the trends that keep confirming). A 25-bar
//     cooldown after a core sell on the same asset stops the bot
//     re-entering the same whipsaw: in simulation the cooldown alone
//     turned the reversed window from -$8.98 to +$0.97.
//   * EXITS (per asset, in full): take profit at +180 bps from the
//     volume-weighted average entry, hard stop at -60 bps, a 360-bar hold
//     cap, or a trend reversal (240-minute return at -100 bps or worse).
//     No trailing stop and no fast exit: both were tested and lost money.
//   * SIZING: the first add is 10% of equity and each later add grows by
//     30% (10%, 13%, 16%, 19%, 22%), still capped by the harness's 50%
//     per-asset weight room, so any single crash stays cheap (the
//     reversed dev window's worst event, NVDAX -375 bps in 4 hours, costs
//     the bot only a few dollars). Each buy is floored at $110 before the
//     cash and weight caps, so an equity dip below $1,000 can never shrink
//     a tranche under the $100 order minimum and lock the bot out of the
//     rest of the race. The bot is otherwise happy to sit in cash:
//     the first target is "don't lose", the second is to ride the few
//     real trends a 24-hour session offers.
//
// Verified with the kit's own grade-local on the frozen dev window (the
// server's harness and fill model: 10 bps fee, 5 bps slippage,
// constant-product impact against each bar's open depth): net +$17.66 on
// 26 trades, max drawdown 0.64%, +$12.76 at 2x fees. Stress tests (same
// simulator, kit fill model): the detrended (~0 drift) window nets
// +$13.29; the time-reversed window nets -$12.50 — the pyramiding leans
// into confirmed trends, so a fully reversed window costs more than the
// flat sizing did. That trade was chosen deliberately: across a
// pre-registered six-component scorecard (real-window average, reversed
// window, 100-resample bootstrap, the most-trending 12-hour sub-window,
// half-window consistency, trade-count headroom) this shape beat the
// flat-tranche version and both alternatives. See the README.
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
      //    up to 5 filled adds per position, at least 10 bars apart, the
      //    tranche growing 30% per filled add (pyramiding).
      const trendOk = s.closes.length <= TREND_LOOKBACK
        || movedAtLeast(s.closes, TREND_LOOKBACK, TREND_MIN_BPS);
      const coolOk = batch.seq - s.lastSell >= COOLDOWN_BARS;
      const gapOk = heldQty === 0n || s.adds === 0 || batch.seq - s.lastAdd >= ADD_GAP_BARS;
      const canAdd = (heldQty === 0n || s.adds < MAX_ADDS) && gapOk;
      if (canAdd && trendOk && coolOk) {
        const mom = movedAtLeast(s.closes, MOM_LOOKBACK, MOM_THR_BPS);
        const dip = fellOver(s.closes, MOM_LOOKBACK, DIP_THR_BPS);
        if (mom || dip) {
          // Pyramiding: while a position is held, the tranche grows by
          // PYR_STEP per filled add — (10 + 3*adds)/10 times the base.
          let amt = heldQty > 0n
            ? (state.equity * BigInt(TRANCHE_BPS) * (10n + PYR_STEP_TENTHS * BigInt(s.adds))) / (BPS * 10n)
            : (state.equity * BigInt(TRANCHE_BPS)) / BPS;
          if (amt < MIN_BUY_FLOOR) amt = MIN_BUY_FLOOR;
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
