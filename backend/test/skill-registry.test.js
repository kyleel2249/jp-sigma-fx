import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const registry = JSON.parse(await readFile(path.join(root, 'skills/index.json'), 'utf8'));

test('skill registry has unique, versioned skill definitions', () => {
  assert.equal(registry.schemaVersion, 1);
  assert.ok(registry.version);
  const ids = registry.skills.map((s) => s.id);
  assert.equal(new Set(ids).size, ids.length, 'duplicate skill IDs');
  for (const skill of registry.skills) {
    assert.ok(skill.version);
    assert.ok(skill.path.endsWith('.SKILL.md'));
  }
});

test('every agent assignment references an existing skill', () => {
  const ids = new Set(registry.skills.map((s) => s.id));
  for (const [agent, skills] of Object.entries(registry.assignments)) {
    assert.ok(Array.isArray(skills) && skills.length, agent);
    for (const id of skills) assert.ok(ids.has(id), `${agent} references missing skill ${id}`);
  }
});

// Demo is an on-phone wallet with no backend route, so live-trading is the only order skill in the registry.
const orderAuthority = { 'live-trading': 'live_orders' };
const authorityLine = (id) => new RegExp(`execution_authority: ${orderAuthority[id] ?? 'none'}\n`);

test('only reviewers are assigned without order skills', () => {
  for (const [agent, skills] of Object.entries(registry.assignments)) {
    const reviewer = agent === 'Critic' || agent === 'InternalAudit';
    for (const id of Object.keys(orderAuthority)) assert.equal(skills.includes(id), !reviewer, `${agent} ${id}`);
  }
});

test('all registered skill files exist and only the order skills carry order authority', async () => {
  for (const skill of registry.skills) {
    const source = await readFile(path.join(root, skill.path), 'utf8');
    assert.match(source, /^---\nname: /);
    assert.match(source, authorityLine(skill.id));
    assert.match(source, /## Failure handling/);
    assert.match(source, /## Validation checklist/);
  }
});

test('Android runtime bundle contains every registered skill instruction', async () => {
  const bundle = JSON.parse(await readFile(path.join(root, 'app/src/main/assets/skills/skill-packs.json'), 'utf8'));
  const ids = registry.skills.map((skill) => skill.id);
  assert.equal(Object.keys(bundle).length, ids.length);
  for (const id of ids) {
    assert.equal(typeof bundle[id], 'string', id);
    assert.ok(bundle[id].startsWith(`---\nname: ${id}\n`), id);
    assert.match(bundle[id], authorityLine(id));
  }
});
