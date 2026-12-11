import { REQUIRED_FOREX_CFD_PAIRS } from '../../_lib/forex-policy.js';
import { corsHeaders, error, rateLimit, clientKey } from '../../_lib/http.js';
import { FX_PAIRS, FX_INTERVALS } from '../../_lib/fx-feed.js';
import { dataCompletenessReport, marketDataPriority, isFxPairCode, normaliseFxPairCode } from '../../_lib/fx-data-governance.js';

// Loose index scan over idx_fx_candle_history_time (pair leads the index): reads about one index row per pair instead of
// every stored candle, which is what a plain SELECT DISTINCT pair does and what counts against D1's daily row reads.
export const DISTINCT_OBSERVED_PAIRS = `WITH RECURSIVE p(pair) AS (
  SELECT MIN(pair) FROM fx_candle_observations
  UNION ALL SELECT (SELECT MIN(pair) FROM fx_candle_observations WHERE pair > p.pair) FROM p WHERE p.pair IS NOT NULL
) SELECT pair FROM p WHERE pair IS NOT NULL`;

export async function onRequestGet({request,env,nowMs}) {
  const cors=corsHeaders(request,env);
  if(!rateLimit('fx-data-health:'+clientKey(request),30,60000)) return error(429,'rate_limited');
  if(!env?.LEDGER_DB?.prepare) return error(503,'history_database_unavailable');
  const p=new URL(request.url).searchParams,pair=String(p.get('pair')||'').toUpperCase(),timeframe=p.get('timeframe')||'1h';
  const now=Number(nowMs)||Date.now();
  try {
    if(pair) return Response.json({ok:true,priority:marketDataPriority(new Date(now)),report:await dataCompletenessReport(env,pair,timeframe,now)},{headers:{'cache-control':'no-store',...cors}});
    const pairs=new Set([...Object.keys(FX_PAIRS),...REQUIRED_FOREX_CFD_PAIRS.map(normaliseFxPairCode)]);
    try {
      const observed=await env.LEDGER_DB.prepare(DISTINCT_OBSERVED_PAIRS).all();
      for(const row of observed.results||[]) if(isFxPairCode(row.pair)) pairs.add(normaliseFxPairCode(row.pair));
    } catch {}
    try {
      const selected=await env.LEDGER_DB.prepare('SELECT scalp_json,day_json FROM user_forex_pair_selection').all();
      for(const row of selected.results||[]) for(const raw of [row.scalp_json,row.day_json]) {
        try { for(const symbol of JSON.parse(raw||'[]')) if(isFxPairCode(symbol)) pairs.add(normaliseFxPairCode(symbol)); } catch {}
      }
    } catch {}
    const reports=[];
    for(const symbol of [...pairs].sort()) reports.push(await dataCompletenessReport(env,symbol,timeframe,now));
    return Response.json({ok:true,priority:marketDataPriority(new Date(now)),reports},{headers:{'cache-control':'no-store',...cors}});
  } catch(e) { return error(e.message==='unsupported_pair_or_timeframe'?400:502,e.message||'data_health_unavailable'); }
}
export function onRequestOptions({request,env}) { return new Response(null,{status:204,headers:corsHeaders(request,env)}); }
