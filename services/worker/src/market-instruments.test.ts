import test from "node:test";
import assert from "node:assert/strict";
import { normalizeInstrumentCatalog } from "./market-instruments.js";

test("Bitget catalogue keeps USDT perpetuals and normalizes precision", () => {
  const result=normalizeInstrumentCatalog("BITGET",{code:"00000",data:[
    {symbol:"ETHUSDT",baseCoin:"ETH",quoteCoin:"USDT",symbolType:"perpetual",symbolStatus:"normal",sizeMultiplier:"0.01",minTradeNum:"0.01",maxMarketOrderQty:"1000",priceEndStep:"5",pricePlace:"2",minTradeUSDT:"5",maxLever:"50"},
    {symbol:"ETHUSDT_OLD",baseCoin:"ETH",quoteCoin:"USDT",symbolType:"delivery",symbolStatus:"normal"},
    {symbol:"SOLUSDT",baseCoin:"SOL",quoteCoin:"USDC",symbolType:"perpetual",symbolStatus:"normal"},
  ]});
  assert.equal(result.length,1);assert.equal(result[0]?.venue,"BITGET");
  assert.equal(result[0]?.priceTick,"0.05");assert.equal(result[0]?.maximumLeverage,"50");
});
test("invalid Bitget catalogue payloads fail closed",()=>{
  assert.throws(()=>normalizeInstrumentCatalog("BITGET",{}),/INVALID_BITGET/);
  assert.throws(()=>normalizeInstrumentCatalog("BITGET",{code:"400",data:[]}),/INVALID_BITGET/);
});
