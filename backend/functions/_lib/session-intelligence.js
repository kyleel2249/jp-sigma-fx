// Session-scoped trading policy, external intelligence adapters and normalized market context.
import { TRADING_SYMBOLS } from "./trading-universe.js";
import { fetchEventIntelligence } from "./event-intelligence.js";
// Bots and agents trade currency pairs only (see trading-universe.js).
export const DAY_TRADER_SYMBOLS = TRADING_SYMBOLS;
export function isDayTraderSymbol(symbol) { return DAY_TRADER_SYMBOLS.includes(String(symbol || "").toUpperCase()); }
const AGENTS = {
  NEW_YORK: ["bot_vega","bot_cipher","bot_nyx","bot_pulse","agent_atlas","agent_kestrel"],
  LONDON: ["day_atlas","day_vega","bot_vega","bot_cipher","agent_lyra","agent_kestrel"],
};
export const SESSION_POLICIES = {
  NEW_YORK: { agents: AGENTS.NEW_YORK, mode: "live_eligible_if_strategy_approved", setup: "15m_structure_sweep_displacement_fvg", requirements: ["15m directional bias","liquidity sweep and reclaim","displacement and FVG","CVD and tape-aggression confirmation","spread/slippage/risk pass"], maxSpreadBps: 8, maxSlippageBps: 8, minConfirmations: 4, allowTrend: true, allowReversal: true },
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
  // Only the configured London and New York strategy sessions are active.
  return null;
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
  } else if (s === "LONDON") {
    if (!x.liquiditySweep || !x.displacement || !x.retestConfirmed) reasons.push("sweep_displacement_retest_incomplete");
    if (!(x.cvdConfirmed && x.tapeAggressionConfirmed) && !x.independentOrderflowConfirmation) reasons.push("weak_cvd_tape_combination");
    if (!["trend_continuation","reversal"].includes(x.setupType)) reasons.push("setup_type_not_classified");
  }
  if (!finite(x.spreadBps) || num(x.spreadBps, Infinity) > p.maxSpreadBps) reasons.push("spread_filter_failed_or_missing");
  if (!finite(x.expectedSlippageBps) || num(x.expectedSlippageBps, Infinity) > p.maxSlippageBps) reasons.push("slippage_filter_failed_or_missing");
  if (x.marketDataFresh !== true) reasons.push("market_data_stale_or_missing");
   return { allowed: reasons.length===0, session:s, agents:p.agents, evidence:familyResult, executionMode:"live", reasons, policy:p.setup };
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
export async function correlatedMarkets(_env = {}, _requested = []) {
  const fetchedAt = new Date().toISOString();
  return {
    instruments: [],
    configuredProviders: { bitget: true, thirdPartyFx: false },
    fetchedAt,
    oracleMarketContext: {
      provider: "bitget",
      status: "not_requested",
      availableSymbols: ["GBPUSDUSDT"],
      fetchedAt
    },
    note: "Third-party FX price feeds are retired. Trading price and candle data comes from Bitget GBPUSDUSDT USDT-FUTURES."
  };
}

/** Currency-strength analytics are unavailable without the retired external cross-pair feed. */
export function currencyStrength(_instruments = []) { return {}; }

/** Economic events remain informational; they never veto the MTF strategy's entry decision. */
export async function marketIntelligence(env = {}, now = new Date(), requested = []) {
  const news = await fetchEventIntelligence(env, now);
  const markets = await correlatedMarkets(env, requested);
  return {
    ok: true,
    asOf: now.toISOString(),
    economicEvents: news.economicEvents,
    cryptoEvents: news.cryptoEvents,
    financialNews: news.financialNews,
    providerHealth: news.providerHealth,
    correlatedMarkets: markets,
    oracleMarketContext: markets.oracleMarketContext,
    highImpactEventNear: false,
    eventBlockEnforced: false,
    highImpactEventBlocked: false,
    eventBlockMinutes: eventBlockMinutes(env),
    eventBlockWindows: eventBlockWindows(env),
    eventRiskStatus: news.economicEvents.status === "ok" ? "current" : "unknown",
    blockingEvents: [],
    dataQuality: {
      events: news.economicEvents.status,
      oracleMarket: "not_requested",
      marketInstruments: 0,
      totalInstruments: 0
    },
    cached: false
  };
}
