import test from "node:test";
import assert from "node:assert/strict";
import {
  parseBinanceContractRules, parseBitgetContractRules, validateOrderPrecision,
} from "./testnet-contracts.js";

const order = { quantity: "0.02", referencePrice: "65000.0", stopPrice: "64000.0", takeProfitPrice: "67000.0" };

test("Binance contract metadata is parsed from live exchange filters", () => {
  const rules = parseBinanceContractRules({
    symbol: "BTCUSDT", contractType: "PERPETUAL", quoteAsset: "USDT", status: "TRADING",
    filters: [
      { filterType: "PRICE_FILTER", tickSize: "0.10" },
      { filterType: "LOT_SIZE", stepSize: "0.001", minQty: "0.001", maxQty: "1000" },
      { filterType: "MIN_NOTIONAL", notional: "5" },
    ],
  });
  assert.deepEqual(rules, {
    venue: "BINANCE", symbol: "BTCUSDT", quantityStep: "0.001",
    minimumQuantity: "0.001", maximumQuantity: "1000", priceTick: "0.10",
    minimumNotional: "5", trading: true,
  });
  assert.deepEqual(validateOrderPrecision(rules, order), { valid: true });
});

test("Bitget contract metadata uses size multiplier and price end step", () => {
  const rules = parseBitgetContractRules({
    symbol: "BTCUSDT", quoteCoin: "USDT", symbolType: "perpetual",
    sizeMultiplier: "0.001", minTradeNum: "0.001", maxMarketOrderQty: "100",
    priceEndStep: "5", pricePlace: "2", minTradeUSDT: "5", symbolStatus: "normal",
  });
  assert.equal(rules.priceTick, "0.05");
  assert.deepEqual(validateOrderPrecision(rules, order), { valid: true });
});

test("rejects quantity and prices that do not conform to exchange increments", () => {
  const rules = parseBinanceContractRules({
    symbol: "BTCUSDT", contractType: "PERPETUAL", quoteAsset: "USDT", status: "TRADING",
    filters: [
      { filterType: "PRICE_FILTER", tickSize: "0.10" },
      { filterType: "LOT_SIZE", stepSize: "0.01", minQty: "0.01", maxQty: "10" },
    ],
  });
  assert.equal(validateOrderPrecision(rules, { ...order, quantity: "0.021" }).code, "INVALID_QUANTITY_STEP");
  assert.equal(validateOrderPrecision(rules, { ...order, stopPrice: "64000.01" }).code, "INVALID_PRICE_TICK");
});

test("rejects minimum notional violations and non-trading contracts", () => {
  const rules = parseBitgetContractRules({
    symbol: "BTCUSDT", quoteCoin: "USDT", symbolType: "perpetual",
    sizeMultiplier: "0.001", minTradeNum: "0.001", maxMarketOrderQty: "100",
    priceEndStep: "1", pricePlace: "1", minTradeUSDT: "100", symbolStatus: "normal",
  });
  assert.equal(validateOrderPrecision(rules, { ...order, quantity: "0.001" }).code, "MINIMUM_NOTIONAL");
  assert.equal(validateOrderPrecision({ ...rules, trading: false }, order).code, "CONTRACT_NOT_TRADING");
});

test("fails closed on malformed or unsupported exchange metadata", () => {
  assert.throws(() => parseBinanceContractRules({ symbol: "BTCUSDT", contractType: "PERPETUAL", quoteAsset: "USDT", status: "TRADING", filters: [] }));
  assert.throws(() => parseBitgetContractRules({ symbol: "BTCUSDT", quoteCoin: "USDT", symbolType: "delivery" }));
  assert.equal(validateOrderPrecision({
    venue: "BINANCE", symbol: "BTCUSDT", quantityStep: "0", minimumQuantity: "0.001",
    maximumQuantity: "10", priceTick: "0.1", minimumNotional: null, trading: true,
  }, order).valid, false);
});
