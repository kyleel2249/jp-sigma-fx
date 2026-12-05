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
 * Where this invocation's outbound requests leave from, as reported by Cloudflare's own trace endpoint.
 * `placement` is Cloudflare's cf-placement request header (for example "remote-CPT"); it is absent without placement.
 */
export async function egressLocation(request, fetchImpl = fetch) {
  const out = { colo: null, country: null, regionStatus: 'unknown', placement: request?.headers?.get?.('cf-placement') || null };
  try {
    const response = await fetchImpl('https://cloudflare.com/cdn-cgi/trace', { signal: AbortSignal.timeout(4000) });
    if (!response.ok) return out;
    const fields = Object.fromEntries((await response.text()).split('\n').filter((l) => l.includes('=')).map((l) => l.split('=')));
    out.colo = /^[A-Z]{3}$/.test(fields.colo || '') ? fields.colo : null;
    out.country = /^[A-Z]{2}$/.test(fields.loc || '') ? fields.loc : null;
    out.regionStatus = regionStatus(out.country);
  } catch { /* diagnostic only */ }
  return out;
}
