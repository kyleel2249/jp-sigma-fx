// Weekend research publishes advisory rankings of strategies per symbol; order eligibility is decided by live evidence and risk gates.
// The ranking lives in the existing D1 strategy_state table (no migration, no new Cloudflare variable).
import { TRADING_SYMBOLS, isForexPerpetualSymbol } from './trading-universe.js';

export const RANKINGS_AGENT_ID = 'strategy-rankings';
export const RANKING_MAX_AGE_MS = 14 * 86_400_000;

/** Only the dedicated perpetual and its one approved strategy may be ranked. */
export const RANKABLE_SYMBOLS = Object.freeze([...TRADING_SYMBOLS]);
export const RANKABLE_STRATEGY_IDS = Object.freeze(['FOREX:MTF_BREAK_RETEST', 'FOREX:SCALP_EMA_MOMENTUM', 'GOLD:MTF_BREAK_RETEST', 'GOLD:SCALP_EMA_MOMENTUM']);
const isRankable = (symbol) => RANKABLE_SYMBOLS.includes(String(symbol ?? '').trim().toUpperCase());
const isRankableStrategy = (strategyId, symbol) => {
  const id = String(strategyId ?? '').trim();
  const s = String(symbol ?? '').trim().toUpperCase();
  return s === 'XAUUSDT' ? id.startsWith('GOLD:') && RANKABLE_STRATEGY_IDS.includes(id)
    : s === 'GBPUSDUSDT' ? id.startsWith('FOREX:') && RANKABLE_STRATEGY_IDS.includes(id) : false;
};

export async function loadRankings(db) {
  const row = await db.prepare('SELECT state_json FROM strategy_state WHERE agent_id = ?1').bind(RANKINGS_AGENT_ID).first();
  if (!row?.state_json) return null;
  try { return JSON.parse(row.state_json); } catch { return null; }
}

export async function saveRankings(db, rankings, now = Date.now()) {
  await db.prepare(`INSERT INTO strategy_state (agent_id, symbol, state_json, last_scan_at, last_candle_at, updated_at)
    VALUES (?1, 'ALL', ?2, ?3, NULL, ?3)
    ON CONFLICT(agent_id) DO UPDATE SET symbol=excluded.symbol, state_json=excluded.state_json,
      last_scan_at=excluded.last_scan_at, updated_at=excluded.updated_at`)
    .bind(RANKINGS_AGENT_ID, JSON.stringify(rankings), now).run();
}

const ID = /^[A-Z0-9:_-]{3,60}$/i;
const reasons = (v) => (Array.isArray(v) ? v.map((x) => String(x).slice(0, 80)).slice(0, 8) : []);

/** Validates a posted ranking. The generation time is the server's, never the caller's. Returns null when unusable. */
export function sanitizeRankings(body, now = Date.now()) {
  if (!body || typeof body !== 'object' || !Array.isArray(body.eligible)) return null;
  const eligible = body.eligible.slice(0, 50)
    .filter((e) => e && ID.test(String(e.strategyId)) && isRankableStrategy(e.strategyId, e.symbol) && isRankable(e.symbol) && Number.isFinite(Number(e.score)))
    .map((e) => ({ strategyId: String(e.strategyId), symbol: String(e.symbol).toUpperCase(), score: Number(e.score), oos: e.oos && typeof e.oos === 'object' ? e.oos : null }));
  const benched = (Array.isArray(body.benched) ? body.benched : []).slice(0, 50)
    .filter((b) => b && ID.test(String(b.strategyId)) && isRankableStrategy(b.strategyId, b.symbol) && isRankable(b.symbol))
    .filter((b) => !['UNPROVEN', 'PROMISING', 'INSUFFICIENT_EVIDENCE', 'TECHNICAL_INCONCLUSIVE'].includes(String(b.status || '').toUpperCase()))
    .map((b) => ({ strategyId: String(b.strategyId), symbol: String(b.symbol).toUpperCase(), reasons: reasons(b.reasons) }))
    // Insufficient evidence and technical/data failures are never genuine strategy rejections.
    .filter((b) => !b.reasons.some((reason) => /unproven|insufficient|technical|data unavailable|missing history/i.test(reason)));
  const out = { generatedAt: now, periodDays: Number(body.periodDays) || null, eligible, benched };
  return JSON.stringify(out).length <= 40_000 ? out : null;
}

/**
 * Ranking is advisory, never an execution veto. It helps prioritize research but cannot suppress a valid signal
 * merely because a strategy fell outside a weekly top-N list or the ranking job is stale.
 */
export function strategyEligibility(rankings, strategyId, symbol, now = Date.now()) {
  if (!isForexPerpetualSymbol(symbol)) return { allowed: false, reason: 'non_dedicated_instrument' };
  if (!isRankableStrategy(strategyId, symbol)) return { allowed: false, reason: 'strategy_not_allowed' };
  if (!rankings || !rankings.generatedAt) return { allowed: true, reason: 'no_weekend_ranking_yet_bootstrapping' };
  if (now - Number(rankings.generatedAt) > RANKING_MAX_AGE_MS) return { allowed: true, reason: 'stale_ranking_advisory_only' };
  const hit = (rankings.eligible || []).find((e) => e.strategyId === strategyId && e.symbol === symbol);
  return hit ? { allowed: true, reason: 'ranked_best', score: hit.score } : { allowed: true, reason: 'ranking_not_a_hard_execution_gate' };
}
