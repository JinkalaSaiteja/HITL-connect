const router = require('express').Router();
const { rateLimit } = require('express-rate-limit');
const config = require('../config');
const db = require('../db');
const sec = require('../security');
const mail = require('../mail');
const { v, fail, dateTime, parse } = require('../util');

const limiter = rateLimit({ windowMs: 15 * 60e3, limit: 30, standardHeaders: true, legacyHeaders: false, message: { error: 'Too many attempts. Try again in a few minutes' } });
const DUMMY_HASH = sec.bcrypt.hashSync('timing-equaliser', 12); // same work for unknown users

router.post('/login', limiter, async (req, res) => {
  const id = v.str(req.body.login, 'Email or employee code', 150).toLowerCase();
  const password = String(req.body.password || '').slice(0, 72);
  const u = await db.one("SELECT * FROM users WHERE (email=? OR emp_code=?) AND status='active'", [id, id]);
  if (u?.locked_until && parse(u.locked_until) > new Date()) fail('Account locked after repeated failures. Try again in 15 minutes', 423);
  const ok = await sec.bcrypt.compare(password, u ? u.password_hash : DUMMY_HASH);
  if (!u || !ok) {
    if (u) {
      const n = u.failed_logins + 1;
      await db.query('UPDATE users SET failed_logins=?, locked_until=? WHERE id=?', [n >= 5 ? 0 : n, n >= 5 ? dateTime(new Date(Date.now() + 15 * 60e3)) : null, u.id]);
      await sec.audit(req, 'LOGIN_FAILED', id, u.id);
    }
    fail('Incorrect login or password', 401);
  }
  await db.query('UPDATE users SET failed_logins=0, locked_until=NULL WHERE id=?', [u.id]);
  const csrf = await sec.createSession(res, u.id);
  await sec.audit(req, 'LOGIN', '', u.id);
  res.json({ csrf });
});

router.post('/forgot-password', limiter, async (req, res) => {
  const u = await db.one("SELECT id,name,email FROM users WHERE email=? AND status='active'", [v.email(req.body.email)]);
  if (u) {
    const token = sec.random();
    await db.query('DELETE FROM password_resets WHERE user_id=?', [u.id]);
    await db.query('INSERT INTO password_resets VALUES (?,?,?)', [sec.sha(token), u.id, dateTime(new Date(Date.now() + 30 * 60e3))]);
    // Token travels in the URL fragment so it never reaches server logs.
    mail.send(u.email, 'Reset your password', `<p>Hi ${mail.esc(u.name)},</p><p><a href="${mail.esc(config.appUrl)}/#/reset/${token}">Choose a new password</a>. The link works for 30 minutes.</p>`)
      .catch(console.error);
  }
  res.json({ message: 'If that email is registered, a reset link has been sent.' });
});

router.post('/reset-password', limiter, async (req, res) => {
  const password = v.password(req.body.password);
  const hash = sec.sha(String(req.body.token || ''));
  const row = await db.one('SELECT * FROM password_resets WHERE token_hash=? AND expires_at>?', [hash, dateTime()]);
  if (!row) fail('This reset link is invalid or has expired');
  await db.query('UPDATE users SET password_hash=?, must_change_password=0, failed_logins=0, locked_until=NULL WHERE id=?', [await sec.hashPassword(password), row.user_id]);
  await db.query('DELETE FROM password_resets WHERE user_id=?', [row.user_id]);
  await db.query('DELETE FROM sessions WHERE user_id=?', [row.user_id]);
  await sec.audit(req, 'PASSWORD_RESET', '', row.user_id);
  res.json({ message: 'Password changed. Please sign in.' });
});

router.post('/change-password', sec.requireAuth, limiter, async (req, res) => {
  if (!await sec.bcrypt.compare(String(req.body.current || ''), req.user.password_hash)) fail('Current password is wrong');
  const password = v.password(req.body.password);
  if (password === req.body.current) fail('Choose a password different from the current one');
  await db.query('UPDATE users SET password_hash=?, must_change_password=0 WHERE id=?', [await sec.hashPassword(password), req.user.id]);
  await db.query('DELETE FROM sessions WHERE user_id=? AND token_hash<>?', [req.user.id, req.sessionHash]);
  await sec.audit(req, 'PASSWORD_CHANGED');
  res.json({ message: 'Password updated' });
});

router.post('/logout', sec.requireAuth, async (req, res) => {
  await sec.destroySession(req, res);
  res.json({});
});

module.exports = router;
