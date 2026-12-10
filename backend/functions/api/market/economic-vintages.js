import { corsHeaders, error, rateLimit, clientKey } from '../../_lib/http.js';
import { economicReleaseHistory } from '../../_lib/fx-data-governance.js';

export async function onRequestGet({request,env,nowMs}) {
  const cors=corsHeaders(request,env);
  if(!rateLimit('fx-vintages:'+clientKey(request),30,60000)) return error(429,'rate_limited');
  const p=new URL(request.url).searchParams;
  try {
    const asOf=p.has('asOf')?Date.parse(p.get('asOf')):Number(nowMs)||Date.now();
    const from=p.has('from')?Date.parse(p.get('from')):0,to=p.has('to')?Date.parse(p.get('to')):Date.now()+86400000;
    if(![asOf,from,to].every(Number.isFinite)||to<from) return error(400,'invalid_date_range');
    const rows=await economicReleaseHistory(env,{from,to,asOf,currency:p.get('currency'),limit:p.get('limit')||500});
    return Response.json({ok:true,asOf:new Date(asOf).toISOString(),count:rows.length,rows},{headers:{'cache-control':'no-store',...cors}});
  } catch(e) { return error(503,e.message==='history_database_unavailable'?e.message:'economic_history_unavailable'); }
}
export function onRequestOptions({request,env}) { return new Response(null,{status:204,headers:corsHeaders(request,env)}); }
