import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (path) => fs.readFileSync(new URL(path, import.meta.url), 'utf8');

test('deployed variables and secrets fit the Workers Free limit of 64', () => {
  const vars = [...read('../wrangler.toml').split('[vars]')[1].matchAll(/^([A-Z][A-Z0-9_]*)\s*=/gm)].map((m) => m[1]);
  const secrets = read('../../.github/workflows/ci.yml').match(/for name in ([A-Z0-9_ ]+); do/)[1].trim().split(' ');
  assert.ok(vars.length + secrets.length <= 64, `${vars.length} variables + ${secrets.length} secrets`);
});

test('every variable the deploy step writes exists in wrangler.toml', () => {
  const toml = read('../wrangler.toml');
  const block = read('../../.github/workflows/ci.yml').split('const values = {')[1].split('};')[0];
  for (const [, key] of block.matchAll(/^\s+([A-Z][A-Z0-9_]*):/gm)) assert.match(toml, new RegExp(`^${key}\\s*=`, 'm'), key);
});
