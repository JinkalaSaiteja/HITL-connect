const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const config = require('./config');
const db = require('./db');
const { dateTime, parse, fail } = require('./util');

const IDLE_MS = 30 * 60e3;
const MAX_MS = 12 * 3600e3;
const COOKIE = 'hitl_sid';

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const random = (bytes = 32) => crypto.randomBytes(bytes).toString('hex');
const hashPassword = (p) => bcrypt.hash(p, 12);
const tempPassword = () => `Hc@${crypto.randomBytes(6).toString('base64url')}7a`;

function encrypt(buf) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', config.faceKey, iv);
  const data = Buffer.concat([c.update(buf), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), data]);
}
function decrypt(blob) {
  const d = crypto.createDecipheriv('aes-256-gcm', config.faceKey, blob.subarray(0, 12));
  d.setAuthTag(blob.subarray(12, 28));
  return Buffer.concat([d.update(blob.subarray(28)), d.final()]);
}

async function createSession(res, userId) {
  const token = random();
  const csrf = random(24);
  const now = dateTime();
  await db.query('INSERT INTO sessions (token_hash,user_id,csrf,created_at,last_seen) VALUES (?,?,?,?,?)', [sha(token), userId, csrf, now, now]);
  res.cookie(COOKIE, token, { httpOnly: true, sameSite: 'strict', secure: config.secureCookie, maxAge: MAX_MS, path: '/' });
  return csrf;
}

async function destroySession(req, res) {
  if (req.sessionHash) await db.query('DELETE FROM sessions WHERE token_hash=?', [req.sessionHash]);
  res.clearCookie(COOKIE, { path: '/' });
}

// Loads the user for the session cookie; enforces idle/absolute expiry and CSRF.
async function requireAuth(req, res, next) {
  const token = req.cookies[COOKIE];
  if (!token) fail('Please sign in', 401);
  const hash = sha(token);
  const row = await db.one(
    `SELECT s.csrf, s.created_at AS s_created, s.last_seen, u.* FROM sessions s JOIN users u ON u.id=s.user_id
     WHERE s.token_hash=? AND u.status='active'`, [hash]);
  const now = Date.now();
  if (!row || now - parse(row.last_seen) > IDLE_MS || now - parse(row.s_created) > MAX_MS) {
    if (row) await db.query('DELETE FROM sessions WHERE token_hash=?', [hash]);
    fail('Your session expired. Please sign in again', 401);
  }
  if (req.method !== 'GET' && req.get('x-csrf-token') !== row.csrf) fail('Security check failed. Reload the page', 403);
  if (now - parse(row.last_seen) > 60e3) await db.query('UPDATE sessions SET last_seen=? WHERE token_hash=?', [dateTime(), hash]);
  req.user = row;
  req.sessionHash = hash;
  // A temporary password only allows changing it.
  if (row.must_change_password && !/^\/api\/(me|auth\/(change-password|logout))\/?(\?|$)/.test(req.originalUrl)) {
    fail('Change your temporary password first', 403);
  }
  next();
}

const requireRole = (...roles) => (req, res, next) => {
  if (!roles.includes(req.user.role)) fail('You do not have access to this', 403);
  next();
};

const audit = (req, action, detail = '', userId = req.user?.id) =>
  db.query('INSERT INTO audit_log (user_id,action,detail,ip) VALUES (?,?,?,?)', [userId ?? null, action, String(detail).slice(0, 500), req.ip ?? null]);

module.exports = { sha, random, hashPassword, tempPassword, bcrypt, encrypt, decrypt, createSession, destroySession, requireAuth, requireRole, audit };
