import test from 'node:test';
import assert from 'node:assert/strict';
import {mt5StateLabel,newMt5ClientOrderId,parseMt5Draft,type Mt5Draft} from './mt5Form';

const base:Mt5Draft={symbol:'EURUSD',side:'BUY',volume:'0.01',stopLoss:'1.09',takeProfit:''};

test('accepts a valid BUY and omits an empty take-profit',()=>{
  const r=parseMt5Draft(base,1.1);
  assert.equal(r.ok,true);
  if(r.ok){assert.deepEqual(r.payload,{symbol:'EURUSD',side:'BUY',volume:0.01,stopLoss:1.09});assert.equal('takeProfit' in r.payload,false)}
});

test('includes take-profit when given',()=>{
  const r=parseMt5Draft({...base,takeProfit:'1.12'},1.1);
  assert.equal(r.ok&&r.payload.takeProfit,1.12);
});

test('requires a stop-loss and valid numbers',()=>{
  assert.equal(parseMt5Draft({...base,stopLoss:''}).ok,false);
  assert.equal(parseMt5Draft({...base,stopLoss:'abc'}).ok,false);
  assert.equal(parseMt5Draft({...base,volume:'0'}).ok,false);
  assert.equal(parseMt5Draft({...base,volume:'-1'}).ok,false);
  assert.equal(parseMt5Draft({...base,volume:'1e3'}).ok,false);
  assert.equal(parseMt5Draft({...base,takeProfit:'x'}).ok,false);
});

test('rejects bad symbols',()=>{
  for(const symbol of ['','EU','EUR/USD','EURUSD;x','A'.repeat(30)])assert.equal(parseMt5Draft({...base,symbol}).ok,false,symbol);
  assert.equal(parseMt5Draft({...base,symbol:'EURUSD.m'}).ok,true);
});

test('checks stop and target sides against the current price',()=>{
  assert.equal(parseMt5Draft({...base,stopLoss:'1.11'},1.1).ok,false);
  assert.equal(parseMt5Draft({...base,side:'SELL',stopLoss:'1.09'},1.1).ok,false);
  assert.equal(parseMt5Draft({...base,side:'SELL',stopLoss:'1.11',takeProfit:'1.2'},1.1).ok,false);
  assert.equal(parseMt5Draft({...base,side:'SELL',stopLoss:'1.11',takeProfit:'1.08'},1.1).ok,true);
  assert.equal(parseMt5Draft({...base,takeProfit:'1.05'},1.1).ok,false);
});

test('client order id matches the server format and differs between calls',()=>{
  const a=newMt5ClientOrderId(),b=newMt5ClientOrderId(Date.now()+1,()=>0.123456789);
  for(const id of [a,b])assert.match(id,/^[A-Za-z0-9_-]{8,64}$/);
  assert.notEqual(a,b);
  assert.match(newMt5ClientOrderId(1,()=>0),/^[A-Za-z0-9_-]{8,64}$/);
});

test('state labels make an uncertain order unmistakable',()=>{
  assert.equal(mt5StateLabel('UNKNOWN'),'UNCERTAIN: CHECK MT5');
  assert.equal(mt5StateLabel('FILLED'),'OPEN');
  assert.equal(mt5StateLabel('SOMETHING'),'SOMETHING');
});
