import { corsHeaders, error, rateLimit, clientKey } from '../../_lib/http.js';
import { bitgetCfdRequest, isForexCfdInstrument, cfdListingRow } from '../../_lib/bitget-cfd.js';
/**
 * Every forex CFD in the account's Bitget CFD catalogue. Close-only, disabled and incompletely described instruments
 * are listed too (tradable:false with a note) so the app never silently hides a pair; /api/orders/forex-cfd still
 * accepts only trading-enabled instruments. ?tradable=1 returns only instruments that can take new orders.
 */
export async function onRequestGet({request,env}) {
 const cors=corsHeaders(request,env);if(!rateLimit('fxci:'+clientKey(request),30,60000))return error(429,'rate_limited');
 const result=await bitgetCfdRequest(env,'/api/v3/cfd/account/instruments');
 if(!result.ok)return new Response(JSON.stringify({ok:false,error:result.error}),{status:result.status,headers:{'content-type':'application/json','cache-control':'no-store',...cors}});
 const onlyTradable=new URL(request.url).searchParams.get('tradable')==='1';
 const raw=Array.isArray(result.payload?.data)?result.payload.data:[];
 const seen=new Set();
 const all=raw.filter(isForexCfdInstrument).map(cfdListingRow).filter(x=>x.symbol&&!seen.has(x.symbol)&&seen.add(x.symbol))
  .sort((a,b)=>Number(b.tradable)-Number(a.tradable)||a.symbolCategory.localeCompare(b.symbolCategory));
 const instruments=onlyTradable?all.filter(x=>x.tradable):all;
 return new Response(JSON.stringify({ok:true,exchange:'bitget',category:'forex',count:instruments.length,
  tradableCount:all.filter(x=>x.tradable).length,catalogueCount:raw.length,instruments,asOf:Date.now()}),
  {headers:{'content-type':'application/json','cache-control':'public, max-age=20',...cors}});
}
export function onRequestOptions({request,env}){return new Response(null,{status:204,headers:corsHeaders(request,env)});}
