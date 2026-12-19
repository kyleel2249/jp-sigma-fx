import { corsHeaders, error } from '../../_lib/http.js';
import { schedulerAuthorised } from '../../_lib/fx-history.js';
import { FX_INTERVALS, BITGET_PROVIDER } from '../../_lib/fx-feed.js';
import { INTERVAL_MS, validateCandles, closedCandles } from '../../_lib/feed-validation.js';
import { persistCandleObservations, isFxPairCode, normaliseFxPairCode } from '../../_lib/fx-data-governance.js';

// Bitget USDT-FUTURES candles are the only history that may be stored.
const HISTORICAL_PROVIDERS = [BITGET_PROVIDER];

export async function onRequestGet({request,env,nowMs}) {
  const cors=corsHeaders(request,env);
  if(!schedulerAuthorised(request,env)) return error(401,'unauthorized_scheduler');
  if(!env?.LEDGER_DB?.prepare) return error(503,'history_database_unavailable');
  const provider=new URL(request.url).searchParams.get('provider')||BITGET_PROVIDER;
  if(!HISTORICAL_PROVIDERS.includes(provider)) return error(400,'unsupported_historical_provider');
  const now=Number(nowMs)||Date.now();
  try {
    const row=await env.LEDGER_DB.prepare('SELECT next_due_at,last_status FROM market_data_schedule WHERE task=?1')
      .bind('fx_backfill_'+provider).first();
    const retryAt=Number(row?.next_due_at)||0;
    return Response.json({ok:true,provider,paused:retryAt>now,retryAt:retryAt||null,reason:row?.last_status||null},
      {headers:{'cache-control':'no-store',...cors}});
  } catch { return error(502,'backfill_schedule_unavailable'); }
}

export async function onRequestPost({request,env,nowMs}) {
  const cors=corsHeaders(request,env);
  if(!schedulerAuthorised(request,env)) return error(401,'unauthorized_scheduler');
  if(!env?.LEDGER_DB?.prepare) return error(503,'history_database_unavailable');
  let body;try{body=await request.json();}catch{return error(400,'invalid_json');}
  const provider=String(body?.provider||BITGET_PROVIDER);
  if(body?.pauseUntil!=null||body?.clearPause===true) {
    if(!HISTORICAL_PROVIDERS.includes(provider)) return error(400,'unsupported_historical_provider');
    const now=Number(nowMs)||Date.now(),retryAt=body.clearPause===true?now:Number(body.pauseUntil);
    if(!Number.isFinite(retryAt)||retryAt<now||retryAt>now+31*86400000) return error(400,'invalid_backfill_pause');
    try {
      await env.LEDGER_DB.prepare(`INSERT INTO market_data_schedule(task,last_started_at,next_due_at,last_status,updated_at)
        VALUES(?1,?2,?3,?4,?2) ON CONFLICT(task) DO UPDATE SET last_started_at=excluded.last_started_at,
        next_due_at=excluded.next_due_at,last_status=excluded.last_status,updated_at=excluded.updated_at`)
        .bind('fx_backfill_'+provider,now,retryAt,body.clearPause===true?'ready':String(body.reason||'provider_quota_pause').slice(0,120)).run();
      if(body.clearPause===true) await env.LEDGER_DB.prepare('DELETE FROM fx_provider_holds WHERE provider=?1').bind(provider).run();
      else {
        const rawReason=String(body.reason||'').toLowerCase();
        const holdReason=/for the day|per day|daily|credits?.*(used|limit)|(used|limit).*credits?/.test(rawReason)?'daily_quota':/premium endpoint/.test(rawReason)?'plan':'rate_limit';
        await env.LEDGER_DB.prepare(`INSERT INTO fx_provider_holds(provider,reason,until_ms) VALUES(?1,?2,?3)
          ON CONFLICT(provider) DO UPDATE SET reason=excluded.reason,until_ms=MAX(fx_provider_holds.until_ms,excluded.until_ms)`)
          .bind(provider,holdReason,retryAt).run();
      }
      return Response.json({ok:true,provider,paused:retryAt>now,retryAt:retryAt||null},{headers:{'cache-control':'no-store',...cors}});
    } catch { return error(502,'backfill_schedule_not_saved'); }
  }
  const pair=normaliseFxPairCode(body?.pair),timeframe=String(body?.timeframe||'');
  if(!isFxPairCode(pair)||!FX_INTERVALS[timeframe]) return error(400,'unsupported_pair_or_timeframe');
  if(!HISTORICAL_PROVIDERS.includes(provider)) return error(400,'unsupported_historical_provider');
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
