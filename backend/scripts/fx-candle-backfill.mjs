import { marketDataPriority } from '../functions/_lib/fx-data-governance.js';
import { normalizeBitgetKlines } from '../functions/_lib/exchanges.js';
import { resolveSelectedSymbols } from './selected-pairs.mjs';
import { canonicalSymbol } from '../functions/_lib/trading-universe.js';
// Historical candles come from Bitget's public USDT-FUTURES endpoints (no key): the same perpetual contracts that orders
// are executed on. Bitget is the only market-data source for analysis, backtests, forward tests and strategy.
const PROVIDER='bitget_futures';
const BITGET='https://api.bitget.com';
const base=String(process.env.BACKEND_BASE_URL||'https://jp-bots.pages.dev').replace(/\/$/,'');
const token=String(process.env.DEPT_RUNNER_TOKEN||'').trim();
if(token.length<32) throw new Error('DEPT_RUNNER_TOKEN is required');
// Selected pairs only: history is downloaded for the pairs selected in the app and for no other pair. There is no default list,
// and an unreadable selection stops the job (resolveSelectedSymbols throws) instead of widening it.
const pairCode=contract=>{const head=canonicalSymbol(contract).replace(/USDT$/,'');return head.length===3&&head!=='USD'?head+'USD':head;};
const selectedPairs=[...new Set((await resolveSelectedSymbols()).symbols.map(pairCode))];
if(!selectedPairs.length){console.log('No pairs are selected. Nothing was downloaded.');process.exit(0);}
// 1m history is intentionally not archived; live 1m market data remains available to the scanner.
const frames={'5m':'5m','15m':'15m','1h':'1H'};
const ms={'5m':300000,'15m':900000,'1h':3600000};
const PAGE=200,MAX_PAGES=25;   // 25 pages x 200 bars = at most 5000 bars per range, the ingest endpoint's batch limit
const sleep=t=>new Promise(resolve=>setTimeout(resolve,t));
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
    const e=new Error(`http_${r.status}:${String(data?.msg||data?.message||data?.error||data?.code||raw||'upstream_error').slice(0,180)}`);
    e.status=r.status;e.retryAfterSeconds=Number(r.headers.get('retry-after'))||null;throw e;
  }
  return data;
}
/** Closed Bitget candles of one pair and timeframe inside [range.from, range.to], newest page first, returned oldest first. */
async function providerRange(pair,timeframe,granularity,range,now){
  const symbol=pair+'USDT',barMs=ms[timeframe],to=range.to??(now-barMs),out=new Map();
  let end=to+barMs;   // history pages hold bars that opened before endTime
  for(let page=0;page<MAX_PAGES;page++){
    const url=`${BITGET}/api/v2/mix/market/history-candles?`+new URLSearchParams({symbol,productType:'USDT-FUTURES',granularity,endTime:String(end),limit:String(PAGE)});
    let body;
    try{body=await json(url);}finally{await sleep(150);}
    if(body?.code!=='00000') throw Object.assign(new Error('provider_error:'+String(body?.msg||'invalid_payload').slice(0,160)),{status:body?.code==='429'?429:undefined});
    const bars=normalizeBitgetKlines(body)||[];
    if(!bars.length) break;
    for(const c of bars) if(c.t+barMs<=now&&c.t<=to&&(range.from==null||c.t>=range.from)) out.set(c.t,c);
    const oldest=bars[0].t;
    if(oldest>=end) break;
    end=oldest;
    if(bars.length<PAGE||(range.from!=null&&oldest<=range.from)) break;
  }
  return [...out.values()].sort((a,b)=>a.t-b.t);
}
async function pauseProvider(retryAt,reason){
  return json(base+'/api/market/data-backfill',{method:'POST',headers:{'content-type':'application/json','x-gold-scheduler-token':token},
    body:JSON.stringify({provider:PROVIDER,pauseUntil:retryAt,reason})});
}
async function ingest(pair,timeframe,candles,historyComplete=false,oldestAt=null){
  return json(base+'/api/market/data-backfill',{method:'POST',headers:{'content-type':'application/json','x-gold-scheduler-token':token},
    body:JSON.stringify({pair,timeframe,provider:PROVIDER,candles,historyComplete,oldestAt})});
}
const schedule=await json(base+`/api/market/data-backfill?provider=${PROVIDER}`,{headers:{'x-gold-scheduler-token':token}});
const providerPaused=schedule.paused===true;
const healthByFrame={},pairs=new Set(selectedPairs);
// Decided from the clock before any history is read, so a deferred run costs the database almost nothing.
const marketDataTier=marketDataPriority(new Date()).marketDataTier;
const majorSessionActive=marketDataTier==='high'||marketDataTier==='critical';
let stored=0,skipped=0,failed=0,historyCompleteCount=0,rateLimited=providerPaused;
if(majorSessionActive) console.log('::notice::Historical backfill deferred during the London/New York trading session to preserve live market-data capacity.');
else if(providerPaused) console.log(JSON.stringify({provider:PROVIDER,paused:true,retryAt:schedule.retryAt,reason:schedule.reason}));
else {
  for(const timeframe of Object.keys(frames)) {
    const health=await json(base+'/api/market/data-health?'+new URLSearchParams({timeframe}),{headers:{'x-gold-scheduler-token':token}});
    if(health.ok!==true||!Array.isArray(health.reports)) throw new Error('data_health_unavailable:'+timeframe);
    healthByFrame[timeframe]=new Map(health.reports.map(report=>[report.pair,report]));
  }
  pairsLoop: for(const pair of pairs) for(const [timeframe,granularity] of Object.entries(frames)){
    try{
      const report=healthByFrame[timeframe]?.get(pair);
      if(!report) throw new Error('pair_report_missing:'+timeframe);
      const now=Date.now(),provider=report?.providers?.find(p=>p.provider===PROVIDER);
      const last=Number(provider?.lastAt)||0,oldest=Number(provider?.historicalBackfill?.oldestAt)||Number(provider?.firstAt)||0;
      const complete=provider?.historicalBackfill?.complete===true;
      const ranges=[];
      if(!last){
        if(!complete) ranges.push({kind:'initial',from:null,to:now-ms[timeframe]});
      }else{
        if(!complete&&oldest){
          const width=MAX_PAGES*PAGE*ms[timeframe];
          ranges.push({kind:'older',from:Math.max(0,oldest-width),to:oldest-ms[timeframe]});
        }
        for(const gap of (report?.missingRanges||[]).slice(0,10)) ranges.push({kind:'gap',from:Number(gap.from),to:Number(gap.to)});
        if(now-(last+ms[timeframe])>=2*ms[timeframe]) ranges.push({kind:'incremental',from:last+ms[timeframe],to:now-ms[timeframe]});
      }
      if(!ranges.length){skipped++;continue;}
      let pairStored=0,pairCalls=0;
      for(const range of ranges){
        if(range.from!=null&&range.to<range.from) continue;
        const candles=await providerRange(pair,timeframe,granularity,range,now);pairCalls++;
        if(!candles.length){
          // An empty older-page response means Bitget's archive for this contract is exhausted: close the cursor.
          if(range.kind==='older'){
            const state=await ingest(pair,timeframe,[],true,oldest||null);
            if(!state.ok) throw new Error('backfill_state_rejected');
            historyCompleteCount++;
            console.log(JSON.stringify({pair,timeframe,provider:PROVIDER,historyComplete:true,reason:'older_page_exhausted'}));
          } else if(range.kind==='initial') {
            console.log(JSON.stringify({pair,timeframe,provider:PROVIDER,emptyInitial:true,historyComplete:false,reason:'provider_returned_no_initial_history'}));
          }
          continue;
        }
        const result=await ingest(pair,timeframe,candles,false);
        if(!result.ok) throw new Error('ingest_rejected');
        pairStored+=result.stored;
      }
      stored+=pairStored;
      if(pairStored||pairCalls) console.log(JSON.stringify({pair,timeframe,stored:pairStored,providerCalls:pairCalls,oldestAt:oldest||null,historyComplete:complete}));
      else skipped++;
    }catch(error){
      if(error?.status===429){
        rateLimited=true;
        const message=String(error.message||error).slice(0,200);
        const retryAt=Date.now()+Math.max(60_000,(Number(error.retryAfterSeconds)||300)*1000);
        await pauseProvider(retryAt,message).catch(e=>console.log('::warning::Could not persist the Bitget backfill cooldown: '+String(e.message||e).slice(0,120)));
        console.log(JSON.stringify({pair,timeframe,rateLimited:true,retryAt,error:message}));
        console.log('::warning::Bitget rate limit reached. Backfill paused persistently until the cooldown expires.');
        break pairsLoop;
      }
      if(deferrable(error)) throw error;
      failed++;console.log(JSON.stringify({pair,timeframe,error:String(error.message||error).slice(0,200)}));
    }
  }
}
console.log(JSON.stringify({provider:PROVIDER,stored,skipped,failed,historyCompleteCount,rateLimited}));
if(failed) process.exitCode=1;
