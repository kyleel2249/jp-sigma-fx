// Where the backend may run, judged against Bitget's Terms of Use "Prohibited Countries" list
// (https://www.bitget.com/terms/legal/360014944032, read 2026-12-05). Bitget can change this list at any time.
// The account holder's country (Ghana, GH) is not on it. The list is used only to keep the SERVER out of prohibited
// countries; it is not a way around any restriction on the account holder.
export const ACCOUNT_COUNTRY = 'GH';

export const BITGET_PROHIBITED_COUNTRIES = Object.freeze([
  'AT', 'BY', 'CA', 'CU', 'FR', 'DE', 'HK', 'IR', 'JP', 'KZ', 'MY', 'KP', 'RU', 'SG', 'SD',
  'US', 'PR', 'GU', 'VI', 'AS', 'MP', 'UM',
  'IQ', 'LY', 'YE', 'AF', 'CF', 'CD', 'GW', 'HT', 'LB', 'SO', 'SS', 'TH', 'AE',
]);

export function regionStatus(country) {
  const code = String(country || '').trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(code)) return 'unknown';
  return BITGET_PROHIBITED_COUNTRIES.includes(code) ? 'prohibited' : 'not_prohibited';
}

/**
 * Diagnostics from Cloudflare's own trace endpoint. `colo` is the data centre that served the outbound request.
 * `traceCountry` is the trace's `loc` field: it has read "US" from three different data centres, so it is NOT treated as
 * the server's location and no allowed/prohibited verdict is derived from it.
 * `placement` is the cf-placement request header, when Cloudflare sends one.
 */
export async function egressLocation(request, fetchImpl = fetch) {
  const out = { colo: null, traceCountry: null, placement: request?.headers?.get?.('cf-placement') || null };
  try {
    const response = await fetchImpl('https://cloudflare.com/cdn-cgi/trace', { signal: AbortSignal.timeout(4000) });
    if (!response.ok) return out;
    const fields = Object.fromEntries((await response.text()).split('\n').filter((l) => l.includes('=')).map((l) => l.split('=')));
    out.colo = /^[A-Z]{3}$/.test(fields.colo || '') ? fields.colo : null;
    out.traceCountry = /^[A-Z]{2}$/.test(fields.loc || '') ? fields.loc : null;
  } catch { /* diagnostic only */ }
  return out;
}
