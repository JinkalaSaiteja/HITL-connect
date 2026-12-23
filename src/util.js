const pad = (n) => String(n).padStart(2, '0');
const date = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const dateTime = (d = new Date()) => `${date(d)} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
const parse = (s) => new Date(String(s).replace(' ', 'T').length === 10 ? `${s}T00:00:00` : String(s).replace(' ', 'T'));
const offset = () => {
  const m = -new Date().getTimezoneOffset();
  return `${m < 0 ? '-' : '+'}${pad(Math.floor(Math.abs(m) / 60))}:${pad(Math.abs(m) % 60)}`;
};
function* days(from, to) {
  for (const d = parse(from); date(d) <= to; d.setDate(d.getDate() + 1)) yield date(d);
}

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const fail = (message, status = 400) => { throw new HttpError(status, message); };

// Input validators: return the cleaned value or reject the request.
const v = {
  str(x, label, max = 200, required = true) {
    const s = typeof x === 'string' ? x.trim() : '';
    if (!s) { if (required) fail(`${label} is required`); return null; }
    if (s.length > max) fail(`${label} is too long`);
    return s;
  },
  date(x, label) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(x || '') || date(parse(x)) !== x) fail(`${label} must be a valid date`);
    return x;
  },
  time(x, label) {
    if (!/^([01]\d|2[0-3]):[0-5]\d(:00)?$/.test(x || '')) fail(`${label} must be a valid time`);
    return x.slice(0, 5);
  },
  num(x, label, min, max) {
    const n = Number(x);
    if (x === '' || x === null || x === undefined || !Number.isFinite(n) || n < min || n > max) fail(`${label} must be between ${min} and ${max}`);
    return n;
  },
  email(x) {
    const s = v.str(x, 'Email', 150).toLowerCase();
    if (!/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(s)) fail('Enter a valid email address');
    return s;
  },
  password(x) {
    if (typeof x !== 'string' || x.length < 8 || x.length > 72 || !/[a-z]/.test(x) || !/[A-Z]/.test(x) || !/\d/.test(x) || !/[^A-Za-z0-9]/.test(x)) {
      fail('Password needs 8+ characters with upper case, lower case, a number and a symbol');
    }
    return x;
  },
};

module.exports = { pad, date, dateTime, parse, offset, days, fail, HttpError, v };
