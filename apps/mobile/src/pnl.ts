// Unrealized P&L for open demo positions, marked to the latest tick. Values are in quote currency (USDT).
const SCALE=1e10;
export interface PosLike{venue?:string;symbol:string;side:string;quantity_i:number;entry_price_i:number}
export interface TickLike{provider:string;symbol:string;price_i:number}
export function unrealizedPnl(positions:PosLike[],ticks:TickLike[]):number{
  let total=0;
  for(const p of positions){
    const tick=ticks.find(t=>t.symbol===p.symbol&&(!p.venue||t.provider===p.venue));
    if(!tick)continue;
    const dir=p.side==='BUY'?1:-1;
    total+=dir*((tick.price_i-p.entry_price_i)/SCALE)*(p.quantity_i/SCALE);
  }
  return total;
}
