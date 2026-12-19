// Single-source market data adapter. All candle reads come from Bitget GBPUSDUSDT USDT-FUTURES.
import { closedCandles, validateCandles, INTERVAL_MS } from './feed-validation.js';
import { bitgetFetch } from './bitget.js';
import { bitgetKlinesUrl, normalizeBitgetKlines, supportedIntervals } from './exchanges.js';
import { persistCandleObservations } from './fx-data-governance.js';
export const FX_PAIRS=Object.freeze({GBPUSD:Object.freeze({symbol:'GBPUSDUSDT'})});
export const FX_INTERVALS=Object.freeze(Object.fromEntries(['1m','5m','15m','1h','4h'].map(x=>[x,x])));
export const MIN_BARS=Object.freeze({'1m':80,'5m':80,'15m':40,'1h':60,'4h':60});
export const canonicalFxPair=input=>{const s=String(input??'').trim().toUpperCase().replace('/','').replace(/USDT$/,'');return s==='GBPUSD'?s:null;};
export const fxPairSpec=pair=>canonicalFxPair(pair)?FX_PAIRS.GBPUSD:null;
const cache=new Map(),inflight=new Map(),keyOf=(p,i)=>p+':'+i;
export function isFreshForExecution(feed,interval,now=Date.now()){const ms=INTERVAL_MS[interval];return Boolean(feed?.ok&&ms&&Number.isFinite(feed.lastBarAt)&&now-(feed.lastBarAt+ms)<=ms+60_000);}
export async function getFxCandles(env,requestedPair,interval,{limit=400,fetchImpl=fetch,now=Date.now()}={}){
 const pair=canonicalFxPair(requestedPair);
 if(!pair)return{ok:false,status:'unsupported_pair',attempts:[]};
 if(!supportedIntervals.includes(interval)||!FX_INTERVALS[interval])return{ok:false,status:'unsupported_interval',attempts:[]};
 const wanted=Math.min(1000,Math.max(1,Math.trunc(Number(limit)||400))),key=keyOf(pair,interval),hit=cache.get(key);
 if(hit&&hit.candles.length>=wanted&&now-hit.fetchedAt<Math.max(5000,INTERVAL_MS[interval])){
  const candles=hit.candles.slice(-wanted);return{ok:true,pair,interval,provider:'bitget_usdt_futures',priceBasis:'bitget_usdt_futures',candles,lastBarAt:candles.at(-1).t,attempts:[{provider:'bitget_usdt_futures',status:'cached'}],cached:true};
 }
 let pending=inflight.get(key);
 if(!pending){
  pending=(async()=>{
   const url=bitgetKlinesUrl({symbol:'GBPUSDUSDT',interval,limit:wanted});
   const response=await bitgetFetch(env,fetchImpl)(url);
   if(!response.ok)throw new Error('bitget_http_'+response.status);
   const payload=await response.json().catch(()=>null),rows=normalizeBitgetKlines(payload);
   if(!rows)throw new Error('bitget_invalid_candle_payload');
   const candles=closedCandles(rows,interval,now),verdict=validateCandles(candles,{interval,minBars:MIN_BARS[interval],now});
   if(!verdict.ok)throw new Error('bitget_candles_rejected:'+verdict.reason);
   const entry={candles,fetchedAt:now};cache.set(key,entry);
   await persistCandleObservations(env,'GBPUSD',interval,'bitget_usdt_futures',candles,now).catch(()=>0);
   return entry;
  })().finally(()=>inflight.delete(key));inflight.set(key,pending);
 }
 try{const entry=await pending,candles=entry.candles.slice(-wanted);return{ok:true,pair,interval,provider:'bitget_usdt_futures',priceBasis:'bitget_usdt_futures',candles,lastBarAt:candles.at(-1).t,attempts:[{provider:'bitget_usdt_futures',status:'ok'}]};}
 catch(error){return{ok:false,status:'data_unavailable',pair,interval,attempts:[{provider:'bitget_usdt_futures',status:'failed',reason:String(error?.message||error).slice(0,120)}]};}
}
export const resetFxFeed=()=>{cache.clear();inflight.clear();};
export async function fxFeedHealthShared(env,now=Date.now()){return fxFeedHealth(env,now);}
export function fxFeedHealth(env,now=Date.now()){return{marketOpen:null,closure:null,attemptOrder:['bitget_usdt_futures'],providers:[{name:'bitget_usdt_futures',configured:true,publicMarketData:true}],cooling:[],lastGood:[...cache.entries()].map(([feed,v])=>({feed,provider:'bitget_usdt_futures',lastBarAt:v.candles.at(-1)?.t,answeredAgoMs:now-v.fetchedAt})),anyProviderConfigured:true};}
export { INTERVAL_MS };
