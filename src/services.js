// Business rules shared by the routes and the scheduled reports.
const db = require('./db');
const { date, days, parse, dateTime } = require('./util');

const DEFAULTS = {
  approval_mode: 'ANY',        // ANY = HR or CEO, BOTH = HR and CEO
  weekly_off: '0,6',           // 0 = Sunday ... 6 = Saturday
  max_gps_accuracy_m: '100',
  face_threshold: '0.5',
  report_extra_emails: '',
  daily_report_enabled: '1',
};

async function settings() {
  const rows = await db.query('SELECT k,v FROM settings');
  return { ...DEFAULTS, ...Object.fromEntries(rows.map((r) => [r.k, r.v])) };
}

function distanceM(lat1, lng1, lat2, lng2) {
  const rad = Math.PI / 180;
  const a = Math.sin((lat2 - lat1) * rad / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin((lng2 - lng1) * rad / 2) ** 2;
  return Math.round(2 * 6371000 * Math.asin(Math.sqrt(a)));
}

async function calendar(from, to) {
  const s = await settings();
  const off = s.weekly_off.split(',').filter(Boolean).map(Number);
  const hol = new Map((await db.query('SELECT * FROM holidays WHERE holiday_date BETWEEN ? AND ?', [from, to])).map((h) => [h.holiday_date, h.name]));
  return {
    holiday: (d) => hol.get(d),
    weeklyOff: (d) => off.includes(parse(d).getDay()),
    working: (d) => !off.includes(parse(d).getDay()) && !hol.has(d),
  };
}

function metrics(shift, checkIn, checkOut) {
  const at = (t) => parse(`${checkIn.slice(0, 10)} ${t}`);
  const start = at(shift.start_time);
  const late = Math.floor((parse(checkIn) - start) / 60e3);
  const worked = checkOut ? Math.max(0, Math.floor((parse(checkOut) - parse(checkIn)) / 60e3)) : 0;
  return {
    late_minutes: late > shift.grace_minutes ? late : 0,
    worked_minutes: worked,
    overtime_minutes: Math.max(0, worked - shift.full_day_minutes),
  };
}

const DEFAULT_SHIFT = { start_time: '09:30', end_time: '18:30', grace_minutes: 15, full_day_minutes: 480, half_day_minutes: 240 };
const shiftFor = async (user) => (user.shift_id && await db.one('SELECT * FROM shifts WHERE id=?', [user.shift_id])) || DEFAULT_SHIFT;

// One row per day with a single status; used by history, reports and payslips.
async function monthSheet(user, month) {
  const from = `${month}-01`;
  const last = parse(from); last.setMonth(last.getMonth() + 1); last.setDate(0);
  const to = date(last);
  const cal = await calendar(from, to);
  const shift = await shiftFor(user);
  const att = new Map((await db.query('SELECT * FROM attendance WHERE user_id=? AND work_date BETWEEN ? AND ?', [user.id, from, to])).map((a) => [a.work_date, a]));
  const leaves = await db.query(
    `SELECT r.from_date, r.to_date, r.days, t.code, t.paid FROM requests r JOIN leave_types t ON t.id=r.leave_type_id
     WHERE r.user_id=? AND r.type='LEAVE' AND r.status='APPROVED' AND r.from_date<=? AND r.to_date>=?`, [user.id, to, from]);

  const today = date();
  const rows = [];
  const sum = { present: 0, half: 0, absent: 0, paidLeave: 0, unpaidLeave: 0, lateDays: 0, workedMinutes: 0, overtimeMinutes: 0, workingDays: 0, notEmployed: 0 };
  for (const d of days(from, to)) {
    const a = att.get(d);
    const lv = leaves.find((l) => l.from_date <= d && l.to_date >= d && cal.working(d));
    const working = cal.working(d);
    if (working) sum.workingDays++;
    let status;
    if (d < user.date_of_joining) { status = 'Not joined'; if (working) sum.notEmployed++; }
    else if (a) {
      sum.workedMinutes += a.worked_minutes;
      sum.overtimeMinutes += a.overtime_minutes;
      if (a.late_minutes) sum.lateDays++;
      if (a.check_out && a.worked_minutes < shift.half_day_minutes) status = 'Short hours';
      else if (a.check_out && a.worked_minutes < shift.full_day_minutes) status = 'Half day';
      else if (!a.check_out && d < today) status = 'Missed check-out';
      else status = 'Present';
      if (working) {
        const credit = status === 'Present' ? 1 : status === 'Half day' ? 0.5 : 0;
        sum.present += credit === 1 ? 1 : 0;
        sum.half += credit === 0.5 ? 1 : 0;
        // Uncovered part of the day: half-day leave first, otherwise counted as absent.
        const gap = d < today || a.check_out ? 1 - credit : 0;
        const covered = lv ? Math.min(gap, Number(lv.days) === 0.5 ? 0.5 : 1) : 0;
        if (lv) sum[lv.paid ? 'paidLeave' : 'unpaidLeave'] += covered;
        sum.absent += gap - covered;
      }
    } else if (lv) {
      status = `Leave (${lv.code})`;
      const n = Number(lv.days) === 0.5 ? 0.5 : 1;
      sum[lv.paid ? 'paidLeave' : 'unpaidLeave'] += n;
      if (d < today) sum.absent += 1 - n;
    } else if (cal.holiday(d)) status = `Holiday: ${cal.holiday(d)}`;
    else if (cal.weeklyOff(d)) status = 'Weekly off';
    else if (d >= today) status = d === today ? 'Not checked in' : 'Upcoming';
    else { status = 'Absent'; sum.absent++; }
    rows.push({ date: d, status, check_in: a?.check_in || null, check_out: a?.check_out || null, mode: a?.mode || null,
      worked_minutes: a?.worked_minutes || 0, late_minutes: a?.late_minutes || 0 });
  }
  return { month, rows, summary: sum };
}

async function daySummary(day = date()) {
  const rows = await db.query(
    `SELECT u.id, u.emp_code, u.name, d.name AS department, a.check_in, a.check_out, a.mode, a.late_minutes, a.worked_minutes,
       (SELECT COUNT(*) FROM requests r WHERE r.user_id=u.id AND r.type='LEAVE' AND r.status='APPROVED' AND ? BETWEEN r.from_date AND r.to_date) AS on_leave
     FROM users u LEFT JOIN departments d ON d.id=u.department_id LEFT JOIN attendance a ON a.user_id=u.id AND a.work_date=?
     WHERE u.status='active' AND u.role<>'CEO' AND u.date_of_joining<=? ORDER BY u.emp_code`, [day, day, day]);
  const cal = await calendar(day, day);
  for (const r of rows) r.status = r.check_in ? (r.late_minutes ? 'Late' : 'Present') : r.on_leave ? 'On leave' : cal.working(day) ? (day >= date() ? 'Not in' : 'Absent') : 'Off';
  const count = (s) => rows.filter((r) => r.status === s).length;
  return { date: day, total: rows.length, present: count('Present') + count('Late'), late: count('Late'), leave: count('On leave'), absent: count('Absent') + count('Not in'), rows };
}

async function leaveBalances(userId, year = new Date().getFullYear()) {
  return db.query(
    `SELECT t.id, t.code, t.name, t.annual_quota, t.paid,
       COALESCE(SUM(CASE WHEN r.status='APPROVED' THEN r.days END),0) AS used,
       COALESCE(SUM(CASE WHEN r.status='PENDING' THEN r.days END),0) AS pending
     FROM leave_types t LEFT JOIN requests r ON r.leave_type_id=t.id AND r.user_id=? AND YEAR(r.from_date)=?
     GROUP BY t.id, t.code, t.name, t.annual_quota, t.paid ORDER BY t.id`, [userId, year]);
}

async function payslip(user, month) {
  const { summary: s } = await monthSheet(user, month);
  const gross = Number(user.monthly_salary);
  const perDay = s.workingDays ? gross / s.workingDays : 0;
  const lopDays = Math.min(s.workingDays, s.absent + s.unpaidLeave + s.notEmployed);
  const expenses = await db.one(
    `SELECT COALESCE(SUM(amount),0) AS total FROM requests WHERE user_id=? AND type='EXPENSE' AND status='APPROVED' AND DATE_FORMAT(from_date,'%Y-%m')=?`, [user.id, month]);
  const deduction = Math.round(perDay * lopDays * 100) / 100;
  return { month, provisional: month >= date().slice(0, 7), gross, workingDays: s.workingDays, lopDays, deduction,
    reimbursements: Number(expenses.total), net: Math.round((gross - deduction + Number(expenses.total)) * 100) / 100 };
}

const notify = (userId, message) => db.query('INSERT INTO notifications (user_id,message) VALUES (?,?)', [userId, message.slice(0, 300)]);
const approvers = () => db.query("SELECT id,email,name,role FROM users WHERE role IN ('HR','CEO') AND status='active'");

module.exports = { settings, DEFAULTS, distanceM, calendar, metrics, shiftFor, monthSheet, daySummary, leaveBalances, payslip, notify, approvers };
