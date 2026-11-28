import test from 'node:test';
import assert from 'node:assert/strict';
import {evaluateStrategy} from './orchestrator.js';
test('waits for adequate market history',()=>assert.equal(evaluateStrategy('trend','BTC/USD',Array(20).fill(100)),null));
test('flat market emits no trend signal',()=>assert.equal(evaluateStrategy('trend','BTC/USD',Array(40).fill(100)),null));
test('invalid prices are rejected',()=>assert.equal(evaluateStrategy('trend','BTC/USD',[...Array(30).fill(100),NaN]),null));
test('momentum strategy detects persistent positive movement',()=>{const p=evaluateStrategy('momentum','BTC/USD',Array.from({length:30},(_,i)=>100+i*.2));assert.equal(p?.side,'BUY');assert.ok((p?.takeProfit??0)>(p?.entry??0))});
