const mysql = require('mysql2/promise');
const config = require('./config');
const { offset } = require('./util');

const pool = mysql.createPool({ ...config.db, connectionLimit: 10, dateStrings: true, decimalNumbers: true });
pool.pool.on('connection', (c) => c.query(`SET time_zone = '${offset()}'`));

const query = async (sql, params = []) => (await pool.execute(sql, params))[0];
const one = async (sql, params) => (await query(sql, params))[0] || null;

async function tx(fn) {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const q = async (sql, params = []) => (await conn.execute(sql, params))[0];
    const result = await fn(q);
    await conn.commit();
    return result;
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }
}

module.exports = { pool, query, one, tx };
