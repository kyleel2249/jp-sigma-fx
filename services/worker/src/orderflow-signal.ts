import type { FlowAnalysis, Side } from "./orderflow.js";

const SCALE = 10_000_000_000;
export interface FlowAgentSignal { strategy: "order-flow"; symbol: string; venue: "BINANCE" | "BITGET"; side: Side; confidence: number; entryI: number; stopI: number; takeProfitI: number; reason: string; grade: string }

/** One-line, human-readable explanation of why the analysis points where it does. */
export function describeFlow(a: FlowAnalysis): string {
  const c = (k: string) => a.components.find((x) => x.key === k)?.score ?? 0;
  const tf = a.mtf.perTf.map((t) => t.tf + (t.dir === "UP" ? "↑" : t.dir === "DOWN" ? "↓" : "→")).join(" ");
  const sign = (v: number) => (v >= 0 ? "+" : "") + v.toFixed(2);
  return "order-flow " + (a.side ?? a.direction.toLowerCase()) + " " + a.composite.toFixed(1) + ": book " + sign(c("imbalance")) + ", walls " + sign(c("walls")) + ", delta " + sign(c("delta")) + ", events " + sign(c("events")) + ", trend " + tf;
}

/** Converts a passing analysis into the integer-scaled signal the agent pipeline expects. Returns null unless every gate passed and the plan is valid and representable. */
export function flowSignal(a: FlowAnalysis, venue: "BINANCE" | "BITGET", symbol: string): FlowAgentSignal | null {
  if (!a.ok || !a.side || !a.plan?.valid) return null;
  const entryI = Math.round(a.plan.entry * SCALE), stopI = Math.round(a.plan.stop * SCALE), takeProfitI = Math.round(a.plan.takeProfit * SCALE);
  if (![entryI, stopI, takeProfitI].every((v) => Number.isSafeInteger(v) && v > 0)) return null;
  if (a.side === "BUY" ? !(stopI < entryI && takeProfitI > entryI) : !(stopI > entryI && takeProfitI < entryI)) return null;
  return { strategy: "order-flow", symbol, venue, side: a.side, confidence: a.confidence, entryI, stopI, takeProfitI, reason: describeFlow(a), grade: a.grade };
}
