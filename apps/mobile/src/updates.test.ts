import test from 'node:test';
import assert from 'node:assert/strict';
import {formatSize,parseBuildInfo,shortCommit,updateStatus} from './updates';
const info={commit:'e9befa01412f40489e741a20c60a05f0f69501e2',builtAt:'2026-11-28T15:37:37Z',sizeBytes:58207349,sha256:'ab'};
test('parses valid build info and rejects bad shapes',()=>{
  assert.deepEqual(parseBuildInfo(info),info);
  for(const bad of [null,'x',{},{...info,commit:'nothex!'},{...info,sizeBytes:'1'},{...info,sha256:1}])assert.equal(parseBuildInfo(bad),null);
});
test('status compares full or short commits',()=>{
  assert.equal(updateStatus(info.commit,info),'current');
  assert.equal(updateStatus('e9befa0',info),'current');
  assert.equal(updateStatus('1234567',info),'available');
  assert.equal(updateStatus(undefined,info),'unknown');
  assert.equal(updateStatus('abc1234',null),'unknown');
});
test('formatting',()=>{
  assert.equal(shortCommit(info.commit),'e9befa0');assert.equal(shortCommit(undefined),'dev');
  assert.equal(formatSize(58207349),'55.5 MB');
});
