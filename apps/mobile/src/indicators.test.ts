import test from 'node:test';
import assert from 'node:assert/strict';
import {bollinger,ema,macd,rsi,seriesRange,vwap} from './indicators';
import type {Candle} from './chartMath';
const cd=(closes:number[],vol=1):Candle[]=>closes.map((c,i)=>({time:i,open:c,high:c,low:c,close:c,volume:vol}));
const near=(a:number|null,b:number,eps=1e-9)=>assert.ok(a!==null&&Math.abs(a-b)<eps,String(a)+' vs '+b);

test('ema seeds with the SMA and then smooths',()=>{
  const e=ema([1,2,3,4,5],3);
  assert.deepEqual(e.slice(0,2),[null,null]);
  near(e[2]!,2);near(e[3]!,3);near(e[4]!,4);
  assert.deepEqual(ema([1,2],5),[null,null]);
  near(ema([7,7,7,7,7,7],3)[5]!,7);
});
test('bollinger bands on a known series',()=>{
  const b=bollinger(cd(Array.from({length:20},(_,i)=>i+1)),20,2);
  near(b.mid[19]!,10.5);
  const sd=Math.sqrt((20*20-1)/12);
  near(b.upper[19]!,10.5+2*sd);near(b.lower[19]!,10.5-2*sd);
  assert.equal(b.mid[18],null);
  const flat=bollinger(cd(Array(25).fill(5)),20,2);
  near(flat.upper[24]!,5);near(flat.lower[24]!,5);
});
test('vwap weights by volume and ignores empty volume',()=>{
  const c=[{time:0,open:1,high:1,low:1,close:1,volume:0},{time:1,open:10,high:10,low:10,close:10,volume:1},{time:2,open:20,high:20,low:20,close:20,volume:3}];
  const v=vwap(c);
  assert.equal(v[0],null);near(v[1]!,10);near(v[2]!,17.5);
});
test('rsi bounds and warm-up',()=>{
  const up=rsi(cd(Array.from({length:30},(_,i)=>100+i)),14);
  assert.equal(up[13],null);near(up[14]!,100);near(up[29]!,100);
  const down=rsi(cd(Array.from({length:30},(_,i)=>200-i)),14);
  near(down[20]!,0);
  near(rsi(cd(Array(30).fill(50)),14)[20]!,50);
  const mixed=rsi(cd(Array.from({length:60},(_,i)=>100+Math.sin(i/2)*5)),14);
  for(const v of mixed)if(v!==null)assert.ok(v>=0&&v<=100);
});
test('macd of a constant series is zero and signal starts after warm-up',()=>{
  const m=macd(cd(Array(60).fill(10)));
  assert.equal(m.macd[24],null);near(m.macd[25]!,0);
  assert.equal(m.signal[25+7],null);near(m.signal[25+8]!,0);near(m.hist[59]!,0);
  const up=macd(cd(Array.from({length:80},(_,i)=>100+i)));
  assert.ok(up.macd[79]!>0);
  assert.ok(m.macd.length===60&&m.signal.length===60&&m.hist.length===60);
});
test('seriesRange ignores nulls',()=>{
  assert.deepEqual(seriesRange([[null,1,5],[3,null,9]],0,3),{min:1,max:9});
  assert.equal(seriesRange([[null,null]],0,2),null);
});
