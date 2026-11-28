import test from "node:test";
import assert from "node:assert/strict";
import { TESTNET_AUTHORIZATION_TTL_SECONDS, TESTNET_CONFIRMATION, validateTestnetAuthorization } from "./live-authorization.js";

const valid = {
  ownerAllowed: true,
  environment: "TESTNET",
  exchangeConnected: true,
  confirmation: TESTNET_CONFIRMATION,
  authTimeSeconds: 1_000,
  nowSeconds: 1_100,
};

test("allows only an explicitly confirmed, recently authenticated owner on a verified testnet account", () => {
  assert.deepEqual(validateTestnetAuthorization(valid), { allowed: true, expiresAt: 1_100 + TESTNET_AUTHORIZATION_TTL_SECONDS });
});
test("fails closed for non-owner, production, and unverified exchange", () => {
  for (const patch of [{ ownerAllowed: false }, { environment: "PRODUCTION" }, { exchangeConnected: false }]) {
    assert.equal(validateTestnetAuthorization({ ...valid, ...patch }).allowed, false);
  }
});
test("requires exact confirmation and recent authentication", () => {
  assert.equal(validateTestnetAuthorization({ ...valid, confirmation: "yes" }).allowed, false);
  assert.equal(validateTestnetAuthorization({ ...valid, authTimeSeconds: 700 }).allowed, false);
  assert.equal(validateTestnetAuthorization({ ...valid, authTimeSeconds: 1_200 }).allowed, false);
});
