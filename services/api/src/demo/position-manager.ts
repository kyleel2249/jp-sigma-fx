import {randomUUID} from 'node:crypto';
import {requirePool} from '../db/pool.js';
export async function closeDemoPosition(uid:string,positionId:string,reason='user_close'){
 const db=requirePool(),c=await db.connect();
 try{await c.query('BEGIN');
 const q=await c.query("SELECT * FROM positions WHERE id=$1 AND uid=$2 AND mode='DEMO' AND status='OPEN' FOR UPDATE",[positionId,uid]);
 if(!q.rowCount){await c.query('COMMIT');return {closed:false,reason:'position_not_open'}}
 const p=q.rows[0];
 const t=await c.query('SELECT price,bid,ask,event_time FROM market_ticks WHERE symbol=$1 ORDER BY event_time DESC LIMIT 1',[p.symbol]);
 if(!t.rowCount)throw new Error('NO_MARKET_DATA');
 const tick=t.rows[0],eventMs=new Date(tick.event_time).getTime(),now=Date.now();
 if(now-eventMs>15000)throw new Error('STALE_MARKET_DATA');
 const mid=Number(tick.price),spread=Math.max(Number(tick.ask??mid)-Number(tick.bid??mid),mid*.0001),slippage=mid*.00015;
 const exitSide=p.side==='BUY'?'SELL':'BUY';
 const fill=mid+(exitSide==='BUY'?1:-1)*(spread/2+slippage);
 const qty=Number(p.quantity),entry=Number(p.entry_price);
 const pnl=(p.side==='BUY'?fill-entry:entry-fill)*qty;
 const fee=fill*qty*.0004,net=pnl-fee,orderId=randomUUID();
 const order=await c.query(`INSERT INTO orders(id,uid,client_order_id,mode,venue,symbol,side,quantity,status,requested_price,fill_price,fee,slippage,realized_pnl,filled_at)
 VALUES($1,$2,$3,'DEMO',$4,$5,$6,$7,'FILLED',$8,$9,$10,$11,$12,now()) RETURNING id`,
 [orderId,uid,`exit-${p.id}`,p.venue,p.symbol,exitSide,qty,mid,fill,fee,slippage,pnl]);
 await c.query("UPDATE positions SET status='CLOSED',closed_at=now() WHERE id=$1",[p.id]);
 await c.query('UPDATE account_state SET demo_balance=demo_balance+$2,demo_equity=demo_equity+$2,daily_realized_pnl=daily_realized_pnl+$2,peak_equity=GREATEST(peak_equity,demo_equity+$2),updated_at=now() WHERE uid=$1',[uid,net]);
 await c.query("INSERT INTO ledger_entries(uid,mode,order_id,entry_type,amount,metadata) VALUES($1,'DEMO',$2,'TRADE_REALIZED_PNL',$3,$4::jsonb)",[uid,order.rows[0].id,net,JSON.stringify({positionId:p.id,reason,entry,exit:fill,grossPnl:pnl,fee,slippage})]);
 await c.query("INSERT INTO audit_events(uid,actor_uid,event_type,details) VALUES($1,$1,'DEMO_POSITION_CLOSED',$2::jsonb)",[uid,JSON.stringify({positionId:p.id,reason,exit:fill,pnl,fee})]);
 await c.query('COMMIT');return {closed:true,positionId:p.id,exitPrice:fill,grossPnl:pnl,fee,netPnl:net,reason};
 }catch(e){await c.query('ROLLBACK');throw e}finally{c.release()}
}
export async function enforceDemoStops(uid:string,symbol?:string){
 const db=requirePool();
 const r=await db.query("SELECT id,symbol,side,stop_price,take_profit FROM positions WHERE uid=$1 AND mode='DEMO' AND status='OPEN' AND ($2::text IS NULL OR symbol=$2)",[uid,symbol??null]);
 const results=[];
 for(const p of r.rows){
  const tick=await db.query('SELECT price,event_time FROM market_ticks WHERE symbol=$1 ORDER BY event_time DESC LIMIT 1',[p.symbol]);
  if(!tick.rowCount||Date.now()-new Date(tick.rows[0].event_time).getTime()>15000)continue;
  const price=Number(tick.rows[0].price),stop=Number(p.stop_price);
  const hitStop=p.side==='BUY'?price<=stop:price>=stop;
  const target=p.take_profit===null?false:(p.side==='BUY'?price>=Number(p.take_profit):price<=Number(p.take_profit));
  if(hitStop||target){try{results.push(await closeDemoPosition(uid,p.id,hitStop?'stop_loss':'take_profit'))}catch(e){results.push({positionId:p.id,error:e instanceof Error?e.message:'close_failed'})}}
 }
 return results;
}
