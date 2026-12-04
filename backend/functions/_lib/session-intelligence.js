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
  const teKey=env.TRADING_ECONOMICS_API_KEY;
  const finnhubKey=env.FINNHUB_API_KEY;
  if(!teKey && !finnhubKey) return {provider:"economic_calendar",status:"not_configured",events:[],freshness:"unknown"};
  const from=iso(now), to=iso(new Date(now.getTime()+2*86400000));
  let primaryError=null;
  if(teKey) {
    try {
      const data=await fetchJson("https://api.tradingeconomics.com/calendar?"+new URLSearchParams({c:teKey,d1:from,d2:to,importance:"2,3"}));
      if(!Array.isArray(data)) throw new Error(data?.message||data?.error||"invalid_trading_economics_calendar_payload");
      const events=data.map(e=>({
        id:String(e.CalendarId||e.id||""),
        title:e.Event||e.event||"Economic event",
        country:e.Country||e.country||"",
        currency:e.Currency||e.currency||"",
        importance:num(e.Importance??e.importance),
        time:e.Date||e.date||null,
        actual:e.Actual??e.actual??null,
        forecast:e.Forecast??e.forecast??null,
        previous:e.Previous??e.previous??null,
        source:"trading_economics"
      }));
      return {provider:"trading_economics",status:"ok",events,fetchedAt:new Date().toISOString(),freshness:"current"};
    } catch(e) { primaryError=String(e.message||e); }
  }
  if(finnhubKey) {
    try {
      const data=await fetchJson("https://finnhub.io/api/v1/calendar/economic?"+new URLSearchParams({from,to,token:finnhubKey}));
      if(!Array.isArray(data.economicCalendar)) throw new Error(data.error||"invalid_finnhub_economic_calendar_payload");
      const events=data.economicCalendar.map(e=>({
        id:String(e.id||String(e.country||"")+":"+String(e.event||"")+":"+String(e.time||"")),
        title:e.event||"Economic event",
        country:e.country||"",
        currency:e.country==="US"?"USD":"",
        importance:String(e.impact||"").toLowerCase()==="high"?3:String(e.impact||"").toLowerCase()==="medium"?2:1,
        time:e.time||null, actual:e.actual??null, forecast:e.estimate??null, previous:e.prev??null,
        source:"finnhub"
      }));
      return {provider:"finnhub",status:"ok",events,fetchedAt:new Date().toISOString(),freshness:"current",...(primaryError?{fallbackFrom:"trading_economics",primaryError}: {})};
    } catch(e) {
      return {provider:teKey?"trading_economics+finnhub":"finnhub",status:"error",events:[],error:String(e.message||e),...(primaryError?{primaryError}:{}),freshness:"unknown"};
    }
  }
  return {provider:"trading_economics",status:"error",events:[],error:primaryError||"provider_unavailable",freshness:"unknown"};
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
    .filter(row=>/^\d{4}-\d{2}-\d{2}$/.test(row.date)&&Number.isFinite(row.close)&&row.close>0)
    .sort((a,b)=>a.date.localeCompare(b.date));
}
export async function correlatedMarkets(env) {
  const symbols=(env.CORRELATED_SYMBOLS||"XAU/USD,EUR/USD,USD/JPY,GBP/USD,AUD/USD,XAG/USD").split(",").map(s=>s.trim()).filter(Boolean);
  const out=[];
  if(env.TWELVE_DATA_API_KEY) {
    const histories=new Map();
    for(const symbol of symbols) {
      try {
        const payload=await fetchJson("https://api.twelvedata.com/time_series?"+new URLSearchParams({symbol,interval:"1day",outputsize:"35",timezone:"UTC",apikey:env.TWELVE_DATA_API_KEY}));
        if(payload?.status==="error"||!Array.isArray(payload?.values)) throw new Error(payload?.message||"invalid_twelve_data_time_series");
        const rows=dailyRows(payload), latest=rows.at(-1), previous=rows.at(-2);
        if(!latest) { out.push({symbol,source:"twelve_data",status:"unavailable"}); continue; }
        const ageDays=(Date.now()-Date.parse(latest.date+"T00:00:00Z"))/86400000;
        if(ageDays>4) { out.push({symbol,source:"twelve_data",status:"stale",timestamp:latest.date}); continue; }
        histories.set(symbol,new Map(rows.slice(1).map((row,i)=>[row.date,(row.close/rows[i].close)-1])));
        out.push({symbol,price:latest.close,changePercent:previous?(latest.close/previous.close-1)*100:null,timestamp:latest.date,source:"twelve_data",status:"ok",observations:rows.length});
      } catch(e) { out.push({symbol,source:"twelve_data",status:"error",error:String(e.message||e)}); }
    }
    const gold=histories.get("XAU/USD");
    if(gold) for(const item of out) {
      const other=histories.get(item.symbol);
      if(!other||item.status!=="ok") continue;
      const dates=[...gold.keys()].filter(date=>other.has(date)).sort().slice(-20);
      item.correlationToGold=item.symbol==="XAU/USD"?1:pearsonCorrelation(dates.map(date=>gold.get(date)),dates.map(date=>other.get(date)));
      item.correlationObservations=dates.length;
    }
  }
  const fredKey=env.FRED_API_KEY;
  if(!env.TWELVE_DATA_API_KEY && env.FINNHUB_API_KEY) {
    const nowSeconds=Math.floor(Date.now()/1000), from=nowSeconds-5*86400;
    for(const [providerSymbol,label] of [["OANDA:EUR_USD","EUR/USD"],["OANDA:USD_JPY","USD/JPY"],["OANDA:GBP_USD","GBP/USD"],["OANDA:AUD_USD","AUD/USD"]]) {
      try {
        const q=await fetchJson("https://finnhub.io/api/v1/forex/candle?"+new URLSearchParams({symbol:providerSymbol,resolution:"D",from:String(from),to:String(nowSeconds),token:env.FINNHUB_API_KEY}));
        const closes=Array.isArray(q.c)?q.c:[], times=Array.isArray(q.t)?q.t:[];
        const latestMs=times.at(-1)?Number(times.at(-1))*1000:0, fresh=latestMs>0&&Date.now()-latestMs<=3*86400000;
        if(q.s==="ok"&&fresh&&closes.length>=2&&Number.isFinite(Number(closes.at(-1)))&&Number(closes.at(-2))>0)
          out.push({symbol:label,price:Number(closes.at(-1)),changePercent:(Number(closes.at(-1))/Number(closes.at(-2))-1)*100,timestamp:new Date(latestMs).toISOString(),source:"finnhub",status:"ok"});
        else out.push({symbol:label,source:"finnhub",status:fresh?"unavailable":"stale"});
      } catch(e) { out.push({symbol:label,source:"finnhub",status:"error",error:String(e.message||e)}); }
    }
  }
  if(fredKey) for(const [id,label] of [["DGS2","US_2Y"],["DGS10","US_10Y"],["DFII10","US_10Y_REAL"],["T10YIE","US_10Y_BREAKEVEN"]]) {
    try {
      const j=await fetchJson("https://api.stlouisfed.org/fred/series/observations?"+new URLSearchParams({series_id:id,api_key:fredKey,file_type:"json",sort_order:"desc",limit:"1"}));
      const o=j.observations?.[0], ageDays=o?.date?(Date.now()-Date.parse(o.date+"T00:00:00Z"))/86400000:Infinity, fresh=ageDays<=4;
      out.push({symbol:label,series:id,value:o&&o.value!=="."&&fresh?num(o.value):null,timestamp:o?.date||null,source:"fred",status:o&&o.value!=="."?(fresh?"ok":"stale"):"unavailable"});
    } catch(e) { out.push({symbol:label,series:id,source:"fred",status:"error",error:String(e.message||e)}); }
  }
  if(env.CBOE_VIX_URL) {
    try { const v=await fetchJson(env.CBOE_VIX_URL,env.CBOE_VIX_BEARER_TOKEN?{headers:{authorization:"Bearer "+env.CBOE_VIX_BEARER_TOKEN}}:{}); out.push({symbol:"VIX",value:num(v.value??v.last??v.price,NaN),timestamp:v.timestamp||new Date().toISOString(),source:"cboe",status:"ok"}); }
    catch(e) { out.push({symbol:"VIX",source:"cboe",status:"error",error:String(e.message||e)}); }
  }
  return {instruments:out,configuredProviders:{tradingEconomics:Boolean(env.TRADING_ECONOMICS_API_KEY),twelveData:Boolean(env.TWELVE_DATA_API_KEY),finnhub:Boolean(env.FINNHUB_API_KEY),fred:Boolean(fredKey),cboe:Boolean(env.CBOE_VIX_URL)},fetchedAt:new Date().toISOString(),note:"Twelve Data daily bars provide timestamp-aligned returns and rolling Pearson correlations to XAU/USD when at least eight matched observations exist. These are macro/cross-asset context, not tick-level order flow; missing data is never treated as neutral."};
}
// Worker-isolate cache prevents every candidate/agent cycle from consuming a fresh
// economic-calendar and multi-symbol quote request. Secrets are used only as an
// in-memory cache discriminator and are never returned or logged.
const intelligenceCache = new Map();
const INTELLIGENCE_CACHE_TTL_MS = 5 * 60_000;
export async function marketIntelligence(env, now=new Date()) {
  const cacheKey = JSON.stringify([
    env.TRADING_ECONOMICS_API_KEY || "", env.FINNHUB_API_KEY || "",
    env.TWELVE_DATA_API_KEY || "", env.FRED_API_KEY || "",
    env.CBOE_VIX_URL || "", env.CORRELATED_SYMBOLS || "",
    num(env.EVENT_BLOCK_MINUTES,30), iso(now).slice(0,13)
  ]);
  const cached = intelligenceCache.get(cacheKey);
  if (cached && Date.now()-cached.cachedAt < INTELLIGENCE_CACHE_TTL_MS) {
    const events=cached.value.economicEvents;
    const blocked=events.status==="ok" && events.events.some(e=>e.importance>=3 && e.time && Math.abs(new Date(e.time).getTime()-now.getTime())<=num(env.EVENT_BLOCK_MINUTES,30)*60000);
    return {...cached.value,asOf:now.toISOString(),highImpactEventBlocked:Boolean(blocked),cached:true};
  }
  const [events,markets]=await Promise.all([economicEvents(env,now),correlatedMarkets(env)]);
  const blocked=events.status==="ok" && events.events.some(e=>e.importance>=3 && e.time && Math.abs(new Date(e.time).getTime()-now.getTime())<=num(env.EVENT_BLOCK_MINUTES,30)*60000);
  const value={ok:true,asOf:now.toISOString(),economicEvents:events,correlatedMarkets:markets,highImpactEventBlocked:Boolean(blocked),dataQuality:{events:events.status,marketInstruments:markets.instruments.filter(x=>x.status==="ok").length,totalInstruments:markets.instruments.length}};
  if (intelligenceCache.size >= 100) intelligenceCache.delete(intelligenceCache.keys().next().value);
  intelligenceCache.set(cacheKey,{cachedAt:Date.now(),value});
  return {...value,cached:false};
}
