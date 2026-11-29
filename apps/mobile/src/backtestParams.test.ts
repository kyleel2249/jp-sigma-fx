import test from 'node:test';
import assert from 'node:assert/strict';
import {BOUNDS,DEFAULT_EMA,paramQuery,paramsValid,step} from './backtestParams';
test('steps stay inside bounds',()=>{
  assert.equal(step({...DEFAULT_EMA,fast:2,slow:21},'fast',-1).fast,2);
  assert.equal(step({...DEFAULT_EMA,sl:10},'sl',1).sl,10);
  assert.equal(step({...DEFAULT_EMA,tp:0.1},'tp',-1).tp,0.1);
  assert.equal(step(DEFAULT_EMA,'sl',1).sl,0.6);
  assert.equal(step(DEFAULT_EMA,'tp',1).tp,1.25);
});
test('slow is always kept above fast',()=>{
  const a=step({...DEFAULT_EMA,fast:20,slow:21},'fast',1);
  assert.ok(a.slow>a.fast);
  const b=step({...DEFAULT_EMA,fast:20,slow:21},'slow',-1);
  assert.ok(b.slow>b.fast);
  const c=step({...DEFAULT_EMA,fast:BOUNDS.fast[1],slow:BOUNDS.slow[1]},'fast',1);
  assert.ok(c.slow>=c.fast);
});
test('validity and query',()=>{
  assert.equal(paramsValid(DEFAULT_EMA),true);
  assert.equal(paramsValid({...DEFAULT_EMA,fast:30,slow:20}),false);
  assert.equal(paramsValid({...DEFAULT_EMA,sl:0}),false);
  assert.equal(paramQuery(DEFAULT_EMA),'&fast=9&slow=21&sl=0.5&tp=1');
});
