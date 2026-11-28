import {requirePool} from '../db/pool.js';
const STRATEGIES=['trend','momentum','volatility','smc','fvg','order-flow','vwap','reversal','scalping'];
const IMPLEMENTED=['trend','momentum','volatility','scalping'];
export async function ensureAccount(uid:string,email?:string){
 const db=requirePool(),c=await db.connect();
 try{await c.query('BEGIN');
 await c.query('INSERT INTO app_users(uid,email) VALUES($1,$2) ON CONFLICT(uid) DO UPDATE SET email=COALESCE(EXCLUDED.email,app_users.email)',[uid,email??null]);
 await c.query('INSERT INTO account_state(uid) VALUES($1) ON CONFLICT DO NOTHING',[uid]);
 await c.query('UPDATE account_state SET daily_realized_pnl=0,daily_pnl_date=CURRENT_DATE WHERE uid=$1 AND daily_pnl_date<CURRENT_DATE',[uid]);
 await c.query('INSERT INTO global_controls(uid) VALUES($1) ON CONFLICT DO NOTHING',[uid]);
 await c.query('INSERT INTO risk_limits(uid) VALUES($1) ON CONFLICT DO NOTHING',[uid]);
 for(const id of STRATEGIES)await c.query('INSERT INTO strategy_controls(uid,strategy_id) VALUES($1,$2) ON CONFLICT DO NOTHING',[uid,id]);
 await c.query('COMMIT')}catch(e){await c.query('ROLLBACK');throw e}finally{c.release()}
}
export async function getControls(uid:string){
 const db=requirePool();
 const [g,s,a,r]=await Promise.all([
 db.query('SELECT enabled,emergency_stop,reason,version,updated_at FROM global_controls WHERE uid=$1',[uid]),
 db.query('SELECT strategy_id,enabled,(strategy_id=ANY($2::text[])) AS implemented FROM strategy_controls WHERE uid=$1 ORDER BY strategy_id',[uid,IMPLEMENTED]),
 db.query('SELECT mode,demo_balance,demo_equity,daily_realized_pnl,peak_equity FROM account_state WHERE uid=$1',[uid]),
 db.query('SELECT max_daily_loss_pct,max_drawdown_pct,max_open_positions,max_risk_per_trade_pct,max_notional_exposure_pct FROM risk_limits WHERE uid=$1',[uid])
 ]);
 return {global:g.rows[0],strategies:s.rows,account:a.rows[0],risk:r.rows[0]};
}
export async function setGlobal(uid:string,enabled:boolean,reason:string){
 const db=requirePool(),c=await db.connect();
 try{await c.query('BEGIN');
 const result=await c.query(`UPDATE global_controls SET enabled=$2,reason=$3,version=version+1,updated_at=now()
 WHERE uid=$1 AND (emergency_stop=false OR $2=false) RETURNING *`,[uid,enabled,reason]);
 if(!result.rowCount)throw new Error('EMERGENCY_STOP_ACTIVE');
 await c.query('UPDATE strategy_controls SET enabled=($2 AND strategy_id=ANY($3::text[])),updated_at=now() WHERE uid=$1',[uid,enabled,IMPLEMENTED]);
 await c.query('INSERT INTO audit_events(uid,actor_uid,event_type,details) VALUES($1,$1,$2,$3::jsonb)',[uid,enabled?'GLOBAL_ACTIVATED':'GLOBAL_DEACTIVATED',JSON.stringify({reason,version:result.rows[0].version})]);
 await c.query('COMMIT');return result.rows[0];
 }catch(e){await c.query('ROLLBACK');throw e}finally{c.release()}
}
export async function triggerEmergency(uid:string,reason:string){
 const db=requirePool();
 const c=await db.connect();
 try{await c.query('BEGIN');
 const r=await c.query('UPDATE global_controls SET enabled=false,emergency_stop=true,reason=$2,version=version+1,updated_at=now() WHERE uid=$1 RETURNING *',[uid,reason]);
 if(!r.rowCount)throw new Error('ACCOUNT_NOT_INITIALIZED');
 await c.query('UPDATE strategy_controls SET enabled=false,updated_at=now() WHERE uid=$1',[uid]);
 await c.query('INSERT INTO audit_events(uid,actor_uid,event_type,details) VALUES($1,$1,\'EMERGENCY_STOP_ACTIVATED\',$2::jsonb)',[uid,JSON.stringify({reason,version:r.rows[0].version})]);
 await c.query('COMMIT');return r.rows[0]
 }catch(e){await c.query('ROLLBACK');throw e}finally{c.release()}
}
export async function setStrategy(uid:string,id:string,enabled:boolean){
 if(!STRATEGIES.includes(id))throw new Error('UNKNOWN_STRATEGY');
 if(!IMPLEMENTED.includes(id))throw new Error('STRATEGY_NOT_IMPLEMENTED');
 const db=requirePool(),c=await db.connect();
 try{await c.query('BEGIN');
 const r=await c.query(`UPDATE strategy_controls SET enabled=$3,updated_at=now()
 WHERE uid=$1 AND strategy_id=$2 AND ($3=false OR NOT EXISTS(SELECT 1 FROM global_controls g WHERE g.uid=$1 AND g.emergency_stop=true)) RETURNING *`,[uid,id,enabled]);
 if(!r.rowCount){
  const stop=await c.query('SELECT emergency_stop FROM global_controls WHERE uid=$1',[uid]);
  if(stop.rows[0]?.emergency_stop)throw new Error('EMERGENCY_STOP_ACTIVE');
  throw new Error('ACCOUNT_NOT_INITIALIZED');
 }
 await c.query('INSERT INTO audit_events(uid,actor_uid,event_type,details) VALUES($1,$1,$2,$3::jsonb)',[uid,enabled?'STRATEGY_ACTIVATED':'STRATEGY_DEACTIVATED',JSON.stringify({strategyId:id})]);
 await c.query('COMMIT');return r.rows[0];
 }catch(e){await c.query('ROLLBACK');throw e}finally{c.release()}
}
