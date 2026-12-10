import { corsHeaders, error, rateLimit, clientKey } from '../../_lib/http.js';
import { FX_PAIRS, FX_INTERVALS } from '../../_lib/fx-feed.js';
import { dataCompletenessReport, marketDataPriority } from '../../_lib/fx-data-governance.js';

export async function onRequestGet({request,env,nowMs}) {
  const cors=corsHeaders(request,env);
  if(!rateLimit('fx-data-health:'+clientKey(request),30,60000)) return error(429,'rate_limited');
  if(!env?.LEDGER_DB?.prepare) return error(503,'history_database_unavailable');
  const p=new URL(request.url).searchParams,pair=String(p.get('pair')||'').toUpperCase(),timeframe=p.get('timeframe')||'1h';
  const now=Number(nowMs)||Date.now();
  try {
    if(pair) return Response.json({ok:true,priority:marketDataPriority(new Date(now)),report:await dataCompletenessReport(env,pair,timeframe,now)},{headers:{'cache-control':'no-store',...cors}});
    const reports=[];
    for(const symbol of Object.keys(FX_PAIRS)) for(const interval of Object.keys(FX_INTERVALS))
      reports.push(await dataCompletenessReport(env,symbol,interval,now));
    return Response.json({ok:true,priority:marketDataPriority(new Date(now)),reports},{headers:{'cache-control':'no-store',...cors}});
  } catch(e) { return error(e.message==='unsupported_pair_or_timeframe'?400:502,e.message||'data_health_unavailable'); }
}
export function onRequestOptions({request,env}) { return new Response(null,{status:204,headers:corsHeaders(request,env)}); }
