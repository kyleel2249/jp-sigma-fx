// Session-scoped trading policy, external intelligence adapters and normalized market context.
import { TRADING_SYMBOLS } from "./trading-universe.js";
import { fetchEventIntelligence } from "./event-intelligence.js";
import { bitgetFetch } from "./bitget.js";
import { bitgetKlinesUrl, normalizeBitgetKlines } from "./exchanges.js";
import { closedCandles, validateCandles } from "./feed-validation.js";
// Approved FX and Gold perpetuals are both available to the day-trading universe.
export const DAY_TRADER_SYMBOLS = TRADING_SYMBOLS;
export function isDayTraderSymbol(symbol) { return DAY_TRADER_SYMBOLS.includes(String(symbol || "").toUpperCase()); }
const AGENTS = {
  ASIA: ["day_atlas","day_vega","bot_vega","bot_cipher","agent_atlas","agent_kestrel"],
  NEW_YORK: ["bot_vega","bot_cipher","bot_nyx","bot_pulse","agent_atlas","agent_kestrel"],
  LONDON: ["day_atlas","day_vega","bot_vega","bot_cipher","agent_lyra","agent_kestrel"],
};
export const SESSION_POLICIES = {
  ASIA: { agents: ["day_vector"], mode: "strategy_only", setup: "GBPUSD_MTF_BREAK_RETEST", requirements: ["H4 directional structure","H1 candle-close breakout","M5 retest","M5 directional rejection"] },
  NEW_YORK: { agents: ["day_vector"], mode: "strategy_only", setup: "GBPUSD_MTF_BREAK_RETEST", requirements: ["H4 directional structure","H1 candle-close breakout","M5 retest","M5 directional rejection"] },
  LONDON: { agents: ["day_vector"], mode: "strategy_only", setup: "GBPUSD_MTF_BREAK_RETEST", requirements: ["H4 directional structure","H1 candle-close breakout","M5 retest","M5 directional rejection"] },
};

/** Gold has two independent executable agents. Their setups decide entries in every FX-week session. */
export const GOLD_SESSION_POLICIES = {
  ASIA: { agents: ["gold_day", "gold_scalper"], mode: "strategy_only", setups: ["GOLD:MTF_BREAK_RETEST", "GOLD:SCALP_EMA_MOMENTUM"], requirements: ["H4 EMA trend bias", "H1 completed-candle structural breakout", "M5 retest and rejection for day trades", "M5 EMA trend and M1 EMA pullback/momentum for scalps"] },
  NEW_YORK: { agents: ["gold_day", "gold_scalper"], mode: "strategy_only", setups: ["GOLD:MTF_BREAK_RETEST", "GOLD:SCALP_EMA_MOMENTUM"], requirements: ["H4 EMA trend bias", "H1 completed-candle structural breakout", "M5 retest and rejection for day trades", "M5 EMA trend and M1 EMA pullback/momentum for scalps"] },
  LONDON: { agents: ["gold_day", "gold_scalper"], mode: "strategy_only", setups: ["GOLD:MTF_BREAK_RETEST", "GOLD:SCALP_EMA_MOMENTUM"], requirements: ["H4 EMA trend bias", "H1 completed-candle structural breakout", "M5 retest and rejection for day trades", "M5 EMA trend and M1 EMA pullback/momentum for scalps"] },
};
export function sessionPolicyFor(symbol, session) {
  const pair = String(symbol || "").trim().toUpperCase();
  const key = String(session || "").trim().toUpperCase();
  return pair === "XAUUSDT" ? (GOLD_SESSION_POLICIES[key] || null) : pair === "GBPUSDUSDT" ? (SESSION_POLICIES[key] || null) : null;
}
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
function inFxWeek(date) {
  const day=new Intl.DateTimeFormat("en-US",{timeZone:"America/New_York",weekday:"short"}).format(date);
  const minutes=localMinutes(date,"America/New_York");
  if(minutes===null||day==="Sat") return false;
  if(day==="Sun") return minutes>=17*60;
  return day!=="Fri"||minutes<17*60;
}
/** Server-authoritative session resolution; priority mirrors Android SessionRuntime. */
export function currentTradingSession(now=new Date()) {
  if(activeWindow(now,"America/New_York",8,17)) return "NEW_YORK";
  if(activeWindow(now,"Europe/London",8,17)) return "LONDON";
  // Every other hour of the FX week (Sunday 17:00 to Friday 17:00 New York) is Asia-Pacific.
  return inFxWeek(now)?"ASIA":null;
}
/** Bitget GBPUSDUSDT perpetuals have no spot-FX rollover closure; retained for compatibility. */
export function isFxRollover(now=new Date()) {
  return false;
}
/** Whether bots and agents may enter now, and the next time they may (to the minute, UTC). */
export function fxEntryClosed(now=new Date()) {
  // GBPUSDUSDT is a Bitget perpetual: spot-FX rollover/weekend calendars do not close the contract.
  return false;
}
export function autoEntryWindow(now=new Date()) {
  const open=(d)=>Boolean(currentTradingSession(d));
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
const FAMILY_MINIMUMS = { NEW_YORK: 3, LONDON: 3 };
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
/**
 * Informational session description only. The GBPUSD MTF strategy evaluator is the sole entry decision authority;
 * this endpoint never re-runs its signal logic or applies spread, slippage, event or evidence-family vetoes.
 */
export function evaluateSessionSetup(session, _input = {}) {
  const s = String(session || "").toUpperCase();
  const policy = sessionPolicy(s);
  if (!policy) return { allowed: false, session: s, reasons: ["unknown_session"], advisoryOnly: true };
  return {
    allowed: true,
    session: s,
    agents: policy.agents,
    executionMode: "live",
    strategyId: "FOREX:MTF_BREAK_RETEST",
    policy: policy.setup,
    requirements: policy.requirements,
    reasons: [],
    advisoryOnly: true,
    note: "Descriptive session metadata only; the GBPUSD Multi-Timeframe Strategy makes the trade decision."
  };
}

export async function economicEvents(env={},now=new Date()) {
  return (await fetchEventIntelligence(env,now)).economicEvents;
}
/** Legacy symmetric event-window size; accepts a number or an asymmetric "pre/post" pair. */
export function eventBlockEnforcedFor(env={}) { return false; }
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
/**
 * External FX price providers are retired. Market prices, candles, order flow and execution context
 * are sourced from the Bitget GBPUSDUSDT perpetual endpoints by the trading data layer.
 * This compatibility response intentionally contains no third-party price observations.
 */
/** Relative GBP/USD strength from the one supported Bitget perpetual; this is context, not a trade signal. */
export function currencyStrength(instruments = []) {
  const row = instruments.find(item => item?.symbol === "GBPUSDUSDT" && item.status === "ok" && Number.isFinite(item.changePercent));
  return row ? { GBP: row.changePercent, USD: -row.changePercent } : {};
}
/** Read daily market context from the same Bitget perpetual that drives strategy and execution. */
async function bitgetDailyMarketContext(env,now) {
  const symbol='GBPUSDUSDT';
  try {
    const response=await bitgetFetch(env)(bitgetKlinesUrl({symbol,interval:'1d',limit:40}));
    if(!response.ok)throw new Error('bitget_http_'+response.status);
    const payload=await response.json().catch(()=>null),rows=normalizeBitgetKlines(payload);
    if(!rows)throw new Error('bitget_invalid_candle_payload');
    const closed=closedCandles(rows,'1d',now.getTime());
    if(closed.length<2)return{symbol,source:'bitget_usdt_futures',status:'insufficient_history',observations:closed.length};
    const verdict=validateCandles(closed,{interval:'1d',minBars:2,now:now.getTime()});
    if(!verdict.ok)return{symbol,source:'bitget_usdt_futures',status:'data_unavailable',error:'bitget_candles_rejected:'+verdict.reason,observations:closed.length};
    const latest=closed.at(-1),previous=closed.at(-2);
    return{symbol,price:latest.c,changePercent:(latest.c/previous.c-1)*100,timestamp:new Date(latest.t).toISOString(),volume:latest.v,observations:closed.length,source:'bitget_usdt_futures',status:'ok'};
  }catch(error){return{symbol,source:'bitget_usdt_futures',status:'error',error:String(error?.message||error).slice(0,120)};}
}
export async function correlatedMarkets(env={},requested=[],now=new Date()) {
  const instrument=await bitgetDailyMarketContext(env,now),instruments=[instrument],status=instrument.status;
  const oracleMarketContext={provider:'bitget_usdt_futures',status,availableSymbols:status==='ok'?['GBPUSDUSDT']:[],coreProxyCount:status==='ok'?1:0,currencyStrength:currencyStrength(instruments),fetchedAt:new Date().toISOString()};
  return{instruments,configuredProviders:{bitget:true,thirdPartyFx:false},fetchedAt:new Date().toISOString(),oracleMarketContext,
    note:'Market-derived context uses Bitget GBPUSDUSDT USDT-FUTURES candles only. No spot-FX, CFD, synthetic cross or third-party price source is used.'};
}
export async function marketIntelligence(env={},now=new Date(),requested=[]) {
  const[news,markets]=await Promise.all([fetchEventIntelligence(env,now),correlatedMarkets(env,requested,now)]);
  const oracle=markets.oracleMarketContext;
  return{ok:true,asOf:now.toISOString(),economicEvents:news.economicEvents,cryptoEvents:news.cryptoEvents,financialNews:news.financialNews,
    providerHealth:{...news.providerHealth,bitget:oracle.status},correlatedMarkets:markets,oracleMarketContext:oracle,
    highImpactEventNear:false,eventBlockEnforced:false,highImpactEventBlocked:false,eventBlockMinutes:eventBlockMinutes(env),eventBlockWindows:eventBlockWindows(env),
    eventRiskStatus:news.economicEvents.status==='ok'?'current':'unknown',blockingEvents:[],
    dataQuality:{events:news.economicEvents.status,oracleMarket:oracle.status,marketInstruments:markets.instruments.filter(x=>x.status==='ok').length,totalInstruments:markets.instruments.length},cached:false};
}
