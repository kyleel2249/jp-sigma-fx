import test from "node:test";
import assert from "node:assert/strict";
import { isSupportedPerpetualSymbol, SUPPORTED_PERPETUAL_SYMBOLS } from "./market-feed.js";

test("only the three approved USDT perpetual contracts are supported", () => {
  assert.deepEqual([...SUPPORTED_PERPETUAL_SYMBOLS], ["XAUTUSDT", "BTCUSDT", "SOPHUSDT"]);
  for (const symbol of SUPPORTED_PERPETUAL_SYMBOLS) assert.equal(isSupportedPerpetualSymbol(symbol), true);
  assert.equal(isSupportedPerpetualSymbol("ETHUSDT"), false);
  assert.equal(isSupportedPerpetualSymbol("SOLUSDT"), false);
  assert.equal(isSupportedPerpetualSymbol("XAUTUSDT.SPOT"), false);
  assert.equal(isSupportedPerpetualSymbol("sophusdt"), false);
});
