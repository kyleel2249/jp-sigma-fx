import { corsHeaders, error } from '../../_lib/http.js';
import { schedulerAuthorised } from '../../_lib/fx-history.js';
import { FX_PAIRS, FX_INTERVALS } from '../../_lib/fx-feed.js';
import { INTERVAL_MS, validateCandles, closedCandles } from '../../_lib/feed-validation.js';
import { persistCandleObservations } from '../../_lib/fx-data-governance.js';

export async function onRequestPost({request,env,nowMs}) {
  const cors=corsHeaders(request,env);
  if(!schedulerAuthorised(request,env)) return error(401,'unauthorized_scheduler');
  if(!env?.LEDGER_DB?.prepare) return error(503,'history_database_unavailable');
  let body;try{body=await request.json();}catch{return error(400,'invalid_json');}
  const pair=String(body?.pair||'').toUpperCase(),timeframe=String(body?.timeframe||'');
  const provider=String(body?.provider||'twelve_data');
  if(!FX_PAIRS[pair]||!FX_INTERVALS[timeframe]) return error(400,'unsupported_pair_or_timeframe');
  if(!['twelve_data','alpha_vantage'].includes(provider)) return error(400,'unsupported_historical_provider');
  if(!Array.isArray(body?.candles)||body.candles.length===0||body.candles.length>5000) return error(400,'invalid_candle_batch');
  const now=Number(nowMs)||Date.now(),closed=closedCandles(body.candles,timeframe,now);
  if(closed.length!==body.candles.length) return error(400,'forming_or_future_candle_rejected');
  const verdict=validateCandles(closed,{interval:timeframe,minBars:1,now,ageOf:()=>0});
  if(!verdict.ok) return error(400,'invalid_candle_batch:'+verdict.reason);
  try {
    const stored=await persistCandleObservations(env,pair,timeframe,provider,closed,now);
    return Response.json({ok:true,pair,timeframe,provider,stored,firstAt:closed[0].t,lastAt:closed.at(-1).t},{headers:{'cache-control':'no-store',...cors}});
  }catch{return error(502,'historical_candles_not_saved');}
}
export function onRequestOptions({request,env}){return new Response(null,{status:204,headers:corsHeaders(request,env)});}
