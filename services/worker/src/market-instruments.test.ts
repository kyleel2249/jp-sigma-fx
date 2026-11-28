import test from "node:test";
import assert from "node:assert/strict";
import { normalizeInstrumentCatalog } from "./market-instruments.js";

test("Binance catalogue keeps only active USDT-margined perpetual contracts", () => {
  const result = normalizeInstrumentCatalog("BINANCE", { symbols: [
    { symbol:"BTCUSDT",baseAsset:"BTC",quoteAsset:"USDT",marginAsset:"USDT",contractType:"PERPETUAL",status:"TRADING",filters:[
      {filterType:"PRICE_FILTER",tickSize:"0.10"},{filterType:"MARKET_LOT_SIZE",stepSize:"0.001",minQty:"0.001",maxQty:"100"}
    ]},
    { symbol:"BTCUSDT_ quarterly",baseAsset:"BTC",quoteAsset:"USDT",marginAsset:"USDT",contractType:"CURRENT_QUARTER",status:"TRADING",filters:[]},
    { symbol:"ETHUSDT",baseAsset:"ETH",quoteAsset:"USDT",marginAsset:"BTC",contractType:"PERPETUAL",status:"TRADING",filters:[]},
  ]});
  assert.equal(result.length,1);
  assert.equal(result[0]?.symbol,"BTCUSDT");
  assert.equal(result[0]?.quantityStep,"0.001");
});

test("Bitget catalogue keeps USDT perpetuals and normalizes precision", () => {
  const result = normalizeInstrumentCatalog("BITGET", { code:"00000", data:[
    { symbol:"ETHUSDT",baseCoin:"ETH",quoteCoin:"USDT",symbolType:"perpetual",symbolStatus:"normal",sizeMultiplier:"0.01",minTradeNum:"0.01",maxMarketOrderQty:"1000",priceEndStep:"5",pricePlace:"2",minTradeUSDT:"5",maxLever:"50"},
    { symbol:"ETHUSDT_OLD",baseCoin:"ETH",quoteCoin:"USDT",symbolType:"delivery",symbolStatus:"normal"},
    { symbol:"SOLUSDT",baseCoin:"SOL",quoteCoin:"USDC",symbolType:"perpetual",symbolStatus:"normal"},
  ]});
  assert.equal(result.length,1);
  assert.equal(result[0]?.priceTick,"0.05");
  assert.equal(result[0]?.maximumLeverage,"50");
});

test("invalid or empty exchange payloads fail closed", () => {
  assert.throws(() => normalizeInstrumentCatalog("BINANCE", {}), /INVALID_BINANCE/);
  assert.throws(() => normalizeInstrumentCatalog("BITGET", { code:"400", data:[] }), /INVALID_BITGET/);
});
