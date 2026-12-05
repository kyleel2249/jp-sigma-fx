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

| Placement | Location | Result on 2026-12-05 |
|---|---|---|
| `aws:sa-east-1` | São Paulo, Brazil (served from `GRU`) | **Accepted**: signed read returned `00000`, `liveExecutionReady=true` |
| `aws:af-south-1` | Cape Town, South Africa (`CPT`) | Refused, HTTP 403 |
| `aws:eu-west-2` | London, United Kingdom (`LHR`) | Refused, HTTP 403 |

It keeps the first region from which Bitget accepts a signed **read-only** request (no order is placed). Acceptance can change at any time, which is why every deploy re-checks. Override the
list with the repository variable `BITGET_EGRESS_REGIONS`. Cloudflare documents placement hints for Workers; whether
Pages Functions honour them is confirmed only by the `egress` field in `/api/health?probe=bitget`.

## Intermittent refusals
The block can differ between two requests to the same deployment (observed 2026-12-05 in the deploy verification:
`liveExecutionReady=true`, then `false` one second later). The backend therefore repeats an edge-refused request up to
three times, alternating `api.bitget.com` and `capi.bitget.com`, and the deploy script asks each region four times.
The edge refusal is repeated for any request; it never reaches the trading API, so no order can be duplicated. A 403 with
no Bitget result code (seen on some deploy probes, origin unknown) is repeated for reads only. The deploy log now prints
its content type and message.

In the `main` deploys from 2026-12-05 12:51 to 16:01 UTC that were inspected, São Paulo was accepted and the runtime
verification reported `liveExecutionReady=true`; some needed a second or third probe. The 16:15 UTC deploy was accepted on the
immutable deployment URL, then refused on the production address one second later despite the repeats, so the server
route is still intermittent. No live order was placed to confirm execution.

## If no region is accepted
The deploy log says so, the first region is kept, and `/api/health` keeps reporting `bitgetEgressBlocked: true`. The
server then cannot trade. Live orders can still be sent from the signed-in app with Bitget keys saved on the phone:
see [DEVICE_EXECUTION.md](DEVICE_EXECUTION.md). The relay in [BITGET_RELAY.md](BITGET_RELAY.md) stays optional.

## Reading the health output
`egress.traceCountry` read `US` from all three data centres, including the refused ones. It is not evidence of where the
server is, and what Bitget uses to judge a request is unknown. Because the United States is on Bitget's prohibited list,
confirm with Bitget support that API trading through this hosted backend is acceptable for your Ghana account.

## Live Gold (XAUT) ownership
`GOLD_EXECUTION_OWNER=server` means the app's Auto loop is refused for live XAUT Gold orders. The server scheduler only
places them when the `GOLD_AUTOTRADE_UID` repository variable names an authorised user (empty on 2026-12-05) and the
scheduler runs in live mode (`GOLD_SCHEDULER_MODE`, default `demo`). Either set both, or set `GOLD_EXECUTION_OWNER=app`
in `backend/wrangler.toml` to let the app place them. Until then no component places live XAUT Gold-agent orders.
