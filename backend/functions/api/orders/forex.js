import { requireUser } from '../../_lib/auth.js';
import { corsHeaders, error, json, rateLimit, clientKey, log } from '../../_lib/http.js';
import { executeDemoOrder } from '../../_lib/demo-execution.js';
import { getFxCandles, isFreshForExecution, FX_PAIRS } from '../../_lib/fx-feed.js';
import { currentTradingSession, marketIntelligence } from '../../_lib/session-intelligence.js';
import { FOREX_STRATEGY_ID, validateForexSpotIntent, entryPolicy } from '../../_lib/forex-policy.js';

export async function onRequestPost({ request, env }) {
  const cors = corsHeaders(request, env);
  if (!rateLimit('fxo:' + clientKey(request), 20, 60_000)) return error(429, 'rate_limited');
  const auth = await requireUser(request, env);
  if (auth.error) return error(401, auth.error);
  if (!rateLimit('fxou:' + auth.uid, 8, 60_000)) return error(429, 'rate_limited');

  let body;
  try { body = await request.json(); } catch { return error(400, 'invalid_json'); }
  const symbol = String(body?.symbol || '').trim().toUpperCase();
  const validated = validateForexSpotIntent(body, Date.now(), { open: entryPolicy(env) === 'open' });
  if (!validated.ok || !FX_PAIRS[symbol]) return json({ ok:false, error:validated.errors.join('; ') || 'unsupported_spot_fx_pair' }, 422, cors);
  if (body?.requestedMode === 'live' || env.TRADING_MODE === 'live' && body?.requestedMode !== 'demo') {
    return json({ ok:false, mode:'paper', error:'forex_spot_live_broker_unavailable',
      message:'Spot FX live execution is disabled until an FX-capable broker, instrument rules and account validation are integrated.' }, 403, cors);
  }
  if (body?.requestedMode !== 'demo') return json({ ok:false, mode:'paper', error:'forex_spot_demo_mode_required' }, 403, cors);

  const session = currentTradingSession(new Date());
  if (!['LONDON','NEW_YORK'].includes(session) || String(body.session || '').toUpperCase() !== session) {
    return json({ ok:false, mode:'demo', error:'forex_session_not_approved', message:'Forex breakout/retest execution is limited to the active London or New York session.' }, 403, cors);
  }
  const feed = await getFxCandles(env, symbol, '5m', { limit: 120 });
  if (!isFreshForExecution(feed, '5m')) {
    return json({ ok:false, mode:'demo', error:'forex_market_data_stale_or_unavailable' }, 503, cors);
  }
  const intelligence = await marketIntelligence(env);
  if (intelligence.economicEvents?.status !== 'ok' && entryPolicy(env) !== 'open') {
    return json({ok:false,mode:'demo',error:'forex_economic_calendar_unavailable',
      message:'Forex Demo entry is paused because the server cannot verify the economic calendar.'},503,cors);
  }
  if (intelligence.highImpactEventBlocked) {
    return json({ ok:false, mode:'demo', error:'forex_high_impact_event_block', events:intelligence.blockingEvents || [] }, 403, cors);
  }

  const { side, capitalUsd, leverage, tpPercent, slPercent } = validated;
  const maxCapital = Number(env.FX_MAX_CAPITAL_USD || 250);
  const maxLeverage = Number(env.FX_MAX_LEVERAGE || 5);
  if (!(capitalUsd <= maxCapital) || leverage > maxLeverage) {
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
    session, strategyId:FOREX_STRATEGY_ID, strategyApproval:'server_session_approved',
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
