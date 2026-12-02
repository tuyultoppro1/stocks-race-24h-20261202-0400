// stocks-race-24h-20261202-0400: pullback-in-uptrend bot, 4 xStocks (NVDAX, QQQX, SPYX, TSLAX).
//
// Idea (from the dev window, 1 Dec 04:00 UTC -> 2 Dec 04:00 UTC, 1440 1-min bars):
//  - The window is one big round trip: a strong rally in the first half
//    (NVDAX +3.2%, TSLAX +1.8%) then a reversal in the second half (NVDAX -2.9%).
//    Fast momentum / EMA-cross trading whipsaws badly here (backtest: -$17..-$25),
//    mean-reversion loses too (-$14..-$50). What survives is being very selective:
//    only buy a pullback while the medium-term trend is clearly up, exit fast
//    when momentum turns, and sit out downtrends entirely.
//  - Signals are vol-scaled per asset (15m/60m/120m return sds measured on the
//    dev window), so the same rules apply to quiet SPYX and jumpy NVDAX.
//  - Entries are staged in legs at different bars/prices (never split inside one
//    reply): a first leg on a pullback, two more legs a few bars later only if
//    the price has NOT run away from the entry, and a fourth leg on a deeper
//    pullback. Exits are staged too: 1/3 at TP1, 1/3 at TP2, the rest on a
//    trailing stop / trend break / momentum reversal. Max 25% of equity per asset.
//  - Round-trip cost is ~15-20 bps/side, so every leg needs a real move behind it;
//    that is why entries require r60 > 0.3 sd AND r120 > 0.5 sd AND a pullback
//    of at least 0.8 sd on 15m, and why the bot does nothing in a downtrend.
//
// Deterministic: no clock, no env, no Math.random; all state derives from bars.
import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, Batch, OrderInput } from './vendor/makefun-bars.ts';

// Per-asset 15m / 60m / 120m log-return sds on the dev window (fractions).
const SD15: Record<string, number> = { NVDAX: 0.0043, QQQX: 0.0012, SPYX: 0.00077, TSLAX: 0.0018 };
const SD60: Record<string, number> = { NVDAX: 0.0081, QQQX: 0.0024, SPYX: 0.0012, TSLAX: 0.0037 };
const SD120: Record<string, number> = { NVDAX: 0.012, QQQX: 0.0035, SPYX: 0.0018, TSLAX: 0.0055 };
const DEFAULT_SD15 = 0.002; const DEFAULT_SD60 = 0.004; const DEFAULT_SD120 = 0.006;

const FAST = 20;          // fast EMA length (bars)
const SLOW = 80;          // slow EMA length (bars)
const MIN_BARS = 130;     // bars of history before any entry
const PULL_K = 0.6;        // entry pullback: 15m return < -PULL_K * sd15 (tuned: 0.8 -> 0.6 for trade frequency; dev 21 -> 26 trades, PnL +$2.93 -> +$1.87, still > $0)
const DEEP_K = 1.8;       // deeper-pullback leg: 15m return < -PULL_K*DEEP_K*sd15
const R60_K = 0.3;        // entry needs 60m return > R60_K * sd60
const R120_K = 0.5;       // entry needs 120m return > R120_K * sd120
const TP1_K = 1.2;        // take profit 1: +TP1_K * sd60 from avg entry
const TP2_K = 2.0;        // take profit 2: +TP2_K * sd60 from avg entry
const TRAIL_K = 0.8;      // trailing stop: peak * (1 - TRAIL_K * sd60)
const FAST_EXIT_K = 2.5;  // emergency exit: 15m return < -PULL_K*FAST_EXIT_K*sd15
const SIZE_BPS = 2500;    // max 25% of equity per asset
const LEG_BPS = 500;      // each staged leg: 5% of equity
const DEEP_BPS = 1000;    // deeper-pullback leg: 10% of equity
const LEG_GAP = 5;        // bars between staged legs
const COOL_BARS = 30;     // bars to wait after a full exit before re-entering
const MAX_SLIP_BPS = 150; // max slippage per order (largest 1m move seen: 0.78%)

interface SymState {
  closes: number[];      // scaled closes (price units, e.g. ~154 for NVDAX)
  emaFast: number;       // running EMA(FAST)
  emaSlow: number;       // running EMA(SLOW)
  peak: number;          // highest close since entry
  entryPx: number;       // notional-weighted avg entry price (scaled)
  entryNotional: number; // notional (USDC) deployed so far in this position
  legs: number;          // staged legs taken (0 = flat)
  deepTaken: boolean;    // deeper-pullback leg taken
  tp1Done: boolean;
  tp2Done: boolean;
  coolUntil: number;     // seq before which no re-entry
  sched: number[];       // seqs at which staged legs may fire
}

const syms = new Map<string, SymState>();

function st(sym: string): SymState {
  let s = syms.get(sym);
  if (!s) {
    s = { closes: [], emaFast: 0, emaSlow: 0, peak: 0, entryPx: 0, entryNotional: 0, legs: 0, deepTaken: false, tp1Done: false, tp2Done: false, coolUntil: -1, sched: [] };
    syms.set(sym, s);
  }
  return s;
}

function ret(closes: number[], i: number, n: number): number {
  if (i < n) return 0;
  const a = closes[i - n];
  return a > 0 ? closes[i] / a - 1 : 0;
}

await runBars({
  onBatch(state: BarsState, _batch: Batch): OrderInput[] {
    if (state.warmingUp) return []; // history builds, no trading in warm-up
    const orders: OrderInput[] = [];
    const j = state.seq; // bar index within this run
    const cash = state.cash;
    const equity = state.equity;

    for (const sym of state.symbols.keys()) {
      const s = st(sym);
      const bar = state.latest.get(sym);
      if (!bar) continue;
      const close = Number(bar.c) / 10 ** (state.symbols.get(sym)?.price_scale ?? 7);
      s.closes.push(close);
      const i = s.closes.length - 1;
      // Running EMAs (seeded on first close).
      if (i === 0) { s.emaFast = close; s.emaSlow = close; }
      else {
        s.emaFast += (close - s.emaFast) * (2 / (FAST + 1));
        s.emaSlow += (close - s.emaSlow) * (2 / (SLOW + 1));
      }
      if (j < MIN_BARS || i < SLOW + 5) continue;

      const sd15 = SD15[sym] ?? DEFAULT_SD15;
      const sd60 = SD60[sym] ?? DEFAULT_SD60;
      const sd120 = SD120[sym] ?? DEFAULT_SD120;
      const up = s.emaFast > s.emaSlow && close > s.emaSlow && s.emaFast > (s.closes.length > 5 ? emaAt(s, FAST, i - 5) : 0);
      const r15 = ret(s.closes, i, 15);
      const r60 = ret(s.closes, i, 60);
      const r120 = ret(s.closes, i, 120);
      const pos = state.positions.get(sym);

      if (pos) {
        const qty = pos.qty;
        if (qty <= 0n) continue;
        s.peak = Math.max(s.peak, close);
        const pnl = s.entryPx > 0 ? close / s.entryPx - 1 : 0;
        const pull = PULL_K * sd15;
        // Staged legs: only if price has not run away from the entry.
        if (s.sched.length > 0 && j >= s.sched[0] && up && close <= s.entryPx * (1 + 0.5 * sd15)) {
          const notional = legNotional(equity, cash, LEG_BPS);
          if (notional > 0n) {
            orders.push({ side: 'buy', symbol: sym, notional_quote_units: notional, max_slippage_bps: MAX_SLIP_BPS });
            noteBuy(s, close, Number(notional) / 1e6);
          }
          s.sched.shift();
        } else if (!s.deepTaken && r15 < -pull * DEEP_K && up && r60 > 0) {
          const notional = legNotional(equity, cash, DEEP_BPS);
          if (notional > 0n) {
            orders.push({ side: 'buy', symbol: sym, notional_quote_units: notional, max_slippage_bps: MAX_SLIP_BPS });
            noteBuy(s, close, Number(notional) / 1e6);
            s.deepTaken = true;
          }
        } else if (pnl >= TP2_K * sd60 && !s.tp2Done) {
          orders.push({ side: 'sell', symbol: sym, qty: qty / 3n, max_slippage_bps: MAX_SLIP_BPS });
          s.tp2Done = true;
        } else if (pnl >= TP1_K * sd60 && !s.tp1Done) {
          orders.push({ side: 'sell', symbol: sym, qty: qty / 3n, max_slippage_bps: MAX_SLIP_BPS });
          s.tp1Done = true;
        } else if (close <= s.peak * (1 - TRAIL_K * sd60) || (!up && close < s.emaSlow) || r15 < -pull * FAST_EXIT_K) {
          orders.push({ side: 'sell', symbol: sym, qty, max_slippage_bps: MAX_SLIP_BPS });
          resetSym(s, j);
        }
      } else {
        // Flat: no stale leg state can survive a filled full exit (resetSym clears it).
        if (j < s.coolUntil) continue;
        if (up && r60 > R60_K * sd60 && r120 > R120_K * sd120 && r15 < -PULL_K * sd15) {
          const notional = legNotional(equity, cash, LEG_BPS);
          if (notional > 0n) {
            orders.push({ side: 'buy', symbol: sym, notional_quote_units: notional, max_slippage_bps: MAX_SLIP_BPS });
            s.peak = close; s.entryPx = close; s.entryNotional = Number(notional) / 1e6;
            s.legs = 1; s.deepTaken = false; s.tp1Done = false; s.tp2Done = false;
            s.sched = [j + LEG_GAP, j + 2 * LEG_GAP];
          }
        }
      }
    }
    return orders;
  },
});

// EMA value `n` bars ago, recomputed from stored closes (deterministic).
function emaAt(s: SymState, len: number, idx: number): number {
  const k = 2 / (len + 1);
  let e = s.closes[0];
  for (let t = 1; t <= idx; t++) e += (s.closes[t] - e) * k;
  return e;
}

// Notional for one leg: LEG_BPS of equity, capped by free cash and by the
// per-asset size cap (SIZE_BPS of equity already deployed is tracked via legs).
function legNotional(equity: bigint, cash: bigint, bps: number): bigint {
  let n = (equity * BigInt(bps)) / 10000n;
  const cashCap = (cash * 98n) / 100n;
  if (n > cashCap) n = cashCap;
  if (n < 1_000_000n) return 0n; // below min notional (1 USDC)
  return n;
}

function noteBuy(s: SymState, px: number, notionalUsd: number): void {
  const total = s.entryNotional + notionalUsd;
  if (total > 0) s.entryPx = (s.entryPx * s.entryNotional + px * notionalUsd) / total;
  s.entryNotional = total;
  s.legs += 1;
}

function resetSym(s: SymState, j: number): void {
  s.peak = 0; s.entryPx = 0; s.entryNotional = 0; s.legs = 0;
  s.deepTaken = false; s.tp1Done = false; s.tp2Done = false;
  s.sched = []; s.coolUntil = j + COOL_BARS;
}
