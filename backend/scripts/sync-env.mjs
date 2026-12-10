// Applies GitHub repository variables to wrangler.toml just before deployment, so Cloudflare Pages receives them.
// Only non-secret settings that backend code reads are handled here; API keys travel as secrets (see docs/INTEGRATIONS.md).
// Existing entries are overridden when the variable is set. New entries are limited to settings the code reads, to stay
// inside Cloudflare's 64 variables + secrets limit.
import fs from 'node:fs';

const file = process.argv[2] || 'wrangler.toml';
const OVERRIDE_IF_PRESENT = [
  'ALPACA_BASE_URL', 'ALPACA_PAPER', 'DEFAULT_TIMEZONE', 'FX_CANDLES_URL', 'FX_TWELVE_DATA_RPM',
  'INVESTOR_MONITOR_INTERVAL_SECONDS', 'MTM_INTERVAL_SECONDS', 'RECONCILE_INTERVAL_SECONDS',
];
const ADD_IF_SET = ['DATA_MAX_AGE_SECONDS', 'REQUIRE_FRESH_DATA_FOR_TRADING', 'EVENT_BLOCK_MINUTES'];

const safe = (value) => typeof value === 'string' && value.trim() !== '' && !/[\r\n]/.test(value) && value.length <= 300;

let lines = fs.readFileSync(file, 'utf8').split('\n');
const applied = [];
for (const name of [...OVERRIDE_IF_PRESENT, ...ADD_IF_SET]) {
  const value = process.env[name];
  if (!safe(value)) continue;
  const entry = `${name} = ${JSON.stringify(value.trim())}`;
  const existing = lines.findIndex((line) => new RegExp(`^${name}\\s*=`).test(line));
  if (existing >= 0) { lines[existing] = entry; applied.push(name); continue; }
  if (!ADD_IF_SET.includes(name)) continue;
  const header = lines.findIndex((line) => /^\[vars\]\s*$/.test(line));
  if (header < 0) throw new Error('wrangler.toml has no [vars] section');
  lines.splice(header + 1, 0, entry);
  applied.push(name);
}
fs.writeFileSync(file, lines.join('\n'));
const varCount = lines.filter((line) => /^[A-Z][A-Z0-9_]*\s*=/.test(line)).length;
console.log(`GitHub variables applied to ${file}: ${applied.join(', ') || 'none'}. Variable entries now: ${varCount} (Cloudflare limit is 64 variables plus secrets).`);
