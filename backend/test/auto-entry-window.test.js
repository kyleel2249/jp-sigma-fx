import test from 'node:test';
import assert from 'node:assert/strict';
import { autoEntryWindow, currentTradingSession, isFxRollover } from '../functions/_lib/session-intelligence.js';

test('no session is open at weekends and the next window is the Sunday reopen', () => {
  const saturday = new Date('2026-12-12T10:00:00Z');
  assert.equal(currentTradingSession(saturday), null);
  assert.deepEqual(autoEntryWindow(saturday), { open: false, session: null, nextOpenAt: '2026-12-13T22:15:00.000Z' });
});

test('Sydney and Tokyo hours are open for automated entries', () => {
  for (const t of ['2026-12-10T03:00:00Z', '2026-12-10T23:00:00Z']) {
    assert.equal(currentTradingSession(new Date(t)), 'ASIA');
    assert.equal(autoEntryWindow(new Date(t)).open, true);
  }
});

test('weekday sessions open and the New York rollover blocks entries', () => {
  assert.equal(autoEntryWindow(new Date('2026-12-10T10:00:00Z')).open, true);
  assert.equal(isFxRollover(new Date('2026-12-10T21:50:00Z')), true);
  assert.equal(autoEntryWindow(new Date('2026-12-10T21:50:00Z')).open, false);
  assert.equal(autoEntryWindow(new Date('2026-12-25T10:00:00Z')).open, false);
});
