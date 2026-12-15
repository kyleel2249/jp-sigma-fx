import test from 'node:test';
import assert from 'node:assert/strict';
import { makeD1 } from './helpers-d1.js';
import { marketDataPriority,economicRefreshDue,persistCandleObservations,persistEconomicReleaseVintages,economicReleaseHistory,dataCompletenessReport,compareSpotProviderCandles,isFxPairCode } from '../functions/_lib/fx-data-governance.js';
import { onRequestGet as health } from '../functions/api/market/data-health.js';
import { onRequestGet as backfillStatus, onRequestPost as backfillControl } from '../functions/api/market/data-backfill.js';
import { onRequestGet as forexCfdCandles } from '../functions/api/market/forex-candles.js';

test('session scheduler increases market-data priority during London/New York overlap',()=>{
  const overlap=marketDataPriority(new Date('2026-12-10T14:00:00Z'));
  const quiet=marketDataPriority(new Date('2026-12-10T02:00:00Z'));
  assert.equal(overlap.overlap,true); assert.equal(overlap.marketDataTier,'critical');
  assert.ok(overlap.recommendedRefreshSeconds<quiet.recommendedRefreshSeconds);
});
test('economic release polling accelerates only around the scheduled release',()=>{
  const now=Date.UTC(2026,11,10,13,0);
  assert.equal(economicRefreshDue({now,lastFetchAt:now-120000,nextReleaseAt:now+5*60000}).due,true);
  assert.equal(economicRefreshDue({now,lastFetchAt:now-30000,nextReleaseAt:now+8*3600000}).due,false);
});
test('candles are persisted by provider and never collapse independent price observations',async()=>{
  const env={LEDGER_DB:makeD1()};
  const candles=[{t:1000,o:1,h:1.1,l:.9,c:1,v:4},{t:2000,o:1.01,h:1.11,l:.91,c:1.02,v:5}];
  await persistCandleObservations(env,'EURUSD','1h','twelve_data',candles,5000);
  await persistCandleObservations(env,'EURUSD','1h','alpha_vantage',candles.map(c=>({...c,c:c.c+.0001})),6000);
  const rows=env.LEDGER_DB._raw.prepare('SELECT COUNT(*) AS n FROM fx_candle_observations').get();
  assert.equal(rows.n,4);
  const parity=await compareSpotProviderCandles(env,'EURUSD','1h','twelve_data',candles,0.5);
  assert.equal(parity.ok,false); assert.equal(parity.compared,2);
  const report=await dataCompletenessReport(env,'EURUSD','1h',7000);
  assert.equal(report.providers.length,2); assert.equal(report.coverage.candles,2);
});

test('large historical candle batches are persisted in bounded D1 statements',async()=>{
  const env={LEDGER_DB:makeD1()};
  const candles=Array.from({length:205},(_,i)=>({t:Date.UTC(2026,0,1)+i*3600000,o:1,h:1.01,l:.99,c:1,v:1}));
  const stored=await persistCandleObservations(env,'EURUSD','1h','twelve_data',candles,Date.UTC(2026,0,10));
  assert.equal(stored,205);
  assert.equal(env.LEDGER_DB._raw.prepare('SELECT COUNT(*) AS n FROM fx_candle_observations').get().n,205);
});

test('economic release original and revised actuals remain separate point-in-time vintages',async()=>{
  const env={LEDGER_DB:makeD1()},release='2026-12-10T13:30:00Z';
  const event={title:'US CPI',source:'forex_factory',currency:'USD',importance:3,time:release,actual:'3.1%',forecast:'3.0%',previous:'3.2%'};
  await persistEconomicReleaseVintages(env,[event],Date.parse('2026-12-10T13:30:02Z'));
  await persistEconomicReleaseVintages(env,[{...event,actual:'3.0%'}],Date.parse('2026-12-11T10:00:00Z'));
  const rows=await economicReleaseHistory(env,{from:0,to:Date.parse('2026-12-11T00:00:00Z'),asOf:Date.parse('2026-12-10T18:00:00Z')});
  assert.equal(rows.length,1); assert.equal(rows[0].original_actual,'3.1%'); assert.equal(rows[0].asof_actual,'3.1%');
  const revised=await economicReleaseHistory(env,{from:0,to:Date.parse('2026-12-11T00:00:00Z'),asOf:Date.parse('2026-12-12T00:00:00Z')});
  assert.equal(revised[0].original_actual,'3.1%'); assert.equal(revised[0].asof_actual,'3.0%'); assert.equal(revised[0].vintages,2);
});
test('pair health endpoint returns all reports without touching upstream APIs',async()=>{
  const env={LEDGER_DB:makeD1()};
  const r=await health({request:new Request('https://x/api/market/data-health?pair=EURUSD&timeframe=1h'),env,nowMs:Date.UTC(2026,11,10)});
  assert.equal(r.status,200); assert.equal((await r.json()).report.status,'no_history');
});


test('live Bitget CFD candle retrieval persists venue-specific history without blending spot prices',async()=>{
  const env={LEDGER_DB:makeD1(),BITGET_BASE_URL:'https://api.bitget.com',BITGET_API_KEY:'test-key',
    BITGET_SECRET_KEY:'test-secret',BITGET_API_PASSPHRASE:'test-passphrase'};
  const now=Date.now(),step=3600000,last=Math.floor(now/step)*step-step;
  const rows=Array.from({length:25},(_,i)=>{const t=last-(24-i)*step;return [String(t),'1.1000','1.1010','1.0990','1.1005'];});
  let fetchCalls=0;
  const fetchImpl=async(url)=>{
    fetchCalls++;
    const path=new URL(url).pathname;
    if(path.endsWith('/api/v3/cfd/account/instruments')) return new Response(JSON.stringify({code:'00000',data:[{symbol:'EURUSD.s',symbolCategory:'EURUSD',enable:'2'}]}));
    if(path.endsWith('/api/v3/cfd/market/history-candlestick')) return new Response(JSON.stringify({code:'00000',data:rows}));
    throw new Error('unexpected_bitget_endpoint:'+path);
  };
  const response=await forexCfdCandles({request:new Request('https://x/api/market/forex-candles?pair=EURUSD.s&interval=1h&limit=25&endTime='+now),env,fetchImpl});
  assert.equal(response.status,200);
  const payload=await response.json();
  assert.equal(payload.historyPersisted,true);
  assert.equal(payload.provider,'bitget-cfd');
  const stored=env.LEDGER_DB._raw.prepare("SELECT provider,COUNT(*) AS n FROM fx_candle_observations WHERE pair='EURUSD' GROUP BY provider").get();
  assert.equal(stored.provider,'bitget_cfd');
  assert.equal(stored.n,25);
  assert.equal(env.LEDGER_DB._raw.prepare("SELECT COUNT(*) AS n FROM fx_candle_observations WHERE provider='twelve_data'").get().n,0);
  const cached=await forexCfdCandles({request:new Request('https://x/api/market/forex-candles?pair=EURUSD.s&interval=1h&limit=25&endTime='+now),env,fetchImpl:async()=>{throw new Error('upstream_should_not_be_called');}});
  assert.equal(cached.status,200);
  assert.equal((await cached.json()).cached,true);
  assert.equal(fetchCalls,2);
});


test('data governance accepts and reports additional selected fiat FX pairs',async()=>{
  assert.equal(isFxPairCode('GHSJPY'),true);
  assert.equal(isFxPairCode('EURUSD.s'),true);
  assert.equal(isFxPairCode('BTCUSD'),false);
  const env={LEDGER_DB:makeD1()};
  const candles=[{t:Date.UTC(2026,11,10,8),o:180,h:181,l:179,c:180.5,v:0}];
  await persistCandleObservations(env,'GHSJPY','1h','bitget_cfd',candles,Date.UTC(2026,11,10,9));
  const response=await health({request:new Request('https://x/api/market/data-health?timeframe=1h'),env,nowMs:Date.UTC(2026,11,10,10)});
  assert.equal(response.status,200);
  const reports=(await response.json()).reports;
  const report=reports.find(x=>x.pair==='GHSJPY');
  assert.ok(report);
  assert.equal(report.providers[0].provider,'bitget_cfd');
  assert.equal(report.coverage.candles,1);
});


test('historical backfill provider cooldown persists across Worker invocations',async()=>{
  const token='backfill-scheduler-token-'.padEnd(48,'x'),env={LEDGER_DB:makeD1(),DEPT_RUNNER_TOKEN:token};
  const post=async(body,nowMs)=>backfillControl({request:new Request('https://x/api/market/data-backfill',{
    method:'POST',headers:{'content-type':'application/json','x-gold-scheduler-token':token},body:JSON.stringify(body)}),env,nowMs});
  const saved=await post({provider:'twelve_data',pauseUntil:20000,reason:'daily_quota'},10000);
  assert.equal(saved.status,200);
  const headers={'x-gold-scheduler-token':token};
  const paused=await backfillStatus({request:new Request('https://x/api/market/data-backfill?provider=twelve_data',{headers}),env,nowMs:15000});
  assert.equal((await paused.json()).paused,true);
  const resumed=await backfillStatus({request:new Request('https://x/api/market/data-backfill?provider=twelve_data',{headers}),env,nowMs:25000});
  assert.equal((await resumed.json()).paused,false);
  const cleared=await post({provider:'twelve_data',clearPause:true},25000);
  assert.equal(cleared.status,200);
});

test('health reads a bounded recent window but still reports the true first candle', async () => {
  const env = { LEDGER_DB: makeD1() };
  const hour = 3600000, now = Date.UTC(2026, 10, 10);
  const candle = (t) => ({ t, o: 1, h: 1.01, l: .99, c: 1, v: 1 });
  await persistCandleObservations(env, 'EURUSD', '1h', 'twelve_data', [candle(now - 5000 * hour), candle(now - 2 * hour), candle(now - hour)], now);
  const report = await dataCompletenessReport(env, 'EURUSD', '1h', now);
  assert.equal(report.coverage.candles, 2);
  assert.equal(report.coverage.firstAt, now - 5000 * hour);
  assert.equal(report.providers[0].firstAt, now - 5000 * hour);
  assert.equal((await dataCompletenessReport(env, 'EURUSD', '1h', now, { full: true })).coverage.candles, 3);
});

test('a spent D1 allowance is reported as a retryable 503 without query text', async () => {
  const env = { LEDGER_DB: { prepare: () => { throw new Error("D1_ERROR: exceeded D1's free tier daily row read limit (7500) SELECT secret"); } } };
  const response = await health({ request: new Request('https://x/api/market/data-health?pair=EURUSD&timeframe=1h'), env });
  assert.equal(response.status, 503);
  const body = await response.json();
  assert.equal(body.error, 'd1_daily_limit');
  assert.ok(body.retryAt);
  assert.ok(!JSON.stringify(body).includes('secret'));
});
