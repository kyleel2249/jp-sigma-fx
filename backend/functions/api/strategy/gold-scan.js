import { GOLD_AGENTS, evaluateGoldBreakoutRetest } from '../../_lib/gold-breakout-retest.js';
import { normalizeBitgetKlines } from '../../_lib/exchanges.js';

const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
});
function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
function dbReady(env) {
  return env?.LEDGER_DB && typeof env.LEDGER_DB.prepare === 'function';
}
async function loadState(db, agentId) {
  const row = await db.prepare('SELECT state_json FROM strategy_state WHERE agent_id = ?1').bind(agentId).first();
  if (!row?.state_json) return {};
  try { return JSON.parse(row.state_json); } catch { return {}; }
}
async function saveState(db, agentId, symbol, state, scanAt, candleAt) {
  await db.prepare(`INSERT INTO strategy_state (agent_id, symbol, state_json, last_scan_at, last_candle_at, updated_at)
    VALUES (?1, ?2, ?3, ?4, ?5, ?4)
    ON CONFLICT(agent_id) DO UPDATE SET symbol=excluded.symbol, state_json=excluded.state_json,
      last_scan_at=excluded.last_scan_at, last_candle_at=excluded.last_candle_at, updated_at=excluded.updated_at`)
    .bind(agentId, symbol, JSON.stringify(state || {}), scanAt, candleAt || null).run();
}
async function fetchBars(base, symbol, granularity, limit) {
  const url = `${base}/api/v2/mix/market/candles?symbol=${encodeURIComponent(symbol)}&productType=USDT-FUTURES&granularity=${granularity}&limit=${limit}`;
  const response = await fetch(url);
  if (!response.ok) throw new Error('market_data_unavailable');
  const payload = await response.json();
  const bars = normalizeBitgetKlines(payload);
  if (!bars?.length) throw new Error('invalid_market_data');
  const duration = granularity === '15m' ? 15 * 60_000 : 60 * 60_000;
  return bars.filter((bar) => bar.t + duration <= Date.now());
}

/** POST /api/strategy/gold-scan. Called by the scheduled GitHub Actions job. Signal journal only. */
export async function onRequestPost({ request, env }) {
  const expected = env.GOLD_SCHEDULER_TOKEN;
  const supplied = request.headers.get('x-gold-scheduler-token') || '';
  if (!expected || expected.length < 32 || !safeEqual(supplied, expected)) return json({ ok: false, error: 'unauthorized_scheduler' }, 401);
  if (!dbReady(env)) return json({ ok: false, error: 'strategy_state_database_unavailable' }, 503);

  const supported = GOLD_AGENTS.find((agent) => agent.symbol === 'XAUTUSDT');
  if (!supported) return json({ ok: false, error: 'gold_agent_not_registered' }, 500);
  const base = 'https://api.bitget.com';
  const scanAt = Date.now();
  try {
    const contractResponse = await fetch(`${base}/api/v2/mix/market/contracts?productType=USDT-FUTURES&symbol=XAUTUSDT`);
    const contractPayload = await contractResponse.json().catch(() => null);
    const contract = contractPayload?.code === '00000' && Array.isArray(contractPayload.data)
      ? contractPayload.data.find((item) => item.symbol === 'XAUTUSDT' && item.symbolStatus === 'normal') : null;
    if (!contractResponse.ok || !contract) return json({ ok: false, error: 'xautusdt_contract_not_verified' }, 422);

    const [candles15m, candles1h] = await Promise.all([
      fetchBars(base, 'XAUTUSDT', '15m', 220),
      fetchBars(base, 'XAUTUSDT', '1H', 260),
    ]);
    if (candles15m.length < 22 || candles1h.length < 201) return json({ ok: false, error: 'insufficient_completed_market_history' }, 502);

    const state = await loadState(env.LEDGER_DB, supported.id);
    const result = evaluateGoldBreakoutRetest({ symbol: supported.symbol, candles15m, candles1h, state });
    const lastCandleAt = candles15m.at(-1)?.t || null;
    const nextState = result.state || state;
    await saveState(env.LEDGER_DB, supported.id, supported.symbol, nextState, scanAt, lastCandleAt);

    let signalRecorded = false;
    if (result.decision === 'BUY' || result.decision === 'SELL') {
      const signalKey = `${supported.id}:${result.decision}:${lastCandleAt}`;
      const write = await env.LEDGER_DB.prepare(`INSERT OR IGNORE INTO strategy_signals
        (signal_key, agent_id, symbol, decision, payload_json, created_at)
        VALUES (?1, ?2, ?3, ?4, ?5, ?6)`)
        .bind(signalKey, supported.id, supported.symbol, result.decision, JSON.stringify(result), scanAt).run();
      signalRecorded = Number(write?.meta?.changes || 0) > 0;
    }
    return json({
      ok: true, scannedAt: scanAt, agentId: supported.id, symbol: supported.symbol,
      decision: result.decision, reason: result.reason, signalRecorded,
      execution: 'SIGNAL_JOURNAL_ONLY',
      note: 'No order was submitted. Live orders still require an authenticated user request through /api/orders and all server risk gates.',
    });
  } catch (error) {
    return json({ ok: false, error: error?.message === 'market_data_unavailable' || error?.message === 'invalid_market_data'
      ? error.message : 'gold_scan_failed' }, 502);
  }
}
