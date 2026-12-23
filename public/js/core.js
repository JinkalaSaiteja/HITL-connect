// Small helpers. All text goes into the page as text nodes, never as HTML.
export const state = { me: null };

export function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (['value', 'checked'].includes(k)) el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...kids.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}

export async function api(path, body, method) {
  const res = await fetch(`/api${path}`, {
    method: method || (body ? 'POST' : 'GET'),
    headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': state.me?.csrf || '' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && state.me) { state.me = null; dispatchEvent(new Event('signed-out')); }
    throw new Error(data.error || 'Request failed');
  }
  return data;
}

export function toast(message, kind = '') {
  const t = h('div', { class: `toast ${kind}` }, message);
  document.getElementById('toasts').append(t);
  setTimeout(() => t.remove(), 5000);
}

// Run an action with the button disabled and errors shown.
export async function run(button, fn) {
  if (button) button.disabled = true;
  try { await fn(); } catch (e) { toast(e.message, 'bad'); } finally { if (button) button.disabled = false; }
}

export const btn = (label, onclick, cls = '') => h('button', { type: 'button', class: `btn ${cls}`, onclick: (e) => run(e.currentTarget, () => onclick(e)) }, label);

export function modal(title, content, onClose) {
  const close = () => { wrap.remove(); removeEventListener('keydown', key); onClose?.(); };
  const key = (e) => e.key === 'Escape' && close();
  const wrap = h('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
    h('div', { class: 'card' }, h('div', { class: 'row spread' }, h('h2', {}, title), h('button', { class: 'btn alt sm', onclick: close }, 'Close')), content));
  document.body.append(wrap);
  addEventListener('keydown', key);
  return close;
}

// fields: {name,label,type,options,required,value,wide}
export function form(fields, submitLabel, onSubmit, extra) {
  const inputs = {};
  const nodes = fields.map((f) => {
    let el;
    if (f.type === 'select') el = h('select', { name: f.name, required: f.required }, f.options.map(([val, text]) => h('option', { value: val }, text)));
    else if (f.type === 'textarea') el = h('textarea', { name: f.name, rows: 3, required: f.required, maxlength: f.max || 500 });
    else el = h('input', { name: f.name, type: f.type || 'text', required: f.required, step: f.type === 'number' ? 'any' : null, autocomplete: f.autocomplete || 'off' });
    inputs[f.name] = el;
    if (f.type === 'checkbox') { el.checked = !!f.value; return h('label', { class: 'check' }, el, f.label); }
    if (f.value !== undefined && f.value !== null) el.value = f.value;
    return h('label', { class: `f ${f.wide || f.type === 'textarea' ? 'wide' : ''}` }, f.label + (f.required ? ' *' : ''), el);
  });
  const submit = h('button', { class: 'btn', type: 'submit' }, submitLabel);
  const el = h('form', {
    onsubmit: (e) => {
      e.preventDefault();
      const data = Object.fromEntries(Object.entries(inputs).map(([k, i]) => [k, i.type === 'checkbox' ? i.checked : i.value]));
      run(submit, () => onSubmit(data, el));
    },
  }, h('div', { class: 'fields' }, nodes), extra, h('div', { class: 'row end' }, submit));
  el.inputs = inputs;
  return el;
}

export function table(head, rows, empty = 'Nothing here yet') {
  if (!rows.length) return h('div', { class: 'empty' }, empty);
  return h('div', { class: 'tablewrap' }, h('table', {},
    h('thead', {}, h('tr', {}, head.map((c) => h('th', {}, c)))),
    h('tbody', {}, rows.map((r) => h('tr', {}, r.map((c) => h('td', {}, c ?? '-')))))));
}

export function pill(text) {
  const kind = /^(approved|present|active|closed|yes|sent)/i.test(text) ? 'ok'
    : /(pending|late|half|leave|open|holiday|short|missed|not_config)/i.test(text) ? 'warn'
      : /(reject|absent|inactive|fail|not in|no$)/i.test(text) ? 'bad' : '';
  return h('span', { class: `pill ${kind}` }, text);
}

export const time = (s) => (s ? s.slice(11, 16) : '-');
export const fmtDate = (s) => (s ? new Date(`${s.slice(0, 10)}T00:00:00`).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '-');
export const hours = (m) => `${Math.floor(m / 60)}h ${m % 60}m`;
export const money = (n) => new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' }).format(n);
export const stat = (label, value) => h('div', { class: 'stat' }, h('b', {}, String(value)), h('span', { class: 'muted small' }, label));
export const card = (...kids) => h('section', { class: 'card' }, ...kids);
export const initials = (n) => n.split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase();
const d = new Date();
export const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
export const thisMonth = today.slice(0, 7);
