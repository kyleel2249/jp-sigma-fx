#!/usr/bin/env bash
# Deploys the Pages project pinned to each candidate region in turn and keeps the first one from which Bitget accepts a
# signed read-only request. When none is accepted the first successful deployment's region is restored, the server
# reports bitgetEgressBlocked, leaving Device execution in the app (docs/DEVICE_EXECUTION.md). Never places an order.
set -uo pipefail

REGIONS="${BITGET_EGRESS_REGIONS:-aws:sa-east-1 aws:af-south-1 aws:eu-west-2}"
DEPLOY_URL=""

# GitHub repository variables (data settings) become Cloudflare variables here; keys travel as secrets.
node scripts/sync-env.mjs || echo "::warning::Could not apply GitHub repository variables to wrangler.toml; deploying with the committed values."

deploy() {
  node scripts/set-placement.mjs "$1" || return 1
  local out
  if ! out="$(npx wrangler pages deploy ./public --project-name=jp-bots --branch=main 2>&1)"; then
    printf '%s\n' "$out" | tail -n 20
    return 1
  fi
  DEPLOY_URL="$(printf '%s\n' "$out" | grep -Eo 'https://[a-z0-9-]+\.jp-bots\.pages\.dev' | tail -n 1)"
  [ -n "$DEPLOY_URL" ]
}

# 0 when Bitget authenticated from this deployment. Bitget's edge is not consistent between requests, so one refusal
# does not disqualify a region: each is asked ACCEPT_ATTEMPTS times.
accepted() {
  local body
  for _ in $(seq 1 "${ACCEPT_ATTEMPTS:-4}"); do
    body="$(curl -fsS --max-time 25 "$DEPLOY_URL/api/health?probe=bitget" 2>/dev/null || true)"
    if [ -n "$body" ]; then
      if printf '%s' "$body" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const j=JSON.parse(s);console.log(JSON.stringify({egress:j.egress,authenticated:j.bitgetApiAuthenticated,code:j.bitgetApiErrorCode,blocked:j.bitgetEgressBlocked,...(j.bitgetApiAuthenticated?{}:{type:j.bitgetApiContentType,message:j.bitgetApiErrorMessage})}));process.exit(j.bitgetApiAuthenticated===true?0:1)})'; then
        return 0
      fi
    fi
    sleep "${ACCEPT_PAUSE_SECONDS:-8}"
  done
  return 1
}

first=""
chosen=""
for region in $REGIONS; do
  echo "::group::Region $region"
  if deploy "$region"; then
    echo "Deployed $DEPLOY_URL pinned to $region"
    first="${first:-$region}"
    if accepted; then chosen="$region"; echo "::endgroup::"; break; fi
    echo "Bitget did not accept this deployment."
  else
    echo "Deployment with region $region failed."
  fi
  echo "::endgroup::"
done

if [ -n "$chosen" ]; then
  echo "::notice::Bitget accepted the backend in $chosen."
else
  fallback="${first:-smart}"
  echo "::warning::No candidate region was accepted by Bitget. Redeploying with placement '$fallback'; use Device execution in the app."
  deploy "$fallback" || { echo "::error::Backend deployment failed."; exit 1; }
fi
echo "deployment_url=$DEPLOY_URL" >> "${GITHUB_OUTPUT:-/dev/null}"
echo "egress_region=${chosen:-none}" >> "${GITHUB_OUTPUT:-/dev/null}"
echo "Deployed immutable Pages deployment: $DEPLOY_URL"
