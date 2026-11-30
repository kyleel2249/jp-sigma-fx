// Pure chart logic (no React Native imports) so it can be unit-tested with `npm test`.
export type Venue='BINANCE'|'BITGET';
/** Chart data sources: the two crypto exchanges, or the owner's MetaTrader 5 terminal. */
export type ChartVenue=Venue|'MT5';
export type IntervalId='1m'|'5m'|'15m'|'1h'|'4h';
export const INTERVALS:IntervalId[]=['1m','5m','15m','1h','4h'];
export const MAX_CANDLES=100;
export const DEFAULT_VISIBLE=60,MIN_VISIBLE=20;
export const BITGET_WS_URL='wss://ws.bitget.com/v2/ws/public';

export interface Candle{time:number;open:number;high:number;low:number;close:number;volume:number}
export interface ApiCandle{time:string|number;open:string|number;high:string|number;low:string|number;close:string|number;volume?:string|number}
export interface PriceScale{min:number;max:number}

const INTERVAL_MS:Record<IntervalId,number>={'1m':60_000,'5m':300_000,'15m':900_000,'1h':3_600_000,'4h':14_400_000};
export const intervalMs=(i:IntervalId):number=>INTERVAL_MS[i];
export const isValidSymbol=(s:string):boolean=>/^[A-Z0-9]{2,40}USDT$/.test(s);

export function toCandle(c:ApiCandle):Candle|null{
  const n={time:Number(c.time),open:Number(c.open),high:Number(c.high),low:Number(c.low),close:Number(c.close),volume:Number(c.volume??0)};
  const finite=Object.values(n).every(v=>Number.isFinite(v));
  return finite&&n.open>0&&n.high>0&&n.low>0&&n.close>0&&n.high>=n.low?n:null;
}

/** Merge one live candle into the series: append, replace the forming candle, or patch an older one. */
export function mergeCandle(list:Candle[],next:Candle,max=MAX_CANDLES):Candle[]{
  const last=list[list.length-1];
  if(!last||next.time>last.time)return [...list,next].slice(-max);
  if(next.time===last.time)return [...list.slice(0,-1),next];
  const idx=list.findIndex(c=>c.time===next.time);
  if(idx<0)return list;
  const copy=list.slice();copy[idx]=next;return copy;
}

export function priceScale(candles:Candle[],padRatio=0.06):PriceScale{
  if(!candles.length)return{min:0,max:1};
  let lo=Infinity,hi=-Infinity;
  for(const c of candles){if(c.low<lo)lo=c.low;if(c.high>hi)hi=c.high}
  if(hi===lo){const d=hi*0.001||1;return{min:lo-d,max:hi+d}}
  const pad=(hi-lo)*padRatio;
  return{min:lo-pad,max:hi+pad};
}
export function priceToY(price:number,scale:PriceScale,height:number):number{
  const span=scale.max-scale.min||1;
  return height-((price-scale.min)/span)*height;
}
export function gridPrices(scale:PriceScale,count=3):number[]{
  const step=(scale.max-scale.min)/(count+1);
  return Array.from({length:count},(_,i)=>scale.min+step*(i+1));
}
/** `digits` fixes the precision (MT5 symbols define their own); otherwise it follows the price size. */
export function formatPrice(v:number,digits?:number):string{
  if(!Number.isFinite(v))return '—';
  if(digits!==undefined&&Number.isInteger(digits)&&digits>=0&&digits<=10)return v.toLocaleString('en-US',{minimumFractionDigits:digits,maximumFractionDigits:digits});
  const a=Math.abs(v);
  const d=a>=1000?2:a>=100?3:a>=1?4:a>=0.1?5:a>=0.01?6:8;
  return v.toLocaleString('en-US',{minimumFractionDigits:Math.min(d,2),maximumFractionDigits:d});
}
export function formatVolume(v:number):string{
  if(!Number.isFinite(v))return '—';
  if(v>=1e9)return (v/1e9).toFixed(2)+'B';
  if(v>=1e6)return (v/1e6).toFixed(2)+'M';
  if(v>=1e3)return (v/1e3).toFixed(2)+'K';
  return v.toFixed(2);
}
export function formatClock(ms:number,interval:IntervalId):string{
  const d=new Date(ms),p=(n:number)=>String(n).padStart(2,'0');
  const hm=p(d.getHours())+':'+p(d.getMinutes());
  return interval==='1h'||interval==='4h'?p(d.getMonth()+1)+'/'+p(d.getDate())+' '+hm:hm;
}
export function changePercent(candles:Candle[]):number|null{
  if(candles.length<2)return null;
  const first=candles[0]!.open,last=candles[candles.length-1]!.close;
  return first>0?((last-first)/first)*100:null;
}

// ---- Exchange streams (public, read-only market data) ----
export const binanceStreamUrl=(symbol:string,interval:IntervalId):string=>'wss://fstream.binance.com/ws/'+symbol.toLowerCase()+'@kline_'+interval;
/** Bitget is case-sensitive: hours are "1H"/"4H". */
export const bitgetGranularity=(i:IntervalId):string=>i==='1h'?'1H':i==='4h'?'4H':i;
export const bitgetChannel=(i:IntervalId):string=>'candle'+bitgetGranularity(i);
export const bitgetSubscribeMessage=(symbol:string,i:IntervalId):string=>JSON.stringify({op:'subscribe',args:[{instType:'USDT-FUTURES',channel:bitgetChannel(i),instId:symbol}]});

export function parseBinanceKline(raw:unknown):Candle|null{
  const k=(raw as {k?:Record<string,unknown>}|null)?.k;
  if(!k)return null;
  return toCandle({time:k.t as number,open:k.o as string,high:k.h as string,low:k.l as string,close:k.c as string,volume:k.v as string});
}
export function parseBitgetMessage(raw:unknown,symbol:string,interval:IntervalId):Candle[]{
  const m=raw as {data?:unknown;arg?:{instId?:string;channel?:string}}|null;
  if(!m||!Array.isArray(m.data)||m.arg?.instId!==symbol||m.arg?.channel!==bitgetChannel(interval))return [];
  const out:Candle[]=[];
  for(const row of m.data as unknown[]){
    if(!Array.isArray(row)||row.length<6)continue;
    const c=toCandle({time:row[0],open:row[1],high:row[2],low:row[3],close:row[4],volume:row[5]});
    if(c)out.push(c);
  }
  return out;
}

/** Simple moving average of closes. Entries before `period` candles exist are null. */
export function sma(candles:Candle[],period:number):Array<number|null>{
  const out:Array<number|null>=[];let sum=0;
  for(let i=0;i<candles.length;i++){
    sum+=candles[i]!.close;
    if(i>=period)sum-=candles[i-period]!.close;
    out.push(period>0&&i>=period-1?sum/period:null);
  }
  return out;
}

/** Inverse of priceToY, used to turn a touch position into a price when dragging order levels. */
export function yToPrice(y:number,scale:PriceScale,height:number):number{
  const span=scale.max-scale.min||1;
  return scale.min+((height-y)/height)*span;
}
/** Returns the key of the level whose line is within `tolerance` px of y, preferring the closest. */
export function nearestLevel<K extends string>(y:number,levels:Array<{key:K;y:number}>,tolerance=18):K|null{
  let best:K|null=null,bestD=tolerance+1;
  for(const l of levels){const d=Math.abs(l.y-y);if(d<bestD){bestD=d;best=l.key}}
  return best;
}
/** Pinch/pan window: how many candles are visible and how many are hidden past the right edge. */
export function clampWindow(total:number,visible:number,panBack:number):{visible:number;panBack:number}{
  const v=Math.max(Math.min(MIN_VISIBLE,total),Math.min(Math.round(visible),total||MIN_VISIBLE));
  return{visible:v,panBack:Math.max(0,Math.min(Math.round(panBack),Math.max(0,total-v)))};
}
