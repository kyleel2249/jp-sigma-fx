import { json, log } from '../../_lib/http.js';
import { alertText, isSilent, sendTelegram } from '../../_lib/watchdog.js';

function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** Called by the scheduled workflow. Alerts once per silence; a failed send is retried on the next run. */
export async function onRequestPost({ request, env }) {
  if (!safeEqual(request.headers.get('x-gold-scheduler-token') || '', env.GOLD_SCHEDULER_TOKEN || '')) {
    return json({ ok: false, error: 'unauthorized' }, 401);
  }
  if (!env.LEDGER_DB?.prepare) return json({ ok: false, error: 'database_unavailable' }, 503);
  const telegramConfigured = Boolean(env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID);
  const now = Date.now();
  const { results = [] } = await env.LEDGER_DB.prepare('SELECT * FROM phone_heartbeats WHERE alerted_at IS NULL').all();
  const silent = results.filter((row) => isSilent(row, now));
  let alerted = 0;
  if (telegramConfigured) {
    for (const row of silent) {
      const sent = await sendTelegram(env, alertText(row, now)).catch(() => false);
      if (!sent) continue;
      await env.LEDGER_DB.prepare('UPDATE phone_heartbeats SET alerted_at = ?1 WHERE uid = ?2 AND last_seen = ?3')
        .bind(now, row.uid, row.last_seen).run();
      alerted++;
    }
  }
  log('phone_watchdog', { silent: silent.length, alerted });
  return json({ ok: true, telegramConfigured, silent: silent.length, alerted });
}
