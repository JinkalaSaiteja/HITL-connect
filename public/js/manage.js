// HR (admin) and CEO (manager) pages.
import { api, h, state, toast, run, btn, modal, form, table, pill, card, stat, time, fmtDate, hours, today, thisMonth } from './core.js';
import { scanFace } from './face.js';
import { describe, typeName } from './pages.js';

const isHR = () => state.me.role === 'HR';
const refresh = () => dispatchEvent(new Event('refresh'));
const title = (text, action) => h('div', { class: 'row spread' }, h('h1', {}, text), action);
const done = (r) => { toast(r.message, 'ok'); refresh(); };

export async function overview(root) {
  const o = await api('/manage/overview');
  root.append(title('Company overview'),
    h('div', { class: 'grid' }, stat('Employees', o.total), stat('Present today', o.present), stat('Late today', o.late), stat('On leave', o.leave), stat('Not in', o.absent), stat('Pending approvals', o.pending)),
    card(h('h2', {}, 'Attendance, last 7 days'), h('div', { class: 'bars' }, o.trend.map((t) => h('div', {}, h('b', { class: 'small' }, String(t.present)),
      h('i', { style: `height:${t.total ? (t.present / t.total) * 100 : 0}px` }), h('span', { class: 'muted small' }, t.date.slice(8)))))),
    card(h('h2', {}, 'Today'), dayTable(o.rows)));
}

const dayTable = (rows) => table(['Code', 'Name', 'Department', 'Status', 'In', 'Out', 'Mode'],
  rows.map((r) => [r.emp_code, r.name, r.department, pill(r.status), time(r.check_in), time(r.check_out), r.mode]), 'No employees');

export async function approvals(root) {
  const body = h('div');
  const decide = async (id, decision) => {
    if (decision === 'APPROVED') return done(await api(`/manage/approvals/${id}`, { decision }));
    const close = modal('Reject request', form([{ name: 'comment', label: 'Reason for rejecting', type: 'textarea', required: true, max: 300 }], 'Reject', async (d) => {
      const r = await api(`/manage/approvals/${id}`, { decision, ...d }); close(); done(r);
    }));
  };
  const load = async (status) => {
    const rows = await api(`/manage/approvals?status=${status}`);
    body.replaceChildren(table(['Employee', 'Request', 'Details', 'Reason', 'Status', status === 'all' ? 'Decisions' : 'Action'], rows.map((r) => [
      h('div', {}, h('b', {}, r.name), h('div', { class: 'muted small' }, r.emp_code)), typeName(r.type), describe(r), r.reason, pill(r.status),
      status === 'all' ? r.decisions : r.is_own ? h('span', { class: 'muted small' }, 'Your own: another approver decides') : r.i_decided ? h('span', { class: 'muted small' }, 'Waiting for second approver')
        : h('div', { class: 'row' }, btn('Approve', () => decide(r.id, 'APPROVED'), 'sm'), btn('Reject', () => decide(r.id, 'REJECTED'), 'alt sm')),
    ]), status === 'all' ? 'No history yet' : 'All caught up. Nothing to approve'));
  };
  root.append(title('Approvals', h('select', { style: 'max-width:180px', 'aria-label': 'Filter', onchange: (e) => run(null, () => load(e.target.value)) },
    h('option', { value: 'pending' }, 'Pending'), h('option', { value: 'all' }, 'History'))), card(body));
  await load('pending');
}

function employeeForm(e, lookups) {
  const opts = (list) => [['', 'Select'], ...list.map((x) => [x.id, x.name])];
  const fields = [
    { name: 'emp_code', label: 'Employee code', required: true, value: e?.emp_code },
    { name: 'name', label: 'Full name', required: true, value: e?.name },
    { name: 'email', label: 'Work email', type: 'email', required: true, value: e?.email },
    { name: 'phone', label: 'Phone', type: 'tel', value: e?.phone },
    { name: 'role', label: 'Role', type: 'select', options: [['EMPLOYEE', 'Employee'], ['HR', 'HR (admin)'], ['CEO', 'CEO (manager)']], value: e?.role || 'EMPLOYEE' },
    { name: 'department_id', label: 'Department', type: 'select', options: opts(lookups.departments), value: e?.department_id || '' },
    { name: 'designation', label: 'Designation', value: e?.designation },
    { name: 'shift_id', label: 'Shift', type: 'select', options: opts(lookups.shifts), value: e?.shift_id || lookups.shifts[0]?.id || '' },
    { name: 'office_id', label: 'Office (geofence)', type: 'select', options: opts(lookups.offices), value: e?.office_id || lookups.offices[0]?.id || '' },
    { name: 'date_of_joining', label: 'Joining date', type: 'date', required: true, value: e?.date_of_joining || today },
    { name: 'monthly_salary', label: 'Monthly salary (₹)', type: 'number', value: e?.monthly_salary ?? 0 },
  ];
  if (e) fields.push({ name: 'status', label: 'Status', type: 'select', options: [['active', 'Active'], ['inactive', 'Inactive']], value: e.status });
  const close = modal(e ? `Edit ${e.name}` : 'Register employee', form(fields, e ? 'Save' : 'Register', async (d) => {
    const r = await api(e ? `/manage/employees/${e.id}` : '/manage/employees', d, e ? 'PUT' : 'POST');
    close();
    refresh();
    if (e) return toast(r.message, 'ok');
    showPassword(d.name, r.tempPassword, r.emailed);
  }));
}

function showPassword(name, password, emailed) {
  modal('Temporary password', h('div', {},
    h('p', {}, `${name} must change this at first sign-in. It is shown only once.`),
    h('p', { style: 'font-size:1.5rem;font-weight:800;user-select:all' }, password),
    h('p', { class: 'muted small' }, emailed ? 'It has also been emailed to them.' : 'Email was not sent, so share it with them privately.')));
}

export async function employees(root) {
  const [rows, lookups] = await Promise.all([api('/manage/employees'), api('/manage/lookups')]);
  const list = h('div');
  const actions = (e) => h('div', { class: 'row' },
    btn('Edit', () => employeeForm(e, lookups), 'alt sm'),
    e.id !== state.me.id && e.role !== 'CEO' ? btn('Face', async () => {
      if (!confirm(`${e.name} is present and agrees to face registration?`)) return;
      const scan = await scanFace(`Register face: ${e.name}`);
      if (scan) done(await api(`/manage/employees/${e.id}/face`, { ...scan, consent: true }));
    }, 'alt sm') : null,
    e.has_face && e.role !== 'CEO' ? btn('Delete face', async () => { if (confirm(`Delete face data of ${e.name}?`)) done(await api(`/manage/employees/${e.id}/face`, null, 'DELETE')); }, 'alt sm') : null,
    e.id !== state.me.id && e.role !== 'CEO' ? btn('Reset password', async () => { if (confirm(`Reset password for ${e.name}?`)) showPassword(e.name, (await api(`/manage/employees/${e.id}/reset-password`, {})).tempPassword, false); }, 'alt sm') : null);
  const draw = (q) => list.replaceChildren(table(['Code', 'Name', 'Department', 'Role', 'Face', 'Status', ...(isHR() ? ['Actions'] : [])],
    rows.filter((e) => `${e.emp_code} ${e.name} ${e.email} ${e.department}`.toLowerCase().includes(q.toLowerCase())).map((e) =>
      [e.emp_code, h('div', {}, h('b', {}, e.name), h('div', { class: 'muted small' }, e.email)), e.department, e.role, pill(e.has_face ? 'Yes' : 'No'), pill(e.status), ...(isHR() ? [actions(e)] : [])])));
  draw('');
  root.append(title(`Employees (${rows.length})`, isHR() ? btn('+ Register employee', () => employeeForm(null, lookups)) : null),
    card(h('input', { type: 'search', placeholder: 'Search employees', 'aria-label': 'Search employees', oninput: (e) => draw(e.target.value) }), list));
}

export async function reports(root) {
  const daily = h('div'); const monthly = h('div');
  const day = h('input', { type: 'date', value: today, max: today, 'aria-label': 'Report date', style: 'max-width:200px' });
  const month = h('input', { type: 'month', value: thisMonth, max: thisMonth, 'aria-label': 'Report month', style: 'max-width:200px' });
  const loadDay = async () => daily.replaceChildren(dayTable((await api(`/manage/reports/daily?date=${day.value}`)).rows));
  const loadMonth = async () => { const r = await api(`/manage/reports/monthly?month=${month.value}`); monthly.replaceChildren(table(r.head, r.rows)); };
  day.addEventListener('change', () => run(null, loadDay));
  month.addEventListener('change', () => run(null, loadMonth));
  root.append(title('Reports'),
    card(h('h2', {}, 'Daily report'), h('div', { class: 'row' }, day, btn('Email to HR and CEO', async () => done2(await api('/manage/reports/email', { kind: 'daily', date: day.value })))), daily),
    card(h('h2', {}, 'Monthly report'), h('div', { class: 'row' }, month,
      h('button', { class: 'btn alt', onclick: () => { location.href = `/api/manage/reports/monthly.csv?month=${month.value}`; } }, 'Download CSV (Excel)'),
      btn('Email to HR and CEO', async () => done2(await api('/manage/reports/email', { kind: 'monthly', month: month.value })))), monthly));
  await Promise.all([loadDay(), loadMonth()]);
}
const done2 = (r) => toast(r.message, r.message.startsWith('Report') ? 'ok' : 'bad');

export async function tickets(root) {
  const rows = await api('/manage/tickets');
  root.append(title('Helpdesk tickets'), card(table(['Employee', 'Subject', 'Details', 'Status', 'Reply'], rows.map((t) => [
    `${t.name} (${t.emp_code})`, t.subject, t.body, pill(t.status),
    t.reply || (isHR() ? btn('Reply', () => {
      const close = modal(t.subject, form([{ name: 'reply', label: 'Reply', type: 'textarea', required: true, max: 2000 }], 'Send reply', async (d) => { const r = await api(`/manage/tickets/${t.id}`, d); close(); done(r); }));
    }, 'sm') : '-'),
  ]), 'No tickets')));
}

function officeForm(o) {
  const mapEl = h('div', { class: 'picker' });
  const f = form([
    { name: 'name', label: 'Office name', required: true, value: o?.name },
    { name: 'lat', label: 'Latitude', type: 'number', required: true, value: o?.lat },
    { name: 'lng', label: 'Longitude', type: 'number', required: true, value: o?.lng },
    { name: 'radius_m', label: 'Geofence radius (metres)', type: 'number', required: true, value: o?.radius_m || 100 },
  ], 'Save office', async (d) => { const r = await api('/manage/master/offices', { ...d, id: o?.id }); close(); done(r); });
  let map;
  const close = modal(o ? 'Edit office' : 'Add office', h('div', {},
    h('p', { class: 'muted small' }, 'Click the map on your office building, or use your current location while standing there.'),
    mapEl, h('div', { class: 'row', style: 'margin-bottom:12px' }, btn('Use my current location', () => new Promise((ok, no) => navigator.geolocation.getCurrentPosition(
      (p) => { place(p.coords.latitude, p.coords.longitude); map.setView([p.coords.latitude, p.coords.longitude], 18); ok(); },
      () => no(new Error('Could not read your location')), { enableHighAccuracy: true, timeout: 15000 })), 'alt sm')), f), () => map?.remove());
  const start = [o?.lat ?? 17.4474, o?.lng ?? 78.3762];
  map = L.map(mapEl).setView(start, 17);
  map.attributionControl.setPrefix(false);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap contributors' }).addTo(map);
  const circle = L.circle(start, { radius: Number(f.inputs.radius_m.value), color: '#c8102e', fillOpacity: 0.15 }).addTo(map);
  function place(lat, lng) { f.inputs.lat.value = lat.toFixed(7); f.inputs.lng.value = lng.toFixed(7); circle.setLatLng([lat, lng]); }
  map.on('click', (e) => place(e.latlng.lat, e.latlng.lng));
  f.addEventListener('input', () => {
    const lat = Number(f.inputs.lat.value); const lng = Number(f.inputs.lng.value);
    if (f.inputs.lat.value && f.inputs.lng.value) circle.setLatLng([lat, lng]);
    circle.setRadius(Number(f.inputs.radius_m.value) || 100);
  });
  setTimeout(() => map.invalidateSize(), 60);
}

const MASTERS = {
  shifts: ['Shifts', [['name', 'Name'], ['start_time', 'Start', 'time'], ['end_time', 'End', 'time'], ['grace_minutes', 'Grace minutes', 'number', 15], ['full_day_minutes', 'Full day minutes', 'number', 480], ['half_day_minutes', 'Half day minutes', 'number', 240]]],
  departments: ['Departments', [['name', 'Name']]],
  leave_types: ['Leave types', [['code', 'Code'], ['name', 'Name'], ['annual_quota', 'Days per year', 'number', 12], ['paid', 'Paid leave', 'checkbox', true]]],
};

function masterCard(key, rows) {
  const [label, cols] = MASTERS[key];
  const edit = (row) => {
    const close = modal(row ? `Edit ${row.name}` : `Add to ${label.toLowerCase()}`, form(cols.map(([name, l, type, def]) => ({ name, label: l, type, required: type !== 'checkbox', value: row ? (type === 'time' ? row[name].slice(0, 5) : row[name]) : def })), 'Save',
      async (d) => { const r = await api(`/manage/master/${key}`, { ...d, id: row?.id }); close(); done(r); }));
  };
  return card(h('div', { class: 'row spread' }, h('h2', {}, label), btn('+ Add', () => edit(), 'sm')),
    table([...cols.map((c) => c[1]), ''], rows.map((r) => [...cols.map(([n, , type]) => (type === 'checkbox' ? (r[n] ? 'Yes' : 'No') : type === 'time' ? r[n].slice(0, 5) : r[n])),
      h('div', { class: 'row' }, btn('Edit', () => edit(r), 'alt sm'), btn('Delete', async () => { if (confirm(`Delete ${r.name}?`)) done(await api(`/manage/master/${key}/${r.id}`, null, 'DELETE')); }, 'alt sm'))])));
}

export async function setup(root) {
  const [s, lk, hol] = await Promise.all([api('/manage/settings'), api('/manage/lookups'), api('/holidays')]);
  const off = s.weekly_off.split(',').map(Number);
  const boxes = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d, i) => h('input', { type: 'checkbox', checked: off.includes(i), 'data-day': i }));
  root.append(title('Company setup'),
    card(h('div', { class: 'row spread' }, h('h2', {}, 'Offices and geofence'), btn('+ Add office', () => officeForm(), 'sm')),
      table(['Office', 'Latitude', 'Longitude', 'Radius', ''], lk.offices.map((o) => [o.name, o.lat, o.lng, `${o.radius_m} m`, btn('Set on map', () => officeForm(o), 'alt sm')]))),
    card(h('h2', {}, 'Policies'), h('div', { class: 'small', style: 'font-weight:700' }, 'Weekly off days'),
      h('div', { class: 'days' }, boxes.map((b, i) => h('label', {}, b, ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][i]))),
      form([
        { name: 'approval_mode', label: 'Approvals needed', type: 'select', options: [['ANY', 'HR or CEO (either one)'], ['BOTH', 'HR and CEO (both)']], value: s.approval_mode },
        { name: 'max_gps_accuracy_m', label: 'Weakest GPS accepted (metres)', type: 'number', value: s.max_gps_accuracy_m },
        { name: 'face_threshold', label: 'Face match strictness (0.3 strict - 0.6 loose)', type: 'number', value: s.face_threshold },
        { name: 'report_extra_emails', label: 'Extra report recipients (comma separated)', value: s.report_extra_emails, wide: true },
        { name: 'daily_report_enabled', label: 'Email the daily report at 7:30 PM', type: 'checkbox', value: s.daily_report_enabled === '1' },
      ], 'Save policies', async (d) => done(await api('/manage/settings', { ...d, weekly_off: boxes.filter((b) => b.checked).map((b) => Number(b.dataset.day)) }, 'PUT'))),
      s.mailConfigured ? null : h('p', {}, pill('Pending: email is not configured. Add SMTP details to .env'))),
    card(h('h2', {}, 'Holidays'), form([{ name: 'holiday_date', label: 'Date', type: 'date', required: true }, { name: 'name', label: 'Holiday name', required: true }], 'Add holiday', async (d) => done(await api('/manage/holidays', d))),
      table(['Date', 'Name', ''], hol.map((x) => [fmtDate(x.holiday_date), x.name, btn('Remove', async () => done(await api(`/manage/holidays/${x.holiday_date}`, null, 'DELETE')), 'alt sm')]), 'No holidays added')),
    masterCard('shifts', lk.shifts), masterCard('departments', lk.departments), masterCard('leave_types', lk.leaveTypes));
}

export async function logs(root) {
  const [a, m] = await Promise.all([api('/manage/audit'), api('/manage/email-log')]);
  root.append(title('Security and email logs'),
    card(h('h2', {}, 'Audit trail'), table(['When', 'Who', 'Action', 'Detail', 'IP'], a.map((x) => [`${fmtDate(x.created_at)} ${time(x.created_at)}`, x.name, x.action, x.detail, x.ip]))),
    card(h('h2', {}, 'Emails'), table(['When', 'To', 'Subject', 'Status'], m.map((x) => [`${fmtDate(x.created_at)} ${time(x.created_at)}`, x.recipient, x.subject, pill(x.status)]))));
}
