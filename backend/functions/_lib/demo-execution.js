import { stopLossEnabled } from './stop-policy.js';
import { getFxCandles, isFreshForExecution, FX_PAIRS } from './fx-feed.js';
import { bitgetCfdRequest, normaliseCfdTicker } from './bitget-cfd.js';
const jsonSafe = (value) => JSON.stringify(value ?? {});
const round = (n, places = 8) => Number(Number(n).toFixed(places));

export function demoExecutionConfig(env = {}) {
  const positive = (v, fallback) => Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : fallback;
  return {
    spreadBps: positive(env.DEMO_SPREAD_BPS, 2),
    slippageBps: positive(env.DEMO_SLIPPAGE_BPS, 1),
    takerFeeBps: positive(env.DEMO_TAKER_FEE_BPS, 6),
    fundingBpsPer8h: positive(env.DEMO_FUNDING_BPS_PER_8H, 1),
  };
}

/** Simulated exchange adapter. It has no exchange credentials and cannot call a private exchange endpoint. */
export async function executeDemoOrder(env, order, referencePrice, options = {}) {
  const db = env?.LEDGER_DB;
  if (!db?.prepare) return { ok: false, status: 503, error: 'demo_database_unavailable' };
  if (!(referencePrice > 0) || !Number.isFinite(referencePrice)) return { ok: false, status: 422, error: 'demo_market_price_invalid' };
  const uid = String(options.uid || 'demo-scheduler');
  const config = demoExecutionConfig(env);
  const now = Number(options.now || Date.now());
  const side = order.side;
  const adverseBps = config.spreadBps / 2 + config.slippageBps;
  const entryPrice = referencePrice * (1 + (side === 'LONG' ? 1 : -1) * adverseBps / 10000);
  const quantity = Number(order.qty ?? order.quantity ?? (Number(order.positionNotionalUsd) / referencePrice));
  if (!(quantity > 0) || !Number.isFinite(quantity)) return { ok: false, status: 422, error: 'demo_quantity_invalid' };
  const contractSize = Number(options.contractSize || 1);
  const profitCurrencyConversion = Number(options.profitCurrencyConversion || 1);
  if (!(contractSize > 0 && profitCurrencyConversion > 0)) return { ok:false,status:422,error:'demo_contract_conversion_invalid' };
  // noStopLoss wins over every other switch: an order that must carry no loss-side stop never gets one.
  const slOn = options.noStopLoss !== true && (options.forceStopLoss === true || stopLossEnabled(env));
  // CFD strategy protection can explicitly require its exchange-calculated stop even when the legacy crypto policy is off.
  const stopLoss = slOn ? (Number(order.stopLossPrice) > 0 ? Number(order.stopLossPrice) :
    entryPrice * (1 + (side === 'LONG' ? -1 : 1) * Number(order.slPercent) / 100)) : 0;
  const takeProfit = Number(order.takeProfitPrice) > 0 ? Number(order.takeProfitPrice) :
    entryPrice * (1 + (side === 'LONG' ? 1 : -1) * Number(order.tpPercent) / 100);
  if (!(takeProfit > 0) || (side === 'LONG' ? !(takeProfit > entryPrice) : !(takeProfit < entryPrice)) ||
      (slOn && (!(stopLoss > 0) || (side === 'LONG' ? !(stopLoss < entryPrice) : !(stopLoss > entryPrice))))) {
    return { ok: false, status: 422, error: 'demo_protective_prices_invalid' };
  }
  const notional = Number(order.positionNotionalUsd) > 0 ? Number(order.positionNotionalUsd) : quantity * entryPrice * contractSize * profitCurrencyConversion;
  const entryFee = notional * config.takerFeeBps / 10000;
  const slippageUsd = Math.abs(entryPrice - referencePrice) * quantity * contractSize * profitCurrencyConversion;
  const metadata = {
    executionModel: 'live_market_data_simulated_exchange',
    contractSize, profitCurrencyConversion, forceStopLoss: options.forceStopLoss === true, noStopLoss: options.noStopLoss === true,
    referencePrice, spreadBps: config.spreadBps, slippageBps: config.slippageBps,
    takerFeeBps: config.takerFeeBps, fillType: 'market', fillRatio: 1,
    strategyApproval: options.strategyApproval || null,
    strategyValidation: options.strategyValidation || null,
    portfolioRiskObservations: options.portfolioRiskObservations || null,
    session: options.session || null,
    source: options.source || 'app',
  };
  try {
    const inserted = await db.prepare(`INSERT OR IGNORE INTO demo_orders
      (client_order_id,uid,source,agent_id,strategy_id,symbol,exchange,side,status,quantity,notional_usd,leverage,
       reference_price,entry_price,stop_loss,take_profit,mark_price,entry_fee_usd,slippage_usd,metadata_json,created_at,updated_at)
      VALUES (?1,?2,?3,?4,?5,?6,?7,?8,'open',?9,?10,?11,?12,?13,?14,?15,?13,?16,?17,?18,?19,?19)`)
      .bind(order.clientOrderId,uid,options.source || 'app',options.agentId || null,options.strategyId || order.strategyId || null,
        order.symbol,order.exchange,side,quantity,notional,order.leverage,referencePrice,entryPrice,stopLoss,takeProfit,
        entryFee,slippageUsd,jsonSafe(metadata),now).run();
    if (Number(inserted?.meta?.changes || 0) !== 1) {
      const prior = await db.prepare('SELECT id,status,entry_price,stop_loss,take_profit FROM demo_orders WHERE client_order_id=?1')
        .bind(order.clientOrderId).first();
      if (!prior) return { ok:false,status:409,error:'demo_order_idempotency_conflict' };
      return { ok:true,mode:'demo',duplicate:true,orderId:prior.id,status:prior.status,entryPrice:prior.entry_price,stopLossPrice:prior.stop_loss > 0 ? prior.stop_loss : null,takeProfitPrice:prior.take_profit };
    }
    return { ok:true,mode:'demo',orderId:inserted.meta?.last_row_id || null,status:'open',fillType:'market',fillRatio:1,
      referencePrice:round(referencePrice),entryPrice:round(entryPrice),quantity:round(quantity),stopLossPrice:slOn ? round(stopLoss) : null,
      takeProfitPrice:round(takeProfit),entryFeeUsd:round(entryFee,6),estimatedSlippageUsd:round(slippageUsd,6),
      message:'Demo market order filled against live market data; no exchange order was sent.' };
  } catch {
    return { ok:false,status:503,error:'demo_order_persistence_failed' };
  }
}

/** Mark-to-market and exchange-like protective exit processing for simulated positions. */
export async function markDemoPositions(env, symbol, markPrice, now = Date.now()) {
  const db = env?.LEDGER_DB;
  if (!db?.prepare || !(markPrice > 0)) return { ok:false, error:'demo_mark_unavailable' };
  const { results = [] } = await db.prepare("SELECT * FROM demo_orders WHERE status='open' AND symbol=?1").bind(symbol).all();
  let updated = 0;
  for (const p of results) {
    let metadata = {};
    try { metadata = JSON.parse(p.metadata_json || '{}'); } catch {}
    const contractSize = Number(metadata.contractSize) > 0 ? Number(metadata.contractSize) : 1;
    const profitCurrencyConversion = Number(metadata.profitCurrencyConversion) > 0 ? Number(metadata.profitCurrencyConversion) : 1;
    const slOn = metadata.noStopLoss !== true && (metadata.forceStopLoss === true || stopLossEnabled(env));
    const long = p.side === 'LONG';
    const stopHit = slOn && p.stop_loss > 0 && (long ? markPrice <= p.stop_loss : markPrice >= p.stop_loss);
    const targetHit = long ? markPrice >= p.take_profit : markPrice <= p.take_profit;
    const exitReason = stopHit ? 'stop_loss' : targetHit ? 'take_profit' : null;
    if (!exitReason) {
      await db.prepare("UPDATE demo_orders SET mark_price=?1,updated_at=?2 WHERE id=?3 AND status='open'")
        .bind(markPrice,now,p.id).run();
      continue;
    }
    const adverseBps = demoExecutionConfig(env).spreadBps / 2 + demoExecutionConfig(env).slippageBps;
    const exitPrice = markPrice * (1 + (long ? -1 : 1) * adverseBps / 10000);
    const gross = (exitPrice - p.entry_price) * p.quantity * contractSize * profitCurrencyConversion * (long ? 1 : -1);
    const exitFee = Math.abs(exitPrice * p.quantity * contractSize * profitCurrencyConversion) * demoExecutionConfig(env).takerFeeBps / 10000;
    const elapsed = Math.max(0,now-p.created_at);
    const funding = p.notional_usd * demoExecutionConfig(env).fundingBpsPer8h / 10000 * elapsed / (8*60*60*1000);
    const net = gross - p.entry_fee_usd - exitFee - funding;
    const res = await db.prepare(`UPDATE demo_orders SET status='closed',mark_price=?1,exit_price=?2,exit_reason=?3,
      gross_pnl_usd=?4,exit_fee_usd=?5,funding_usd=?6,net_pnl_usd=?7,updated_at=?8,closed_at=?8
      WHERE id=?9 AND status='open'`).bind(markPrice,exitPrice,exitReason,gross,exitFee,funding,net,now,p.id).run();
    updated += Number(res?.meta?.changes || 0);
  }
  return { ok:true,marked:results.length,closed:updated };
}

/** Scheduled account-wide mark pass so app-originated Demo positions share the same simulated portfolio journal. */
export async function markAllDemoPositions(env, base = 'https://api.bitget.com', now = Date.now(), fetchImpl = fetch) {
  const db = env?.LEDGER_DB;
  if (!db?.prepare) return {ok:false,error:'demo_database_unavailable',marked:0,closed:0};
  const {results=[]} = await db.prepare("SELECT DISTINCT symbol,exchange FROM demo_orders WHERE status='open'").all();
  let marked=0,closed=0,failed=0;
  for (const row of results) {
    const symbol=String(row.symbol||'');
    const exchange=String(row.exchange||'').toLowerCase();
    if (!/^[A-Z0-9]{3,20}(?:\.[A-Z0-9]{1,6})?$/i.test(symbol)) continue;
    try {
      let price = NaN;
      if (exchange === 'fx' && FX_PAIRS[symbol]) {
        const feed = await getFxCandles(env,symbol,'5m',{limit:80,fetchImpl,now});
        if (isFreshForExecution(feed,'5m',now)) price = Number(feed.candles[feed.candles.length - 1].c);
      } else if (exchange === 'bitget') {
        const response=await fetchImpl(`${base}/api/v2/mix/market/ticker?productType=USDT-FUTURES&symbol=${encodeURIComponent(symbol)}`);
        const payload=await response.json().catch(()=>null);
        price=Number((Array.isArray(payload?.data)?payload.data[0]:payload?.data)?.lastPr);
        if (!response.ok || payload?.code!=='00000') price=NaN;
      } else if (exchange === 'bitget-cfd') {
        const [tickers,catalog]=await Promise.all([
          bitgetCfdRequest(env,'/api/v3/cfd/market/tickers',{fetchImpl}),
          bitgetCfdRequest(env,'/api/v3/cfd/account/instruments',{fetchImpl})
        ]);
        const instrument=catalog.ok?(catalog.payload.data||[]).find(i=>String(i.symbol||'')===symbol||
          String(i.symbolCategory||'').toUpperCase()===symbol.split('.')[0].toUpperCase()):null;
        const marketSymbol=String(instrument?.symbolCategory||symbol.split('.')[0]).toUpperCase();
        const row=tickers.ok?(tickers.payload.data||[]).find(t=>String(t.symbol||'').toUpperCase()===marketSymbol||
          String(t.symbol||'')===symbol):null;
        const ticker=row?normaliseCfdTicker(row):null;
        price=ticker?.mid || NaN;
      }
      if (!(price>0) || !Number.isFinite(price)) { failed++; continue; }
      const result=await markDemoPositions(env,symbol,price,now);
      marked+=result.marked||0; closed+=result.closed||0;
    } catch { failed++; }
  }
  return {ok:failed===0,marked,closed,failed};
}
