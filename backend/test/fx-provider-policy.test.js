import test from "node:test";
import assert from "node:assert/strict";
import { classifyFailure } from "../functions/_lib/fx-provider-policy.js";
import { PROVIDERS } from "../functions/_lib/fx-feed.js";

test("Twelve Data exhausted API credits create a daily provider hold", () => {
  const now=Date.parse("2026-12-10T21:00:00Z");
  const result=classifyFailure("962 API credits used, limit 800",429,now);
  assert.equal(result.scope,"provider");
  assert.equal(result.kind,"daily_quota");
  assert.equal(result.until,Date.parse("2026-12-11T00:00:00Z"));
});

test("ordinary minute rate limits retain a short cooldown", () => {
  const now=Date.parse("2026-12-10T21:00:00Z");
  const result=classifyFailure("Too many requests",429,now);
  assert.equal(result.kind,"rate_limit");
  assert.equal(result.until,now+60_000);
});

test("Alpha Vantage FX_INTRADAY requires explicit premium-plan opt-in", () => {
  assert.equal(PROVIDERS.alpha_vantage.configured({ALPHAVANTAGE_API_KEY:"configured-key"}),false);
  assert.equal(PROVIDERS.alpha_vantage.configured({ALPHAVANTAGE_API_KEY:"configured-key",ALPHAVANTAGE_FX_INTRADAY_PREMIUM:"true"}),true);
});
