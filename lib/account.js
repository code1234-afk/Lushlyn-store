
import crypto from 'node:crypto';

const RESET_MS = 60 * 60 * 1000;

export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  return `scrypt$${salt}$${crypto.scryptSync(password, salt, 64).toString('hex')}`;
}

export function verifyPassword(password, stored) {
  const [scheme, salt, hash] = String(stored || '').split('$');
  if (scheme !== 'scrypt' || !salt || !hash) return false;
  const candidate = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(hash, 'hex');
  return expected.length === candidate.length && crypto.timingSafeEqual(candidate, expected);
}

const sign = (secret, text) => crypto.createHmac('sha256', secret).update(text).digest('hex');

export function unsubscribeToken(secret, userId) {
  return sign(secret, `unsubscribe:${userId}`);
}

export function makeResetToken(secret, user, now = Date.now()) {
  const expiry = now + RESET_MS;
  return `${user.id}.${expiry}.${sign(secret, `reset:${user.id}.${expiry}.${user.passwordHash}`)}`;
}

export function checkResetToken(secret, user, token, now = Date.now()) {
  const [id, expiry, mac] = String(token).split('.');
  if (!mac || Number(id) !== user.id || Number(expiry) < now) return false;
  const expected = sign(secret, `reset:${id}.${expiry}.${user.passwordHash}`);
  return mac.length === expected.length && crypto.timingSafeEqual(Buffer.from(mac), Buffer.from(expected));
}
