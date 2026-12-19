import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FAMILIES, STATUSES, STRATEGIES, catalogSummary, filterCatalog, renderCatalogMarkdown } from '../functions/_lib/forex-strategy-catalog.js';
import { onRequestGet } from '../functions/api/strategy/catalog.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const get = (query = '') => onRequestGet({ request: new Request(`https://x/api/strategy/catalog${query}`) });

test('every entry is well formed with a unique id', () => {
  const ids = new Set();
  for (const x of STRATEGIES) {
    assert.ok(/^[a-z0-9-]+$/.test(x.id), x.id);
    assert.ok(!ids.has(x.id), `duplicate ${x.id}`); ids.add(x.id);
    assert.ok(FAMILIES[x.family], `${x.id} family`);
    assert.ok(STATUSES[x.status], `${x.id} status`);
    assert.ok(x.name && x.summary, x.id);
  }
});

test('an implemented or building-block entry points only at files that exist; others claim no files', () => {
  for (const x of STRATEGIES) {
    if (x.status === 'not_implemented') { assert.equal(x.where.length, 0, `${x.id} claims files`); continue; }
    assert.ok(x.where.length > 0, `${x.id} has no file`);
    for (const p of x.where) assert.ok(fs.existsSync(path.join(root, p)), `${x.id}: missing ${p}`);
  }
});

test('the committed active-strategy policy identifies only GBPUSD MTF as tradable', () => {
  const doc = fs.readFileSync(path.join(root, 'docs/FOREX_STRATEGY_CATALOG.md'), 'utf8');
  assert.match(doc, /^# Active Forex strategy catalog/m);
  assert.match(doc, /one active instrument and one entry strategy/);
  assert.match(doc, /GBPUSDUSDT Bitget USDT-FUTURES/);
  assert.match(doc, /FOREX:MTF_BREAK_RETEST/);
  assert.match(doc, /All other FX scalping, 15m\/1h retest, spot-FX, CFD and multi-pair strategies are retired or disabled/);
  assert.doesNotMatch(doc, /77 strategies:/);
});

test('filters by family, status and text; unknown values match nothing', () => {
  assert.ok(filterCatalog({ family: 'trend' }).every((x) => x.family === 'trend'));
  assert.ok(filterCatalog({ status: 'implemented' }).length >= 10);
  assert.deepEqual(filterCatalog({ q: 'london' }).map((x) => x.id).sort(), ['london-breakout', 'ny-open-overlap', 'session-cycle']);
  assert.equal(filterCatalog({ family: 'nope' }).length, 0);
  const { total, byStatus } = catalogSummary();
  assert.equal(total, Object.values(byStatus).reduce((a, b) => a + b, 0));
});

test('GET /api/strategy/catalog needs no token, filters, and rejects unknown filters', async () => {
  const all = await get();
  assert.equal(all.status, 200);
  const body = await all.json();
  assert.equal(body.ok, true);
  assert.equal(body.count, STRATEGIES.length);
  const filtered = await (await get('?family=session&status=implemented')).json();
  assert.deepEqual(filtered.strategies.map((x) => x.id), ['session-cycle']);
  const bad = await get('?family=nope');
  assert.equal(bad.status, 400);
  assert.equal((await bad.json()).error, 'unknown_filter');
});
