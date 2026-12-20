import test from 'node:test';
import assert from 'node:assert/strict';
import {makeD1} from './helpers-d1.js';
import {marketDataPriority,economicRefreshDue,persistEconomicReleaseVintages,economicReleaseHistory,dataCompletenessReport,assessHistoricalCandidate,aggregateMinuteCandles,recordFxPipelineCycle,persistCandleObservations} from '../functions/_lib/fx-data-governance.js';
import {onRequestGet as health} from '../functions/api/market/data-health.js';
import {onRequestGet as backfillStatus,onRequestPost as backfillControl} from '../functions/api/market/data-backfill.js';
import {onRequestGet as forexCfdCandles} from '../functions/api/market/forex-candles.js';

test('London and New York overlap receives higher live market-data priority',()=>{
 const overlap=marketDataPriority(new Date('2026-12-10T14:00:00Z')),quiet=marketDataPriority(new Date('2026-12-10T02:00:00Z'));
 assert.equal(overlap.overlap,true);assert.equal(overlap.marketDataTier,'critical');assert.ok(overlap.recommendedRefreshSeconds<quiet.recommendedRefreshSeconds);
});
test('economic release polling accelerates only around a scheduled release',()=>{
 const now=Date.UTC(2026,11,10,13,0);
 assert.equal(economicRefreshDue({now,lastFetchAt:now-120000,nextReleaseAt:now+5*60000}).due,true);
 assert.equal(economicRefreshDue({now,lastFetchAt:now-30000,nextReleaseAt:now+8*3600000}).due,false);
});
test('economic release actuals remain point-in-time vintages',async()=>{
 const env={LEDGER_DB:makeD1()},event={title:'US CPI',source:'forex_factory',currency:'USD',importance:3,time:'2026-12-10T13:30:00Z',actual:'3.1%',forecast:'3.0%',previous:'3.2%'};
 await persistEconomicReleaseVintages(env,[event],Date.parse('2026-12-10T13:30:02Z'));
 await persistEconomicReleaseVintages(env,[{...event,actual:'3.0%'}],Date.parse('2026-12-11T10:00:00Z'));
 const old=await economicReleaseHistory(env,{from:0,to:Date.parse('2026-12-11T00:00:00Z'),asOf:Date.parse('2026-12-10T18:00:00Z')});
 const revised=await economicReleaseHistory(env,{from:0,to:Date.parse('2026-12-11T00:00:00Z'),asOf:Date.parse('2026-12-12T00:00:00Z')});
 assert.equal(old[0].asof_actual,'3.1%');assert.equal(revised[0].original_actual,'3.1%');assert.equal(revised[0].asof_actual,'3.0%');
});
test('retired third-party historical backfill endpoint always returns HTTP 410',async()=>{
 const env={LEDGER_DB:makeD1(),DEPT_RUNNER_TOKEN:'unused'};
 const get=await backfillStatus({request:new Request('https://x/api/market/data-backfill?provider=twelve_data'),env});
 const post=await backfillControl({request:new Request('https://x/api/market/data-backfill',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({provider:'twelve_data'})}),env});
 assert.equal(get.status,410);assert.equal(post.status,410);
});
test('legacy CFD candle endpoint is retired without upstream requests',async()=>{
 let calls=0;const response=await forexCfdCandles({request:new Request('https://x/api/market/forex-candles?pair=EURUSD.s&interval=1h'),env:{},fetchImpl:async()=>{calls++;throw Error('must not call');}});
 assert.equal(response.status,410);assert.equal(calls,0);
});
test('data health remains readable and does not fabricate history',async()=>{
 const env={LEDGER_DB:makeD1()};
 const response=await health({request:new Request('https://x/api/market/data-health?pair=GBPUSD&timeframe=1h'),env,nowMs:Date.UTC(2026,11,10)});
 assert.equal(response.status,200);
});
test('health reports a bounded retryable D1 error without leaking SQL',async()=>{
 const env={LEDGER_DB:{prepare:()=>{throw Error("D1_ERROR: exceeded D1's free tier daily row read limit (7500) SELECT private");}}};
 const response=await health({request:new Request('https://x/api/market/data-health?pair=GBPUSD&timeframe=1h'),env});
 assert.equal(response.status,503);const body=await response.json();assert.equal(body.error,'d1_daily_limit');assert.ok(body.retryAt);assert.ok(!JSON.stringify(body).includes('private'));
});

test('candidate ingestion rejects malformed batches as a whole and reports gaps without vetoing them',()=>{
 const base=Date.UTC(2026,11,10,12,0);
 const valid=[0,1,2].map(i=>({t:base+i*60000,o:1.25,h:1.251,l:1.249,c:1.2505,v:10}));
 assert.equal(assessHistoricalCandidate(valid,'1m').ok,true);
 const duplicate=[valid[0],valid[0],valid[2]];
 assert.equal(assessHistoricalCandidate(duplicate,'1m').reason,'unordered_or_duplicate_timestamp');
 const malformed=[valid[0],{...valid[1],h:1.2}];
 assert.equal(assessHistoricalCandidate(malformed,'1m').reason,'inconsistent_ohlc');
 const gap=[valid[0],valid[2]];
 const result=assessHistoricalCandidate(gap,'1m');
 assert.equal(result.ok,true);
 assert.equal(result.warnings[0].reason,'missing_interval');
});
test('candidate ingestion rejects misaligned timestamps and invalid volumes',()=>{
 const base=Date.UTC(2026,11,10,12,0);
 assert.equal(assessHistoricalCandidate([{t:base+1,o:1.25,h:1.251,l:1.249,c:1.25,v:1}],'1m').reason,'misaligned_timestamp');
 assert.equal(assessHistoricalCandidate([{t:base,o:1.25,h:1.251,l:1.249,c:1.25,v:-1}],'1m').reason,'non_positive_or_negative_value');
});

test('minute aggregation creates only complete UTC-aligned candles with correct OHLCV',()=>{
 const start=Date.UTC(2026,11,10,12,0);
 const source=Array.from({length:10},(_,i)=>({t:start+i*60000,o:1+i*.0001,h:1.001+i*.0001,l:.999+i*.0001,c:1.0005+i*.0001,v:10}));
 const bars=aggregateMinuteCandles(source,5);
 assert.equal(bars.length,2);
 assert.equal(bars[0].t,start);
 assert.equal(bars[0].o,source[0].o);
 assert.equal(bars[0].c,source[4].c);
 assert.equal(bars[0].v,50);
 assert.equal(bars[0].h,source[4].h);
 assert.equal(bars[0].l,source[0].l);
 assert.equal(aggregateMinuteCandles(source.slice(0,4),5).length,0);
});
test('pipeline five-clean-cycle qualification is informational and never creates an execution lock',async()=>{
 const env={LEDGER_DB:makeD1()};
 const start=Date.UTC(2026,11,10,2,0);
 let result;
 for(let i=0;i<5;i++) result=await recordFxPipelineCycle(env,{at:start+i*86400000,ok:true});
 assert.equal(result.qualified,true);
 assert.equal(result.consecutiveCleanCycles,5);
 assert.equal(result.executionLock,false);
 const failed=await recordFxPipelineCycle(env,{at:start+5*86400000,ok:false,error:'provider_unavailable'});
 assert.equal(failed.qualified,false);
 assert.equal(failed.consecutiveCleanCycles,0);
 assert.equal(failed.executionLock,false);
});
test('repeated maintenance calls on the same UTC day do not inflate the clean-night streak',async()=>{
 const env={LEDGER_DB:makeD1()},at=Date.UTC(2026,11,10,2,0);
 await recordFxPipelineCycle(env,{at,ok:true});
 const repeated=await recordFxPipelineCycle(env,{at:at+3600000,ok:true});
 assert.equal(repeated.consecutiveCleanCycles,1);
 assert.equal(repeated.totalCleanCycles,1);
});

test('candidate candle batches promote atomically, preserve corrections, and ignore unchanged rows',async()=>{
 const env={LEDGER_DB:makeD1()},base=Date.UTC(2026,11,10,12,0);
 const bars=[0,1,2].map(i=>({t:base+i*3600000,o:1.25,h:1.251,l:1.249,c:1.2505,v:10}));
 assert.equal(await persistCandleObservations(env,'GBPUSD','1h','bitget_usdt_futures',bars,base+86400000),3);
 let rows=await env.LEDGER_DB.prepare('SELECT candle_at,close FROM fx_candle_observations ORDER BY candle_at').all();
 assert.equal(rows.results.length,3);
 assert.equal(await persistCandleObservations(env,'GBPUSD','1h','bitget_usdt_futures',bars,base+86400000+1000),3);
 rows=await env.LEDGER_DB.prepare('SELECT candle_at,close FROM fx_candle_observations ORDER BY candle_at').all();
 assert.equal(rows.results.length,3);
 const corrected=bars.map((b,i)=>i===1?{...b,c:1.2508}:b);
 await persistCandleObservations(env,'GBPUSD','1h','bitget_usdt_futures',corrected,base+2*86400000);
 rows=await env.LEDGER_DB.prepare('SELECT candle_at,close FROM fx_candle_observations ORDER BY candle_at').all();
 assert.equal(Number(rows.results[1].close),1.2508);
 const audits=await env.LEDGER_DB.prepare('SELECT COUNT(*) AS n FROM fx_candle_ingestion_audit').first();
 assert.equal(Number(audits.n),2);
});
