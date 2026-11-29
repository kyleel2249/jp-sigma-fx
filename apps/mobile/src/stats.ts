// Pure number formatting for performance and backtest cards.
export const fmtPct=(v:number|null|undefined,dp=2):string=>v==null||!Number.isFinite(v)?'—':(v>0?'+':'')+v.toFixed(dp)+'%';
export const fmtRate=(v:number|null|undefined):string=>v==null||!Number.isFinite(v)?'—':(v*100).toFixed(0)+'%';
export const fmtMoney=(v:number|null|undefined):string=>{
  if(v==null||!Number.isFinite(v))return '—';
  const s=Math.abs(v)>=1000?Math.abs(v).toLocaleString('en-US',{maximumFractionDigits:0}):Math.abs(v).toFixed(2);
  return (v<0?'-$':'$')+s;
};
export const fmtRatio=(v:number|null|undefined):string=>v==null||!Number.isFinite(v)?'—':v.toFixed(2);
export const signColor=(v:number|null|undefined,good:string,bad:string,flat:string):string=>v==null||v===0?flat:v>0?good:bad;
