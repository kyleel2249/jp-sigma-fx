import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const UID_PATTERN = /^[A-Za-z0-9_.:@-]{1,128}$/;

/**
 * Keep explicit Firebase UIDs and the `*` wildcard (any signed-in user); malformed and duplicate entries are discarded.
 */
export function normalizeLiveUidAllowlist(value) {
  const seen = new Set();
  const uids = [];
  for (const part of String(value ?? '').split(',')) {
    const uid = part.trim();
    if ((uid !== '*' && !UID_PATTERN.test(uid)) || seen.has(uid)) continue;
    seen.add(uid);
    uids.push(uid);
  }
  return uids;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.stdout.write(normalizeLiveUidAllowlist(process.argv[2] || '').join(','));
}
