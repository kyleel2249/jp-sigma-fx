// JP SIGMA FX Bitget relay: a dependency-free forwarder for hosts whose network Bitget accepts.
// It forwards only authenticated callers, only Bitget v2 USDT-futures paths, and never logs headers, bodies or queries.
import http from 'node:http';
import { timingSafeEqual, createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';

const UPSTREAMS = new Set(['https://api.bitget.com', 'https://capi.bitget.com']);
const ALLOWED_PATH = /^\/api\/v2\/mix\/(market|order|position|account)\/[a-z0-9-]+$/;
const FORWARD_HEADERS = ['content-type', 'accept', 'locale', 'user-agent', 'access-key', 'access-sign', 'access-passphrase', 'access-timestamp'];
const MAX_BODY = 16 * 1024;
const UPSTREAM_TIMEOUT_MS = 10_000;

const digest = (v) => createHash('sha256').update(String(v)).digest();

export function createRelay({ token, upstream = 'https://api.bitget.com', fetchImpl = fetch, rateLimitPerMinute = 600, log = console.log } = {}) {
  if (String(token || '').length < 32) throw new Error('BITGET_RELAY_TOKEN must be at least 32 characters');
  if (!UPSTREAMS.has(upstream)) throw new Error('BITGET_UPSTREAM must be a Bitget production host');
  const expected = digest(token);
  let window = 0;
  let count = 0;

  return http.createServer(async (req, res) => {
    const send = (status, body, type = 'application/json') => {
      if (res.headersSent) return;
      res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' });
      res.end(typeof body === 'string' ? body : JSON.stringify(body));
    };
    let url;
    try { url = new URL(req.url, 'http://relay'); } catch { return send(400, { ok: false, error: 'bad_request' }); }
    if (req.method === 'GET' && url.pathname === '/healthz') return send(200, { ok: true, service: 'jp-sigma-fx-bitget-relay' });
    if (!timingSafeEqual(digest(req.headers['x-relay-token'] || ''), expected)) return send(401, { ok: false, error: 'unauthorized_relay' });
    if (!['GET', 'POST'].includes(req.method) || !ALLOWED_PATH.test(url.pathname)) return send(404, { ok: false, error: 'path_not_allowed' });
    const minute = Math.floor(Date.now() / 60_000);
    if (minute !== window) { window = minute; count = 0; }
    if (++count > rateLimitPerMinute) return send(429, { ok: false, error: 'relay_rate_limited' });

    const chunks = [];
    let size = 0;
    try {
      for await (const chunk of req) {
        size += chunk.length;
        if (size > MAX_BODY) return send(413, { ok: false, error: 'body_too_large' });
        chunks.push(chunk);
      }
    } catch { return send(400, { ok: false, error: 'bad_request' }); }

    const headers = {};
    for (const name of FORWARD_HEADERS) if (req.headers[name]) headers[name] = req.headers[name];
    const started = Date.now();
    try {
      const response = await fetchImpl(`${upstream}${url.pathname}${url.search}`, {
        method: req.method, headers, redirect: 'error',
        body: req.method === 'POST' ? Buffer.concat(chunks) : undefined,
        signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      });
      const text = await response.text();
      log(JSON.stringify({ event: 'relay', method: req.method, path: url.pathname, status: response.status, ms: Date.now() - started }));
      send(response.status, text, response.headers.get('content-type') || 'application/json');
    } catch (error) {
      // 504 is deliberate: the caller must treat a lost order response as ambiguous and reconcile, never resubmit.
      log(JSON.stringify({ event: 'relay_failed', method: req.method, path: url.pathname, error: String(error?.name || 'error') }));
      send(504, { ok: false, error: 'relay_upstream_failed' });
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT || 8080);
  createRelay({ token: process.env.BITGET_RELAY_TOKEN, upstream: process.env.BITGET_UPSTREAM || 'https://api.bitget.com' })
    .listen(port, () => console.log(JSON.stringify({ event: 'relay_listening', port })));
}
