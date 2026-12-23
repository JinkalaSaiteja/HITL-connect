// Adds 10 sample employees so the app can be tried immediately. Remove or deactivate them before real use.
const db = require('../src/db');
const sec = require('../src/security');

const PEOPLE = [
  ['Aarav Sharma', 'Engineering', 'Senior Software Engineer', 95000],
  ['Diya Reddy', 'Engineering', 'Software Engineer', 70000],
  ['Vihaan Patel', 'Engineering', 'QA Engineer', 62000],
  ['Ananya Iyer', 'Engineering', 'UI/UX Designer', 68000],
  ['Arjun Nair', 'Sales', 'Sales Executive', 55000],
  ['Ishita Gupta', 'Sales', 'Account Manager', 72000],
  ['Kabir Singh', 'Marketing', 'Marketing Specialist', 60000],
  ['Meera Krishnan', 'Finance', 'Accountant', 58000],
  ['Rohan Verma', 'Operations', 'Operations Lead', 78000],
  ['Sneha Rao', 'Operations', 'Support Associate', 45000],
];

(async () => {
  const password = sec.tempPassword();
  const hash = await sec.hashPassword(password);
  let added = 0;
  for (const [i, [name, dept, title, salary]] of PEOPLE.entries()) {
    const code = `EMP${String(i + 1).padStart(3, '0')}`;
    const r = await db.query(
      `INSERT IGNORE INTO users (emp_code,name,email,password_hash,role,designation,department_id,shift_id,office_id,date_of_joining,monthly_salary)
       VALUES (?,?,?,?,'EMPLOYEE',?,(SELECT id FROM departments WHERE name=?),(SELECT MIN(id) FROM shifts),(SELECT MIN(id) FROM offices),CURDATE(),?)`,
      [code, name, `${name.split(' ')[0].toLowerCase()}@demo.example`, hash, title, dept, salary]);
    added += r.affectedRows;
  }
  console.log(added
    ? `Added ${added} demo employees (EMP001-EMP010). Temporary password for all of them: ${password}`
    : 'Demo employees already exist. Use "Reset password" in Employees if you need a new password.');
  await db.pool.end();
})().catch((e) => { console.error(e.message); process.exit(1); });
