// Session-scoped trading policy, external intelligence adapters and normalized market context.
import { fxClosureAt } from "./fx-market-hours.js";
import { TRADING_SYMBOLS, CONTEXT_SYMBOLS, toMarketSymbol } from "./trading-universe.js";
import { fetchEventIntelligence } from "./event-intelligence.js";
import { classifyFailure, providerBlock, blockProvider, noteRequest, takeBudget, redact } from "./fx-provider-policy.js";
// Bots and agents trade currency pairs only (see trading-universe.js).
export const DAY_TRADER_SYMBOLS = TRADING_SYMBOLS;
export function isDayTraderSymbol(symbol) { return DAY_TRADER_SYMBOLS.includes(String(symbol || "").toUpperCase()); }
const AGENTS = {
  NEW_YORK: ["bot_vega","bot_cipher","bot_nyx","bot_pulse","agent_atlas","agent_kestrel"],
  LONDON: ["day_atlas","day_vega","bot_vega","bot_cipher","agent_lyra","agent_kestrel"],
  ASIA: ["bot_shade","bot_wraith","bot_nyx","day_sage"],
};
export const SESSION_POLICIES = {
  NEW_YORK: { agents: AGENTS.NEW_YORK, mode: "live_eligible_if_strategy_approved", setup: "15m_structure_sweep_displacement_fvg", requirements: ["15m directional bias","liquidity sweep and reclaim","displacement and FVG","CVD and tape-aggression confirmation","spread/slippage/risk pass"], maxSpreadBps: 12, maxSlippageBps: 8, minConfirmations: 4, allowTrend: true, allowReversal: true },
  LONDON: { agents: AGENTS.LONDON, mode: "live_eligible_if_strategy_approved", setup: "sweep_displacement_retest", requirements: ["liquidity sweep","strong displacement","retest confirmation","separate trend-continuation/reversal label","CVD/tape-aggression diagnostics"], maxSpreadBps: 12, maxSlippageBps: 8, minConfirmations: 4, requireRetest: true, allowTrend: true, allowReversal: true },
  // Sydney and Tokyo hours. Thinner liquidity, so the spread and slippage limits are tighter.
  ASIA: { agents: AGENTS.ASIA, mode: "live_eligible_if_strategy_approved", setup: "sweep_displacement_retest", requirements: ["liquidity sweep","strong displacement","retest confirmation","CVD/tape-aggression diagnostics"], maxSpreadBps: 10, maxSlippageBps: 6, minConfirmations: 4, requireRetest: true, allowTrend: true, allowReversal: true },
};
export const CRITIC_WEIGHTS = { outOfSampleProfitability:25, profitFactorExpectancy:20, drawdownRiskStability:15, doubledCostRobustness:15, regimeRobustness:10, sampleSufficiency:10, executionReliability:5 };
const finite = (v) => v !== null && v !== undefined && v !== "" && Number.isFinite(Number(v));
const num = (v, d=0) => finite(v) ? Number(v) : d;
function localMinutes(date, timeZone) {
  const parts=new Intl.DateTimeFormat("en-US",{timeZone,hour:"2-digit",minute:"2-digit",hourCycle:"h23"}).formatToParts(date);
  const hour=Number(parts.find(p=>p.type==="hour")?.value), minute=Number(parts.find(p=>p.type==="minute")?.value);
  return Number.isFinite(hour)&&Number.isFinite(minute)?hour*60+minute:null;
}
function localWeekend(date, timeZone) {
  const day = new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short" }).format(date);
  return day === "Sat" || day === "Sun";
}
function activeWindow(date, timeZone, startHour, endHour) {
  if (localWeekend(date, timeZone)) return false;
  const minutes=localMinutes(date,timeZone);
  return minutes!==null && minutes>=startHour*60 && minutes<endHour*60;
}
/** Server-authoritative session resolution; priority mirrors Android SessionRuntime. */
export function currentTradingSession(now=new Date()) {
  if(activeWindow(now,"America/New_York",8,17)) return "NEW_YORK";
  if(activeWindow(now,"Europe/London",8,17)) return "LONDON";
  // Every other open-market hour is the Asia-Pacific (Sydney/Tokyo) session; null only while the market is closed.
  return fxClosureAt(now.getTime()) ? null : "ASIA";
}
/** Daily FX rollover (16:45-17:15 New York): spreads widen, so automated entries wait. Mirrors Android FxMarketHours. */
export function isFxRollover(now=new Date()) {
  const minutes=localMinutes(now,"America/New_York");
  return minutes!==null && minutes>=16*60+45 && minutes<17*60+15;
}
/** Whether bots and agents may enter now, and the next time they may (to the minute, UTC). */
export function fxEntryClosed(now=new Date()) {
  return isFxRollover(now) || Boolean(fxClosureAt(now.getTime()));
}
export function autoEntryWindow(now=new Date()) {
  const open=(d)=>Boolean(currentTradingSession(d)) && !fxEntryClosed(d);
  if(open(now)) return { open:true, session:currentTradingSession(now), nextOpenAt:null };
  let t=Math.floor(now.getTime()/60000+1)*60000;
  for(let i=0;i<7*24*60;i++,t+=60000) if(open(new Date(t))) return { open:false, session:null, nextOpenAt:new Date(t).toISOString() };
  return { open:false, session:null, nextOpenAt:null };
}
export function sessionPolicy(session) { return SESSION_POLICIES[String(session||"").toUpperCase()] || null; }
// Six evidence families. Individual indicators are evidence details, never independent votes.
export const EVIDENCE_FAMILIES = ["market_structure","liquidity_behaviour","momentum_volume","order_flow","execution_conditions","risk_market_regime"];
const DIRECTIONAL_FAMILIES = ["market_structure","liquidity_behaviour","momentum_volume","order_flow"];
// Evidence-family metadata supplements, but must not duplicate, the explicit session setup checks below.
// NY still requires the complete 15m structure/sweep/reclaim/displacement/FVG/CVD/tape trigger.
const FAMILY_MINIMUMS = { NEW_YORK: 3, LONDON: 3, ASIA: 3 };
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
      // Validate direction before reserving the correlation group. A conflicting signal must
      // not consume the group and suppress a later, correctly aligned signal from that family.
      const signalDirection=String(signal.direction||direction).toLowerCase();
      if (signalDirection!==String(direction).toLowerCase()) { rejected.push({family,signal:signal.name||group,reason:"direction_conflict"}); continue; }
      if (globalGroups.has(group)) { rejected.push({family,signal:signal.name||group,reason:"correlated_duplicate"}); continue; }
      globalGroups.add(group);
      independent.push({name:String(signal.name||group),correlationGroup:group,direction:signalDirection});
    }
    const ok=entry.confirmed===true && (independent.length>0 || entry.independentEvidence===true);
    normalized[family]={confirmed:ok,signals:independent};
    if(ok) accepted.push(family);
  }
  const s=String(session).toUpperCase(), directional=accepted.filter(f=>DIRECTIONAL_FAMILIES.includes(f));
  const minimum=FAMILY_MINIMUMS[s]||3;
  const required=s in FAMILY_MINIMUMS?["market_structure","liquidity_behaviour"]:[];
  const missingRequired=required.filter(f=>!normalized[f]?.confirmed);
  const hasMomentumOrFlow=normalized.momentum_volume?.confirmed||normalized.order_flow?.confirmed;
  const gates=["execution_conditions","risk_market_regime"],missingGates=gates.filter(f=>!normalized[f]?.confirmed),reasons=[];
  if(directional.length<minimum) reasons.push("insufficient_independent_directional_families");
  if(missingRequired.length) reasons.push("missing_required_evidence_families:"+missingRequired.join(","));
  if(!hasMomentumOrFlow) reasons.push("missing_momentum_or_orderflow_family");
  if(missingGates.length) reasons.push("missing_hard_gate_families:"+missingGates.join(","));
  return {allowed:reasons.length===0,direction,session:s,familyCount:directional.length,minimumRequired:minimum,confirmedFamilies:directional,hardGates:gates.filter(f=>normalized[f]?.confirmed),missingRequired,missingGates,reasons,normalized,rejectedSignals:rejected,voteCount:directional.length,note:"Three independent directional families are sufficient when market structure, liquidity, and momentum or order flow are represented. Explicit session setup confirmations and execution/risk hard gates remain mandatory. Correlated indicators sharing a correlationGroup are deduplicated."};
}
export function evaluateSessionSetup(session, x={}) {
  const s = String(session||"").toUpperCase(), p = sessionPolicy(s);
  if (!p) return { allowed:false, session:s, reasons:["unknown_session"] };
  const reasons = [];
  const familyResult = evaluateEvidenceFamilies(x.evidenceFamilies || {}, x.direction || x.bias || "short", s);
  if (!familyResult.allowed) reasons.push(...familyResult.reasons);
  const requestedDirection=String(x.direction||"").toLowerCase();
  const counterTrendReversalConfirmed = Boolean(requestedDirection && x.bias &&
    String(x.bias).toLowerCase() !== requestedDirection &&
    String(x.setupDirection || "").toLowerCase() === requestedDirection &&
    x.setupType === "reversal" && x.liquiditySweep === true && x.reclaim === true &&
    x.displacement === true && x.fvgConfirmed === true && x.bosConfirmed === true &&
    x.retestConfirmed === true && x.cvdConfirmed === true && x.tapeAggressionConfirmed === true);
  if (x.bias && requestedDirection &&
      String(x.bias).toLowerCase() !== requestedDirection && !counterTrendReversalConfirmed) {
    reasons.push("15m_bias_conflicts_with_entry");
  }
  // A timeframe is a context observation, not an extra vote. But a confirmed opposing directional
  // timeframe must never be silently relabelled to match the requested order side.
  const mtfRetest=x.setupType==="forex_mtf_break_retest";
  const directionalFields=mtfRetest?["h4Bias","h1Bias"]:["h4Bias","h1Bias","m15Bias","m5Bias"];
  for (const field of directionalFields) {
    const observed=String(x[field]||"").toLowerCase();
    if (requestedDirection && ["long","short"].includes(observed) && observed!==requestedDirection && !counterTrendReversalConfirmed) {
      reasons.push("timeframe_direction_conflict:"+field);
    }
  }
  if (mtfRetest && (String(x.h4Bias||"").toLowerCase()!==requestedDirection ||
      String(x.h1Bias||"").toLowerCase()!==requestedDirection)) {
    reasons.push("forex_mtf_h4_h1_alignment_missing");
  }
  if (mtfRetest) {
    const m5Bias=String(x.m5Bias||"").toLowerCase();
    const m5Rejection=String(x.m5RejectionDirection||"").toLowerCase()===requestedDirection &&
      x.m5Retest===true && x.m5Rejection===true;
    if (["long","short"].includes(m5Bias) && m5Bias!==requestedDirection && !m5Rejection) {
      reasons.push("m5_retest_direction_not_confirmed");
    }
  }
  const intelligenceDirection=String(x.intelligenceDirection||"").toLowerCase();
  if (requestedDirection && ["long","short"].includes(intelligenceDirection) && intelligenceDirection!==requestedDirection) {
    reasons.push("intelligence_direction_conflict");
  }
  if (finite(x.intelligenceScore) && Number(x.intelligenceScore)<=0) reasons.push("intelligence_score_zero");
  if (x.intelligenceApproved===false) reasons.push("intelligence_explicitly_not_approved");
  if (mtfRetest) {
    if (!x.h1CloseBreakout) reasons.push("h1_close_breakout_missing");
    if (!x.m5Retest || !x.m5Rejection || String(x.m5RejectionDirection||"").toLowerCase()!==requestedDirection) {
      reasons.push("m5_retest_rejection_not_aligned");
    }
  } else if (s === "NEW_YORK") {
    if (!x.structure15m || !["long","short"].includes(x.bias)) reasons.push("15m_structure_or_bias_missing");
    if (x.bosConfirmed !== true) reasons.push("15m_break_of_structure_missing");
    if (!x.liquiditySweep || !x.reclaim) reasons.push("sweep_reclaim_not_confirmed");
    if (!x.displacement || !x.fvgConfirmed) reasons.push("displacement_fvg_not_confirmed");
    if (!x.cvdConfirmed || !x.tapeAggressionConfirmed) reasons.push("orderflow_confirmation_missing");
  } else if (s === "LONDON" || s === "ASIA") {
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
/** Scheduled releases from Forex Factory and Finnhub. Twelve Data has no calendar. */
export async function economicEvents(env={},now=new Date()) {
  return (await fetchEventIntelligence(env,now)).economicEvents;
}
/** Legacy symmetric event-window size; accepts a number or an asymmetric "pre/post" pair. */
export function eventBlockEnforcedFor(env={}) { return String(env.ENTRY_POLICY||"").trim().toLowerCase()==="strict"; }
export function eventBlockMinutes(env={}) {
  const raw=String(env.EVENT_BLOCK_MINUTES??"").trim();
  if(raw==="") return 30;
  const pair=raw.split(/[\/,]/).map(Number);
  if(pair.length===2&&pair.every(x=>Number.isFinite(x)&&x>=0)) return Math.min(240,Math.max(...pair));
  const value=Number(raw);
  return Number.isFinite(value)&&value>=0?Math.min(value,240):30;
}
/**
 * Backward-compatible configuration: "30" means 30/30; "20/10" means 20 before
 * and 10 after. Explicit per-side env values override the compact setting when present.
 */
export function eventBlockWindows(env={}) {
  const raw=String(env.EVENT_BLOCK_MINUTES??"").trim();
  const pair=raw.split(/[\/,]/).map(Number);
  const validPair=pair.length===2&&pair.every(x=>Number.isFinite(x)&&x>=0);
  const fallback=eventBlockMinutes(env);
  const read=(key,index)=> {
    const override=String(env[key]??"").trim();
    if(override==="") return validPair?Math.min(pair[index],240):fallback;
    const value=Number(override);
    return Number.isFinite(value)&&value>=0?Math.min(value,240):fallback;
  };
  return {preMinutes:read("EVENT_BLOCK_PRE_MINUTES",0),postMinutes:read("EVENT_BLOCK_POST_MINUTES",1)};
}
/** High-impact releases affecting either traded currency; only the confirmed release window blocks. */
export function blockingEvents(events,now,minutes,currencies=["USD"],windows={}) {
  const pre=Number.isFinite(Number(windows.preMinutes))?Math.max(0,Number(windows.preMinutes)):minutes;
  const post=Number.isFinite(Number(windows.postMinutes))?Math.max(0,Number(windows.postMinutes)):minutes;
  if(!(pre>0||post>0)) return [];
  return (events||[]).filter(e=>{
    if(e.importance<3||!currencies.includes(e.currency)) return false;
    const delta=Date.parse(e.time)-now.getTime();
    return Number.isFinite(delta)&&((delta>=0&&delta<=pre*60000)||(delta<0&&-delta<=post*60000));
  });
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
function returnMap(rows) {
  const out=new Map();
  for(let i=1;i<rows.length;i++) out.set(rows[i].date,rows[i].close/rows[i-1].close-1);
  return out;
}
/**
 * Market context: the major FX pairs always, plus every pair the caller is trading or has selected (up to MAX_REQUESTED_SYMBOLS).
 * Extra pairs spend only the minute budget the majors leave, so they fill in over successive calls. No environment variable can add
 * symbols. Currency strength uses only the fixed majors so a request cannot move it.
 */
const MAX_REQUESTED_SYMBOLS = 40;
const seriesCache = new Map(), baseCache = new Map();
const BASE_TTL_MS = 15 * 60_000, EXTRA_TTL_MS = 60 * 60_000, FAILED_TTL_MS = 60_000, UNSUPPORTED_TTL_MS = 6 * 60 * 60_000;
async function fetchSeries(env,symbol,budgeted=false) {
  const held=providerBlock("twelve_data");
  if(held) return {symbol,source:"twelve_data",status:"error",error:"provider_"+held.reason};
  // Extra pairs never push the shared Twelve Data allowance over its minute limit; they wait for the next call.
  if(budgeted&&!takeBudget("twelve_data",env)) return {symbol,source:"twelve_data",status:"deferred",error:"per_minute_budget"};
  try {
    if(!budgeted) noteRequest("twelve_data");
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
  } catch(e) {
    const message=redact(e.message||e,env), failure=classifyFailure(message,Number(String(message).match(/provider_http_(\d+)/)?.[1])||undefined);
    // A rate limit or exhausted quota also holds the candle feed, which spends the same allowance.
    if(failure.kind==="rate_limit"||failure.kind==="daily_quota") blockProvider("twelve_data",failure.kind,failure.until);
    return {symbol,source:"twelve_data",status:"error",error:message,...(failure.kind==="unsupported_symbol"?{unsupported:true}:{})};
  }
}
/** Requested contracts are kept for an hour so a long pair list stays within the provider's daily quota. */
async function dailySeries(env,symbol) {
  const key=env.TWELVE_DATA_API_KEY+"|"+symbol, old=CONTEXT_SYMBOLS.includes(symbol)?baseCache.get(key):seriesCache.get(key);
  if(old&&Date.now()-old.at<old.ttl) return old.value;
  let value=await fetchSeries(env,symbol,!CONTEXT_SYMBOLS.includes(symbol));
  // Daily bars stay valid for days: a refused refresh keeps the last good series, up to the same 4-day limit.
  if(value.status!=="ok"&&old?.value.status==="ok"&&Date.now()-Date.parse(old.value.timestamp+"T00:00:00Z")<=4*86400000) {
    old.at=Date.now(); old.ttl=FAILED_TTL_MS; return old.value;
  }
  const base=CONTEXT_SYMBOLS.includes(symbol), cache=base?baseCache:seriesCache;
  if(cache.size>=200) cache.delete(cache.keys().next().value);
  cache.set(key,{at:Date.now(),ttl:value.unsupported?UNSUPPORTED_TTL_MS:value.status!=="ok"?FAILED_TTL_MS:base?BASE_TTL_MS:EXTRA_TTL_MS,value});
  return value;
}
export async function correlatedMarkets(env, requested=[]) {
  const extra=requested.map(toMarketSymbol).filter(Boolean).filter(x=>!CONTEXT_SYMBOLS.includes(x));
  const symbols=[...CONTEXT_SYMBOLS,...new Set(extra)].slice(0,CONTEXT_SYMBOLS.length+MAX_REQUESTED_SYMBOLS);
  if(!env.TWELVE_DATA_API_KEY) return {
    instruments:symbols.map(symbol=>({symbol,source:"twelve_data",status:"not_configured"})),
    configuredProviders:{twelveData:false},fetchedAt:new Date().toISOString(),
    note:"Twelve Data API key is unavailable; Oracle and Meridian must abstain rather than infer missing context."
  };
  const results=await Promise.all(symbols.map(symbol=>dailySeries(env,symbol)));
  const histories=new Map(results.filter(x=>x._returns).map(x=>[x.symbol,x._returns]));
  const euro=histories.get("EUR/USD");
  const instruments=results.map(({_returns,...item})=>{
    if(!_returns) return item;
    const dates=euro?[...euro.keys()].filter(date=>_returns.has(date)).sort().slice(-20):[];
    const correlation=euro?pearsonCorrelation(dates.map(date=>euro.get(date)),dates.map(date=>_returns.get(date))):null;
    return {...item,correlationToEurUsd:item.symbol==="EUR/USD"?1:correlation,correlationObservations:dates.length};
  });
  const available=new Set(instruments.filter(x=>x.status==="ok").map(x=>x.symbol));
  const oracleMarketContext={
    provider:"twelve_data",status:available.size>=1?"ok":"degraded",
    availableSymbols:[...available],coreProxyCount:available.size,
    currencyStrength:currencyStrength(instruments.filter(x=>CONTEXT_SYMBOLS.includes(x.symbol))),
    fetchedAt:new Date().toISOString()
  };
  return {instruments,configuredProviders:{twelveData:true},fetchedAt:new Date().toISOString(),oracleMarketContext,
    note:"Twelve Data daily bars for the major FX pairs and the requested contracts provide currency strength and rolling Pearson correlations to EUR/USD when at least eight matched observations exist. This is market-derived context, not a scheduled economic calendar or tick-level order flow."};
}
/** Average daily move of each currency across the pairs it appears in; the base gains what the quote loses. */
export function currencyStrength(instruments) {
  const sum={}, count={};
  for(const x of instruments) {
    if(x.status!=="ok"||!Number.isFinite(x.changePercent)) continue;
    const [base,quote]=x.symbol.split("/");
    sum[base]=(sum[base]||0)+x.changePercent; count[base]=(count[base]||0)+1;
    sum[quote]=(sum[quote]||0)-x.changePercent; count[quote]=(count[quote]||0)+1;
  }
  return Object.fromEntries(Object.keys(sum).map(c=>[c,sum[c]/count[c]]));
}
// Worker-isolate cache prevents every candidate/agent cycle from consuming a fresh
// multi-symbol Twelve Data snapshot (the event feeds keep their own shorter cache). Secrets are used only as an in-memory cache
// discriminator and are never returned or logged.
const intelligenceCache = new Map();
const INTELLIGENCE_CACHE_TTL_MS = 15 * 60_000;
export async function marketIntelligence(env, now=new Date(), requested=[]) {
  const wanted=[...new Set(requested.map(toMarketSymbol).filter(Boolean))].sort();
  const cacheKey=JSON.stringify([env.TWELVE_DATA_API_KEY||"",wanted]);
  const [news,snapshot]=await Promise.all([fetchEventIntelligence(env,now),marketSnapshot(env,now,cacheKey,requested)]);
  const minutes=eventBlockMinutes(env), eventWindows=eventBlockWindows(env);
  const blocking=blockingEvents(news.economicEvents.events,now,minutes,
    [...new Set(["USD",...wanted.flatMap(pair=>pair.split("/"))])],eventWindows);
  const markets=snapshot.markets;
  return {ok:true,asOf:now.toISOString(),economicEvents:news.economicEvents,cryptoEvents:news.cryptoEvents,
    financialNews:news.financialNews,providerHealth:{...news.providerHealth,twelveData:snapshot.oracle.status},
    correlatedMarkets:markets,oracleMarketContext:snapshot.oracle,
    // Advisory by default: highImpactEventNear reports the release, highImpactEventBlocked only stops entries under ENTRY_POLICY=strict.
    highImpactEventNear:blocking.length>0,eventBlockEnforced:eventBlockEnforcedFor(env),
    highImpactEventBlocked:eventBlockEnforcedFor(env)&&blocking.length>0,eventBlockMinutes:minutes,eventBlockWindows:eventWindows,
    eventRiskStatus:news.economicEvents.status==="ok"?"current":"unknown",
    blockingEvents:blocking.map(e=>({title:e.title,time:e.time,source:e.source,currency:e.currency,importance:e.importance})),
    dataQuality:{events:news.economicEvents.status,oracleMarket:snapshot.oracle.status,
      marketInstruments:markets.instruments.filter(x=>x.status==="ok").length,totalInstruments:markets.instruments.length},
    cached:snapshot.cached};
}
async function marketSnapshot(env,now,cacheKey,requested) {
  const cached=intelligenceCache.get(cacheKey);
  if(cached&&now.getTime()-cached.at<INTELLIGENCE_CACHE_TTL_MS&&Date.now()-cached.cachedAt<INTELLIGENCE_CACHE_TTL_MS) return {...cached.value,cached:true};
  const markets=await correlatedMarkets(env,requested);
  const oracle=markets.oracleMarketContext||{
    provider:"twelve_data",status:env.TWELVE_DATA_API_KEY?"unavailable":"not_configured",
    availableSymbols:markets.instruments.filter(x=>x.status==="ok").map(x=>x.symbol),fetchedAt:markets.fetchedAt
  };
  const value={markets,oracle};
  if(intelligenceCache.size>=100) intelligenceCache.delete(intelligenceCache.keys().next().value);
  intelligenceCache.set(cacheKey,{at:now.getTime(),cachedAt:Date.now(),value});
  return {...value,cached:false};
}
