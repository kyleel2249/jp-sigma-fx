import test from 'node:test';
import assert from 'node:assert/strict';
import {MAX_CACHE_KEYS,ageLabel,candleCacheKey,isCandleArray,isStale,parseCache,touchIndex,wrapCache} from './cache';

test('wrap and parse round-trip, rejecting corrupt or wrong-shaped data',()=>{
  const e=wrapCache([1,2,3],1000);
  const ok=(d:unknown):d is number[]=>Array.isArray(d);
  assert.deepEqual(parseCache(JSON.stringify(e),ok),e);
  assert.equal(parseCache('{not json',ok),null);
  assert.equal(parseCache(null,ok),null);
  assert.equal(parseCache(JSON.stringify({savedAt:'x',data:[1]}),ok),null);
  assert.equal(parseCache(JSON.stringify({savedAt:1,data:'no'}),ok),null);
});
test('age labels',()=>{
  assert.equal(ageLabel(10_000),'just now');
  assert.equal(ageLabel(5*60_000),'5m ago');
  assert.equal(ageLabel(3*3_600_000),'3h ago');
  assert.equal(ageLabel(3*86_400_000),'3d ago');
  assert.equal(ageLabel(NaN),'just now');
});
test('staleness',()=>{
  assert.equal(isStale({savedAt:0},1000,500),true);
  assert.equal(isStale({savedAt:0},400,500),false);
});
test('LRU index evicts the oldest keys beyond the cap',()=>{
  let index:string[]=[];
  const evicted:string[]=[];
  for(let i=0;i<MAX_CACHE_KEYS+3;i++){const r=touchIndex(index,'k'+i);index=r.index;evicted.push(...r.evict)}
  assert.equal(index.length,MAX_CACHE_KEYS);
  assert.deepEqual(evicted,['k0','k1','k2']);
  const again=touchIndex(index,'k5');
  assert.equal(again.index[0],'k5');assert.equal(again.evict.length,0);
});
test('candle cache validation and keys',()=>{
  const c={time:1,open:1,high:2,low:1,close:2,volume:3};
  assert.equal(isCandleArray([c,c]),true);
  assert.equal(isCandleArray([c]),false);
  assert.equal(isCandleArray([c,{...c,close:'x'}]),false);
  assert.equal(candleCacheKey('BINANCE','BTCUSDT','5m'),'cache:candles:BINANCE:BTCUSDT:5m');
});
