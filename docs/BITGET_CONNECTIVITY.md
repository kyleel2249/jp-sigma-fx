# Bitget connectivity from the Cloudflare backend

## Symptom
From about 2026-12-04, `/api/health` on the production backend reported HTTP 403 `{"cloudflare":"block"}` from Bitget,
while the CI runner's signed read-only preflight to the same hosts succeeded. Bitget is refusing the network the
Worker's requests leave from.

## Account region and allowed regions
- The account is registered in **Ghana**. Ghana is not on the prohibited-country list in
  [Bitget's Terms of Use](https://www.bitget.com/terms/legal/360014944032) (checked 2026-12-05).
- That list includes, among others, the United States, Singapore, Japan, Hong Kong, Germany, France, Austria, Canada,
  Malaysia, Thailand and the UAE. The full list used by the code is in `backend/functions/_lib/regions.js`.
- Bitget publishes no list of accepted *server* regions. "Not prohibited" does not mean Bitget will accept
  Cloudflare traffic from there; only the deploy check below can show that.
- Do not use a VPN or proxy to disguise a prohibited location; Bitget's terms forbid it.

## What the deployment does
`backend/scripts/deploy-region.sh` pins the Pages project with a
[placement hint](https://developers.cloudflare.com/changelog/post/2026-01-22-explicit-placement-hints/) and tries, in order:

| Placement | Location |
|---|---|
| `aws:af-south-1` | Cape Town, South Africa |
| `aws:eu-west-2` | London, United Kingdom |
| `aws:sa-east-1` | São Paulo, Brazil |

It keeps the first region from which Bitget accepts a signed **read-only** request (no order is placed). Override the
list with the repository variable `BITGET_EGRESS_REGIONS`. Cloudflare documents placement hints for Workers; whether
Pages Functions honour them is confirmed only by the `egress` field in `/api/health?probe=bitget`.

## If no region is accepted
The deploy log says so, the first region is kept, and `/api/health` keeps reporting `bitgetEgressBlocked: true`. The
server then cannot trade. Live orders can still be sent from the signed-in app with Bitget keys saved on the phone:
see [DEVICE_EXECUTION.md](DEVICE_EXECUTION.md). The relay in [BITGET_RELAY.md](BITGET_RELAY.md) stays optional.
