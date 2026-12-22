import test from 'node:test';
import assert from 'node:assert/strict';
import { autoEntryWindow, currentTradingSession, isFxRollover, fxEntryClosed } from '../functions/_lib/session-intelligence.js';

test('weekends have no session and resume with the Sunday Asia-Pacific open', () => {
  const saturday = new Date('2026-12-12T10:00:00Z');
  assert.equal(currentTradingSession(saturday), null);
  assert.deepEqual(autoEntryWindow(saturday), { open: false, session: null, nextOpenAt: '2026-12-13T22:00:00.000Z' });
});

test('Asia-Pacific covers every weekday hour outside London and New York', () => {
  for (const t of ['2026-12-10T03:00:00Z', '2026-12-10T22:00:00Z', '2026-12-10T23:00:00Z', '2026-12-13T22:00:00Z']) {
    assert.equal(currentTradingSession(new Date(t)), 'ASIA', t);
    assert.equal(autoEntryWindow(new Date(t)).open, true, t);
  }
  for (const t of ['2026-12-11T22:00:00Z', '2026-12-13T21:59:00Z']) {
    assert.equal(currentTradingSession(new Date(t)), null, t);
  }
});

test('London and New York sessions are active without spot-FX rollover or holiday closures', () => {
  assert.equal(autoEntryWindow(new Date('2026-12-10T10:00:00Z')).open, true);
  assert.equal(isFxRollover(new Date('2026-12-10T21:50:00Z')), false);
  assert.equal(fxEntryClosed(new Date('2026-12-10T21:50:00Z')), false);
  assert.equal(autoEntryWindow(new Date('2026-12-10T21:50:00Z')).open, true);
  assert.equal(autoEntryWindow(new Date('2026-12-25T10:00:00Z')).open, true);
});
