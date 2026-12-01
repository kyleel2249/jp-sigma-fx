import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyFirebaseIdToken } from '../functions/_lib/auth.js';

const b64u = (buf) => Buffer.from(buf).toString('base64url');
const PID = 'demo-project';

async function makeKeyPair() {
  const kp = await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true, ['sign', 'verify']);
  const jwk = await crypto.subtle.exportKey('jwk', kp.publicKey);
  return { kp, jwk: { ...jwk, kid: 'k1', alg: 'RS256', use: 'sig' } };
}

async function sign(kp, claims, header = { alg: 'RS256', kid: 'k1', typ: 'JWT' }) {
  const h = b64u(JSON.stringify(header));
  const p = b64u(JSON.stringify(claims));
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', kp.privateKey, new TextEncoder().encode(`${h}.${p}`));
  return `${h}.${p}.${b64u(sig)}`;
}

const now = Date.now();
const good = () => ({
  aud: PID, iss: `https://securetoken.google.com/${PID}`, sub: 'user-123',
  iat: Math.floor(now / 1000) - 10, exp: Math.floor(now / 1000) + 3600,
});

test('accepts a valid token', async () => {
  const { kp, jwk } = await makeKeyPair();
  const r = await verifyFirebaseIdToken(await sign(kp, good()), { projectId: PID, getKeys: async () => [jwk], now });
  assert.equal(r.uid, 'user-123');
});

test('rejects wrong audience, issuer, expiry, signature, unknown kid, malformed', async () => {
  const { kp, jwk } = await makeKeyPair();
  const other = await makeKeyPair();
  const opts = { projectId: PID, getKeys: async () => [jwk], now };
  await assert.rejects(verifyFirebaseIdToken(await sign(kp, { ...good(), aud: 'x' }), opts), /bad_audience/);
  await assert.rejects(verifyFirebaseIdToken(await sign(kp, { ...good(), iss: 'https://evil' }), opts), /bad_issuer/);
  await assert.rejects(verifyFirebaseIdToken(await sign(kp, { ...good(), exp: Math.floor(now / 1000) - 1 }), opts), /expired/);
  await assert.rejects(verifyFirebaseIdToken(await sign(other.kp, good()), opts), /bad_signature/);
  await assert.rejects(verifyFirebaseIdToken(await sign(kp, good(), { alg: 'RS256', kid: 'nope' }), opts), /unknown_key/);
  await assert.rejects(verifyFirebaseIdToken(await sign(kp, good(), { alg: 'none', kid: 'k1' }), opts), /bad_header/);
  await assert.rejects(verifyFirebaseIdToken('abc', opts), /malformed_token/);
  await assert.rejects(verifyFirebaseIdToken(await sign(kp, good()), { ...opts, projectId: '' }), /project_not_configured/);
});
