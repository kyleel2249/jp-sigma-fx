// Phone watchdog rules. A phone matters only while it is auto-trading or holds Live positions.
export const SILENT_AFTER_MS = 10 * 60_000;

export function parseHeartbeat(body) {
  if (!body || typeof body.running !== 'boolean') return null;
  if (body.mode !== 'demo' && body.mode !== 'live') return null;
  const live = Number(body.livePositions);
  if (!Number.isInteger(live) || live < 0 || live > 1000) return null;
  return { running: body.running, mode: body.mode, livePositions: live };
}

export function isSilent(row, now) {
  return (Number(row.running) === 1 || Number(row.live_positions) > 0) && now - Number(row.last_seen) >= SILENT_AFTER_MS;
}

export function alertText(row, now) {
  const minutes = Math.round((now - Number(row.last_seen)) / 60_000);
  const state = Number(row.running) === 1 ? `auto-trading ${String(row.mode).toUpperCase()}` : 'stopped';
  return `JP SIGMA FX: your phone has been silent for ${minutes} minutes (last state: ${state}, `
    + `${Number(row.live_positions)} Live position(s)). Open the app, or check Bitget directly.`;
}

export async function sendTelegram(env, text, fetchImpl = fetch) {
  const res = await fetchImpl(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ chat_id: env.TELEGRAM_CHAT_ID, text }),
  });
  return res.ok;
}
