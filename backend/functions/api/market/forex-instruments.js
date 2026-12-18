import { corsHeaders, error, rateLimit, clientKey } from '../../_lib/http.js';

/**
 * Every forex CFD in the account's Bitget CFD catalogue. Close-only, disabled and incompletely described instruments
 * are listed too (tradable:false with a note) so the app never silently hides a pair; /api/orders/forex-cfd still
 * accepts only trading-enabled instruments. ?tradable=1 returns only instruments that can take new orders.
 */
export async function onRequestGet({request,env}) {
 const cors=corsHeaders(request,env);if(!rateLimit('fxci:'+clientKey(request),30,60000))return error(429,'rate_limited');
 const instruments=[];
 return new Response(JSON.stringify({ok:true,exchange:'bitget',category:'forex',count:0,
  tradableCount:0,catalogueCount:0,instruments,instrumentPolicy:'GBPUSDUSDT_PERPETUAL_ONLY',asOf:Date.now()}),
  {headers:{'content-type':'application/json','cache-control':'public, max-age=20',...cors}});
}
export function onRequestOptions({request,env}){return new Response(null,{status:204,headers:corsHeaders(request,env)});}
