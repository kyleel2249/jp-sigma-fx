import test from 'node:test';
import assert from 'node:assert/strict';
import {checkMove,findPosition,levelsForPosition,priceString} from './levels';
import type {Position} from './types';
const S=1e10;
const long:Position={id:'a',symbol:'BTCUSDT',side:'BUY',venue:'BINANCE',quantity_i:1,entry_price_i:100*S,stop_price_i:95*S,take_profit_i:110*S};
const short:Position={id:'b',symbol:'ETHUSDT',side:'SELL',quantity_i:1,entry_price_i:100*S,stop_price_i:105*S,take_profit_i:null};

test('levels come from scaled position fields',()=>{
  assert.deepEqual(levelsForPosition(long),[{key:'entry',price:100},{key:'stop',price:95},{key:'tp',price:110}]);
  assert.deepEqual(levelsForPosition(short).map(l=>l.key),['entry','stop']);
  assert.deepEqual(levelsForPosition(undefined),[]);
});
test('findPosition matches symbol and venue when known',()=>{
  assert.equal(findPosition([long,short],'BINANCE','BTCUSDT'),long);
  assert.equal(findPosition([long],'BITGET','BTCUSDT'),undefined);
  assert.equal(findPosition([short],'BITGET','ETHUSDT'),short);
});
test('priceString trims zeros',()=>{
  assert.equal(priceString(95),'95');assert.equal(priceString(95.5),'95.5');assert.equal(priceString(0.00001234),'0.00001234');
});
test('moves mirror the server rules',()=>{
  assert.equal(checkMove(long,'stop',97),null);
  assert.match(checkMove(long,'stop',90)!,/tightened/);
  assert.equal(checkMove(short,'stop',103),null);
  assert.match(checkMove(short,'stop',110)!,/tightened/);
  assert.equal(checkMove(long,'tp',120),null);
  assert.match(checkMove(long,'tp',99)!,/profit side/);
  assert.match(checkMove(short,'tp',101)!,/profit side/);
  assert.match(checkMove(long,'stop',NaN)!,/Invalid/);
});
