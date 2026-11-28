export type AccountMode='DEMO'|'LIVE';
export type ServiceStatus='READY'|'DEGRADED'|'OFFLINE'|'DISABLED';
export type StrategyId='trend'|'momentum'|'volatility'|'smc'|'fvg'|'order-flow'|'vwap'|'reversal'|'scalping';
export interface HealthResponse{status:'ok';service:string;version:string;timestamp:string}
export interface StrategyControl{strategyId:StrategyId;enabled:boolean}
export interface RiskLimits{maxDailyLossPercent:number;maxDrawdownPercent:number;maxOpenPositions:number;maxRiskPerTradePercent:number;maxNotionalExposurePercent:number}
export interface OrderIntent{clientOrderId:string;accountMode:AccountMode;venue:string;symbol:string;side:'BUY'|'SELL';quantity:string;orderType:'MARKET'|'LIMIT';limitPrice?:string}
