import test from "node:test";
import assert from "node:assert/strict";
import {submitTestnetMarketOrder,TestnetAdapterError,verifyTestnetProtection,emergencyCloseTestnetPosition,type TestnetOrderInput} from "./testnet-exchange-adapters.js";
const env={LIVE_EXCHANGE_ENVIRONMENT:"TESTNET",BITGET_FUTURES_API_KEY:"k",BITGET_FUTURES_API_SECRET:"s",BITGET_FUTURES_PASSPHRASE:"p"};
const valid:TestnetOrderInput={venue:"BITGET",symbol:"BTCUSDT",side:"BUY",quantity:"0.01",referencePrice:"50000",stopPrice:"49000",takeProfitPrice:"52000",clientOrderId:"order-12345678"};
test("Bitget order submission rejects malformed order protection before network access",async()=>{
 await assert.rejects(()=>submitTestnetMarketOrder(env,{...valid,stopPrice:"51000"},async()=>{throw new Error("must not call upstream")}),{code:"INVALID_ORDER_PROTECTION"});
});
test("Bitget order submission requires a valid account mode before placing orders",async()=>{
 await assert.rejects(()=>submitTestnetMarketOrder(env,valid,async()=>Response.json({code:"00000",data:[{marginCoin:"USDT",posMode:"hedge_mode",marginMode:"isolated"}]})),{code:"UNSUPPORTED_POSITION_MODE"});
});
test("Bitget protection reconciliation rejects missing open positions",async()=>{
 await assert.rejects(()=>verifyTestnetProtection(env,valid,async()=>Response.json({code:"00000",data:{total:"0"}})),{code:"POSITION_NOT_FOUND"});
});
test("Bitget emergency close verifies flat state",async()=>{
 let calls=0;
 const result=await emergencyCloseTestnetPosition(env,"BITGET","BTCUSDT",async()=>{calls++;return Response.json({code:"00000",data:{total:"0"}})});
 assert.deepEqual(result,{venue:"BITGET",symbol:"BTCUSDT",flat:true});assert.equal(calls,2);
});
test("Bitget credentials are required before any upstream request",async()=>{
 await assert.rejects(()=>submitTestnetMarketOrder({LIVE_EXCHANGE_ENVIRONMENT:"TESTNET"},valid,async()=>Response.json({})),{code:"EXCHANGE_CREDENTIALS_NOT_CONFIGURED"});
});
