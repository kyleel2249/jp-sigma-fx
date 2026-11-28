import test from 'node:test';
import assert from 'node:assert/strict';
import {groupKeys,type KeyStatus} from './keys';
const k=(name:string,group:string):KeyStatus=>({name,label:name,group,kind:'secret',configured:false,source:null,hint:null});
test('groups keys in server order',()=>{
  const g=groupKeys([k('A','x'),k('B','y'),k('C','x')]);
  assert.deepEqual(g.map(x=>[x.group,x.items.map(i=>i.name)]),[['x',['A','C']],['y',['B']]]);
  assert.deepEqual(groupKeys([]),[]);
});
