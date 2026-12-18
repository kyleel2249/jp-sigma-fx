import test from 'node:test';
import assert from 'node:assert/strict';
import { SILENT_AFTER_MS, alertText, isSilent, parseHeartbeat } from '../functions/_lib/watchdog.js';
import { onRequestPost as check } from '../functions/api/watchdog/check.js';
import { onRequestPost as heartbeat } from '../functions/api/watchdog/heartbeat.js';

const row = (over = {}) => ({ uid: 'u', last_seen: 0, running: 1, mode: 'live', live_positions: 0, alerted_at: null, ...over });

test('only a trading phone or one holding Live positions can be silent', () => {
  assert.equal(isSilent(row(), SILENT_AFTER_MS - 1), false);
  assert.equal(isSilent(row(), SILENT_AFTER_MS), true);
  assert.equal(isSilent(row({ running: 0 }), SILENT_AFTER_MS), false);
  assert.equal(isSilent(row({ running: 0, live_positions: 2 }), SILENT_AFTER_MS), true);
  assert.match(alertText(row(), SILENT_AFTER_MS), /silent for 10 minutes/);
});

test('malformed heartbeats are refused', () => {
  assert.ok(parseHeartbeat({ running: true, mode: 'live', livePositions: 0 }));
  for (const bad of [null, {}, { running: 'yes', mode: 'live', livePositions: 0 }, { running: true, mode: 'x', livePositions: 0 }, { running: true, mode: 'simulated', livePositions: 0 },
    { running: true, mode: 'live', livePositions: -1 }]) assert.equal(parseHeartbeat(bad), null);
});

test('heartbeat needs no sign-in (it validates the body), and check needs no scheduler token', async () => {
  const hb = await heartbeat({ request: new Request('https://x/api/watchdog/heartbeat', { method: 'POST' }), env: {} });
  assert.equal(hb.status, 400);
  // The token gate is gone: with no database the check now answers 503 instead of 401.
  const res = await check({ request: new Request('https://x/api/watchdog/check', { method: 'POST' }), env: {} });
  assert.equal(res.status, 503);
  assert.equal((await res.json()).error, 'database_unavailable');
});

test('a silent phone is alerted once, and not marked when Telegram fails', async () => {
  const updates = [];
  const db = { prepare: (sql) => ({
    all: async () => ({ results: [row()] }),
    bind: (...args) => ({ run: async () => { updates.push([sql, args]); } }),
  }) };
  const env = { LEDGER_DB: db, TELEGRAM_BOT_TOKEN: 'b', TELEGRAM_CHAT_ID: '1' };
  const request = () => new Request('https://x', { method: 'POST' });
  const original = globalThis.fetch;
  try {
    globalThis.fetch = async () => new Response('{}', { status: 500 });
    assert.equal((await (await check({ request: request(), env })).json()).alerted, 0);
    assert.equal(updates.length, 0);
    globalThis.fetch = async () => new Response('{}', { status: 200 });
    assert.equal((await (await check({ request: request(), env })).json()).alerted, 1);
    assert.equal(updates.length, 1);
  } finally {
    globalThis.fetch = original;
  }
});
