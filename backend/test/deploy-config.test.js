import { readFileSync } from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { normalizeLiveUidAllowlist } from '../scripts/normalize-live-uid-allowlist.mjs';

const read = (path) => fs.readFileSync(new URL(path, import.meta.url), 'utf8');

test('deployed variables and secrets fit the Workers Free limit of 64', () => {
  const vars = [...read('../wrangler.toml').split('[vars]')[1].matchAll(/^([A-Z][A-Z0-9_]*)\s*=/gm)].map((m) => m[1]);
  // The secret loop is the one in "Configure backend secrets"; the first "for name in" in ci.yml only reports
  // market-data keys, and matching that one let a 67-variable deploy pass this test.
  const step = read('../../.github/workflows/ci.yml').split('Configure backend secrets in Cloudflare Pages')[1];
  const secrets = step.match(/for name in ([A-Z0-9_ ]+); do/)[1].trim().split(/\s+/);
  assert.ok(secrets.length > 10, `secret loop not found (${secrets.length})`);
  // Secrets stay on the Pages project after they leave ci.yml, so keep headroom for a few set by hand.
  const HEADROOM = 4;
  assert.ok(vars.length + secrets.length + HEADROOM <= 64, `${vars.length} variables + ${secrets.length} secrets + ${HEADROOM} headroom`);
});

test('every variable the deploy step writes exists in wrangler.toml', () => {
  const toml = read('../wrangler.toml');
  const block = read('../../.github/workflows/ci.yml').split('const values = {')[1].split('};')[0];
  for (const [, key] of block.matchAll(/^\s+([A-Z][A-Z0-9_]*):/gm)) assert.match(toml, new RegExp(`^${key}\\s*=`, 'm'), key);
});


test('production config keeps Live enabled, strategies self-approved, no application exposure limits, and stop-losses disabled', () => {
  const toml = read('../wrangler.toml');
  assert.match(toml, /^TRADING_MODE = "live"$/m);
  assert.match(toml, /^LIVE_TRADING_ENABLED = "true"$/m);
  assert.match(toml, /^STRATEGY_GOVERNANCE_MODE = "self_approve"$/m);
  const retired = /MAX_(CAPITAL_USD|LEVERAGE|ORDER_NOTIONAL_USD|TOTAL_EXPOSURE_USD|SYMBOL_EXPOSURE_USD|OPEN_POSITIONS)|PORTFOLIO_RISK_MODE/;
  assert.doesNotMatch(toml, retired);
  assert.doesNotMatch(read('../../.github/workflows/ci.yml'), retired);
  assert.match(toml, /^STOP_LOSS_ENABLED = "false"$/m);
  assert.match(toml, /^STOP_LOSS_ENABLED = "false"$/m);
  assert.match(toml, /^DEPT_GUARD_ENABLED = "true"$/m);
  assert.match(toml, /^DEPT_GUARD_ARM_PCT = "0.4"$/m);
  assert.match(toml, /^DEPT_GUARD_TRAIL_PCT = "0.25"$/m);
});


test('production deploy applies and verifies D1 audit migrations in its existing migration step, and quota retry targets only that job', () => {
  const ci = read('../../.github/workflows/ci.yml');
  const deploy = ci.slice(ci.indexOf('  deploy-backend:'));
  assert.match(deploy, /name: Apply and verify D1 migrations/);
  assert.match(deploy, /wrangler d1 migrations apply jp-sigma-fx-ledger --remote/);
  assert.match(deploy, /strategy_idea_audit/);
  assert.match(deploy, /d1_usage_totals/);
  assert.ok(!ci.slice(0, ci.indexOf('  deploy-backend:')).includes('Apply and verify D1 migrations'));
  const retry = read('../../.github/workflows/d1-reset-redeploy.yml');
  assert.match(retry, /gh run rerun "\$run_id" --job "\$deploy_job_id"/);
  assert.match(retry, /daily row \(read\|write\) limit/);
  assert.ok(ci.indexOf('Capture current production D1 health and usage') < ci.indexOf('Apply and verify D1 migrations'));
  assert.doesNotMatch(retry, /gh run rerun "\$run_id" --failed/);
});

test('Live UID normalization keeps the wildcard and explicit UIDs, and drops malformed and duplicate entries', () => {
  assert.deepEqual(normalizeLiveUidAllowlist('*, uid-one,uid-two,uid-one, bad uid, '), ['*', 'uid-one', 'uid-two']);
  assert.deepEqual(normalizeLiveUidAllowlist('* , ,'), ['*']);
  assert.deepEqual(normalizeLiveUidAllowlist(' , ,'), []);
});

test('deployment keeps the owner-chosen open Live allowlist, masks listed UIDs before use, and preserves take-profit-only TPSL values', () => {
  const toml = read('../wrangler.toml');
  const ci = read('../../.github/workflows/ci.yml');
  // Owner decision: '*' lets any signed-in account trade Live. Listed UIDs are kept for owner-only actions.
  assert.match(toml, /^LIVE_TRADING_UIDS = "\*(,[^"]*)?"$/m);
  assert.match(ci, /LIVE_UIDS_RAW: "\*,/);
  assert.match(ci, /LIVE_TRADING_UIDS: process\.env\.LIVE_TRADING_UIDS \|\| ''/);
  assert.match(ci, /uids\.includes\('\*'\)/);
  assert.ok(ci.includes('secrets.LIVE_TRADING_UIDS || vars.LIVE_TRADING_UIDS'));
  assert.match(ci, /Read, mask and normalize explicit Live UIDs/);
  assert.doesNotMatch(ci, /LIVE_TRADING_UIDS: \$\{\{ vars\.LIVE_TRADING_UIDS \}\}/);
  assert.ok(ci.indexOf('Read, mask and normalize explicit Live UIDs') < ci.indexOf('Apply GitHub repository variables to Cloudflare Pages'));
  assert.doesNotMatch(ci, /LIVE_TRADING_UIDS: process\.env\.LIVE_TRADING_UIDS \|\| '\*'/);
  assert.match(toml, /^STOP_LOSS_ENABLED = "false"$/m);
  assert.match(toml, /^DEPT_GUARD_ARM_PCT = "0\.4"$/m);
  assert.match(toml, /^DEPT_GUARD_TRAIL_PCT = "0\.25"$/m);
});

test('an API error body is never accepted as a Live UID', () => {
  const body = '{"message":"Resource not accessible by integration","documentation_url":"https://docs.github.com/rest","status":"403"}';
  assert.deepEqual(normalizeLiveUidAllowlist(body), []);
});

test('the deploy workflow reads the allowlist from the workflow context', () => {
  const ci = readFileSync(new URL('../../.github/workflows/ci.yml', import.meta.url), 'utf8');
  assert.match(ci, /secrets\.LIVE_TRADING_UIDS \|\| vars\.LIVE_TRADING_UIDS/);
  assert.doesNotMatch(ci, /actions\/variables\/LIVE_TRADING_UIDS/);
});

test('Twelve Data and Alpha Vantage are absent from the production market-data path',()=>{
 const ci=read('../../.github/workflows/ci.yml'),toml=read('../wrangler.toml'),env=read('../../.env.example'),provider=read('../functions/_lib/fx-feed.js');
 for(const source of [ci,toml,env,provider]) assert.doesNotMatch(source,/TWELVE_DATA|twelvedata\.com|ALPHAVANTAGE|alphavantage\.co/i);
 assert.match(provider,/bitget_usdt_futures/);
});
