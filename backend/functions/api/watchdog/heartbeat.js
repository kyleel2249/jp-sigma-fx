import { requireUser } from '../../_lib/auth.js';
import { clientKey, json, rateLimit } from '../../_lib/http.js';
import { parseHeartbeat } from '../../_lib/watchdog.js';

/** POST { running, mode, livePositions } from the signed-in phone. A new heartbeat re-arms the alert. */
export async function onRequestPost({ request, env }) {
  const user = await requireUser(request, env);
  if (user.error) return json({ ok: false, error: user.error }, 401);
  if (!rateLimit(`watchdog:${clientKey(request)}`, 30, 60_000)) return json({ ok: false, error: 'rate_limited' }, 429);
  let body;
  try { body = await request.json(); } catch { return json({ ok: false, error: 'invalid_json' }, 400); }
  const beat = parseHeartbeat(body);
  if (!beat) return json({ ok: false, error: 'invalid_heartbeat' }, 400);
  if (!env.LEDGER_DB?.prepare) return json({ ok: false, error: 'database_unavailable' }, 503);
  try {
    await env.LEDGER_DB.prepare(`INSERT INTO phone_heartbeats (uid, last_seen, running, mode, live_positions, alerted_at)
      VALUES (?1, ?2, ?3, ?4, ?5, NULL)
      ON CONFLICT(uid) DO UPDATE SET last_seen = excluded.last_seen, running = excluded.running, mode = excluded.mode,
        live_positions = excluded.live_positions, alerted_at = NULL`)
      .bind(user.uid, Date.now(), beat.running ? 1 : 0, beat.mode, beat.livePositions).run();
  } catch {
    return json({ ok: false, error: 'save_failed' }, 503);
  }
  return json({ ok: true });
}
