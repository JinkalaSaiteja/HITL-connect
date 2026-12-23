// Self-service pages reached from the side menu.
import { api, h, state, toast, run, btn, form, table, pill, card, stat, time, fmtDate, hours, money, today, thisMonth } from './core.js';
import { scanFace } from './face.js';

const monthPicker = (onChange) => {
  const i = h('input', { type: 'month', value: thisMonth, max: thisMonth, 'aria-label': 'Month', style: 'max-width:200px' });
  i.addEventListener('change', () => i.value && run(null, () => onChange(i.value)));
  return i;
};
const title = (text, action) => h('div', { class: 'row spread' }, h('h1', {}, text), action);

export async function attendance(root) {
  const body = h('div');
  const load = async (month) => {
    const { rows, summary: s } = await api(`/attendance/history?month=${month}`);
    body.replaceChildren(
      h('div', { class: 'grid' }, stat('Present days', s.present), stat('Half days', s.half), stat('Absent', s.absent), stat('Leave days', s.paidLeave + s.unpaidLeave), stat('Late arrivals', s.lateDays), stat('Hours worked', hours(s.workedMinutes))),
      card(table(['Date', 'Status', 'In', 'Out', 'Worked', 'Late', 'Mode'], rows.filter((r) => r.date <= today).reverse().map((r) =>
        [fmtDate(r.date), pill(r.status), time(r.check_in), time(r.check_out), r.check_out ? hours(r.worked_minutes) : '-', r.late_minutes ? `${r.late_minutes} min` : '-', r.mode]))));
  };
  root.append(title('My attendance', monthPicker(load)), body);
  await load(thisMonth);
}

const TYPE_NAMES = { LEAVE: 'Leave', WFH: 'Work from home', ON_DUTY: 'On duty', REGULARIZATION: 'Attendance correction', EXPENSE: 'Expense claim', FACE: 'Face registration' };
export const describe = (r) => {
  const range = r.from_date ? fmtDate(r.from_date) + (r.to_date && r.to_date !== r.from_date ? ` to ${fmtDate(r.to_date)}` : '') : '';
  return [r.leave_type, range, r.days ? `(${Number(r.days)} day${r.days > 1 ? 's' : ''})` : '', r.in_time ? `${r.in_time.slice(0, 5)}-${r.out_time.slice(0, 5)}` : '', r.amount ? `${r.category} ${money(r.amount)}` : ''].filter(Boolean).join(' ');
};
export const typeName = (t) => TYPE_NAMES[t] || t;

async function myRequests(types) {
  const rows = (await api('/requests/mine')).filter((r) => types.includes(r.type));
  return table(['Request', 'Details', 'Reason', 'Status', 'Approver note', ''], rows.map((r) => [
    typeName(r.type), describe(r), r.reason, pill(r.status), r.decisions,
    r.status === 'PENDING' && r.type !== 'FACE' ? btn('Cancel', async () => { await api(`/requests/${r.id}/cancel`, {}); toast('Request cancelled', 'ok'); dispatchEvent(new Event('refresh')); }, 'alt sm') : '',
  ]), 'No requests yet');
}

const submitRequest = async (data) => { toast((await api('/requests', data)).message, 'ok'); dispatchEvent(new Event('refresh')); };

export async function leave(root) {
  const balances = await api('/leave/balances');
  root.append(title('Leave'),
    h('div', { class: 'grid' }, balances.filter((b) => b.paid).map((b) => stat(`${b.name} left of ${b.annual_quota}`, b.annual_quota - b.used - b.pending))),
    card(h('h2', {}, 'Apply for leave'), form([
      { name: 'leave_type_id', label: 'Leave type', type: 'select', options: balances.map((b) => [b.id, b.name]) },
      { name: 'from_date', label: 'From', type: 'date', required: true },
      { name: 'to_date', label: 'To', type: 'date', required: true },
      { name: 'reason', label: 'Reason', type: 'textarea', required: true },
      { name: 'half_day', label: 'Half day only', type: 'checkbox' },
    ], 'Send request', (d) => submitRequest({ ...d, type: 'LEAVE' }))),
    card(h('h2', {}, 'My leave requests'), await myRequests(['LEAVE'])));
}

export async function requests(root) {
  const holder = h('div');
  const show = (type) => {
    const fields = [{ name: 'from_date', label: type === 'REGULARIZATION' ? 'Date to correct' : 'From', type: 'date', required: true }];
    if (type === 'REGULARIZATION') fields.push({ name: 'in_time', label: 'Actual check-in', type: 'time', required: true }, { name: 'out_time', label: 'Actual check-out', type: 'time', required: true });
    else fields.push({ name: 'to_date', label: 'To', type: 'date', required: true });
    fields.push({ name: 'reason', label: 'Reason', type: 'textarea', required: true });
    holder.replaceChildren(form(fields, 'Send request', (d) => submitRequest({ ...d, type })));
  };
  const select = h('select', { 'aria-label': 'Request type', onchange: (e) => show(e.target.value), style: 'max-width:280px;margin-bottom:14px' },
    ['REGULARIZATION', 'WFH', 'ON_DUTY'].map((t) => h('option', { value: t }, typeName(t))));
  show('REGULARIZATION');
  root.append(title('Attendance requests'), card(h('h2', {}, 'New request'), select, holder), card(h('h2', {}, 'My requests'), await myRequests(['REGULARIZATION', 'WFH', 'ON_DUTY', 'FACE'])));
}

export async function expenses(root) {
  root.append(title('Expense claims'), card(h('h2', {}, 'New claim'), form([
    { name: 'from_date', label: 'Expense date', type: 'date', required: true },
    { name: 'category', label: 'Category', type: 'select', options: ['Travel', 'Food', 'Internet / phone', 'Office supplies', 'Medical', 'Other'].map((c) => [c, c]) },
    { name: 'amount', label: 'Amount (₹)', type: 'number', required: true },
    { name: 'reason', label: 'Details and bill number', type: 'textarea', required: true },
  ], 'Submit claim', (d) => submitRequest({ ...d, type: 'EXPENSE' }))), card(h('h2', {}, 'My claims'), await myRequests(['EXPENSE'])));
}

export async function payslip(root) {
  const body = h('div');
  const load = async (month) => {
    const p = await api(`/payslip?month=${month}`);
    body.replaceChildren(card(
      h('h2', {}, `HITL Connect · Salary statement ${month}`),
      h('p', {}, `${state.me.name} (${state.me.emp_code}) · ${state.me.designation || ''}`),
      p.provisional ? h('p', {}, pill('Pending: month not finished, figures will change')) : null,
      table(['Item', 'Amount'], [['Monthly salary', money(p.gross)], [`Loss of pay (${p.lopDays} of ${p.workingDays} working days)`, `- ${money(p.deduction)}`], ['Approved reimbursements', money(p.reimbursements)], [h('b', {}, 'Net payable'), h('b', {}, money(p.net))]]),
      h('p', { class: 'muted small' }, 'Attendance-based estimate. Tax, PF and other statutory deductions are not included.'),
      h('button', { class: 'btn noprint', onclick: () => print() }, 'Print or save as PDF')));
  };
  root.append(title('Payslips', monthPicker(load)), body);
  await load(thisMonth);
}

export async function holidays(root) {
  const rows = await api('/holidays');
  root.append(title('Holiday calendar'), card(table(['Date', 'Day', 'Holiday'], rows.map((r) => [fmtDate(r.holiday_date), new Date(`${r.holiday_date}T00:00:00`).toLocaleDateString('en-IN', { weekday: 'long' }), r.name]), 'HR has not added holidays yet')));
}

export async function directory(root) {
  const rows = await api('/directory');
  const list = h('div');
  const draw = (q) => list.replaceChildren(table(['Name', 'Designation', 'Department', 'Email', 'Phone'],
    rows.filter((r) => `${r.name} ${r.department} ${r.designation} ${r.emp_code}`.toLowerCase().includes(q.toLowerCase()))
      .map((r) => [h('b', {}, r.name), r.designation, r.department, h('a', { href: `mailto:${r.email}` }, r.email), r.phone]), 'No match'));
  draw('');
  root.append(title('Directory'), card(h('input', { type: 'search', placeholder: 'Search by name, department or role', 'aria-label': 'Search', oninput: (e) => draw(e.target.value) }), list));
}

export async function helpdesk(root) {
  const rows = await api('/tickets/mine');
  root.append(title('Helpdesk'), card(h('h2', {}, 'Raise a ticket to HR'), form([
    { name: 'subject', label: 'Subject', required: true, wide: true },
    { name: 'body', label: 'Details', type: 'textarea', required: true, max: 2000 },
  ], 'Send', async (d) => { toast((await api('/tickets', d)).message, 'ok'); dispatchEvent(new Event('refresh')); })),
  card(h('h2', {}, 'My tickets'), table(['Subject', 'Details', 'HR reply', 'Status'], rows.map((t) => [t.subject, t.body, t.reply, pill(t.status)]), 'No tickets')));
}

export async function notifications(root) {
  const rows = await api('/notifications');
  state.me.unread = 0;
  dispatchEvent(new Event('badge'));
  root.append(title('Notifications'), card(table(['When', 'Message'], rows.map((n) => [`${fmtDate(n.created_at)} ${time(n.created_at)}`, n.is_read ? n.message : h('b', {}, n.message)]), 'No notifications')));
}

export async function profile(root) {
  const me = state.me;
  const faceText = { approved: 'Registered', pending: 'Waiting for approval', none: 'Not registered' }[me.face];
  const consent = h('input', { type: 'checkbox' });
  root.append(title('My profile'),
    card(table(['Field', 'Value'], [['Employee code', me.emp_code], ['Name', me.name], ['Email', me.email], ['Phone', me.phone], ['Department', me.department], ['Designation', me.designation], ['Joined', fmtDate(me.date_of_joining)], ['Shift', me.shift ? `${me.shift} (${me.start_time.slice(0, 5)}-${me.end_time.slice(0, 5)})` : '-'], ['Office', me.office]])),
    card(h('h2', {}, 'Face recognition'), h('p', {}, 'Status: ', pill(faceText)),
      h('p', { class: 'muted small' }, 'Only an encrypted numeric template of your face is stored, never a photo. It is used for attendance only and HR can delete it.'),
      h('label', { class: 'check' }, consent, 'I agree to the storage of my face template for attendance'),
      btn(me.face === 'approved' ? 'Register again' : 'Register my face', async () => {
        if (!consent.checked) throw new Error('Tick the consent box first');
        const scan = await scanFace('Register your face');
        if (!scan) return;
        toast((await api('/face/enrol', { ...scan, consent: true })).message, 'ok');
        dispatchEvent(new Event('reload-me'));
      })),
    card(h('h2', {}, 'Change password'), passwordForm()));
}

export function passwordForm(done) {
  return form([
    { name: 'current', label: 'Current password', type: 'password', required: true, autocomplete: 'current-password' },
    { name: 'password', label: 'New password', type: 'password', required: true, autocomplete: 'new-password' },
  ], 'Update password', async (d, el) => {
    toast((await api('/auth/change-password', d)).message, 'ok');
    el.reset();
    done?.();
  }, h('p', { class: 'muted small' }, 'At least 8 characters with upper case, lower case, a number and a symbol.'));
}

export async function announcements(root) {
  const rows = await api('/announcements');
  const manager = state.me.role !== 'EMPLOYEE';
  root.append(title('Announcements'),
    manager ? card(h('h2', {}, 'Publish'), form([
      { name: 'title', label: 'Title', required: true, wide: true },
      { name: 'body', label: 'Message', type: 'textarea', required: true, max: 2000 },
      { name: 'email', label: 'Also email everyone', type: 'checkbox' },
    ], 'Publish', async (d) => { toast((await api('/manage/announcements', d)).message, 'ok'); dispatchEvent(new Event('refresh')); })) : null,
    ...(rows.length ? rows.map((a) => card(h('h2', {}, a.title), h('p', { style: 'white-space:pre-wrap' }, a.body), h('div', { class: 'row spread muted small' }, `${a.author} · ${fmtDate(a.created_at)}`,
      manager ? btn('Delete', async () => { await api(`/manage/announcements/${a.id}`, null, 'DELETE'); dispatchEvent(new Event('refresh')); }, 'alt sm') : null)))
      : [card(h('div', { class: 'empty' }, 'No announcements'))]));
}
