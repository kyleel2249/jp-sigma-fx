import type {Position} from './types';
const SCALE=1e10;
export type LevelKey='entry'|'stop'|'tp'|'bidWall'|'askWall';
export interface ChartLevel{key:LevelKey;price:number;label?:string}

export const findPosition=(positions:Position[],venue:string,symbol:string):Position|undefined=>
  positions.find(p=>p.symbol===symbol&&(!p.venue||p.venue===venue));

export function levelsForPosition(p:Position|undefined):ChartLevel[]{
  if(!p)return [];
  const out:ChartLevel[]=[{key:'entry',price:p.entry_price_i/SCALE},{key:'stop',price:p.stop_price_i/SCALE}];
  if(p.take_profit_i)out.push({key:'tp',price:p.take_profit_i/SCALE});
  return out;
}
/** Decimal string with at most 8 places and no trailing zeros, as the Worker's parser expects. */
export const priceString=(n:number):string=>n.toFixed(8).replace(/0+$/,'').replace(/\.$/,'');

/** Client-side mirror of the Worker rules so bad drags are rejected before a request is made. */
export function checkMove(p:Position,key:'stop'|'tp',price:number):string|null{
  if(!Number.isFinite(price)||price<=0)return 'Invalid price.';
  const buy=p.side==='BUY',entry=p.entry_price_i/SCALE,stop=p.stop_price_i/SCALE;
  if(key==='stop')return (buy?price<stop:price>stop)?'A stop can only be tightened toward the entry, not moved away from it.':null;
  return (buy?price<=entry:price>=entry)?'Take-profit must be on the profit side of the entry.':null;
}
