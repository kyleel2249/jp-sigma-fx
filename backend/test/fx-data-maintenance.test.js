import test from 'node:test';
import assert from 'node:assert/strict';
import {makeD1} from './helpers-d1.js';
import {onRequestPost} from '../functions/api/market/fx-data-maintenance.js';

const NOW=Date.UTC(2026,11,10,2,0);
const env=()=>({LEDGER_DB:makeD1(),DEPT_RUNNER_TOKEN:'x'.repeat(40)});
const fetchHistory=async()=>{
 const starts=[Math.floor(NOW/86400000)*86400000-86400000,Math.floor(NOW/86400000)*86400000-7*86400000];
 const rows=starts.flatMap(start=>Array.from({length:24},(_,i)=>[String(start+i*3600000),'1.25','1.251','1.249','1.2505','10','12']));
 return new Response(JSON.stringify({code:'00000',data:rows}),{status:200});
};

test('maintenance route rejects callers without scheduler credentials',async()=>{
 const response=await onRequestPost({request:new Request('https://x/api/market/fx-data-maintenance',{method:'POST'}),env:env(),nowMs:NOW});
 assert.equal(response.status,401);
});

test('daily historical reconciliation is Bitget-only and explicitly never locks execution',async()=>{
 const e=env();
 const response=await onRequestPost({request:new Request('https://x/api/market/fx-data-maintenance',{method:'POST',headers:{'x-gold-scheduler-token':'x'.repeat(40)}}),env:e,nowMs:NOW,fetchImpl:fetchHistory});
 assert.equal(response.status,200);
 const body=await response.json();
 assert.equal(body.ok,true);
 assert.equal(body.provider,'bitget_usdt_futures');
 assert.equal(body.outcomes.length,2);
 assert.equal(body.qualification.consecutiveCleanCycles,1);
 assert.equal(body.executionLock,false);
 const stored=await e.LEDGER_DB.prepare('SELECT COUNT(*) AS n FROM fx_candle_observations').first();
 assert.equal(Number(stored.n),48);
});

test('failed historical maintenance reports failure without creating an execution lock',async()=>{
 const e=env();
 const response=await onRequestPost({request:new Request('https://x/api/market/fx-data-maintenance',{method:'POST',headers:{'x-gold-scheduler-token':'x'.repeat(40)}}),env:e,nowMs:NOW,fetchImpl:async()=>new Response('{}',{status:503})});
 assert.equal(response.status,502);
 const body=await response.json();
 assert.equal(body.executionLock,false);
 const state=await e.LEDGER_DB.prepare('SELECT last_status,consecutive_clean_cycles FROM fx_data_pipeline_qualification').first();
 assert.equal(state.last_status,'failed');
 assert.equal(Number(state.consecutive_clean_cycles),0);
});
