export interface LevelPosition { side: string; entry_price_i: number; stop_price_i: number; take_profit_i: number | null }
export type LevelCheck = { ok: true } | { ok: false; reason: string };

/** Stop may only be tightened (moved toward entry or into profit), never loosened, so editing cannot raise risk beyond what was approved at entry.
 *  Target must be on the profit side of entry. Prices are the same scaled integers stored in the ledger. */
export function validateLevels(p: LevelPosition, stopI: number | null, targetI: number | null | undefined): LevelCheck {
  const buy = p.side === "BUY";
  if (stopI !== null) {
    if (!Number.isSafeInteger(stopI) || stopI <= 0) return { ok: false, reason: "Stop price is invalid." };
    if (buy ? stopI < p.stop_price_i : stopI > p.stop_price_i) return { ok: false, reason: "The stop can only be tightened, not moved further from entry." };
  }
  if (targetI !== undefined && targetI !== null) {
    if (!Number.isSafeInteger(targetI) || targetI <= 0) return { ok: false, reason: "Take-profit price is invalid." };
    if (buy ? targetI <= p.entry_price_i : targetI >= p.entry_price_i) return { ok: false, reason: "Take-profit must be on the profit side of entry." };
  }
  return { ok: true };
}
