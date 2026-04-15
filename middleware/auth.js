// middleware/auth.js — JWT verification middleware
const jwt = require('jsonwebtoken');
const db = require('../db/database');

const JWT_SECRET = process.env.JWT_SECRET || 'apex_super_secret_jwt_key_2024_change_in_production';

// ── Verify any valid admin token ──────────────────────────────────────────────
function requireAdmin(req, res, next) {
  const token = req.cookies?.apex_admin_token || req.headers['authorization']?.split(' ')[1];
  if (!token) {
    return res.status(401).json({ error: 'Access denied. No token provided.' });
  }
  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    const admin = db.prepare('SELECT id, username, email, role FROM admins WHERE id = ?').get(decoded.id);
    if (!admin) return res.status(401).json({ error: 'Admin not found.' });
    req.admin = admin;
    next();
  } catch {
    return res.status(401).json({ error: 'Invalid or expired token.' });
  }
}

// ── Superadmin only ───────────────────────────────────────────────────────────
function requireSuperAdmin(req, res, next) {
  requireAdmin(req, res, () => {
    if (req.admin.role !== 'superadmin') {
      return res.status(403).json({ error: 'Forbidden. Superadmin access only.' });
    }
    next();
  });
}

module.exports = { requireAdmin, requireSuperAdmin, JWT_SECRET };
