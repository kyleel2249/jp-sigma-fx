import { DEMO_GOLD_AGENTS, GOLD_AGENTS, evaluateGoldBreakoutRetest, crossSeries, goldDependencies } from '../../_lib/gold-breakout-retest.js';
import { validateCandles, closedCandles, newestBarsAligned } from '../../_lib/feed-validation.js';
import { getFxCandles } from '../../_lib/fx-feed.js';
import { cooldown, recordFailure, recordSuccess, shouldReport } from '../../_lib/feed-breaker.js';
import { normalizeBitgetKlines } from '../../_lib/exchanges.js';
import { limitsFromEnv, riskPolicyFromEnv, validateOrder, validatePortfolioExposure } from '../../_lib/risk.js';
import { fetchLivePositions, placeBitgetLiveOrder, resolveBitgetBaseUrl, resolveExecution, liveTradingUids } from '../orders.js';
import { ledgerBound, recordIntent, recordOutcome } from '../../_lib/ledger.js';
import { executeDemoOrder, markDemoPositions, markAllDemoPositions } from '../../_lib/demo-execution.js';
import { bitgetFetch as boundedFetch } from '../../_lib/bitget-net.js';
import { allowedSymbolsFor, isTradableSymbol } from '../../_lib/trading-universe.js';
import { log } from '../../_lib/http.js';
import { bitgetFetch } from '../../_lib/bitget.js';
import { weekendResearchWindow } from '../../_lib/trading-calendar.js';
import { loadRankings, strategyEligibility } from '../../_lib/strategy-rankings.js';

// Bounded Bitget requests (timeout, GET-only retries). POSTs are never retried: an ambiguous order is reconciled, not resent.
const fetch = (url, init) => boundedFetch(url, init);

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
async function fetchBars(env, base, symbol, granularity, limit, now = Date.now()) {
  const url = `${base}/api/v2/mix/market/candles?symbol=${encodeURIComponent(symbol)}&productType=USDT-FUTURES&granularity=${granularity}&limit=${limit}`;
  const response = await bitgetFetch(env, fetch)(url);
  if (!response.ok) throw new Error('market_data_unavailable');
  const payload = await response.json();
  const bars = normalizeBitgetKlines(payload);
  if (!bars?.length) throw new Error('invalid_market_data');
  const interval = granularity === '15m' ? '15m' : '1h';
  return closedCandles(bars, interval, now);
}

/** Validates a feed before any agent may use it. Throws a short reason code. */
function requireValid(bars, interval, minBars, now) {
  const verdict = validateCandles(bars, { interval, minBars, now });
  if (!verdict.ok) throw new Error(verdict.reason === 'insufficient_history' ? 'insufficient_completed_market_history' : `feed_rejected:${verdict.reason}`);
  return bars;
}

/** The currency or spot-gold rate leg, from the approved provider chain. */
async function fxBars(env, pair, interval, now) {
  const result = await getFxCandles(env, pair, interval, { now });
  if (!result.ok) { const e = new Error('fx_data_unavailable'); e.feed = { pair, interval, attempts: result.attempts }; throw e; }
  return result.candles;
}
async function updateExecution(db, signalKey, status, details = {}) {
  await db.prepare(`UPDATE strategy_signals SET execution_status=?1, execution_error=?2,
    exchange_order_id=?3, client_order_id=COALESCE(?4, client_order_id)
    WHERE signal_key=?5`)
    .bind(status, details.error || null, details.exchangeOrderId || null, details.clientOrderId || null, signalKey).run();
}

/**
 * Automated execution is an explicit, separately gated feature. It uses the existing live-order
 * adapter and risk checks; missing configuration or any uncertain state fails closed.
 */
export async function executeGoldSignal(env, db, result, agent, candleAt, signalKey) {
  // This scheduler is intentionally observation-only under the Forex-only automated-entry policy.
  // Keep signal persistence and research output, but never submit a Demo or Live Gold order.
  await updateExecution(db, signalKey, 'signal_only', { error: 'non_forex_auto_trading_disabled' });
  return { status: 'signal_only', reason: 'forex_only_auto_trading_policy' };
}

export async function onRequestPost({ request, env, nowMs }) {
  const expected = env.GOLD_SCHEDULER_TOKEN;
  const supplied = request.headers.get('x-gold-scheduler-token') || '';
  if (!expected || expected.length < 32 || !safeEqual(supplied, expected)) return json({ ok: false, error: 'unauthorized_scheduler' }, 401);
  if (!dbReady(env)) return json({ ok: false, error: 'strategy_state_database_unavailable' }, 503);

  const requestedMode = String(request.headers.get('x-jp-execution-mode') || '').toLowerCase();
  const base = 'https://api.bitget.com';
  // nowMs is injected by tests only; Pages never sets it.
  const scanAt = typeof nowMs === 'number' ? nowMs : Date.now();
  const weekend = weekendResearchWindow(new Date(scanAt));
  // Never swap accounts on the caller's behalf: a run configured for Live does nothing when Live is unavailable,
  // instead of trading the Demo account in its place. Demo runs only when Demo was asked for or is the configuration.
  const envMode = String(env.TRADING_MODE || '').toLowerCase();
  const wantsLive = requestedMode === 'live' || (requestedMode !== 'demo' && envMode === 'live');
  if (wantsLive && (weekend || envMode === 'demo')) {
    const reason = weekend ? 'live_closed_weekend' : 'live_not_enabled_on_server';
    return json({ ok: true, scannedAt: scanAt, results: [], demoReconciliation: null,
      phase: weekend ? 'weekend_research' : 'weekday_trading', mode: 'live-skipped', reason,
      note: 'Live was requested and is not available now, so nothing was scanned or traded. The account is never switched to Demo automatically; set GOLD_SCHEDULER_MODE=demo to run the Demo forward test.' });
  }
  // The scheduler workflow asks for Demo by default. Live still requires every existing server-side gate.
  const executionEnv = requestedMode === 'demo' || weekend ? { ...env, TRADING_MODE:'demo' } : env;
  const isDemo = executionEnv.TRADING_MODE === 'demo';
  const rankings = isDemo ? null : await loadRankings(env.LEDGER_DB).catch(() => null);
  const results = [];
  const demoReconciliation = isDemo ? await markAllDemoPositions(executionEnv, base, scanAt, bitgetFetch(env, fetch)) : null;
  // One at a time, so the second contract's exposure check sees the first contract's order.
  const allowed = await allowedSymbolsFor(env, String(env.GOLD_AUTOTRADE_UID || '').trim());
  // Demo paper trades every gold contract; Live only the owner's selection.
  const agents = isDemo ? DEMO_GOLD_AGENTS : GOLD_AGENTS.filter((a) => a.contract && isTradableSymbol(a.contract, allowed));
  for (const agent of agents) {
    if (!isDemo) {
      const eligibility = strategyEligibility(rankings, 'gold-breakout-retest', agent.symbol, scanAt);
      if (!eligibility.allowed) {
        results.push({ agentId: agent.id, symbol: agent.symbol, contract: agent.contract, decision: 'NO_TRADE', reason: eligibility.reason,
          signalRecorded: false, execution: 'benched', executionReason: eligibility.reason });
        continue;
      }
    }
    try {
      results.push(await scanAgent(executionEnv, base, agent, scanAt));
    } catch (error) {
      const known = error?.message === 'market_data_unavailable' || error?.message === 'invalid_market_data';
      results.push({ agentId: agent.id, symbol: agent.symbol, error: known ? error.message : 'gold_scan_failed' });
    }
  }
  const ok = agents.length === 0 || results.some((r) => !r.error);
  const unavailable = results.filter((r) => r.dataStatus === 'data_unavailable').map((r) => ({ agentId: r.agentId, reason: r.error, coolingDown: Boolean(r.coolingDown) }));
  return json({
    ok, scannedAt: scanAt, results, demoReconciliation,
    // Missing data is not the same as no opportunity: an agent listed here could not decide at all.
    dataHealth: { agentsWithData: results.length - unavailable.length, agentsWithoutData: unavailable },
    phase: weekend ? 'weekend_research' : 'weekday_trading',
    mode: isDemo ? 'demo' : 'live-or-paper',
    note: isDemo ? (weekend ? 'Weekend forward test: executed in isolated Demo using live Bitget market data; live entries are closed until Monday 00:00 UTC.' : 'Gold scheduler executed in isolated Demo using live Bitget market data; no private exchange order endpoints were called.') : 'Live execution remains subject to explicit server-side Live, UID, sizing, risk, exchange and D1 ledger gates, and to the latest weekend strategy ranking.',
  }, ok ? 200 : 502);
}
