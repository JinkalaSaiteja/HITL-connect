require('dotenv').config({ path: require('path').join(__dirname, '..', '.env'), quiet: true });
const env = process.env;
// All attendance dates/times are in the company's time zone.
env.TZ = env.APP_TZ || 'Asia/Kolkata';

const production = env.NODE_ENV === 'production';
if (!/^[0-9a-f]{64}$/i.test(env.FACE_KEY || '')) {
  throw new Error('FACE_KEY must be 64 hex characters. Run "npm run setup" to generate .env');
}

module.exports = {
  production,
  port: Number(env.PORT || 3000),
  appUrl: env.APP_URL || `http://localhost:${env.PORT || 3000}`,
  secureCookie: env.COOKIE_SECURE ? env.COOKIE_SECURE === 'true' : production,
  trustProxy: env.TRUST_PROXY === 'true',
  faceKey: Buffer.from(env.FACE_KEY, 'hex'),
  db: {
    host: env.DB_HOST || '127.0.0.1',
    port: Number(env.DB_PORT || 3306),
    user: env.DB_USER || 'root',
    password: env.DB_PASSWORD || '',
    database: env.DB_NAME || 'hitl_connect',
    // MySQL 8 password exchange: allowed without TLS only when the database is on this computer.
    // For a database on another server set DB_SSL=true.
    ...(env.DB_SSL === 'true' ? { ssl: {} } : {}),
    allowPublicKeyRetrieval: ['127.0.0.1', 'localhost', '::1'].includes(env.DB_HOST || '127.0.0.1'),
  },
  smtp: env.SMTP_HOST ? {
    host: env.SMTP_HOST,
    port: Number(env.SMTP_PORT || 587),
    secure: env.SMTP_PORT === '465',
    auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASSWORD } : undefined,
  } : null,
  mailFrom: env.MAIL_FROM || 'HITL Connect <no-reply@hitlconnect.local>',
};
