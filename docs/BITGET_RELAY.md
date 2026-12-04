# Bitget relay

## Why
Bitget's edge answers the Cloudflare backend with `403 {"cloudflare":"block"}`, while the same API keys authenticate from a
GitHub runner. While that happens the backend cannot read positions or place orders, so backend Live orders (including all
agent orders) are refused. The relay carries the backend's Bitget traffic from a host Bitget accepts.

## Deploy
1. Pick a non-Cloudflare host that gives you HTTPS (a VPS behind Caddy or nginx, or a container platform) in a region Bitget serves.
2. Generate a token: `openssl rand -hex 32`.
3. Run it:
   ```bash
   cd relay
   docker build -t bitget-relay .
   docker run -d --restart unless-stopped -p 8080:8080 -e BITGET_RELAY_TOKEN=<token> bitget-relay
   ```
   Without Docker: `BITGET_RELAY_TOKEN=<token> node server.mjs`. Optional: `PORT`, `BITGET_UPSTREAM=https://capi.bitget.com`.
4. Check `https://<relay-host>/healthz`.
5. In GitHub: repository variable `BITGET_RELAY_URL=https://<relay-host>`, secret `BITGET_RELAY_TOKEN=<token>`.
6. Re-run the CI workflow on `main`. `/api/health` should show `bitgetRoute: "relay"` and `liveExecutionReady: true`.
7. If your Bitget API key has an IP allowlist, add the relay's outbound IP.

## Security
- The relay sees the signed request headers, including the API key and passphrase (never the secret). Run it only on a host you control.
- Always terminate TLS in front of it; the backend refuses a non-HTTPS relay URL.
- It forwards only `/api/v2/mix/{market,order,position,account}/*` to Bitget, requires the token, caps bodies and rate, and logs no headers, bodies or query strings.

## Failure behaviour
A misconfigured relay stops requests before anything is sent. A lost upstream response returns `504`, which the backend and app
treat as an unknown outcome: reconciled by client order id, never resubmitted.
