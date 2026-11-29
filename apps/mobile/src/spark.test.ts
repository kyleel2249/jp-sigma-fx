import test from 'node:test';
import assert from 'node:assert/strict';
import {bandPath,rectsPath,seriesPath,sparkPaths} from './spark';
const x=(i:number)=>i*10,y=(v:number)=>100-v;
test('seriesPath breaks at nulls',()=>{
  assert.equal(seriesPath([1,2,null,4],x,y),'M0 99L10 98M30 96');
  assert.equal(seriesPath([null,null],x,y),'');
  assert.equal(seriesPath([NaN,5],x,y),'M10 95');
});
test('bandPath closes one polygon per run',()=>{
  const d=bandPath([2,3,null,5,6],[1,1,null,2,2],x,y);
  assert.equal((d.match(/Z/g)??[]).length,2);
  assert.ok(d.startsWith('M0 98L10 97L10 99L0 99Z'));
  assert.equal(bandPath([1],[0],x,y),'');
});
test('rectsPath',()=>{
  assert.equal(rectsPath([{x:1,y:2,w:3,h:4}]),'M1 2h3v4h-3Z');
  assert.equal(rectsPath([]),'');
});
test('sparkPaths scales into the box and handles flat/short input',()=>{
  const p=sparkPaths([0,10],100,50,0);
  assert.equal(p.line,'M0 50L100 0');
  assert.ok(p.area.endsWith('Z'));
  assert.equal(sparkPaths([5],100,50).line,'');
  assert.ok(sparkPaths([3,3,3],100,50).line.length>0);
});
