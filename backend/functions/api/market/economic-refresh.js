import { corsHeaders, error } from '../../_lib/http.js';
import { schedulerAuthorised } from '../../_lib/fx-history.js';
import { fetchEventIntelligence } from '../../_lib/event-intelligence.js';

export async function onRequestPost({request,env,nowMs}) {
  const cors=corsHeaders(request,env);
  if(!schedulerAuthorised(request,env)) return error(401,'unauthorized_scheduler');
  if(!env?.LEDGER_DB?.prepare) return error(503,'schedule_database_unavailable');
  const now=Number(nowMs)||Date.now();
  try {
    const scheduled=await env.LEDGER_DB.prepare("SELECT last_success_at,next_due_at FROM market_data_schedule WHERE task='economic_events'").first();
    if(Number(scheduled?.next_due_at)>now) {
      return Response.json({ok:true,skipped:true,nextDueAt:Number(scheduled.next_due_at),lastSuccessAt:Number(scheduled.last_success_at)||null},{headers:{'cache-control':'no-store',...cors}});
    }
    const result=await fetchEventIntelligence(env,new Date(now));
    const events=result?.economicEvents?.events||[];
    const nextReleaseAt=events.map(e=>Date.parse(e.time||'')).filter(t=>Number.isFinite(t)&&t>=now-30*60_000).sort((a,b)=>a-b)[0]||null;
    let nextDueAt=now+15*60_000;
    if(nextReleaseAt!=null) {
      nextDueAt=nextReleaseAt-now<=30*60_000?now+5*60_000:Math.min(nextDueAt,nextReleaseAt-30*60_000);
    }
    if(nextDueAt<=now) nextDueAt=now+5*60_000;
    const successfulProviders=Object.values(result?.providerHealth||{}).filter(x=>x==='ok').length;
    const providerCount=Object.keys(result?.providerHealth||{}).length;
    const status=result?.cached?'cached':successfulProviders===0?'error':successfulProviders<providerCount?'partial':'ok';
    if(successfulProviders===0) nextDueAt=now+5*60_000;
    const lastSuccessAt=result?.cached?(Number(scheduled?.last_success_at)||null):successfulProviders?now:(Number(scheduled?.last_success_at)||null);
    await env.LEDGER_DB.prepare(`INSERT INTO market_data_schedule(task,last_started_at,last_success_at,next_due_at,last_status,updated_at)
      VALUES('economic_events',?1,?2,?3,?4,?1)
      ON CONFLICT(task) DO UPDATE SET last_started_at=excluded.last_started_at,
      last_success_at=excluded.last_success_at,next_due_at=excluded.next_due_at,
      last_status=excluded.last_status,updated_at=excluded.updated_at`)
      .bind(now,lastSuccessAt,nextDueAt,status).run();
    return Response.json({ok:true,skipped:false,status,eventCount:events.length,nextReleaseAt,nextDueAt,providerHealth:result?.providerHealth||{}},
      {headers:{'cache-control':'no-store',...cors}});
  } catch(e) {
    await env.LEDGER_DB.prepare(`INSERT INTO market_data_schedule(task,last_started_at,next_due_at,last_status,updated_at)
      VALUES('economic_events',?1,?2,'error',?1)
      ON CONFLICT(task) DO UPDATE SET last_started_at=excluded.last_started_at,next_due_at=excluded.next_due_at,
      last_status='error',updated_at=excluded.updated_at`).bind(now,now+5*60_000).run().catch(()=>{});
    return error(502,'economic_refresh_failed');
  }
}
export function onRequestOptions({request,env}) {
  return new Response(null,{status:204,headers:corsHeaders(request,env)});
}
