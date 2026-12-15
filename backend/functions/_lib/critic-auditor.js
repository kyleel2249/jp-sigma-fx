// Independent Strategy Auditor: reproducible out-of-sample evidence and bounded hypothesis count.
import { CRITIC_WEIGHTS } from "./session-intelligence.js";
import { APPROVAL_STANDARD, recomputeFromTrades, agrees } from "./approval-policy.js";
const clamp=(v,a,b)=>Math.max(a,Math.min(b,Number(v)||0));

export function scoreValidation(m={}) {
  const sample=Number(m.outOfSampleTrades||0), pf=Number(m.outOfSampleProfitFactor||0), exp=Number(m.outOfSampleExpectancyR||0);
  const dd=Number(m.maxDrawdownPct??100), regime=m.regimeExpectanciesR||{};
  const regimes=Object.values(regime).filter(Number.isFinite);
  const profitable=regimes.length?regimes.filter(v=>v>0).length/regimes.length:0;
  const parts={
    outOfSampleProfitability: exp>0?25:0,
    profitFactorExpectancy: clamp((pf-1)*10,0,10)+(exp>0?10:0),
    drawdownRiskStability: clamp((APPROVAL_STANDARD.maxDrawdownPct-dd)/APPROVAL_STANDARD.maxDrawdownPct,0,1)*15,
    regimeRobustness: regimes.length>=APPROVAL_STANDARD.minRegimes?profitable*15:0,
    sampleSufficiency: clamp(sample/APPROVAL_STANDARD.minOosTrades,0,1)*15,
    executionReliability: clamp(Number(m.executionSuccessRate||0),0,1)*10
  };
  const score=Math.round(Object.values(parts).reduce((a,b)=>a+b,0)*100)/100;
  const hardFailures=[];
  const evidencePending=sample<APPROVAL_STANDARD.minOosTrades && !(sample>0 && exp<0);
  if(!(exp>0)) hardFailures.push("non_positive_out_of_sample_expectancy");
  if(!(pf>=APPROVAL_STANDARD.minOosProfitFactor)) hardFailures.push("out_of_sample_profit_factor_below_minimum");
  if(!(dd<=APPROVAL_STANDARD.maxDrawdownPct)) hardFailures.push("drawdown_over_maximum");
  if(regimes.length<APPROVAL_STANDARD.minRegimes || regimes.filter(v=>v>0).length<APPROVAL_STANDARD.minRegimes) hardFailures.push("regime_robustness_failed");
  if(Number(m.executionSuccessRate||0)<APPROVAL_STANDARD.minExecutionSuccess) hardFailures.push("execution_reliability_below_minimum");
  const decision=evidencePending?"collecting_evidence":hardFailures.length?"quarantine":score>=APPROVAL_STANDARD.minScore?"approve_paper":"reject";
  return {score,parts,weights:CRITIC_WEIGHTS,decision,hardFailures,evidencePending,
    pendingReasons:evidencePending?["insufficient_out_of_sample_trades"]:[],
    eligibleForLive:false,liveApprovalRequiresSeparateGovernance:true};
}

/** Independently recomputes normal-cost OOS metrics from a transparent trade list. */
export function auditValidation({metrics={},trades}={}) {
  const list=Array.isArray(trades)?trades.filter(t=>t?.period==="train"||t?.period==="oos"):[];
  if(!list.length) {
    const r=scoreValidation(metrics);
    return {...r,hardFailures:[...r.hardFailures,"independent_recompute_missing"],decision:"collecting_evidence",
      evidencePending:true,pendingReasons:[...(r.pendingReasons||[]),"independent_recompute_missing"],independent:false,recomputed:null};
  }
  const rc=recomputeFromTrades(list);
  const merged={...metrics,outOfSampleTrades:rc.oosTrades,outOfSampleProfitFactor:rc.oosProfitFactor,outOfSampleExpectancyR:rc.oosExpectancyR};
  const byRegime={};
  for(const t of list.filter(x=>x.period==="oos"&&x.regime)) (byRegime[t.regime]??=[]).push(Number(t.r)||0);
  if(Object.keys(byRegime).length) merged.regimeExpectanciesR=Object.fromEntries(Object.entries(byRegime).map(([k,v])=>[k,v.reduce((a,b)=>a+b,0)/v.length]));
  const r=scoreValidation(merged);
  const extra=[...rc.independenceFailures];
  if(!agrees(metrics.outOfSampleExpectancyR,rc.oosExpectancyR)||!agrees(metrics.outOfSampleProfitFactor,rc.oosProfitFactor)||
    (metrics.outOfSampleTrades!==undefined&&Number(metrics.outOfSampleTrades)!==rc.oosTrades)) extra.push("submitted_metrics_do_not_match_recomputed");
  const hardFailures=[...r.hardFailures,...extra];
  const integrityFailure=rc.independenceFailures.length>0||extra.includes("submitted_metrics_do_not_match_recomputed");
  const evidencePending=rc.oosTrades<APPROVAL_STANDARD.minOosTrades && !(rc.oosTrades>0 && rc.oosExpectancyR<0);
  const decision=integrityFailure?"quarantine":evidencePending?"collecting_evidence":hardFailures.length?"quarantine":r.score>=APPROVAL_STANDARD.minScore?"approve_paper":"reject";
  return {...r,hardFailures,decision,evidencePending,pendingReasons:evidencePending?["insufficient_out_of_sample_trades"]:[],
    independent:true,recomputed:rc};
}

export function diagnoseTrade(t={}) {
  const causes=[];
  if(t.structure15mAligned===false || t.entryAgainstBias===true) causes.push("bad_entry_or_countertrend");
  if(t.marketRegimeFit===false) causes.push("wrong_market_regime");
  if(t.entryTimingPoor===true) causes.push("poor_timing");
  if(t.sweepConfirmed===false || t.displacementConfirmed===false || t.fvgConfirmed===false) causes.push("weak_structure_confirmation");
  if(t.cvdConfirmed===false || t.tapeAggressionConfirmed===false) causes.push("weak_orderflow_confirmation");
  if(Number(t.spreadBps)>Number(t.maxSpreadBps)) causes.push("spread_cost");
  if(Number(t.realizedSlippageBps)>Number(t.maxSlippageBps)) causes.push("slippage");
  if(t.stopPlacementValid===false) causes.push("stop_placement");
  if(t.trailingArmed===false && Number(t.pnl)<0) causes.push("never_reached_profit_lock");
  if(t.executionStatus==="rejected" || t.executionStatus==="failed" || t.executionStatus==="ambiguous") causes.push("execution_failure_or_uncertainty");
  if(!causes.length) causes.push("insufficient_evidence_or_unclassified");
  const hypotheses=[
    {id:"H1",name:"false-breakout or failed liquidity reclaim",test:"Compare sweep depth, reclaim close and follow-through against matched winners."},
    {id:"H2",name:"market-regime mismatch",test:"Re-segment by trend/range/volatility regime without changing indicator thresholds."},
    {id:"H3",name:"countertrend or 15m bias conflict",test:"Compare aligned versus counter-bias entries using identical execution assumptions."},
    {id:"H4",name:"order-flow divergence or weak tape",test:"Ablate CVD and tape-aggression independently and jointly."},
    {id:"H5",name:"execution friction or exit management",test:"Replay with observed spread, actual fees and realized slippage; assess structural stop and trailing-arm behavior."}
  ];
  return {causes,competingHypotheses:hypotheses,evidenceRequired:["15m OHLC/structure","sweep/reclaim","BOS/displacement/FVG","CVD/tape aggression","VWAP","spread/slippage","orders and fills","entry session and exit session"]};
}

export function makeTradeLifecycle(input={}) {
  if(!input.tradeId || !input.entrySession || !input.entryTime || !Number.isFinite(Date.parse(input.entryTime))) throw new Error("valid_tradeId_entrySession_entryTime_required");
  if(input.exitTime && !Number.isFinite(Date.parse(input.exitTime))) throw new Error("invalid_exitTime");
  return {tradeId:String(input.tradeId),entrySession:String(input.entrySession).toUpperCase(),entryTime:input.entryTime,exitSession:input.exitSession?String(input.exitSession).toUpperCase():null,exitTime:input.exitTime||null,closed:Boolean(input.exitTime),countingKey:String(input.tradeId)};
}

export function validateExperimentBudget(experiments=[], max=3) {
  const active=experiments.filter(x=>["proposed","training","validation"].includes(x.status));
  return {allowed:active.length<max,active:active.length,max,reason:active.length<max?null:"experiment_budget_exhausted"};
}
