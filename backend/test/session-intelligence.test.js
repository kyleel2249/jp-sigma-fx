import test from "node:test";
import assert from "node:assert/strict";
import {SESSION_POLICIES,evaluateSessionSetup} from "../functions/_lib/session-intelligence.js";
import {scoreValidation,diagnoseTrade,makeTradeLifecycle,validateExperimentBudget} from "../functions/_lib/critic-auditor.js";
const base={marketDataFresh:true,riskApproved:true,spreadBps:4,expectedSlippageBps:2,highImpactEventBlocked:false};
test("session agents are assigned exactly by desk",()=>{
 assert.deepEqual(SESSION_POLICIES.NEW_YORK.agents,["bot_vega","bot_cipher","bot_nyx","bot_pulse","agent_atlas","agent_kestrel"]);
 assert.deepEqual(SESSION_POLICIES.LONDON.agents,["day_atlas","day_vega","bot_vega","bot_cipher","agent_lyra","agent_kestrel"]);
 assert.deepEqual(SESSION_POLICIES.ASIA.agents,["bot_shade","bot_wraith","bot_nyx","day_sage"]);
});
test("New York requires structure sweep reclaim displacement FVG CVD and tape",()=>{
 const ok=evaluateSessionSetup("NEW_YORK",{...base,structure15m:true,bias:"long",liquiditySweep:true,reclaim:true,displacement:true,fvgConfirmed:true,cvdConfirmed:true,tapeAggressionConfirmed:true,strategyApproval:"live_approved"});
 assert.equal(ok.allowed,true); assert.equal(ok.executionMode,"live");
 const bad=evaluateSessionSetup("NEW_YORK",{...base,structure15m:true,bias:"long",liquiditySweep:true,reclaim:true,displacement:true,fvgConfirmed:true,cvdConfirmed:false,tapeAggressionConfirmed:true});
 assert.ok(bad.reasons.includes("orderflow_confirmation_missing"));
});
test("London rejects unconfirmed sweeps and weak CVD/tape; classifies setup",()=>{
 const x={...base,liquiditySweep:true,displacement:true,retestConfirmed:true,setupType:"trend_continuation",cvdConfirmed:true,tapeAggressionConfirmed:true};
 assert.equal(evaluateSessionSetup("LONDON",x).allowed,true);
 assert.ok(evaluateSessionSetup("LONDON",{...x,cvdConfirmed:false,tapeAggressionConfirmed:false}).reasons.includes("weak_cvd_tape_combination"));
});
test("Asia only paper; weak momentum quarantined and range/rejection required",()=>{
 const x={...base,rangeRegime:true,vwapMeanReversion:true,clearMarketFit:true,strategyApproval:"paper_approved"};
 const result=evaluateSessionSetup("ASIA",x); assert.equal(result.allowed,true); assert.equal(result.executionMode,"paper");
 assert.ok(evaluateSessionSetup("ASIA",{...x,momentumOnly:true}).reasons.includes("weak_momentum_combination_quarantined"));
 assert.equal(evaluateSessionSetup("ASIA",{...x,strategyApproval:"live_approved"}).executionMode,"paper");
});
test("Critic uses hard gates and never grants live approval",()=>{
 const good={holdoutSealed:true,outOfSampleTrades:150,outOfSampleProfitFactor:1.6,outOfSampleExpectancyR:0.2,maxDrawdownPct:8,expectancyAt2xCostsR:0.08,regimeExpectanciesR:{trend:0.2,range:0.1},executionSuccessRate:0.995};
 const s=scoreValidation(good); assert.equal(s.decision,"approve_paper"); assert.equal(s.eligibleForLive,false); assert.ok(s.score>=80);
 assert.equal(scoreValidation({...good,holdoutSealed:false}).decision,"quarantine");
 assert.equal(scoreValidation({...good,expectancyAt2xCostsR:-0.1}).decision,"quarantine");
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
