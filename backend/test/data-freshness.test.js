import test from 'node:test';
import assert from 'node:assert/strict';
import { seriesFreshness, pruneForwardEntries, DEFAULT_MAX_STALE_BARS } from '../functions/_lib/data-freshness.js';

const M15 = 900_000;
const H1 = 3_600_000;
// Wednesday 16 December 2026, 10:07 UTC: the newest closed 15m candle opened at 09:45.
const WED = Date.UTC(2026, 11, 16, 10, 7);

test('a series that holds the newest closed candle is fresh', () => {
  const r = seriesFreshness({ bars: [{ t: Date.UTC(2026, 11, 16, 9, 30) }, { t: Date.UTC(2026, 11, 16, 9, 45) }], stepMs: M15, now: WED });
  assert.equal(r.fresh, true);
  assert.equal(r.lagBars, 0);
  assert.equal(r.reason, null);
  assert.equal(r.lastBarIso, '2026-12-16T09:45:00.000Z');
});

test('the lag is counted in closed bars and compared with the limit', () => {
  const bars = [{ t: Date.UTC(2026, 11, 16, 9, 0) }]; // 09:45 should exist, so 09:15, 09:30 and 09:45 are missing
  const r = seriesFreshness({ bars, stepMs: M15, now: WED });
  assert.equal(r.lagBars, 3);
  assert.equal(r.fresh, true);
  assert.equal(DEFAULT_MAX_STALE_BARS, 4);
  assert.equal(seriesFreshness({ bars, stepMs: M15, now: WED, maxLagBars: 2 }).fresh, false);
});

test('data that stops days ago is stale even across a weekend', () => {
  // Thursday 10 December 10:00 UTC to Wednesday 16 December: 144 h minus the 48 h weekend closure = 96 open hours.
  const r = seriesFreshness({ bars: [{ t: Date.UTC(2026, 11, 10, 10, 0) }], stepMs: M15, now: WED });
  assert.equal(r.fresh, false);
  assert.equal(r.reason, 'stale_data');
  assert.ok(r.lagBars >= 380 && r.lagBars <= 390, `lagBars ${r.lagBars}`);
  const h = seriesFreshness({ bars: [{ t: Date.UTC(2026, 11, 10, 10, 0) }], stepMs: H1, now: WED });
  assert.equal(h.fresh, false);
});

test('the weekend closure does not make the last Friday candle stale', () => {
  // Friday 11 December 21:45 UTC is the last 15m candle before the 22:00 UTC (17:00 New York) close.
  const saturdayNoon = Date.UTC(2026, 11, 12, 12, 0);
  const r = seriesFreshness({ bars: [{ t: Date.UTC(2026, 11, 11, 21, 45) }], stepMs: M15, now: saturdayNoon });
  assert.equal(r.fresh, true);
  assert.equal(r.lagBars, 0);
});

test('an empty or unusable series is stale', () => {
  for (const bars of [[], null, undefined, [{ t: 'x' }, {}]]) {
    const r = seriesFreshness({ bars, stepMs: M15, now: WED });
    assert.equal(r.fresh, false);
    assert.equal(r.reason, 'no_bars');
    assert.equal(r.lastBarAt, null);
  }
});

test('bar order does not matter and invalid arguments are rejected', () => {
  const r = seriesFreshness({ bars: [{ t: Date.UTC(2026, 11, 16, 9, 45) }, { t: Date.UTC(2026, 11, 16, 9, 0) }], stepMs: M15, now: WED });
  assert.equal(r.lastBarIso, '2026-12-16T09:45:00.000Z');
  assert.throws(() => seriesFreshness({ bars: [], stepMs: 0, now: WED }));
  assert.throws(() => seriesFreshness({ bars: [], stepMs: M15, now: NaN }));
});

test('forward entries are kept, paused or dropped by universe, rules and fresh data', () => {
  const entry = (symbol, fingerprint, id = 'fx-break-retest') => ({ profile: 'live', symbol, strategyId: id, config: {}, fingerprint, trades: [] });
  const kept = entry('AAAUSDT', 'f1');
  const retired = entry('OLDUSDT', 'f1');
  const changed = entry('AAAUSDT', 'old-rules', 'sweep-rr3');
  const legacy = entry('AAAUSDT', undefined, 'sweep-legacy');
  const paused = entry('BBBUSDT', 'f1');
  const out = pruneForwardEntries([kept, retired, changed, legacy, paused], {
    universe: ['AAAUSDT', 'BBBUSDT'], activeSymbols: ['AAAUSDT'], fingerprintOf: () => 'f1',
  });
  assert.deepEqual(out.kept, [kept, legacy]);
  assert.deepEqual(out.paused, [paused]);
  assert.deepEqual(out.dropped.map((d) => [d.entry.symbol, d.reason]), [['OLDUSDT', 'symbol_retired'], ['AAAUSDT', 'rules_changed']]);
});

test('pruneForwardEntries tolerates missing input', () => {
  assert.deepEqual(pruneForwardEntries(undefined), { kept: [], paused: [], dropped: [] });
  assert.deepEqual(pruneForwardEntries([]), { kept: [], paused: [], dropped: [] });
});
