import test from 'node:test';
import assert from 'node:assert/strict';
import { makeD1 } from './helpers-d1.js';
import { marketDataPriority,economicRefreshDue,persistCandleObservations,persistEconomicReleaseVintages,economicReleaseHistory,dataCompletenessReport,compareSpotProviderCandles } from '../functions/_lib/fx-data-governance.js';
import { onRequestGet as health } from '../functions/api/market/data-health.js';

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
