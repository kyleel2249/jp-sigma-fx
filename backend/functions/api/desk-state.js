import { requireUser } from '../_lib/auth.js';
import { clientKey, json, rateLimit } from '../_lib/http.js';
import { d1LimitResponse } from '../_lib/d1-guard.js';

const MAX_CHARS = 900_000;

/** GET /api/desk-state returns the owner's backed-up desk state ({ text, updatedMs }), or text:"" when none exists. */
export async function onRequestGet({ request, env }) {
  const user = await requireUser(request, env);
  if (user.error) return json({ ok: false, error: user.error }, 401);
  if (!env.LEDGER_DB?.prepare) return json({ ok: false, error: 'database_unavailable' }, 503);
  try {
    const row = await env.LEDGER_DB.prepare('SELECT text, updated_ms FROM desk_state WHERE uid = ?1').bind(user.uid).first();
    return json({ ok: true, text: row?.text ?? '', updatedMs: row?.updated_ms ?? 0 });
  } catch (error) {
    return d1LimitResponse(error) || json({ ok: false, error: 'read_failed' }, 503);
  }
}

/** POST /api/desk-state { text, updatedMs } replaces the owner's backup (one row, bounded size). */
export async function onRequestPost({ request, env }) {
  const user = await requireUser(request, env);
  if (user.error) return json({ ok: false, error: user.error }, 401);
  if (!rateLimit(`desk-state:${clientKey(request)}`, 30, 60_000)) return json({ ok: false, error: 'rate_limited' }, 429);
  let body;
  try { body = await request.json(); } catch { return json({ ok: false, error: 'invalid_json' }, 400); }
  const text = body?.text;
  const updatedMs = Number(body?.updatedMs);
  if (typeof text !== 'string' || !text || text.length > MAX_CHARS) return json({ ok: false, error: 'invalid_text' }, 400);
  if (!Number.isFinite(updatedMs) || updatedMs <= 0) return json({ ok: false, error: 'invalid_updated_ms' }, 400);
  if (!env.LEDGER_DB?.prepare) return json({ ok: false, error: 'database_unavailable' }, 503);
  try {
    await env.LEDGER_DB.prepare(`INSERT INTO desk_state (uid, text, updated_ms) VALUES (?1, ?2, ?3)
      ON CONFLICT(uid) DO UPDATE SET text = excluded.text, updated_ms = excluded.updated_ms`)
      .bind(user.uid, text, Math.floor(updatedMs)).run();
  } catch (error) {
    return d1LimitResponse(error) || json({ ok: false, error: 'save_failed' }, 503);
  }
  return json({ ok: true });
}
