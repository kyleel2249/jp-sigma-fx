import test from 'node:test';
import assert from 'node:assert/strict';
import {journaledShare,parseTags,stars,tagsText} from './journalMath';
test('parseTags normalises, dedupes, drops invalid and caps at five',()=>{
  assert.deepEqual(parseTags('Breakout, FOMO ,breakout'),['breakout','fomo']);
  assert.deepEqual(parseTags('a;b, ok'),['ok']);
  assert.deepEqual(parseTags(''),[]);
  assert.deepEqual(parseTags('a,b,c,d,e,f,g'),['a','b','c','d','e']);
  assert.deepEqual(parseTags('x'.repeat(21)),[]);
});
test('display helpers',()=>{
  assert.equal(stars(3),'★★★☆☆');assert.equal(stars(null),'');
  assert.equal(tagsText(['a','b']),'a, b');
  assert.equal(journaledShare([{notes:'x',lessons:'',rating:null},{notes:'',lessons:'',rating:null}]),50);
  assert.equal(journaledShare([]),0);
});
