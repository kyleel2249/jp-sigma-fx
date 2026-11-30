// Pure order-ticket maths (no React Native imports). Quantity is sized from risk so the stop-loss defines the loss.
export type Side='BUY'|'SELL';
export interface Ticket{side:Side;entry:number;stop:number;target:number|null;equity:number;riskPct:number;maxNotional?:number}
export interface TicketCheck{ok:boolean;problems:string[];riskAmount:number;quantity:number;notional:number;rewardRisk:number|null;stopDistancePct:number;leverage:number}

/** Stop and target must be on the correct side of entry. */
export function sideProblems(side:Side,entry:number,stop:number,target:number|null):string[]{
  const out:string[]=[];
  if(!(entry>0))out.push('Enter a valid entry price.');
  if(!(stop>0))out.push('Enter a valid stop-loss.');
  else if(entry>0&&(side==='BUY'?stop>=entry:stop<=entry))out.push(side==='BUY'?'For a long, the stop-loss must be below the entry.':'For a short, the stop-loss must be above the entry.');
  if(target!==null){
    if(!(target>0))out.push('Enter a valid take-profit.');
    else if(entry>0&&(side==='BUY'?target<=entry:target>=entry))out.push(side==='BUY'?'For a long, the take-profit must be above the entry.':'For a short, the take-profit must be below the entry.');
  }
  return out;
}
export function rewardRisk(side:Side,entry:number,stop:number,target:number|null):number|null{
  if(target===null||sideProblems(side,entry,stop,target).length)return null;
  return Math.abs(target-entry)/Math.abs(entry-stop);
}
/** Position size that risks `riskPct` of equity between entry and stop, rounded down to the contract step. */
export function sizeForRisk(equity:number,riskPct:number,entry:number,stop:number,step=0):number{
  const dist=Math.abs(entry-stop);
  if(!(equity>0)||!(riskPct>0)||!(entry>0)||!(dist>0))return 0;
  const raw=(equity*riskPct/100)/dist;
  if(step>0)return Math.floor(raw/step+1e-9)*step;
  return raw;
}
export function checkTicket(t:Ticket,step=0):TicketCheck{
  const problems=sideProblems(t.side,t.entry,t.stop,t.target);
  let quantity=problems.length?0:sizeForRisk(t.equity,t.riskPct,t.entry,t.stop,step);
  if(quantity>0&&t.maxNotional!==undefined){if(!Number.isFinite(t.maxNotional)||t.maxNotional<=0){quantity=0;problems.push('Enter a valid allocation of at least $1.');}else{const cap=t.maxNotional/t.entry;const capped=step>0?Math.floor(cap/step+1e-9)*step:cap;quantity=Math.min(quantity,capped);}}
  const notional=quantity*t.entry;
  if(!problems.length&&quantity<=0)problems.push(t.maxNotional!==undefined?'Allocation is below this market’s minimum tradable size.':'Risk amount is too small for this stop distance.');
  return{ok:problems.length===0,problems,riskAmount:quantity*Math.abs(t.entry-t.stop),quantity,notional,
    rewardRisk:rewardRisk(t.side,t.entry,t.stop,t.target),stopDistancePct:t.entry>0?Math.abs(t.entry-t.stop)/t.entry*100:0,leverage:t.equity>0?notional/t.equity:0};
}
/** Decimal string without exponent or trailing zeros (max 8 places) for the Worker's parser. */
export const qtyString=(n:number):string=>n.toFixed(8).replace(/0+$/,'').replace(/\.$/,'');
/** Unique, retry-safe client order id. */
export const newClientOrderId=(symbol:string,now=Date.now(),rand=Math.random()):string=>'app-'+symbol.toLowerCase()+'-'+now.toString(36)+'-'+Math.floor(rand*1e9).toString(36);
/** Price string for the Worker: up to 8 decimals, no exponent, no trailing zeros. */
export const priceStringForOrder=(n:number):string=>qtyString(n);
