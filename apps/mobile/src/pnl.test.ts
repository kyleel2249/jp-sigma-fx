import test from 'node:test';
import assert from 'node:assert/strict';
import {unrealizedPnl} from './pnl';
const S=1e10;
const long={venue:'BINANCE',symbol:'BTCUSDT',side:'BUY',quantity_i:2*S,entry_price_i:100*S};
const short={venue:'BITGET',symbol:'ETHUSDT',side:'SELL',quantity_i:3*S,entry_price_i:50*S};
test('long and short marked to the latest tick',()=>{
  const ticks=[{provider:'BINANCE',symbol:'BTCUSDT',price_i:105*S},{provider:'BITGET',symbol:'ETHUSDT',price_i:48*S}];
  assert.equal(unrealizedPnl([long],ticks),10);
  assert.equal(unrealizedPnl([short],ticks),6);
  assert.equal(unrealizedPnl([long,short],ticks),16);
});
test('losses are negative; missing ticks and wrong venue are ignored',()=>{
  assert.equal(unrealizedPnl([long],[{provider:'BINANCE',symbol:'BTCUSDT',price_i:90*S}]),-20);
  assert.equal(unrealizedPnl([long],[]),0);
  assert.equal(unrealizedPnl([long],[{provider:'BITGET',symbol:'BTCUSDT',price_i:200*S}]),0);
  assert.equal(unrealizedPnl([],[]),0);
});
