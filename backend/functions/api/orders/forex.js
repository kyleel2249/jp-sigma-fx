import { requireUser } from '../../_lib/auth.js';
import { corsHeaders, error, json, rateLimit, clientKey, log } from '../../_lib/http.js';
import { executeDemoOrder } from '../../_lib/demo-execution.js';
import { getFxCandles, FX_PAIRS } from '../../_lib/fx-feed.js';
import { currentTradingSession, marketIntelligence } from '../../_lib/session-intelligence.js';

const STRATEGY = 'FOREX:MTF_BREAK_RETEST';
const SPOT_PAIRS = new Set(['GBPUSD','EURUSD','AUDUSD','NZDUSD','USDJPY','USDCAD','USDCHF','GBPJPY','EURGBP','EURJPY']);

export async function onRequestPost({ request, env }) {
  const cors = corsHeaders(request, env);
  if (!rateLimit('fxo:' + clientKey(request), 20, 60_000)) return error(429, 'rate_limited');
  const auth = await requireUser(request, env);
  if (auth.error) return error(401, auth.error);
  if (!rateLimit('fxou:' + auth.uid, 8, 60_000)) return error(429, 'rate_limited');

  let body;
  try { body = await request.json(); } catch { return error(400, 'invalid_json'); }
  const symbol = String(body?.symbol || '').trim().toUpperCase();
  if (body?.strategyId !== STRATEGY) return json({ ok:false, error:'forex_strategy_required' }, 400, cors);
  if (!SPOT_PAIRS.has(symbol) || !FX_PAIRS[symbol]) return json({ ok:false, error:'unsupported_spot_fx_pair' }, 422, cors);
  if (body?.requestedMode === 'live' || env.TRADING_MODE === 'live' && body?.requestedMode !== 'demo') {
    return json({ ok:false, mode:'paper', error:'forex_spot_live_broker_unavailable',
      message:'Spot FX live execution is disabled until an FX-capable broker, instrument rules and account validation are integrated.' }, 403, cors);
  }
  if (body?.requestedMode !== 'demo') return json({ ok:false, mode:'paper', error:'forex_spot_demo_mode_required' }, 403, cors);

  const session = currentTradingSession(new Date());
  if (!['LONDON','NEW_YORK'].includes(session) || String(body.session || '').toUpperCase() !== session) {
    return json({ ok:false, mode:'demo', error:'forex_session_not_approved', message:'Forex breakout/retest execution is limited to the active London or New York session.' }, 403, cors);
  }
  const evidence = body.sessionEvidence && typeof body.sessionEvidence === 'object' ? body.sessionEvidence : {};
  const observedAt = Number(evidence.observedAtMs);
  if (!Number.isFinite(observedAt) || Math.abs(Date.now() - observedAt) > 60_000 ||
      evidence.h4Bias !== body.side || evidence.h1CloseBreakout !== true ||
      evidence.m5Retest !== true || evidence.m5Rejection !== true) {
    return json({ ok:false, mode:'demo', error:'forex_setup_evidence_invalid_or_stale' }, 422, cors);
  }

  const feed = await getFxCandles(env, symbol, '5m', { limit: 120 });
  if (!feed.ok || !feed.candles?.length || Date.now() - feed.lastBarAt > 6 * 60_000) {
    return json({ ok:false, mode:'demo', error:'forex_market_data_stale_or_unavailable' }, 503, cors);
  }
  const intelligence = await marketIntelligence(env);
  if (intelligence.highImpactEventBlocked) {
    return json({ ok:false, mode:'demo', error:'forex_high_impact_event_block', events:intelligence.blockingEvents || [] }, 403, cors);
  }

  const side = String(body.side || '').toUpperCase();
  const capitalUsd = Number(body.capitalUsd);
  const leverage = Number(body.leverage);
  const tpPercent = Number(body.tpPercent);
  const slPercent = Number(body.slPercent);
  const maxCapital = Number(env.FX_MAX_CAPITAL_USD || 250);
  const maxLeverage = Number(env.FX_MAX_LEVERAGE || 5);
  if (!['LONG','SHORT'].includes(side) || side !== String(body.side).toUpperCase() ||
      !(capitalUsd > 0 && capitalUsd <= maxCapital) || !Number.isInteger(leverage) || leverage < 1 || leverage > maxLeverage ||
      !(slPercent > 0 && slPercent <= 2) || !(tpPercent >= slPercent * 1.5 && tpPercent <= 10)) {
    return json({ ok:false, mode:'demo', error:'forex_order_risk_validation_failed' }, 422, cors);
  }

  const price = feed.candles[feed.candles.length - 1].c;
  const positionNotionalUsd = Math.min(capitalUsd * leverage, capitalUsd * 0.01 / (slPercent / 100));
  const order = {
    clientOrderId: String(body.clientOrderId || crypto.randomUUID()),
    symbol, exchange:'fx', side, capitalUsd, leverage, tpPercent, slPercent, positionNotionalUsd,
  };
  if (!/^[A-Za-z0-9-]{8,36}$/.test(order.clientOrderId)) return json({ ok:false, mode:'demo', error:'invalid_client_order_id' }, 400, cors);

  const simulation = await executeDemoOrder(env, order, price, {
    uid:auth.uid, source:'forex-agent', agentId:String(body.botId || 'day_vector'),
    session, strategyId:STRATEGY, strategyApproval:'server_session_approved',
    strategyValidation:'forex_h4_h1_m5_break_retest', now:Date.now(),
  });
  if (!simulation.ok) return json({ ok:false, mode:'demo', error:simulation.error }, simulation.status || 503, cors);
  log('forex_demo_order_simulated',{uid:auth.uid,symbol,side,session,provider:feed.provider,barAt:feed.lastBarAt});
  return json({...simulation,mode:'demo',symbol,exchange:'fx',session,provider:feed.provider,
    message:'Forex Demo position opened using validated spot-FX market data. No live broker order was sent.'},200,cors);
}

export function onRequestOptions({ request, env }) {
  return new Response(null, { status:204, headers:corsHeaders(request,env) });
}
