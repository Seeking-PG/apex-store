// routes/admin-auth.js — Admin login / logout / manage admins
const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const router = express.Router();
const db = require('../db/database');
const { requireAdmin, requireSuperAdmin, JWT_SECRET } = require('../middleware/auth');

// ── POST /api/admin/login ─────────────────────────────────────────────────────
router.post('/login', (req, res) => {
  const { username, password } = req.body;
  if (!username || !password) {
    return res.status(400).json({ error: 'Username and password are required.' });
  }

  const admin = db.prepare('SELECT * FROM admins WHERE username = ? OR email = ?').get(username, username);
  if (!admin) return res.status(401).json({ error: 'Invalid credentials.' });

  const valid = bcrypt.compareSync(password, admin.password);
  if (!valid) return res.status(401).json({ error: 'Invalid credentials.' });

  // Update last login
  db.prepare('UPDATE admins SET last_login = datetime("now") WHERE id = ?').run(admin.id);

  // Log activity
  db.prepare('INSERT INTO activity_log (admin_id, action, detail) VALUES (?, ?, ?)').run(
    admin.id, 'LOGIN', `Admin "${admin.username}" logged in`
  );

  const token = jwt.sign({ id: admin.id, role: admin.role }, JWT_SECRET, { expiresIn: '8h' });

  res.cookie('apex_admin_token', token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'strict',
    maxAge: 8 * 60 * 60 * 1000 // 8 hours
  });

  res.json({
    success: true,
    admin: { id: admin.id, username: admin.username, email: admin.email, role: admin.role },
    token // also send in body for API clients
  });
});

// ── POST /api/admin/logout ────────────────────────────────────────────────────
router.post('/logout', requireAdmin, (req, res) => {
  db.prepare('INSERT INTO activity_log (admin_id, action, detail) VALUES (?, ?, ?)').run(
    req.admin.id, 'LOGOUT', `Admin "${req.admin.username}" logged out`
  );
  res.clearCookie('apex_admin_token');
  res.json({ success: true, message: 'Logged out.' });
});

// ── GET /api/admin/me ─────────────────────────────────────────────────────────
router.get('/me', requireAdmin, (req, res) => {
  res.json({ admin: req.admin });
});

// ── GET /api/admin/admins — List all admins (superadmin only) ─────────────────
router.get('/admins', requireSuperAdmin, (req, res) => {
  const admins = db.prepare('SELECT id, username, email, role, created_at, last_login FROM admins ORDER BY created_at DESC').all();
  res.json({ admins });
});

// ── POST /api/admin/admins — Create new admin (superadmin only) ───────────────
router.post('/admins', requireSuperAdmin, (req, res) => {
  const { username, email, password, role = 'admin' } = req.body;
  if (!username || !email || !password) {
    return res.status(400).json({ error: 'username, email, and password are required.' });
  }
  if (!['admin', 'superadmin'].includes(role)) {
    return res.status(400).json({ error: 'Role must be "admin" or "superadmin".' });
  }
  const existing = db.prepare('SELECT id FROM admins WHERE username = ? OR email = ?').get(username, email);
  if (existing) return res.status(409).json({ error: 'Username or email already exists.' });

  const hashed = bcrypt.hashSync(password, 10);
  const result = db.prepare('INSERT INTO admins (username, email, password, role) VALUES (?, ?, ?, ?)').run(username, email, hashed, role);

  db.prepare('INSERT INTO activity_log (admin_id, action, detail) VALUES (?, ?, ?)').run(
    req.admin.id, 'CREATE_ADMIN', `Created admin "${username}" with role "${role}"`
  );

  res.status(201).json({ success: true, id: result.lastInsertRowid, username, email, role });
});

// ── DELETE /api/admin/admins/:id — Delete admin (superadmin only) ─────────────
router.delete('/admins/:id', requireSuperAdmin, (req, res) => {
  const { id } = req.params;
  if (parseInt(id) === req.admin.id) {
    return res.status(400).json({ error: 'You cannot delete your own account.' });
  }
  const admin = db.prepare('SELECT username FROM admins WHERE id = ?').get(id);
  if (!admin) return res.status(404).json({ error: 'Admin not found.' });

  db.prepare('DELETE FROM admins WHERE id = ?').run(id);
  db.prepare('INSERT INTO activity_log (admin_id, action, detail) VALUES (?, ?, ?)').run(
    req.admin.id, 'DELETE_ADMIN', `Deleted admin "${admin.username}"`
  );
  res.json({ success: true, message: `Admin "${admin.username}" deleted.` });
});

// ── PUT /api/admin/admins/:id/password — Change password ─────────────────────
router.put('/admins/:id/password', requireAdmin, (req, res) => {
  const { id } = req.params;
  // Admins can only change own password; superadmin can change any
  if (req.admin.role !== 'superadmin' && parseInt(id) !== req.admin.id) {
    return res.status(403).json({ error: 'Forbidden.' });
  }
  const { newPassword } = req.body;
  if (!newPassword || newPassword.length < 6) {
    return res.status(400).json({ error: 'Password must be at least 6 characters.' });
  }
  const hashed = bcrypt.hashSync(newPassword, 10);
  db.prepare('UPDATE admins SET password = ? WHERE id = ?').run(hashed, id);
  db.prepare('INSERT INTO activity_log (admin_id, action, detail) VALUES (?, ?, ?)').run(
    req.admin.id, 'CHANGE_PASSWORD', `Changed password for admin id ${id}`
  );
  res.json({ success: true, message: 'Password updated.' });
});

// ── GET /api/admin/activity — Recent activity log (admin only) ────────────────
router.get('/activity', requireAdmin, (req, res) => {
  const limit = parseInt(req.query.limit) || 50;
  const logs = db.prepare(`
    SELECT l.*, a.username FROM activity_log l
    LEFT JOIN admins a ON l.admin_id = a.id
    ORDER BY l.created_at DESC LIMIT ?
  `).all(limit);
  res.json({ logs });
});

module.exports = router;
