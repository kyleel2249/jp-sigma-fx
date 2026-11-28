import 'dotenv/config';
import {requirePool} from '../db/pool.js';
import {ensureAccount} from '../controls/store.js';
import {runAgentCycle} from './orchestrator.js';
import {enforceDemoStops} from '../demo/position-manager.js';
const db=requirePool();
const lock=await db.connect();
try{
 const got=await lock.query('SELECT pg_try_advisory_lock(6820194401) AS locked');
 if(!got.rows[0].locked){console.log('Agent cycle already running; exiting');process.exit(0)}
 const users=await db.query("SELECT uid FROM global_controls WHERE enabled=true OR EXISTS(SELECT 1 FROM positions p WHERE p.uid=global_controls.uid AND p.mode='DEMO' AND p.status='OPEN')");
 for(const row of users.rows){
  try{await ensureAccount(row.uid);const stops=await enforceDemoStops(row.uid);const cycle=await runAgentCycle(row.uid);console.log(JSON.stringify({uid:row.uid,stops,cycle}))}
  catch(e){console.error('Agent cycle failed for account',row.uid,e)}
 }
}finally{
 try{await lock.query('SELECT pg_advisory_unlock(6820194401)')}catch{}
 lock.release();await db.end();
}
