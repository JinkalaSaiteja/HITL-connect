// Everything a signed-in person can do for themselves.
const router = require('express').Router();
const db = require('../db');
const svc = require('../services');
const face = require('../face');
const mail = require('../mail');
const { audit } = require('../security');
const { v, fail, date, dateTime, days } = require('../util');

const monthParam = (m) => (/^\d{4}-(0[1-9]|1[0-2])$/.test(m || '') ? m : date().slice(0, 7));

router.get('/me', async (req, res) => {
  const u = req.user;
  const extra = await db.one(
    `SELECT d.name AS department, s.name AS shift, s.start_time, s.end_time, o.name AS office
     FROM users u LEFT JOIN departments d ON d.id=u.department_id LEFT JOIN shifts s ON s.id=u.shift_id LEFT JOIN offices o ON o.id=u.office_id WHERE u.id=?`, [u.id]);
  const faces = await db.query('SELECT status FROM face_profiles WHERE user_id=?', [u.id]);
  const unread = await db.one('SELECT COUNT(*) AS n FROM notifications WHERE user_id=? AND is_read=0', [u.id]);
  res.json({ csrf: u.csrf, id: u.id, emp_code: u.emp_code, name: u.name, email: u.email, phone: u.phone, role: u.role,
    designation: u.designation, date_of_joining: u.date_of_joining, must_change_password: !!u.must_change_password, ...extra,
    face: faces.some((f) => f.status === 'approved') ? 'approved' : faces.length ? 'pending' : 'none', unread: unread.n });
});

async function todayState(user) {
  const today = date();
  const record = await db.one('SELECT check_in,check_out,mode,late_minutes,worked_minutes FROM attendance WHERE user_id=? AND work_date=?', [user.id, today]);
  const remote = await db.one("SELECT type FROM requests WHERE user_id=? AND type IN ('WFH','ON_DUTY') AND status='APPROVED' AND ? BETWEEN from_date AND to_date LIMIT 1", [user.id, today]);
  const office = user.office_id && await db.one('SELECT name,lat,lng,radius_m FROM offices WHERE id=?', [user.office_id]);
  const s = await svc.settings();
  return { now: dateTime(), date: today, record, remote: remote?.type || null, office: office || null, maxAccuracy: Number(s.max_gps_accuracy_m) };
}

router.get('/attendance/today', async (req, res) => res.json(await todayState(req.user)));

router.get('/face/challenge', (req, res) => res.json({ nonce: face.newChallenge(req.user.id) }));

async function punch(req, direction) {
  face.useChallenge(req.user.id, req.body.nonce);
  const s = await svc.settings();
  const state = await todayState(req.user);
  if (direction === 'in' && state.record) fail('You have already checked in today', 409);
  if (direction === 'out' && !state.record) fail('Check in first', 409);
  if (direction === 'out' && state.record.check_out) fail('You have already checked out today', 409);

  const faceDistance = await face.verify(req.user.id, req.body.descriptor, Number(s.face_threshold));

  let lat = null; let lng = null; let dist = null;
  const hasPosition = req.body.lat !== undefined && req.body.lat !== null;
  if (hasPosition) {
    lat = v.num(req.body.lat, 'Latitude', -90, 90);
    lng = v.num(req.body.lng, 'Longitude', -180, 180);
    if (state.office) dist = svc.distanceM(lat, lng, state.office.lat, state.office.lng);
  }
  if (!state.remote) {
    if (!state.office) fail('No office location is assigned to you. Contact HR', 409);
    if (!hasPosition) fail('Turn on location to continue');
    const accuracy = v.num(req.body.accuracy, 'GPS accuracy', 0, 100000);
    if (accuracy > state.maxAccuracy) fail(`GPS signal is weak (±${Math.round(accuracy)} m). Move near a window and retry`);
    if (dist > state.office.radius_m) {
      await audit(req, 'GEOFENCE_BLOCKED', `${dist} m from ${state.office.name}`);
      fail(`You are ${dist} m from ${state.office.name}. Allowed within ${state.office.radius_m} m`, 403);
    }
  }

  const shift = await svc.shiftFor(req.user);
  const now = dateTime();
  if (direction === 'in') {
    const m = svc.metrics(shift, now, null);
    await db.query(
      `INSERT INTO attendance (user_id,work_date,check_in,mode,in_lat,in_lng,in_distance_m,in_face_distance,late_minutes) VALUES (?,?,?,?,?,?,?,?,?)`,
      [req.user.id, state.date, now, state.remote || 'OFFICE', lat, lng, dist, faceDistance, m.late_minutes]);
  } else {
    const m = svc.metrics(shift, state.record.check_in, now);
    await db.query(
      `UPDATE attendance SET check_out=?, out_lat=?, out_lng=?, out_distance_m=?, out_face_distance=?, worked_minutes=?, overtime_minutes=?
       WHERE user_id=? AND work_date=? AND check_out IS NULL`,
      [now, lat, lng, dist, faceDistance, m.worked_minutes, m.overtime_minutes, req.user.id, state.date]);
  }
  await audit(req, direction === 'in' ? 'CHECK_IN' : 'CHECK_OUT', `${state.remote || 'OFFICE'} ${dist ?? '-'} m`);
  return todayState(req.user);
}

router.post('/attendance/check-in', async (req, res) => res.json(await punch(req, 'in')));
router.post('/attendance/check-out', async (req, res) => res.json(await punch(req, 'out')));
router.get('/attendance/history', async (req, res) => res.json(await svc.monthSheet(req.user, monthParam(req.query.month))));
router.get('/payslip', async (req, res) => res.json(await svc.payslip(req.user, monthParam(req.query.month))));

// Self-service face registration; HR or CEO must approve it.
router.post('/face/enrol', async (req, res) => {
  face.useChallenge(req.user.id, req.body.nonce);
  const scan = face.descriptor(req.body.descriptor);
  if (req.body.consent !== true) fail('Consent is required to store your face template');
  const s = await svc.settings();
  await face.assertUnique(req.user.id, scan, Number(s.face_threshold));
  await db.tx(async (q) => {
    await q("REPLACE INTO face_profiles (user_id,status,template) VALUES (?,'pending',?)", [req.user.id, face.pack(scan)]);
    await q("UPDATE requests SET status='CANCELLED' WHERE user_id=? AND type='FACE' AND status='PENDING'", [req.user.id]);
    await q("INSERT INTO requests (user_id,type,reason) VALUES (?,'FACE','Face registration')", [req.user.id]);
  });
  await alertApprovers(req.user, 'face registration');
  await audit(req, 'FACE_ENROL_REQUEST');
  res.json({ message: 'Face sent for approval' });
});

async function alertApprovers(user, what) {
  for (const a of await svc.approvers()) {
    if (a.id === user.id) continue;
    await svc.notify(a.id, `${user.name} submitted a ${what}`);
    mail.send(a.email, `Approval needed: ${what} from ${user.name}`, `<p>Hi ${mail.esc(a.name)}, ${mail.esc(user.name)} (${mail.esc(user.emp_code)}) is waiting for your approval in HITL Connect.</p>`).catch(console.error);
  }
}

router.get('/requests/mine', async (req, res) => {
  res.json(await db.query(
    `SELECT r.id,r.type,r.from_date,r.to_date,r.days,r.in_time,r.out_time,r.amount,r.category,r.reason,r.status,r.created_at,t.name AS leave_type,
      (SELECT GROUP_CONCAT(CONCAT(u.role, ': ', a.decision, IF(a.comment IS NULL,'',CONCAT(' - ',a.comment))) SEPARATOR '; ')
         FROM approvals a JOIN users u ON u.id=a.approver_id WHERE a.request_id=r.id) AS decisions
     FROM requests r LEFT JOIN leave_types t ON t.id=r.leave_type_id WHERE r.user_id=? ORDER BY r.id DESC LIMIT 100`, [req.user.id]));
});

router.get('/leave/balances', async (req, res) => res.json(await svc.leaveBalances(req.user.id)));

router.post('/requests', async (req, res) => {
  const b = req.body;
  const type = ['LEAVE', 'WFH', 'ON_DUTY', 'REGULARIZATION', 'EXPENSE'].includes(b.type) ? b.type : fail('Unknown request type');
  const reason = v.str(b.reason, 'Reason', 500);
  const from = v.date(b.from_date, 'Date');
  let to = from; let count = null; let leaveType = null; let inTime = null; let outTime = null; let amount = null; let category = null;

  if (['LEAVE', 'WFH', 'ON_DUTY'].includes(type)) {
    to = v.date(b.to_date || from, 'To date');
    if (to < from) fail('To date is before from date');
    if ((new Date(to) - new Date(from)) / 864e5 > 60) fail('A request can cover at most 60 days');
    const cal = await svc.calendar(from, to);
    count = [...days(from, to)].filter(cal.working).length;
    if (!count) fail('Those dates are all holidays or weekly offs');
  }
  if (type === 'LEAVE') {
    if (from.slice(0, 4) !== to.slice(0, 4)) fail('Apply separately for each calendar year');
    leaveType = v.num(b.leave_type_id, 'Leave type', 1, 1e9);
    if (b.half_day) {
      if (from !== to) fail('A half day must be a single date');
      count = 0.5;
    }
    const bal = (await svc.leaveBalances(req.user.id, Number(from.slice(0, 4)))).find((x) => x.id === leaveType) || fail('Unknown leave type');
    if (bal.paid && count > bal.annual_quota - bal.used - bal.pending) fail(`Not enough ${bal.name} balance`);
  }
  if (type === 'REGULARIZATION') {
    if (from > date()) fail('You can only correct today or a past date');
    inTime = v.time(b.in_time, 'Check-in time');
    outTime = v.time(b.out_time, 'Check-out time');
    if (outTime <= inTime) fail('Check-out must be after check-in');
    if (from === date() && `${from} ${outTime}:00` > dateTime()) fail('Check-out time is in the future');
  }
  if (type === 'EXPENSE') {
    if (from > date()) fail('Expense date cannot be in the future');
    amount = v.num(b.amount, 'Amount', 1, 1000000);
    category = v.str(b.category, 'Category', 60);
  }
  await db.tx(async (q) => {
    await q('SELECT id FROM users WHERE id=? FOR UPDATE', [req.user.id]); // serialise per user
    if (type !== 'EXPENSE') {
      const clash = await q(
        `SELECT id FROM requests WHERE user_id=? AND type ${type === 'REGULARIZATION' ? "='REGULARIZATION'" : "IN ('LEAVE','WFH','ON_DUTY')"}
         AND status IN ('PENDING','APPROVED') AND from_date<=? AND to_date>=?`, [req.user.id, to, from]);
      if (clash.length) fail('You already have a request for those dates', 409);
    }
    await q(`INSERT INTO requests (user_id,type,leave_type_id,from_date,to_date,days,in_time,out_time,amount,category,reason) VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      [req.user.id, type, leaveType, from, to, count, inTime, outTime, amount, category, reason]);
  });
  await alertApprovers(req.user, `${type.replace('_', ' ').toLowerCase()} request`);
  await audit(req, 'REQUEST_CREATED', `${type} ${from}`);
  res.json({ message: 'Request sent for approval' });
});

router.post('/requests/:id/cancel', async (req, res) => {
  const r = await db.query("UPDATE requests SET status='CANCELLED' WHERE id=? AND user_id=? AND status='PENDING' AND type<>'FACE'", [Number(req.params.id) || 0, req.user.id]);
  if (!r.affectedRows) fail('Only pending requests can be cancelled', 409);
  await audit(req, 'REQUEST_CANCELLED', req.params.id);
  res.json({ message: 'Request cancelled' });
});

router.get('/holidays', async (req, res) => res.json(await db.query('SELECT * FROM holidays ORDER BY holiday_date')));
router.get('/announcements', async (req, res) => res.json(await db.query('SELECT a.id,a.title,a.body,a.created_at,u.name AS author FROM announcements a JOIN users u ON u.id=a.author_id ORDER BY a.id DESC LIMIT 50')));
router.get('/directory', async (req, res) => res.json(await db.query(
  "SELECT u.emp_code,u.name,u.email,u.phone,u.designation,u.role,d.name AS department FROM users u LEFT JOIN departments d ON d.id=u.department_id WHERE u.status='active' ORDER BY u.name")));

router.get('/notifications', async (req, res) => {
  const rows = await db.query('SELECT message,is_read,created_at FROM notifications WHERE user_id=? ORDER BY id DESC LIMIT 50', [req.user.id]);
  await db.query('UPDATE notifications SET is_read=1 WHERE user_id=?', [req.user.id]);
  res.json(rows);
});

router.get('/tickets/mine', async (req, res) => res.json(await db.query('SELECT id,subject,body,reply,status,created_at FROM tickets WHERE user_id=? ORDER BY id DESC', [req.user.id])));
router.post('/tickets', async (req, res) => {
  await db.query('INSERT INTO tickets (user_id,subject,body) VALUES (?,?,?)', [req.user.id, v.str(req.body.subject, 'Subject', 150), v.str(req.body.body, 'Details', 2000)]);
  for (const a of await svc.approvers()) if (a.role === 'HR') await svc.notify(a.id, `New helpdesk ticket from ${req.user.name}`);
  res.json({ message: 'Ticket raised' });
});

module.exports = router;
