import { createHash } from 'node:crypto';

export function calculateAge(birthDate, now = new Date()) {
  const dob = new Date(`${birthDate}T00:00:00Z`);
  if (Number.isNaN(dob.valueOf()) || dob.toISOString().slice(0, 10) !== birthDate || dob > now) return null;
  return now.getUTCFullYear() - dob.getUTCFullYear() - (
    now.getUTCMonth() < dob.getUTCMonth() ||
    (now.getUTCMonth() === dob.getUTCMonth() && now.getUTCDate() < dob.getUTCDate()) ? 1 : 0
  );
}

export function registrationState(accountType, birthDate, now = new Date()) {
  const age = calculateAge(birthDate, now);
  if (age === null || !['STUDENT', 'TEACHER'].includes(accountType)) throw new TypeError('invalid_registration_state');
  if (accountType === 'TEACHER') return { role: 'STUDENT', requestedRole: 'TEACHER', verificationStatus: 'PENDING_ADMIN', verificationMethod: 'ADMIN_INVITATION' };
  if (age < 18) return { role: 'STUDENT', requestedRole: 'STUDENT', verificationStatus: 'PENDING_GUARDIAN', verificationMethod: 'GUARDIAN_CONFIRMATION' };
  return { role: 'STUDENT', requestedRole: 'STUDENT', verificationStatus: 'VERIFIED', verificationMethod: 'SELF_DECLARED_18_PLUS' };
}

export const hashInvitationCode = code => createHash('sha256').update(code).digest();
