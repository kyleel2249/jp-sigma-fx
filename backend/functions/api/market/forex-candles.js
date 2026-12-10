import { corsHeaders, error, rateLimit, clientKey } from '../../_lib/http.js';
import { bitgetCfdRequest, getBitgetCfdCandles, isForexCfdInstrument, isEnabledCfdInstrument } from '../../_lib/bitget-cfd.js';
import { FX_INTERVALS } from '../../_lib/fx-feed.js';
import { persistCandleObservations, recordProviderFailure, isFxPairCode, normaliseFxPairCode } from '../../_lib/fx-data-governance.js';
export async function onRequestGet({request,env,fetchImpl=fetch}) {
 const cors=corsHeaders(request,env);if(!rateLimit('fxcc:'+clientKey(request),30,60000))return error(429,'rate_limited');
 const p=new URL(request.url).searchParams,symbol=String(p.get('pair')||'').trim(),interval=p.get('interval')||'1h';
 const limit=Math.min(Math.max(parseInt(p.get('limit')||'400',10)||400,1),500);
 const endTime=p.has('endTime')?Number(p.get('endTime')):null;
 if(endTime!==null&&!(Number.isSafeInteger(endTime)&&endTime>0&&endTime<=Date.now()))return error(400,'invalid_end_time');
 if(!/^[A-Z]{6}(?:\.[A-Z0-9]{1,6})?$/i.test(symbol))return error(400,'invalid_forex_cfd_symbol');
 const pairCandidate=normaliseFxPairCode(symbol);
 const catalog=await bitgetCfdRequest(env,'/api/v3/cfd/account/instruments',{fetchImpl});
 if(!catalog.ok){if(isFxPairCode(pairCandidate)&&FX_INTERVALS[interval])await recordProviderFailure(env,'bitget_cfd',pairCandidate,interval,Date.now()).catch(()=>false);return new Response(JSON.stringify({ok:false,error:catalog.error}),{status:catalog.status,headers:{'content-type':'application/json',...cors}});}
 const instrument=(catalog.payload.data||[]).find(x=>String(x.symbol||'')===symbol);
 if(!instrument||!isForexCfdInstrument(instrument)||!isEnabledCfdInstrument(instrument))return error(404,'forex_cfd_instrument_not_found');
 const result=await getBitgetCfdCandles(env,instrument.symbolCategory||symbol,interval,limit,
  endTime??Date.now(),{fetchImpl,cache:endTime===null});
 let historyPersisted=false;
 const pair=String(instrument.symbolCategory||symbol).toUpperCase();
 if(result.ok&&env?.LEDGER_DB?.prepare&&FX_INTERVALS[interval]) {
  try { await persistCandleObservations(env,pair,interval,'bitget_cfd',result.candles,Date.now()); historyPersisted=true; }
  catch { historyPersisted=false; }
 } else if(!result.ok&&isFxPairCode(pair)&&FX_INTERVALS[interval]) {
  await recordProviderFailure(env,'bitget_cfd',pair,interval,Date.now()).catch(()=>false);
 }
 return new Response(JSON.stringify(result.ok?{ok:true,...result,symbol,historyPersisted}:{ok:false,error:result.error||'cfd_candles_unavailable',count:result.count}),{status:result.ok?200:503,headers:{'content-type':'application/json','cache-control':'public, max-age=5',...cors}});
}
export function onRequestOptions({request,env}){return new Response(null,{status:204,headers:corsHeaders(request,env)});}
