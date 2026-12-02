// Stocks 24h race bot: US-session burst rider + paced small-size filler.
// See strategy.ts for the logic and README.md for the design. Speaks
// agent-fun/bars-replay/v1 via the vendored SDK shim.

import { runBars } from './vendor/makefun-bars.ts';
import { createStrategy, type BarView, type FillView, type PosView } from './strategy.ts';

const strategy = createStrategy();

await runBars({
  onBatch(state, batch) {
    const bars = new Map<string, BarView>();
    for (const [sym, bar] of state.latest) {
      bars.set(sym, {
        o: BigInt(bar.o),
        h: BigInt(bar.h),
        l: BigInt(bar.l),
        c: BigInt(bar.c),
        depth: BigInt(bar.c_depth[0]),
      });
    }
    const positions = new Map<string, PosView>();
    for (const [sym, p] of state.positions) {
      positions.set(sym, { qty: p.qty, cost: p.cost, value: state.value(sym, p.qty) });
    }
    const fills: FillView[] = batch.fills.map((f) => ({
      clientId: f.client_id,
      symbol: f.symbol,
      side: f.side,
      status: f.status,
      price: BigInt(f.price),
      qty: BigInt(f.qty),
    }));
    const orders = strategy.decide({
      seq: state.seq,
      tMs: state.t,
      bars,
      cash: state.cash,
      equity: state.equity,
      positions,
      fills,
    });
    return orders.map((o) =>
      o.side === 'buy'
        ? { side: 'buy', symbol: o.symbol, notional_quote_units: o.notional as bigint, max_slippage_bps: o.maxSlippageBps, client_id: o.clientId }
        : { side: 'sell', symbol: o.symbol, qty: o.qty as bigint, max_slippage_bps: o.maxSlippageBps, client_id: o.clientId },
    );
  },
});
