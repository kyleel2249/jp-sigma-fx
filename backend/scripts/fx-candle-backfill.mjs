const base=String(process.env.BACKEND_BASE_URL||'https://jp-bots.pages.dev').replace(/\/$/,'');
const apiKey=String(process.env.TWELVE_DATA_API_KEY||'').trim();
const token=String(process.env.GOLD_SCHEDULER_TOKEN||'').trim();
if(!apiKey||token.length<32) throw new Error('TWELVE_DATA_API_KEY and GOLD_SCHEDULER_TOKEN are required');
const pairs=['AUDUSD','EURUSD','GBPUSD','NZDUSD','USDCAD','USDCHF','USDJPY','GBPJPY','EURGBP','EURJPY','AUDCAD'];
const frames={'1m':'1min','5m':'5min','15m':'15min','1h':'1h'};
const ms={'1m':60000,'5m':300000,'15m':900000,'1h':3600000};
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const stamp=t=>new Date(t).toISOString().replace('T',' ').slice(0,19);
async function json(url,init){const r=await fetch(url,init);const data=await r.json().catch(()=>null);if(!r.ok)throw new Error('http_'+r.status);return data;}
let stored=0,skipped=0,failed=0;
for(const pair of pairs) for(const [timeframe,interval] of Object.entries(frames)){
  try{
    const health=await json(base+'/api/market/data-health?'+new URLSearchParams({pair,timeframe}));
    const report=health.report,now=Date.now(),last=Number(report?.coverage?.lastAt)||0;
    if(last&&now-(last+ms[timeframe])<ms[timeframe]*2){skipped++;continue;}
    const params=new URLSearchParams({symbol:pair.replace(/([A-Z]{3})([A-Z]{3})/,'$1/$2'),interval,timezone:'UTC',outputsize:'5000',apikey:apiKey});
    if(last) params.set('start_date',stamp(last+ms[timeframe]));
    params.set('end_date',stamp(now-ms[timeframe]));
    const payload=await json('https://api.twelvedata.com/time_series?'+params);
    if(payload.status==='error'||!Array.isArray(payload.values)) throw new Error(String(payload.message||'invalid_provider_payload'));
    const candles=payload.values.map(r=>({t:Date.parse(r.datetime.includes('T')?r.datetime:r.datetime.replace(' ','T')+'Z'),o:Number(r.open),h:Number(r.high),l:Number(r.low),c:Number(r.close),v:Number(r.volume)||0}))
      .filter(c=>Number.isFinite(c.t)&&c.t+ms[timeframe]<=now).sort((a,b)=>a.t-b.t);
    if(!candles.length){skipped++;continue;}
    const result=await json(base+'/api/market/data-backfill',{method:'POST',headers:{'content-type':'application/json','x-gold-scheduler-token':token},body:JSON.stringify({pair,timeframe,provider:'twelve_data',candles})});
    if(!result.ok) throw new Error('ingest_rejected');
    stored+=result.stored;
    console.log(JSON.stringify({pair,timeframe,stored:result.stored,firstAt:result.firstAt,lastAt:result.lastAt}));
    await sleep(8000); // stay inside the documented low-tier Twelve Data request budget
  }catch(error){failed++;console.log(JSON.stringify({pair,timeframe,error:String(error.message||error).slice(0,160)}));}
}
console.log(JSON.stringify({stored,skipped,failed}));
if(failed) process.exitCode=1;
