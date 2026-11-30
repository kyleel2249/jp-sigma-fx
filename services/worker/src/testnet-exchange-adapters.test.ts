import test from "node:test";
import assert from "node:assert/strict";
import {emergencyCloseTestnetPosition,submitTestnetMarketOrder,TestnetAdapterError,verifyTestnetProtection} from "./testnet-exchange-adapters.js";
const env={LIVE_EXCHANGE_ENVIRONMENT:"TESTNET",BINANCE_FUTURES_API_KEY:"legacy",BINANCE_FUTURES_API_SECRET:"legacy"};
const order={venue:"BINANCE"as const,symbol:"BTCUSDT"as const,side:"BUY"as const,quantity:"0.01",referencePrice:"50000",stopPrice:"49000",takeProfitPrice:"52000",clientOrderId:"order-12345678"};
test("Binance order submission is disabled",async()=>{
 await assert.rejects(()=>submitTestnetMarketOrder(env,order,async()=>{throw new Error("must not call Binance")}),{code:"UNSUPPORTED_EXCHANGE"});
});
test("Binance protection reconciliation is disabled",async()=>{
 await assert.rejects(()=>verifyTestnetProtection(env,order,async()=>{throw new Error("must not call Binance")}),{code:"UNSUPPORTED_EXCHANGE"});
});
test("Binance emergency close is disabled",async()=>{
 await assert.rejects(()=>emergencyCloseTestnetPosition(env,"BINANCE","BTCUSDT",async()=>{throw new Error("must not call Binance")}),{code:"UNSUPPORTED_EXCHANGE"});
});
test("Bitget remains available and fails closed without its own credentials",async()=>{
 await assert.rejects(()=>submitTestnetMarketOrder(env,{...order,venue:"BITGET"},async()=>Response.json({})),{code:"EXCHANGE_CREDENTIALS_NOT_CONFIGURED"});
});
