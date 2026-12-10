import { corsHeaders, error, rateLimit, clientKey } from '../../_lib/http.js';
import { FX_PAIRS, FX_INTERVALS } from '../../_lib/fx-feed.js';

export async function onRequestGet({request,env}) {
  const cors=corsHeaders(request,env);
  if(!rateLimit('fx-candle-history:'+clientKey(request),30,60000)) return error(429,'rate_limited');
  if(!env?.LEDGER_DB?.prepare) return error(503,'history_database_unavailable');
  const p=new URL(request.url).searchParams,pair=String(p.get('pair')||'').toUpperCase(),timeframe=p.get('timeframe')||'1h';
  const from=p.has('from')?Date.parse(p.get('from')):0,to=p.has('to')?Date.parse(p.get('to')):Date.now();
  const provider=p.get('provider');
  if(!FX_PAIRS[pair]||!FX_INTERVALS[timeframe]) return error(400,'unsupported_pair_or_timeframe');
  if(!Number.isFinite(from)||!Number.isFinite(to)||to<from) return error(400,'invalid_date_range');
  const limit=Math.min(20000,Math.max(1,Number(p.get('limit'))||5000));
  try {
    const sql=`SELECT candle_at AS t,open AS o,high AS h,low AS l,close AS c,volume AS v,provider,fetched_at
      FROM fx_candle_observations WHERE pair=?1 AND timeframe=?2 AND candle_at>=?3 AND candle_at<=?4
      ${provider?'AND provider=?5':''} ORDER BY candle_at ASC LIMIT ?${provider?6:5}`;
    const params=[pair,timeframe,from,to]; if(provider) params.push(provider); params.push(limit);
    const {results=[]}=await env.LEDGER_DB.prepare(sql).bind(...params).all();
    return Response.json({ok:true,pair,timeframe,count:results.length,rows:results.map(r=>({...r,t:Number(r.t),fetched_at:Number(r.fetched_at)}))},{headers:{'cache-control':'no-store',...cors}});
  } catch { return error(502,'history_unavailable'); }
}
export function onRequestOptions({request,env}) { return new Response(null,{status:204,headers:corsHeaders(request,env)}); }
