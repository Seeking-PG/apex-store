// server.js — APEX Store Backend
require('dotenv').config();
const express = require('express');
const cookieParser = require('cookie-parser');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const rateLimit = require('express-rate-limit');
const multer = require('multer');

const app = express();
const PORT = process.env.PORT || 3001;

// ── MIDDLEWARE ────────────────────────────────────────────────────────────────
app.use(cors({
  origin: true, // Allow all origins so it works smoothly on any network (home, office, VPN)
  credentials: true
}));

app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser());

// Serve static admin panel
app.use('/admin', express.static(path.join(__dirname, 'public/admin'), {
  setHeaders: (res, path) => {
    if (path.endsWith('.html') || path.endsWith('.js') || path.endsWith('.css')) {
      res.set('Cache-Control', 'no-cache, no-store, must-revalidate');
      res.set('Pragma', 'no-cache');
      res.set('Expires', '0');
    }
  }
}));

// Rate limiting for login endpoint
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 10,
  message: { error: 'Too many login attempts. Try again in 15 minutes.' }
});
app.use('/api/admin/login', loginLimiter);

// General API rate limit
const apiLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: 200,
  message: { error: 'Too many requests. Slow down.' }
});
app.use('/api/', apiLimiter);

// ── ROUTES ────────────────────────────────────────────────────────────────────
app.use('/api/admin', require('./routes/admin-auth'));
app.use('/api/products', require('./routes/products'));
app.use('/api/orders', require('./routes/orders'));

// ── IMAGE UPLOAD ──────────────────────────────────────────────────────────────
const { requireAdmin } = require('./middleware/auth');
const UPLOAD_DIR = path.join(__dirname, 'public', 'uploads');
if (!fs.existsSync(UPLOAD_DIR)) fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, UPLOAD_DIR),
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    cb(null, `${Date.now()}-${Math.random().toString(36).slice(2)}${ext}`);
  }
});
const upload = multer({
  storage,
  limits: { fileSize: 5 * 1024 * 1024 }, // 5 MB
  fileFilter: (_req, file, cb) => {
    const allowed = /jpeg|jpg|png|webp|gif|avif/;
    const ok = allowed.test(path.extname(file.originalname).toLowerCase()) &&
                allowed.test(file.mimetype);
    cb(ok ? null : new Error('Only image files are allowed.'), ok);
  }
});

app.post('/api/upload', requireAdmin, upload.single('image'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No image file provided.' });
  const url = `${req.protocol}://${req.get('host')}/uploads/${req.file.filename}`;
  res.json({ success: true, url, filename: req.file.filename });
});

// Serve uploaded images
app.use('/uploads', express.static(UPLOAD_DIR));

// ── DASHBOARD STATS ───────────────────────────────────────────────────────────
const db = require('./db/database');

app.get('/api/admin/dashboard', requireAdmin, (req, res) => {
  const totalProducts  = db.prepare('SELECT COUNT(*) as c FROM products WHERE active = 1').get().c;
  const inStock        = db.prepare('SELECT COUNT(*) as c FROM products WHERE active = 1 AND in_stock = 1').get().c;
  const outOfStock     = db.prepare('SELECT COUNT(*) as c FROM products WHERE active = 1 AND in_stock = 0').get().c;
  const hiddenProducts = db.prepare('SELECT COUNT(*) as c FROM products WHERE active = 0').get().c;
  const totalAdmins    = db.prepare('SELECT COUNT(*) as c FROM admins').get().c;
  const recentActivity = db.prepare(`
    SELECT l.*, a.username FROM activity_log l
    LEFT JOIN admins a ON l.admin_id = a.id
    ORDER BY l.created_at DESC LIMIT 10
  `).all();
  const topCategories = db.prepare(`
    SELECT cat, COUNT(*) as count,
           SUM(CASE WHEN in_stock=1 THEN 1 ELSE 0 END) as in_stock
    FROM products WHERE active=1
    GROUP BY cat ORDER BY count DESC
  `).all();

  res.json({
    stats: { totalProducts, inStock, outOfStock, hiddenProducts, totalAdmins },
    recentActivity,
    topCategories
  });
});

// ── SETTINGS API ──────────────────────────────────────────────────────────────
app.get('/api/settings', (req, res) => {
  try {
    const rows = db.prepare('SELECT key, value FROM settings').all();
    const settings = {};
    rows.forEach(r => settings[r.key] = r.value);
    res.json(settings);
  } catch (e) {
    res.status(500).json({ error: 'Failed to fetch settings' });
  }
});

app.put('/api/admin/settings/:key', requireAdmin, (req, res) => {
  try {
    const key = req.params.key;
    const value = req.body.value || '';
    db.prepare('REPLACE INTO settings (key, value) VALUES (?, ?)').run(key, value);
    
    db.prepare('INSERT INTO activity_log (admin_id, action, detail) VALUES (?, ?, ?)')
      .run(req.admin.userId, 'edit', `Updated setting: ${key}`);

    res.json({ message: 'Setting saved' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to save' });
  }
});

// ── STOREFRONT ────────────────────────────────────────────────────────────────
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'apex-store.html'));
});

// ── CATCH-ALL: serve admin panel ──────────────────────────────────────────────

app.get('/admin*', (req, res) => {
  res.set('Cache-Control', 'no-cache, no-store, must-revalidate');
  res.set('Pragma', 'no-cache');
  res.set('Expires', '0');
  res.sendFile(path.join(__dirname, 'public/admin/index.html'));
});

// ── 404 ───────────────────────────────────────────────────────────────────────
app.use((req, res) => {
  res.status(404).json({ error: 'Route not found.' });
});

// ── ERROR HANDLER ─────────────────────────────────────────────────────────────
app.use((err, req, res, next) => {
  console.error(err.stack);
  res.status(500).json({ error: 'Internal server error.' });
});

// ── START SERVER (after DB is ready) ──────────────────────────────────────────
async function start() {
  // Initialize the database first
  await require('./db/database').init();
  console.log('✅ Database initialized');

  app.listen(PORT, '0.0.0.0', () => {
    const { networkInterfaces } = require('os');
    const nets = networkInterfaces();
    const networkIps = [];
    for (const name of Object.keys(nets)) {
      for (const net of nets[name]) {
        if (net.family === 'IPv4' && !net.internal) networkIps.push(net.address);
      }
    }

    console.log(`\n🚀 APEX Backend running!`);
    console.log(`\n🌐 Localhost:         http://localhost:${PORT}`);
    networkIps.forEach(ip => {
      console.log(`🌍 Network (Anywhere): http://${ip}:${PORT}`);
    });
    console.log(`\n🛡️  Admin Panel:       http://localhost:${PORT}/admin`);
    console.log(`🔑  Admin API:         http://localhost:${PORT}/api/admin\n`);
  });
}

start().catch(err => {
  console.error('❌ Failed to start server:', err);
  process.exit(1);
});

module.exports = app;
