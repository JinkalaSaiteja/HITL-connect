// Creates .env, the database, the tables, default data and the HR + CEO accounts.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const readline = require('readline');
const root = path.join(__dirname, '..');
const envFile = path.join(root, '.env');

// Create .env if needed and fill in the face encryption key if it is empty (never overwrite an existing key).
let text = fs.readFileSync(fs.existsSync(envFile) ? envFile : path.join(root, '.env.example'), 'utf8');
if (!/^FACE_KEY=[0-9a-f]{64}\s*$/im.test(text)) {
  text = text.replace(/^FACE_KEY=.*$/m, `FACE_KEY=${process.env.FACE_KEY || crypto.randomBytes(32).toString('hex')}`);
  fs.writeFileSync(envFile, text, { mode: 0o600 });
  console.log('Saved a new FACE_KEY in .env');
}
const config = require('../src/config');
const mysql = require('mysql2/promise');

const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
const lines = rl[Symbol.asyncIterator]();
async function ask(question, envName, fallback) {
  if (process.env[envName]) return process.env[envName];
  process.stdout.write(`${question}${fallback ? ` [${fallback}]` : ''}: `);
  const { value } = await lines.next();
  return (value || '').trim() || fallback || '';
}

(async () => {
  const { database, ...server } = config.db;
  if (!/^\w+$/.test(database)) throw new Error('DB_NAME may only contain letters, numbers and _');
  const conn = await mysql.createConnection({ ...server, multipleStatements: true });
  await conn.query(`CREATE DATABASE IF NOT EXISTS \`${database}\` CHARACTER SET utf8mb4`);
  await conn.query(`USE \`${database}\``);
  await conn.query(fs.readFileSync(path.join(root, 'db', 'schema.sql'), 'utf8'));

  await conn.query("INSERT IGNORE INTO departments (name) VALUES ('Human Resources'),('Management'),('Engineering'),('Sales'),('Marketing'),('Finance'),('Operations')");
  await conn.query("INSERT IGNORE INTO shifts (name,start_time,end_time) VALUES ('General','09:30','18:30')");
  await conn.query("INSERT IGNORE INTO leave_types (code,name,annual_quota,paid) VALUES ('CL','Casual Leave',12,1),('SL','Sick Leave',12,1),('EL','Earned Leave',15,1),('LOP','Loss of Pay',365,0)");
  const [[office]] = await conn.query('SELECT COUNT(*) AS n FROM offices');
  // Placeholder coordinates: HR sets the real office on the map after signing in.
  if (!office.n) await conn.query("INSERT INTO offices (name,lat,lng,radius_m) VALUES ('Head Office',17.4474000,78.3762000,100)");

  const { hashPassword } = require('../src/security');
  const { v, date } = require('../src/util');
  for (const [role, code, dept, title] of [['HR', 'HR001', 'Human Resources', 'HR Manager'], ['CEO', 'CEO001', 'Management', 'Chief Executive Officer']]) {
    const [existing] = await conn.query('SELECT id FROM users WHERE role=?', [role]);
    if (existing.length) { console.log(`${role} account already exists.`); continue; }
    const name = await ask(`${role} full name`, `${role}_NAME`, role === 'HR' ? 'HR Admin' : 'Chief Executive');
    const email = v.email(await ask(`${role} email`, `${role}_EMAIL`));
    const password = v.password(await ask(`${role} password (8+ chars, Aa1@)`, `${role}_PASSWORD`));
    await conn.query(
      `INSERT INTO users (emp_code,name,email,password_hash,role,designation,department_id,shift_id,office_id,date_of_joining,must_change_password)
       VALUES (?,?,?,?,?,?,(SELECT id FROM departments WHERE name=?),(SELECT MIN(id) FROM shifts),(SELECT MIN(id) FROM offices),?,0)`,
      [code, name, email, await hashPassword(password), role, title, dept, date()]);
    console.log(`${role} account created: ${email}`);
  }
  await conn.end();
  rl.close();
  require('../src/db').pool.end();
  console.log('Setup complete. Start the app with: npm start');
})().catch((e) => { console.error('Setup failed:', e.message); process.exit(1); });
