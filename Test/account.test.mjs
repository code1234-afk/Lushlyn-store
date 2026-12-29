// Run with: node test/account.test.mjs
import assert from 'node:assert/strict';
import { hashPassword, verifyPassword, makeResetToken, checkResetToken, unsubscribeToken } from '../lib/account.js';

const secret = 'test-secret';
const hash = hashPassword('correct horse');
assert.equal(verifyPassword('correct horse', hash), true);
assert.equal(verifyPassword('wrong guess', hash), false);

const user = { id: 7, passwordHash: hash };
const now = Date.now();
const token = makeResetToken(secret, user, now);
assert.equal(checkResetToken(secret, user, token, now + 1000), true, 'fresh token works');
assert.equal(checkResetToken(secret, user, token, now + 2 * 60 * 60 * 1000), false, 'expired token rejected');
assert.equal(checkResetToken('other-secret', user, token, now), false, 'wrong secret rejected');
const changed = { id: 7, passwordHash: hashPassword('a new password') };
assert.equal(checkResetToken(secret, changed, token, now), false, 'token is single use after password change');
assert.equal(unsubscribeToken(secret, 7), unsubscribeToken(secret, 7), 'unsubscribe token is stable');
console.log('account tests passed');
