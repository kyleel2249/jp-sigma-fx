// Rewrites the [placement] block of wrangler.toml: `node scripts/set-placement.mjs aws:af-south-1` or `smart`.
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

export function setPlacement(toml, target) {
  if (target !== 'smart' && !/^(aws|gcp|azure):[a-z0-9-]+$/.test(target)) throw new Error(`invalid placement: ${target}`);
  const line = target === 'smart' ? 'mode = "smart"' : `region = "${target}"`;
  const block = /^\[placement\]\n(?:(?:mode|region)\s*=.*\n)+/m;
  if (!block.test(toml)) throw new Error('wrangler.toml has no [placement] block');
  return toml.replace(block, `[placement]\n${line}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  fs.writeFileSync('wrangler.toml', setPlacement(fs.readFileSync('wrangler.toml', 'utf8'), process.argv[2]));
}
