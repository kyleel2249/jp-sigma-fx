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
