import 'dotenv/config';
import Fastify from 'fastify';
import {TwelveDataFeed} from './twelvedata.js';
import {pool,requirePool} from '../db/pool.js';
import {enforceDemoStops} from '../demo/position-manager.js';
const app=Fastify({logger:true});
const symbols=(process.env.MARKET_SYMBOLS??'').split(',').map(s=>s.trim()).filter(Boolean);
const feed=new TwelveDataFeed(symbols,process.env.TWELVEDATA_API_KEY??'',async tick=>{
 const users=await requirePool().query("SELECT DISTINCT uid FROM positions WHERE mode='DEMO' AND status='OPEN' AND symbol=$1",[tick.symbol]);
 for(const row of users.rows){try{await enforceDemoStops(row.uid,tick.symbol)}catch(e){console.error('Tick-driven protective exit failed',row.uid,tick.symbol,e)}}
});
app.get('/health',async()=>({status:'ok',service:'jp-sigma-market-data',feed:feed.getStatus()}));
app.get('/ready',async(_req,reply)=>{
 if(!pool)return reply.code(503).send({status:'not_ready',reason:'DATABASE_URL is not configured'});
 if(!symbols.length)return reply.code(503).send({status:'not_ready',reason:'MARKET_SYMBOLS is empty'});
 try{await pool.query('SELECT 1 FROM schema_migrations LIMIT 1')}catch{return reply.code(503).send({status:'not_ready',reason:'Database migrations are unavailable'})}
 const status=feed.getStatus();
 if(!status.connected||!status.lastTicks.some(t=>t.persisted===true&&t.ageMs>=0&&t.ageMs<=15000))return reply.code(503).send({status:'not_ready',feed:status});
 return {status:'ready',feed:feed.getStatus()};
});
if(!process.env.TWELVEDATA_API_KEY)throw new Error('TWELVEDATA_API_KEY is required');
if(!symbols.length)throw new Error('MARKET_SYMBOLS must contain at least one supported symbol');
feed.start();
const shutdown=async()=>{feed.stop();await app.close();if(pool)await pool.end();process.exit(0)};
process.on('SIGTERM',()=>void shutdown());process.on('SIGINT',()=>void shutdown());
try{await app.listen({port:Number(process.env.PORT??8081),host:'0.0.0.0'})}
catch(e){app.log.error(e);feed.stop();process.exit(1)}
