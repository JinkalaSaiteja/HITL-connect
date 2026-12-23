// Server-side face matching and one-time liveness challenges.
const db = require('./db');
const { encrypt, decrypt, random } = require('./security');
const { fail } = require('./util');

const challenges = new Map(); // userId -> { nonce, expires }

function newChallenge(userId) {
  const nonce = random(16);
  challenges.set(userId, { nonce, expires: Date.now() + 90e3 });
  return nonce;
}
function useChallenge(userId, nonce) {
  const c = challenges.get(userId);
  challenges.delete(userId);
  if (!c || c.nonce !== nonce || c.expires < Date.now()) fail('Face scan expired. Please scan again');
}

function descriptor(x) {
  if (!Array.isArray(x) || x.length !== 128 || !x.every((n) => typeof n === 'number' && Number.isFinite(n) && Math.abs(n) < 2)) fail('Invalid face scan');
  return x;
}
const pack = (d) => encrypt(Buffer.from(new Float32Array(d).buffer));
const unpack = (blob) => {
  const b = Uint8Array.from(decrypt(blob));
  return Array.from(new Float32Array(b.buffer));
};
const distance = (a, b) => Math.sqrt(a.reduce((s, x, i) => s + (x - b[i]) ** 2, 0));

async function verify(userId, scan, threshold) {
  const row = await db.one("SELECT template FROM face_profiles WHERE user_id=? AND status='approved'", [userId]);
  if (!row) fail('Your face is not registered yet. Open My Profile, or ask HR', 409);
  const d = distance(descriptor(scan), unpack(row.template));
  if (d > threshold) fail('Face does not match. Look at the camera in good light and try again', 403);
  return Math.round(d * 1000) / 1000;
}

// The same face must not be registered to two people (stops buddy punching).
async function assertUnique(userId, scan, threshold) {
  const rows = await db.query('SELECT user_id, template FROM face_profiles WHERE user_id<>?', [userId]);
  if (rows.some((r) => distance(scan, unpack(r.template)) < Math.min(threshold, 0.45))) fail('This face is already registered to another employee', 409);
}

module.exports = { newChallenge, useChallenge, descriptor, pack, verify, assertUnique };
