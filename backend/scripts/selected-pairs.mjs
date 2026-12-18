#!/usr/bin/env node
// Resolves the exact pairs the owner has selected in the app, for the research jobs.
// Fail-closed: research never falls back to a default or wider universe.
//
//   - RESEARCH_SYMBOLS already set (manual run on named pairs): validated and used as given.
//   - Otherwise the selected union is read from the backend runner endpoint (GET /api/strategy/dept-run), which needs
//     BACKEND_BASE_URL and DEPT_RUNNER_TOKEN.
//
// Exit 0 with has_pairs=false when nothing is selected (the job then has nothing to analyse). Exit 1 when the selection
// cannot be read at all, so an unreadable selection never turns into a broad run.
// In GitHub Actions it writes RESEARCH_SYMBOLS to $GITHUB_ENV and has_pairs / symbols to $GITHUB_OUTPUT.
import fs from 'node:fs';

const CONTRACT = /^[A-Z0-9]{2,16}USDT$/;

export function parseSymbols(text) {
  return [...new Set(String(text ?? '').split(',').map((s) => s.trim().toUpperCase()).filter(Boolean))];
}

export async function resolveSelectedSymbols(env = process.env, fetchImpl = fetch) {
  const manual = parseSymbols(env.RESEARCH_SYMBOLS);
  if (manual.length) {
    if (manual.some((s) => !CONTRACT.test(s))) throw new Error('RESEARCH_SYMBOLS contains an invalid contract; expected Bitget USDT contract symbols.');
    if (manual.some((s) => s !== 'GBPUSDUSDT')) throw new Error('JP SIGMA FX research is restricted to GBPUSDUSDT perpetual.');
    return { symbols: ['GBPUSDUSDT'], source: 'RESEARCH_SYMBOLS' };
  }
  const base = String(env.BACKEND_BASE_URL || '').trim().replace(/\/+$/, '');
  const token = String(env.DEPT_RUNNER_TOKEN || '');
  if (!base.startsWith('https://') || token.length < 32) {
    throw new Error('No authenticated selected-pair source (BACKEND_BASE_URL and DEPT_RUNNER_TOKEN); refusing to assume a universe.');
  }
  const response = await fetchImpl(`${base}/api/strategy/dept-run`, { headers: { 'x-dept-runner-token': token }, signal: AbortSignal.timeout(20_000) });
  const body = await response.json().catch(() => null);
  if (!response.ok || !body?.ok || !Array.isArray(body.symbols)) throw new Error(`Selected-pair lookup failed (HTTP ${response.status}); refusing to run.`);
  const symbols = parseSymbols(body.symbols.join(','));
  if (symbols.some((s) => !CONTRACT.test(s))) throw new Error('The backend returned an invalid contract in the selection; refusing to run.');
  if (symbols.some((s) => s !== 'GBPUSDUSDT')) throw new Error('Backend selection violated the GBPUSDUSDT-only research policy.');
  return { symbols: ['GBPUSDUSDT'], source: 'backend selection' };
}

async function main() {
  const { symbols, source } = await resolveSelectedSymbols();
  const hasPairs = symbols.length > 0;
  console.log(hasPairs ? `Selected pairs (${source}): ${symbols.join(', ')}` : `No pairs are selected (${source}). Nothing will be analysed, backtested or forward-tested.`);
  if (process.env.GITHUB_ENV && hasPairs) fs.appendFileSync(process.env.GITHUB_ENV, `RESEARCH_SYMBOLS=${symbols.join(',')}\n`);
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `has_pairs=${hasPairs}\nsymbols=${symbols.join(',')}\n`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((error) => { console.error('Selected-pair resolution failed:', error?.message || error); process.exit(1); });
}
