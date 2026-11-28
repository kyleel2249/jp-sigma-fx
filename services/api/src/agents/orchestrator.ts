import {requirePool} from '../db/pool.js';
import {submitDemoOrder,DemoExecutionError} from '../demo/simulator.js';
export type StrategyId='trend'|'momentum'|'volatility'|'scalping';
export const IMPLEMENTED_STRATEGIES:StrategyId[]=['trend','momentum','volatility','scalping'];
export interface Proposal{strategyId:StrategyId;symbol:string;side:'BUY'|'SELL';confidence:number;entry:number;stop:number;quantity:number;takeProfit:number;reason:string}
function ema(v:number[],p:number){const k=2/(p+1);return v.reduce((a,x,i)=>i===0?x:x*k+a*(1-k),v[0]??0)}
export function calculatePositionSize(equity:number,riskPct:number,maxExposurePct:number,currentExposure:number,entry:number,stop:number){
 const values=[equity,riskPct,maxExposurePct,currentExposure,entry,stop];
 if(values.some(v=>!Number.isFinite(v))||equity<=0||riskPct<=0||maxExposurePct<=0||currentExposure<0||entry<=0||Math.abs(entry-stop)<=0)return 0;
 const riskBudget=equity*riskPct/100*.5;
 const riskQuantity=riskBudget/Math.abs(entry-stop);
 const exposureQuantity=Math.max(0,(equity*maxExposurePct/100-currentExposure)/entry);
 return Math.floor(Math.min(riskQuantity,exposureQuantity)*1e8)/1e8;
}
export function evaluateStrategy(strategy:StrategyId,symbol:string,prices:number[]):Proposal|null{
 if(prices.length<30||prices.some(p=>!Number.isFinite(p)||p<=0))return null;
 const sample=prices.slice(-30),last=sample.at(-1)!,prior=sample.at(-6)!,change=(last-prior)/prior;
 let side:'BUY'|'SELL'|null=null,confidence=.0,stop=last;
 if(strategy==='trend'){
  const fast=ema(sample,8),slow=ema(sample,21);
  side=fast>slow&&change>.0004?'BUY':fast<slow&&change<-.0004?'SELL':null;
  confidence=Math.min(.9,.55+Math.abs(change)*40);stop=last*(side==='BUY'?.997:1.003);
 }else if(strategy==='momentum'){
  side=change>.001?'BUY':change<-.001?'SELL':null;
  confidence=Math.min(.9,.58+Math.abs(change)*35);stop=last*(side==='BUY'?.996:1.004);
 }else if(strategy==='volatility'){
  const mean=sample.reduce((a,b)=>a+b,0)/sample.length;
  const variance=sample.reduce((a,b)=>a+(b-mean)**2,0)/sample.length;
  const sigma=Math.sqrt(variance);
  side=last>mean+1.5*sigma&&change>0?'BUY':last<mean-1.5*sigma&&change<0?'SELL':null;
  confidence=Math.min(.88,.6+Math.abs(last-mean)/(sigma||1)*.08);stop=last*(side==='BUY'?.995:1.005);
 }else{
  const micro=ema(sample.slice(-8),3),base=ema(sample.slice(-8),6);
  side=micro>base&&change>.0003?'BUY':micro<base&&change<-.0003?'SELL':null;
  confidence=Math.min(.85,.56+Math.abs(change)*30);stop=last*(side==='BUY'?.998:1.002);
 }
 if(!side)return null;
 const takeProfit=last+(side==='BUY'?1:-1)*Math.abs(last-stop)*1.5;
 return {strategyId:strategy,symbol,side,confidence,entry:last,stop,takeProfit,quantity:.001,reason:`${strategy} deterministic signal; 5-tick momentum ${(change*100).toFixed(3)}%`};
}
export async function runAgentCycle(uid:string){
 const db=requirePool();
 const state=await db.query("SELECT g.enabled,g.emergency_stop,a.mode FROM global_controls g JOIN account_state a ON a.uid=g.uid WHERE g.uid=$1",[uid]);
 if(!state.rowCount||!state.rows[0].enabled||state.rows[0].emergency_stop)return {status:'paused',reason:'Global controls block agent execution'};
 if(state.rows[0].mode!=='DEMO')return {status:'blocked',reason:'Live strategy execution is disabled'};
 const enabled=await db.query('SELECT strategy_id FROM strategy_controls WHERE uid=$1 AND enabled=true',[uid]);
 const active=enabled.rows.map(r=>String(r.strategy_id)).filter((id):id is StrategyId=>IMPLEMENTED_STRATEGIES.includes(id as StrategyId));
 if(!active.length)return {status:'idle',reason:'No implemented strategies are enabled'};
 const ticks=await db.query("SELECT symbol,price FROM (SELECT symbol,price,event_time,row_number() OVER(PARTITION BY symbol ORDER BY event_time DESC) n FROM market_ticks WHERE event_time>now()-interval '30 seconds') t WHERE n<=60 ORDER BY symbol,event_time",[ ]);
 const groups=new Map<string,number[]>();
 for(const t of ticks.rows){const a=groups.get(t.symbol)??[];a.push(Number(t.price));groups.set(t.symbol,a)}
 const outcomes=[];
 for(const [symbol,prices] of groups)for(const strategy of active){
  const p=evaluateStrategy(strategy,symbol,prices);if(!p||p.confidence<.65)continue;
  const sizing=await db.query(`SELECT a.demo_equity,r.max_risk_per_trade_pct,r.max_notional_exposure_pct,
   (SELECT COALESCE(SUM(entry_price*quantity),0)::numeric FROM positions WHERE uid=$1 AND mode='DEMO' AND status='OPEN') AS current_exposure
   FROM account_state a JOIN risk_limits r ON r.uid=a.uid WHERE a.uid=$1`,[uid]);
  if(!sizing.rowCount)continue;
  const size=calculatePositionSize(Number(sizing.rows[0].demo_equity),Number(sizing.rows[0].max_risk_per_trade_pct),Number(sizing.rows[0].max_notional_exposure_pct),Number(sizing.rows[0].current_exposure),p.entry,p.stop);
  if(size<=0){outcomes.push({status:'risk_rejected',proposal:p,code:'NO_POSITION_CAPACITY',reason:'Risk or exposure budget leaves no positive order size'});continue}
  const sizedProposal={...p,quantity:size};
  try{const r=await submitDemoOrder(uid,{clientOrderId:`agent-${strategy}-${symbol}-${Math.floor(Date.now()/60000)}`,symbol,side:p.side,quantity:size,stopPrice:p.stop,takeProfit:p.takeProfit});
   outcomes.push({status:'demo_order',proposal:sizedProposal,order:r.order,idempotent:r.idempotent});
  }catch(e){outcomes.push({status:'risk_rejected',proposal:sizedProposal,code:e instanceof DemoExecutionError?e.code:'EXECUTION_ERROR',reason:e instanceof Error?e.message:'unknown'})}
 }
 return {status:'evaluated',activeStrategies:active,orders:outcomes};
}
