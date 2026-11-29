import { evaluateAgent, type AgentId } from "./agents.js";

export interface Bar { time: number; open: number; high: number; low: number; close: number }
export interface BacktestOptions { strategy: AgentId; startEquity?: number; riskPct?: number; feeBps?: number; slippageBps?: number; maxHoldBars?: number; maxLeverage?: number }
export interface BacktestTrade { side: "BUY" | "SELL"; entryTime: number; exitTime: number; entry: number; exit: number; pnl: number; r: number; reason: "STOP" | "TARGET" | "TIMEOUT" }
export interface BacktestResult {
  strategy: AgentId; bars: number; trades: number; wins: number; winRate: number | null; profitFactor: number | null;
  returnPct: number; buyHoldPct: number; maxDrawdownPct: number; avgR: number | null; startEquity: number; endEquity: number;
  equityCurve: number[]; recent: BacktestTrade[];
  assumptions: { riskPct: number; feeBpsPerSide: number; slippageBps: number; maxHoldBars: number; entry: string; intrabar: string };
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

/** Walk-forward replay of the app's deterministic agents. Signals use only closes up to the signal bar (no look-ahead); entry is that bar's close. */
export function runBacktest(candles: Bar[], options: BacktestOptions): BacktestResult {
  const startEquity = options.startEquity ?? 10_000, riskPct = options.riskPct ?? 1, feeBps = options.feeBps ?? 4, slipBps = options.slippageBps ?? 1;
  const maxHold = options.maxHoldBars ?? 48, maxLev = options.maxLeverage ?? 5;
  const peak = candles.reduce((m, c) => Math.max(m, c.high), 0);
  const PS = peak * 1e10 < 9e15 ? 1e10 : 1e6;
  const trades: BacktestTrade[] = [];
  const curve = [startEquity];
  let equity = startEquity, grossWin = 0, grossLoss = 0, rSum = 0, wins = 0, maxDd = 0, top = startEquity;

  let i = WINDOW - 1;
  while (i < candles.length - 2) {
    const scaled = candles.slice(i - WINDOW + 1, i + 1).map((c) => Math.round(c.close * PS));
    const sig = evaluateAgent(options.strategy, "BT", "BINANCE", scaled);
    if (!sig) { i++; continue; }
    const slip = slipBps / 10_000;
    const entry = candles[i]!.close * (sig.side === "BUY" ? 1 + slip : 1 - slip);
    const stop = sig.stopI / PS, target = sig.takeProfitI / PS;
    const risk = Math.abs(entry - stop);
    if (!(risk > 0) || (sig.side === "BUY" ? stop >= entry : stop <= entry)) { i++; continue; }
    const riskAmount = equity * (riskPct / 100);
    const qty = Math.min(riskAmount / risk, (equity * maxLev) / entry);
    if (!(qty > 0)) { i++; continue; }
    const fwd = candles.slice(i + 1, i + 1 + maxHold);
    const ex = resolveExit(sig.side, stop, target, fwd);
    const exitPrice = ex.price * (sig.side === "BUY" ? 1 - slip : 1 + slip);
    const gross = (sig.side === "BUY" ? exitPrice - entry : entry - exitPrice) * qty;
    const fees = (entry * qty + exitPrice * qty) * (feeBps / 10_000);
    const pnl = gross - fees, r = pnl / (qty * risk);
    equity += pnl;
    if (pnl > 0) { grossWin += pnl; wins++; } else grossLoss += -pnl;
    rSum += r; curve.push(equity);
    top = Math.max(top, equity); maxDd = Math.max(maxDd, top > 0 ? (top - equity) / top : 0);
    trades.push({ side: sig.side, entryTime: candles[i]!.time, exitTime: fwd[ex.index]!.time, entry, exit: exitPrice, pnl, r, reason: ex.reason });
    i = i + 1 + ex.index + 1; // one position at a time; resume after the exit bar
    if (equity <= 0) break;
  }
  const first = candles[0]!.close, last = candles[candles.length - 1]!.close;
  return {
    strategy: options.strategy, bars: candles.length, trades: trades.length, wins,
    winRate: trades.length ? wins / trades.length : null,
    profitFactor: grossLoss > 0 ? grossWin / grossLoss : null,
    returnPct: ((equity - startEquity) / startEquity) * 100, buyHoldPct: ((last - first) / first) * 100,
    maxDrawdownPct: maxDd * 100, avgR: trades.length ? rSum / trades.length : null, startEquity, endEquity: equity,
    equityCurve: curve, recent: trades.slice(-20),
    assumptions: { riskPct, feeBpsPerSide: feeBps, slippageBps: slipBps, maxHoldBars: maxHold, entry: "Signal bar close, plus slippage", intrabar: "If one bar touches both stop and target, the stop is assumed first" },
  };
}
