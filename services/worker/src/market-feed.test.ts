import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_PERPETUAL_SYMBOLS, isSupportedPerpetualSymbol } from "./market-feed.js";

test("default watchlist retains the three original perpetual markets", () => {
  assert.deepEqual([...DEFAULT_PERPETUAL_SYMBOLS], ["XAUTUSDT", "BTCUSDT", "SOPHUSDT"]);
});

test("dynamic market selector accepts USDT perpetual symbol shapes only", () => {
  for (const symbol of ["BTCUSDT","ETHUSDT","1000PEPEUSDT","XAUTUSDT"]) assert.equal(isSupportedPerpetualSymbol(symbol), true);
  for (const symbol of ["BTCUSDC","BTCUSD_PERP","BTCUSDT_240628","sophusdt","BTCUSDT.SPOT",""]) assert.equal(isSupportedPerpetualSymbol(symbol), false);
});
