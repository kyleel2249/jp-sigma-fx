// Pure indicator maths (no React Native imports). Every series is aligned 1:1 with the candles; warm-up entries are null.
import type {Candle} from './chartMath';
export type Series=Array<number|null>;

export function ema(values:number[],period:number):Series{
  const out:Series=values.map(()=>null);
  if(period<1||values.length<period)return out;
  const k=2/(period+1);
  let prev=values.slice(0,period).reduce((a,b)=>a+b,0)/period;
  out[period-1]=prev;
  for(let i=period;i<values.length;i++){prev=values[i]!*k+prev*(1-k);out[i]=prev}
  return out;
}
export const emaCloses=(c:Candle[],period:number):Series=>ema(c.map(x=>x.close),period);

export function bollinger(c:Candle[],period=20,mult=2):{mid:Series;upper:Series;lower:Series}{
  const mid:Series=[],upper:Series=[],lower:Series=[];
  for(let i=0;i<c.length;i++){
    if(period<1||i<period-1){mid.push(null);upper.push(null);lower.push(null);continue}
    let sum=0;for(let j=i-period+1;j<=i;j++)sum+=c[j]!.close;
    const mean=sum/period;
    let sq=0;for(let j=i-period+1;j<=i;j++)sq+=(c[j]!.close-mean)**2;
    const sd=Math.sqrt(sq/period);
    mid.push(mean);upper.push(mean+mult*sd);lower.push(mean-mult*sd);
  }
  return{mid,upper,lower};
}

/** Cumulative VWAP over the loaded window (not session-anchored). Null until volume has traded. */
export function vwap(c:Candle[]):Series{
  let pv=0,vol=0;
  return c.map(x=>{pv+=((x.high+x.low+x.close)/3)*x.volume;vol+=x.volume;return vol>0?pv/vol:null});
}

/** Wilder's RSI. */
export function rsi(c:Candle[],period=14):Series{
  const out:Series=c.map(()=>null);
  if(period<1||c.length<=period)return out;
  let gain=0,loss=0;
  for(let i=1;i<=period;i++){const d=c[i]!.close-c[i-1]!.close;if(d>=0)gain+=d;else loss-=d}
  let ag=gain/period,al=loss/period;
  const val=()=>al===0&&ag===0?50:al===0?100:100-100/(1+ag/al);
  out[period]=val();
  for(let i=period+1;i<c.length;i++){
    const d=c[i]!.close-c[i-1]!.close;
    ag=(ag*(period-1)+(d>0?d:0))/period;al=(al*(period-1)+(d<0?-d:0))/period;
    out[i]=val();
  }
  return out;
}

export function macd(c:Candle[],fast=12,slow=26,signalPeriod=9):{macd:Series;signal:Series;hist:Series}{
  const closes=c.map(x=>x.close),f=ema(closes,fast),s=ema(closes,slow);
  const line:Series=closes.map((_,i)=>f[i]!=null&&s[i]!=null?f[i]!-s[i]!:null);
  const start=line.findIndex(v=>v!==null);
  const signal:Series=closes.map(()=>null);
  if(start>=0){
    const part=ema(line.slice(start) as number[],signalPeriod);
    part.forEach((v,i)=>{signal[start+i]=v});
  }
  const hist:Series=line.map((v,i)=>v!=null&&signal[i]!=null?v-signal[i]!:null);
  return{macd:line,signal,hist};
}

/** Min/max of the non-null values in the given series over [from,to). */
export function seriesRange(series:Series[],from:number,to:number):{min:number;max:number}|null{
  let lo=Infinity,hi=-Infinity;
  for(const s of series)for(let i=from;i<to;i++){const v=s[i];if(v!=null){if(v<lo)lo=v;if(v>hi)hi=v}}
  return lo<=hi?{min:lo,max:hi}:null;
}
