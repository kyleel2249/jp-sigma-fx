export interface RiskInput{
 equity:number;dailyRealizedPnl:number;peakEquity:number;openPositions:number;
 maxDailyLossPct:number;maxDrawdownPct:number;maxOpenPositions:number;maxRiskPerTradePct:number;maxNotionalExposurePct:number;currentExposure:number;
 quantity:number;entryPrice:number;stopPrice:number;dataAgeMs:number;maxDataAgeMs:number;
 globalEnabled:boolean;emergencyStop:boolean;liveUnlocked:boolean;mode:'DEMO'|'LIVE';
}
export type RiskResult={approved:true;riskAmount:number;riskPct:number}|{approved:false;code:string;reason:string};
const finite=(n:number)=>Number.isFinite(n);
export function evaluateRisk(x:RiskInput):RiskResult{
 const values=[x.equity,x.dailyRealizedPnl,x.peakEquity,x.quantity,x.entryPrice,x.stopPrice,x.dataAgeMs,x.maxNotionalExposurePct,x.currentExposure];
 if(!values.every(finite)||x.equity<=0||x.peakEquity<=0||x.quantity<=0||x.entryPrice<=0||x.stopPrice<=0)
  return {approved:false,code:'INVALID_INPUT',reason:'Risk inputs must be finite and positive where required'};
 if(x.emergencyStop)return {approved:false,code:'EMERGENCY_STOP',reason:'Emergency stop is active'};
 if(!x.globalEnabled)return {approved:false,code:'TRADING_DISABLED',reason:'Global trading is deactivated'};
 if(x.mode==='LIVE'&&!x.liveUnlocked)return {approved:false,code:'LIVE_LOCKED',reason:'Live execution has not passed release authorization'};
 if(x.dataAgeMs<0||x.dataAgeMs>x.maxDataAgeMs)return {approved:false,code:'STALE_MARKET_DATA',reason:'Market data is stale or has invalid event time'};
 if(x.dailyRealizedPnl<=-(x.equity*x.maxDailyLossPct/100))return {approved:false,code:'DAILY_LOSS_LIMIT',reason:'Daily loss limit reached'};
 const drawdown=(x.peakEquity-x.equity)/x.peakEquity*100;
 if(drawdown>=x.maxDrawdownPct)return {approved:false,code:'DRAWDOWN_LIMIT',reason:'Maximum drawdown limit reached'};
 if(x.openPositions>=x.maxOpenPositions)return {approved:false,code:'POSITION_LIMIT',reason:'Maximum open positions reached'};
 const stopDistance=Math.abs(x.entryPrice-x.stopPrice);
 if(stopDistance<=0)return {approved:false,code:'INVALID_STOP',reason:'Stop loss must differ from entry price'};
 const proposedNotional=x.entryPrice*x.quantity;
 if(x.currentExposure+proposedNotional>x.equity*x.maxNotionalExposurePct/100)return {approved:false,code:'EXPOSURE_LIMIT',reason:'Maximum gross notional exposure would be exceeded'};
 const riskAmount=stopDistance*x.quantity;
 const riskPct=riskAmount/x.equity*100;
 if(riskPct>x.maxRiskPerTradePct)return {approved:false,code:'TRADE_RISK_LIMIT',reason:'Proposed trade risk exceeds per-trade limit'};
 return {approved:true,riskAmount,riskPct};
}
