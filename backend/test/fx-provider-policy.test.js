import test from "node:test";
import assert from "node:assert/strict";
import { classifyFailure, redact } from "../functions/_lib/fx-provider-policy.js";
import { PROVIDERS, providerOrder, BITGET_PROVIDER } from "../functions/_lib/fx-feed.js";

test("a Bitget rate limit keeps a short provider cooldown", () => {
  const now=Date.parse("2026-12-10T21:00:00Z");
  const result=classifyFailure("http_429:Too many requests",429,now);
  assert.equal(result.scope,"provider");
  assert.equal(result.kind,"rate_limit");
  assert.equal(result.until,now+60_000);
});

test("a contract Bitget does not list is a symbol-scope hold, not a provider fault", () => {
  const now=Date.parse("2026-12-10T21:00:00Z");
  const result=classifyFailure("provider_error:symbol not supported on Bitget USDT-FUTURES: Parameter symbol does not exist",undefined,now);
  assert.equal(result.scope,"symbol");
  assert.equal(result.kind,"unsupported_symbol");
});

test("an unexplained failure only backs off the one feed", () => {
  assert.equal(classifyFailure("http_500",500).scope,"feed");
});

test("Bitget futures candles are the only market-data provider and need no key", () => {
  assert.deepEqual(Object.keys(PROVIDERS),[BITGET_PROVIDER]);
  assert.deepEqual(providerOrder({}),[BITGET_PROVIDER]);
  assert.equal(PROVIDERS[BITGET_PROVIDER].configured({}),true);
});

test("account credentials are removed from anything reported", () => {
  assert.equal(redact("failed with secret abcd1234",{BITGET_SECRET_KEY:"abcd1234"}),"failed with secret ***");
});
