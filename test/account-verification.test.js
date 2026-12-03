import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateAge, hashInvitationCode, registrationState } from '../src/account-verification.js';

const today = new Date('2026-12-03T12:00:00Z');

test('age calculation respects whether the birthday has happened this year', () => {
  assert.equal(calculateAge('2008-12-04', today), 17);
  assert.equal(calculateAge('2008-12-03', today), 18);
  assert.equal(calculateAge('2027-01-01', today), null);
  assert.equal(calculateAge('2008-02-30', today), null);
});

test('minors stay pending guardian confirmation and keep student role', () => {
  assert.deepEqual(registrationState('STUDENT', '2012-06-01', today), {
    role: 'STUDENT', requestedRole: 'STUDENT', verificationStatus: 'PENDING_GUARDIAN', verificationMethod: 'GUARDIAN_CONFIRMATION'
  });
});

test('teacher signup never receives teacher role before admin approval', () => {
  assert.deepEqual(registrationState('TEACHER', '1990-01-01', today), {
    role: 'STUDENT', requestedRole: 'TEACHER', verificationStatus: 'PENDING_ADMIN', verificationMethod: 'ADMIN_INVITATION'
  });
});

test('invitation token is converted to a stable digest before storage', () => {
  const digest = hashInvitationCode('one-time-secret-code');
  assert.equal(digest.toString('hex').length, 64);
  assert.deepEqual(digest, hashInvitationCode('one-time-secret-code'));
  assert.notEqual(digest.toString(), 'one-time-secret-code');
});
