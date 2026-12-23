// HR (admin) and CEO (manager) functions. Both can view and approve; only HR changes master data.
const router = require('express').Router();
const db = require('../db');
const svc = require('../services');
const face = require('../face');
const mail = require('../mail');
const reports = require('../reports');
const config = require('../config');
const sec = require('../security');
const { v, fail, date, dateTime } = require('../util');

const { audit, requireRole } = sec;
const hr = requireRole('HR');
router.use(requireRole('HR', 'CEO'));
const id = (x) => Number(x) || 0;

router.get('/overview', async (req, res) => {
  const day = await svc.daySummary();
  const pending = await db.one("SELECT COUNT(*) AS n FROM requests WHERE status='PENDING'");
  const trend = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date(); d.setDate(d.getDate() - i);
    const s = await svc.daySummary(date(d));
    trend.push({ date: s.date, present: s.present, total: s.total });
  }
  res.json({ ...day, pending: pending.n, trend });
});

router.get('/approvals', async (req, res) => {
  const status = req.query.status === 'all' ? "r.status<>'PENDING'" : "r.status='PENDING'";
  res.json(await db.query(
    `SELECT r.*, u.name, u.emp_code, u.id=${id(req.user.id)} AS is_own, t.name AS leave_type,
       (SELECT COUNT(*) FROM approvals a WHERE a.request_id=r.id AND a.approver_id=${id(req.user.id)}) AS i_decided,
       (SELECT GROUP_CONCAT(CONCAT(x.role, ': ', a.decision) SEPARATOR '; ') FROM approvals a JOIN users x ON x.id=a.approver_id WHERE a.request_id=r.id) AS decisions
     FROM requests r JOIN users u ON u.id=r.user_id LEFT JOIN leave_types t ON t.id=r.leave_type_id
     WHERE ${status} ORDER BY r.id DESC LIMIT 200`));
});

async function applyApproval(q, r) {
  if (r.type === 'FACE') {
    await q("DELETE FROM face_profiles WHERE user_id=? AND status='approved'", [r.user_id]);
    await q("UPDATE face_profiles SET status='approved' WHERE user_id=?", [r.user_id]);
  }
  if (r.type === 'REGULARIZATION') {
    const [user] = await q('SELECT * FROM users WHERE id=?', [r.user_id]);
    const shift = await svc.shiftFor(user);
    const cin = `${r.from_date} ${r.in_time.slice(0, 5)}:00`;
    const cout = `${r.from_date} ${r.out_time.slice(0, 5)}:00`;
    const m = svc.metrics(shift, cin, cout);
    await q(
      `INSERT INTO attendance (user_id,work_date,check_in,check_out,late_minutes,worked_minutes,overtime_minutes,source)
       VALUES (?,?,?,?,?,?,?,'REGULARIZED')
       ON DUPLICATE KEY UPDATE check_in=VALUES(check_in), check_out=VALUES(check_out), late_minutes=VALUES(late_minutes),
         worked_minutes=VALUES(worked_minutes), overtime_minutes=VALUES(overtime_minutes), source='REGULARIZED'`,
      [r.user_id, r.from_date, cin, cout, m.late_minutes, m.worked_minutes, m.overtime_minutes]);
  }
}

router.post('/approvals/:id', async (req, res) => {
  const decision = ['APPROVED', 'REJECTED'].includes(req.body.decision) ? req.body.decision : fail('Choose approve or reject');
  const comment = v.str(req.body.comment, 'Comment', 300, false);
  const mode = (await svc.settings()).approval_mode;
  const result = await db.tx(async (q) => {
    const [r] = await q('SELECT * FROM requests WHERE id=? FOR UPDATE', [id(req.params.id)]);
    if (!r || r.status !== 'PENDING') fail('This request is no longer pending', 409);
    if (r.user_id === req.user.id) fail('You cannot approve your own request', 403);
    const dup = await q('SELECT id FROM approvals WHERE request_id=? AND approver_id=?', [r.id, req.user.id]);
    if (dup.length) fail('You have already decided this request', 409);
    await q('INSERT INTO approvals (request_id,approver_id,decision,comment) VALUES (?,?,?,?)', [r.id, req.user.id, decision, comment]);
    let final = decision;
    if (decision === 'APPROVED' && mode === 'BOTH') {
      const [owner] = await q('SELECT role FROM users WHERE id=?', [r.user_id]);
      const done = (await q("SELECT DISTINCT u.role FROM approvals a JOIN users u ON u.id=a.approver_id WHERE a.request_id=? AND a.decision='APPROVED'", [r.id])).map((x) => x.role);
      if (['HR', 'CEO'].some((role) => role !== owner.role && !done.includes(role))) final = 'PENDING';
    }
    if (final !== 'PENDING') {
      await q('UPDATE requests SET status=? WHERE id=?', [final, r.id]);
      if (final === 'APPROVED') await applyApproval(q, r);
      else if (r.type === 'FACE') await q("DELETE FROM face_profiles WHERE user_id=? AND status='pending'", [r.user_id]);
    }
    return { ...r, final };
  });
  const owner = await db.one('SELECT email,name FROM users WHERE id=?', [result.user_id]);
  const label = result.type.replace('_', ' ').toLowerCase();
  const text = result.final === 'PENDING'
    ? `Your ${label} request was approved by ${req.user.role} and awaits the second approval`
    : `Your ${label} request was ${result.final.toLowerCase()} by ${req.user.role}`;
  await svc.notify(result.user_id, text);
  mail.send(owner.email, text, `<p>Hi ${mail.esc(owner.name)}, ${mail.esc(text)}.</p>${comment ? `<p>Comment: ${mail.esc(comment)}</p>` : ''}`).catch(console.error);
  await audit(req, `REQUEST_${decision}`, `#${result.id} ${result.type}`);
  res.json({ message: result.final === 'PENDING' ? 'Recorded. Waiting for the second approver' : `Request ${result.final.toLowerCase()}` });
});

// ---------- Employees ----------
router.get('/employees', async (req, res) => res.json(await db.query(
  `SELECT u.id,u.emp_code,u.name,u.email,u.phone,u.role,u.designation,u.department_id,u.shift_id,u.office_id,u.date_of_joining,u.monthly_salary,u.status,
     d.name AS department, EXISTS(SELECT 1 FROM face_profiles f WHERE f.user_id=u.id AND f.status='approved') AS has_face
   FROM users u LEFT JOIN departments d ON d.id=u.department_id ORDER BY u.emp_code`)));

router.get('/lookups', async (req, res) => res.json({
  departments: await db.query('SELECT * FROM departments ORDER BY name'),
  shifts: await db.query('SELECT * FROM shifts ORDER BY name'),
  offices: await db.query('SELECT * FROM offices ORDER BY name'),
  leaveTypes: await db.query('SELECT * FROM leave_types ORDER BY id'),
}));

function employeeFields(b) {
  return {
    emp_code: v.str(b.emp_code, 'Employee code', 20).toUpperCase(),
    name: v.str(b.name, 'Name', 100),
    email: v.email(b.email),
    phone: v.str(b.phone, 'Phone', 20, false),
    role: ['HR', 'CEO', 'EMPLOYEE'].includes(b.role) ? b.role : fail('Choose a role'),
    designation: v.str(b.designation, 'Designation', 80, false),
    department_id: b.department_id ? id(b.department_id) : null,
    shift_id: b.shift_id ? id(b.shift_id) : null,
    office_id: b.office_id ? id(b.office_id) : null,
    date_of_joining: v.date(b.date_of_joining, 'Joining date'),
    monthly_salary: v.num(b.monthly_salary || 0, 'Salary', 0, 100000000),
  };
}

// Separation of duties: there is one CEO and HR cannot take over that account,
// otherwise HR could approve its own requests.
async function assertNotCeo(target) {
  if (await db.one("SELECT id FROM users WHERE id=? AND role='CEO'", [target])) fail("The CEO's sign-in and face can only be changed by the CEO", 403);
}
async function assertRoleFree(role, exceptId = 0) {
  if (role !== 'EMPLOYEE' && await db.one('SELECT id FROM users WHERE role=? AND id<>?', [role, exceptId])) fail(`There is already a ${role} account. Only one is allowed`, 409);
}

router.post('/employees', hr, async (req, res) => {
  const f = employeeFields(req.body);
  await assertRoleFree(f.role);
  const password = sec.tempPassword();
  const keys = Object.keys(f);
  const r = await db.query(`INSERT INTO users (${keys.join(',')},password_hash) VALUES (${keys.map(() => '?').join(',')},?)`, [...Object.values(f), await sec.hashPassword(password)]);
  const status = await mail.send(f.email, 'Welcome to HITL Connect',
    `<p>Hi ${mail.esc(f.name)}, your account is ready.</p><p>Login: <b>${mail.esc(f.email)}</b><br>Temporary password: <b>${mail.esc(password)}</b></p><p><a href="${mail.esc(config.appUrl)}">Sign in</a> and change it.</p>`);
  await audit(req, 'EMPLOYEE_CREATED', f.emp_code);
  res.json({ id: r.insertId, tempPassword: password, emailed: status === 'SENT' });
});

router.put('/employees/:id', hr, async (req, res) => {
  const target = id(req.params.id);
  const f = employeeFields(req.body);
  f.status = req.body.status === 'inactive' ? 'inactive' : 'active';
  if (target === req.user.id && (f.role !== 'HR' || f.status !== 'active')) fail('You cannot remove your own HR access');
  const current = await db.one('SELECT role,email FROM users WHERE id=?', [target]) || fail('Employee not found', 404);
  if (current.role === 'CEO') Object.assign(f, { role: 'CEO', email: current.email, status: 'active' });
  else await assertRoleFree(f.role, target);
  if (current.role !== 'CEO' && f.role === 'CEO') fail('The CEO account is created during setup', 403);
  const keys = Object.keys(f);
  const r = await db.query(`UPDATE users SET ${keys.map((k) => `${k}=?`).join(',')} WHERE id=?`, [...Object.values(f), target]);
  if (!r.affectedRows) fail('Employee not found', 404);
  if (f.status === 'inactive') await db.query('DELETE FROM sessions WHERE user_id=?', [target]);
  await audit(req, 'EMPLOYEE_UPDATED', f.emp_code);
  res.json({ message: 'Employee saved' });
});

router.post('/employees/:id/reset-password', hr, async (req, res) => {
  const u = await db.one('SELECT id,emp_code FROM users WHERE id=?', [id(req.params.id)]) || fail('Employee not found', 404);
  await assertNotCeo(u.id);
  const password = sec.tempPassword();
  await db.query('UPDATE users SET password_hash=?, must_change_password=1, failed_logins=0, locked_until=NULL WHERE id=?', [await sec.hashPassword(password), u.id]);
  await db.query('DELETE FROM sessions WHERE user_id=?', [u.id]);
  await audit(req, 'PASSWORD_RESET_BY_HR', u.emp_code);
  res.json({ tempPassword: password });
});

router.post('/employees/:id/face', hr, async (req, res) => {
  const u = await db.one('SELECT id,emp_code FROM users WHERE id=?', [id(req.params.id)]) || fail('Employee not found', 404);
  // HR may not silently replace their own template; it goes through CEO approval instead.
  if (u.id === req.user.id) fail('Register your own face from My Profile', 403);
  await assertNotCeo(u.id);
  face.useChallenge(req.user.id, req.body.nonce);
  const scan = face.descriptor(req.body.descriptor);
  if (req.body.consent !== true) fail('Confirm the employee has given consent');
  await face.assertUnique(u.id, scan, Number((await svc.settings()).face_threshold));
  await db.tx(async (q) => {
    await q('DELETE FROM face_profiles WHERE user_id=?', [u.id]);
    await q("INSERT INTO face_profiles (user_id,status,template) VALUES (?,'approved',?)", [u.id, face.pack(scan)]);
    await q("UPDATE requests SET status='CANCELLED' WHERE user_id=? AND type='FACE' AND status='PENDING'", [u.id]);
  });
  await audit(req, 'FACE_REGISTERED', u.emp_code);
  res.json({ message: 'Face registered' });
});

router.delete('/employees/:id/face', hr, async (req, res) => {
  await assertNotCeo(id(req.params.id));
  await db.query('DELETE FROM face_profiles WHERE user_id=?', [id(req.params.id)]);
  await audit(req, 'FACE_DELETED', req.params.id);
  res.json({ message: 'Face data deleted' });
});

// ---------- Reports ----------
const monthParam = (m) => (/^\d{4}-(0[1-9]|1[0-2])$/.test(m || '') ? m : date().slice(0, 7));
const dayParam = (d) => (d ? v.date(d, 'Date') : date());

router.get('/reports/daily', async (req, res) => res.json(await svc.daySummary(dayParam(req.query.date))));
router.get('/reports/monthly', async (req, res) => res.json(await reports.monthlyRows(monthParam(req.query.month))));
router.get('/reports/monthly.csv', async (req, res) => {
  const month = monthParam(req.query.month);
  const { head, rows } = await reports.monthlyRows(month);
  await audit(req, 'REPORT_DOWNLOADED', month);
  res.attachment(`attendance-${month}.csv`).type('text/csv').send(`\ufeff${reports.csv(head, rows)}`);
});
router.post('/reports/email', async (req, res) => {
  const status = req.body.kind === 'monthly' ? await reports.sendMonthly(monthParam(req.body.month)) : await reports.sendDaily(dayParam(req.body.date));
  await audit(req, 'REPORT_EMAILED', req.body.kind);
  res.json({ message: status === 'SENT' ? 'Report emailed to HR and CEO' : status === 'NOT_CONFIGURED' ? 'Email is not set up yet. Add SMTP details to .env' : 'Email failed. See the email log' });
});

// ---------- Company setup (HR) ----------
router.get('/settings', async (req, res) => res.json({ ...await svc.settings(), mailConfigured: mail.configured }));

router.put('/settings', hr, async (req, res) => {
  const b = req.body;
  const out = {
    approval_mode: b.approval_mode === 'BOTH' ? 'BOTH' : 'ANY',
    weekly_off: (Array.isArray(b.weekly_off) ? b.weekly_off : []).map(Number).filter((n) => n >= 0 && n <= 6).join(',') || '0',
    max_gps_accuracy_m: String(v.num(b.max_gps_accuracy_m, 'GPS accuracy limit', 10, 500)),
    face_threshold: String(v.num(b.face_threshold, 'Face match strictness', 0.3, 0.6)),
    report_extra_emails: (v.str(b.report_extra_emails, 'Extra emails', 500, false) || '').split(',').filter((e) => e.trim()).map((e) => v.email(e)).join(','),
    daily_report_enabled: b.daily_report_enabled ? '1' : '0',
  };
  for (const [k, val] of Object.entries(out)) await db.query('REPLACE INTO settings (k,v) VALUES (?,?)', [k, val]);
  await audit(req, 'SETTINGS_UPDATED');
  res.json({ message: 'Settings saved' });
});

const MASTER = {
  offices: (b) => ({ name: v.str(b.name, 'Name', 80), lat: v.num(b.lat, 'Latitude', -90, 90), lng: v.num(b.lng, 'Longitude', -180, 180), radius_m: v.num(b.radius_m || 100, 'Radius (m)', 20, 1000) }),
  shifts: (b) => ({ name: v.str(b.name, 'Name', 60), start_time: v.time(b.start_time, 'Start'), end_time: v.time(b.end_time, 'End'),
    grace_minutes: v.num(b.grace_minutes, 'Grace minutes', 0, 120), full_day_minutes: v.num(b.full_day_minutes, 'Full day minutes', 60, 960), half_day_minutes: v.num(b.half_day_minutes, 'Half day minutes', 30, 600) }),
  departments: (b) => ({ name: v.str(b.name, 'Name', 80) }),
  leave_types: (b) => ({ code: v.str(b.code, 'Code', 10).toUpperCase(), name: v.str(b.name, 'Name', 60), annual_quota: v.num(b.annual_quota, 'Days per year', 0, 365), paid: b.paid ? 1 : 0 }),
};

router.post('/master/:table', hr, async (req, res) => {
  const table = Object.hasOwn(MASTER, req.params.table) ? req.params.table : fail('Not found', 404);
  const f = MASTER[table](req.body);
  const keys = Object.keys(f);
  if (req.body.id) await db.query(`UPDATE ${table} SET ${keys.map((k) => `${k}=?`).join(',')} WHERE id=?`, [...Object.values(f), id(req.body.id)]);
  else await db.query(`INSERT INTO ${table} (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`, Object.values(f));
  await audit(req, 'MASTER_SAVED', `${table} ${f.name}`);
  res.json({ message: 'Saved' });
});

router.delete('/master/:table/:id', hr, async (req, res) => {
  const table = Object.hasOwn(MASTER, req.params.table) ? req.params.table : fail('Not found', 404);
  await db.query(`DELETE FROM ${table} WHERE id=?`, [id(req.params.id)]);
  await audit(req, 'MASTER_DELETED', `${table} ${req.params.id}`);
  res.json({ message: 'Deleted' });
});

router.post('/holidays', hr, async (req, res) => {
  await db.query('REPLACE INTO holidays VALUES (?,?)', [v.date(req.body.holiday_date, 'Date'), v.str(req.body.name, 'Name', 100)]);
  res.json({ message: 'Holiday saved' });
});
router.delete('/holidays/:date', hr, async (req, res) => {
  await db.query('DELETE FROM holidays WHERE holiday_date=?', [v.date(req.params.date, 'Date')]);
  res.json({ message: 'Holiday removed' });
});

router.post('/announcements', async (req, res) => {
  const title = v.str(req.body.title, 'Title', 150);
  const body = v.str(req.body.body, 'Message', 2000);
  await db.query('INSERT INTO announcements (title,body,author_id) VALUES (?,?,?)', [title, body, req.user.id]);
  const users = await db.query("SELECT id,email FROM users WHERE status='active' AND id<>?", [req.user.id]);
  for (const u of users) await svc.notify(u.id, `Announcement: ${title}`);
  if (req.body.email) for (const u of users) mail.send(u.email, title, `<p style="white-space:pre-wrap">${mail.esc(body)}</p>`).catch(console.error);
  res.json({ message: 'Announcement published' });
});
router.delete('/announcements/:id', async (req, res) => {
  await db.query('DELETE FROM announcements WHERE id=?', [id(req.params.id)]);
  res.json({ message: 'Deleted' });
});

router.get('/tickets', async (req, res) => res.json(await db.query(
  "SELECT t.*, u.name, u.emp_code FROM tickets t JOIN users u ON u.id=t.user_id ORDER BY t.status='CLOSED', t.id DESC LIMIT 200")));
router.post('/tickets/:id', hr, async (req, res) => {
  const t = await db.one('SELECT * FROM tickets WHERE id=?', [id(req.params.id)]) || fail('Ticket not found', 404);
  await db.query("UPDATE tickets SET reply=?, status='CLOSED' WHERE id=?", [v.str(req.body.reply, 'Reply', 2000), t.id]);
  await svc.notify(t.user_id, `HR replied to your ticket: ${t.subject}`);
  res.json({ message: 'Reply sent' });
});

router.get('/audit', async (req, res) => res.json(await db.query(
  'SELECT a.created_at,a.action,a.detail,a.ip,u.name FROM audit_log a LEFT JOIN users u ON u.id=a.user_id ORDER BY a.id DESC LIMIT 300')));
router.get('/email-log', async (req, res) => res.json(await db.query('SELECT recipient,subject,status,error,created_at FROM email_log ORDER BY id DESC LIMIT 200')));

module.exports = router;
