// End-to-end tests on a throwaway database (hitl_connect_test). Uses DB_* from .env.
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { execFileSync } = require('child_process');
const path = require('path');

Object.assign(process.env, { DB_NAME: 'hitl_connect_test', SMTP_HOST: '', NODE_ENV: 'test', COOKIE_SECURE: 'false', FACE_KEY: 'ab'.repeat(32) });
const PW = { hr: 'Hr@Passw0rd!', ceo: 'Ceo@Passw0rd!' };
let app; let db; let server; let base; let mysql; let demoPassword;

const vec = (seed) => Array.from({ length: 128 }, (_, i) => Math.sin(seed * 97 + i * (seed + 1)) * 0.15);
const near = (seed) => vec(seed).map((x) => x + 0.002);

async function client(login, password) {
  let cookie = ''; let csrf = '';
  const call = async (p, body, method, extra = {}) => {
    const res = await fetch(base + p, { method: method || (body ? 'POST' : 'GET'), headers: { 'Content-Type': 'application/json', cookie, 'x-csrf-token': csrf, ...extra }, body: body && JSON.stringify(body) });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    const text = await res.text();
    let data; try { data = JSON.parse(text); } catch { data = text; }
    if (data.csrf) csrf = data.csrf;
    return { status: res.status, data, setCookie: set };
  };
  call.login = await call('/auth/login', { login, password });
  if (call.login.status === 200) await call('/me');
  return call;
}
const nonce = async (c) => (await c('/face/challenge')).data.nonce;
// First Monday of March in the current year, plus the Tuesday.
const mon = new Date(new Date().getFullYear(), 2, 1); while (mon.getDay() !== 1) mon.setDate(mon.getDate() + 1);
const iso = (n) => `${mon.getFullYear()}-03-${String(mon.getDate() + n).padStart(2, '0')}`;
const HERE = { lat: 17.4474, lng: 78.3762, accuracy: 10 };

before(async () => {
  require('../src/config');
  mysql = require('mysql2/promise');
  const config = require('../src/config');
  const { database, ...srv } = config.db;
  const c = await mysql.createConnection(srv);
  await c.query('DROP DATABASE IF EXISTS hitl_connect_test');
  await c.end();
  const env = { ...process.env, HR_EMAIL: 'hr@t.example', HR_PASSWORD: PW.hr, HR_NAME: 'HR', CEO_EMAIL: 'ceo@t.example', CEO_PASSWORD: PW.ceo, CEO_NAME: 'CEO' };
  const root = path.join(__dirname, '..');
  execFileSync('node', ['scripts/setup.js'], { cwd: root, env });
  demoPassword = execFileSync('node', ['scripts/seed-demo.js'], { cwd: root, env }).toString().match(/: (\S+)\s*$/)[1];
  app = require('../src/server');
  db = require('../src/db');
  server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}/api`;
});

after(async () => {
  server.close();
  await db.query('DROP DATABASE hitl_connect_test');
  await db.pool.end();
});

test('sign-in, temporary password, CSRF, roles and lockout', async () => {
  const emp = await client('EMP001', demoPassword);
  assert.equal(emp.login.status, 200);
  assert.match(emp.login.setCookie, /HttpOnly.*SameSite=Strict/i);
  assert.equal((await emp('/attendance/today')).status, 403, 'must change temporary password');
  assert.equal((await emp('/auth/change-password', { current: demoPassword, password: 'weak' })).status, 400);
  assert.equal((await emp('/auth/change-password', { current: demoPassword, password: 'Emp@Passw0rd1' })).status, 200);
  assert.equal((await emp('/attendance/today')).status, 200);
  assert.equal((await emp('/manage/employees')).status, 403);
  assert.equal((await emp('/tickets', { subject: 'a', body: 'b' }, 'POST', { 'x-csrf-token': 'wrong' })).status, 403);
  for (let i = 0; i < 5; i++) assert.equal((await client('EMP010', 'nope')).login.status, 401);
  assert.equal((await client('EMP010', demoPassword)).login.status, 423);
});

test('10 demo employees; HR registers more, CEO cannot', async () => {
  const hr = await client('hr@t.example', PW.hr);
  const ceo = await client('ceo@t.example', PW.ceo);
  assert.equal((await hr('/manage/employees')).data.length, 12);
  const body = { emp_code: 'EMP011', name: 'New Person', email: 'new@t.example', role: 'EMPLOYEE', date_of_joining: '2025-01-01', monthly_salary: 50000, office_id: 1, shift_id: 1 };
  assert.equal((await ceo('/manage/employees', body)).status, 403);
  const r = await hr('/manage/employees', body);
  assert.equal(r.status, 200);
  assert.ok(r.data.tempPassword.length >= 12);
  assert.equal((await hr('/manage/employees', body)).status, 409);
  const boss = await db.one("SELECT id FROM users WHERE role='CEO'");
  assert.equal((await hr(`/manage/employees/${boss.id}/reset-password`, {})).status, 403);
  assert.equal((await hr(`/manage/employees/${boss.id}/face`, null, 'DELETE')).status, 403);
  assert.equal((await hr('/manage/employees', { ...body, emp_code: 'X1', email: 'x@t.example', role: 'CEO' })).status, 409);
});

test('face registration and approval, geofence, face match, check in/out', async () => {
  const hr = await client('HR001', PW.hr);
  const emp = await client('EMP001', 'Emp@Passw0rd1');
  const punch = async (dir, extra) => emp(`/attendance/${dir}`, { nonce: await nonce(emp), descriptor: near(1), ...HERE, ...extra });

  assert.equal((await punch('check-in')).status, 409, 'no face yet');
  assert.equal((await emp('/face/enrol', { nonce: await nonce(emp), descriptor: vec(1), consent: true })).status, 200);
  assert.equal((await punch('check-in')).status, 409, 'face not approved yet');
  const [req] = (await hr('/manage/approvals')).data;
  assert.equal(req.type, 'FACE');
  assert.equal((await hr(`/manage/approvals/${req.id}`, { decision: 'APPROVED' })).status, 200);

  const stored = await db.one('SELECT template FROM face_profiles WHERE user_id=?', [req.user_id]);
  assert.notDeepEqual(stored.template.subarray(0, 16), Buffer.from(new Float32Array(vec(1)).buffer).subarray(0, 16), 'encrypted at rest');

  let r = await punch('check-in', { lat: 17.4490 }); // ~178 m north
  assert.equal(r.status, 403);
  assert.match(r.data.error, /Allowed within 100 m/);
  assert.equal((await punch('check-in', { accuracy: 900 })).status, 400);
  assert.equal((await punch('check-in', { descriptor: vec(5) })).status, 403, 'wrong face');
  assert.equal((await emp('/attendance/check-in', { nonce: 'stale', descriptor: near(1), ...HERE })).status, 400);
  r = await punch('check-in', { lat: 17.4481 }); // ~78 m
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.ok(r.data.record.check_in);
  assert.equal((await punch('check-in')).status, 409);
  assert.equal((await punch('check-out')).status, 200);
  assert.equal((await punch('check-out')).status, 409);
});

test('one face cannot be registered to two employees', async () => {
  const hr = await client('HR001', PW.hr);
  const two = await db.one("SELECT id FROM users WHERE emp_code='EMP002'");
  const r = await hr(`/manage/employees/${two.id}/face`, { nonce: await nonce(hr), descriptor: near(1), consent: true });
  assert.equal(r.status, 409);
});

test('leave, correction and expense approvals; no self-approval; two-level mode', async () => {
  const hr = await client('HR001', PW.hr);
  const ceo = await client('CEO001', PW.ceo);
  const emp = await client('EMP001', 'Emp@Passw0rd1');
  const newest = async (who) => (await who('/manage/approvals')).data[0];

  assert.equal((await emp('/requests', { type: 'LEAVE', leave_type_id: 1, from_date: iso(0), to_date: iso(1), reason: 'Family' })).status, 200);
  assert.equal((await emp('/requests', { type: 'LEAVE', leave_type_id: 1, from_date: iso(1), reason: 'Overlap' })).status, 409);
  let r = await newest(ceo);
  assert.equal((await ceo(`/manage/approvals/${r.id}`, { decision: 'APPROVED' })).status, 200);
  assert.equal((await emp('/leave/balances')).data[0].used, 2);

  assert.equal((await hr('/requests', { type: 'EXPENSE', from_date: '2026-01-05', amount: 500, category: 'Travel', reason: 'Taxi' })).status, 200);
  r = await newest(hr);
  assert.equal((await hr(`/manage/approvals/${r.id}`, { decision: 'APPROVED' })).status, 403, 'own request');
  assert.equal((await ceo(`/manage/approvals/${r.id}`, { decision: 'REJECTED', comment: 'No bill' })).status, 200);

  const s = (await hr('/manage/settings')).data;
  assert.equal((await hr('/manage/settings', { ...s, weekly_off: [0, 6], approval_mode: 'BOTH', daily_report_enabled: true }, 'PUT')).status, 200);
  const id = (await db.one("SELECT id FROM users WHERE emp_code='EMP001'")).id;
  await db.query("UPDATE users SET date_of_joining='2025-01-01' WHERE id=?", [id]);
  assert.equal((await emp('/requests', { type: 'REGULARIZATION', from_date: '2026-01-07', in_time: '09:30', out_time: '18:30', reason: 'Forgot' })).status, 200);
  r = await newest(hr);
  await hr(`/manage/approvals/${r.id}`, { decision: 'APPROVED' });
  assert.equal(await db.one("SELECT * FROM attendance WHERE user_id=? AND work_date='2026-01-07'", [id]), null, 'needs both');
  await ceo(`/manage/approvals/${r.id}`, { decision: 'APPROVED' });
  const row = await db.one("SELECT * FROM attendance WHERE user_id=? AND work_date='2026-01-07'", [id]);
  assert.equal(row.worked_minutes, 540);
});

test('reports, payslip, CSV and email log', async () => {
  const hr = await client('HR001', PW.hr);
  const emp = await client('EMP001', 'Emp@Passw0rd1');
  assert.equal((await hr('/manage/overview')).status, 200);
  const csv = await hr('/manage/reports/monthly.csv?month=2026-01');
  assert.match(csv.data, /EMP001/);
  const p = (await emp('/payslip?month=2026-01')).data;
  assert.ok(p.net >= 0 && p.net < p.gross);
  assert.match((await hr('/manage/reports/email', { kind: 'daily' })).data.message, /not set up/);
  assert.ok((await hr('/manage/email-log')).data.length > 0);
  assert.ok((await hr('/manage/audit')).data.some((a) => a.action === 'GEOFENCE_BLOCKED'));
  assert.equal((await emp('/auth/logout', {})).status, 200);
  assert.equal((await emp('/me')).status, 401);
});
