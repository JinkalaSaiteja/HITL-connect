const cron = require('node-cron');
const db = require('./db');
const mail = require('./mail');
const svc = require('./services');
const { date, dateTime } = require('./util');

const hhmm = (s) => (s ? s.slice(11, 16) : '-');
const hours = (m) => `${Math.floor(m / 60)}h ${m % 60}m`;
// Quoting plus a leading apostrophe stops spreadsheet formula injection.
const csvCell = (x) => {
  let s = String(x ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
};
const csv = (head, rows) => [head, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n');

async function recipients() {
  const s = await svc.settings();
  return [...(await svc.approvers()).map((u) => u.email), ...s.report_extra_emails.split(',').map((e) => e.trim()).filter(Boolean)];
}

async function monthlyRows(month) {
  const users = await db.query("SELECT * FROM users WHERE role<>'CEO' AND status='active' ORDER BY emp_code");
  const head = ['Code', 'Name', 'Working days', 'Present', 'Half days', 'Paid leave', 'Unpaid leave', 'Absent', 'Late days', 'Hours', 'Overtime'];
  const rows = [];
  for (const u of users) {
    const { summary: s } = await svc.monthSheet(u, month);
    rows.push([u.emp_code, u.name, s.workingDays, s.present, s.half, s.paidLeave, s.unpaidLeave, s.absent, s.lateDays, hours(s.workedMinutes), hours(s.overtimeMinutes)]);
  }
  return { head, rows };
}

async function sendDaily(day = date()) {
  const d = await svc.daySummary(day);
  const head = ['Code', 'Name', 'Department', 'Status', 'In', 'Out', 'Mode'];
  const rows = d.rows.map((r) => [r.emp_code, r.name, r.department, r.status, hhmm(r.check_in), hhmm(r.check_out), r.mode || '-']);
  return mail.send(await recipients(), `Daily attendance report ${day}`,
    `<p><b>${d.present}</b> present (${d.late} late), <b>${d.leave}</b> on leave, <b>${d.absent}</b> absent, of ${d.total} employees.</p>${mail.table(head, rows)}`,
    [{ filename: `attendance-${day}.csv`, content: csv(head, rows) }]);
}

async function sendMonthly(month) {
  const { head, rows } = await monthlyRows(month);
  return mail.send(await recipients(), `Monthly attendance report ${month}`, mail.table(head, rows),
    [{ filename: `attendance-${month}.csv`, content: csv(head, rows) }]);
}

async function remindMissingCheckout() {
  const rows = await db.query('SELECT u.id,u.email,u.name FROM attendance a JOIN users u ON u.id=a.user_id WHERE a.work_date=? AND a.check_out IS NULL', [date()]);
  for (const u of rows) {
    await svc.notify(u.id, 'Reminder: you have not checked out today.');
    await mail.send(u.email, 'Check-out reminder', `<p>Hi ${mail.esc(u.name)}, please remember to check out today.</p>`);
  }
}

function schedule() {
  const safe = (fn) => () => fn().catch((e) => console.error('Scheduled job failed:', e.message));
  cron.schedule('30 19 * * *', safe(async () => {
    const s = await svc.settings();
    if (s.daily_report_enabled === '1' && (await svc.calendar(date(), date())).working(date())) await sendDaily();
  }));
  cron.schedule('0 20 * * *', safe(remindMissingCheckout));
  cron.schedule('0 8 1 * *', safe(async () => {
    const d = new Date(); d.setDate(0);
    await sendMonthly(date(d).slice(0, 7));
  }));
  cron.schedule('15 * * * *', safe(() => db.query('DELETE FROM sessions WHERE created_at < ?', [dateTime(new Date(Date.now() - 12 * 3600e3))])));
}

module.exports = { schedule, sendDaily, sendMonthly, monthlyRows, csv };
