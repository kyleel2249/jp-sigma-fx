import { corsHeaders, error, rateLimit, clientKey } from '../../_lib/http.js';
import { bitgetCfdRequest, isForexCfdInstrument, normaliseCfdTicker, normaliseCfdInstrument } from '../../_lib/bitget-cfd.js';
export async function onRequestGet({request,env}) {
 const cors=corsHeaders(request,env);if(!rateLimit('fxct:'+clientKey(request),60,60000))return error(429,'rate_limited');
 const [tickerResult,catalogResult]=await Promise.all([
  bitgetCfdRequest(env,'/api/v3/cfd/market/tickers'),
  bitgetCfdRequest(env,'/api/v3/cfd/account/instruments')
 ]);
 if(!tickerResult.ok||!catalogResult.ok)return new Response(JSON.stringify({ok:false,error:!tickerResult.ok?tickerResult.error:catalogResult.error}),{
  status:!tickerResult.ok?tickerResult.status:catalogResult.status,headers:{'content-type':'application/json','cache-control':'no-store',...cors}});
 const instruments=(Array.isArray(catalogResult.payload.data)?catalogResult.payload.data:[])
  .filter(isForexCfdInstrument).map(normaliseCfdInstrument); // prices for every listed forex CFD, close-only included
 const exact=new Map(instruments.map(i=>[i.symbol,i]));
 const category=new Map(instruments.map(i=>[i.symbolCategory.toUpperCase(),i]));
 const rows=Array.isArray(tickerResult.payload.data)?tickerResult.payload.data:[];
 const tickers=rows.map(row=>{
  const quote=normaliseCfdTicker(row);if(!quote)return null;
  const instrument=exact.get(quote.symbol)||category.get(quote.symbol.toUpperCase());
  return instrument?{...quote,symbol:instrument.symbol}:null;
 }).filter(Boolean);
 return new Response(JSON.stringify({ok:true,exchange:'bitget',tickers,asOf:Date.now()}),{
  headers:{'content-type':'application/json','cache-control':'public, max-age=2',...cors}});
}
export function onRequestOptions({request,env}){return new Response(null,{status:204,headers:corsHeaders(request,env)});}
