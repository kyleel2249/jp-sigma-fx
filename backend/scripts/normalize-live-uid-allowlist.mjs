import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Keep explicit Firebase UIDs and the `*` wildcard (any signed-in user); malformed and duplicate entries are discarded.
 */
export function normalizeLiveUidAllowlist(value) {
  const seen = new Set();
  const uids = [];
  for (const part of String(value ?? '').split(',')) {
    const uid = part.trim();
    if (!uid || uid.length > 128 || /\s/.test(uid) || seen.has(uid)) continue;
    seen.add(uid);
    uids.push(uid);
  }
  return uids;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.stdout.write(normalizeLiveUidAllowlist(process.argv[2] || '').join(','));
}
