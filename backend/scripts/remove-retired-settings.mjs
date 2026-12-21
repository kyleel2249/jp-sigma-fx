// Deletes Bybit, MT5, VPS-relay, correlated-symbol, retired Gold and retired capital/exposure-limit settings left on the Cloudflare Pages project (both environments),
// then reads the project back and fails if any remain. Values are never printed.
export const RETIRED = [
  'BYBIT_API_KEY', 'BYBIT_API_SECRET', 'BYBIT_BASE_URL', 'BYBIT_PUBLIC_BASE_URL',
  'MT5_API_TOKEN', 'CORRELATED_SYMBOLS', 'BITGET_RELAY_URL', 'BITGET_RELAY_TOKEN', 'TWELVE_DATA_API_KEY', 'TWELVE_DATA_API', 'TWELVEDATA_API_KEY', 'TWELVE_DATA_KEY', 'TWELVE_API_KEY', 'ALPHAVANTAGE_API_KEY', 'ALPHAVANTAGE_FX_INTRADAY_PREMIUM',
  // Retired Gold scheduler settings (the Free plan allows 64 variables and secrets).
  // Retired application capital and exposure limits: Bitget's margin and contract rules are the only limits.
  'MAX_CAPITAL_USD', 'MAX_LEVERAGE', 'MAX_ORDER_NOTIONAL_USD', 'MAX_TOTAL_EXPOSURE_USD', 'MAX_SYMBOL_EXPOSURE_USD', 'PORTFOLIO_RISK_MODE',
  'MAX_OPEN_POSITIONS',
  'GOLD_AUTOTRADE_UID', 'GOLD_AUTO_CAPITAL_USD', 'GOLD_AUTO_EXECUTE', 'GOLD_AUTO_LEVERAGE', 'GOLD_AUTO_MAX_RISK_USD', 'GOLD_EXECUTION_OWNER', 'GOLD_MAX_ENTRY_DRIFT_ATR', 'GOLD_SCHEDULER_TOKEN',
];
const ENVIRONMENTS = ['production', 'preview'];

export function retiredPresent(project) {
  return ENVIRONMENTS.flatMap((name) => Object.keys(project?.deployment_configs?.[name]?.env_vars || {})
    .filter((key) => RETIRED.includes(key)).map((key) => ({ environment: name, key })));
}

export function removalPatch(found) {
  const deployment_configs = {};
  for (const { environment, key } of found) {
    deployment_configs[environment] ??= { env_vars: {} };
    deployment_configs[environment].env_vars[key] = null;
  }
  return { deployment_configs };
}

export async function removeRetiredSettings(env, fetchImpl = fetch, project = 'jp-bots') {
  const url = `https://api.cloudflare.com/client/v4/accounts/${env.CLOUDFLARE_ACCOUNT_ID}/pages/projects/${project}`;
  const call = async (init = {}) => {
    const response = await fetchImpl(url, {
      ...init, headers: { authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN}`, 'content-type': 'application/json' },
    });
    const body = await response.json().catch(() => null);
    if (!response.ok || body?.success !== true) throw new Error(`cloudflare_api_${response.status}`);
    return body.result;
  };
  const found = retiredPresent(await call());
  if (!found.length) return { removed: [] };
  await call({ method: 'PATCH', body: JSON.stringify(removalPatch(found)) });
  const left = retiredPresent(await call());
  if (left.length) throw new Error(`retired_settings_still_present: ${left.map((x) => `${x.environment}/${x.key}`).join(', ')}`);
  return { removed: found.map((x) => `${x.environment}/${x.key}`) };
}

if (process.argv[1]?.endsWith('remove-retired-settings.mjs')) {
  const result = await removeRetiredSettings(process.env);
  console.log(result.removed.length ? `Removed from Cloudflare: ${result.removed.join(', ')}` : 'No retired settings on Cloudflare.');
}
