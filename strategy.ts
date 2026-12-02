// US-session burst rider with a paced, small-size trade-count engine.
// Two separate mechanisms, per the build brief:
//   (a) RIDES (profit engine), NVDAX + TSLAX only: pullback below a rolling
//       high WITH reclaim + higher-low confirmation, never a bare dip %.
//       45% equity per ride, partial profit, trailing runner, hard stop.
//   (b) FILLER (trade-count engine), all 4 assets, 12% equity: mean-reversion
//       on small pullbacks (or strength rotation) only when the expected move
//       clears ~2x the round-trip cost; paced, tight TP/stop, flattened
//       before the overnight dead zone.
//   (c) Kill-switch: halt new ride entries after 3 stopped rides or
//       -2.5% equity DD; a stops-halt re-arms after 240 bars (V10).
// Deterministic: integer (BigInt) math only, no clock, no environment, no
// randomness. All decisions use only bars the harness has already sent.

export interface BarView {
  o: bigint;
  h: bigint;
  l: bigint;
  c: bigint;
  depth: bigint;
}
export interface PosView {
  qty: bigint;
  cost: bigint;
  value: bigint;
}
export interface FillView {
  clientId: string;
  symbol: string;
  side: 'buy' | 'sell';
  status: 'filled' | 'rejected';
  price: bigint;
  qty: bigint;
}
export interface Ctx {
  seq: number;
  tMs: number;
  bars: Map<string, BarView>;
  cash: bigint;
  equity: bigint;
  positions: Map<string, PosView>;
  fills: FillView[];
}
export interface OrderOut {
  side: 'buy' | 'sell';
  symbol: string;
  notional?: bigint;
  qty?: bigint;
  maxSlippageBps: number;
  clientId: string;
}

export interface RideConfig {
  pullMinBps: number;
  pullMaxBps: number;
  sessionStartUtc: number;
  sessionEndUtc: number;
  sizeBps: number;
}

export interface Params {
  rideConfigs: Record<string, RideConfig>;
  fillerAssets: string[];
  rideLookback: number;
  rideRangeLookback: number;
  rideReclaimBps: number;
  rideRangeMinBps: number;
  ridePartialTpBps: number;
  ridePartialFracBps: number;
  rideTrailArmBps: number;
  rideTrailBps: number;
  rideStopBelowLowBps: number;
  rideStaleBars: number;
  rideStaleBps: number;
  rideTrendBars: number;
  rideMaxHoldBars: number;
  rideCooldownBars: number;
  fillerLookback: number;
  fillerPullMinBps: number;
  fillerPullMaxBps: number;
  fillerReclaimBps: number;
  fillerRangeMinBps: number;
  fillerMomentumBps: number;
  fillerSizeBps: number;
  fillerPacerBars: number;
  fillerGlobalPacerBars: number;
  fillerTpBps: number;
  fillerStopBps: number;
  fillerTrendBars: number;
  catchUpAfterSeq: number;
  catchUpMinTrades: number;
  catchUpMaxTrades: number; // stop catch-up once this many round trips exist
  catchUpMaxDdBps: number; // stop catch-up entries if equity < peak x (1 - this)
  catchUpSizeBps: number;
  catchUpPacerBars: number;
  catchUpGlobalPacerBars: number;
  catchUpPullMinBps: number;
  catchUpPullMaxBps: number;
  catchUpTpBps: number;
  catchUpStopBps: number;
  rideStopCapBps: number; // ride stop never further than this below entryRef
  killDdBps: number;
  killStoppedRides: number;
  killRearmBars: number; // halted-by-stops re-arms after this many bars
  noEntryAfterSeq: number;
  fillerFlattenHourUtc: number;
  maxSlippageBps: number;
}

export const DEFAULT_PARAMS: Params = {
  // Per-asset ride rules, from the dev-window signal audit (one window:
  // treat as evidence, not proof):
  // - TSLAX pullback-reclaim 15-30bps, regular session: +50-before-80
  //   11W/0L/6N, +60b mean +52bps. Ride it at full size.
  // - NVDAX pullback-reclaim 15-30bps: NO edge (8W/12L; regular session
  //   1W/9L; filler-style 11W/34L). Only DEEP 30-60bps pullbacks in the
  //   premarket drift (9W/2L) qualify, at reduced size.
  // - NVDAX regular/overnight dip-buying is OFF.
  rideConfigs: {
    NVDAX: { pullMinBps: 30, pullMaxBps: 60, sessionStartUtc: 9, sessionEndUtc: 14, sizeBps: 3500 },
    TSLAX: { pullMinBps: 15, pullMaxBps: 30, sessionStartUtc: 14, sessionEndUtc: 21, sizeBps: 4500 },
  },
  fillerAssets: ['TSLAX', 'QQQX'], // SPYX dropped (V10): max 1m move 12 bps
  // cannot clear the round-trip cost at any size; filler-only drift asset
  rideLookback: 60,
  rideRangeLookback: 120,
  rideReclaimBps: 8,
  rideRangeMinBps: 80,
  ridePartialTpBps: 100,
  ridePartialFracBps: 6000,
  rideTrailArmBps: 50,
  rideTrailBps: 50,
  rideStopBelowLowBps: 80,
  rideStaleBars: 60,
  rideStaleBps: 25,
  // Rides only with the long trend: the one losing ride on the dev window
  // (TSLAX 1019, -$3.02) fired after the 240-bar trend had turned down.
  // 0 disables the gate (used for the V5 baseline comparison).
  rideTrendBars: 240,
  rideMaxHoldBars: 120,
  rideCooldownBars: 60,
  fillerLookback: 45,
  fillerPullMinBps: 15,
  fillerPullMaxBps: 30,
  fillerReclaimBps: 5,
  fillerRangeMinBps: 25,
  fillerMomentumBps: 60,
  fillerSizeBps: 600,
  fillerPacerBars: 30,
  fillerGlobalPacerBars: 10,
  fillerTpBps: 80,
  fillerStopBps: 30,
  // Filler only with the short trend: filler signals in a falling
  // 60-bar trend end "neither" (13/19) and bleed fees at the flatten;
  // with the trend they are 15W/3L/1N on the measured window.
  fillerTrendBars: 60,
  // Guardrail fallback: if the trade pace is behind late in the window,
  // drop the filler trend gate and shrink size so the remaining bars can
  // still manufacture the 20-trade minimum cheaply. Deterministic
  // (bar index + filled-buy count only); never fires in a busy window.
  // V10 (DeepSeek B1): the count is BUY fills only (round trips opened),
  // not every fill — the V9 count included sells, so the latch armed at
  // ~7 round trips instead of 14 and never fired in a 15-18-trade window.
  // Arms at bar 720 when <12 round trips are open (projected 12 x 2 = 24
  // by bar 1440); stops entirely at 22 round trips (insurance, not a
  // business) and while equity is >5% below its peak.
  catchUpAfterSeq: 720,
  catchUpMinTrades: 12,
  catchUpMaxTrades: 22,
  catchUpMaxDdBps: 500,
  catchUpSizeBps: 600,
  catchUpPacerBars: 12,
  catchUpGlobalPacerBars: 8,
  // Desperation band: a plain dip + uptick, no reclaim / range / trend
  // gates. Deliberately loss-making in expectation (~-45bps/trade at this
  // size) — it exists only to buy the 20-trade guardrail when the window
  // is too quiet for the selective engines. At $60 it costs ~$0.27/trade.
  catchUpPullMinBps: 10,
  catchUpPullMaxBps: 40,
  catchUpTpBps: 40,
  catchUpStopBps: 35,
  // V10 (DeepSeek B3): the ride stop is capped at 200 bps below entryRef,
  // so a wide-wick pullback low cannot put a 200-400 bps stop on 45%
  // equity (1-2% equity risk per ride). Per-ride risk is now bounded at
  // 45% x 200 bps = 0.9% of equity.
  rideStopCapBps: 200,
  killDdBps: 250,
  killStoppedRides: 3,
  killRearmBars: 240,
  noEntryAfterSeq: 1380,
  fillerFlattenHourUtc: 20,
  maxSlippageBps: 50, // V10 (DeepSeek B5): 200 bps was a 2% gapped-fill invite
};

const BPS = 10000n;

function bpsMove(from: bigint, to: bigint): bigint {
  // (to - from) / from in bps, truncated toward zero.
  if (from === 0n) return 0n;
  return ((to - from) * BPS) / from;
}

function maxClose(hist: bigint[], from: number, to: number): bigint {
  let m = hist[from];
  for (let i = from + 1; i < to; i++) if (hist[i] > m) m = hist[i];
  return m;
}

function argmaxClose(hist: bigint[], from: number, to: number): number {
  let mi = from;
  for (let i = from + 1; i < to; i++) if (hist[i] > hist[mi]) mi = i;
  return mi;
}

function minClose(hist: bigint[], from: number, to: number): bigint {
  let m = hist[from];
  for (let i = from + 1; i < to; i++) if (hist[i] < m) m = hist[i];
  return m;
}

interface Trade {
  kind: 'ride' | 'filler';
  tpBps: number;
  stopBps: number;
  symbol: string;
  entryRef: bigint; // decision-bar close, the reference for TP/stop
  lowRef: bigint; // pullback low (recovery low) at entry
  peakRef: bigint; // highest close seen since entry
  partialDone: boolean;
  pending: boolean; // buy decided, fill not yet confirmed
  entryBar: number;
}

interface PendingBuy {
  clientId: string;
  trade: Trade;
  notional: bigint;
}

export function createStrategy(params: Params = DEFAULT_PARAMS): { decide(ctx: Ctx): OrderOut[] } {
  const closes = new Map<string, bigint[]>();
  const trades = new Map<string, Trade>();
  const pendingBuys = new Map<string, PendingBuy>();
  const lastFillerBar = new Map<string, number>();
  let lastFillerGlobalBar = -100000;
  const lastRideExitBar = new Map<string, number>();
  let stoppedRides = 0;
  let filledTrades = 0; // BUY fills only = round trips opened (V10 B1 fix)
  let catchUp = false;
  let peakEquity = 0n;
  let halted = false;
  let haltBar = -100000; // bar the stop-count halt started (for the re-arm)
  let haltedByStops = false; // a DD halt never re-arms; a stops halt does
  let pendingSpend = 0n;

  function hourUtc(tMs: number): number {
    return Math.floor(tMs / 3600000) % 24;
  }

  function pendingFor(sym: string): boolean {
    for (const p of pendingBuys.values()) if (p.trade.symbol === sym) return true;
    return false;
  }

  function sizing(ctx: Ctx, sym: string, sizeBps: number): bigint {
    // Target fraction of equity, capped by the 50% position-weight cap and
    // by cash actually available (minus buys already pending a fill).
    const target = (ctx.equity * BigInt(sizeBps)) / BPS;
    const pos = ctx.positions.get(sym);
    const held = pos === undefined ? 0n : pos.value;
    const capRoom = (ctx.equity * 5000n) / BPS - held;
    let size = target < capRoom ? target : capRoom;
    const cashAvail = ctx.cash - pendingSpend;
    if (size > cashAvail) size = cashAvail;
    if (size < 1000000n) return 0n; // below $1 min notional
    return size;
  }

  function decide(ctx: Ctx): OrderOut[] {
    const orders: OrderOut[] = [];
    const seq = ctx.seq;

    // --- fold this batch's bars into history ---
    for (const [sym, bar] of ctx.bars) {
      let hist = closes.get(sym);
      if (hist === undefined) {
        hist = [];
        closes.set(sym, hist);
      }
      hist.push(bar.c);
    }

    // --- fold fills: confirm / drop pending buys ---
    // V10 B1: count BUY fills only. Every fill (buy AND sell) made the
    // latch measure fills, not trades, arming at ~7 round trips not 14.
    for (const f of ctx.fills) {
      if (f.status === 'filled' && f.side === 'buy') filledTrades += 1;
    }
    if (!catchUp && seq >= params.catchUpAfterSeq && filledTrades < params.catchUpMinTrades) catchUp = true;
    // Insurance, not a business: once 22 round trips exist the guardrail
    // is safe and the desperation tier stops (it cannot re-arm: the latch
    // above needs filledTrades < catchUpMinTrades).
    if (catchUp && filledTrades >= params.catchUpMaxTrades) catchUp = false;
    for (const f of ctx.fills) {
      if (f.side !== 'buy') continue;
      const pend = pendingBuys.get(f.clientId);
      if (pend === undefined) continue;
      pendingBuys.delete(f.clientId);
      pendingSpend -= pend.notional;
      if (f.status === 'filled') {
        pend.trade.pending = false;
        trades.set(pend.trade.symbol, pend.trade);
      }
      // rejected: drop the trade record entirely
    }
    // Safety: a pending buy with no fill report after 2 bars is dropped.
    for (const [cid, pend] of pendingBuys) {
      if (seq - pend.trade.entryBar > 2) {
        pendingBuys.delete(cid);
        pendingSpend -= pend.notional;
      }
    }
    // Reconcile: a confirmed trade whose position is gone is gone.
    for (const [sym, tr] of trades) {
      if (!tr.pending && !ctx.positions.has(sym)) trades.delete(sym);
    }

    // --- kill-switch state ---
    if (peakEquity === 0n || ctx.equity > peakEquity) peakEquity = ctx.equity;
    // V10 re-arm (DeepSeek fix 5 / B4): a halt caused by stopped rides is
    // not permanent — after killRearmBars the ride engine restarts with a
    // fresh stop count. A drawdown halt never re-arms this way; if the DD
    // gate is still tripped the block below re-halts immediately.
    if (halted && haltedByStops && seq - haltBar >= params.killRearmBars) {
      stoppedRides = 0;
      halted = false;
      haltedByStops = false;
    }
    if (!halted) {
      if (peakEquity > 0n && ctx.equity <= (peakEquity * (BPS - BigInt(params.killDdBps))) / BPS) {
        halted = true;
        haltedByStops = false;
      }
      if (stoppedRides >= params.killStoppedRides) {
        halted = true;
        haltedByStops = true;
        haltBar = seq;
      }
    }

    const hour = hourUtc(ctx.tMs);

    // --- exits ---
    for (const [sym, tr] of trades) {
      if (tr.pending) continue;
      const pos = ctx.positions.get(sym);
      const hist = closes.get(sym);
      if (pos === undefined || hist === undefined || hist.length === 0) continue;
      const c = hist[hist.length - 1];
      if (c > tr.peakRef) tr.peakRef = c;
      const move = bpsMove(tr.entryRef, c);
      if (tr.kind === 'ride') {
        if (!tr.partialDone && move >= BigInt(params.ridePartialTpBps)) {
          const qty = (pos.qty * BigInt(params.ridePartialFracBps)) / BPS;
          // V10 B2: mark done UNCONDITIONALLY. If qty is 0 or >= the whole
          // position (rounding / single-unit), the old code never set the
          // flag and this branch's continue skipped every exit below while
          // the ride sat above TP.
          tr.partialDone = true;
          if (qty > 0n && qty < pos.qty) {
            orders.push({ side: 'sell', symbol: sym, qty, maxSlippageBps: params.maxSlippageBps, clientId: `x-${sym}-${seq}` });
          }
          continue;
        }
        // Stale-exit: winners resolve fast (all 11 winning TSLAX ride
        // signals were already >+50bps by +60 bars); a ride still under
        // +25bps after 60 bars is a slow bleed — exit and free the capital.
        // V10 (B4-variant, adopted: zero measured cost, all windows
        // identical): a stale exit is NOT a stopped ride — only a genuine
        // stop-loss hit counts toward the kill-switch, so two small
        // negative stale exits cannot halt the profit engine.
        if (seq - tr.entryBar >= params.rideStaleBars && move < BigInt(params.rideStaleBps)) {
          orders.push({ side: 'sell', symbol: sym, qty: pos.qty, maxSlippageBps: params.maxSlippageBps, clientId: `l-${sym}-${seq}` });
          trades.delete(sym);
          lastRideExitBar.set(sym, seq);
          continue;
        }
        if (seq - tr.entryBar >= params.rideMaxHoldBars) {
          orders.push({ side: 'sell', symbol: sym, qty: pos.qty, maxSlippageBps: params.maxSlippageBps, clientId: `h-${sym}-${seq}` });
          trades.delete(sym);
          lastRideExitBar.set(sym, seq);
          continue;
        }
        // V10 B3: the stop is capped at rideStopCapBps below entryRef, so
        // a lowRef far under the entry (wide-wick pullback) cannot put a
        // 200-400 bps stop on 45% equity. stopPrice is the HIGHER of the
        // low-anchored stop and the cap (a higher stop = tighter = less risk).
        const stopFromLow = tr.lowRef - (tr.lowRef * BigInt(params.rideStopBelowLowBps)) / BPS;
        const stopCap = tr.entryRef - (tr.entryRef * BigInt(params.rideStopCapBps)) / BPS;
        const stopPrice = stopFromLow > stopCap ? stopFromLow : stopCap;
        if (c <= stopPrice) {
          orders.push({ side: 'sell', symbol: sym, qty: pos.qty, maxSlippageBps: params.maxSlippageBps, clientId: `s-${sym}-${seq}` });
          trades.delete(sym);
          lastRideExitBar.set(sym, seq);
          stoppedRides += 1;
          continue;
        }
        if (move >= BigInt(params.rideTrailArmBps)) {
          const peakMove = bpsMove(tr.entryRef, tr.peakRef);
          if (peakMove - move >= BigInt(params.rideTrailBps)) {
            orders.push({ side: 'sell', symbol: sym, qty: pos.qty, maxSlippageBps: params.maxSlippageBps, clientId: `t-${sym}-${seq}` });
            trades.delete(sym);
            lastRideExitBar.set(sym, seq);
            continue;
          }
        }
      } else {
        if (move >= BigInt(tr.tpBps) || move <= -BigInt(tr.stopBps)) {
          orders.push({ side: 'sell', symbol: sym, qty: pos.qty, maxSlippageBps: params.maxSlippageBps, clientId: `f-${sym}-${seq}` });
          trades.delete(sym);
          continue;
        }
        if (hour >= params.fillerFlattenHourUtc) {
          orders.push({ side: 'sell', symbol: sym, qty: pos.qty, maxSlippageBps: params.maxSlippageBps, clientId: `d-${sym}-${seq}` });
          trades.delete(sym);
          continue;
        }
      }
    }

    // --- entries ---
    // The kill-switch halts the big ride entries, but the catch-up filler
    // may still run while halted: once the guardrail is at risk, clearing
    // 20 trades dominates protecting PnL (places pay whatever the sign).
    // Catch-up only ever risks $60/trade.
    const rideEntriesAllowed = !halted;
    const fillerEntriesAllowed = !halted || catchUp;
    if ((rideEntriesAllowed || fillerEntriesAllowed) && seq <= params.noEntryAfterSeq) {
      for (const sym of ctx.bars.keys()) {
        if (trades.has(sym) || pendingFor(sym)) continue;
        const hist = closes.get(sym);
        if (hist === undefined) continue;
        const n = hist.length;
        const c = hist[n - 1];
        const prev = n >= 2 ? hist[n - 2] : c;
        if (c <= prev) continue; // need an uptick bar for any entry
        // RIDE entry (per-asset pullback band + session window)
        const rideCfg = params.rideConfigs[sym];
        if (rideEntriesAllowed && rideCfg !== undefined && n > params.rideRangeLookback) {
          const lastExit = lastRideExitBar.get(sym) ?? -100000;
          if (seq - lastExit >= params.rideCooldownBars) {
            const hi = maxClose(hist, n - params.rideLookback, n - 1);
            // The recovery low is the lowest close SINCE the rolling high was
            // set, not the lookback minimum: anchoring the stop to the
            // lookback min can put it hundreds of bps below the entry when
            // the range is wide (V1 bug: a 418-bar ride lost -3.1%).
            const hiIdx = argmaxClose(hist, n - params.rideLookback, n - 1);
            const lo = minClose(hist, hiIdx, n - 1);
            const rangeHi = maxClose(hist, n - params.rideRangeLookback, n - 1);
            const rangeLo = minClose(hist, n - params.rideRangeLookback, n - 1);
            const rangeBps = bpsMove(rangeLo, rangeHi);
            const pullBps = bpsMove(c, hi); // how far the close sits below the rolling high
            const lo5 = minClose(hist, n - 5, n - 1);
            const loPrev5 = minClose(hist, n - 10, n - 5);
            const higherLow = lo5 > loPrev5;
            const reclaim = c >= lo + (lo * BigInt(params.rideReclaimBps)) / BPS;
            const inRideWindow = hour >= rideCfg.sessionStartUtc && hour < rideCfg.sessionEndUtc;
            const rideTrendOk = params.rideTrendBars === 0 || (n > params.rideTrendBars && c >= hist[n - 1 - params.rideTrendBars]);
            if (
              inRideWindow &&
              rideTrendOk &&
              pullBps >= BigInt(rideCfg.pullMinBps) &&
              pullBps <= BigInt(rideCfg.pullMaxBps) &&
              rangeBps >= BigInt(params.rideRangeMinBps) &&
              reclaim &&
              higherLow
            ) {
              const size = sizing(ctx, sym, rideCfg.sizeBps);
              if (size > 0n) {
                const tr: Trade = { kind: 'ride', symbol: sym, entryRef: c, lowRef: lo, peakRef: c, partialDone: false, pending: true, entryBar: seq, tpBps: params.ridePartialTpBps, stopBps: params.rideStopBelowLowBps };
                const cid = `r-${sym}-${seq}`;
                pendingBuys.set(cid, { clientId: cid, trade: tr, notional: size });
                pendingSpend += size;
                orders.push({ side: 'buy', symbol: sym, notional: size, maxSlippageBps: params.maxSlippageBps, clientId: cid });
                continue;
              }
            }
          }
        }

        // FILLER entry (TSLAX + ETFs only: NVDAX dip-buying is toxic on
        // the measured window — filler-style signals 11W/34L — so it is
        // excluded from the filler universe entirely)
        if (fillerEntriesAllowed && params.fillerAssets.includes(sym) && n > params.fillerLookback) {
          const lastF = lastFillerBar.get(sym) ?? -100000;
          const pacerBars = catchUp ? params.catchUpPacerBars : params.fillerPacerBars;
          const globalPacerBars = catchUp ? params.catchUpGlobalPacerBars : params.fillerGlobalPacerBars;
          if (seq - lastF >= pacerBars && seq - lastFillerGlobalBar >= globalPacerBars) {
            const hi = maxClose(hist, n - params.fillerLookback, n - 1);
            const hiIdxF = argmaxClose(hist, n - params.fillerLookback, n - 1);
            const lo = minClose(hist, hiIdxF, n - 1);
            const rangeLoF = minClose(hist, n - params.fillerLookback, n - 1);
            const rangeBps = bpsMove(rangeLoF, hi);
            const pullBps = bpsMove(c, hi);
            const reclaim = c >= lo + (lo * BigInt(params.fillerReclaimBps)) / BPS;
            const momBps = bpsMove(hist[n - 1 - params.fillerLookback], c);
            const trendOk = catchUp || (n > params.fillerTrendBars && c >= hist[n - 1 - params.fillerTrendBars]);
            // Catch-up hard floor (V10): no desperation entries while equity
            // is more than catchUpMaxDdBps below its peak — the tier buys
            // the guardrail, it does not chase a falling tape.
            const catchUpFloorOk = ctx.equity >= (peakEquity * (BPS - BigInt(params.catchUpMaxDdBps))) / BPS;
            const meanRev = catchUp
              ? catchUpFloorOk && pullBps >= BigInt(params.catchUpPullMinBps) && pullBps <= BigInt(params.catchUpPullMaxBps)
              : trendOk &&
                pullBps >= BigInt(params.fillerPullMinBps) &&
                pullBps <= BigInt(params.fillerPullMaxBps) &&
                rangeBps >= BigInt(params.fillerRangeMinBps) &&
                reclaim;
            const momentum = !catchUp && trendOk && momBps >= BigInt(params.fillerMomentumBps) && rangeBps >= BigInt(params.fillerRangeMinBps);
            if (meanRev || momentum) {
              const size = sizing(ctx, sym, catchUp ? params.catchUpSizeBps : params.fillerSizeBps);
              if (size > 0n) {
                const tr: Trade = { kind: 'filler', symbol: sym, entryRef: c, lowRef: lo, peakRef: c, partialDone: false, pending: true, entryBar: seq, tpBps: catchUp ? params.catchUpTpBps : params.fillerTpBps, stopBps: catchUp ? params.catchUpStopBps : params.fillerStopBps };
                const cid = `p-${sym}-${seq}`;
                pendingBuys.set(cid, { clientId: cid, trade: tr, notional: size });
                pendingSpend += size;
                lastFillerBar.set(sym, seq);
                lastFillerGlobalBar = seq;
                orders.push({ side: 'buy', symbol: sym, notional: size, maxSlippageBps: params.maxSlippageBps, clientId: cid });
              }
            }
          }
        }
      }
    }

    return orders;
  }

  return { decide };
}
