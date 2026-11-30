import test from 'node:test';
import assert from 'node:assert/strict';
import {checkTicket,newClientOrderId,qtyString,rewardRisk,sideProblems,sizeForRisk} from './orderMath';

test('side rules',()=>{
  assert.deepEqual(sideProblems('BUY',100,95,110),[]);
  assert.deepEqual(sideProblems('SELL',100,105,90),[]);
  assert.equal(sideProblems('BUY',100,105,110).length,1);
  assert.equal(sideProblems('BUY',100,95,90).length,1);
  assert.equal(sideProblems('SELL',100,95,90).length,1);
  assert.equal(sideProblems('SELL',100,105,110).length,1);
  assert.ok(sideProblems('BUY',0,95,null).length>0);
  assert.equal(sideProblems('BUY',100,95,null).length,0,'take-profit optional');
});
test('reward to risk',()=>{
  assert.equal(rewardRisk('BUY',100,95,110),2);
  assert.equal(rewardRisk('SELL',100,104,92),2);
  assert.equal(rewardRisk('BUY',100,95,null),null);
  assert.equal(rewardRisk('BUY',100,105,110),null,'invalid sides give no ratio');
});
test('size risks exactly the chosen percentage and rounds down to the step',()=>{
  assert.equal(sizeForRisk(10_000,1,100,95),20);
  assert.equal(sizeForRisk(10_000,1,100,95,0.3),19.8);
  assert.equal(sizeForRisk(10_000,1,100,100),0);
  assert.equal(sizeForRisk(0,1,100,95),0);
  assert.equal(sizeForRisk(10_000,0,100,95),0);
});
test('checkTicket totals',()=>{
  const c=checkTicket({side:'BUY',entry:100,stop:95,target:110,equity:10_000,riskPct:1});
  assert.equal(c.ok,true);assert.equal(c.quantity,20);assert.equal(c.riskAmount,100);assert.equal(c.notional,2000);
  assert.equal(c.rewardRisk,2);assert.equal(c.stopDistancePct,5);assert.equal(c.leverage,0.2);\n  const capped=checkTicket({side:'BUY',entry:100,stop:95,target:110,equity:10_000,riskPct:1,maxNotional:500});\n  assert.equal(capped.ok,true);assert.equal(capped.quantity,5);assert.equal(capped.notional,500);assert.equal(capped.riskAmount,25);\n  const invalidAllocation=checkTicket({side:'BUY',entry:100,stop:95,target:null,equity:10_000,riskPct:1,maxNotional:NaN});\n  assert.equal(invalidAllocation.ok,false);assert.equal(invalidAllocation.quantity,0);
  const bad=checkTicket({side:'BUY',entry:100,stop:105,target:null,equity:10_000,riskPct:1});
  assert.equal(bad.ok,false);assert.equal(bad.quantity,0);
  const tiny=checkTicket({side:'BUY',entry:100,stop:95,target:null,equity:1,riskPct:0.01},10);
  assert.equal(tiny.ok,false);assert.match(tiny.problems[0]!,/too small/);
});
test('formatting and ids',()=>{
  assert.equal(qtyString(19.8),'19.8');assert.equal(qtyString(20),'20');assert.equal(qtyString(0.00001234),'0.00001234');
  const a=newClientOrderId('BTCUSDT',1000,0.1),b=newClientOrderId('BTCUSDT',1000,0.2);
  assert.notEqual(a,b);assert.match(a,/^app-btcusdt-/);assert.ok(a.length>=8&&a.length<=128);
});
