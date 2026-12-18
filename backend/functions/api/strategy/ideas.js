import { requireUser, defaultUserId } from '../../_lib/auth.js';

const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
});

const FAMILY_RULES = [
  ['market_structure', /structure|trend|breakout|retest|swing|bias/],
  ['liquidity', /liquidity|sweep|fvg|fair_value|order_block/],
  ['momentum_volume', /momentum|volume|rsi|macd|roc|vwap/],
  ['order_flow', /order_flow|cvd|tape|aggression|footprint/],
  ['execution_conditions', /spread|slippage|execution|latency|fill|exchange/],
  ['risk_controls', /risk|exposure|drawdown|stop|target|position/],
  ['market_data_and_universe', /data|freshness|universe|instrument|symbol|candle/],
];
const familyFor = (filter) => FAMILY_RULES.find(([, re]) => re.test(filter))?.[0] || 'signal_validation';

/** Co-failure diagnostics are observational only; they never relax trading gates. */
export function summarizeIdeaAudit(items = []) {
  const counts = new Map(), pairs = new Map(), classifications = {}, modes = {};
  for (const item of items) {
    classifications[item.classification] = (classifications[item.classification] || 0) + 1;
    modes[item.mode] = (modes[item.mode] || 0) + 1;
    const fs = [...new Set((item.filters || []).filter(Boolean))].sort();
    for (const f of fs) counts.set(f, (counts.get(f) || 0) + 1);
    for (let i = 0; i < fs.length; i++) for (let j = i + 1; j < fs.length; j++) {
      const k = fs[i] + '::' + fs[j]; pairs.set(k, (pairs.get(k) || 0) + 1);
    }
  }
  const dominantFilters = [...counts].map(([filter, count]) => ({
    filter, count, family: familyFor(filter), share: items.length ? count / items.length : 0,
  })).sort((a,b) => b.count-a.count).slice(0,8);
  const coFailurePairs = [...pairs].map(([key,count]) => {
    const [a,b] = key.split('::');
    const overlap = count / Math.max(1, Math.min(counts.get(a), counts.get(b)));
    return { filters:[a,b], count, overlap:Number(overlap.toFixed(3)), reviewCandidate:count >= 5 && overlap >= 0.8 };
  }).sort((a,b) => b.count-a.count).slice(0,12);
  const familyCounts = {};
  for (const [filter,count] of counts) { const f=familyFor(filter); familyCounts[f]=(familyCounts[f]||0)+count; }
  return {
    sampleSize:items.length, classifications, modes, dominantFilters,
    evidenceFamilies:Object.entries(familyCounts).map(([family,observations])=>({family,observations})).sort((a,b)=>b.observations-a.observations),
    coFailurePairs, redundancyReviewCandidates:coFailurePairs.filter(x=>x.reviewCandidate).slice(0,8),
    policy:'Diagnostics only. Co-failure does not prove logical redundancy; no filter is auto-relaxed and no Live gate is bypassed.',
  };
}

// Audit ownership is independent of the Live-trading allowlist. The configured operator identity
// must be able to inspect its audit even when Live execution permissions are intentionally restricted.
export function auditOwnerAllowed(env, uid) {
  const configured = String(env?.STRATEGY_AUDIT_UIDS || '').split(',').map((x) => x.trim()).filter(Boolean);
  return uid === defaultUserId(env) || configured.includes(uid);
}

/** GET /api/strategy/ideas: owner-only explanation of discarded scheduler ideas. */
export async function onRequestGet({ request, env }) {
  const auth = await requireUser(request, env);
  if (auth.error) return json({ ok: false, error: 'unauthorized' }, 401);
  if (!auditOwnerAllowed(env, auth.uid)) return json({ ok: false, error: 'owner_only' }, 403);
  if (!env?.LEDGER_DB || typeof env.LEDGER_DB.prepare !== 'function') return json({ ok: false, error: 'strategy_state_database_unavailable' }, 503);

  const url = new URL(request.url);
  const limit = Math.max(1, Math.min(100, Number.parseInt(url.searchParams.get('limit') || '50', 10) || 50));
  const before = Number(url.searchParams.get('before') || Date.now() + 1);
  const mode = url.searchParams.get('mode');
  const classification = url.searchParams.get('classification');
  const symbol = String(url.searchParams.get('symbol') || '').slice(0, 32).toUpperCase();
  if (!Number.isFinite(before) || (mode && mode !== 'live') ||
      (classification && !['discarded', 'technical_failure', 'insufficient_evidence', 'genuine_failure', 'promising'].includes(classification))) {
    return json({ ok: false, error: 'invalid_filter' }, 400);
  }
  const where = ['created_at < ?'];
  const values = [before];
  if (mode) { where.push('mode = ?'); values.push(mode); }
  if (classification) { where.push('classification = ?'); values.push(classification); }
  if (symbol) { where.push('symbol = ?'); values.push(symbol); }
  try {
    const rows = await env.LEDGER_DB.prepare(
      `SELECT idea_id, created_at, mode, symbol, agent_id, direction, classification, filter_code, reason, evidence_json
       FROM strategy_idea_audit WHERE ${where.join(' AND ')} ORDER BY created_at DESC LIMIT ?`
    ).bind(...values, limit).all();
    const items = (rows?.results || []).map((r) => ({
      id: r.idea_id, at: Number(r.created_at), mode: r.mode, symbol: r.symbol,
      agent: r.agent_id, direction: r.direction, classification: r.classification,
      filters: String(r.filter_code || '').split(',').filter(Boolean), reason: r.reason,
      evidence: (() => { try { return JSON.parse(r.evidence_json || '[]'); } catch { return []; } })(),
    }));
    const rejectedRows = await env.LEDGER_DB.prepare(
      `SELECT strategy_id, strategy_version, session, reason, payload, created_at
       FROM strategy_rejections WHERE uid = ? AND created_at < ?
       ORDER BY created_at DESC LIMIT ?`
    ).bind(auth.uid, before, limit).all();
    const rejectedStrategies = (rejectedRows?.results || []).map((r) => ({
      strategyId: r.strategy_id, version: r.strategy_version, session: r.session,
      at: Number(r.created_at), classification: 'genuine_failure', reason: r.reason,
      evidence: (() => { try { return JSON.parse(r.payload || '{}'); } catch { return {}; } })(),
    }));
    return json({
      ok: true, items, rejectedStrategies, summary: summarizeIdeaAudit(items),
      nextBefore: items.length ? items[items.length - 1].at : null,
    });
  } catch {
    return json({ ok: false, error: 'idea_audit_unavailable' }, 503);
  }
}
