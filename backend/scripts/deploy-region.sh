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

# Require repeatable authenticated access from both the immutable deployment and the production alias.
# One successful edge response is not sufficient: Cloudflare/Bitget edge decisions can vary by request.
probe_authenticated() {
  local url="$1" body
  body="$(curl -fsS --max-time 25 "${url%/}/api/health?probe=bitget" 2>/dev/null || true)"
  [ -n "$body" ] || return 1
  printf '%s' "$body" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{const j=JSON.parse(s);console.log(JSON.stringify({url:process.env.PROBE_URL,egress:j.egress,authenticated:j.bitgetApiAuthenticated,code:j.bitgetApiErrorCode,blocked:j.bitgetEgressBlocked,...(j.bitgetApiAuthenticated?{}:{type:j.bitgetApiContentType,message:j.bitgetApiErrorMessage})}));process.exit(j.bitgetApiAuthenticated===true?0:1)}catch{process.exit(1)}})'
}

accepted() {
  local attempts="${ACCEPT_ATTEMPTS:-4}"
  local required="${ACCEPT_REQUIRED_SUCCESSES:-3}"
  local alias="${BACKEND_BASE_URL:-}"
  local immutable_ok=0 alias_ok=0
  for _ in $(seq 1 "$attempts"); do
    if PROBE_URL="$DEPLOY_URL" probe_authenticated "$DEPLOY_URL"; then immutable_ok=$((immutable_ok+1)); fi
    if [ -n "$alias" ] && [ "${alias%/}" != "${DEPLOY_URL%/}" ]; then
      if PROBE_URL="$alias" probe_authenticated "$alias"; then alias_ok=$((alias_ok+1)); fi
    else
      alias_ok="$immutable_ok"
    fi
    if [ "$immutable_ok" -ge "$required" ] && [ "$alias_ok" -ge "$required" ]; then
      return 0
    fi
    sleep "${ACCEPT_PAUSE_SECONDS:-8}"
  done
  echo "Bitget egress stability threshold not met: immutable=$immutable_ok/$attempts production_alias=$alias_ok/$attempts required=$required"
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
