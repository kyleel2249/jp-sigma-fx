// Pure MetaTrader 5 helpers (no React Native imports) so they can be unit-tested with `npm test`.
import {MAX_CANDLES,mergeCandle,type Candle} from './chartMath';
import type {ChartLevel} from './levels';

export interface Mt5Account{login:number;server:string;company:string;currency:string;demo:boolean;balance:number;equity:number;profit:number;marginFree:number;algoTradingEnabled:boolean}
export interface Mt5Status{ownerAllowed:boolean;configured:boolean;connected:boolean;ordersAllowed?:boolean;account?:Mt5Account;reason?:string}
export interface Mt5Position{ticket:string;symbol:string;side:'BUY'|'SELL';volume:number;openPrice:number;currentPrice:number;stopLoss:number|null;takeProfit:number|null;profit:number;digits:number;fromBot:boolean}
export interface Mt5SymbolInfo{symbol:string;description:string;digits:number}
export interface Mt5Order{clientOrderId:string;symbol:string;side:string;volume:number;state:string;source:string;createdAt:string;result?:{reason?:string;warning?:string}}
export interface Mt5Preview{currency:string;quote:{price:number;digits:number;spreadBps:number};plan:{approved:true;volume:number;riskAmount:number;marginRequired:number}|{approved:false;code:string;reason:string}}
export interface Mt5Autotrade{enabled:boolean;symbols:string[];interval:string;maxSymbols:number}

/** Broker symbols are case-sensitive and often have suffixes, e.g. "XAUUSD.m" or "US30.cash". */
export const isValidMt5Symbol=(s:string):boolean=>/^[A-Za-z0-9._#!&+\-]{1,32}$/.test(s);
export const MT5_STALE_MS=60_000;

/** Merges a small "latest candles" poll into the series. A gap (or a shifted time base) asks for a full reload. */
export function applyMt5Update(list:Candle[],incoming:Candle[],intervalMs:number,max=MAX_CANDLES):{candles:Candle[];reload:boolean}{
  const first=incoming[0],last=list[list.length-1];
  if(!first)return{candles:list,reload:false};
  if(!last)return{candles:incoming.slice(-max),reload:false};
  if(!list.some(c=>c.time===first.time)&&(first.time>last.time+intervalMs*1.5||first.time<=last.time))return{candles:list,reload:true};
  return{candles:incoming.reduce((acc,c)=>mergeCandle(acc,c,max),list),reload:false};
}

export function mt5Levels(p:Mt5Position|undefined):ChartLevel[]{
  if(!p)return [];
  const out:ChartLevel[]=[{key:'entry',price:p.openPrice,label:p.side+' '+p.volume}];
  if(p.stopLoss)out.push({key:'stop',price:p.stopLoss});
  if(p.takeProfit)out.push({key:'tp',price:p.takeProfit});
  return out;
}
/** Mirrors the server rules so bad drags are rejected before a request is made. */
export function checkMt5Move(p:Mt5Position,key:'stop'|'tp',price:number):string|null{
  if(!Number.isFinite(price)||price<=0)return 'Invalid price.';
  const buy=p.side==='BUY';
  if(key==='stop'){
    if(p.stopLoss&&(buy?price<p.stopLoss:price>p.stopLoss))return 'A stop can only be tightened, not moved further away.';
    return (buy?price>=p.currentPrice:price<=p.currentPrice)?'The stop must stay on the loss side of the current price.':null;
  }
  return (buy?price<=p.currentPrice:price>=p.currentPrice)?'Take-profit must be on the profit side of the current price.':null;
}
/** Starting stop (0.3% away) and target (1.5 times that distance); the user can edit both. */
export function suggestStops(side:'BUY'|'SELL',price:number,digits:number):{stop:string;target:string}{
  const d=price*0.003,dir=side==='BUY'?1:-1;
  return{stop:(price-dir*d).toFixed(digits),target:(price+dir*d*1.5).toFixed(digits)};
}
export const newClientOrderId=():string=>'m-'+Date.now().toString(36)+'-'+Math.random().toString(36).slice(2,10).padEnd(8,'0');
export const isUnresolved=(state:string):boolean=>state==='UNKNOWN'||state==='SUBMITTING';
