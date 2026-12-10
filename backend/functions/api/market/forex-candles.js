import { corsHeaders, error, rateLimit, clientKey } from '../../_lib/http.js';
import { bitgetCfdRequest, getBitgetCfdCandles, isForexCfdInstrument, isEnabledCfdInstrument } from '../../_lib/bitget-cfd.js';
import { FX_INTERVALS } from '../../_lib/fx-feed.js';
import { INTERVAL_MS } from '../../_lib/feed-validation.js';
import { fxOpenMsBetween, isFxMarketOpen } from '../../_lib/fx-market-hours.js';
import { persistCandleObservations, recordProviderFailure, isFxPairCode, normaliseFxPairCode } from '../../_lib/fx-data-governance.js';

async function loadPersistedCfdCandles(env,pair,interval,limit,endTime,now) {
 if(!env?.LEDGER_DB?.prepare||!FX_INTERVALS[interval]) return [];
 try {
  const result=await env.LEDGER_DB.prepare(`SELECT candle_at AS t,open AS o,high AS h,low AS l,close AS c,volume AS v
   FROM fx_candle_observations WHERE pair=?1 AND timeframe=?2 AND provider='bitget_cfd' AND candle_at<=?3
   ORDER BY candle_at DESC LIMIT ?4`).bind(pair,interval,endTime??now,limit).all();
  return (result.results||[]).map(x=>({t:Number(x.t),o:Number(x.o),h:Number(x.h),l:Number(x.l),c:Number(x.c),v:Number(x.v)||0})).reverse();
 } catch { return []; }
}
function hasCfdHistoryGap(candles,interval) {
 const barMs=INTERVAL_MS[interval];
 return candles.some((c,i)=>i>0&&fxOpenMsBetween(candles[i-1].t,c.t)>barMs*1.5);
}
function cfdCacheFresh(candles,interval,now) {
 if(!candles.length) return false;
 const barMs=INTERVAL_MS[interval],last=candles[candles.length-1].t;
 return !isFxMarketOpen(now)||now-(last+barMs)<=barMs*2+60_000;
}
function cfdCacheResponse(candles,symbol,partial=false) {
 return {ok:true,provider:'bitget-cfd',priceBasis:'venue_cfd',candles,count:candles.length,symbol,cached:true,historyPersisted:true,...(partial?{cachePartial:true}:{})};
}
export async function onRequestGet({request,env,fetchImpl=fetch}) {
 const cors=corsHeaders(request,env);if(!rateLimit('fxcc:'+clientKey(request),30,60000))return error(429,'rate_limited');
 const p=new URL(request.url).searchParams,symbol=String(p.get('pair')||'').trim(),interval=p.get('interval')||'1h';
 const limit=Math.min(Math.max(parseInt(p.get('limit')||'400',10)||400,1),500);
 const endTime=p.has('endTime')?Number(p.get('endTime')):null;
 if(endTime!==null&&!(Number.isSafeInteger(endTime)&&endTime>0&&endTime<=Date.now()))return error(400,'invalid_end_time');
 if(!/^[A-Z]{6}(?:\.[A-Z0-9]{1,6})?$/i.test(symbol))return error(400,'invalid_forex_cfd_symbol');
 const pairCandidate=normaliseFxPairCode(symbol),now=Date.now();
 const cached=await loadPersistedCfdCandles(env,pairCandidate,interval,limit,endTime,now);
 const cacheFresh=cfdCacheFresh(cached,interval,now),cacheComplete=cached.length>=limit&&!hasCfdHistoryGap(cached,interval);
 if(cacheComplete&&(endTime!==null||cacheFresh)) return Response.json(cfdCacheResponse(cached,symbol),{headers:{'cache-control':'public, max-age=5',...cors}});
 const catalog=await bitgetCfdRequest(env,'/api/v3/cfd/account/instruments',{fetchImpl});
 if(!catalog.ok){if(isFxPairCode(pairCandidate)&&FX_INTERVALS[interval])await recordProviderFailure(env,'bitget_cfd',pairCandidate,interval,now).catch(()=>false);if(cached.length&&(endTime!==null||cacheFresh))return Response.json(cfdCacheResponse(cached,symbol,true),{headers:{'cache-control':'public, max-age=5',...cors}});return new Response(JSON.stringify({ok:false,error:catalog.error}),{status:catalog.status,headers:{'content-type':'application/json',...cors}});}
 const instrument=(catalog.payload.data||[]).find(x=>String(x.symbol||'')===symbol);
 if(!instrument||!isForexCfdInstrument(instrument)||!isEnabledCfdInstrument(instrument))return error(404,'forex_cfd_instrument_not_found');
 const result=await getBitgetCfdCandles(env,instrument.symbolCategory||symbol,interval,limit,
  endTime??now,{fetchImpl,cache:endTime===null});
 let historyPersisted=false;
 const pair=String(instrument.symbolCategory||symbol).toUpperCase();
 if(result.ok&&env?.LEDGER_DB?.prepare&&FX_INTERVALS[interval]) {
  try { const saved=await persistCandleObservations(env,pair,interval,'bitget_cfd',result.candles,Date.now()); historyPersisted=saved===result.candles.length; }
  catch { historyPersisted=false; }
 } else if(!result.ok&&isFxPairCode(pair)&&FX_INTERVALS[interval]) {
  await recordProviderFailure(env,'bitget_cfd',pair,interval,now).catch(()=>false);
 }
 if(!result.ok&&cached.length&&(endTime!==null||cacheFresh)) return Response.json(cfdCacheResponse(cached,symbol,true),{headers:{'cache-control':'public, max-age=5',...cors}});
 return new Response(JSON.stringify(result.ok?{ok:true,...result,symbol,historyPersisted}:{ok:false,error:result.error||'cfd_candles_unavailable',count:result.count}),{status:result.ok?200:503,headers:{'content-type':'application/json','cache-control':'public, max-age=5',...cors}});
}
export function onRequestOptions({request,env}){return new Response(null,{status:204,headers:corsHeaders(request,env)});}
