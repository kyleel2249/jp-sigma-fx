import 'dotenv/config';
import Fastify from 'fastify';
import helmet from '@fastify/helmet';
import {authenticate,requirePrincipal} from './auth/firebase.js';
import {requirePool,pool} from './db/pool.js';
import {ensureAccount,getControls,setGlobal,setStrategy,triggerEmergency} from './controls/store.js';
import {submitDemoOrder,DemoExecutionError} from './demo/simulator.js';
import {runAgentCycle} from './agents/orchestrator.js';
import {closeDemoPosition} from './demo/position-manager.js';
const app=Fastify({logger:true,trustProxy:true,bodyLimit:65536});
const port=Number(process.env.PORT??8080),host=process.env.HOST??'0.0.0.0',version=process.env.APP_VERSION??'0.2.0';
await app.register(helmet,{contentSecurityPolicy:false});
app.get('/health',async()=>({status:'ok',service:'jp-sigma-api',version,timestamp:new Date().toISOString()}));
app.get('/ready',async(_req,reply)=>{
 if(!pool)return reply.code(503).send({status:'not_ready',reason:'DATABASE_URL is not configured'});
 try{await pool.query('SELECT 1');const m=await pool.query('SELECT version FROM schema_migrations LIMIT 1');if(!m.rowCount)return reply.code(503).send({status:'not_ready',reason:'Database migrations have not been applied'});return {status:'ready',database:'connected',migrations:'applied',timestamp:new Date().toISOString()}}
 catch{return reply.code(503).send({status:'not_ready',reason:'Database connection failed'})}
});
app.addHook('preHandler',async(req,reply)=>{
 if(req.url==='/health'||req.url==='/ready')return;
 await authenticate(req,reply);if(reply.sent)return;
 const p=requirePrincipal(req);
 try{await ensureAccount(p.uid,p.email)}catch(e){req.log.error(e);reply.code(503).send({error:'account_initialization_failed'});return}
});
app.get('/v1/me',async req=>{const p=requirePrincipal(req);return {uid:p.uid,email:p.email??null,mode:'DEMO'}});
app.get('/v1/controls',async req=>getControls(requirePrincipal(req).uid));
app.put('/v1/controls/global',async(req,reply)=>{
 const b=req.body as {enabled?:unknown;reason?:unknown};
 if(typeof b?.enabled!=='boolean')return reply.code(400).send({error:'enabled_must_be_boolean'});
 try{return {control:await setGlobal(requirePrincipal(req).uid,b.enabled,String(b.reason??'user_request').slice(0,200))}}
 catch(e){if(e instanceof Error&&e.message==='EMERGENCY_STOP_ACTIVE')return reply.code(423).send({error:e.message});throw e}
});
app.put('/v1/controls/strategies/:id',async(req,reply)=>{
 const b=req.body as {enabled?:unknown},id=(req.params as {id:string}).id;
 if(typeof b?.enabled!=='boolean')return reply.code(400).send({error:'enabled_must_be_boolean'});
 try{return {strategy:await setStrategy(requirePrincipal(req).uid,id,b.enabled)}}
 catch(e){if(e instanceof Error&&e.message==='UNKNOWN_STRATEGY')return reply.code(404).send({error:e.message});if(e instanceof Error&&e.message==='STRATEGY_NOT_IMPLEMENTED')return reply.code(501).send({error:e.message});if(e instanceof Error&&e.message==='EMERGENCY_STOP_ACTIVE')return reply.code(423).send({error:e.message});throw e}
});
app.post('/v1/controls/emergency-stop',async req=>{
 const b=(req.body??{}) as {reason?:string};
 return {control:await triggerEmergency(requirePrincipal(req).uid,String(b.reason??'emergency_stop').slice(0,200))};
});
app.post('/v1/controls/emergency-stop/clear',async(req,reply)=>{
 const p=requirePrincipal(req);if(p.claims.platformAdmin!==true)return reply.code(403).send({error:'platform_admin_required'});
 const db=requirePool(),c=await db.connect();
 try{await c.query('BEGIN');
 const r=await c.query("UPDATE global_controls SET emergency_stop=false,enabled=false,reason='emergency_stop_cleared_activation_still_required',version=version+1,updated_at=now() WHERE uid=$1 RETURNING *",[p.uid]);
 await c.query('UPDATE strategy_controls SET enabled=false,updated_at=now() WHERE uid=$1',[p.uid]);
 await c.query("INSERT INTO audit_events(uid,actor_uid,event_type,details) VALUES($1,$1,'EMERGENCY_STOP_CLEARED',$2::jsonb)",[p.uid,JSON.stringify({version:r.rows[0]?.version})]);
 await c.query('COMMIT');return {control:r.rows[0],activationRequired:true}
 }catch(e){await c.query('ROLLBACK');throw e}finally{c.release()}
});
app.post('/v1/demo/orders',async(req,reply)=>{
 const b=req.body as Record<string,unknown>;
 if(typeof b?.clientOrderId!=='string'||b.clientOrderId.length<8||b.clientOrderId.length>128||typeof b.symbol!=='string'||!/^[A-Z0-9_./:-]{2,32}$/i.test(b.symbol)||!['BUY','SELL'].includes(String(b.side))||typeof b.quantity!=='number'||!Number.isFinite(b.quantity)||b.quantity<=0||typeof b.stopPrice!=='number'||!Number.isFinite(b.stopPrice)||b.stopPrice<=0||(b.takeProfit!==undefined&&(typeof b.takeProfit!=='number'||!Number.isFinite(b.takeProfit)||b.takeProfit<=0)))
 return reply.code(400).send({error:'invalid_order_request'});
 try{return await submitDemoOrder(requirePrincipal(req).uid,{clientOrderId:b.clientOrderId,symbol:b.symbol.toUpperCase(),side:b.side as 'BUY'|'SELL',quantity:b.quantity,stopPrice:b.stopPrice,...(typeof b.takeProfit==='number'?{takeProfit:b.takeProfit}:{}),venue:typeof b.venue==='string'?b.venue:'TwelveData-Sim'})}
 catch(e){if(e instanceof DemoExecutionError)return reply.code(422).send({error:e.code,reason:e.message});throw e}
});
app.get('/v1/demo/positions',async req=>{
 const db=requirePool(),r=await db.query("SELECT * FROM positions WHERE uid=$1 AND mode='DEMO' AND status='OPEN' ORDER BY opened_at DESC",[requirePrincipal(req).uid]);
 return {positions:r.rows};
});
app.get('/v1/demo/orders',async req=>{
 const db=requirePool(),r=await db.query("SELECT * FROM orders WHERE uid=$1 AND mode='DEMO' ORDER BY created_at DESC LIMIT 100",[requirePrincipal(req).uid]);
 return {orders:r.rows};
});
app.post('/v1/demo/positions/:id/close',async(req,reply)=>{
 const id=(req.params as {id:string}).id;
 if(!/^[0-9a-f-]{36}$/i.test(id))return reply.code(400).send({error:'invalid_position_id'});
 try{return await closeDemoPosition(requirePrincipal(req).uid,id,'manual_close')}
 catch(e){const msg=e instanceof Error?e.message:'close_failed';if(msg==='NO_MARKET_DATA'||msg==='STALE_MARKET_DATA')return reply.code(422).send({error:msg});throw e}
});
app.post('/v1/agents/cycle',async req=>runAgentCycle(requirePrincipal(req).uid));
app.get('/v1/market/snapshot',async()=>{
 const db=requirePool(),r=await db.query('SELECT DISTINCT ON(symbol) symbol,price,bid,ask,event_time,received_at FROM market_ticks ORDER BY symbol,event_time DESC');
 const ticks=r.rows.map(t=>({...t,ageMs:Date.now()-new Date(t.event_time).getTime()}));
 return {provider:process.env.MARKET_DATA_PROVIDER??'not_configured',connected:ticks.some(t=>t.ageMs>=0&&t.ageMs<=15000),ticks};
});
app.setNotFoundHandler(async(_req,reply)=>reply.code(404).send({error:'not_found'}));
const shutdown=async()=>{await app.close();if(pool)await pool.end();process.exit(0)};
process.on('SIGTERM',()=>void shutdown());process.on('SIGINT',()=>void shutdown());
try{await app.listen({port,host})}catch(error){app.log.error(error);process.exit(1)}
