import {requirePool} from '../db/pool.js';
import {submitDemoOrder,DemoExecutionError} from '../demo/simulator.js';
export interface Proposal{strategyId:string;symbol:string;side:'BUY'|'SELL';confidence:number;entry:number;stop:number;quantity:number;reason:string}
function ema(v:number[],p:number){const k=2/(p+1);return v.reduce((a,x,i)=>i===0?x:x*k+a*(1-k),v[0]??0)}
export function evaluateMarket(symbol:string,prices:number[]):Proposal|null{
 if(prices.length<30||prices.some(p=>!Number.isFinite(p)||p<=0))return null;
 const sample=prices.slice(-30),fast=ema(sample,8),slow=ema(sample,21),last=sample.at(-1)!,prior=sample.at(-6)!;
 const change=(last-prior)/prior,side=fast>slow&&change>.0004?'BUY':fast<slow&&change<-.0004?'SELL':null;
 if(!side)return null;
 return {strategyId:'trend',symbol,side,confidence:Math.min(.9,.55+Math.abs(change)*40),entry:last,stop:last*(side==='BUY'?.997:1.003),quantity:.001,reason:`EMA(8/21) trend and 5-tick momentum ${(change*100).toFixed(3)}%`};
}
export async function runAgentCycle(uid:string){
 const db=requirePool();
 const state=await db.query("SELECT g.enabled,g.emergency_stop,a.mode FROM global_controls g JOIN account_state a ON a.uid=g.uid WHERE g.uid=$1",[uid]);
 if(!state.rowCount||!state.rows[0].enabled||state.rows[0].emergency_stop)return {status:'paused',reason:'Global controls block agent execution'};
 if(state.rows[0].mode!=='DEMO')return {status:'blocked',reason:'Live strategy execution is disabled'};
 const strategy=await db.query("SELECT enabled FROM strategy_controls WHERE uid=$1 AND strategy_id='trend'",[uid]);
 if(!strategy.rows[0]?.enabled)return {status:'idle',reason:'Trend strategy is disabled'};
 const ticks=await db.query("SELECT symbol,price FROM (SELECT symbol,price,event_time,row_number() OVER(PARTITION BY symbol ORDER BY event_time DESC) n FROM market_ticks WHERE event_time>now()-interval '30 seconds') t WHERE n<=60 ORDER BY symbol,event_time",[ ]);
 const groups=new Map<string,number[]>();
 for(const t of ticks.rows){const a=groups.get(t.symbol)??[];a.push(Number(t.price));groups.set(t.symbol,a)}
 const outcomes=[];
 for(const [symbol,prices] of groups){
  const p=evaluateMarket(symbol,prices);if(!p||p.confidence<.65)continue;
  try{const r=await submitDemoOrder(uid,{clientOrderId:`agent-trend-${symbol}-${Math.floor(Date.now()/30000)}`,symbol,side:p.side,quantity:p.quantity,stopPrice:p.stop});
   outcomes.push({status:'demo_order',proposal:p,order:r.order,idempotent:r.idempotent});
  }catch(e){outcomes.push({status:'risk_rejected',proposal:p,code:e instanceof DemoExecutionError?e.code:'EXECUTION_ERROR',reason:e instanceof Error?e.message:'unknown'})}
 }
 return {status:'evaluated',orders:outcomes};
}
