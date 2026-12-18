import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeD1 } from './helpers-d1.js';

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'migrations');
const OLD = 'uoxP3MCZbhaUchNrhs7B4Q8vyjH2';
const files = fs.readdirSync(DIR).sort();
const upTo = files.filter((f) => f < '0022');

test('migration 0022 moves rows saved under the former owner id to "operator" and survives collisions', () => {
  const db = makeD1({ migrations: false })._raw;
  for (const f of upTo) db.exec(fs.readFileSync(path.join(DIR, f), 'utf8'));
  db.prepare('INSERT INTO phone_heartbeats (uid,last_seen,running,mode,live_positions) VALUES (?,?,?,?,?)').run(OLD, 1, 1, 'live', 0);
  db.prepare('INSERT INTO desk_state (uid,text,updated_ms) VALUES (?,?,?)').run(OLD, 'saved', 5);
  db.prepare('INSERT INTO desk_state (uid,text,updated_ms) VALUES (?,?,?)').run('someone-else', 'other', 6);
  db.exec(fs.readFileSync(path.join(DIR, '0022_owner_uid_operator.sql'), 'utf8'));
  assert.equal(db.prepare("SELECT COUNT(*) c FROM phone_heartbeats WHERE uid='operator'").get().c, 1);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM phone_heartbeats WHERE uid=?').get(OLD).c, 0);
  assert.equal(db.prepare("SELECT text FROM desk_state WHERE uid='operator'").get().text, 'saved');
  assert.equal(db.prepare("SELECT text FROM desk_state WHERE uid='someone-else'").get().text, 'other');
});

test('migration 0022 does not abort when an "operator" row already exists', () => {
  const db = makeD1({ migrations: false })._raw;
  for (const f of upTo) db.exec(fs.readFileSync(path.join(DIR, f), 'utf8'));
  db.prepare('INSERT INTO desk_state (uid,text,updated_ms) VALUES (?,?,?)').run(OLD, 'old', 1);
  db.prepare('INSERT INTO desk_state (uid,text,updated_ms) VALUES (?,?,?)').run('operator', 'new', 2);
  db.exec(fs.readFileSync(path.join(DIR, '0022_owner_uid_operator.sql'), 'utf8'));
  assert.equal(db.prepare("SELECT text FROM desk_state WHERE uid='operator'").get().text, 'new');
});
