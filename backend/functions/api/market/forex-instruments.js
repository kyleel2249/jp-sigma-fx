import { corsHeaders, error, rateLimit, clientKey } from '../../_lib/http.js';
import { bitgetCfdRequest, isForexCfdInstrument, isEnabledCfdInstrument, normaliseCfdInstrument } from '../../_lib/bitget-cfd.js';
export async function onRequestGet({request,env}) {
 const cors=corsHeaders(request,env);if(!rateLimit('fxci:'+clientKey(request),30,60000))return error(429,'rate_limited');
 const result=await bitgetCfdRequest(env,'/api/v3/cfd/account/instruments');
 if(!result.ok)return new Response(JSON.stringify({ok:false,error:result.error}),{status:result.status,headers:{'content-type':'application/json','cache-control':'no-store',...cors}});
 const instruments=(Array.isArray(result.payload.data)?result.payload.data:[]).filter(isForexCfdInstrument).filter(isEnabledCfdInstrument).map(normaliseCfdInstrument)
  .filter(x=>x.symbol&&x.minVolume>0&&x.stepVolume>0&&x.tickSize>0).sort((a,b)=>a.symbolCategory.localeCompare(b.symbolCategory));
 return new Response(JSON.stringify({ok:true,exchange:'bitget',category:'forex',count:instruments.length,instruments,asOf:Date.now()}),{headers:{'content-type':'application/json','cache-control':'public, max-age=20',...cors}});
}
export function onRequestOptions({request,env}){return new Response(null,{status:204,headers:corsHeaders(request,env)});}
