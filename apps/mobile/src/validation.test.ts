import test from 'node:test';
import assert from 'node:assert/strict';
import {authErrorMessage,isValidEmail,passwordProblem} from './validation';

test('email validation',()=>{
  assert.equal(isValidEmail(' a@b.co '),true);
  for(const bad of ['','a@b','a b@c.com','@c.com','a@.com'])assert.equal(isValidEmail(bad),false,bad);
});
test('password rules',()=>{
  assert.match(passwordProblem('abc1')!,/at least 8/);
  assert.match(passwordProblem('abcdefgh')!,/letter and one number/);
  assert.match(passwordProblem('12345678')!,/letter and one number/);
  assert.equal(passwordProblem('abcdefg1'),null);
});
test('auth errors are friendly and do not leak account existence',()=>{
  assert.equal(authErrorMessage({code:'auth/user-not-found'}),authErrorMessage({code:'auth/wrong-password'}));
  assert.match(authErrorMessage({code:'auth/too-many-requests'}),/Too many/);
  assert.match(authErrorMessage({code:'auth/email-already-in-use'}),/Try signing in/);
  assert.equal(authErrorMessage(new Error('boom')),'boom');
  assert.equal(authErrorMessage(null),'Authentication failed.');
});
