// Pure helpers for the EMA-cross parameter steppers (mirrors the Worker's bounds).
export interface EmaParams{fast:number;slow:number;sl:number;tp:number}
export const DEFAULT_EMA:EmaParams={fast:9,slow:21,sl:0.5,tp:1};
export const BOUNDS={fast:[2,50],slow:[3,200],sl:[0.1,10],tp:[0.1,20]} as const;
const round=(v:number)=>Math.round(v*100)/100;

export function step(p:EmaParams,key:keyof EmaParams,dir:1|-1):EmaParams{
  const [lo,hi]=BOUNDS[key],inc=key==='sl'||key==='tp'?(key==='sl'?0.1:0.25):1;
  const next:EmaParams={...p,[key]:Math.min(hi,Math.max(lo,round(p[key]+dir*inc)))};
  if(next.slow<=next.fast){ // keep slow above fast
    if(key==='fast')next.slow=Math.min(BOUNDS.slow[1],next.fast+1);
    else next.fast=Math.max(BOUNDS.fast[0],next.slow-1);
  }
  return next;
}
export function paramsValid(p:EmaParams):boolean{
  return p.fast>=BOUNDS.fast[0]&&p.fast<=BOUNDS.fast[1]&&p.slow>=BOUNDS.slow[0]&&p.slow<=BOUNDS.slow[1]&&p.slow>p.fast&&p.sl>=BOUNDS.sl[0]&&p.sl<=BOUNDS.sl[1]&&p.tp>=BOUNDS.tp[0]&&p.tp<=BOUNDS.tp[1];
}
export const paramQuery=(p:EmaParams):string=>'&fast='+p.fast+'&slow='+p.slow+'&sl='+p.sl+'&tp='+p.tp;
