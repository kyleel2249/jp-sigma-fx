import {requirePool} from '../db/pool.js';
import {submitDemoOrder} from '../demo/simulator.js';
export interface Proposal{strategyId:string;symbol:string;side:'BUY'|'SELL';confidence:number;entry:number;stop:number;quantity:number;reason:string}
function ema(values:number[],period:number){const k=2/(period+1);return values.reduce((v,p,i)=>i===0?p:p*k+v*(1-k),values[0]??0)}
export function evaluateMarket(symbol:string,prices:number[]):Proposal|null{
 if(prices.length<30||prices.some(p=>!Number.isFinite(p)||p<=0))return null;
 const fast=ema(prices.slice(-30),8),slow=ema(prices.slice(-30),21),last=prices.at(-1)!;
 const change=(last-prices.at(-6)!)/prices.at(-6)!;
 const side=fast>slow&&change>0.0004?'BUY':fast<slow&&change< -0.0004?'SELL':null;
 if(!side)return null;
 const confidence=Math.min(.9,.55+Math.abs(change)*40);
 const stop=last*(side==='BUY'?.997:.003+1);
 return {strategyId:'trend',symbol,side,confidence,entry:last,stop,quantity:0.001,reason:`EMA trend alignment; 5-tick momentum ${(change*100).toFixed(3)}%`};
}
export async function runAgentCycle(uid:string){
 const db=requirePool();
 const state=await db.query(`SELECT g.enabled,g.emergency_stop,a.mode FROM global_controls g JOIN account_state a ON a.uid=g.uid WHERE g.uid=$1`,[uid]);
 if(!state.rowCount||!state.rows[0].enabled||state.rows[0].emergency_stop)return {status:'paused',reason:'Global controls block agent execution'};
 if(state.rows[0].mode!=='DEMO')return {status:'blocked',reason:'Live strategy execution is not enabled'};
 const strategy=await db.query('SELECT enabled FROM strategy_controls WHERE uid=$1 AND strategy_id=\'trend\'',[uid]);
 if(!strategy.rows[0]?.enabled)return {status:'idle',reason:'Trend strategy is disabled'};
 const ticks=await db.query('SELECT symbol,price FROM market_ticks WHERE event_time>now()-interval \'30 seconds\' ORDER BY symbol,event_time DESC LIMIT 200');
 const groups=new Map<string,number[]>();
 for(const t of ticks.rows){const arr=groups.get(t.symbol)??[];arr.unshift(Number(t.price));groups.set(t.symbol,arr)}
 const outcomes=[];
 for(const [symbol,prices] of groups){
  const p=evaluateMarket(symbol,prices);if(!p||p.confidence<.65)continue;
  // Proposal-only cycle; no order is sent until an explicit, validated execution policy is enabled.
  outcomes.push({status:'proposal',...p});
 }
 return {status:'evaluated',proposals:outcomes};
}
