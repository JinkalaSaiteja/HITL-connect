const nodemailer = require('nodemailer');
const config = require('./config');
const db = require('./db');

const transport = config.smtp ? nodemailer.createTransport(config.smtp) : null;
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const layout = (title, body) => `<div style="font-family:Arial,sans-serif;max-width:640px;margin:auto;border:1px solid #f1d5d8;border-radius:12px;overflow:hidden">
<div style="background:#c8102e;color:#fff;padding:18px 24px;font-size:20px;font-weight:bold">HITL Connect</div>
<div style="padding:24px;color:#222"><h2 style="margin-top:0">${esc(title)}</h2>${body}</div></div>`;

const table = (head, rows) => `<table style="border-collapse:collapse;width:100%;font-size:13px">
<tr>${head.map((h) => `<th style="text-align:left;padding:6px;border-bottom:2px solid #c8102e">${esc(h)}</th>`).join('')}</tr>
${rows.map((r) => `<tr>${r.map((c) => `<td style="padding:6px;border-bottom:1px solid #eee">${esc(c)}</td>`).join('')}</tr>`).join('')}</table>`;

// Never throws: a mail problem must not break attendance or approvals.
// Message bodies are not logged because some contain passwords or reset links.
async function send(to, subject, html, attachments) {
  const recipient = [].concat(to).filter(Boolean).join(', ');
  if (!recipient) return 'FAILED';
  let status = 'NOT_CONFIGURED';
  let error = null;
  if (transport) {
    try {
      await transport.sendMail({ from: config.mailFrom, to: recipient, subject, html: layout(subject, html), attachments });
      status = 'SENT';
    } catch (e) {
      status = 'FAILED';
      error = e.message.slice(0, 300);
    }
  }
  await db.query('INSERT INTO email_log (recipient,subject,status,error) VALUES (?,?,?,?)', [recipient.slice(0, 500), subject.slice(0, 200), status, error]);
  return status;
}

module.exports = { send, table, esc, configured: !!transport };
