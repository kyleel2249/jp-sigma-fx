// Session-scoped trading policy, external intelligence adapters and normalized market context.
const AGENTS = {
  NEW_YORK: ["bot_vega","bot_cipher","bot_nyx","bot_pulse","agent_atlas","agent_kestrel"],
  LONDON: ["day_atlas","day_vega","bot_vega","bot_cipher","agent_lyra","agent_kestrel"],
  ASIA: ["bot_shade","bot_wraith","bot_nyx","day_sage"]
};
export const SESSION_POLICIES = {
  NEW_YORK: { agents: AGENTS.NEW_YORK, mode: "live_eligible_if_strategy_approved", setup: "15m_structure_sweep_displacement_fvg", requirements: ["15m directional bias","liquidity sweep and reclaim","displacement and FVG","CVD and tape-aggression confirmation","spread/slippage/risk pass"], maxSpreadBps: 12, maxSlippageBps: 8, minConfirmations: 4, allowTrend: true, allowReversal: true },
  LONDON: { agents: AGENTS.LONDON, mode: "live_eligible_if_strategy_approved", setup: "sweep_displacement_retest", requirements: ["liquidity sweep","strong displacement","retest confirmation","separate trend-continuation/reversal label","CVD/tape-aggression diagnostics"], maxSpreadBps: 12, maxSlippageBps: 8, minConfirmations: 4, requireRetest: true, allowTrend: true, allowReversal: true },
  ASIA: { agents: AGENTS.ASIA, mode: "paper_only", setup: "range_vwap_mean_reversion_liquidity_rejection", requirements: ["range regime","VWAP mean-reversion or liquidity rejection","clear strategy/market fit","paper-only until sealed OOS pass"], maxSpreadBps: 10, maxSlippageBps: 6, minConfirmations: 3, requireRangeOrRejection: true, allowTrend: false, allowReversal: true }
};
export const CRITIC_WEIGHTS = { outOfSampleProfitability:25, profitFactorExpectancy:20, drawdownRiskStability:15, doubledCostRobustness:15, regimeRobustness:10, sampleSufficiency:10, executionReliability:5 };
const finite = (v) => v !== null && v !== undefined && v !== "" && Number.isFinite(Number(v));
const num = (v, d=0) => finite(v) ? Number(v) : d;
export function sessionPolicy(session) { return SESSION_POLICIES[String(session||"").toUpperCase()] || null; }
export function evaluateSessionSetup(session, x={}) {
  const s = String(session||"").toUpperCase(), p = sessionPolicy(s);
  if (!p) return { allowed:false, session:s, reasons:["unknown_session"] };
  const reasons = [];
  if (s === "NEW_YORK") {
    if (!x.structure15m || !["long","short"].includes(x.bias)) reasons.push("15m_structure_or_bias_missing");
    if (!x.liquiditySweep || !x.reclaim) reasons.push("sweep_reclaim_not_confirmed");
    if (!x.displacement || !x.fvgConfirmed) reasons.push("displacement_fvg_not_confirmed");
    if (!x.cvdConfirmed || !x.tapeAggressionConfirmed) reasons.push("orderflow_confirmation_missing");
  } else if (s === "LONDON") {
    if (!x.liquiditySweep || !x.displacement || !x.retestConfirmed) reasons.push("sweep_displacement_retest_incomplete");
    if (!(x.cvdConfirmed && x.tapeAggressionConfirmed) && !x.independentOrderflowConfirmation) reasons.push("weak_cvd_tape_combination");
    if (!["trend_continuation","reversal"].includes(x.setupType)) reasons.push("setup_type_not_classified");
  } else {
    if (x.momentumOnly || x.weakMomentumCombination) reasons.push("weak_momentum_combination_quarantined");
    if (!(x.rangeRegime || x.liquidityRejection)) reasons.push("no_range_or_liquidity_rejection");
    if (!(x.vwapMeanReversion || x.liquidityRejection)) reasons.push("no_approved_asia_setup");
    if (!x.clearMarketFit) reasons.push("market_conditions_not_suitable");
  }
  if (!finite(x.spreadBps) || num(x.spreadBps, Infinity) > p.maxSpreadBps) reasons.push("spread_filter_failed_or_missing");
  if (!finite(x.expectedSlippageBps) || num(x.expectedSlippageBps, Infinity) > p.maxSlippageBps) reasons.push("slippage_filter_failed_or_missing");
  if (x.riskApproved !== true) reasons.push("risk_gate_not_approved");
  if (x.marketDataFresh !== true) reasons.push("market_data_stale_or_missing");
  if (x.highImpactEventBlocked === true) reasons.push("high_impact_event_window");
  if (s === "ASIA" && x.strategyApproval !== "paper_approved") reasons.push("asia_paper_validation_required");
  return { allowed: reasons.length===0, session:s, agents:p.agents, executionMode:s==="ASIA"?"paper":(x.strategyApproval==="live_approved"?"live":"paper"), reasons, policy:p.setup };
}
function parseJson(r) { return r.json().catch(()=>({})); }
async function fetchJson(url, init={}) {
  const controller = new AbortController(), timer = setTimeout(()=>controller.abort(), 9000);
  try { const r=await fetch(url,{...init,signal:controller.signal,headers:{accept:"application/json",...(init.headers||{})}}); if(!r.ok) throw new Error("provider_http_"+r.status); return await parseJson(r); }
  finally { clearTimeout(timer); }
}
function iso(d) { return d.toISOString().slice(0,10); }
export async function economicEvents(env, now=new Date()) {
  const key=env.TRADING_ECONOMICS_API_KEY;
  if(!key) return { provider:"trading_economics", status:"not_configured", events:[], freshness:"unknown" };
  const from=iso(now), to=iso(new Date(now.getTime()+2*86400000));
  try {
    const data=await fetchJson("https://api.tradingeconomics.com/calendar?"+new URLSearchParams({c:key,d1:from,d2:to,importance:"2,3"}));
    const events=(Array.isArray(data)?data:[]).map(e=>({ id:String(e.CalendarId||e.id||""), title:e.Event||e.event||"Economic event", country:e.Country||e.country||"", currency:e.Currency||e.currency||"", importance:num(e.Importance||e.importance), time:e.Date||e.date||null, actual:e.Actual??null, forecast:e.Forecast??null, previous:e.Previous??null, source:"trading_economics" }));
    return {provider:"trading_economics",status:"ok",events,fetchedAt:new Date().toISOString(),freshness:"current"};
  } catch(e) { return {provider:"trading_economics",status:"error",events:[],error:String(e.message||e),freshness:"unknown"}; }
}
export async function correlatedMarkets(env) {
  const symbols=(env.CORRELATED_SYMBOLS||"XAU/USD,EUR/USD,USD/JPY,GBP/USD,AUD/USD,XAG/USD").split(",").map(s=>s.trim()).filter(Boolean);
  const out=[];
  if(env.TWELVE_DATA_API_KEY) {
    for(const symbol of symbols) {
      try {
        const q=await fetchJson("https://api.twelvedata.com/quote?"+new URLSearchParams({symbol,apikey:env.TWELVE_DATA_API_KEY}));
        if(!q.status && (q.close||q.price)) out.push({symbol,price:num(q.close||q.price),timestamp:q.datetime||new Date().toISOString(),source:"twelve_data",status:"ok"});
        else out.push({symbol,source:"twelve_data",status:"unavailable"});
      } catch(e) { out.push({symbol,source:"twelve_data",status:"error",error:String(e.message||e)}); }
    }
  }
  const fredKey=env.FRED_API_KEY;
  if(fredKey) for(const [id,label] of [["DGS2","US_2Y"],["DGS10","US_10Y"],["DFII10","US_10Y_REAL"],["T10YIE","US_10Y_BREAKEVEN"]]) {
    try {
      const j=await fetchJson("https://api.stlouisfed.org/fred/series/observations?"+new URLSearchParams({series_id:id,api_key:fredKey,file_type:"json",sort_order:"desc",limit:"1"}));
      const o=j.observations?.[0]; out.push({symbol:label,series:id,value:o&&o.value!=="."?num(o.value):null,timestamp:o?.date||null,source:"fred",status:o&&o.value!=="."?"ok":"unavailable"});
    } catch(e) { out.push({symbol:label,series:id,source:"fred",status:"error",error:String(e.message||e)}); }
  }
  if(env.CBOE_VIX_URL) {
    try { const v=await fetchJson(env.CBOE_VIX_URL,env.CBOE_VIX_BEARER_TOKEN?{headers:{authorization:"Bearer "+env.CBOE_VIX_BEARER_TOKEN}}:{}); out.push({symbol:"VIX",value:num(v.value??v.last??v.price,NaN),timestamp:v.timestamp||new Date().toISOString(),source:"cboe",status:"ok"}); }
    catch(e) { out.push({symbol:"VIX",source:"cboe",status:"error",error:String(e.message||e)}); }
  }
  return { instruments:out, configuredProviders:{twelveData:Boolean(env.TWELVE_DATA_API_KEY),fred:Boolean(fredKey),cboe:Boolean(env.CBOE_VIX_URL)}, fetchedAt:new Date().toISOString(), note:"Spot quotes and macro series are context feeds, not synchronized tick-level order flow. Compute rolling correlations from timestamp-aligned returns; never infer neutral from missing data." };
}
export async function marketIntelligence(env, now=new Date()) {
  const [events,markets]=await Promise.all([economicEvents(env,now),correlatedMarkets(env)]);
  const blocked=events.status==="ok" && events.events.some(e=>e.importance>=3 && e.time && Math.abs(new Date(e.time).getTime()-now.getTime())<=num(env.EVENT_BLOCK_MINUTES,30)*60000);
  return {ok:true,asOf:now.toISOString(),economicEvents:events,correlatedMarkets:markets,highImpactEventBlocked:Boolean(blocked),dataQuality:{events:events.status,marketInstruments:markets.instruments.filter(x=>x.status==="ok").length,totalInstruments:markets.instruments.length}};
}
