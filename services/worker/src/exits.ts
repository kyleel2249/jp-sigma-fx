import { closeDemoPosition, DemoOrderError } from "./demo.js";

export type ExitReason = "STOP" | "TARGET";
/** Decides whether the latest price has reached a position's stop-loss or take-profit. The stop wins if both would apply. */
export function exitTrigger(p: { side: string; stop_price_i: number; take_profit_i: number | null }, priceI: number): ExitReason | null {
  if (!Number.isSafeInteger(priceI) || priceI <= 0) return null;
  const buy = p.side === "BUY";
  if (buy ? priceI <= p.stop_price_i : priceI >= p.stop_price_i) return "STOP";
  if (p.take_profit_i && (buy ? priceI >= p.take_profit_i : priceI <= p.take_profit_i)) return "TARGET";
  return null;
}

export interface ExitResult { positionId: string; symbol: string; reason: ExitReason; closed: boolean; error?: string }
const MAX_TICK_AGE_MS = 45_000;

/** Closes demo positions whose stop-loss or take-profit has been hit. Pass a uid for one user (on demand) or null for everyone (scheduled).
 *  Uses the same simulated close as a manual close, so fees, slippage, the ledger and idempotency (client id close-<id>) are identical. */
export async function enforceDemoExits(db: D1Database, uid: string | null, limit = 200): Promise<ExitResult[]> {
  const rows = await (uid
    ? db.prepare("SELECT id,uid,venue,symbol,side,stop_price_i,take_profit_i FROM positions WHERE mode='DEMO' AND status='OPEN' AND uid=? LIMIT ?").bind(uid, limit)
    : db.prepare("SELECT id,uid,venue,symbol,side,stop_price_i,take_profit_i FROM positions WHERE mode='DEMO' AND status='OPEN' LIMIT ?").bind(limit)
  ).all<{ id: string; uid: string; venue: string; symbol: string; side: string; stop_price_i: number; take_profit_i: number | null }>();
  const prices = new Map<string, number | null>();
  const results: ExitResult[] = [];
  for (const p of rows.results ?? []) {
    const key = p.venue + ":" + p.symbol;
    if (!prices.has(key)) {
      const tick = await db.prepare("SELECT price_i,event_time FROM market_ticks WHERE provider=? AND symbol=? ORDER BY event_time DESC,id DESC LIMIT 1")
        .bind(p.venue, p.symbol).first<{ price_i: number; event_time: string }>();
      const age = tick ? Date.now() - Date.parse(tick.event_time) : Infinity;
      prices.set(key, tick && age >= 0 && age <= MAX_TICK_AGE_MS ? tick.price_i : null);
    }
    const price = prices.get(key);
    const reason = price == null ? null : exitTrigger(p, price);
    if (!reason) continue;
    try {
      await closeDemoPosition(db, p.uid, p.id);
      await db.prepare("INSERT INTO audit_events(uid,actor_uid,event_type,details_json) VALUES(?,?,?,?)")
        .bind(p.uid, "system", "DEMO_EXIT_TRIGGERED", JSON.stringify({ positionId: p.id, symbol: p.symbol, reason, triggerPriceI: price })).run();
      results.push({ positionId: p.id, symbol: p.symbol, reason, closed: true });
    } catch (error) {
      results.push({ positionId: p.id, symbol: p.symbol, reason, closed: false, error: error instanceof DemoOrderError ? error.code : "EXIT_FAILED" });
    }
  }
  return results;
}
