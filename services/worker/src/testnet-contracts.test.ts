import test from "node:test";
import assert from "node:assert/strict";
import {loadTestnetContractRules,parseBitgetContractRules,validateOrderPrecision} from "./testnet-contracts.js";
test("Bitget contract metadata is parsed into exact order increments",()=>{
 const rules=parseBitgetContractRules({symbol:"BTCUSDT",quoteCoin:"USDT",symbolType:"perpetual",symbolStatus:"normal",sizeMultiplier:"0.001",minTradeNum:"0.001",maxMarketOrderQty:"100",priceEndStep:"1",pricePlace:"1",minTradeUSDT:"5"});
 assert.deepEqual(rules,{venue:"BITGET",symbol:"BTCUSDT",quantityStep:"0.001",minimumQuantity:"0.001",maximumQuantity:"100",priceTick:"0.1",minimumNotional:"5",trading:true});
});
test("precision validation enforces Bitget quantity and price increments",()=>{
 const rules={venue:"BITGET"as const,symbol:"BTCUSDT",quantityStep:"0.001",minimumQuantity:"0.001",maximumQuantity:"100",priceTick:"0.1",minimumNotional:"5",trading:true};
 assert.deepEqual(validateOrderPrecision(rules,{quantity:"0.01",referencePrice:"50000",stopPrice:"49000.1",takeProfitPrice:"52000.2"}),{valid:true});
 assert.equal(validateOrderPrecision(rules,{quantity:"0.0001",referencePrice:"50000",stopPrice:"49000.1",takeProfitPrice:null}).valid,false);
});
test("loads Bitget testnet contract metadata from its fixed API host",async()=>{
 let requested="";
 const rules=await loadTestnetContractRules("BITGET","BTCUSDT",async(input)=>{requested=String(input);return Response.json({code:"00000",data:[{symbol:"BTCUSDT",quoteCoin:"USDT",symbolType:"perpetual",symbolStatus:"normal",sizeMultiplier:"0.001",minTradeNum:"0.001",maxMarketOrderQty:"100",priceEndStep:"1",pricePlace:"1"}]})});
 assert.equal(requested,"https://api.bitget.com/api/v2/mix/market/contracts?productType=USDT-FUTURES&symbol=BTCUSDT");
 assert.equal(rules.venue,"BITGET");
});
