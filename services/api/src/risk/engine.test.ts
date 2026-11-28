import test from 'node:test';
import assert from 'node:assert/strict';
import {evaluateRisk,type RiskInput} from './engine.js';
const base:RiskInput={equity:10000,dailyRealizedPnl:0,peakEquity:10000,openPositions:0,maxDailyLossPct:3,maxDrawdownPct:8,maxOpenPositions:3,maxRiskPerTradePct:.5,maxNotionalExposurePct:200,currentExposure:0,quantity:1,entryPrice:100,stopPrice:95,dataAgeMs:100,maxDataAgeMs:5000,globalEnabled:true,emergencyStop:false,liveUnlocked:false,mode:'DEMO'};
function denied(input:RiskInput,code:string){const result=evaluateRisk(input);assert.equal(result.approved,false);if(!result.approved)assert.equal(result.code,code)}
test('approves a valid demo proposal within risk budget',()=>assert.equal(evaluateRisk(base).approved,true));
test('blocks when global switch is off',()=>denied({...base,globalEnabled:false},'TRADING_DISABLED'));
test('emergency stop overrides global activation',()=>denied({...base,emergencyStop:true},'EMERGENCY_STOP'));
test('blocks live mode until explicitly unlocked',()=>denied({...base,mode:'LIVE',liveUnlocked:false},'LIVE_LOCKED'));
test('blocks stale market data',()=>denied({...base,dataAgeMs:5001},'STALE_MARKET_DATA'));
test('blocks trade risk above cap',()=>denied({...base,quantity:20},'TRADE_RISK_LIMIT'));
test('blocks daily loss cap',()=>denied({...base,dailyRealizedPnl:-300},'DAILY_LOSS_LIMIT'));
test('blocks excessive drawdown',()=>denied({...base,equity:9100,peakEquity:10000},'DRAWDOWN_LIMIT'));
test('rejects zero stop distance',()=>denied({...base,stopPrice:100},'INVALID_STOP'));
test('blocks at the maximum open-position count',()=>denied({...base,openPositions:3},'POSITION_LIMIT'));
test('rejects non-finite prices',()=>denied({...base,entryPrice:Number.NaN},'INVALID_INPUT'));
test('blocks gross notional exposure above account ceiling',()=>denied({...base,currentExposure:20000},'EXPOSURE_LIMIT'));
