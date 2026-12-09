import { corsHeaders, error, rateLimit, clientKey } from '../../_lib/http.js';
import { bitgetCfdRequest, isForexCfdInstrument, isEnabledCfdInstrument, normaliseCfdTicker } from '../../_lib/bitget-cfd.js';
export async function onRequestGet({request,env}) {
 const cors=corsHeaders(request,env);if(!rateLimit('fxct:'+clientKey(request),60,60000))return error(429,'rate_limited');
 const result=await bitgetCfdRequest(env,'/api/v3/cfd/market/tickers');
 if(!result.ok)return new Response(JSON.stringify({ok:false,error:result.error}),{status:result.status,headers:{'content-type':'application/json','cache-control':'no-store',...cors}});
 const rows=Array.isArray(result.payload.data)?result.payload.data:[],symbols=new Set(rows.filter(isForexCfdInstrument).filter(isEnabledCfdInstrument).map(x=>String(x.symbol).toUpperCase()));
 const tickers=rows.filter(x=>symbols.has(String(x.symbol).toUpperCase())).map(normaliseCfdTicker).filter(Boolean);
 return new Response(JSON.stringify({ok:true,exchange:'bitget',tickers,asOf:Date.now()}),{headers:{'content-type':'application/json','cache-control':'public, max-age=2',...cors}});
}
export function onRequestOptions({request,env}){return new Response(null,{status:204,headers:corsHeaders(request,env)});}
