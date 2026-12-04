// Bybit v5 request signing: HMAC_SHA256(secret, timestamp + apiKey + recvWindow + payload) as lowercase hex.
export async function hmacSha256Hex(secret, message) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(message));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function bybitHeaders({ apiKey, apiSecret, body, timestamp = Date.now(), recvWindow = 5000 }) {
  const signature = await hmacSha256Hex(apiSecret, `${timestamp}${apiKey}${recvWindow}${body}`);
  return {
    'content-type': 'application/json',
    'X-BAPI-API-KEY': apiKey,
    'X-BAPI-TIMESTAMP': String(timestamp),
    'X-BAPI-RECV-WINDOW': String(recvWindow),
    'X-BAPI-SIGN': signature,
  };
}

/** Bitget classic REST v2 signature: Base64(HMAC_SHA256(timestamp+method+path+body)). */
export async function bitgetHeaders({ apiKey, apiSecret, passphrase, method = 'POST', requestPath, body = '', timestamp = Date.now() }) {
  // GitHub/Cloudflare secret stores may preserve accidental outer whitespace from copy/paste.
  // Trim only the credential boundaries; never alter the signing payload or interior passphrase characters.
  apiKey = String(apiKey || '').trim();
  apiSecret = String(apiSecret || '').trim();
  passphrase = String(passphrase || '').trim();
  const message = `${timestamp}${method.toUpperCase()}${requestPath}${body}`;
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(apiSecret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(message));
  let binary = '';
  for (const byte of new Uint8Array(signature)) binary += String.fromCharCode(byte);
  return {
    'content-type': 'application/json',
    'ACCESS-KEY': apiKey,
    'ACCESS-SIGN': btoa(binary),
    'ACCESS-PASSPHRASE': passphrase,
    'ACCESS-TIMESTAMP': String(timestamp),
    'locale': 'en-US',
    'accept': 'application/json',
    'user-agent': 'JP-SIGMA-FX/1.1 (+https://github.com/kyleel2249/jp-sigma-fx)',
  };
}
