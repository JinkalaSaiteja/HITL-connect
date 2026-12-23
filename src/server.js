const config = require('./config');
const path = require('path');
const express = require('express');
const helmet = require('helmet');
const cookieParser = require('cookie-parser');
const { rateLimit } = require('express-rate-limit');
const { requireAuth } = require('./security');
const reports = require('./reports');

const app = express();
const root = path.join(__dirname, '..');
if (config.trustProxy) app.set('trust proxy', 1);

app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'"], // Leaflet positions tiles with inline styles
      imgSrc: ["'self'", 'data:', 'https://tile.openstreetmap.org'],
      mediaSrc: ["'self'", 'blob:'],
      connectSrc: ["'self'"],
      objectSrc: ["'none'"],
      frameAncestors: ["'none'"],
      upgradeInsecureRequests: config.secureCookie ? [] : null,
    },
  },
  referrerPolicy: { policy: 'strict-origin-when-cross-origin' }, // OSM tiles require a referrer
  hsts: config.secureCookie,
}));
app.use((req, res, next) => { res.set('Permissions-Policy', 'camera=(self), geolocation=(self), microphone=()'); next(); });

const nm = (p) => path.join(root, 'node_modules', p);
app.use('/vendor/face-api.js', (req, res) => res.sendFile(nm('@vladmandic/face-api/dist/face-api.js')));
app.use('/vendor/models', express.static(nm('@vladmandic/face-api/model'), { maxAge: '7d' }));
app.use('/vendor/leaflet', express.static(nm('leaflet/dist'), { maxAge: '7d' }));
app.use('/vendor/font', express.static(nm('@fontsource-variable/plus-jakarta-sans/files'), { maxAge: '30d' }));
app.use(express.static(path.join(root, 'public')));

app.use('/api', rateLimit({ windowMs: 60e3, limit: 600, standardHeaders: true, legacyHeaders: false }));
app.use('/api', express.json({ limit: '50kb' }), cookieParser(), (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  req.body = req.body || {};
  next();
});
app.use('/api/auth', require('./routes/auth'));
const api = express.Router();
api.use(requireAuth);
api.use('/manage', require('./routes/manage'));
api.use(require('./routes/employee'));
app.use('/api', api);
app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));

app.use((err, req, res, next) => {
  if (err.code === 'ER_DUP_ENTRY') return res.status(409).json({ error: 'That record already exists (duplicate code, email or name)' });
  if (err.code === 'ER_ROW_IS_REFERENCED_2') return res.status(409).json({ error: 'It is in use and cannot be deleted' });
  if (err.code === 'ER_NO_REFERENCED_ROW_2') return res.status(400).json({ error: 'Selected item no longer exists' });
  const status = err.status || 500;
  if (status >= 500) console.error(err);
  res.status(status).json({ error: status >= 500 ? 'Something went wrong. Please try again' : err.message });
});

if (require.main === module) {
  reports.schedule();
  app.listen(config.port, () => console.log(`HITL Connect running at ${config.appUrl}`));
}
module.exports = app;
