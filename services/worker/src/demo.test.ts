import test from "node:test";
import assert from "node:assert/strict";
import { DemoOrderError, parseScaled } from "./demo.js";
import { MONEY_SCALE } from "./risk.js";

test("parses decimal values into ten-billionth integer units", () => {
  assert.equal(parseScaled("1.25", "quantity"), Number(MONEY_SCALE) * 1.25);
  assert.equal(parseScaled("0.00000001", "quantity"), 100);
  assert.equal(parseScaled(100, "price"), 100 * Number(MONEY_SCALE));
});
test("rejects zero, negative, scientific notation, and excess decimal places", () => {
  for (const value of ["0", "-1", "1e-8", "0.00000000001", 0, -1]) {
    assert.throws(() => parseScaled(value, "quantity"), DemoOrderError);
  }
});
test("rejects values that cannot be represented as safe SQLite integers in JavaScript", () => {
  assert.throws(() => parseScaled("1000000", "price"), DemoOrderError);
});
