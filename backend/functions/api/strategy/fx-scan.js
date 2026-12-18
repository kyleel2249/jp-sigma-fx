import { ALL_RETEST_AGENTS, RETEST_DATA_REQUIREMENTS, evaluateFxBreakRetest, crossSeries, retestDependencies, signalBarLag } from '../../_lib/fx-break-retest.js';
import { validateCandles, closedCandles, newestBarsAligned } from '../../_lib/feed-validation.js';
import { getFxCandles } from '../../_lib/fx-feed.js';
import { cooldown, recordFailure, recordSuccess, shouldReport } from '../../_lib/feed-breaker.js';
import { normalizeBitgetKlines } from '../../_lib/exchanges.js';
import { bitgetFetch as boundedFetch } from '../../_lib/bitget-net.js';
import { clientKey, log, rateLimit } from '../../_lib/http.js';
import { bitgetFetch } from '../../_lib/bitget.js';
import { weekendResearchWindow } from '../../_lib/trading-calendar.js';
import { allowedSymbolsForSignals } from '../../_lib/trading-universe.js';
import { agentSelectionKey, selectedAgents, unselectedAgents } from '../../_lib/selected-scope.js';

// Bounded Bitget requests (timeout, GET-only retries). POSTs are never retried: an ambiguous order is reconciled, not resent.
const fetch = (url, init) => boundedFetch(url, init);

const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
});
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

/** The spot rate leg of a cross, from the approved provider chain. */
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
 * The retest agents are observation-only on the server: signals are journalled and no order is ever submitted. Automated
 * server entries stay limited to the validated Forex strategy on the authenticated order routes.
 */
export async function recordRetestSignal(env, db, result, agent, candleAt, signalKey) {
  await updateExecution(db, signalKey, 'signal_only', { error: 'retest_agents_are_observation_only' });
  return { status: 'signal_only', reason: 'observation_only' };
}

async function scanAgentOnce(env, base, agent, scanAt) {
  const contractResponse = await bitgetFetch(env, fetch)(`${base}/api/v2/mix/market/contracts?productType=USDT-FUTURES&symbol=${agent.contract}`);
  const contractPayload = await contractResponse.json().catch(() => null);
  const contract = contractPayload?.code === '00000' && Array.isArray(contractPayload.data)
    ? contractPayload.data.find((item) => item.symbol === agent.contract && item.symbolStatus === 'normal') : null;
  if (!contractResponse.ok || !contract) return { agentId: agent.id, symbol: agent.symbol, error: 'contract_not_verified' };

  // Signal series: the agent's Bitget contract, combined with a spot rate from the provider chain for a synthetic cross.
  // The history asked for and required comes from RETEST_DATA_REQUIREMENTS: the same windows the backtests feed the engine,
  // and enough bars for the whole replay (a thin response would otherwise pass validation and replay only part of it).
  const need = RETEST_DATA_REQUIREMENTS;
  const source = agent.source || { type: 'bitget' };
  const [b15, b1h] = await Promise.all([fetchBars(env, base, agent.contract, '15m', need.fetchBars15m, scanAt), fetchBars(env, base, agent.contract, '1H', need.fetchBars1h, scanAt)]);
  requireValid(b15, '15m', need.minBars15m, scanAt); requireValid(b1h, '1h', need.minBars1h, scanAt);
  let candles15m = b15, candles1h = b1h;
  if (source.type === 'cross') {
    const [f15, f1h] = await Promise.all([fxBars(env, source.pair, '15m', scanAt), fxBars(env, source.pair, '1h', scanAt)]);
    if (!newestBarsAligned(b15, f15) || !newestBarsAligned(b1h, f1h)) throw new Error('fx_bars_not_aligned');
    candles15m = crossSeries(b15, f15, source.op); candles1h = crossSeries(b1h, f1h, source.op);
  }
  requireValid(candles15m, '15m', need.minBars15m, scanAt); requireValid(candles1h, '1h', need.minBars1h, scanAt);

  const result = evaluateFxBreakRetest({ symbol: agent.symbol, candles15m, candles1h });
  const lastCandleAt = candles15m.at(-1)?.t || null;
  const state = result.state || await loadState(env.LEDGER_DB, agent.id);
  await saveState(env.LEDGER_DB, agent.id, agent.symbol, state, scanAt, lastCandleAt);

  let signalRecorded = false;
  let execution = { status: 'not_applicable' };
  if (result.decision === 'BUY' || result.decision === 'SELL') {
    // The entry is the close of the newest bar. If more bars have closed since, that price is stale: do not journal it.
    const lag = lastCandleAt == null ? null : signalBarLag(scanAt, lastCandleAt);
    if (lag !== null && lag > need.maxSignalBarLag) {
      return {
        agentId: agent.id, symbol: agent.symbol, contract: agent.contract,
        decision: 'NO_TRADE', reason: 'stale_signal_bar', signalBarLag: lag, signalRecorded: false,
        execution: 'not_applicable', executionReason: null,
      };
    }
    const signalKey = `${agent.id}:${result.decision}:${lastCandleAt}`;
    const insert = await env.LEDGER_DB.prepare(`INSERT OR IGNORE INTO strategy_signals
      (signal_key, agent_id, symbol, decision, payload_json, created_at, execution_status)
      VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)`)
      .bind(signalKey, agent.id, agent.symbol, result.decision, JSON.stringify(result), scanAt, 'signal_only').run();
    signalRecorded = Number(insert?.meta?.changes || 0) > 0;
    execution = signalRecorded
      ? await recordRetestSignal(env, env.LEDGER_DB, result, agent, lastCandleAt, signalKey)
      : { status: 'already_recorded', reason: 'duplicate_signal' };
  }
  return {
    agentId: agent.id, symbol: agent.symbol, contract: agent.contract,
    decision: result.decision, reason: result.reason, signalRecorded,
    execution: execution.status, executionReason: execution.reason || null,
  };
}

const KNOWN_DATA_ERRORS = new Set(['market_data_unavailable', 'invalid_market_data', 'insufficient_completed_market_history', 'fx_data_unavailable', 'fx_bars_not_aligned', 'contract_not_verified']);

/**
 * One agent, one scan. A missing or invalid feed is reported as dataStatus 'data_unavailable' with the reason; a healthy feed
 * that simply has no setup is dataStatus 'ok' with decision NO_TRADE. A failing feed backs off exponentially and is logged
 * once per streak instead of on every run.
 */
async function scanAgent(env, base, agent, scanAt) {
  const key = `fxbr:${agent.id}`;
  const base0 = { agentId: agent.id, symbol: agent.symbol, contract: agent.contract, dependencies: retestDependencies(agent) };
  const wait = cooldown(key, scanAt);
  if (wait) return { ...base0, error: wait.reason, dataStatus: 'data_unavailable', coolingDown: true, retryInMs: wait.retryInMs };
  let result;
  try {
    result = await scanAgentOnce(env, base, agent, scanAt);
  } catch (error) {
    const message = String(error?.message || '');
    const code = KNOWN_DATA_ERRORS.has(message) || message.startsWith('feed_rejected:') ? message : 'fx_scan_failed';
    result = { ...base0, error: code, ...(error?.feed ? { feed: error.feed } : {}) };
  }
  if (result.error) {
    recordFailure(key, result.error, scanAt);
    const report = shouldReport(key, scanAt);
    if (report.report) log('fx_agent_data_unavailable', { agent: agent.id, reason: result.error, repeatsSuppressed: report.suppressed });
    return { ...base0, ...result, dataStatus: 'data_unavailable' };
  }
  recordSuccess(key);
  return { ...base0, ...result, dataStatus: 'ok' };
}

/**
 * POST /api/strategy/fx-scan. Called by the scheduled GitHub Actions job. Scans the FX retest agents and journals their
 * signals; it never places an order. Nothing is scanned while the FX market is closed for the weekend.
 *
 * Only the agents whose pair is in an account's selected-pair list are analysed. No market data is fetched for any other
 * pair, and an empty selection scans nothing.
 *
 * No scheduler token is required: the scan reads market data, writes journal rows, so it
 * carries no trading authority. It is throttled per client instead, and a legacy x-gold-scheduler-token header is ignored.
 */
export async function onRequestPost({ request, env, nowMs }) {
  if (!rateLimit(`fxscan:${clientKey(request)}`, 10, 60_000)) return json({ ok: false, error: 'rate_limited' }, 429);
  if (!dbReady(env)) return json({ ok: false, error: 'strategy_state_database_unavailable' }, 503);

  const base = 'https://api.bitget.com';
  // nowMs is injected by tests only; Pages never sets it.
  const scanAt = typeof nowMs === 'number' ? nowMs : Date.now();
  // The legacy 15m/1h retest agents are not the approved GBPUSD H4/H1/M5 strategy.
  // Keep the endpoint for compatibility, but do not spend market-data requests or journal alternate strategy signals.
  return json({ ok: true, scannedAt: scanAt, results: [], selectedPairs: ['GBPUSDUSDT'],
    phase: 'weekday_trading', mode: 'disabled', reason: 'dedicated_mtf_strategy_only',
    note: 'The GBPUSDUSDT perpetual is evaluated only by GBPUSD Multi-Timeframe Strategy (H4/H1/M5).' });
  if (weekendResearchWindow(new Date(scanAt))) {
    return json({ ok: true, scannedAt: scanAt, results: [], phase: 'weekend_research', mode: 'observation',
      reason: 'fx_market_closed_weekend', note: 'The FX market is closed, so nothing was scanned.' });
  }
  const selected = await allowedSymbolsForSignals(env);
  const agents = selectedAgents(ALL_RETEST_AGENTS, selected);
  const skippedUnselected = unselectedAgents(ALL_RETEST_AGENTS, selected).map((a) => agentSelectionKey(a));
  if (!agents.length) {
    return json({ ok: true, scannedAt: scanAt, results: [], phase: 'weekday_trading', mode: 'observation',
      reason: 'no_selected_pairs_to_scan', selectedPairs: selected, skippedUnselected,
      note: 'No retest agent matches a selected pair, so nothing was analysed.' });
  }
  const results = [];
  for (const agent of agents) results.push(await scanAgent(env, base, agent, scanAt));
  const unavailable = results.filter((r) => r.dataStatus === 'data_unavailable').map((r) => ({ agentId: r.agentId, reason: r.error, coolingDown: Boolean(r.coolingDown) }));
  const ok = results.some((r) => !r.error);
  return json({
    ok, scannedAt: scanAt, results, selectedPairs: selected, skippedUnselected,
    // Missing data is not the same as no opportunity: an agent listed here could not decide at all.
    dataHealth: { agentsWithData: results.length - unavailable.length, agentsWithoutData: unavailable },
    phase: 'weekday_trading', mode: 'observation',
    note: 'FX retest signals are journalled only; no order is placed.',
  }, ok ? 200 : 502);
}
