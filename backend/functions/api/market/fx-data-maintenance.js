import { corsHeaders, error, log } from '../../_lib/http.js';
import { schedulerAuthorised } from '../../_lib/scheduler-auth.js';
import { bitgetFetch } from '../../_lib/bitget.js';
import { bitgetHistoryKlinesUrl, normalizeBitgetKlines } from '../../_lib/exchanges.js';
import { assessHistoricalCandidate, persistCandleObservations, recordFxPipelineCycle } from '../../_lib/fx-data-governance.js';

const DAY=86400000;
const utcDay=(ms)=>Math.floor(ms/DAY)*DAY;

/**
 * POST /api/market/fx-data-maintenance
 * Daily, best-effort historical correction pass. Re-fetches the previous UTC day and the UTC day seven days ago.
 * This route is observability/reconciliation only: no qualification state is consulted by live feed or execution.
 */
export async function onRequestPost({request,env,nowMs,fetchImpl}) {
  const cors=corsHeaders(request,env),now=Number(nowMs)||Date.now();
  if(!schedulerAuthorised(request,env)) return error(401,'scheduler_unauthorised');
  if(!env?.LEDGER_DB?.prepare) return error(503,'history_database_unavailable');
  const get=bitgetFetch(env,fetchImpl||fetch),days=[utcDay(now)-DAY,utcDay(now)-7*DAY];
  const outcomes=[];
  try {
    for(const start of days) {
      const end=start+DAY-1;
      const url=bitgetHistoryKlinesUrl({symbol:'GBPUSDUSDT',interval:'1h',limit:200,endTime:end});
      const response=await get(url);
      if(!response.ok) throw new Error('bitget_history_http_'+response.status);
      const payload=await response.json().catch(()=>null),all=normalizeBitgetKlines(payload);
      if(!all) throw new Error('bitget_history_invalid_payload');
      const candles=all.filter(c=>c.t>=start&&c.t<start+DAY);
      const verdict=assessHistoricalCandidate(candles,'1h');
      if(!verdict.ok || candles.length<12) throw new Error('historical_day_validation_failed:'+new Date(start).toISOString().slice(0,10)+':'+(verdict.reason||'insufficient_candles'));
      const persisted=await persistCandleObservations(env,'GBPUSD','1h','bitget_usdt_futures',candles,now);
      outcomes.push({date:new Date(start).toISOString().slice(0,10),candles:candles.length,persisted});
    }
    const qualification=await recordFxPipelineCycle(env,{at:now,ok:true});
    return Response.json({ok:true,pair:'GBPUSDUSDT',provider:'bitget_usdt_futures',timeframe:'1h',outcomes,qualification,executionLock:false,
      note:'Historical reconciliation and qualification are informational. They do not gate live data or trade execution.'},
      {headers:{'cache-control':'no-store',...cors}});
  } catch(e) {
    const reason=String(e?.message||e).slice(0,240);
    try { await recordFxPipelineCycle(env,{at:now,ok:false,error:reason}); } catch {}
    log('fx_data_maintenance_failed',{reason});
    // Maintenance failure is reported but does not modify the active dataset or live execution configuration.
    return Response.json({ok:false,error:'historical_reconciliation_failed',reason,executionLock:false,
      note:'Existing accepted history and live Bitget feed remain available; no execution lock was applied.'},
      {status:502,headers:{'cache-control':'no-store',...cors}});
  }
}
export function onRequestOptions({request,env}) { return new Response(null,{status:204,headers:corsHeaders(request,env)}); }
