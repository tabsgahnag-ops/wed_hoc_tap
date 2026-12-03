import argon2 from 'argon2';
import { pool } from './db.js';
import { COOKIE_NAME, cookieOptions, hashToken, newToken, SESSION_DAYS } from './security.js';
const selectUser = 'id,email,display_name AS "displayName",role,is_locked AS "isLocked",created_at AS "createdAt",birth_date AS "birthDate",school_name AS "schoolName",grade_level AS "gradeLevel",guardian_email AS "guardianEmail",teacher_subject AS "teacherSubject",requested_role AS "requestedRole",verification_status AS "verificationStatus",verification_method AS "verificationMethod",verified_at AS "verifiedAt"';
export async function createSession(userId, req, res) {
  const token = newToken();
  await pool.query(`INSERT INTO user_session(user_id,token_hash,expires_at,user_agent) VALUES($1,$2,now()+($3 * interval '1 day'),$4)`, [userId, hashToken(token), SESSION_DAYS, (req.get('user-agent') || '').slice(0,300)]);
  res.cookie(COOKIE_NAME, token, cookieOptions);
}
export async function requireAuth(req, res, next) {
  try {
    const token = req.cookies?.[COOKIE_NAME];
    if (!token) return res.status(401).json({ error: 'authentication_required' });
    const result = await pool.query(`SELECT u.${selectUser.replaceAll(',', ',u.')}, s.id AS "sessionId" FROM user_session s JOIN app_user u ON u.id=s.user_id WHERE s.token_hash=$1 AND s.revoked_at IS NULL AND s.expires_at>now() AND u.is_locked=false`, [hashToken(token)]);
    if (!result.rowCount) return res.status(401).json({ error: 'session_expired_or_unavailable' });
    req.user = result.rows[0]; next();
  } catch (e) { next(e); }
}
export function requireRole(...roles) {
  return (req, res, next) => roles.includes(req.user?.role) ? next() : res.status(403).json({ error: 'permission_denied' });
}
export function requireVerified(req, res, next) {
  if (req.user?.verificationStatus !== 'VERIFIED') return res.status(403).json({ error: 'account_verification_pending', verificationStatus: req.user?.verificationStatus });
  next();
}
export async function verifyPassword(password, encodedHash) {
  try { return await argon2.verify(encodedHash, password, { type: argon2.argon2id }); } catch { return false; }
}
export async function hashPassword(password) {
  return argon2.hash(password, { type: argon2.argon2id, memoryCost: 19_456, timeCost: 2, parallelism: 1 });
}
export async function publicUser(id) {
  const r = await pool.query(`SELECT ${selectUser} FROM app_user WHERE id=$1`, [id]); return r.rows[0] || null;
}
