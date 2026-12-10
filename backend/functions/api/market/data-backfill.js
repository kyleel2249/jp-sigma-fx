import { corsHeaders, error } from '../../_lib/http.js';
import { schedulerAuthorised } from '../../_lib/fx-history.js';
import { FX_PAIRS, FX_INTERVALS } from '../../_lib/fx-feed.js';
import { INTERVAL_MS, validateCandles, closedCandles } from '../../_lib/feed-validation.js';
import { persistCandleObservations, isFxPairCode, normaliseFxPairCode } from '../../_lib/fx-data-governance.js';

export async function onRequestPost({request,env,nowMs}) {
  const cors=corsHeaders(request,env);
  if(!schedulerAuthorised(request,env)) return error(401,'unauthorized_scheduler');
  if(!env?.LEDGER_DB?.prepare) return error(503,'history_database_unavailable');
  let body;try{body=await request.json();}catch{return error(400,'invalid_json');}
  const pair=normaliseFxPairCode(body?.pair),timeframe=String(body?.timeframe||'');
  const provider=String(body?.provider||'twelve_data');
  if(!isFxPairCode(pair)||!FX_INTERVALS[timeframe]) return error(400,'unsupported_pair_or_timeframe');
  if(!['twelve_data','alpha_vantage'].includes(provider)) return error(400,'unsupported_historical_provider');
  const now=Number(nowMs)||Date.now();
  if(body?.historyComplete===true && (!Array.isArray(body?.candles)||body.candles.length===0)) {
    try {
      await env.LEDGER_DB.prepare(`INSERT OR IGNORE INTO fx_pair_provider_stats(pair,timeframe,provider,successes,failures,updated_at)
        VALUES(?1,?2,?3,0,0,?4)`).bind(pair,timeframe,provider,now).run();
      await env.LEDGER_DB.prepare(`INSERT INTO fx_history_backfill_state(pair,timeframe,provider,oldest_at,complete,updated_at)
        VALUES(?1,?2,?3,?4,1,?5) ON CONFLICT(pair,timeframe,provider) DO UPDATE SET
        complete=1,updated_at=excluded.updated_at,oldest_at=COALESCE(fx_history_backfill_state.oldest_at,excluded.oldest_at)`)
        .bind(pair,timeframe,provider,Number(body.oldestAt)||null,now).run();
      return Response.json({ok:true,pair,timeframe,provider,stored:0,historyComplete:true},{headers:{'cache-control':'no-store',...cors}});
    }catch{return error(502,'backfill_state_not_saved');}
  }
  if(!Array.isArray(body?.candles)||body.candles.length===0||body.candles.length>5000) return error(400,'invalid_candle_batch');
  const closed=closedCandles(body.candles,timeframe,now);
  if(closed.length!==body.candles.length) return error(400,'forming_or_future_candle_rejected');
  const verdict=validateCandles(closed,{interval:timeframe,minBars:1,now,ageOf:()=>0});
  if(!verdict.ok) return error(400,'invalid_candle_batch:'+verdict.reason);
  try {
    const stored=await persistCandleObservations(env,pair,timeframe,provider,closed,now);
    const oldestAt=Math.min(...closed.map(c=>Number(c.t)));
    const historyComplete=body?.historyComplete===true?1:0;
    await env.LEDGER_DB.prepare(`INSERT INTO fx_history_backfill_state(pair,timeframe,provider,oldest_at,complete,updated_at)
      VALUES(?1,?2,?3,?4,?5,?6) ON CONFLICT(pair,timeframe,provider) DO UPDATE SET
      oldest_at=MIN(COALESCE(fx_history_backfill_state.oldest_at,excluded.oldest_at),excluded.oldest_at),
      complete=MAX(fx_history_backfill_state.complete,excluded.complete),updated_at=excluded.updated_at`).bind(pair,timeframe,provider,oldestAt,historyComplete,now).run();
    return Response.json({ok:true,pair,timeframe,provider,stored,firstAt:oldestAt,lastAt:Math.max(...closed.map(c=>Number(c.t)))},{headers:{'cache-control':'no-store',...cors}});
  }catch{return error(502,'historical_candles_not_saved');}
}
export function onRequestOptions({request,env}){return new Response(null,{status:204,headers:corsHeaders(request,env)});}
