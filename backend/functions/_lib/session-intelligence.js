// Session-scoped trading policy, external intelligence adapters and normalized market context.
export const DAY_TRADER_SYMBOLS = Object.freeze(["BTCUSDT","SOLUSDT","SOPHUSDT","XRPUSDT","XAUTUSDT"]);
export function isDayTraderSymbol(symbol) { return DAY_TRADER_SYMBOLS.includes(String(symbol || "").toUpperCase()); }
const AGENTS = {
  NEW_YORK: ["bot_vega","bot_cipher","bot_nyx","bot_pulse","agent_atlas","agent_kestrel"],
  LONDON: ["day_atlas","day_vega","bot_vega","bot_cipher","agent_lyra","agent_kestrel"],
  // Sydney and Asia remain market-observation windows; they are not execution sessions.
};
export const SESSION_POLICIES = {
  NEW_YORK: { agents: AGENTS.NEW_YORK, mode: "live_eligible_if_strategy_approved", setup: "15m_structure_sweep_displacement_fvg", requirements: ["15m directional bias","liquidity sweep and reclaim","displacement and FVG","CVD and tape-aggression confirmation","spread/slippage/risk pass"], maxSpreadBps: 12, maxSlippageBps: 8, minConfirmations: 4, allowTrend: true, allowReversal: true },
  LONDON: { agents: AGENTS.LONDON, mode: "live_eligible_if_strategy_approved", setup: "sweep_displacement_retest", requirements: ["liquidity sweep","strong displacement","retest confirmation","separate trend-continuation/reversal label","CVD/tape-aggression diagnostics"], maxSpreadBps: 12, maxSlippageBps: 8, minConfirmations: 4, requireRetest: true, allowTrend: true, allowReversal: true },
 };
export const CRITIC_WEIGHTS = { outOfSampleProfitability:25, profitFactorExpectancy:20, drawdownRiskStability:15, doubledCostRobustness:15, regimeRobustness:10, sampleSufficiency:10, executionReliability:5 };
const finite = (v) => v !== null && v !== undefined && v !== "" && Number.isFinite(Number(v));
const num = (v, d=0) => finite(v) ? Number(v) : d;
function localMinutes(date, timeZone) {
  const parts=new Intl.DateTimeFormat("en-US",{timeZone,hour:"2-digit",minute:"2-digit",hourCycle:"h23"}).formatToParts(date);
  const hour=Number(parts.find(p=>p.type==="hour")?.value), minute=Number(parts.find(p=>p.type==="minute")?.value);
  return Number.isFinite(hour)&&Number.isFinite(minute)?hour*60+minute:null;
}
function activeWindow(date, timeZone, startHour, endHour) {
  const minutes=localMinutes(date,timeZone);
  return minutes!==null && minutes>=startHour*60 && minutes<endHour*60;
}
/** Server-authoritative session resolution; priority mirrors Android SessionRuntime. */
export function currentTradingSession(now=new Date()) {
  if(activeWindow(now,"America/New_York",8,17)) return "NEW_YORK";
  if(activeWindow(now,"Europe/London",8,17)) return "LONDON";
  // Sydney and Asia are observation-only. Never resolve them as executable sessions.
  return null;
}
export function sessionPolicy(session) { return SESSION_POLICIES[String(session||"").toUpperCase()] || null; }
// Six evidence families. Individual indicators are evidence details, never independent votes.
export const EVIDENCE_FAMILIES = ["market_structure","liquidity_behaviour","momentum_volume","order_flow","execution_conditions","risk_market_regime"];
const DIRECTIONAL_FAMILIES = ["market_structure","liquidity_behaviour","momentum_volume","order_flow"];
const FAMILY_MINIMUMS = { NEW_YORK: 4, LONDON: 3 };
export function evaluateEvidenceFamilies(input={}, direction="short", session="NEW_YORK") {
  const normalized = {}, accepted = [], rejected = [], globalGroups = new Set();
  for (const family of EVIDENCE_FAMILIES) {
    const entry=input[family];
    if (!entry || entry.confirmed!==true) { normalized[family]={confirmed:false,signals:[]}; continue; }
    const independent=[];
    for (const signal of (Array.isArray(entry.signals)?entry.signals:[])) {
      if (!signal || signal.confirmed===false) continue;
      const group=String(signal.correlationGroup||"");
      if (!group) { rejected.push({family,signal:signal.name||"unknown",reason:"missing_correlation_group"}); continue; }
      if (globalGroups.has(group)) { rejected.push({family,signal:signal.name||group,reason:"correlated_duplicate"}); continue; }
      globalGroups.add(group);
      if (signal.direction && signal.direction!==direction) { rejected.push({family,signal:signal.name||group,reason:"direction_conflict"}); continue; }
      independent.push({name:String(signal.name||group),correlationGroup:group,direction:signal.direction||direction});
    }
    const ok=entry.confirmed===true && (independent.length>0 || entry.independentEvidence===true);
    normalized[family]={confirmed:ok,signals:independent};
    if(ok) accepted.push(family);
  }
  const s=String(session).toUpperCase(), directional=accepted.filter(f=>DIRECTIONAL_FAMILIES.includes(f));
  const minimum=FAMILY_MINIMUMS[s]||3;
  const required=s==="NEW_YORK"?DIRECTIONAL_FAMILIES:s==="LONDON"?["market_structure","liquidity_behaviour"]:[];
  const missingRequired=required.filter(f=>!normalized[f]?.confirmed);
  const hasMomentumOrFlow=normalized.momentum_volume?.confirmed||normalized.order_flow?.confirmed;
  const gates=["execution_conditions","risk_market_regime"],missingGates=gates.filter(f=>!normalized[f]?.confirmed),reasons=[];
  if(directional.length<minimum) reasons.push("insufficient_independent_directional_families");
  if(missingRequired.length) reasons.push("missing_required_evidence_families:"+missingRequired.join(","));
  if(!hasMomentumOrFlow) reasons.push("missing_momentum_or_orderflow_family");
  if(missingGates.length) reasons.push("missing_hard_gate_families:"+missingGates.join(","));
  return {allowed:reasons.length===0,direction,session:s,familyCount:directional.length,minimumRequired:minimum,confirmedFamilies:directional,hardGates:gates.filter(f=>normalized[f]?.confirmed),missingRequired,missingGates,reasons,normalized,rejectedSignals:rejected,voteCount:directional.length,note:"Only the four directional evidence families vote. Execution and risk/regime are mandatory pass/fail gates, not directional votes. Correlated indicators sharing a correlationGroup are deduplicated."};
}
export function evaluateSessionSetup(session, x={}) {
  const s = String(session||"").toUpperCase(), p = sessionPolicy(s);
  if (!p) return { allowed:false, session:s, reasons:["unknown_session"] };
  const reasons = [];
  const familyResult = evaluateEvidenceFamilies(x.evidenceFamilies || {}, x.direction || x.bias || "short", s);
  if (!familyResult.allowed) reasons.push(...familyResult.reasons);
  if (s === "NEW_YORK" || s === "LONDON") {
    if (x.bias && x.direction && String(x.bias).toLowerCase() !== String(x.direction).toLowerCase()) reasons.push("15m_bias_conflicts_with_entry");
  }
  if (s === "NEW_YORK") {
    if (!x.structure15m || !["long","short"].includes(x.bias)) reasons.push("15m_structure_or_bias_missing");
    if (x.bosConfirmed !== true) reasons.push("15m_break_of_structure_missing");
    if (!x.liquiditySweep || !x.reclaim) reasons.push("sweep_reclaim_not_confirmed");
    if (!x.displacement || !x.fvgConfirmed) reasons.push("displacement_fvg_not_confirmed");
    if (!x.cvdConfirmed || !x.tapeAggressionConfirmed) reasons.push("orderflow_confirmation_missing");
  } else if (s === "LONDON") {
    if (!x.liquiditySweep || !x.displacement || !x.retestConfirmed) reasons.push("sweep_displacement_retest_incomplete");
    if (!(x.cvdConfirmed && x.tapeAggressionConfirmed) && !x.independentOrderflowConfirmation) reasons.push("weak_cvd_tape_combination");
    if (!["trend_continuation","reversal"].includes(x.setupType)) reasons.push("setup_type_not_classified");
  }
  if (!finite(x.spreadBps) || num(x.spreadBps, Infinity) > p.maxSpreadBps) reasons.push("spread_filter_failed_or_missing");
  if (!finite(x.expectedSlippageBps) || num(x.expectedSlippageBps, Infinity) > p.maxSlippageBps) reasons.push("slippage_filter_failed_or_missing");
  if (x.riskApproved !== true) reasons.push("risk_gate_not_approved");
  if (x.marketDataFresh !== true) reasons.push("market_data_stale_or_missing");
  if (x.highImpactEventBlocked === true) reasons.push("high_impact_event_window");
   return { allowed: reasons.length===0, session:s, agents:p.agents, evidence:familyResult, executionMode:x.strategyApproval==="live_approved"?"live":"paper", reasons, policy:p.setup };
}
function parseJson(r) { return r.json().catch(()=>({})); }
async function fetchJson(url, init={}) {
  const controller = new AbortController(), timer = setTimeout(()=>controller.abort(), 9000);
  try { const r=await fetch(url,{...init,signal:controller.signal,headers:{accept:"application/json",...(init.headers||{})}}); if(!r.ok) throw new Error("provider_http_"+r.status); return await parseJson(r); }
  finally { clearTimeout(timer); }
}
function iso(d) { return d.toISOString().slice(0,10); }
/**
 * Twelve Data is the only configured external market-data source.
 * It does not provide a scheduled economic calendar; event risk is therefore
 * explicitly unknown rather than being represented as a clear calendar.
 */
export async function economicEvents() {
  return {provider:"twelve_data",status:"not_supported",events:[],freshness:"unavailable",
    note:"Twelve Data provides market data, not a scheduled economic-event calendar."};
}
function pearsonCorrelation(xs,ys) {
  if(xs.length!==ys.length||xs.length<8) return null;
  const mx=xs.reduce((a,b)=>a+b,0)/xs.length, my=ys.reduce((a,b)=>a+b,0)/ys.length;
  let numerator=0, dx=0, dy=0;
  for(let i=0;i<xs.length;i++){const x=xs[i]-mx,y=ys[i]-my;numerator+=x*y;dx+=x*x;dy+=y*y;}
  const denominator=Math.sqrt(dx*dy);
  return denominator>0?numerator/denominator:null;
}
function dailyRows(payload) {
  const rows=Array.isArray(payload?.values)?payload.values:[];
  return rows.map(row=>({date:String(row.datetime||row.date||"").slice(0,10),close:Number(row.close)}))
    .filter(row=>/^\\d{4}-\\d{2}-\\d{2}$/.test(row.date)&&Number.isFinite(row.close)&&row.close>0)
    .sort((a,b)=>a.date.localeCompare(b.date));
}
function returnMap(rows) {
  const out=new Map();
  for(let i=1;i<rows.length;i++) out.set(rows[i].date,rows[i].close/rows[i-1].close-1);
  return out;
}
export async function correlatedMarkets(env) {
  const defaultSymbols="XAU/USD,EUR/USD,USD/JPY,GBP/USD,XAG/USD,BTC/USD,ETH/USD,SOL/USD,XRP/USD,XAUT/USD,SOPH/USD";
  const symbols=[...new Set(String(env.CORRELATED_SYMBOLS||defaultSymbols).split(",").map(s=>s.trim()).filter(Boolean))].slice(0,16);
  if(!env.TWELVE_DATA_API_KEY) return {
    instruments:symbols.map(symbol=>({symbol,source:"twelve_data",status:"not_configured"})),
    configuredProviders:{twelveData:false},fetchedAt:new Date().toISOString(),
    note:"Twelve Data API key is unavailable; Oracle and Meridian must abstain rather than infer missing context."
  };
  const results=await Promise.all(symbols.map(async symbol=>{
    try {
      const payload=await fetchJson("https://api.twelvedata.com/time_series?"+new URLSearchParams({
        symbol,interval:"1day",outputsize:"35",timezone:"UTC",apikey:env.TWELVE_DATA_API_KEY
      }));
      if(payload?.status==="error"||!Array.isArray(payload?.values)) throw new Error(payload?.message||"invalid_twelve_data_time_series");
      const rows=dailyRows(payload), latest=rows.at(-1), previous=rows.at(-2);
      if(!latest) return {symbol,source:"twelve_data",status:"unavailable"};
      const ageDays=(Date.now()-Date.parse(latest.date+"T00:00:00Z"))/86400000;
      if(ageDays>4) return {symbol,source:"twelve_data",status:"stale",timestamp:latest.date};
      return {symbol,price:latest.close,changePercent:previous?(latest.close/previous.close-1)*100:null,
        timestamp:latest.date,source:"twelve_data",status:"ok",observations:rows.length,_returns:returnMap(rows)};
    } catch(e) { return {symbol,source:"twelve_data",status:"error",error:String(e.message||e)}; }
  }));
  const histories=new Map(results.filter(x=>x._returns).map(x=>[x.symbol,x._returns]));
  const gold=histories.get("XAU/USD"), btc=histories.get("BTC/USD");
  const instruments=results.map(({_returns,...item})=>{
    if(!_returns) return item;
    const enrich=(reference)=>{
      if(!reference) return {correlation:null,observations:0};
      const dates=[...reference.keys()].filter(date=>_returns.has(date)).sort().slice(-20);
      return {correlation:pearsonCorrelation(dates.map(date=>reference.get(date)),dates.map(date=>_returns.get(date))),observations:dates.length};
    };
    const g=enrich(gold), b=enrich(btc);
    return {...item,correlationToGold:item.symbol==="XAU/USD"?1:g.correlation,correlationGoldObservations:g.observations,
      correlationToBtc:item.symbol==="BTC/USD"?1:b.correlation,correlationBtcObservations:b.observations};
  });
  const available=new Set(instruments.filter(x=>x.status==="ok").map(x=>x.symbol));
  const coreCount=["XAU/USD","EUR/USD","USD/JPY","BTC/USD"].filter(x=>available.has(x)).length;
  const riskSymbols=["BTC/USD","ETH/USD","SOL/USD","XRP/USD"];
  const riskChanges=riskSymbols.map(symbol=>instruments.find(x=>x.symbol===symbol)?.changePercent).filter(Number.isFinite);
  const oracleMarketContext={
    provider:"twelve_data",status:coreCount>=2?"ok":"degraded",
    availableSymbols:[...available],coreProxyCount:coreCount,
    riskAssetBreadthUp:riskChanges.length?riskChanges.filter(x=>x>0).length/riskChanges.length:null,
    riskAssetAverageChangePct:riskChanges.length?riskChanges.reduce((a,b)=>a+b,0)/riskChanges.length:null,
    goldChangePercent:instruments.find(x=>x.symbol==="XAU/USD")?.changePercent??null,
    fxProxiesAvailable:["EUR/USD","USD/JPY","GBP/USD"].filter(x=>available.has(x)).length,
    fetchedAt:new Date().toISOString()
  };
  return {instruments,configuredProviders:{twelveData:true},fetchedAt:new Date().toISOString(),oracleMarketContext,
    note:"Twelve Data daily bars provide timestamp-aligned returns and rolling Pearson correlations to XAU/USD and BTC/USD when at least eight matched observations exist. This is market-derived context, not a scheduled economic calendar or tick-level order flow."};
}
// Worker-isolate cache prevents every candidate/agent cycle from consuming a fresh
// economic-calendar and multi-symbol quote request. Secrets are used only as an
// in-memory cache discriminator and are never returned or logged.
const intelligenceCache = new Map();
const INTELLIGENCE_CACHE_TTL_MS = 15 * 60_000;
export async function marketIntelligence(env, now=new Date()) {
  const cacheKey=JSON.stringify([env.TWELVE_DATA_API_KEY||"",env.CORRELATED_SYMBOLS||""]);
  const cached=intelligenceCache.get(cacheKey);
  if(cached&&Date.now()-cached.cachedAt<INTELLIGENCE_CACHE_TTL_MS)
    return {...cached.value,asOf:now.toISOString(),highImpactEventBlocked:false,cached:true};
  const [events,markets]=await Promise.all([economicEvents(env,now),correlatedMarkets(env)]);
  const oracleMarketContext=markets.oracleMarketContext||{
    provider:"twelve_data",status:env.TWELVE_DATA_API_KEY?"unavailable":"not_configured",
    availableSymbols:markets.instruments.filter(x=>x.status==="ok").map(x=>x.symbol),fetchedAt:markets.fetchedAt
  };
  const value={ok:true,asOf:now.toISOString(),economicEvents:events,correlatedMarkets:markets,oracleMarketContext,
    highImpactEventBlocked:false,
    dataQuality:{events:"not_supported_by_provider",oracleMarket:oracleMarketContext.status,
      marketInstruments:markets.instruments.filter(x=>x.status==="ok").length,totalInstruments:markets.instruments.length}};
  if(intelligenceCache.size>=100) intelligenceCache.delete(intelligenceCache.keys().next().value);
  intelligenceCache.set(cacheKey,{cachedAt:Date.now(),value});
  return {...value,cached:false};
}
