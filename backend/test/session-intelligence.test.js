import test from "node:test";
import assert from "node:assert/strict";
import {blockingEvents,SESSION_POLICIES,GOLD_SESSION_POLICIES,sessionPolicyFor,DAY_TRADER_SYMBOLS,isDayTraderSymbol,evaluateSessionSetup,evaluateEvidenceFamilies,economicEvents,correlatedMarkets,currentTradingSession,marketIntelligence} from "../functions/_lib/session-intelligence.js";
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

test("every session describes only the GBPUSD MTF strategy",()=>{
  for (const session of ["ASIA","LONDON","NEW_YORK"]) {
    assert.deepEqual(SESSION_POLICIES[session].agents,["day_vector"]);
    assert.equal(SESSION_POLICIES[session].setup,"GBPUSD_MTF_BREAK_RETEST");
    const result=evaluateSessionSetup(session,{});
    assert.equal(result.allowed,true);
    assert.equal(result.advisoryOnly,true);
    assert.equal(result.strategyId,"FOREX:MTF_BREAK_RETEST");
  }
  assert.equal(SESSION_POLICIES.SYDNEY,undefined);
  assert.ok(evaluateSessionSetup("SYDNEY",base).reasons.includes("unknown_session"));
  assert.ok(evaluateSessionSetup("SYDNEY",base).reasons.includes("unknown_session"));
});

test("Gold has dedicated day and scalp agents in London and New York only",()=>{
  for (const session of ["LONDON","NEW_YORK"]) {
    const policy = sessionPolicyFor("XAUUSDT", session);
    assert.deepEqual(policy.agents, ["gold_day","gold_scalper"]);
    assert.deepEqual(policy.setups, ["GOLD:MTF_BREAK_RETEST","GOLD:SCALP_EMA_MOMENTUM"]);
  }
  assert.equal(sessionPolicyFor("XAUUSDT","ASIA"), null);
  assert.equal(sessionPolicyFor("XAUTUSDT","LONDON").setup, "GBPUSD_MTF_BREAK_RETEST");
});

test("session metadata does not re-evaluate strategy evidence or execution filters",()=>{
  const result=evaluateSessionSetup("LONDON",{
    direction:"short",h4Bias:"long",h1Bias:"long",m5RejectionDirection:"long",
    spreadBps:100,expectedSlippageBps:100,marketDataFresh:false,
    intelligenceScore:0,intelligenceApproved:false,evidenceFamilies:{}
  });
  assert.equal(result.allowed,true);
  assert.deepEqual(result.reasons,[]);
  assert.equal(result.advisoryOnly,true);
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
test("conflicting or incomplete session evidence remains strategy-owned, not a second execution veto",()=>{
  const result=evaluateSessionSetup("NEW_YORK",{
    direction:"short",bias:"long",h4Bias:"long",h1Bias:"long",m5Bias:"long",
    h1CloseBreakout:false,m5Retest:false,m5Rejection:false,
    spreadBps:999,expectedSlippageBps:999,marketDataFresh:false
  });
  assert.equal(result.allowed,true);
  assert.equal(result.advisoryOnly,true);
  assert.equal(result.strategyId,"FOREX:MTF_BREAK_RETEST");
});

test("server session clock uses exchange-local windows and deterministic priority",()=>{
 assert.equal(currentTradingSession(new Date("2026-12-04T01:00:00Z")),"ASIA");
 assert.equal(currentTradingSession(new Date("2026-12-04T09:00:00Z")),"LONDON");
 assert.equal(currentTradingSession(new Date("2026-12-04T14:00:00Z")),"NEW_YORK");
 assert.equal(currentTradingSession(new Date("2026-12-04T22:00:00Z")),null); // Friday after the New York close
});


test("Bitget perpetual candles provide market context and no third-party price source is called",async()=>{
  const original=globalThis.fetch,hosts=[];
  globalThis.fetch=async url=>{
    const u=new URL(String(url));hosts.push(u.hostname);
    if(u.hostname==="api.bitget.com") return new Response(JSON.stringify({code:"00000",data:[
      [String(Date.UTC(2026,11,1)),"1.25","1.26","1.24","1.255","100","125"],
      [String(Date.UTC(2026,11,2)),"1.255","1.27","1.25","1.265","110","139"],
      [String(Date.UTC(2026,11,3)),"1.265","1.28","1.26","1.275","120","153"]
    ]}),{status:200});
    if(u.hostname==="nfs.faireconomy.media") return new Response("[]",{status:200});
    if(u.hostname==="www.financialjuice.com") return new Response("<rss><channel></channel></rss>",{status:200});
    throw new Error("unexpected_market_price_provider:"+u.hostname);
  };
  try{
    resetEventCache();
    const markets=await correlatedMarkets({},["GBPUSDUSDT"],new Date("2026-12-04T12:00:00Z"));
    assert.equal(markets.instruments.length,1);
    assert.equal(markets.instruments[0].symbol,"GBPUSDUSDT");
    assert.equal(markets.instruments[0].source,"bitget_usdt_futures");
    assert.equal(markets.configuredProviders.bitget,true);
    assert.equal(markets.configuredProviders.thirdPartyFx,false);
    const intelligence=await marketIntelligence({},new Date("2026-12-04T12:00:00Z"),["GBPUSDUSDT"]);
    assert.equal(intelligence.highImpactEventBlocked,false);
    assert.equal(intelligence.eventBlockEnforced,false);
    assert.equal(intelligence.correlatedMarkets.instruments[0].source,"bitget_usdt_futures");
    assert.ok(hosts.includes("api.bitget.com"));
    assert.ok(!hosts.includes("api.twelvedata.com"));
  }finally{globalThis.fetch=original;resetEventCache();}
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
 assert.deepEqual([...DAY_TRADER_SYMBOLS],["GBPUSDUSDT","XAUUSDT"]);
 assert.equal(isDayTraderSymbol("GBPUSDUSDT"),true);
 assert.equal(isDayTraderSymbol("XAUUSDT"),true);
 for(const symbol of ["BTCUSDT","XAUTUSDT","SOLUSDT","SOPHUSDT"]) assert.equal(isDayTraderSymbol(symbol),false);
});

test("scheduled signals from every bot reject symbols outside the trading universe",()=>{
 const now=Date.now();
 const base={symbol:"GBPUSDUSDT",side:"LONG",botId:"day_vector",barT:now-1000,score:80,tpPercent:0.8,slPercent:0.4,tags:["forex_mtf_break_retest"]};
 assert.ok(validateSignal(base,now));
 for(const botId of ["day_atlas","bot_vega"]) assert.equal(validateSignal({...base,symbol:"BTCUSDT",botId},now),null);
});

test("economic releases can be identified for reporting but are not entry vetoes",()=>{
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
