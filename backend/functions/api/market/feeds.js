import {corsHeaders,rateLimit,clientKey,error} from '../../_lib/http.js';
import {fxFeedHealthShared} from '../../_lib/fx-feed.js';
export async function onRequestGet({request,env}){
 const cors=corsHeaders(request,env);if(!rateLimit('feeds:'+clientKey(request),60,60_000))return error(429,'rate_limited');
 const now=Date.now(),marketData=await fxFeedHealthShared(env,now);
 return new Response(JSON.stringify({ok:true,checkedAt:now,exchange:'bitget',productType:'USDT-FUTURES',bitgetSymbols:['GBPUSDUSDT'],marketData,agents:[],retiredAgentCount:0,note:'Live analysis, history, backtests, forward tests and execution use Bitget GBPUSDUSDT USDT-FUTURES only.'}),{headers:{'content-type':'application/json','cache-control':'no-store',...cors}});
}
export function onRequestOptions({request,env}){return new Response(null,{status:204,headers:corsHeaders(request,env)});}
