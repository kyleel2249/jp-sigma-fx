import { evaluateAgent, type AgentId } from "./agents.js";

import { ema, type Bar } from "./ta.js";
import { flowLiteSignal } from "./orderflow-backtest.js";
export { ema, type Bar };
export type BacktestStrategy = AgentId | "ema_cross" | "order_flow_lite";
export const BACKTEST_STRATEGIES: BacktestStrategy[] = ["trend", "momentum", "volatility", "scalping", "ema_cross", "order_flow_lite"];
export interface BacktestOptions {
  strategy: BacktestStrategy; startEquity?: number; riskPct?: number; feeBps?: number; slippageBps?: number; maxHoldBars?: number; maxLeverage?: number;
  /** ema_cross only */ emaFast?: number; emaSlow?: number; stopLossPct?: number; takeProfitPct?: number;
}
export interface BacktestTrade { side: "BUY" | "SELL"; entryTime: number; exitTime: number; entry: number; exit: number; pnl: number; r: number; reason: "STOP" | "TARGET" | "TIMEOUT" }
export interface BacktestResult {
  strategy: BacktestStrategy; bars: number; trades: number; wins: number; winRate: number | null; profitFactor: number | null;
  returnPct: number; buyHoldPct: number; maxDrawdownPct: number; avgR: number | null; startEquity: number; endEquity: number;
  exposurePct: number; longestLosingStreak: number; notes: string[];
  equityCurve: number[]; recent: BacktestTrade[];
  params: { emaFast?: number; emaSlow?: number; stopLossPct?: number; takeProfitPct?: number };
  assumptions: { riskPct: number; feeBpsPerSide: number; slippageBps: number; maxHoldBars: number; entry: string; intrabar: string; drawdown: string };
}
export const MIN_BARS = 60;
const WINDOW = 30;

/** Stop wins when a single bar touches both levels: the conservative assumption for intrabar ordering. */
export function resolveExit(side: "BUY" | "SELL", stop: number, target: number, bars: Bar[]): { index: number; price: number; reason: BacktestTrade["reason"] } {
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i]!;
    const stopHit = side === "BUY" ? b.low <= stop : b.high >= stop;
    const targetHit = side === "BUY" ? b.high >= target : b.low <= target;
    if (stopHit) return { index: i, price: stop, reason: "STOP" };
    if (targetHit) return { index: i, price: target, reason: "TARGET" };
  }
  const last = bars.length - 1;
  return { index: last, price: bars[last]!.close, reason: "TIMEOUT" };
}

/** EMA cross on bar i: fast crossing above slow is a BUY, below is a SELL. Uses only values up to bar i. */
export function emaCrossSignal(fast: Array<number | null>, slow: Array<number | null>, i: number): "BUY" | "SELL" | null {
  const f0 = fast[i - 1], s0 = slow[i - 1], f1 = fast[i], s1 = slow[i];
  if (i < 1 || f0 == null || s0 == null || f1 == null || s1 == null) return null;
  if (f0 <= s0 && f1 > s1) return "BUY";
  if (f0 >= s0 && f1 < s1) return "SELL";
  return null;
}

/** Walk-forward replay. Signals use only data up to the signal bar (no look-ahead). Agents enter at the signal bar's close;
 *  the EMA cross enters at the next bar's open. One position at a time. Drawdown is marked to market on every bar held. */
export function runBacktest(candles: Bar[], options: BacktestOptions): BacktestResult {
  const startEquity = options.startEquity ?? 10_000, riskPct = options.riskPct ?? 1, feeBps = options.feeBps ?? 4, slipBps = options.slippageBps ?? 1;
  const maxHold = options.maxHoldBars ?? 48, maxLev = options.maxLeverage ?? 5;
  const isCross = options.strategy === "ema_cross", isFlow = options.strategy === "order_flow_lite";
  const notes: string[] = [];
  if (isFlow) {
    notes.push("Order book imbalance and liquidity walls cannot be backtested: exchanges do not publish historical depth. This test covers taker volume delta, rejection wicks and multi-timeframe trend only.");
    if (!candles.some((c) => c.takerBuy !== undefined)) notes.push("These candles carry no taker-buy volume (Bitget). Run this strategy on a Binance pair.");
  }
  const emaFast = options.emaFast ?? 9, emaSlow = options.emaSlow ?? 21, slPct = options.stopLossPct ?? 0.5, tpPct = options.takeProfitPct ?? 1;
  const closes = candles.map((c) => c.close);
  const fast = isCross ? ema(closes, emaFast) : [], slow = isCross ? ema(closes, emaSlow) : [];
  const peakPrice = candles.reduce((m, c) => Math.max(m, c.high), 0);
  const PS = peakPrice * 1e10 < 9e15 ? 1e10 : 1e6;
  const slip = slipBps / 10_000, fee = feeBps / 10_000;
  const trades: BacktestTrade[] = [];
  const curve = [startEquity];
  let equity = startEquity, grossWin = 0, grossLoss = 0, rSum = 0, wins = 0, maxDd = 0, top = startEquity, barsHeld = 0, streak = 0, worstStreak = 0;

  let i = isCross ? Math.max(emaSlow, emaFast) : WINDOW - 1;
  while (i < candles.length - 2) {
    let side: "BUY" | "SELL" | null = null, entryRaw = 0, stop = 0, target = 0;
    if (isCross) {
      side = emaCrossSignal(fast, slow, i);
      if (side) {
        entryRaw = candles[i + 1]!.open;
        stop = entryRaw * (side === "BUY" ? 1 - slPct / 100 : 1 + slPct / 100);
        target = entryRaw * (side === "BUY" ? 1 + tpPct / 100 : 1 - tpPct / 100);
      }
    } else if (isFlow) {
      const sig = flowLiteSignal(candles, i);
      if (sig) { side = sig.side; entryRaw = candles[i]!.close; stop = sig.stop; target = sig.target; }
    } else {
      const sig = evaluateAgent(options.strategy as AgentId, "BT", "BINANCE", candles.slice(i - WINDOW + 1, i + 1).map((c) => Math.round(c.close * PS)));
      if (sig) { side = sig.side; entryRaw = candles[i]!.close; stop = sig.stopI / PS; target = sig.takeProfitI / PS; }
    }
    if (!side) { i++; continue; }
    const entry = entryRaw * (side === "BUY" ? 1 + slip : 1 - slip);
    const risk = Math.abs(entry - stop);
    if (!(risk > 0) || (side === "BUY" ? stop >= entry : stop <= entry)) { i++; continue; }
    const qty = Math.min((equity * (riskPct / 100)) / risk, (equity * maxLev) / entry);
    if (!(qty > 0)) { i++; continue; }
    const fwd = candles.slice(i + 1, i + 1 + maxHold);
    if (!fwd.length) break;
    const ex = resolveExit(side, stop, target, fwd);
    const exitPrice = ex.price * (side === "BUY" ? 1 - slip : 1 + slip);
    const dir = side === "BUY" ? 1 : -1;
    const entryFee = entry * qty * fee;
    // Mark-to-market drawdown: worst adverse price on every bar of the hold.
    top = Math.max(top, equity);
    for (let j = 0; j <= ex.index; j++) {
      const adverse = j === ex.index ? exitPrice : (side === "BUY" ? fwd[j]!.low : fwd[j]!.high);
      const mtm = equity + dir * (adverse - entry) * qty - entryFee;
      maxDd = Math.max(maxDd, top > 0 ? (top - mtm) / top : 0);
    }
    const gross = dir * (exitPrice - entry) * qty;
    const pnl = gross - entryFee - exitPrice * qty * fee, r = pnl / (qty * risk);
    equity += pnl; barsHeld += ex.index + 1;
    if (pnl > 0) { grossWin += pnl; wins++; streak = 0; } else { grossLoss += -pnl; streak++; worstStreak = Math.max(worstStreak, streak); }
    rSum += r; curve.push(equity);
    top = Math.max(top, equity);
    trades.push({ side, entryTime: fwd[0]!.time, exitTime: fwd[ex.index]!.time, entry, exit: exitPrice, pnl, r, reason: ex.reason });
    i = i + 1 + ex.index + 1;
    if (equity <= 0) break;
  }
  const first = candles[0]!.close, last = candles[candles.length - 1]!.close;
  return {
    strategy: options.strategy, bars: candles.length, trades: trades.length, wins,
    winRate: trades.length ? wins / trades.length : null,
    profitFactor: grossLoss > 0 ? grossWin / grossLoss : null,
    returnPct: ((equity - startEquity) / startEquity) * 100, buyHoldPct: ((last - first) / first) * 100,
    maxDrawdownPct: maxDd * 100, avgR: trades.length ? rSum / trades.length : null, startEquity, endEquity: equity,
    exposurePct: (barsHeld / candles.length) * 100, longestLosingStreak: worstStreak, notes,
    equityCurve: curve, recent: trades.slice(-20),
    params: isCross ? { emaFast, emaSlow, stopLossPct: slPct, takeProfitPct: tpPct } : {},
    assumptions: {
      riskPct, feeBpsPerSide: feeBps, slippageBps: slipBps, maxHoldBars: maxHold,
      entry: isCross ? "Next bar open after the cross, plus slippage" : "Signal bar close, plus slippage",
      intrabar: "If one bar touches both stop and target, the stop is assumed first",
      drawdown: "Marked to market on the worst price of every bar held",
    },
  };
}
