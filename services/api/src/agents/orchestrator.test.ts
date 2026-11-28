import test from 'node:test';
import assert from 'node:assert/strict';
import {evaluateMarket} from './orchestrator.js';
test('waits for adequate history',()=>assert.equal(evaluateMarket('BTC/USD',Array(20).fill(100)),null));
test('flat market emits no signal',()=>assert.equal(evaluateMarket('BTC/USD',Array(40).fill(100)),null));
test('invalid prices are rejected',()=>assert.equal(evaluateMarket('BTC/USD',[...Array(30).fill(100),NaN]),null));
