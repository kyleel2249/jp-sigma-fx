import { marketDataPriority } from '../functions/_lib/fx-data-governance.js';
import { resolveSelectedSymbols } from './selected-pairs.mjs';
import { canonicalSymbol } from '../functions/_lib/trading-universe.js';
const base=String(process.env.BACKEND_BASE_URL||'https://jp-bots.pages.dev').replace(/\/$/,'');
const apiKey=String(process.env.TWELVE_DATA_API_KEY||'').trim();
const alphaKey=String(process.env.ALPHAVANTAGE_API_KEY||'').trim();
const alphaPremium=String(process.env.ALPHAVANTAGE_FX_INTRADAY_PREMIUM||'').toLowerCase()==='true';
const token=String(process.env.DEPT_RUNNER_TOKEN||'').trim();
if(!apiKey||token.length<32) throw new Error('TWELVE_DATA_API_KEY and DEPT_RUNNER_TOKEN are required');
// Selected pairs only: history is downloaded for the pairs selected in the app and for no other pair. There is no default list,
// and an unreadable selection stops the job (resolveSelectedSymbols throws) instead of widening it.
const pairCode=contract=>{const head=canonicalSymbol(contract).replace(/USDT$/,'');return head.length===3&&head!=='USD'?head+'USD':head;};
const selectedPairs=[...new Set((await resolveSelectedSymbols()).symbols.map(pairCode))];
if(!selectedPairs.length){console.log('No pairs are selected. Nothing was downloaded.');process.exit(0);}
// 1m history is intentionally not archived; live 1m market data remains available to the scanner.
const frames={'5m':'5min','15m':'15min','1h':'1h'};
const ms={'5m':300000,'15m':900000,'1h':3600000};
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const stamp=t=>new Date(t).toISOString().replace('T',' ').slice(0,19);
// A spent database allowance resets at 00:00 UTC. That is a deferral to report, not a failed run.
const deferrable=e=>/d1_daily_limit|d1_read_budget_exhausted/i.test(String(e?.message||e));
process.on('uncaughtException',e=>{
  if(deferrable(e)){console.log('::warning::Backfill deferred: the D1 daily allowance is spent; it resumes after the 00:00 UTC reset.');process.exit(0);}
  console.error(e);process.exit(1);
});
async function json(url,init){
  const r=await fetch(url,{...init,signal:init?.signal||AbortSignal.timeout(30000)});
  const raw=await r.text();let data=null;try{data=raw?JSON.parse(raw):null;}catch{}
  if(!r.ok){
    const e=new Error(`http_${r.status}:${String(data?.message||data?.error||data?.code||raw||'upstream_error').slice(0,180)}`);
    e.status=r.status;e.retryAfterSeconds=Number(r.headers.get('retry-after'))||null;throw e;
  }
  return data;
}
async function providerRange(pair,interval,apiInterval,range,now){
  const params=new URLSearchParams({symbol:pair.replace(/([A-Z]{3})([A-Z]{3})/,'$1/$2'),interval:apiInterval,timezone:'UTC',outputsize:'5000',apikey:apiKey});
  if(range.from!=null) params.set('start_date',stamp(range.from));
  params.set('end_date',stamp(range.to??(now-ms[interval])));
  let payload;
  try{payload=await json('https://api.twelvedata.com/time_series?'+params);}finally{await sleep(15000);}
  if(payload.status==='error'||!Array.isArray(payload.values)) throw new Error(String(payload.message||'invalid_provider_payload'));
  return payload.values.map(r=>({t:Date.parse(r.datetime.includes('T')?r.datetime:r.datetime.replace(' ','T')+'Z'),o:Number(r.open),h:Number(r.high),l:Number(r.low),c:Number(r.close),v:Number(r.volume)||0}))
    .filter(c=>Number.isFinite(c.t)&&c.t+ms[interval]<=now&&(range.from==null||c.t>=range.from)&&(range.to==null||c.t<=range.to))
    .sort((a,b)=>a.t-b.t);
}
function alphaTimeToUtc(value,timeZone) {
  const raw=String(value);
  if(raw.includes('T')||/Z$|[+-]\d{2}:?\d{2}$/.test(raw)) return Date.parse(raw);
  const m=raw.match(/^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})(?::(\d{2}))?$/);
  if(!m) return Date.parse(raw+'Z');
  const naive=Date.UTC(Number(m[1]),Number(m[2])-1,Number(m[3]),Number(m[4]),Number(m[5]),Number(m[6]||0));
  const parts=new Intl.DateTimeFormat('en-US',{timeZone:timeZone||'US/Eastern',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}).formatToParts(new Date(naive));
  const p=Object.fromEntries(parts.filter(x=>x.type!=='literal').map(x=>[x.type,Number(x.value)]));
  const represented=Date.UTC(p.year,p.month-1,p.day,p.hour,p.minute,p.second);
  return naive-(represented-naive);
}
async function alphaVantageFull(pair,now) {
  const params=new URLSearchParams({function:'FX_INTRADAY',from_symbol:pair.slice(0,3),to_symbol:pair.slice(3,6),interval:'60min',outputsize:'full',apikey:alphaKey});
  let payload;
  try{payload=await json('https://www.alphavantage.co/query?'+params);}finally{await sleep(15000);}
  const meta=payload?.['Meta Data']||{};
  const seriesKey=Object.keys(payload||{}).find(k=>k.startsWith('Time Series FX ('));
  const series=seriesKey?payload[seriesKey]:null;
  if(!series||typeof series!=='object') throw new Error(String(payload?.Information||payload?.Note||payload?.['Error Message']||'alpha_vantage_intraday_unavailable').slice(0,180));
  const timeZone=meta['6. Time Zone']||meta['5. Time Zone']||'US/Eastern';
  return Object.entries(series).map(([time,r])=>({t:alphaTimeToUtc(time,timeZone),o:Number(r['1. open']),h:Number(r['2. high']),l:Number(r['3. low']),c:Number(r['4. close']),v:0}))
    .filter(c=>Number.isFinite(c.t)&&c.t+ms['1h']<=now).sort((a,b)=>a.t-b.t);
}
async function pauseProvider(provider,retryAt,reason){
  return json(base+'/api/market/data-backfill',{method:'POST',headers:{'content-type':'application/json','x-gold-scheduler-token':token},
    body:JSON.stringify({provider,pauseUntil:retryAt,reason})});
}
async function ingest(pair,timeframe,provider,candles,historyComplete=false,oldestAt=null){
  return json(base+'/api/market/data-backfill',{method:'POST',headers:{'content-type':'application/json','x-gold-scheduler-token':token},
    body:JSON.stringify({pair,timeframe,provider,candles,historyComplete,oldestAt})});
}
const schedule=await json(base+'/api/market/data-backfill?provider=twelve_data',{headers:{'x-gold-scheduler-token':token}});
const providerPaused=schedule.paused===true;
const healthByFrame={},pairs=new Set(selectedPairs);
// Decided from the clock before any history is read, so a deferred run costs the database almost nothing.
let marketDataTier=marketDataPriority(new Date()).marketDataTier;
const majorSessionActive=marketDataTier==='high'||marketDataTier==='critical';
for(const timeframe of majorSessionActive?[]:Object.keys(frames)) {
  const health=await json(base+'/api/market/data-health?'+new URLSearchParams({timeframe}),{headers:{'x-gold-scheduler-token':token}});
  if(health.ok!==true||!Array.isArray(health.reports)) throw new Error('data_health_unavailable:'+timeframe);
  healthByFrame[timeframe]=new Map(health.reports.map(report=>[report.pair,report]));
}
let stored=0,skipped=0,failed=0,historyCompleteCount=0,rateLimited=providerPaused;
if(majorSessionActive&&!providerPaused) {
  const now=new Date(),next=new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth(),now.getUTCDate(),22,23));
  if(next.getTime()<=now.getTime()) next.setUTCDate(next.getUTCDate()+1);
  await pauseProvider('twelve_data',next.getTime(),'deferred_for_london_new_york_market_session');
  console.log(JSON.stringify({provider:'twelve_data',paused:true,retryAt:next.getTime(),reason:'major_fx_session_priority',marketDataTier}));
}
if(providerPaused) console.log(JSON.stringify({provider:'twelve_data',paused:true,retryAt:schedule.retryAt,reason:schedule.reason}));
if(!providerPaused&&!majorSessionActive) {
pairsLoop: for(const pair of pairs) for(const [timeframe,apiInterval] of Object.entries(frames)){
  try{
    const report=healthByFrame[timeframe]?.get(pair);
    if(!report) throw new Error('pair_report_missing:'+timeframe);
    const now=Date.now(),provider=report?.providers?.find(p=>p.provider==='twelve_data');
    const last=Number(provider?.lastAt)||0,oldest=Number(provider?.historicalBackfill?.oldestAt)||Number(provider?.firstAt)||0;
    const complete=provider?.historicalBackfill?.complete===true;
    const ranges=[];
    if(!last){
      if(!complete) ranges.push({kind:'initial',from:null,to:now-ms[timeframe]});
    }else{
      if(!complete&&oldest){
        const width=5000*ms[timeframe];
        ranges.push({kind:'older',from:Math.max(0,oldest-width),to:oldest-ms[timeframe]});
      }
      for(const gap of (report?.missingRanges||[]).slice(0,10)) ranges.push({kind:'gap',from:Number(gap.from),to:Number(gap.to)});
      if(now-(last+ms[timeframe])>=2*ms[timeframe]) ranges.push({kind:'incremental',from:last+ms[timeframe],to:now-ms[timeframe]});
    }
    if(!ranges.length){skipped++;continue;}
    let pairStored=0,pairCalls=0;
    for(const range of ranges){
      if(range.from!=null&&range.to<range.from) continue;
      const candles=await providerRange(pair,timeframe,apiInterval,range,now);pairCalls++;
      if(!candles.length){
        // An empty initial response is not proof that the provider's archive is exhausted.
        // Only an empty older-page response closes the provider-specific historical cursor.
        if(range.kind==='older'){
          const state=await ingest(pair,timeframe,'twelve_data',[],true,oldest||null);
          if(!state.ok) throw new Error('backfill_state_rejected');
          historyCompleteCount++;
          console.log(JSON.stringify({pair,timeframe,provider:'twelve_data',historyComplete:true,reason:'older_page_exhausted'}));
        } else if(range.kind==='initial') {
          console.log(JSON.stringify({pair,timeframe,provider:'twelve_data',emptyInitial:true,historyComplete:false,reason:'provider_returned_no_initial_history'}));
        }
        continue;
      }
      const result=await ingest(pair,timeframe,'twelve_data',candles,false);
      if(!result.ok) throw new Error('ingest_rejected');
      pairStored+=result.stored;
    }
    stored+=pairStored;
    if(pairStored||pairCalls) console.log(JSON.stringify({pair,timeframe,stored:pairStored,providerCalls:pairCalls,oldestAt:oldest||null,historyComplete:complete}));
    else skipped++;
  }catch(error){
    if(error?.status===429){
      rateLimited=true;
      const message=String(error.message||error).slice(0,200),dailyQuota=/for the day|per day|daily (api )?limit|(?:api )?credits?.{0,40}(?:limit|used)|(?:limit|used).{0,40}(?:api )?credits?/i.test(message);
      const retryAt=dailyQuota?(Math.floor(Date.now()/86400000)+1)*86400000:Date.now()+Math.max(60_000,(Number(error.retryAfterSeconds)||300)*1000);
      await pauseProvider('twelve_data',retryAt,message).catch(e=>console.log('::warning::Could not persist Twelve Data backfill cooldown: '+String(e.message||e).slice(0,120)));
      console.log(JSON.stringify({pair,timeframe,rateLimited:true,dailyQuota,retryAt,error:message}));
      console.log("::warning::Twelve Data quota/rate limit reached. Backfill paused persistently; no further candles will be requested until the provider cooldown expires.");
      break pairsLoop;
    }
    if(deferrable(error)) throw error;
    failed++;console.log(JSON.stringify({pair,timeframe,error:String(error.message||error).slice(0,200)}));
  }
}
}

if(rateLimited&&alphaKey&&alphaPremium&&!majorSessionActive) {
  for(const pair of pairs) {
    try {
      const report=healthByFrame['1h']?.get(pair);
      const alpha=report?.providers?.find(p=>p.provider==='alpha_vantage');
      if(alpha?.historicalBackfill?.complete===true){skipped++;continue;}
      const candles=await alphaVantageFull(pair,Date.now());
      if(!candles.length) {
        skipped++;
        console.log(JSON.stringify({pair,timeframe:'1h',provider:'alpha_vantage',emptyInitial:true,historyComplete:false,reason:'provider_returned_no_closed_history'}));
        continue;
      }
      const result=await ingest(pair,'1h','alpha_vantage',candles,true);
      if(!result.ok) throw new Error('alpha_ingest_rejected');
      stored+=result.stored;
      const completed=await ingest(pair,'1h','alpha_vantage',[],true,result.firstAt||candles[0]?.t||null);
      if(!completed.ok) throw new Error('alpha_history_completion_rejected');
      console.log(JSON.stringify({pair,timeframe:'1h',provider:'alpha_vantage',stored:result.stored,historyComplete:true}));
    } catch(error) {
      const message=String(error.message||error).slice(0,200);
      console.log(JSON.stringify({pair,timeframe:'1h',provider:'alpha_vantage',error:message}));
      if(/premium endpoint/i.test(message)){
        console.log('::warning::Alpha Vantage FX_INTRADAY requires a premium plan. This provider is disabled for backfill until ALPHAVANTAGE_FX_INTRADAY_PREMIUM=true is backed by an eligible plan.');
        break;
      }
      if(error?.status===429){console.log('::warning::Alpha Vantage quota reached; remaining alternate-provider history will resume after quota reset.');break;}
      failed++;
    }
  }
} else if(rateLimited&&(!alphaKey||!alphaPremium||majorSessionActive)) {
  console.log(majorSessionActive?'::notice::Historical backfill deferred during the London/New York trading session to preserve live market-data capacity.':'::warning::No eligible premium Alpha Vantage intraday fallback is enabled; Twelve Data backfill will resume when its persisted provider cooldown expires.');
}
console.log(JSON.stringify({stored,skipped,failed,historyCompleteCount,rateLimited,alphaFallback:rateLimited&&!!alphaKey&&alphaPremium}));
if(failed) process.exitCode=1;
