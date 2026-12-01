import { createHash, randomBytes } from 'node:crypto';
import { config } from './config.js';
export const COOKIE_NAME = 'tbvp_session';
export const SESSION_DAYS = 14;
export const hashToken = value => createHash('sha256').update(value).digest();
export const newToken = () => randomBytes(32).toString('base64url');
export const cookieOptions = { httpOnly: true, secure: config.COOKIE_SECURE, sameSite: 'strict', path: '/', maxAge: SESSION_DAYS * 86400_000 };
export function originGuard(req, res, next) {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next();
  if (req.get('origin') !== config.APP_ORIGIN) return res.status(403).json({ error: 'origin_not_allowed' });
  next();
}
