import test from "node:test";
import assert from "node:assert/strict";
import { exchangeCredentialsConfigured, exchangeEnvironment, isLiveOwner } from "./live-exchange.js";

test("live exchange credentials are venue-specific and require all Bitget fields", () => {
  assert.equal(exchangeCredentialsConfigured({ BINANCE_FUTURES_API_KEY: "k", BINANCE_FUTURES_API_SECRET: "s" }, "BINANCE"), true);
  assert.equal(exchangeCredentialsConfigured({ BITGET_FUTURES_API_KEY: "k", BITGET_FUTURES_API_SECRET: "s" }, "BITGET"), false);
  assert.equal(exchangeCredentialsConfigured({ BITGET_FUTURES_API_KEY: "k", BITGET_FUTURES_API_SECRET: "s", BITGET_FUTURES_PASSPHRASE: "p" }, "BITGET"), true);
});

test("live owner allowlist is exact and fail-closed", () => {
  assert.equal(isLiveOwner({ LIVE_TRADING_UID: "owner-1" }, "owner-1"), true);
  assert.equal(isLiveOwner({ LIVE_TRADING_UID: "owner-1" }, "owner-2"), false);
  assert.equal(isLiveOwner({}, "owner-1"), false);
});

test("exchange environment defaults to testnet", () => {
  assert.equal(exchangeEnvironment({}), "TESTNET");
  assert.equal(exchangeEnvironment({ LIVE_EXCHANGE_ENVIRONMENT: "PRODUCTION" }), "PRODUCTION");
  assert.equal(exchangeEnvironment({ LIVE_EXCHANGE_ENVIRONMENT: "anything-else" }), "TESTNET");
});
