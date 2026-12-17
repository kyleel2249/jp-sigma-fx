import { requireUser } from '../../_lib/auth.js';
import { corsHeaders, json, rateLimit, clientKey, log } from '../../_lib/http.js';
import { bitgetCfdRequest, isForexCfdInstrument, isEnabledCfdInstrument, normaliseCfdInstrument, normaliseCfdTicker, cfdRiskPlan } from '../../_lib/bitget-cfd.js';
import { minNetTakeProfitPercent } from '../../_lib/bitget-cfd-net.js';
import { withRequiredForexCfdPairs, entryPolicy } from '../../_lib/forex-policy.js';
import { resolveExecution } from '../orders.js';
import { recordIntentOnce, recordOutcome } from '../../_lib/ledger.js';
import { unresolvedCfdOrder } from '../../_lib/cfd-reconcile.js';
import { executeDemoOrder } from '../../_lib/demo-execution.js';
import { currentTradingSession, marketIntelligence, fxEntryClosed } from '../../_lib/session-intelligence.js';

const DAY_STRATEGY='FOREX:MTF_BREAK_RETEST';
const SCALP_STRATEGY='FOREX:SCALP_EMA_MOMENTUM';
/**
 * Session, freshness and directional structure are mandatory in Demo and Live. The OPEN research policy may relax
 * profitability promotion, but it never permits a stale signal, an opposing timeframe, or an incomplete entry trigger.
 */
export function validForexCfdSessionEvidence(body,side,session,now=Date.now(),open=false) {
 const e=body?.sessionEvidence||{},common=String(body?.session||'').toUpperCase()===session&&
  ['ASIA','LONDON','NEW_YORK'].includes(session)&&Number.isFinite(Number(e.observedAtMs))&&Math.abs(now-Number(e.observedAtMs))<=60000;
 if(!common||!['LONG','SHORT'].includes(side))return false;
 if(body?.strategyId!==DAY_STRATEGY&&body?.strategyId!==SCALP_STRATEGY)return false;
 const direction=String(side).toUpperCase();
 const isMtf=e.setupType==='forex_mtf_break_retest';
 if(e.h1Bias&&String(e.h1Bias).toUpperCase()!==direction)return false;
 if(e.h4Bias&&['LONG','SHORT'].includes(String(e.h4Bias).toUpperCase())&&String(e.h4Bias).toUpperCase()!==direction)return false;
 const m5RejectsSide=String(e.m5RejectionDirection||'').toUpperCase()===direction&&e.m5Retest===true&&e.m5Rejection===true;
 if(!isMtf&&e.m5Bias&&['LONG','SHORT'].includes(String(e.m5Bias).toUpperCase())&&String(e.m5Bias).toUpperCase()!==direction)return false;
 if(isMtf&&e.m5Bias&&['LONG','SHORT'].includes(String(e.m5Bias).toUpperCase())&&String(e.m5Bias).toUpperCase()!==direction&&!m5RejectsSide)return false;
 const trend=e.trendAnalysis&&typeof e.trendAnalysis==='object'?e.trendAnalysis:{};
 if(!isMtf&&['LONG','SHORT'].includes(String(trend.direction||'').toUpperCase())&&String(trend.direction).toUpperCase()!==direction)return false;
 for(const frame of Array.isArray(trend.timeframes)?trend.timeframes:[]){
  if(isMtf&&String(frame?.timeframe||'').toUpperCase()==='M5'&&m5RejectsSide)continue;
  const observed=String(frame?.direction||'').toUpperCase();
  if(['LONG','SHORT'].includes(observed)&&observed!==direction)return false;
 }
 const intelligenceDirection=String(e.intelligenceDirection||'').toUpperCase();
 if(['LONG','SHORT'].includes(intelligenceDirection)&&intelligenceDirection!==direction)return false;
 if(Number.isFinite(Number(e.intelligenceScore))&&Number(e.intelligenceScore)<=0)return false;
 if(e.intelligenceApproved===false)return false;
 if(body?.strategyId===DAY_STRATEGY)return String(e.h4Bias||'').toUpperCase()===direction&&String(e.h1Bias||'').toUpperCase()===direction&&e.h1CloseBreakout===true&&e.m5Retest===true&&e.m5Rejection===true&&(!isMtf||String(e.m5RejectionDirection||'').toUpperCase()===direction);
 return String(e.h1Bias||'').toUpperCase()===direction&&e.m1Pullback===true&&e.m1Momentum===true&&e.rsiConfirmed===true;
}
/**
 * A small account's risk budget often sizes below the broker's smallest lot, which refused every order. FX_CFD_ALLOW_MIN_LOT:
 * "demo" (default) rounds Demo orders up to the smallest lot, "all" does so for Live as well, "off" never does.
 */
export function minLotAllowed(env,mode){const v=String(env?.FX_CFD_ALLOW_MIN_LOT||'demo').trim().toLowerCase();return v==='all'||(v==='demo'&&mode==='demo');}
function exposureOf(position,instruments) {
 const i=instruments.get(String(position.symbol||'').toUpperCase()),qty=Number(position.qty),price=Number(position.openPrice);
 if(!i||!(qty>0&&price>0)||!(i.contractSize>0&&i.exchangeRate>0))return null;
 return qty*i.contractSize*price*i.exchangeRate;
}
export async function onRequestPost({request,env}) {
 const cors=corsHeaders(request,env);
 if(!rateLimit('fxcfd:'+clientKey(request),12,60000))return json({ok:false,error:'rate_limited'},429,cors);
 const auth=await requireUser(request,env);if(auth.error)return json({ok:false,error:auth.error},401,cors);
 if(!rateLimit('fxcfd-user:'+auth.uid,4,60000))return json({ok:false,error:'rate_limited'},429,cors);
 let body;try{body=await request.json()}catch{return json({ok:false,error:'invalid_json'},400,cors)}
 const mode=String(body?.requestedMode||'').toLowerCase();
 if(!['live','demo'].includes(mode))return json({ok:false,error:'explicit_execution_mode_required'},400,cors);
 if(mode==='live'){const gate=resolveExecution(env,'live',auth.uid);if(gate.denied)return json({ok:false,mode:'live',error:gate.denied,message:gate.message},gate.status,cors);}
 const symbol=String(body?.symbol||'').trim(),side=String(body?.side||'').trim().toUpperCase(),clientOrderId=String(body?.clientOrderId||'');
 if(!/^[A-Z]{6}(?:\.[A-Z0-9]{1,6})?$/i.test(symbol)||!['LONG','SHORT'].includes(side)||!/^[A-Za-z0-9-]{8,36}$/.test(clientOrderId))
  return json({ok:false,mode,error:'invalid_forex_cfd_order'},422,cors);
 if(!env.LEDGER_DB)return json({ok:false,mode,error:'ledger_not_configured'},503,cors);
 let selected;
 try{selected=await env.LEDGER_DB.prepare('SELECT scalp_json,day_json FROM user_forex_pair_selection WHERE uid=?1').bind(auth.uid).first();}
 catch{return json({ok:false,mode,error:'forex_pair_selection_migration_required'},503,cors);}
 const scalpPairs=withRequiredForexCfdPairs(JSON.parse(selected?.scalp_json||'[]')),dayPairs=withRequiredForexCfdPairs(JSON.parse(selected?.day_json||'[]'));
 const strategyId=String(body?.strategyId||'');
 const selectedPairs=strategyId===SCALP_STRATEGY?scalpPairs:strategyId===DAY_STRATEGY?dayPairs:[];
 if(!selectedPairs.includes(symbol))return json({ok:false,mode,error:'forex_pair_not_selected_for_strategy'},403,cors);
 if(fxEntryClosed(new Date()))return json({ok:false,mode,error:'automated_fx_market_closed'},403,cors);
 const session=currentTradingSession(new Date());
 if(!validForexCfdSessionEvidence(body,side,session,Date.now(),entryPolicy(env)==='open'))return json({ok:false,mode,error:'forex_strategy_or_session_evidence_invalid'},403,cors);
 let intelligence;try{intelligence=await marketIntelligence(env);}catch{return json({ok:false,mode,error:'forex_event_intelligence_unavailable'},503,cors);}
 if(intelligence.economicEvents?.status!=='ok') {
  if(entryPolicy(env)==='strict') return json({ok:false,mode,error:'forex_economic_calendar_unavailable'},503,cors);
  log('forex_calendar_degraded_allow',{mode,session,reason:'all_economic_calendar_providers_unavailable',policy:'degraded'});
 }
 if(intelligence.highImpactEventBlocked)return json({ok:false,mode,error:'forex_high_impact_event_block',events:intelligence.blockingEvents||[]},403,cors);
 const [catalog,tickerResult,accountResult,positionsResult]=await Promise.all([
  bitgetCfdRequest(env,'/api/v3/cfd/account/instruments'),bitgetCfdRequest(env,'/api/v3/cfd/market/tickers'),
  bitgetCfdRequest(env,'/api/v3/cfd/account/fund-detail'),bitgetCfdRequest(env,'/api/v3/cfd/trade/current-positions')
 ]);
 if(!catalog.ok||!tickerResult.ok||!accountResult.ok||!positionsResult.ok)return json({ok:false,mode,error:'bitget_cfd_pretrade_data_unavailable'},503,cors);
 const raw=Array.isArray(catalog.payload.data)?catalog.payload.data:[],instruments=raw.filter(isForexCfdInstrument).filter(isEnabledCfdInstrument).map(normaliseCfdInstrument);
 const instrument=instruments.find(x=>x.symbol===symbol);if(!instrument)return json({ok:false,mode,error:'forex_cfd_instrument_not_tradable'},422,cors);
 const tickerRow=(tickerResult.payload.data||[]).find(x=>String(x.symbol||'')===symbol||String(x.symbol||'').toUpperCase()===instrument.symbolCategory.toUpperCase());
 const parsedTicker=tickerRow?normaliseCfdTicker(tickerRow):null;
 const ticker=parsedTicker?{...parsedTicker,symbol}:null;
 if(!ticker||Date.now()-ticker.quoteTime>5000)return json({ok:false,mode,error:'forex_cfd_quote_stale'},503,cors);
 if(ticker.spreadBps>Math.max(5,Number(env.FX_CFD_MAX_SPREAD_BPS||50)))return json({ok:false,mode,error:'forex_cfd_spread_too_wide',spreadBps:ticker.spreadBps},422,cors);
 const account=accountResult.payload.data;if(!account||String(account.status||'').toLowerCase()!=='normal')return json({ok:false,mode,error:'forex_cfd_account_not_normal'},403,cors);
 const positions=positionsResult.payload.data;if(!Array.isArray(positions))return json({ok:false,mode,error:'forex_cfd_positions_unavailable'},503,cors);
 const bySymbol=new Map();for(const item of raw.map(normaliseCfdInstrument)){bySymbol.set(item.symbol.toUpperCase(),item);bySymbol.set(item.symbolCategory.toUpperCase(),item);}
 const marginLevel=Number(account.marginLevel),marginCall=Number(account.marginCall),marginUsed=Number(account.marginUsed);
 if(marginUsed>0&&Number.isFinite(marginLevel)&&marginLevel>0&&Number.isFinite(marginCall)&&marginCall>0&&marginLevel<marginCall*2)
  return json({ok:false,mode,error:'forex_cfd_margin_level_too_low'},409,cors);
 const configuredRisk=env.FX_CFD_RISK_PERCENT==null?1:Number(env.FX_CFD_RISK_PERCENT);
 if(!Number.isFinite(configuredRisk)||configuredRisk<0)return json({ok:false,mode,error:'forex_cfd_risk_configuration_invalid'},503,cors);
 // Net-profit rule: the take-profit never sits closer to the entry than the round-trip cost band, so a fill is always a net profit.
 // The planned stop distance (slPercent) only sizes the position against the risk budget; it is not sent to the exchange.
 const tpPercent=Math.max(Number(body.tpPercent),minNetTakeProfitPercent(env));
 const plan=cfdRiskPlan({instrument,ticker,account,side,capitalUsd:body.capitalUsd,tpPercent,slPercent:body.slPercent,
  maxRiskPercent:Math.min(configuredRisk,1),maxMarginFraction:.2,allowMinLot:minLotAllowed(env,mode)});
 if(!plan.ok)return json({ok:false,mode,error:'forex_cfd_risk_rejected',reasons:plan.errors},422,cors);
 const maxPositions=Math.max(1,Number(env.FX_CFD_MAX_OPEN_POSITIONS||6));
 if(mode==='live'&&positions.length>=maxPositions)return json({ok:false,mode,error:'forex_cfd_position_count_limit'},409,cors);
 if(mode==='live'&&positions.some(p=>{const held=bySymbol.get(String(p.symbol||'').toUpperCase());return held?.symbolCategory===instrument.symbolCategory&&Number(p.qty)>0;}))return json({ok:false,mode,error:'forex_cfd_position_already_open'},409,cors);
 if(mode==='live') {
  const values=positions.map(p=>exposureOf(p,bySymbol));
  if(values.some(v=>v===null))return json({ok:false,mode,error:'forex_cfd_existing_exposure_unverifiable'},503,cors);
  const total=values.reduce((a,b)=>a+b,0),same=positions.reduce((sum,p,i)=>sum+(bySymbol.get(String(p.symbol||'').toUpperCase())?.symbolCategory===instrument.symbolCategory?values[i]:0),0);
  if(total+plan.notionalUsd>Number(env.FX_CFD_MAX_TOTAL_EXPOSURE_USD||2500)||same+plan.notionalUsd>Number(env.FX_CFD_MAX_SYMBOL_EXPOSURE_USD||750)||
   plan.notionalUsd>Number(env.FX_CFD_MAX_ORDER_NOTIONAL_USD||1000))return json({ok:false,mode,error:'forex_cfd_portfolio_exposure_limit'},409,cors);
 }
 const order={clientOrderId,symbol,side,exchange:'bitget-cfd',capitalUsd:Number(body.capitalUsd),leverage:plan.leverage,
  tpPercent,slPercent:Number(body.slPercent),positionNotionalUsd:plan.notionalUsd,qty:plan.qty,
  stopLossPrice:null,takeProfitPrice:plan.takeProfit,botId:String(body.botId||''),botName:String(body.botName||''),
  agent:String(body.agent||'forex'),strategyId,session,sessionEvidence:body.sessionEvidence,
  contractSize:instrument.contractSize,exchangeRate:instrument.exchangeRate,marginUsdRate:instrument.marginUsdRate,
  estimatedRiskUsd:plan.estimatedRiskUsd,marginRequiredUsd:plan.marginRequiredUsd,raisedToMinLot:plan.raisedToMinLot};
 if(mode==='demo') {
  const sim=await executeDemoOrder(env,order,plan.entryPrice,{uid:auth.uid,source:'forex-cfd-agent',agentId:String(body.botId||'day_vector'),
   session,strategyId,strategyApproval:'server_session_approved',strategyValidation:strategyId===SCALP_STRATEGY?'bitget_cfd_h1_m1_ema_momentum':'bitget_cfd_h4_h1_m5_break_retest',
   forceStopLoss:false,noStopLoss:true,contractSize:instrument.contractSize,profitCurrencyConversion:instrument.exchangeRate,now:Date.now()});
  if(!sim.ok)return json({ok:false,mode:'demo',error:sim.error},sim.status||503,cors);
  return json({...sim,mode:'demo',exchange:'bitget-cfd',symbol,qty:plan.qty,stopLoss:null,takeProfit:plan.takeProfit,takeProfitPercent:tpPercent,
   message:'Forex CFD Demo position simulated from Bitget CFD market data; no exchange order was sent. It carries a net-profit take-profit and no loss-side stop.'},200,cors);
 }
 // An earlier order with an unknown outcome on this pair is settled first; while it stays unknown, nothing new is sent.
 let unresolved;try{unresolved=await unresolvedCfdOrder(env,auth.uid,symbol,clientOrderId);}catch{return json({ok:false,mode:'live',error:'order_ledger_unavailable_or_duplicate'},503,cors);}
 if(unresolved)return json({ok:false,mode:'live',error:'forex_cfd_previous_order_unreconciled',unresolvedClientOrderId:unresolved.clientOrderId,reason:unresolved.detail},409,cors);
 const recorded=await recordIntentOnce(env,auth.uid,order,'live');
 if(!recorded)return json({ok:false,mode:'live',error:'order_ledger_unavailable_or_duplicate'},503,cors);
 const requestBody={symbol,orderType:'market',side:side==='LONG'?'buy':'sell',qty:plan.qty,takeProfit:plan.takeProfit};
 const sent=await bitgetCfdRequest(env,'/api/v3/cfd/trade/place-order',{method:'POST',body:JSON.stringify(requestBody)});
 if(!sent.ok){const ambiguous=sent.error==='bitget_cfd_write_outcome_unknown';await recordOutcome(env,auth.uid,clientOrderId,
  {status:ambiguous?'ambiguous':'rejected',mode:'live',httpStatus:sent.status,error:sent.error});return json({ok:false,mode:'live',error:sent.error,ambiguous},sent.status||503,cors);}
 const trxId=sent.payload?.data?.trxId;
 if(!trxId){await recordOutcome(env,auth.uid,clientOrderId,{status:'ambiguous',mode:'live',httpStatus:200,error:'missing_transaction_id'});
  return json({ok:false,mode:'live',error:'bitget_cfd_order_response_unreconciled',ambiguous:true},502,cors);}
 const historyQuery=new URLSearchParams({symbol,startTime:String(Date.now()-120000),endTime:String(Date.now()+5000),limit:'50'});
 const history=await bitgetCfdRequest(env,'/api/v3/cfd/trade/history-order?'+historyQuery.toString());
 const historyRows=history.ok&&Array.isArray(history.payload?.data?.list)?history.payload.data.list:[];
 const matched=historyRows.find(row=>String(row.trxId||'')===String(trxId));
 const exchangeOrderId=matched?.orderId?String(matched.orderId):String(trxId);
 await recordOutcome(env,auth.uid,clientOrderId,{status:'accepted',mode:'live',httpStatus:200,exchangeOrderId,
  exchangeRequestId:String(trxId),exchangeOrderStatus:matched?.status||'pending_reconciliation',filledQty:matched?.cumExecQty||null,
  orderHistoryChecked:history.ok});
 log('bitget_cfd_live_order_accepted',{uid:auth.uid,symbol,side,qty:plan.qty,clientOrderId,trxId,exchangeOrderId});
 return json({ok:true,mode:'live',exchange:'bitget-cfd',symbol,side,qty:plan.qty,entryPrice:plan.entryPrice,stopLoss:null,
  takeProfit:plan.takeProfit,takeProfitPercent:tpPercent,estimatedRiskUsd:plan.estimatedRiskUsd,marginRequiredUsd:plan.marginRequiredUsd,
  exchangeOrderId:matched?.orderId?String(matched.orderId):null,exchangeRequestId:String(trxId),
  exchangeOrderStatus:matched?.status||'pending_reconciliation',filledQty:matched?.cumExecQty||null,
  message:'Bitget accepted the CFD order request with a net-profit take-profit and no loss-side stop; order history was checked without retrying the order.'},200,cors);
}
export function onRequestOptions({request,env}){return new Response(null,{status:204,headers:corsHeaders(request,env)});}
