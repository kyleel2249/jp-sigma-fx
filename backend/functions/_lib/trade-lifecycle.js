export function makeTradeLifecycle(input={}) {
  if(!input.tradeId || !input.entrySession || !input.entryTime || !Number.isFinite(Date.parse(input.entryTime))) throw new Error("valid_tradeId_entrySession_entryTime_required");
  if(input.exitTime && !Number.isFinite(Date.parse(input.exitTime))) throw new Error("invalid_exitTime");
  return {tradeId:String(input.tradeId),entrySession:String(input.entrySession).toUpperCase(),entryTime:input.entryTime,exitSession:input.exitSession?String(input.exitSession).toUpperCase():null,exitTime:input.exitTime||null,closed:Boolean(input.exitTime),countingKey:String(input.tradeId)};
}
