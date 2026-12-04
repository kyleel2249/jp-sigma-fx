import { describe, it, before, after, beforeEach } from 'node:test';
import fs from 'node:fs';
import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { doc, getDoc, setDoc, updateDoc, deleteDoc, serverTimestamp } from 'firebase/firestore';

const rules = fs.readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8');
let env;

before(async () => {
  env = await initializeTestEnvironment({ projectId: 'demo-jp-sigma-fx', firestore: { rules } });
});
after(async () => { await env.cleanup(); });
beforeEach(async () => { await env.clearFirestore(); });

const seedProfile = (uid) => env.withSecurityRulesDisabled(async (ctx) => {
  await setDoc(doc(ctx.firestore(), `users/${uid}`), { displayName: 'Seed', createdAt: new Date(), prefs: {} });
});
const seedLog = (uid, id) => env.withSecurityRulesDisabled(async (ctx) => {
  await setDoc(doc(ctx.firestore(), `users/${uid}/tradeLogs/${id}`), {
    symbol: 'BTCUSDT', side: 'LONG', mode: 'paper', pnlUsd: 1, createdAt: new Date(),
  });
});
const validLog = () => ({ symbol: 'BTCUSDT', side: 'LONG', mode: 'paper', pnlUsd: 1.5, createdAt: serverTimestamp() });

describe('users profile', () => {
  it('denies unauthenticated reads and writes', async () => {
    const db = env.unauthenticatedContext().firestore();
    await assertFails(getDoc(doc(db, 'users/alice')));
    await assertFails(setDoc(doc(db, 'users/alice'), { displayName: 'A', createdAt: serverTimestamp(), prefs: {} }));
  });

  it('lets an owner create a profile with only the allowed fields', async () => {
    const db = env.authenticatedContext('alice').firestore();
    await assertSucceeds(setDoc(doc(db, 'users/alice'), { displayName: 'Alice', createdAt: serverTimestamp(), prefs: { theme: 'dark' } }));
  });

  it('blocks self-granting a role through extra profile fields', async () => {
    const db = env.authenticatedContext('alice').firestore();
    await assertFails(setDoc(doc(db, 'users/alice'), { displayName: 'Alice', createdAt: serverTimestamp(), prefs: {}, role: 'admin' }));
    await assertFails(setDoc(doc(db, 'users/alice'), { displayName: 'Alice', createdAt: serverTimestamp(), prefs: {}, admin: true }));
  });

  it('blocks creating or reading another user\'s profile', async () => {
    await seedProfile('alice');
    const bob = env.authenticatedContext('bob').firestore();
    await assertFails(getDoc(doc(bob, 'users/alice')));
    await assertFails(setDoc(doc(bob, 'users/carol'), { displayName: 'C', createdAt: serverTimestamp(), prefs: {} }));
  });

  it('allows an owner to update only displayName and prefs', async () => {
    await seedProfile('alice');
    const db = env.authenticatedContext('alice').firestore();
    await assertSucceeds(updateDoc(doc(db, 'users/alice'), { displayName: 'Alice B' }));
    await assertFails(updateDoc(doc(db, 'users/alice'), { admin: true }));
    await assertFails(updateDoc(doc(db, 'users/alice'), { createdAt: serverTimestamp() }));
  });

  it('allows an admin custom claim to read any profile but not a plain user', async () => {
    await seedProfile('alice');
    const admin = env.authenticatedContext('root', { admin: true }).firestore();
    await assertSucceeds(getDoc(doc(admin, 'users/alice')));
    const plain = env.authenticatedContext('root2', { admin: false }).firestore();
    await assertFails(getDoc(doc(plain, 'users/alice')));
  });
});

describe('trade log', () => {
  it('lets an owner append a valid log entry', async () => {
    const db = env.authenticatedContext('alice').firestore();
    await assertSucceeds(setDoc(doc(db, 'users/alice/tradeLogs/t1'), validLog()));
  });

  it('rejects malformed entries', async () => {
    const db = env.authenticatedContext('alice').firestore();
    await assertFails(setDoc(doc(db, 'users/alice/tradeLogs/t2'), { ...validLog(), side: 'BUY' }));
    await assertFails(setDoc(doc(db, 'users/alice/tradeLogs/t3'), { ...validLog(), symbol: 'X'.repeat(21) }));
    await assertFails(setDoc(doc(db, 'users/alice/tradeLogs/t4'), { ...validLog(), pnlUsd: 'lots' }));
    await assertFails(setDoc(doc(db, 'users/alice/tradeLogs/t5'), { ...validLog(), extra: true }));
  });

  it('is append-only, even for the owner', async () => {
    await seedLog('alice', 't1');
    const db = env.authenticatedContext('alice').firestore();
    await assertSucceeds(getDoc(doc(db, 'users/alice/tradeLogs/t1')));
    await assertFails(updateDoc(doc(db, 'users/alice/tradeLogs/t1'), { pnlUsd: 999 }));
    await assertFails(deleteDoc(doc(db, 'users/alice/tradeLogs/t1')));
  });

  it('is private to its owner', async () => {
    await seedLog('alice', 't1');
    const bob = env.authenticatedContext('bob').firestore();
    await assertFails(getDoc(doc(bob, 'users/alice/tradeLogs/t1')));
    await assertFails(setDoc(doc(bob, 'users/alice/tradeLogs/t9'), validLog()));
  });
});

describe('default deny', () => {
  it('denies every collection that has no explicit rule', async () => {
    const db = env.authenticatedContext('alice').firestore();
    await assertFails(getDoc(doc(db, 'secrets/key')));
    await assertFails(setDoc(doc(db, 'orders/o1'), { symbol: 'BTCUSDT' }));
  });
});

describe('desk state backup', () => {
  const valid = () => ({ text: 'A\tday_trend\tTREND_FOLLOWING\t-\tUNPROVEN\t0\t0\tn', updatedMs: 1700000000000 });
  it('lets an owner write and read the single desk document', async () => {
    const db = env.authenticatedContext('alice').firestore();
    await assertSucceeds(setDoc(doc(db, 'users/alice/deskState/current'), valid()));
    await assertSucceeds(getDoc(doc(db, 'users/alice/deskState/current')));
  });
  it('blocks other users and anonymous clients', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => { await setDoc(doc(ctx.firestore(), 'users/alice/deskState/current'), valid()); });
    await assertFails(getDoc(doc(env.authenticatedContext('bob').firestore(), 'users/alice/deskState/current')));
    await assertFails(setDoc(doc(env.authenticatedContext('bob').firestore(), 'users/alice/deskState/current'), valid()));
    await assertFails(getDoc(doc(env.unauthenticatedContext().firestore(), 'users/alice/deskState/current')));
  });
  it('rejects extra fields, wrong types, oversized text and other document ids', async () => {
    const db = env.authenticatedContext('alice').firestore();
    await assertFails(setDoc(doc(db, 'users/alice/deskState/current'), { ...valid(), role: 'admin' }));
    await assertFails(setDoc(doc(db, 'users/alice/deskState/current'), { text: 5, updatedMs: 1 }));
    await assertFails(setDoc(doc(db, 'users/alice/deskState/current'), { text: 'x'.repeat(900001), updatedMs: 1 }));
    await assertFails(setDoc(doc(db, 'users/alice/deskState/other'), valid()));
  });
});
