import test from 'node:test';
import assert from 'node:assert/strict';
import {bitgetCfdBase,bitgetCfdRequest,isForexCfdInstrument,isEnabledCfdInstrument,normaliseCfdTicker,normaliseCfdInstrument,cfdRiskPlan,floorCfdVolume} from '../functions/_lib/bitget-cfd.js';
import {validForexCfdSessionEvidence} from '../functions/api/orders/forex-cfd.js';
const instrument={symbol:'EURUSD.s',symbolCategory:'EURUSD',digits:'5',contractSize:'100000',leverage:'100',stopLevel:'10',minVolume:'0.01',maxVolume:'100',stepVolume:'0.01',tickSize:'0.00001',tickValue:'1',exchangeRate:'1',marginUsdRate:'1',initialMarginRateBuy:'0.01',initialMarginRateSell:'0.01',enable:'2'};
const ticker={symbol:'EURUSD.s',bid1:'1.08000',ask1:'1.08002',quoteTime:String(Date.now())};
const account={balance:'10000',marginFree:'9000',leverage:'100',status:'normal'};
test('CFD base URL permits only trusted HTTPS Bitget hosts',()=>{
 assert.equal(bitgetCfdBase({BITGET_BASE_URL:'https://api.bitget.com'}),'https://api.bitget.com');
 assert.equal(bitgetCfdBase({BITGET_BASE_URL:'http://api.bitget.com'}),null);
 assert.equal(bitgetCfdBase({BITGET_BASE_URL:'https://example.com'}),null);
});
test('forex classifier accepts FX crosses and excludes metals/indices',()=>{
 assert.equal(isForexCfdInstrument(instrument),true);
 assert.equal(isForexCfdInstrument({symbol:'XAUUSD',symbolCategory:'XAUUSD'}),false);
 assert.equal(isForexCfdInstrument({symbol:'US500',symbolCategory:'US500'}),false);
});
test('disabled instruments are excluded and quote parser validates bid/ask',()=>{
 assert.equal(isEnabledCfdInstrument({enable:'0'}),false);
 assert.equal(isEnabledCfdInstrument({enable:'1'}),false,'close-only is not tradable');
 assert.equal(isEnabledCfdInstrument({enable:'2'}),true);
 assert.equal(isEnabledCfdInstrument({symbol:'EURUSD'}),false,'missing enable status fails closed');
 assert.ok(Math.abs(normaliseCfdTicker(ticker).mid-1.08001)<1e-12);
 assert.equal(normaliseCfdTicker({symbol:'EURUSD',bid1:'1.1',ask1:'1.0',quoteTime:'1'}),null);
});
test('CFD volume rounds down and notional sizing attaches take-profit only',()=>{
 assert.equal(floorCfdVolume(.129,.01),.12);
 const p=cfdRiskPlan({instrument,ticker:normaliseCfdTicker(ticker),account,side:'LONG',capitalUsd:1000,tpPercent:.6});
 assert.equal(p.ok,true);
 assert.ok(Number(p.takeProfit)>p.entryPrice);
 assert.ok(p.marginRequiredUsd<=9000);
});
test('capital may exceed account balance when exchange minimum margin is actually available',()=>{
 const p=cfdRiskPlan({instrument,ticker:normaliseCfdTicker(ticker),account:{balance:'10',marginFree:'100000',leverage:'100',status:'normal'},side:'LONG',capitalUsd:1000,tpPercent:.6});
 assert.equal(p.ok,true);
 assert.ok(p.marginRequiredUsd<=100000);
});
test('CFD minimum volume is rounded up to a valid quantity increment',()=>{
 const oddLot={...instrument,minVolume:'0.015',stepVolume:'0.01'};
 const p=cfdRiskPlan({instrument:oddLot,ticker:normaliseCfdTicker(ticker),account,side:'LONG',capitalUsd:1,tpPercent:.6});
 assert.equal(p.ok,true);
 assert.equal(p.qty,'0.02');
});
test('notional sizing fails closed without instrument execution metadata',()=>{
 const p=cfdRiskPlan({instrument:{...instrument,stepVolume:'0'},ticker:normaliseCfdTicker(ticker),account,side:'LONG',capitalUsd:1000,tpPercent:.6,slPercent:.2});
 assert.equal(p.ok,false);
 assert.ok(p.errors.includes('instrument_execution_metadata_incomplete'));
});

test('Bitget CFD account suffixes are preserved exactly for exchange requests',()=>{
 assert.equal(normaliseCfdInstrument(instrument).symbol,'EURUSD.s');
 assert.equal(normaliseCfdTicker(ticker).symbol,'EURUSD.s');
 assert.equal(isForexCfdInstrument({symbol:'EURUSD.pro',symbolCategory:'EURUSD'}),true);
 assert.equal(isForexCfdInstrument({symbol:'EURUSD.p',symbolCategory:'EURUSD'}),true);
});

test('CFD order quantity is based on requested notional and raises to exchange minimum',()=>{
 const small={...instrument,minVolume:'0.1',stepVolume:'0.1'};
 const p=cfdRiskPlan({instrument:small,ticker:normaliseCfdTicker(ticker),account,side:'LONG',capitalUsd:1,tpPercent:.6});
 assert.equal(p.ok,true);
 assert.equal(p.qty,'0.1');
 assert.equal(p.raisedToMinLot,true);
});

test('CFD API error 40084 identifies a Classic account key and requires UTA',async()=>{
 const result=await bitgetCfdRequest({
  BITGET_BASE_URL:'https://api.bitget.com',
  BITGET_API_KEY:'test-key',
  BITGET_SECRET_KEY:'test-secret',
  BITGET_API_PASSPHRASE:'test-passphrase'
 },'/api/v3/cfd/account/instruments',{
  fetchImpl:async()=>new Response(JSON.stringify({code:'40084',msg:'classic account'}),{status:400})
 });
 assert.equal(result.ok,false);
 assert.equal(result.error,'bitget_cfd_uta_access_denied');
 assert.equal(result.failure.reason,'uta_account_or_endpoint_mismatch');
});


test('CFD order writes treat HTTP 5xx as ambiguous and are never retried',async()=>{
 let calls=0,seen;
 const result=await bitgetCfdRequest({
  BITGET_BASE_URL:'https://api.bitget.com',BITGET_API_KEY:'test-key',
  BITGET_SECRET_KEY:'test-secret',BITGET_API_PASSPHRASE:'test-passphrase'
 },'/api/v3/cfd/trade/place-order',{
  method:'POST',body:JSON.stringify({symbol:'EURUSD.s',orderType:'market',qty:'0.01'}),
  fetchImpl:async(_url,init)=>{
   calls++;seen=init;
   return new Response(JSON.stringify({code:'500',msg:'upstream unavailable'}),{status:503});
  }
 });
 assert.equal(calls,1,'an order write must never be retried');
 assert.equal(seen.method,'POST');
 assert.equal(seen.headers['content-type'],'application/json');
 assert.equal(result.ok,false);
 assert.equal(result.error,'bitget_cfd_write_outcome_unknown');
 assert.equal(result.failure.reason,'bitget_unavailable');
});

test('CFD order write network timeout is ambiguous and sent only once',async()=>{
 let calls=0;
 const result=await bitgetCfdRequest({
  BITGET_BASE_URL:'https://api.bitget.com',BITGET_API_KEY:'test-key',
  BITGET_SECRET_KEY:'test-secret',BITGET_API_PASSPHRASE:'test-passphrase'
 },'/api/v3/cfd/trade/place-order',{
  method:'POST',body:'{"symbol":"EURUSD.s"}',
  fetchImpl:async()=>{calls++;const e=new Error('socket timed out');e.name='TimeoutError';throw e;}
 });
 assert.equal(calls,1);
 assert.equal(result.ok,false);
 assert.equal(result.error,'bitget_cfd_write_outcome_unknown');
});

test('Forex CFD entry session gate is accepts Asia and rejects unknown or mismatched sessions',()=>{
 const now=Date.now();
 const day={strategyId:'FOREX:MTF_BREAK_RETEST',symbol:'EURUSD.s',side:'LONG',session:'LONDON',
  sessionEvidence:{observedAtMs:now,h4Bias:'LONG',h1Bias:'LONG',m5Bias:'LONG',h1CloseBreakout:true,m5Retest:true,m5Rejection:true}};
 const scalp={strategyId:'FOREX:SCALP_EMA_MOMENTUM',symbol:'EURUSD.s',side:'SHORT',session:'NEW_YORK',
  sessionEvidence:{observedAtMs:now,h1Bias:'SHORT',m1Pullback:true,m1Momentum:true,rsiConfirmed:true}};
 for(const requestedMode of ['live']){
  assert.equal(validForexCfdSessionEvidence({...day,requestedMode},'LONG','LONDON',now),true);
  assert.equal(validForexCfdSessionEvidence({...scalp,requestedMode},'SHORT','NEW_YORK',now),true);
  assert.equal(validForexCfdSessionEvidence({...day,requestedMode,session:'ASIA'},'LONG','ASIA',now),true);
  assert.equal(validForexCfdSessionEvidence({...day,requestedMode,session:'SYDNEY'},'LONG','SYDNEY',now),false);
  assert.equal(validForexCfdSessionEvidence({...day,requestedMode,session:'LONDON'},'LONG','NEW_YORK',now),false);
  const weak={...day,requestedMode,sessionEvidence:{...day.sessionEvidence,m5Rejection:false}};
  assert.equal(validForexCfdSessionEvidence(weak,'LONG','LONDON',now),false);
  assert.equal(validForexCfdSessionEvidence(weak,'LONG','LONDON',now,true),false);
  const opposing={...day,requestedMode,sessionEvidence:{...day.sessionEvidence,trendAnalysis:{direction:'SHORT',timeframes:[{timeframe:'H4',direction:'LONG'},{timeframe:'H1',direction:'SHORT'},{timeframe:'M5',direction:'LONG'}]}}};
  assert.equal(validForexCfdSessionEvidence(opposing,'LONG','LONDON',now),false);
  const aligned={...day,requestedMode,sessionEvidence:{...day.sessionEvidence,trendAnalysis:{direction:'LONG',timeframes:[{timeframe:'H4',direction:'LONG'},{timeframe:'H1',direction:'LONG'},{timeframe:'M5',direction:'LONG'}]}}};
  assert.equal(validForexCfdSessionEvidence(aligned,'LONG','LONDON',now),true);
  const mtf={...day,requestedMode,sessionEvidence:{...day.sessionEvidence,setupType:'forex_mtf_break_retest',
    h4Bias:'LONG',h1Bias:'LONG',m5Bias:'SHORT',m5RejectionDirection:'LONG',
    trendAnalysis:{direction:'LONG',timeframes:[{timeframe:'H4',direction:'LONG'},{timeframe:'H1',direction:'LONG'},{timeframe:'M5',direction:'SHORT'}]}}};
  assert.equal(validForexCfdSessionEvidence(mtf,'LONG','LONDON',now),true,
    'a valid M5 pullback is allowed when H4/H1 agree and the actual M5 rejection is in the entry direction');
  const noRejection={...mtf,sessionEvidence:{...mtf.sessionEvidence,m5RejectionDirection:'SHORT'}};
  assert.equal(validForexCfdSessionEvidence(noRejection,'LONG','LONDON',now),false);
  const noH4={...mtf,sessionEvidence:{...mtf.sessionEvidence,h4Bias:'NEUTRAL'}};
  assert.equal(validForexCfdSessionEvidence(noH4,'LONG','LONDON',now),false);
  const noH1={...mtf,sessionEvidence:{...mtf.sessionEvidence,h1Bias:'NEUTRAL'}};
  assert.equal(validForexCfdSessionEvidence(noH1,'LONG','LONDON',now),false);
  const noBreakout={...mtf,sessionEvidence:{...mtf.sessionEvidence,h1CloseBreakout:false}};
  assert.equal(validForexCfdSessionEvidence(noBreakout,'LONG','LONDON',now),false);
  const missingTimestamp={...mtf,sessionEvidence:{...mtf.sessionEvidence,observedAtMs:undefined}};
  assert.equal(validForexCfdSessionEvidence(missingTimestamp,'LONG','LONDON',now),false);
  const intelligenceOpposes={...mtf,sessionEvidence:{...mtf.sessionEvidence,intelligenceDirection:'SHORT',intelligenceScore:65,intelligenceApproved:true}};
  assert.equal(validForexCfdSessionEvidence(intelligenceOpposes,'LONG','LONDON',now),false);
  assert.equal(validForexCfdSessionEvidence({...weak,session:'ASIA'},'LONG','ASIA',now,true),false);
  assert.equal(validForexCfdSessionEvidence({...weak,strategyId:'OTHER'},'LONG','LONDON',now,true),false);
 }
});
