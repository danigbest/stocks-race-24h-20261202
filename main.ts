// Stocks race bot: core-hold NVDAX + TSLAX (45% of equity each) plus a
// small 10% QQQX sleeve, all with 30-minute mean-reversion trims.
// Speaks agent-fun/bars-replay/v1 over NDJSON on stdin/stdout. Deterministic: every decision comes only from
// bar closes and the harness account. No clock, no randomness, no
// network, no files outside the repository.
//
// Strategy, in brief: buy the two moving names to 45% each on the first
// bar. NVDAX is the choppy one, so it trims fast (sell half after a
// +0.5% 30-minute pop, buy back to 45% after a -0.9% dip, at most one
// action every 5 bars). TSLAX trends more quietly, so it trims slow
// (sell half after +1.0%, buy back after -1.2%, every 15 bars). A
// 240-minute fall worse than -3% sells half as a crash guard. No new
// buys in the last 40 bars: a late buy pays a full round trip of fees
// for a few minutes of drift before the window flattens everything.

type SymParams = {
  hi: number;
  lo: number;
  cool: number;
  sellFrac: number;
  weightBps: number;
};

type SymState = {
  closes: number[];
  lastClose: bigint;
  priceScale: number;
  qtyScale: number;
  lastAct: number;
};

const TOTAL_BARS = 1440;
const NO_BUY_AFTER = TOTAL_BARS - 40;
const MAX_SLIP_BPS = 200;
const ONE_USDC_UNITS = 1000000n;

// Per-symbol trim parameters, fitted on the dev window (see analysis):
// NVDAX 30-minute returns swing widely (sd ~0.58%) around a flat total,
// so it trades fast and small; TSLAX climbs steadily (+1.33% over the
// window, sd ~0.24%), so it mostly holds and trims only big pops; QQQX
// barely moves (sd ~0.17%), so it holds a small 10% sleeve and trades
// only its rare +-0.4% swings, mainly to keep the trade count safely
// above the 20-trade guardrail on a quiet day.
const PARAMS: Record<string, SymParams> = {
  NVDAX: { hi: 0.005, lo: -0.009, cool: 5, sellFrac: 0.5, weightBps: 4500 },
  TSLAX: { hi: 0.01, lo: -0.012, cool: 15, sellFrac: 0.5, weightBps: 4500 },
  QQQX: { hi: 0.004, lo: -0.004, cool: 8, sellFrac: 0.5, weightBps: 1000 },
};

let quoteScale = 6;
let minNotional = ONE_USDC_UNITS;

const states = new Map<string, SymState>();
let orderCounter = 0;

function ret(closes: number[], back: number): number | null {
  const n = closes.length;
  if (n <= back) return null;
  const now = closes[n - 1];
  const then = closes[n - 1 - back];
  if (then <= 0) return null;
  return now / then - 1;
}

// Value of qty raw units at price (raw price units), in quote units:
// qty * price / 10^(qtyScale + priceScale) * 10^quoteScale.
function valueUnits(qty: bigint, price: bigint, st: SymState): bigint {
  const denom = 10n ** BigInt(st.qtyScale + st.priceScale - quoteScale);
  return (qty * price) / denom;
}

function decide(seq: number, account: any): any[] {
  const orders: any[] = [];
  const cash = BigInt(account.cash_quote_units as string);
  const equity = BigInt(account.equity_quote_units as string);
  // Cash the buys of this one reply may still spend: the buys of a
  // reply together may not exceed the cash held, so track it as each
  // buy is planned (the three entry buys add up to exactly 100%).
  let cashLeft = cash;
  const posMap = new Map<string, bigint>();
  for (const p of (account.positions ?? []) as any[]) {
    posMap.set(p.symbol as string, BigInt(p.qty as string));
  }
  for (const sym of Object.keys(PARAMS)) {
    const st = states.get(sym);
    if (!st || st.closes.length === 0) continue;
    const p = PARAMS[sym];
    if (seq - st.lastAct < p.cool) continue;
    const qty = posMap.get(sym) ?? 0n;
    const val = valueUnits(qty, st.lastClose, st);
    const target = (equity * BigInt(p.weightBps)) / 10000n;
    const r30 = ret(st.closes, 30);
    const r240 = ret(st.closes, 240);
    const id = (): string => `b${seq}-${sym}-${orderCounter++}`;
    if (r30 !== null && r30 > p.hi && val > 150n * ONE_USDC_UNITS) {
      // Pop: trim half the position and bank the move.
      const sellQty = qty / 2n;
      if (sellQty > 0n) {
        orders.push({
          side: "sell",
          client_id: id(),
          symbol: sym,
          qty: sellQty.toString(),
          max_slippage_bps: MAX_SLIP_BPS,
        });
        st.lastAct = seq;
      }
    } else if (
      r30 !== null &&
      r30 < p.lo &&
      val < target - 10n * ONE_USDC_UNITS &&
      seq < NO_BUY_AFTER
    ) {
      // Dip: buy back up to the core weight, never spending cash the
      // reply has already committed to another buy.
      const want = target - val;
      const amt = want <= cashLeft ? want : cashLeft;
      if (amt >= minNotional) {
        orders.push({
          side: "buy",
          client_id: id(),
          symbol: sym,
          notional_quote_units: amt.toString(),
          max_slippage_bps: MAX_SLIP_BPS,
        });
        cashLeft -= amt;
        st.lastAct = seq;
      }
    } else if (
      val < ONE_USDC_UNITS &&
      (r30 === null || r30 > -0.002) &&
      (r240 === null || r240 > 0) &&
      seq < NO_BUY_AFTER
    ) {
      // Flat and not falling: (re)enter the core weight.
      const amt = target <= cashLeft ? target : cashLeft;
      if (amt >= minNotional) {
        orders.push({
          side: "buy",
          client_id: id(),
          symbol: sym,
          notional_quote_units: amt.toString(),
          max_slippage_bps: MAX_SLIP_BPS,
        });
        cashLeft -= amt;
        st.lastAct = seq;
      }
    } else if (r240 !== null && r240 < -0.03 && val > 0n) {
      // Regime break: sell half and wait for the trend to turn.
      const sellQty = qty / 2n;
      if (sellQty > 0n) {
        orders.push({
          side: "sell",
          client_id: id(),
          symbol: sym,
          qty: sellQty.toString(),
          max_slippage_bps: MAX_SLIP_BPS,
        });
        st.lastAct = seq;
      }
    }
  }
  return orders;
}

function handleLine(line: string): void {
  let msg: any;
  try {
    msg = JSON.parse(line);
  } catch {
    return;
  }
  if (msg.type === "hello") {
    if (typeof msg.capital?.quote_scale === "number") {
      quoteScale = msg.capital.quote_scale;
    }
    if (typeof msg.fees?.min_notional_quote_units === "string") {
      minNotional = BigInt(msg.fees.min_notional_quote_units);
    }
    for (const s of (msg.symbols ?? []) as any[]) {
      const st: SymState = {
        closes: [],
        lastClose: 0n,
        priceScale:
          typeof s.price_scale === "number" ? s.price_scale : 7,
        qtyScale: typeof s.qty_scale === "number" ? s.qty_scale : 8,
        lastAct: -999,
      };
      states.set(s.symbol as string, st);
    }
    return;
  }
  if (msg.type === "batch") {
    for (const b of (msg.bars ?? []) as any[]) {
      const st = states.get(b.symbol as string);
      if (!st) continue;
      const c = BigInt(b.c as string);
      st.closes.push(Number(c) / 10 ** st.priceScale);
      st.lastClose = c;
    }
    const orders = decide(msg.seq as number, msg.account);
    process.stdout.write(
      JSON.stringify({ type: "reply", seq: msg.seq, orders }) + "\n",
    );
    return;
  }
  if (msg.type === "done") {
    process.exit(0);
  }
}

let buf = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk: string) => {
  buf += chunk;
  let idx = buf.indexOf("\n");
  while (idx >= 0) {
    const line = buf.slice(0, idx).trim();
    buf = buf.slice(idx + 1);
    if (line) handleLine(line);
    idx = buf.indexOf("\n");
  }
});
