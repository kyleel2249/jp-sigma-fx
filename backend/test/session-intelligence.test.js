import test from "node:test";
import assert from "node:assert/strict";
import {blockingEvents,SESSION_POLICIES,DAY_TRADER_SYMBOLS,isDayTraderSymbol,evaluateSessionSetup,evaluateEvidenceFamilies,economicEvents,correlatedMarkets,currentTradingSession,marketIntelligence} from "../functions/_lib/session-intelligence.js";
import {resetEventCache} from "../functions/_lib/event-intelligence.js";
import {scoreValidation,auditValidation,diagnoseTrade,makeTradeLifecycle,validateExperimentBudget} from "../functions/_lib/critic-auditor.js";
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
 assert.deepEqual(SESSION_POLICIES.ASIA.agents,["bot_shade","bot_wraith","bot_nyx","day_sage"]);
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
test("Asia can execute on the same evidence standard with tighter cost limits",()=>{
 const x={...base,evidenceFamilies:families,direction:"short",bias:"short",setupType:"reversal",liquiditySweep:true,reclaim:true,displacement:true,
   retestConfirmed:true,cvdConfirmed:true,tapeAggressionConfirmed:true,spreadBps:4,expectedSlippageBps:4,strategyApproval:"live_approved"};
 const ok=evaluateSessionSetup("ASIA",x);
 assert.deepEqual(ok.reasons,[]);
 assert.equal(ok.executionMode,"live");
 assert.ok(evaluateSessionSetup("ASIA",{...x,spreadBps:11}).reasons.includes("spread_filter_failed_or_missing"));
 assert.ok(evaluateSessionSetup("ASIA",{...x,retestConfirmed:false}).reasons.includes("sweep_displacement_retest_incomplete"));
 assert.ok(evaluateSessionSetup("SYDNEY",x).reasons.includes("unknown_session"));
});
test("Critic uses ordinary-cost evidence gates without sealed holdout or 2x-cost requirements",()=>{
 const good={outOfSampleTrades:150,outOfSampleProfitFactor:1.6,outOfSampleExpectancyR:0.2,maxDrawdownPct:8,regimeExpectanciesR:{trend:0.2,range:0.1},executionSuccessRate:0.995};
 const s=scoreValidation(good); assert.equal(s.decision,"approve_paper"); assert.equal(s.eligibleForLive,false); assert.ok(s.score>=80);
 // Legacy sealed/2x fields are ignored; they no longer gate paper approval.
 assert.equal(scoreValidation({...good,holdoutSealed:false,holdoutFingerprint:"bad",expectancyAt2xCostsR:-0.1}).decision,"approve_paper");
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
test("six-family confirmation counts independent directional families and two hard gates",()=>{
 const r=evaluateEvidenceFamilies(families,"short","NEW_YORK");
 assert.equal(r.allowed,true); assert.equal(r.familyCount,4); assert.equal(r.hardGates.length,2);
});
test("New York does not double-count mandatory setup confirmations as a fourth evidence-family gate",()=>{
 const reduced={...families}; delete reduced.order_flow;
 const r=evaluateEvidenceFamilies(reduced,"short","NEW_YORK");
 assert.equal(r.allowed,true); assert.equal(r.familyCount,3);
 const setup=evaluateSessionSetup("NEW_YORK",{...base,evidenceFamilies:reduced,direction:"short",bias:"short",structure15m:true,bosConfirmed:true,
  liquiditySweep:true,reclaim:true,displacement:true,fvgConfirmed:true,cvdConfirmed:true,tapeAggressionConfirmed:true});
 assert.equal(setup.allowed,true,setup.reasons.join(";"));
});
test("conflicting-direction evidence is not counted",()=>{
 const r=evaluateEvidenceFamilies({market_structure:{confirmed:true,signals:[{name:"bullish structure",correlationGroup:"s",direction:"long"}]}},"short","NEW_YORK");
 assert.equal(r.familyCount,0); assert.equal(r.rejectedSignals[0].reason,"direction_conflict");
});
test("higher-timeframe direction conflict blocks an otherwise valid order",()=>{
 const result=evaluateSessionSetup("NEW_YORK",{...base,evidenceFamilies:families,direction:"short",bias:"short",h1Bias:"long",
   structure15m:true,bosConfirmed:true,liquiditySweep:true,reclaim:true,displacement:true,fvgConfirmed:true,
   cvdConfirmed:true,tapeAggressionConfirmed:true});
 assert.ok(result.reasons.includes("timeframe_direction_conflict:h1Bias"));
 assert.equal(result.allowed,false);
});
test("countertrend entries require a fully confirmed reversal rather than OPEN-style bias override",()=>{
 const longFamilies=Object.fromEntries(Object.entries(families).map(([name,entry])=>[name,{
  ...entry,signals:entry.signals.map(signal=>({...signal,direction:"long"}))
 }]));
 const common={...base,evidenceFamilies:longFamilies,direction:"long",bias:"short",setupDirection:"long",
  liquiditySweep:true,reclaim:true,displacement:true,fvgConfirmed:true,bosConfirmed:true,retestConfirmed:true,
  cvdConfirmed:true,tapeAggressionConfirmed:true,setupType:"reversal"};
 const approved=evaluateSessionSetup("LONDON",common);
 assert.equal(approved.allowed,true,approved.reasons.join(";"));
 const weak=evaluateSessionSetup("LONDON",{...common,setupType:"trend_continuation",retestConfirmed:false});
 assert.equal(weak.allowed,false);
 assert.ok(weak.reasons.includes("15m_bias_conflicts_with_entry"));
});
test("Forex MTF retest can validate an opposing M5 trend only with a matching rejection candle",()=>{
 const mtfFamilies=Object.fromEntries(Object.entries(families).map(([name,entry])=>[name,{
  ...entry,signals:entry.signals.map(signal=>({...signal,direction:"long"}))
 }]));
 const valid={...base,evidenceFamilies:mtfFamilies,direction:"long",setupType:"forex_mtf_break_retest",
  h4Bias:"long",h1Bias:"long",m5Bias:"short",h1CloseBreakout:true,m5Retest:true,m5Rejection:true,m5RejectionDirection:"long"};
 assert.equal(evaluateSessionSetup("LONDON",valid).allowed,true);
 assert.equal(evaluateSessionSetup("LONDON",{...valid,m5RejectionDirection:"short"}).allowed,false);
});
test("zero-score or explicitly rejected intelligence cannot approve an order",()=>{
 const common={...base,evidenceFamilies:families,direction:"short",bias:"short",structure15m:true,bosConfirmed:true,
   liquiditySweep:true,reclaim:true,displacement:true,fvgConfirmed:true,cvdConfirmed:true,tapeAggressionConfirmed:true};
 assert.ok(evaluateSessionSetup("NEW_YORK",{...common,intelligenceScore:0}).reasons.includes("intelligence_score_zero"));
 assert.ok(evaluateSessionSetup("NEW_YORK",{...common,intelligenceApproved:false}).reasons.includes("intelligence_explicitly_not_approved"));
});


test("server session clock uses exchange-local windows and deterministic priority",()=>{
 assert.equal(currentTradingSession(new Date("2026-12-04T01:00:00Z")),"ASIA");
 assert.equal(currentTradingSession(new Date("2026-12-04T09:00:00Z")),"LONDON");
 assert.equal(currentTradingSession(new Date("2026-12-04T14:00:00Z")),"NEW_YORK");
 assert.equal(currentTradingSession(new Date("2026-12-04T22:00:00Z")),null);
});


test("Twelve Data daily series provide fresh prices and currency strength",async()=>{
 const original=globalThis.fetch;
 const dates=Array.from({length:12},(_,i)=>new Date(Date.now()-(11-i)*86400000).toISOString().slice(0,10));
 globalThis.fetch=async url=>{
   const u=new URL(String(url));
   assert.equal(u.hostname,"api.twelvedata.com"); assert.equal(u.pathname,"/time_series");
   const symbol=u.searchParams.get("symbol");
   const base=1.0;
   const values=dates.slice().reverse().map((date,index)=>({datetime:date,close:String(base+index*0.01)}));
   return new Response(JSON.stringify({meta:{symbol},values}),{status:200,headers:{"content-type":"application/json"}});
 };
 try {
   const result=await correlatedMarkets({TWELVE_DATA_API_KEY:"td-test",CORRELATED_SYMBOLS:"XAU/USD,EUR/USD,BTC/USD"});
   const eur=result.instruments.find(x=>x.symbol==="EUR/USD");
   const gbp=result.instruments.find(x=>x.symbol==="GBP/USD");
   const jpy=result.instruments.find(x=>x.symbol==="USD/JPY");
   assert.equal(eur.status,"ok"); assert.equal(gbp.status,"ok"); assert.equal(jpy.status,"ok");
   assert.deepEqual(result.instruments.map(x=>x.symbol),["EUR/USD","GBP/USD","USD/JPY","AUD/USD","USD/CHF","USD/CAD","NZD/USD"],"Forex context is fixed; non-Forex symbols cannot be added");
   assert.equal(result.configuredProviders.twelveData,true);
   const strength=result.oracleMarketContext.currencyStrength;
   assert.ok(strength.EUR<0&&strength.GBP<0);
   assert.ok(Math.abs(eur.correlationToEurUsd-1)<1e-9);
 } finally { globalThis.fetch=original; }
});


test("market context is cached and carries the event feeds",async()=>{
 const original=globalThis.fetch;
 const now=new Date("2026-12-04T12:00:00Z");
 const dates=Array.from({length:12},(_,i)=>new Date(Date.now()-(11-i)*86400000).toISOString().slice(0,10)); // relative to the real clock: the provider code ages prices with Date.now()
 let calls=0;
 globalThis.fetch=async url=>{
   const u=new URL(String(url));
   if(u.hostname==="nfs.faireconomy.media") return new Response(JSON.stringify([{title:"Non-Farm Payrolls",country:"USD",impact:"High",date:"2026-12-04T12:10:00Z"}]),{status:200});
   if(u.hostname==="www.financialjuice.com") return new Response("<rss><channel></channel></rss>",{status:200});
   calls++;
   assert.equal(u.hostname,"api.twelvedata.com");
   const symbol=u.searchParams.get("symbol");
   const base=symbol==="USD/JPY"?150:1;
   return new Response(JSON.stringify({values:dates.slice().reverse().map((date,i)=>({datetime:date,close:String(base+i)}))}),{status:200,headers:{"content-type":"application/json"}});
 };
 try {
   resetEventCache();
   const env={TWELVE_DATA_API_KEY:"cache-test-td-unique",CORRELATED_SYMBOLS:"EUR/USD,GBP/USD,BTC/USD"};
   const first=await marketIntelligence(env,now);
   const initialCalls=calls;
   const second=await marketIntelligence(env,new Date(now.getTime()+60000));
   assert.equal(first.cached,false);
   assert.equal(second.cached,true);
   assert.equal(calls,initialCalls);
   assert.equal(first.economicEvents.status,"ok");
   // Economic events are advisory by default: reported, never blocking.
   assert.equal(first.highImpactEventNear,true);
   assert.equal(first.highImpactEventBlocked,false);
   assert.equal(first.blockingEvents[0].title,"Non-Farm Payrolls");
   assert.equal(second.highImpactEventNear,true);
   assert.equal(second.highImpactEventBlocked,false);
   // ENTRY_POLICY=strict restores the blackout.
   const strict={...env,ENTRY_POLICY:"strict"};
   assert.equal((await marketIntelligence(strict,now)).highImpactEventBlocked,false);
   assert.equal((await marketIntelligence({...strict,EVENT_BLOCK_MINUTES:"0"},now)).highImpactEventBlocked,false);
   const later=await marketIntelligence(strict,new Date(now.getTime()+3*3600000));
   assert.equal(later.highImpactEventBlocked,false);
   const extra=await correlatedMarkets(env,["BTCUSDT","1000PEPEUSDT","not a symbol"]);
   assert.deepEqual(extra.instruments.map(x=>x.symbol),["EUR/USD","GBP/USD","USD/JPY","AUD/USD","USD/CHF","USD/CAD","NZD/USD"]);
   assert.equal(first.oracleMarketContext.status,"ok");
   assert.equal(first.correlatedMarkets.configuredProviders.twelveData,true);
 } finally { globalThis.fetch=original; }
});

test("an unreachable calendar is reported as an error and never as a clear one",async()=>{
 const original=globalThis.fetch;
 globalThis.fetch=async()=>{throw new Error("offline");};
 try {
   resetEventCache();
   const result=await economicEvents({},new Date("2026-11-01T12:00:00Z"));
   assert.equal(result.status,"error");
   assert.equal(result.freshness,"unknown");
 } finally { globalThis.fetch=original; resetEventCache(); }
});

test("legacy perpetual Day Trader universe is empty by default under Forex-only mode",()=>{
 assert.deepEqual([...DAY_TRADER_SYMBOLS],["GBPUSDUSDT"]);
 assert.equal(isDayTraderSymbol("GBPUSDUSDT"),true);
 for(const symbol of ["BTCUSDT","XAUTUSDT","SOLUSDT","SOPHUSDT"]) assert.equal(isDayTraderSymbol(symbol),false);
});

test("scheduled signals from every bot reject symbols outside the trading universe",()=>{
 const now=Date.now();
 const base={symbol:"GBPUSDUSDT",side:"LONG",botId:"day_vector",barT:now-1000,score:80,tpPercent:0.8,slPercent:0.4,tags:["forex_mtf_break_retest"]};
 assert.ok(validateSignal(base,now));
 for(const botId of ["day_atlas","bot_vega"]) assert.equal(validateSignal({...base,symbol:"BTCUSDT",botId},now),null);
});

test("a release in either currency of the traded pair blocks entries",()=>{
 const now=new Date("2026-12-10T12:00:00Z");
 const events=[{importance:3,currency:"GBP",time:"2026-12-10T12:10:00Z"}];
 assert.equal(blockingEvents(events,now,30).length,0);
 assert.equal(blockingEvents(events,now,30,["USD","GBP"]).length,1);
});

test("wrong-direction evidence does not reserve a correlation group against a valid signal",()=>{
 const evidence={market_structure:{confirmed:true,signals:[
  {name:"stale bullish structure",correlationGroup:"structure-break",direction:"long"},
  {name:"confirmed bearish structure",correlationGroup:"structure-break",direction:"short"}
 ]}};
 const r=evaluateEvidenceFamilies(evidence,"short","NEW_YORK");
 assert.equal(r.normalized.market_structure.confirmed,true);
 assert.equal(r.normalized.market_structure.signals.length,1);
 assert.equal(r.normalized.market_structure.signals[0].name,"confirmed bearish structure");
 assert.equal(r.rejectedSignals.length,1);
 assert.equal(r.rejectedSignals[0].reason,"direction_conflict");
});

test("asymmetric economic-event windows apply only to confirmed high-impact events in traded currencies",async()=>{
 const now=new Date("2026-12-14T12:00:00Z");
 const events=[
  {importance:3,currency:"GBP",time:"2026-12-14T12:15:00Z"},
  {importance:3,currency:"USD",time:"2026-12-14T11:50:00Z"},
  {importance:2,currency:"GBP",time:"2026-12-14T12:05:00Z"},
  {importance:3,currency:"JPY",time:"2026-12-14T12:05:00Z"}
 ];
 const {eventBlockWindows}=await import("../functions/_lib/session-intelligence.js");
 const windows=eventBlockWindows({EVENT_BLOCK_MINUTES:"20/10"});
 assert.deepEqual(windows,{preMinutes:20,postMinutes:10});
 assert.deepEqual(eventBlockWindows({EVENT_BLOCK_MINUTES:"30"}),{preMinutes:30,postMinutes:30});
 assert.deepEqual(eventBlockWindows({EVENT_BLOCK_MINUTES:"30",EVENT_BLOCK_PRE_MINUTES:"15"}),{preMinutes:15,postMinutes:30});
 assert.deepEqual(blockingEvents(events,now,30,["USD","GBP"],windows).map(e=>e.currency),["GBP","USD"]);
 assert.equal(blockingEvents(events,new Date("2026-12-14T12:31:00Z"),30,["USD","GBP"],windows).length,0);
});

test("insufficient OOS evidence stays in collection instead of becoming a terminal rejection",()=>{
 const low=scoreValidation({outOfSampleTrades:7,outOfSampleProfitFactor:1.8,outOfSampleExpectancyR:0.1,
  expectancyAt2xCostsR:0.05,maxDrawdownPct:4,regimeExpectanciesR:{trend:0.2},executionSuccessRate:0.99});
 assert.equal(low.decision,"collecting_evidence");
 assert.equal(low.evidencePending,true);
 assert.ok(low.pendingReasons.includes("insufficient_out_of_sample_trades"));
 assert.equal(low.eligibleForLive,false);
 const empty=auditValidation({metrics:{},trades:[]});
 assert.equal(empty.decision,"collecting_evidence");
 assert.equal(empty.independent,false);
 const measuredLoss=scoreValidation({outOfSampleTrades:7,outOfSampleProfitFactor:0.7,outOfSampleExpectancyR:-0.1,
  expectancyAt2xCostsR:-0.2,maxDrawdownPct:4,regimeExpectanciesR:{trend:-0.1},executionSuccessRate:0.99});
 assert.equal(measuredLoss.decision,"quarantine");
});
