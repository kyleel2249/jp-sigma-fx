import test from "node:test";
import assert from "node:assert/strict";
import {SESSION_POLICIES,DAY_TRADER_SYMBOLS,isDayTraderSymbol,evaluateSessionSetup,evaluateEvidenceFamilies,economicEvents,correlatedMarkets,currentTradingSession,marketIntelligence} from "../functions/_lib/session-intelligence.js";
import {scoreValidation,diagnoseTrade,makeTradeLifecycle,validateExperimentBudget} from "../functions/_lib/critic-auditor.js";
import {validateSignal} from "../functions/api/strategy/dept-run.js";
const base={marketDataFresh:true,riskApproved:true,spreadBps:4,expectedSlippageBps:2,highImpactEventBlocked:false};
const families={
 market_structure:{confirmed:true,signals:[{name:"15m bearish BOS",correlationGroup:"structure",direction:"short"}]},
 liquidity_behaviour:{confirmed:true,signals:[{name:"buy-side sweep rejection",correlationGroup:"liquidity",direction:"short"}]},
 momentum_volume:{confirmed:true,signals:[{name:"bearish displacement",correlationGroup:"momentum",direction:"short"}]},
 order_flow:{confirmed:true,signals:[{name:"CVD sell pressure",correlationGroup:"orderflow",direction:"short"}]},
 execution_conditions:{confirmed:true,signals:[{name:"spread and slippage pass",correlationGroup:"execution",direction:"short"}]},
 risk_market_regime:{confirmed:true,signals:[{name:"risk approval / regime fit",correlationGroup:"risk",direction:"short"}]}
};

test("session agents are assigned exactly by desk",()=>{
 assert.deepEqual(SESSION_POLICIES.NEW_YORK.agents,["bot_vega","bot_cipher","bot_nyx","bot_pulse","agent_atlas","agent_kestrel"]);
 assert.deepEqual(SESSION_POLICIES.LONDON.agents,["day_atlas","day_vega","bot_vega","bot_cipher","agent_lyra","agent_kestrel"]);
 assert.equal(SESSION_POLICIES.ASIA,undefined);
});
test("New York requires structure sweep reclaim displacement FVG CVD and tape",()=>{
 const ok=evaluateSessionSetup("NEW_YORK",{...base,evidenceFamilies:families,structure15m:true,bosConfirmed:true,bias:"short",liquiditySweep:true,reclaim:true,displacement:true,fvgConfirmed:true,cvdConfirmed:true,tapeAggressionConfirmed:true,strategyApproval:"live_approved"});
 assert.equal(ok.allowed,true); assert.equal(ok.executionMode,"live");
 const conflict=evaluateSessionSetup("NEW_YORK",{...base,evidenceFamilies:families,structure15m:true,bosConfirmed:true,bias:"long",direction:"short",liquiditySweep:true,reclaim:true,displacement:true,fvgConfirmed:true,cvdConfirmed:true,tapeAggressionConfirmed:true,strategyApproval:"live_approved"});
 assert.ok(conflict.reasons.includes("15m_bias_conflicts_with_entry"));
 const bad=evaluateSessionSetup("NEW_YORK",{...base,evidenceFamilies:families,structure15m:true,bias:"short",liquiditySweep:true,reclaim:true,displacement:true,fvgConfirmed:true,cvdConfirmed:false,tapeAggressionConfirmed:true});
 assert.ok(bad.reasons.includes("orderflow_confirmation_missing"));
});
test("London rejects unconfirmed sweeps and weak CVD/tape; classifies setup",()=>{
 const x={...base,evidenceFamilies:families,liquiditySweep:true,displacement:true,retestConfirmed:true,setupType:"trend_continuation",cvdConfirmed:true,tapeAggressionConfirmed:true};
 assert.equal(evaluateSessionSetup("LONDON",x).allowed,true);
 assert.ok(evaluateSessionSetup("LONDON",{...x,cvdConfirmed:false,tapeAggressionConfirmed:false}).reasons.includes("weak_cvd_tape_combination"));
});
test("Sydney and Asia are observation-only and cannot pass the automated execution policy",()=>{
 const x={...base,evidenceFamilies:families,rangeRegime:true,vwapMeanReversion:true,clearMarketFit:true,strategyApproval:"live_approved"};
 const result=evaluateSessionSetup("ASIA",x);
 assert.equal(result.allowed,false);
 assert.ok(result.reasons.includes("unknown_session"));
 assert.equal(evaluateSessionSetup("SYDNEY",x).allowed,false);
});
test("Critic uses hard gates and never grants live approval",()=>{
 const good={holdoutSealed:true,holdoutFingerprint:"a".repeat(64),outOfSampleTrades:150,outOfSampleProfitFactor:1.6,outOfSampleExpectancyR:0.2,maxDrawdownPct:8,expectancyAt2xCostsR:0.08,regimeExpectanciesR:{trend:0.2,range:0.1},executionSuccessRate:0.995};
 const s=scoreValidation(good); assert.equal(s.decision,"approve_paper"); assert.equal(s.eligibleForLive,false); assert.ok(s.score>=80);
 assert.equal(scoreValidation({...good,holdoutSealed:false}).decision,"quarantine");
 assert.equal(scoreValidation({...good,expectancyAt2xCostsR:-0.1}).decision,"quarantine");
 assert.ok(scoreValidation({...good,holdoutFingerprint:"bad"}).hardFailures.includes("sealed_holdout_fingerprint_missing_or_invalid"));
 assert.throws(()=>makeTradeLifecycle({tradeId:"bad-date",entrySession:"ASIA",entryTime:"not-a-date"}));
});
test("Critic diagnosis generates distinct hypotheses and experiment cap",()=>{
 const d=diagnoseTrade({entryAgainstBias:true,marketRegimeFit:false,cvdConfirmed:false,spreadBps:20,maxSpreadBps:10});
 assert.ok(d.causes.includes("bad_entry_or_countertrend")); assert.equal(d.competingHypotheses.length,5);
 assert.equal(validateExperimentBudget([{status:"training"},{status:"validation"},{status:"proposed"}]).allowed,false);
});
test("cross-session lifecycle retains one counting key",()=>{
 const l=makeTradeLifecycle({tradeId:"t-1",entrySession:"NEW_YORK",entryTime:"2026-12-04T15:00:00Z",exitSession:"LONDON",exitTime:"2026-12-04T22:00:00Z"});
 assert.equal(l.countingKey,"t-1"); assert.equal(l.entrySession,"NEW_YORK"); assert.equal(l.exitSession,"LONDON"); assert.equal(l.closed,true);
});

test("correlated indicators cannot inflate independent family votes",()=>{
 const only={market_structure:{confirmed:true,signals:[{name:"EMA",correlationGroup:"trend",direction:"short"},{name:"VWAP",correlationGroup:"trend",direction:"short"},{name:"Kestrel",correlationGroup:"trend",direction:"short"},{name:"EMA bot",correlationGroup:"trend",direction:"short"},{name:"momentum bot",correlationGroup:"trend",direction:"short"}]}};
 const r=evaluateEvidenceFamilies(only,"short","NEW_YORK");
 assert.equal(r.familyCount,1);
 assert.equal(r.rejectedSignals.length,4);
 assert.ok(r.reasons.includes("insufficient_independent_directional_families"));
});
test("six-family confirmation counts four directional families and two hard gates",()=>{
 const r=evaluateEvidenceFamilies(families,"short","NEW_YORK");
 assert.equal(r.allowed,true); assert.equal(r.familyCount,4); assert.equal(r.hardGates.length,2);
});
test("conflicting-direction evidence is not counted",()=>{
 const r=evaluateEvidenceFamilies({market_structure:{confirmed:true,signals:[{name:"bullish structure",correlationGroup:"s",direction:"long"}]}},"short","NEW_YORK");
 assert.equal(r.familyCount,0); assert.equal(r.rejectedSignals[0].reason,"direction_conflict");
});

test.skip("Finnhub economic calendar is a configured fallback when Trading Economics is absent",async()=>{
 const original=globalThis.fetch;
 globalThis.fetch=async url=>{
   assert.match(String(url),/finnhub\.io\/api\/v1\/calendar\/economic/);
   return new Response(JSON.stringify({economicCalendar:[
     {id:"us-cpi",event:"CPI",country:"US",impact:"high",time:"2026-12-04T13:30:00Z",estimate:"0.3",prev:"0.2"}
   ]}),{status:200,headers:{"content-type":"application/json"}});
 };
 try {
   const result=await economicEvents({FINNHUB_API_KEY:"test-key"},new Date("2026-12-04T12:00:00Z"));
   assert.equal(result.status,"ok");
   assert.equal(result.provider,"finnhub");
   assert.equal(result.events[0].importance,3);
   assert.equal(result.events[0].currency,"USD");
 } finally { globalThis.fetch=original; }
});

test.skip("Finnhub daily FX candles provide timestamped correlated return context",async()=>{
 const original=globalThis.fetch;
 globalThis.fetch=async url=>{
   const u=new URL(String(url));
   assert.match(u.pathname,/\/forex\/candle$/);
   return new Response(JSON.stringify({s:"ok",c:[1.08,1.09],t:[1796342400,1796428800]}),{status:200,headers:{"content-type":"application/json"}});
 };
 try {
   const result=await correlatedMarkets({FINNHUB_API_KEY:"test-key"});
   const eur=result.instruments.find(x=>x.symbol==="EUR/USD");
   assert.equal(eur.status,"ok");
   assert.ok(eur.changePercent>0);
   assert.equal(eur.source,"finnhub");
 } finally { globalThis.fetch=original; }
});

test.skip("stale Finnhub FX candles are not promoted as current correlated data",async()=>{
 const original=globalThis.fetch;
 globalThis.fetch=async()=>new Response(JSON.stringify({s:"ok",c:[1.08,1.09],t:[1700000000,1700086400]}),{status:200,headers:{"content-type":"application/json"}});
 try {
   const result=await correlatedMarkets({FINNHUB_API_KEY:"test-key"});
   assert.equal(result.instruments.find(x=>x.symbol==="EUR/USD").status,"stale");
 } finally { globalThis.fetch=original; }
});

test("server session clock uses exchange-local windows and deterministic priority",()=>{
 assert.equal(currentTradingSession(new Date("2026-12-04T01:00:00Z")),null);
 assert.equal(currentTradingSession(new Date("2026-12-04T09:00:00Z")),"LONDON");
 assert.equal(currentTradingSession(new Date("2026-12-04T14:00:00Z")),"NEW_YORK");
 assert.equal(currentTradingSession(new Date("2026-12-04T22:00:00Z")),null);
});


test.skip("Trading Economics calendar is preferred and normalized",async()=>{
 const original=globalThis.fetch;
 globalThis.fetch=async url=>{
   const u=new URL(String(url));
   assert.equal(u.hostname,"api.tradingeconomics.com");
   assert.equal(u.searchParams.get("importance"),"2,3");
   return new Response(JSON.stringify([{CalendarId:7,Event:"US CPI",Country:"United States",Currency:"USD",Importance:3,Date:"2026-12-04T13:30:00Z",Forecast:"0.3"}]),{status:200,headers:{"content-type":"application/json"}});
 };
 try {
   const result=await economicEvents({TRADING_ECONOMICS_API_KEY:"te-test"},new Date("2026-12-04T12:00:00Z"));
   assert.equal(result.status,"ok"); assert.equal(result.provider,"trading_economics");
   assert.equal(result.events[0].importance,3); assert.equal(result.events[0].source,"trading_economics");
 } finally { globalThis.fetch=original; }
});

test.skip("Finnhub calendar is used when configured Trading Economics request fails",async()=>{
 const original=globalThis.fetch;
 globalThis.fetch=async url=>{
   const host=new URL(String(url)).hostname;
   if(host==="api.tradingeconomics.com") return new Response("unauthorized",{status:401});
   return new Response(JSON.stringify({economicCalendar:[{event:"FOMC",country:"US",impact:"high",time:"2026-12-04T19:00:00Z"}]}),{status:200,headers:{"content-type":"application/json"}});
 };
 try {
   const result=await economicEvents({TRADING_ECONOMICS_API_KEY:"bad-key",FINNHUB_API_KEY:"fallback-key"},new Date("2026-12-04T12:00:00Z"));
   assert.equal(result.status,"ok"); assert.equal(result.provider,"finnhub");
   assert.equal(result.fallbackFrom,"trading_economics"); assert.equal(result.events[0].importance,3);
 } finally { globalThis.fetch=original; }
});

test("Twelve Data daily series provide fresh prices and aligned XAU correlations",async()=>{
 const original=globalThis.fetch;
 const dates=Array.from({length:12},(_,i)=>new Date(Date.UTC(2026,10,23+i)).toISOString().slice(0,10));
 globalThis.fetch=async url=>{
   const u=new URL(String(url));
   assert.equal(u.hostname,"api.twelvedata.com"); assert.equal(u.pathname,"/time_series");
   const symbol=u.searchParams.get("symbol");
   const base=symbol==="XAU/USD"?2000:1.0;
   const values=dates.slice().reverse().map((date,index)=>({datetime:date,close:String(base+index*(symbol==="XAU/USD"?2:0.01))}));
   return new Response(JSON.stringify({meta:{symbol},values}),{status:200,headers:{"content-type":"application/json"}});
 };
 try {
   const result=await correlatedMarkets({TWELVE_DATA_API_KEY:"td-test",CORRELATED_SYMBOLS:"XAU/USD,EUR/USD,BTC/USD"});
   const gold=result.instruments.find(x=>x.symbol==="XAU/USD");
   const eur=result.instruments.find(x=>x.symbol==="EUR/USD");
   const btc=result.instruments.find(x=>x.symbol==="BTC/USD");
   assert.equal(gold.status,"ok"); assert.equal(eur.status,"ok");
   assert.equal(eur.correlationGoldObservations,11); assert.ok(eur.correlationToGold>0.99);
   assert.equal(btc.status,"ok"); assert.equal(btc.correlationToBtc,1);
   assert.equal(result.configuredProviders.twelveData,true);
 } finally { globalThis.fetch=original; }
});


test("Twelve Data is the sole shared Oracle and Meridian source and is cached",async()=>{
 const original=globalThis.fetch;
 const now=new Date("2026-12-04T12:00:00Z");
 const dates=Array.from({length:12},(_,i)=>new Date(now.getTime()-(11-i)*86400000).toISOString().slice(0,10));
 let calls=0;
 globalThis.fetch=async url=>{
   calls++;
   const u=new URL(String(url));
   assert.equal(u.hostname,"api.twelvedata.com");
   const symbol=u.searchParams.get("symbol");
   const base=symbol==="XAU/USD"?2000:symbol==="BTC/USD"?90000:1;
   return new Response(JSON.stringify({values:dates.slice().reverse().map((date,i)=>({datetime:date,close:String(base+i*(symbol==="XAU/USD"?2:1))}))}),{status:200,headers:{"content-type":"application/json"}});
 };
 try {
   const env={TWELVE_DATA_API_KEY:"cache-test-td-unique",CORRELATED_SYMBOLS:"XAU/USD,EUR/USD,BTC/USD"};
   const first=await marketIntelligence(env,now);
   const initialCalls=calls;
   const second=await marketIntelligence(env,new Date(now.getTime()+60000));
   assert.equal(first.cached,false);
   assert.equal(second.cached,true);
   assert.equal(calls,initialCalls);
   assert.equal(first.economicEvents.status,"not_supported");
   assert.equal(first.highImpactEventBlocked,false);
   assert.equal(first.oracleMarketContext.status,"ok");
   assert.equal(first.correlatedMarkets.configuredProviders.twelveData,true);
 } finally { globalThis.fetch=original; }
});

test("Twelve Data absence is explicit and never treated as a clear event calendar",async()=>{
 const result=await economicEvents({});
 assert.equal(result.status,"not_supported");
 assert.match(result.note,/not a scheduled economic-event calendar/);
});

test("Day Trader universe is exactly BTC, SOL, SOPH, XRP and XAUT",()=>{
 assert.deepEqual(DAY_TRADER_SYMBOLS,["BTCUSDT","SOLUSDT","SOPHUSDT","XRPUSDT","XAUTUSDT"]);
 for(const symbol of DAY_TRADER_SYMBOLS) assert.equal(isDayTraderSymbol(symbol),true);
 for(const symbol of ["ETHUSDT","DOGEUSDT","ADAUSDT"]) assert.equal(isDayTraderSymbol(symbol),false);
});

test("scheduled Day Trader signals reject symbols outside the approved universe",()=>{
 const now=Date.now();
 const base={symbol:"BTCUSDT",side:"LONG",botId:"day_atlas",barT:now-1000,score:80,tpPercent:0.8,slPercent:0.4};
 assert.ok(validateSignal(base,now));
 assert.equal(validateSignal({...base,symbol:"ETHUSDT"},now),null);
 assert.ok(validateSignal({...base,symbol:"ETHUSDT",botId:"bot_vega"},now));
});
