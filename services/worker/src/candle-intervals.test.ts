import test from "node:test";
import assert from "node:assert/strict";
import { ALLOWED_CANDLE_INTERVALS, bitgetGranularity, isCandleInterval } from "./candle-intervals.js";

test("Bitget granularity uses uppercase H for hour intervals", () => {
  assert.equal(bitgetGranularity("1h"), "1H");
  assert.equal(bitgetGranularity("4h"), "4H");
});

test("minute intervals pass through unchanged", () => {
  for (const i of ["1m", "5m", "15m"]) assert.equal(bitgetGranularity(i), i);
});

test("interval allowlist", () => {
  for (const i of ALLOWED_CANDLE_INTERVALS) assert.ok(isCandleInterval(i));
  assert.ok(!isCandleInterval("1H"));
  assert.ok(!isCandleInterval("2d"));
});
