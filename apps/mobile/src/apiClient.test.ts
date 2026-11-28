import test from 'node:test';
import assert from 'node:assert/strict';
import {ApiError,request} from './apiClient';

const reply=(status:number,body:string)=>async()=>({ok:status>=200&&status<300,status,text:async()=>body});

test('returns parsed JSON and sends the bearer token',async()=>{
  let seen:any;
  const data=await request('https://x','/v1/a','tok','POST',{a:1},async(url,init)=>{seen={url,init};return{ok:true,status:200,text:async()=>'{"ok":true}'}});
  assert.deepEqual(data,{ok:true});
  assert.equal(seen.url,'https://x/v1/a');
  assert.equal(seen.init.headers.Authorization,'Bearer tok');
  assert.equal(seen.init.body,'{"a":1}');
});

test('surfaces the server reason, then error, then status',async()=>{
  await assert.rejects(request('b','/p','t','GET',undefined,reply(400,'{"reason":"risk_blocked"}')),(e:ApiError)=>e.message==='risk_blocked'&&e.status===400);
  await assert.rejects(request('b','/p','t','GET',undefined,reply(403,'{"error":"forbidden"}')),/forbidden/);
  await assert.rejects(request('b','/p','t','GET',undefined,reply(500,'{}')),/Server error \(500\)/);
});

test('non-JSON gateway pages produce a readable error instead of a parse crash',async()=>{
  await assert.rejects(request('b','/p','t','GET',undefined,reply(502,'<html>Bad gateway</html>')),/Server error \(502\)/);
  await assert.rejects(request('b','/p','t','GET',undefined,reply(200,'<html></html>')),/unreadable response/);
});

test('aborts hung requests with a timeout error',async()=>{
  const hang=(_:string,init:{signal:AbortSignal})=>new Promise<never>((_,reject)=>init.signal.addEventListener('abort',()=>reject(new Error('aborted'))));
  await assert.rejects(request('b','/p','t','GET',undefined,hang as any,30),/timed out/);
});

test('network failures keep their message',async()=>{
  await assert.rejects(request('b','/p','t','GET',undefined,async()=>{throw new Error('Network request failed')}),/Network request failed/);
});
