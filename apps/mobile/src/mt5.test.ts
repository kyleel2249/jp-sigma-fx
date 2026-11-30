import test from 'node:test';
import assert from 'node:assert/strict';
import {applyMt5Update,checkMt5Move,isValidMt5Symbol,mt5Levels,newClientOrderId,suggestStops,type Mt5Position} from './mt5';
import {formatPrice,type Candle} from './chartMath';

const c=(time:number,close=1):Candle=>({time,open:1,high:2,low:0.5,close,volume:1});
const position:Mt5Position={ticket:'1',symbol:'EURUSD',side:'BUY',volume:0.1,openPrice:1.1,currentPrice:1.101,stopLoss:1.098,takeProfit:1.104,profit:10,digits:5,fromBot:true};

test('broker symbol names',()=>{
  for(const s of ['EURUSD','XAUUSD.m','US30.cash','#AAPL','eurusd_i'])assert.ok(isValidMt5Symbol(s),s);
  for(const s of ['','a b','x/y','a?b=1','x'.repeat(33)])assert.ok(!isValidMt5Symbol(s),s);
});
test('latest-candle polls merge, append and detect gaps',()=>{
  const list=[c(0),c(60),c(120)];
  const same=applyMt5Update(list,[c(60),c(120,1.5),c(180)],60);
  assert.equal(same.reload,false);assert.deepEqual(same.candles.map(x=>x.time),[0,60,120,180]);assert.equal(same.candles[2]!.close,1.5);
  assert.equal(applyMt5Update(list,[c(180)],60).reload,false);
  assert.equal(applyMt5Update(list,[c(600),c(660)],60).reload,true);
  assert.equal(applyMt5Update(list,[c(90),c(150)],60).reload,true,'shifted time base');
  assert.equal(applyMt5Update([],[c(1)],60).candles.length,1);
  assert.equal(applyMt5Update(list,[],60).candles,list);
});
test('levels and drag rules',()=>{
  assert.deepEqual(mt5Levels(position).map(l=>l.key),['entry','stop','tp']);
  assert.equal(mt5Levels({...position,stopLoss:null,takeProfit:null}).length,1);
  assert.equal(checkMt5Move(position,'stop',1.099),null);
  assert.match(checkMt5Move(position,'stop',1.097)!,/tightened/);
  assert.match(checkMt5Move(position,'stop',1.102)!,/loss side/);
  assert.match(checkMt5Move(position,'tp',1.1)!,/profit side/);
  assert.equal(checkMt5Move({...position,side:'SELL',stopLoss:1.104,takeProfit:1.09},'stop',1.103),null);
});
test('suggestions, ids and broker precision',()=>{
  assert.deepEqual(suggestStops('BUY',1.1,5),{stop:'1.09670',target:'1.10495'});
  assert.match(newClientOrderId(),/^[A-Za-z0-9_-]{8,64}$/);
  assert.equal(formatPrice(1.08543,5),'1.08543');
  assert.equal(formatPrice(1.08543),'1.0854');
});
