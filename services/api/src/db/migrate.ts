import 'dotenv/config';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {dirname,resolve} from 'node:path';
import {requirePool} from './pool.js';
const here=dirname(fileURLToPath(import.meta.url));
const sql=await readFile(resolve(here,'schema.sql'),'utf8');
const db=requirePool();
const client=await db.connect();
try{
 await client.query('BEGIN');
 await client.query(sql);
 await client.query("INSERT INTO schema_migrations(version) VALUES ('0001_initial_ledger') ON CONFLICT DO NOTHING");
 await client.query('COMMIT');
 console.log('Database migration 0001_initial_ledger applied');
}catch(e){await client.query('ROLLBACK');throw e}finally{client.release();await db.end()}
