// Pure helpers for the Order Flow panel (types mirror the Worker's /v1/orderflow response).
import type {ChartLevel} from './levels';
import {newClientOrderId,priceStringForOrder,qtyString} from './orderMath';

export interface FlowWall{side:'BID'|'ASK';price:number;qty:number;notional:number;distanceBps:number;multiple:number;share:number}
export interface FlowComponent{key:'imbalance'|'walls'|'delta'|'events'|'mtf';label:string;score:number;weight:number;reasons:string[]}
export interface FlowGate{name:string;ok:boolean;detail:string}
export interface FlowTf{tf:string;dir:'UP'|'DOWN'|'FLAT';weight:number}
export interface FlowEvent{kind:'ABSORPTION'|'REJECTION';side:'BUY'|'SELL';strength:number;detail:string}
export interface FlowDelta{buyVol:number;sellVol:number;delta:number;ratio:number;trades:number;cvd:number[];priceChangeBps:number;acceleration:number}
export interface FlowPlan{valid:boolean;reason?:string;side:'BUY'|'SELL';entry:number;stop:number;takeProfit:number;rewardRisk:number;stopDistanceBps:number}
export interface FlowAnalysis{
  ok:boolean;direction:'BULLISH'|'BEARISH'|'NEUTRAL';composite:number;grade:'NONE'|'EARLY'|'CONFIRMED'|'HIGH';side:'BUY'|'SELL'|null;confidence:number;
  components:FlowComponent[];gates:FlowGate[];warnings:string[];mid:number|null;spreadBps:number|null;
  walls:{bids:FlowWall[];asks:FlowWall[]};delta:FlowDelta|null;events:FlowEvent[];mtf:{perTf:FlowTf[];bias:number};plan:FlowPlan|null;
}
export interface FlowOrder{side:'BUY'|'SELL';quantityI:number;quantity:number;stopPriceI:number;takeProfitI:number;riskAmount:number}
export interface FlowRisk{approved:boolean;code?:string;reason?:string}
export interface FlowResponse{venue:string;symbol:string;fetchedAt:number;errors:string[];analysis:FlowAnalysis;order:FlowOrder|null;riskPreview:FlowRisk|null}

const SCALE=1e10;
/** Centered score bar: returns where the fill starts and how wide it is, as percentages of the track (score in [-1, 1]). */
export function scoreBar(score:number):{left:number;width:number;positive:boolean}{
  const s=Math.max(-1,Math.min(1,Number.isFinite(score)?score:0));
  return{left:s>=0?50:50+s*50,width:Math.abs(s)*50,positive:s>=0};
}
/** Same idea for the -100..+100 composite. */
export const compositeBar=(composite:number)=>scoreBar(composite/100);

export function fmtNotional(n:number):string{
  if(!Number.isFinite(n))return '—';
  const a=Math.abs(n);
  return '$'+(a>=1e9?(a/1e9).toFixed(2)+'B':a>=1e6?(a/1e6).toFixed(2)+'M':a>=1e3?(a/1e3).toFixed(1)+'K':a.toFixed(0));
}
export const gradeLabel=(g:FlowAnalysis['grade']):string=>g==='HIGH'?'High conviction':g==='CONFIRMED'?'Confirmed':g==='EARLY'?'Early':'No signal';
export const dirArrow=(d:'UP'|'DOWN'|'FLAT'):string=>d==='UP'?'↑':d==='DOWN'?'↓':'→';

/** Nearest bid and ask walls as chart lines. */
export function wallLevels(r:FlowResponse|null,venue:string,symbol:string):ChartLevel[]{
  if(!r||r.venue!==venue||r.symbol!==symbol)return [];
  const out:ChartLevel[]=[];
  const b=r.analysis.walls.bids[0],a=r.analysis.walls.asks[0];
  if(b)out.push({key:'bidWall',price:b.price,label:'BID WALL '+b.multiple.toFixed(1)+'x'});
  if(a)out.push({key:'askWall',price:a.price,label:'ASK WALL '+a.multiple.toFixed(1)+'x'});
  return out;
}
/** A signal can be traded only when all gates passed and the risk engine's dry run approved it. */
export const canTrade=(r:FlowResponse|null):boolean=>Boolean(r&&r.analysis.ok&&r.order&&r.riskPreview?.approved);

/** Body for POST /v1/demo/orders built from the server's risk-sized plan. */
export function orderBody(r:FlowResponse,now=Date.now(),rand=Math.random()):Record<string,unknown>|null{
  if(!canTrade(r)||!r.order)return null;
  const o=r.order;
  return{clientOrderId:newClientOrderId('of-'+r.symbol,now,rand),venue:r.venue,symbol:r.symbol,side:o.side,quantity:qtyString(o.quantity),stopPrice:priceStringForOrder(o.stopPriceI/SCALE),takeProfit:priceStringForOrder(o.takeProfitI/SCALE)};
}
export function ageSeconds(fetchedAt:number,now=Date.now()):number{return Math.max(0,Math.round((now-fetchedAt)/1000))}
