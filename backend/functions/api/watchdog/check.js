import { clientKey, json, log, rateLimit } from '../../_lib/http.js';
import { alertText, isSilent, sendTelegram } from '../../_lib/watchdog.js';

/**
 * Called by the scheduled workflow. Alerts once per silence; a failed send is retried on the next run.
 * No scheduler token is required: the check places no order and only alerts the owner's own Telegram chat, so it is
 * throttled per client instead. A legacy x-gold-scheduler-token header is ignored.
 */
export async function onRequestPost({ request, env }) {
  if (!rateLimit(`wdcheck:${clientKey(request)}`, 10, 60_000)) return json({ ok: false, error: 'rate_limited' }, 429);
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
