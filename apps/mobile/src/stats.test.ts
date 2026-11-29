import test from 'node:test';
import assert from 'node:assert/strict';
import {fmtMoney,fmtPct,fmtRate,fmtRatio,signColor} from './stats';
test('formatters handle null, negatives and large numbers',()=>{
  assert.equal(fmtPct(1.234),'+1.23%');assert.equal(fmtPct(-0.5),'-0.50%');assert.equal(fmtPct(null),'—');
  assert.equal(fmtRate(0.5),'50%');assert.equal(fmtRate(undefined),'—');
  assert.equal(fmtMoney(-12.5),'-$12.50');assert.equal(fmtMoney(12345.6),'$12,346');assert.equal(fmtMoney(NaN),'—');
  assert.equal(fmtRatio(1.5),'1.50');assert.equal(fmtRatio(null),'—');
  assert.equal(signColor(1,'g','b','f'),'g');assert.equal(signColor(-1,'g','b','f'),'b');assert.equal(signColor(0,'g','b','f'),'f');
});
