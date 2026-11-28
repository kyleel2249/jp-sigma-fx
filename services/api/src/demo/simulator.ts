import {randomUUID} from 'node:crypto';
import type {PoolClient} from 'pg';
import {requirePool} from '../db/pool.js';
import {evaluateRisk} from '../risk/engine.js';
export interface DemoOrderInput{clientOrderId:string;symbol:string;side:'BUY'|'SELL';quantity:number;stopPrice:number;takeProfit?:number;venue?:string}
export class DemoExecutionError extends Error{constructor(public code:string,message:string){super(message)}}
export async function submitDemoOrder(uid:string,input:DemoOrderInput){
 const db=requirePool(),client=await db.connect();
 try{
  await client.query('BEGIN');
  await client.query('SELECT pg_advisory_xact_lock(hashtext($1),hashtext($2))',[uid,input.clientOrderId]);
  await client.query('SELECT pg_advisory_xact_lock(hashtext($1),hashtext($2))',[uid,input.symbol]);
  const prior=await client.query('SELECT * FROM orders WHERE uid=$1 AND client_order_id=$2 AND mode=\'DEMO\' FOR UPDATE',[uid,input.clientOrderId]);
  if(prior.rowCount){await client.query('COMMIT');return {order:prior.rows[0],idempotent:true}}
  const openForSymbol=await client.query("SELECT id FROM positions WHERE uid=$1 AND mode='DEMO' AND symbol=$2 AND status='OPEN' LIMIT 1",[uid,input.symbol]);
  if(openForSymbol.rowCount)throw new DemoExecutionError('POSITION_ALREADY_OPEN','An open Demo position already exists for this symbol');
  const controls=await client.query(`SELECT g.enabled,g.emergency_stop,a.demo_balance,a.demo_equity,a.daily_realized_pnl,a.peak_equity,
    r.max_daily_loss_pct,r.max_drawdown_pct,r.max_open_positions,r.max_risk_per_trade_pct,r.max_notional_exposure_pct,
    (SELECT COALESCE(SUM(p.entry_price*p.quantity),0)::numeric FROM positions p WHERE p.uid=$1 AND p.mode='DEMO' AND p.status='OPEN') AS current_exposure,
    (SELECT count(*)::int FROM positions p WHERE p.uid=$1 AND p.mode='DEMO' AND p.status='OPEN') AS open_positions
    FROM global_controls g JOIN account_state a ON a.uid=g.uid JOIN risk_limits r ON r.uid=g.uid WHERE g.uid=$1 FOR UPDATE OF g,a,r`,[uid]);
  if(!controls.rowCount)throw new DemoExecutionError('ACCOUNT_NOT_INITIALIZED','Account is not initialized');
  const c=controls.rows[0];
  const tick=await client.query('SELECT price,bid,ask,event_time FROM market_ticks WHERE symbol=$1 ORDER BY event_time DESC LIMIT 1',[input.symbol]);
  if(!tick.rowCount)throw new DemoExecutionError('NO_MARKET_DATA','No market price is available for this symbol');
  const t=tick.rows[0],price=Number(t.price),eventMs=new Date(t.event_time).getTime(),now=Date.now();
  if((input.side==='BUY'&&input.stopPrice>=price)||(input.side==='SELL'&&input.stopPrice<=price))throw new DemoExecutionError('INVALID_STOP_SIDE','Stop loss must be below entry for BUY and above entry for SELL');
  if(input.takeProfit!==undefined&&((input.side==='BUY'&&input.takeProfit<=price)||(input.side==='SELL'&&input.takeProfit>=price)))throw new DemoExecutionError('INVALID_TAKE_PROFIT','Take profit must be above entry for BUY and below entry for SELL');
  const risk=evaluateRisk({equity:Number(c.demo_equity),dailyRealizedPnl:Number(c.daily_realized_pnl),peakEquity:Number(c.peak_equity),openPositions:Number(c.open_positions),maxDailyLossPct:Number(c.max_daily_loss_pct),maxDrawdownPct:Number(c.max_drawdown_pct),maxOpenPositions:Number(c.max_open_positions),maxRiskPerTradePct:Number(c.max_risk_per_trade_pct),maxNotionalExposurePct:Number(c.max_notional_exposure_pct),currentExposure:Number(c.current_exposure),quantity:input.quantity,entryPrice:price,stopPrice:input.stopPrice,dataAgeMs:now-eventMs,maxDataAgeMs:15000,globalEnabled:c.enabled,emergencyStop:c.emergency_stop,liveUnlocked:false,mode:'DEMO'});
  if(!risk.approved)throw new DemoExecutionError(risk.code,risk.reason);
  const spread=Math.max(Number(t.ask??price)-Number(t.bid??price),price*0.0001);
  const slippage=price*0.00015;
  const fill=price+(input.side==='BUY'?1:-1)*(spread/2+slippage);
  const fee=fill*input.quantity*0.0004;
  const orderId=randomUUID();
  const order=await client.query(`INSERT INTO orders(id,uid,client_order_id,mode,venue,symbol,side,quantity,status,requested_price,fill_price,fee,slippage,filled_at)
   VALUES($1,$2,$3,'DEMO',$4,$5,$6,$7,'FILLED',$8,$9,$10,$11,now()) RETURNING *`,
   [orderId,uid,input.clientOrderId,input.venue??'TwelveData-Sim',input.symbol,input.side,input.quantity,price,fill,fee,slippage]);
  const stop=input.stopPrice;
  await client.query(`INSERT INTO positions(id,uid,mode,venue,symbol,side,quantity,entry_price,stop_price,take_profit)
    VALUES($1,$2,'DEMO',$3,$4,$5,$6,$7,$8,$9)`,[randomUUID(),uid,input.venue??'TwelveData-Sim',input.symbol,input.side,input.quantity,fill,stop,input.takeProfit??null]);
  await client.query(`INSERT INTO ledger_entries(uid,mode,order_id,entry_type,amount,metadata)
    VALUES($1,'DEMO',$2,'TRADE_FEE',$3,$4::jsonb)`,[uid,orderId,-fee,JSON.stringify({spread,slippage,fillModel:'demo-v1'})]);
  await client.query(`INSERT INTO ledger_entries(uid,mode,order_id,entry_type,amount,metadata)
    VALUES($1,'DEMO',$2,'POSITION_OPENED',$3,$4::jsonb)`,[uid,orderId,0,JSON.stringify({symbol:input.symbol,side:input.side,quantity:input.quantity,fillPrice:fill})]);
  await client.query('UPDATE account_state SET demo_balance=demo_balance-$2,demo_equity=demo_equity-$2,daily_realized_pnl=daily_realized_pnl-$2,updated_at=now() WHERE uid=$1',[uid,fee]);
  await client.query('INSERT INTO audit_events(uid,actor_uid,event_type,details) VALUES($1,$1,\'DEMO_ORDER_FILLED\',$2::jsonb)',[uid,JSON.stringify({orderId,clientOrderId:input.clientOrderId,symbol:input.symbol,side:input.side,quantity:input.quantity,fill,fee})]);
  await client.query('COMMIT');
  return {order:order.rows[0],idempotent:false,simulation:{spread,slippage,fee,fillPrice:fill}};
 }catch(e){await client.query('ROLLBACK');if(e instanceof DemoExecutionError)throw e;if(typeof e==='object'&&e!==null&&'code' in e&&(e as {code?:string}).code==='23505')throw new DemoExecutionError('POSITION_ALREADY_OPEN','An open Demo position already exists for this symbol');throw e}finally{client.release()}
}
