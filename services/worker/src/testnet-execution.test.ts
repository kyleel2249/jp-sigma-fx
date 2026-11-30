import test from "node:test";
import assert from "node:assert/strict";
import {
  EXECUTION_SYMBOLS, hmacSha256Base64, hmacSha256Hex, isExecutionSymbol,
  makeClientOrderId, testnetBaseUrl, validateTestnetExecutionGate,
} from "./testnet-execution.js";

const denialCode = (input: Parameters<typeof validateTestnetExecutionGate>[0]) => {
  const result = validateTestnetExecutionGate(input);
  return result.allowed ? "ALLOWED" : result.code;
};

const good = {
  ownerAllowed: true, environment: "TESTNET" as const, venue: "BITGET" as const,
  credentialsConfigured: true, exchangeConnected: true,
  authorization: { authorized: true, environment: "TESTNET", expiresAt: "2026-11-28T13:00:00.000Z", revokedAt: null },
  tradingEnabled: true, emergencyStop: false, accountMode: "DEMO", nowMs: Date.parse("2026-11-28T12:00:00.000Z"),
};

test("testnet gate accepts only complete, unexpired authorization and active controls", () => {
  assert.equal(validateTestnetExecutionGate(good).allowed, true);
  assert.equal(denialCode({ ...good, environment: "PRODUCTION" }), "PRODUCTION_LOCKED");
  assert.equal(denialCode({ ...good, emergencyStop: true }), "EMERGENCY_STOP");
  assert.equal(denialCode({ ...good, tradingEnabled: false }), "TRADING_DISABLED");
  assert.equal(denialCode({ ...good, accountMode: "LIVE" }), "ACCOUNT_MODE_LOCKED");
  assert.equal(denialCode({ ...good, authorization: { ...good.authorization, revokedAt: "now" } }), "TESTNET_AUTHORIZATION_REQUIRED");
  assert.equal(denialCode({ ...good, authorization: { ...good.authorization, expiresAt: "2026-11-28T11:59:59.000Z" } }), "TESTNET_AUTHORIZATION_EXPIRED");
});

test("only configured perpetual symbols pass the execution allowlist", () => {
  assert.deepEqual(EXECUTION_SYMBOLS, ["XAUTUSDT", "BTCUSDT", "SOPHUSDT"]);
  assert.equal(isExecutionSymbol("BTCUSDT"), true);
  assert.equal(isExecutionSymbol("ETHUSDT"), false);
});

test("testnet URLs cannot resolve to production endpoints", () => {
  assert.equal(testnetBaseUrl("BITGET", "TESTNET"), "https://api.bitget.com");
  assert.throws(() => testnetBaseUrl("BINANCE", "TESTNET"), /UNSUPPORTED_EXCHANGE/);
  assert.equal(testnetBaseUrl("BITGET", "TESTNET"), "https://api.bitget.com");
  assert.throws(() => testnetBaseUrl("BITGET", "PRODUCTION"), /PRODUCTION_LOCKED/);
});

test("exchange signing helpers produce deterministic HMAC values", async () => {
  assert.equal(await hmacSha256Hex("key", "The quick brown fox jumps over the lazy dog"), "f7bc83f430538424b13298e6aa6fb143ef4d59a14946175997479dbc2d1a3cd8");
  assert.equal(await hmacSha256Base64("key", "The quick brown fox jumps over the lazy dog"), "97yD9DBThCSxMpjmqm+xQ+9NWaFJRhdZl0edvC0aPNg=");
});

test("client order IDs are bounded and sanitized", () => {
  const id = makeClientOrderId("uid:owner-123456789", "BITGET", "my-order-000001");
  assert.match(id, /^[A-Za-z0-9_-]{1,36}$/);
  assert.ok(id.length <= 36);
  assert.throws(() => makeClientOrderId("u", "BITGET", "short"), /INVALID_CLIENT_ORDER_ID/);
});
