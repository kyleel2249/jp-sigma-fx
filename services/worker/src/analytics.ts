export const MONEY = 10_000_000_000;
export interface OrderRow { client_order_id: string; symbol: string; venue: string; status: string; fee_i: number; realized_pnl_i: number; filled_at: string | null; created_at: string }
export interface PerformanceReport {
  trades: number; wins: number; losses: number; winRate: number | null; netPnl: number; fees: number; profitFactor: number | null;
  avgWin: number | null; avgLoss: number | null; best: number | null; worst: number | null; maxDrawdown: number;
  equityCurve: number[]; bySymbol: Array<{ symbol: string; trades: number; pnl: number }>; byHour: Array<{ hour: number; trades: number; pnl: number }>; byDay: Array<{ day: string; pnl: number }>;
}
const usd = (i: number) => Number(i) / MONEY;

/** Builds the report from the DEMO ledger only. Closing orders (client id "close-*") carry the trade result already net of the closing fee; opening orders carry only their fee. */
export function buildPerformance(orders: OrderRow[]): PerformanceReport {
  const filled = orders.filter((o) => o.status === "FILLED").sort((a, b) => Date.parse(a.filled_at ?? a.created_at) - Date.parse(b.filled_at ?? b.created_at));
  const curve = [0]; let running = 0, top = 0, maxDd = 0, fees = 0;
  const results: number[] = [], sym = new Map<string, { trades: number; pnl: number }>(), hour = new Map<number, { trades: number; pnl: number }>(), day = new Map<string, number>();
  let grossWin = 0, grossLoss = 0;
  for (const o of filled) {
    const isClose = o.client_order_id.startsWith("close-");
    const delta = isClose ? usd(o.realized_pnl_i) : -usd(o.fee_i);
    fees += usd(o.fee_i); running += delta; curve.push(running);
    top = Math.max(top, running); maxDd = Math.max(maxDd, top - running);
    const when = new Date(o.filled_at ?? o.created_at);
    day.set(when.toISOString().slice(0, 10), (day.get(when.toISOString().slice(0, 10)) ?? 0) + delta);
    if (!isClose) continue;
    const pnl = usd(o.realized_pnl_i);
    results.push(pnl);
    if (pnl > 0) grossWin += pnl; else grossLoss += -pnl;
    const s = sym.get(o.symbol) ?? { trades: 0, pnl: 0 }; s.trades++; s.pnl += pnl; sym.set(o.symbol, s);
    const h = hour.get(when.getUTCHours()) ?? { trades: 0, pnl: 0 }; h.trades++; h.pnl += pnl; hour.set(when.getUTCHours(), h);
  }
  const wins = results.filter((p) => p > 0), losses = results.filter((p) => p <= 0);
  return {
    trades: results.length, wins: wins.length, losses: losses.length, winRate: results.length ? wins.length / results.length : null,
    netPnl: running, fees, profitFactor: grossLoss > 0 ? grossWin / grossLoss : null,
    avgWin: wins.length ? grossWin / wins.length : null, avgLoss: losses.length ? -grossLoss / losses.length : null,
    best: results.length ? Math.max(...results) : null, worst: results.length ? Math.min(...results) : null, maxDrawdown: maxDd,
    equityCurve: curve.slice(-120),
    bySymbol: [...sym].map(([symbol, v]) => ({ symbol, ...v })).sort((a, b) => b.pnl - a.pnl).slice(0, 8),
    byHour: [...hour].map(([hr, v]) => ({ hour: hr, ...v })).sort((a, b) => a.hour - b.hour),
    byDay: [...day].map(([d, pnl]) => ({ day: d, pnl })).sort((a, b) => a.day.localeCompare(b.day)).slice(-14),
  };
}
