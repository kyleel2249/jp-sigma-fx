import { corsHeaders, error, log } from '../../_lib/http.js';
import { d1LimitResponse } from '../../_lib/d1-guard.js';
import { schedulerAuthorised } from '../../_lib/scheduler-auth.js';
import { fetchEventIntelligence } from '../../_lib/event-intelligence.js';
import { fetchFredVintageHistory } from '../../_lib/macro-news-intelligence.js';

async function saveSchedule(env,task,now,lastSuccessAt,nextDueAt,status) {
  await env.LEDGER_DB.prepare(`INSERT INTO market_data_schedule(task,last_started_at,last_success_at,next_due_at,last_status,updated_at)
    VALUES(?1,?2,?3,?4,?5,?2)
    ON CONFLICT(task) DO UPDATE SET last_started_at=excluded.last_started_at,
    last_success_at=excluded.last_success_at,next_due_at=excluded.next_due_at,
    last_status=excluded.last_status,updated_at=excluded.updated_at`)
    .bind(task,now,lastSuccessAt,nextDueAt,status).run();
}

export async function onRequestPost({request,env,nowMs}) {
  const cors=corsHeaders(request,env);
  if(!schedulerAuthorised(request,env)) return error(401,'unauthorized_scheduler');
  if(!env?.LEDGER_DB?.prepare) return error(503,'schedule_database_unavailable');
  const now=Number(nowMs)||Date.now();
  try {
    const [eventSchedule,fredSchedule]=await Promise.all([
      env.LEDGER_DB.prepare("SELECT last_success_at,next_due_at,last_status FROM market_data_schedule WHERE task='economic_events'").first(),
      env.LEDGER_DB.prepare("SELECT last_success_at,next_due_at,last_status FROM market_data_schedule WHERE task='fred_vintages'").first(),
    ]);
    const eventDue=!Number(eventSchedule?.next_due_at)||Number(eventSchedule.next_due_at)<=now;
    const fredDue=!Number(fredSchedule?.next_due_at)||Number(fredSchedule.next_due_at)<=now;
    if(!eventDue&&!fredDue) {
      return Response.json({ok:true,skipped:true,nextDueAt:Math.min(Number(eventSchedule.next_due_at),Number(fredSchedule.next_due_at)),
        lastSuccessAt:Math.max(Number(eventSchedule.last_success_at)||0,Number(fredSchedule.last_success_at)||0)||null},
        {headers:{'cache-control':'no-store',...cors}});
    }

    let eventResult=null,fredResult=null,eventNextDue=Number(eventSchedule?.next_due_at)||now+15*60_000;
    let fredNextDue=Number(fredSchedule?.next_due_at)||now+24*60*60_000;
    const errors={};

    if(eventDue) {
      try {
        eventResult=await fetchEventIntelligence(env,new Date(now));
        const events=eventResult?.economicEvents?.events||[];
        const nextReleaseAt=events.map(e=>Date.parse(e.time||'')).filter(t=>Number.isFinite(t)&&t>=now-30*60_000).sort((a,b)=>a-b)[0]||null;
        eventNextDue=now+15*60_000;
        if(nextReleaseAt!=null) eventNextDue=nextReleaseAt-now<=30*60_000?now+5*60_000:Math.min(eventNextDue,nextReleaseAt-30*60_000);
        if(eventNextDue<=now) eventNextDue=now+5*60_000;
        const good=Object.values(eventResult?.providerHealth||{}).some(x=>x==='ok');
        if(!good) eventNextDue=now+5*60_000;
        const last=eventResult?.cached?(Number(eventSchedule?.last_success_at)||null):good?now:(Number(eventSchedule?.last_success_at)||null);
        await saveSchedule(env,'economic_events',now,last,eventNextDue,good?(eventResult.cached?'cached':'ok'):'error');
      } catch(e) {
        errors.economicEvents=String(e?.message||e).slice(0,160);
        eventNextDue=now+5*60_000;
        await saveSchedule(env,'economic_events',now,Number(eventSchedule?.last_success_at)||null,eventNextDue,'error');
      }
    }

    if(fredDue) {
      try {
        fredResult=await fetchFredVintageHistory(env,new Date(now));
        const good=fredResult.status==='ok'||fredResult.status==='partial';
        fredNextDue=now+(good||fredResult.status==='not_configured'?24*60*60_000:6*60*60_000);
        const last=fredResult.cached?(Number(fredSchedule?.last_success_at)||null):good?now:(Number(fredSchedule?.last_success_at)||null);
        await saveSchedule(env,'fred_vintages',now,last,fredNextDue,fredResult.cached?'cached':fredResult.status);
      } catch(e) {
        errors.fred=String(e?.message||e).slice(0,160);
        fredNextDue=now+6*60*60_000;
        await saveSchedule(env,'fred_vintages',now,Number(fredSchedule?.last_success_at)||null,fredNextDue,'error');
      }
    }

    const providerHealth={...(eventResult?.providerHealth||{}),fred:fredResult?.status||(fredDue?'error':fredSchedule?.last_status||'not_due')};
    const successfulProviders=Object.values(providerHealth).filter(x=>x==='ok'||x==='partial').length;
    const providerCount=Object.keys(providerHealth).length;
    const status=successfulProviders===0?'error':successfulProviders<providerCount?'partial':'ok';
    const eventCount=(eventResult?.economicEvents?.events||[]).length;
    const fredRows=Number(fredResult?.rows)||0;
    return Response.json({ok:true,skipped:false,status,eventCount,fredRows,fredStored:Number(fredResult?.stored)||0,
      fredCached:fredResult?.cached===true,nextDueAt:Math.min(eventNextDue,fredNextDue),providerHealth,
      providerErrors:{...(eventResult?.providerErrors||{}),fred:fredResult?.failedSeries||[]},errors},
      {headers:{'cache-control':'no-store',...cors}});
  } catch(e) {
    const limit=d1LimitResponse(e,now,cors); if(limit) return limit;
    const message=String(e?.message||e);
    log('economic_refresh_failed',{message:message.slice(0,200)});
    if(/no such table/i.test(message)) return error(503,'schedule_migration_required');
    return error(502,'economic_refresh_failed');
  }
}
export function onRequestOptions({request,env}) {
  return new Response(null,{status:204,headers:corsHeaders(request,env)});
}
