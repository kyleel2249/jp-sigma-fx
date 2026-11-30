import { submitDemoOrder, DemoOrderError } from "./demo.js";
import { analyzeLive } from "./orderflow-data.js";
import { flowSignal } from "./orderflow-signal.js";
const SCALE=10_000_000_000n;
export type AgentId="trend"|"momentum"|"volatility"|"scalping";
const IDS:AgentId[]=["trend","momentum","volatility","scalping"];
export function evaluateAgent(strategy:AgentId,symbol:string,venue:"BINANCE"|"BITGET",prices:number[]){
 if(prices.length<30||prices.some(p=>!Number.isSafeInteger(p)||p<=0))return null;
 const v=prices.slice(-30),last=v[v.length-1]!,change=(last-v[v.length-6]!)/v[v.length-6]!;
 const ema=(a:number[],n:number)=>{const k=2/(n+1);return a.reduce((x,p,i)=>i?p*k+x*(1-k):p,a[0]??0)};
 let side:"BUY"|"SELL"|null=null,confidence=0,stop=last;
 if(strategy==="trend"){const f=ema(v,8),s=ema(v,21);side=f>s&&change>.0004?"BUY":f<s&&change<-.0004?"SELL":null;confidence=Math.min(.9,.55+Math.abs(change)*40);stop=last*(side==="BUY"?.997:1.003)}
 else if(strategy==="momentum"){side=change>.001?"BUY":change<-.001?"SELL":null;confidence=Math.min(.9,.58+Math.abs(change)*35);stop=last*(side==="BUY"?.996:1.004)}
 else if(strategy==="volatility"){const mean=v.reduce((a,b)=>a+b,0)/v.length,sigma=Math.sqrt(v.reduce((a,b)=>a+(b-mean)**2,0)/v.length);side=last>mean+1.5*sigma&&change>0?"BUY":last<mean-1.5*sigma&&change<0?"SELL":null;confidence=Math.min(.88,.6+Math.abs(last-mean)/(sigma||1)*.08);stop=last*(side==="BUY"?.995:1.005)}
 else{const a=v.slice(-8);const f=ema(a,3),s=ema(a,6);side=f>s&&change>.0003?"BUY":f<s&&change<-.0003?"SELL":null;confidence=Math.min(.85,.56+Math.abs(change)*30);stop=last*(side==="BUY"?.998:1.002)}
 const stopI=Math.round(stop),entryI=Math.round(last),distance=Math.abs(entryI-stopI);
 if(!side||confidence<.65||!distance)return null;
 return {strategy,symbol,venue,side,confidence,entryI,stopI,takeProfitI:Math.round(entryI+(side==="BUY"?1:-1)*distance*1.5),reason:strategy+" deterministic signal; momentum "+(change*100).toFixed(3)+"%"};
}
export function sizeAgentOrder(equityI:number,riskBps:number,exposureBps:number,currentExposureI:number,entryI:number,stopI:number){
 if([equityI,riskBps,exposureBps,currentExposureI,entryI,stopI].some(x=>!Number.isSafeInteger(x))||equityI<=0||riskBps<=0||exposureBps<=0||currentExposureI<0||entryI<=0||stopI<=0||entryI===stopI)return 0;
 const equity=BigInt(equityI),capacity=equity*BigInt(exposureBps)/10000n-BigInt(currentExposureI);
 if(capacity<=0n)return 0;
 const riskQty=equity*BigInt(riskBps)/10000n*SCALE/BigInt(Math.abs(entryI-stopI));
 const exposureQty=capacity*SCALE/BigInt(entryI),qty=riskQty<exposureQty?riskQty:exposureQty,n=Number(qty);
 return Number.isSafeInteger(n)&&n>0?n:0;
}
export async function runDemoAgentCycle(db:D1Database,uid:string){
 const [g,a,r,w]=await Promise.all([
  db.prepare("SELECT enabled,emergency_stop FROM global_controls WHERE uid=?").bind(uid).first<{enabled:number;emergency_stop:number}>(),
  db.prepare("SELECT mode,demo_equity_i FROM account_state WHERE uid=?").bind(uid).first<{mode:string;demo_equity_i:number}>(),
  db.prepare("SELECT max_risk_per_trade_bps,max_notional_exposure_bps FROM risk_limits WHERE uid=?").bind(uid).first<{max_risk_per_trade_bps:number;max_notional_exposure_bps:number}>(),
  db.prepare("SELECT venue,symbol FROM market_watchlist WHERE uid=? AND enabled=1 ORDER BY venue,symbol").bind(uid).all<{venue:string;symbol:string}>()
 ]);
 if(!g||!a||!r)return {status:"blocked",reason:"Account or risk settings unavailable",signals:[],orders:[]};
 if(a.mode!=="DEMO")return {status:"blocked",reason:"Agent execution is demo-only",signals:[],orders:[]};
 if(!g.enabled||g.emergency_stop)return {status:"paused",reason:g.emergency_stop?"Emergency stop active":"Global trading disabled",signals:[],orders:[]};
 const enabled=await db.prepare("SELECT strategy_id FROM strategy_controls WHERE uid=? AND enabled=1").bind(uid).all<{strategy_id:string}>();
 const active=enabled.results.map(x=>x.strategy_id).filter((x):x is AgentId=>IDS.includes(x as AgentId));
 const flowOn=enabled.results.some(x=>x.strategy_id==="order-flow");
 if(!active.length&&!flowOn)return {status:"idle",reason:"No implemented agents enabled",signals:[],orders:[]};
 const instruments=w.results.length?w.results:["BTCUSDT","SOPHUSDT","XAUTUSDT"].flatMap(symbol=>[{venue:"BINANCE",symbol},{venue:"BITGET",symbol}]);
 const signals:any[]=[],flow:any[]=[];
 let flowBudget=5; // each analysis makes 7 exchange requests; stay far below the Worker subrequest limit
 for(const item of instruments){if(item.venue!=="BINANCE"&&item.venue!=="BITGET")continue;
  const ticks=await db.prepare("SELECT price_i FROM market_ticks WHERE provider=? AND symbol=? AND julianday(event_time)>=julianday('now','-60 seconds') ORDER BY event_time DESC,id DESC LIMIT 60").bind(item.venue,item.symbol).all<{price_i:number}>();
  const prices=ticks.results.reverse().map(x=>Number(x.price_i));
  for(const id of active){const s=evaluateAgent(id,item.symbol,item.venue,prices);if(s)signals.push(s)}
  if(flowOn&&flowBudget>0){
   flowBudget--;
   try{
    const r=await analyzeLive(item.venue,item.symbol);
    const fs=flowSignal(r.analysis,item.venue,item.symbol);
    if(fs)signals.push(fs);
    flow.push({venue:item.venue,symbol:item.symbol,composite:r.analysis.composite,grade:r.analysis.grade,signal:Boolean(fs),blockedBy:r.analysis.gates.filter(g=>!g.ok).map(g=>g.name+": "+g.detail),errors:r.errors});
   }catch(e){flow.push({venue:item.venue,symbol:item.symbol,signal:false,blockedBy:["analysis failed"],errors:[e instanceof Error?e.message:"error"]})}
  }
 }
 const chosen=new Map<string,any>();
 for(const s of signals){const k=s.venue+":"+s.symbol,old=chosen.get(k);if(!old||s.confidence>old.confidence)chosen.set(k,s)}
 const orders:any[]=[];
 for(const s of chosen.values()){
  const open=await db.prepare("SELECT entry_price_i,quantity_i FROM positions WHERE uid=? AND mode='DEMO' AND status='OPEN'").bind(uid).all<{entry_price_i:number;quantity_i:number}>();
  const exposureI=open.results.reduce((sum,p)=>sum+(BigInt(p.entry_price_i)*BigInt(p.quantity_i))/SCALE,0n);
  const ex=Number(exposureI);
  const quantityI=sizeAgentOrder(a.demo_equity_i,r.max_risk_per_trade_bps,r.max_notional_exposure_bps,ex,s.entryI,s.stopI);
  if(!quantityI){orders.push({status:"risk_rejected",symbol:s.symbol,venue:s.venue});continue}
  const clientOrderId="agent-"+s.venue.toLowerCase()+"-"+s.strategy+"-"+s.symbol.toLowerCase()+"-"+Math.floor(Date.now()/60000);
  try{const result=await submitDemoOrder(db,uid,{clientOrderId,symbol:s.symbol,side:s.side,quantityI,stopPriceI:s.stopI,takeProfitI:s.takeProfitI,venue:s.venue});orders.push({status:"demo_order",strategy:s.strategy,symbol:s.symbol,venue:s.venue,side:s.side,quantityI,order:result.order,idempotent:result.idempotent})}
  catch(e){orders.push({status:"rejected",strategy:s.strategy,symbol:s.symbol,venue:s.venue,code:e instanceof DemoOrderError?e.code:"AGENT_EXECUTION_ERROR",reason:e instanceof Error?e.message:"Unknown error"})}
 }
 return {status:"evaluated",activeStrategies:flowOn?[...active,"order-flow"]:active,flow,signals,selectedSignals:[...chosen.values()],orders,monetaryScale:Number(SCALE),note:"Highest-confidence agent selected per exchange and symbol. Every order passes the existing demo risk engine. No testnet or live orders are sent."};
}