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
  if(activeWindow(now,"Asia/Tokyo",9,17)) return "ASIA";
  return null;
}
export function sessionPolicy(session) { return SESSION_POLICIES[String(session||"").toUpperCase()] || null; }
// Six evidence families. Individual indicators are evidence details, never independent votes.
export const EVIDENCE_FAMILIES = ["market_structure","liquidity_behaviour","momentum_volume","order_flow","execution_conditions","risk_market_regime"];
const DIRECTIONAL_FAMILIES = ["market_structure","liquidity_behaviour","momentum_volume","order_flow"];
const FAMILY_MINIMUMS = { NEW_YORK: 4, LONDON: 3, ASIA: 2 };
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
  const required=s==="NEW_YORK"?DIRECTIONAL_FAMILIES:s==="LONDON"?["market_structure","liquidity_behaviour"]:["liquidity_behaviour"];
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
  return { allowed: reasons.length===0, session:s, agents:p.agents, evidence:familyResult, executionMode:s==="ASIA"?"paper":(x.strategyApproval==="live_approved"?"live":"paper"), reasons, policy:p.setup };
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
  const finnhubKey=env.FINNHUB_API_KEY;
  if(!key && !finnhubKey) return { provider:"economic_calendar", status:"not_configured", events:[], freshness:"unknown" };
  const from=iso(now), to=iso(new Date(now.getTime()+2*86400000));
  try {
    if(key) {
      const data=await fetchJson("https://api.tradingeconomics.com/calendar?"+new URLSearchParams({c:key,d1:from,d2:to,importance:"2,3"}));
      const events=(Array.isArray(data)?data:[]).map(e=>({ id:String(e.CalendarId||e.id||""), title:e.Event||e.event||"Economic event", country:e.Country||e.country||"", currency:e.Currency||e.currency||"", importance:num(e.Importance||e.importance), time:e.Date||e.date||null, actual:e.Actual??null, forecast:e.Forecast??null, previous:e.Previous??null, source:"trading_economics" }));
      return {provider:"trading_economics",status:"ok",events,fetchedAt:new Date().toISOString(),freshness:"current"};
    }
    const data=await fetchJson("https://finnhub.io/api/v1/calendar/economic?"+new URLSearchParams({from,to,token:finnhubKey}));
    if(!Array.isArray(data.economicCalendar)) throw new Error(data.error||"invalid_economic_calendar_payload");
    const rows=data.economicCalendar;
    const events=rows.map(e=>({
      id:String(e.id||String(e.country||"")+":"+String(e.event||"")+":"+String(e.time||"")),
      title:e.event||"Economic event",
      country:e.country||"",
      currency:e.country==="US"?"USD":"",
      importance:String(e.impact||"").toLowerCase()==="high"?3:String(e.impact||"").toLowerCase()==="medium"?2:1,
      time:e.time||null, actual:e.actual??null, forecast:e.estimate??null, previous:e.prev??null,
      source:"finnhub"
    }));
    return {provider:"finnhub",status:"ok",events,fetchedAt:new Date().toISOString(),freshness:"current"};
  } catch(e) { return {provider:key?"trading_economics":"finnhub",status:"error",events:[],error:String(e.message||e),freshness:"unknown"}; }
}
export async function correlatedMarkets(env) {
  const symbols=(env.CORRELATED_SYMBOLS||"XAU/USD,EUR/USD,USD/JPY,GBP/USD,AUD/USD,XAG/USD").split(",").map(s=>s.trim()).filter(Boolean);
  const out=[];
  if(env.TWELVE_DATA_API_KEY) {
    for(const symbol of symbols) {
      try {
        const q=await fetchJson("https://api.twelvedata.com/quote?"+new URLSearchParams({symbol,apikey:env.TWELVE_DATA_API_KEY}));
        if(!q.status && (q.close||q.price)) out.push({symbol,price:num(q.close||q.price),changePercent:num(q.percent_change,NaN),timestamp:q.datetime||new Date().toISOString(),source:"twelve_data",status:"ok"});
        else out.push({symbol,source:"twelve_data",status:"unavailable"});
      } catch(e) { out.push({symbol,source:"twelve_data",status:"error",error:String(e.message||e)}); }
    }
  }
  const fredKey=env.FRED_API_KEY;
  if(!env.TWELVE_DATA_API_KEY && env.FINNHUB_API_KEY) {
    const nowSeconds=Math.floor(Date.now()/1000), from=nowSeconds-5*86400;
    for(const [providerSymbol,label] of [["OANDA:EUR_USD","EUR/USD"],["OANDA:USD_JPY","USD/JPY"],["OANDA:GBP_USD","GBP/USD"],["OANDA:AUD_USD","AUD/USD"]]) {
      try {
        const q=await fetchJson("https://finnhub.io/api/v1/forex/candle?"+new URLSearchParams({symbol:providerSymbol,resolution:"D",from:String(from),to:String(nowSeconds),token:env.FINNHUB_API_KEY}));
        const closes=Array.isArray(q.c)?q.c:[];
        const times=Array.isArray(q.t)?q.t:[];
        const latestMs=times.at(-1)?Number(times.at(-1))*1000:0;
        const fresh=latestMs>0 && Date.now()-latestMs<=3*86400000;
        if(q.s==="ok" && fresh && closes.length>=2 && Number.isFinite(Number(closes.at(-1))) && Number(closes.at(-2))>0) {
          out.push({symbol:label,price:Number(closes.at(-1)),changePercent:(Number(closes.at(-1))/Number(closes.at(-2))-1)*100,timestamp:new Date(latestMs).toISOString(),source:"finnhub",status:"ok"});
        } else out.push({symbol:label,source:"finnhub",status:fresh?"unavailable":"stale"});
      } catch(e) { out.push({symbol:label,source:"finnhub",status:"error",error:String(e.message||e)}); }
    }
  }
  if(fredKey) for(const [id,label] of [["DGS2","US_2Y"],["DGS10","US_10Y"],["DFII10","US_10Y_REAL"],["T10YIE","US_10Y_BREAKEVEN"]]) {
    try {
      const j=await fetchJson("https://api.stlouisfed.org/fred/series/observations?"+new URLSearchParams({series_id:id,api_key:fredKey,file_type:"json",sort_order:"desc",limit:"1"}));
      const o=j.observations?.[0]; const ageDays=o?.date?(Date.now()-Date.parse(o.date+"T00:00:00Z"))/86400000:Infinity; const fresh=ageDays<=4;
      out.push({symbol:label,series:id,value:o&&o.value!=="."&&fresh?num(o.value):null,timestamp:o?.date||null,source:"fred",status:o&&o.value!=="."?(fresh?"ok":"stale"):"unavailable"});
    } catch(e) { out.push({symbol:label,series:id,source:"fred",status:"error",error:String(e.message||e)}); }
  }
  if(env.CBOE_VIX_URL) {
    try { const v=await fetchJson(env.CBOE_VIX_URL,env.CBOE_VIX_BEARER_TOKEN?{headers:{authorization:"Bearer "+env.CBOE_VIX_BEARER_TOKEN}}:{}); out.push({symbol:"VIX",value:num(v.value??v.last??v.price,NaN),timestamp:v.timestamp||new Date().toISOString(),source:"cboe",status:"ok"}); }
    catch(e) { out.push({symbol:"VIX",source:"cboe",status:"error",error:String(e.message||e)}); }
  }
  return { instruments:out, configuredProviders:{twelveData:Boolean(env.TWELVE_DATA_API_KEY),finnhub:Boolean(env.FINNHUB_API_KEY),fred:Boolean(fredKey),cboe:Boolean(env.CBOE_VIX_URL)}, fetchedAt:new Date().toISOString(), note:"Spot quotes and macro series are context feeds, not synchronized tick-level order flow. Compute rolling correlations from timestamp-aligned returns; never infer neutral from missing data." };
}
export async function marketIntelligence(env, now=new Date()) {
  const [events,markets]=await Promise.all([economicEvents(env,now),correlatedMarkets(env)]);
  const blocked=events.status==="ok" && events.events.some(e=>e.importance>=3 && e.time && Math.abs(new Date(e.time).getTime()-now.getTime())<=num(env.EVENT_BLOCK_MINUTES,30)*60000);
  return {ok:true,asOf:now.toISOString(),economicEvents:events,correlatedMarkets:markets,highImpactEventBlocked:Boolean(blocked),dataQuality:{events:events.status,marketInstruments:markets.instruments.filter(x=>x.status==="ok").length,totalInstruments:markets.instruments.length}};
}
