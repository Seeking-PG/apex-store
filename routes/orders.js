// routes/orders.js — Order management API
const express = require('express');
const router  = express.Router();
const db      = require('../db/database');
const { requireAdmin } = require('../middleware/auth');

// ── Helper: generate a short order reference ──────────────────────────────────
function genRef() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  return 'APX-' + Array.from({ length: 8 }, () => chars[Math.floor(Math.random() * chars.length)]).join('');
}

// ════════════════════════════════════════════════════════════════════════════════
//  PUBLIC ENDPOINTS
// ════════════════════════════════════════════════════════════════════════════════

// ── POST /api/orders — Place a new order (storefront checkout) ────────────────
router.post('/', (req, res) => {
  const { customer, email, items } = req.body;

  if (!customer || !email || !Array.isArray(items) || !items.length) {
    return res.status(400).json({ error: 'customer, email, and items[] are required.' });
  }

  // Validate email format
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ error: 'Invalid email address.' });
  }

  // Verify every product exists and is active
  for (const item of items) {
    if (!item.id || !item.qty || item.qty < 1) {
      return res.status(400).json({ error: 'Each item must have id and qty >= 1.' });
    }
    const product = db.prepare('SELECT id, name, price, in_stock, active FROM products WHERE id = ? AND active = 1').get(item.id);
    if (!product) {
      return res.status(400).json({ error: `Product id ${item.id} is not available.` });
    }
    if (!product.in_stock) {
      return res.status(400).json({ error: `"${product.name}" is out of stock.` });
    }
    // Attach price from DB to prevent client-side price manipulation
    item.price = product.price;
    item.name  = product.name;
  }

  // Calculate total server-side
  const total = items.reduce((sum, i) => sum + i.price * i.qty, 0);

  let order_ref;
  let attempts = 0;
  do {
    order_ref = genRef();
    attempts++;
  } while (attempts < 10 && db.prepare('SELECT id FROM orders WHERE order_ref = ?').get(order_ref));

  const result = db.prepare(`
    INSERT INTO orders (order_ref, customer, email, total, status, items)
    VALUES (?, ?, ?, ?, 'pending', ?)
  `).run(order_ref, customer.trim(), email.trim().toLowerCase(), total, JSON.stringify(items));

  const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(result.lastInsertRowid);
  res.status(201).json({
    success: true,
    order_ref,
    total,
    message: `Thank you, ${customer.trim()}! Your order ${order_ref} is confirmed.`,
    order: parseOrder(order)
  });
});

// ── GET /api/orders/:ref — Get order by reference (for order confirmation) ────
router.get('/:ref', (req, res) => {
  const order = db.prepare('SELECT * FROM orders WHERE order_ref = ?').get(req.params.ref.toUpperCase());
  if (!order) return res.status(404).json({ error: 'Order not found.' });
  res.json({ order: parseOrder(order) });
});

// ════════════════════════════════════════════════════════════════════════════════
//  ADMIN ENDPOINTS
// ════════════════════════════════════════════════════════════════════════════════

// ── GET /api/orders — List all orders (admin) ────────────────────────────────
router.get('/', requireAdmin, (req, res) => {
  const { status, search, limit = 50, offset = 0 } = req.query;
  let query = 'SELECT * FROM orders WHERE 1=1';
  const params = [];

  if (status) { query += ' AND status = ?'; params.push(status); }
  if (search) {
    query += ' AND (order_ref LIKE ? OR customer LIKE ? OR email LIKE ?)';
    const s = `%${search}%`;
    params.push(s, s, s);
  }
  query += ' ORDER BY created_at DESC LIMIT ? OFFSET ?';
  params.push(parseInt(limit), parseInt(offset));

  const orders = db.prepare(query).all(...params).map(parseOrder);
  const total  = db.prepare('SELECT COUNT(*) as c FROM orders').get().c;

  const stats = db.prepare(`
    SELECT
      COUNT(*) as total,
      SUM(CASE WHEN status='pending'   THEN 1 ELSE 0 END) as pending,
      SUM(CASE WHEN status='confirmed' THEN 1 ELSE 0 END) as confirmed,
      SUM(CASE WHEN status='shipped'   THEN 1 ELSE 0 END) as shipped,
      SUM(CASE WHEN status='delivered' THEN 1 ELSE 0 END) as delivered,
      SUM(CASE WHEN status='cancelled' THEN 1 ELSE 0 END) as cancelled,
      COALESCE(SUM(total), 0) as revenue
    FROM orders
  `).get();

  res.json({ orders, total, stats });
});

// ── GET /api/orders/admin/:id — Get single order by DB id (admin) ─────────────
router.get('/admin/:id', requireAdmin, (req, res) => {
  const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(req.params.id);
  if (!order) return res.status(404).json({ error: 'Order not found.' });
  res.json({ order: parseOrder(order) });
});

// ── PATCH /api/orders/:id/status — Update order status (admin) ───────────────
//
//  Stock logic (Option B — deduct on confirm, restore on cancel):
//
//    pending  → confirmed  : deduct stock_qty per item; auto-flip in_stock=0 if qty hits 0
//    confirmed→ cancelled  : restore stock_qty; re-flip in_stock=1 if qty was 0
//    shipped  → cancelled  : same restore
//    delivered→ cancelled  : same restore
//    * any other transition: no stock change
//
router.patch('/:id/status', requireAdmin, (req, res) => {
  const { status: newStatus } = req.body;
  const allowed = ['pending', 'confirmed', 'shipped', 'delivered', 'cancelled'];
  if (!allowed.includes(newStatus)) {
    return res.status(400).json({ error: `Status must be one of: ${allowed.join(', ')}.` });
  }

  const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(req.params.id);
  if (!order) return res.status(404).json({ error: 'Order not found.' });

  const oldStatus = order.status;

  // Prevent no-op
  if (oldStatus === newStatus) {
    return res.status(400).json({ error: `Order is already "${newStatus}".` });
  }

  // States where stock has already been deducted
  const STOCK_DEDUCTED_STATES = ['confirmed', 'shipped', 'delivered'];

  const items = typeof order.items === 'string' ? JSON.parse(order.items) : order.items;

  // Wrap everything in a single atomic transaction
  const applyStatusChange = db.transaction(() => {
    // ── DEDUCT stock: pending → confirmed ──────────────────────────────────────
    if (oldStatus === 'pending' && newStatus === 'confirmed') {
      for (const item of items) {
        const product = db.prepare('SELECT id, name, stock_qty, in_stock FROM products WHERE id = ?').get(item.id);
        if (!product) continue; // product may have been deleted — skip gracefully

        const newQty = Math.max(0, product.stock_qty - item.qty);
        const newInStock = newQty > 0 ? 1 : 0;

        db.prepare(`
          UPDATE products
          SET stock_qty = ?, in_stock = ?, updated_at = datetime('now')
          WHERE id = ?
        `).run(newQty, newInStock, item.id);
      }
    }

    // ── RESTORE stock: confirmed/shipped/delivered → cancelled ─────────────────
    if (STOCK_DEDUCTED_STATES.includes(oldStatus) && newStatus === 'cancelled') {
      for (const item of items) {
        const product = db.prepare('SELECT id, name, stock_qty FROM products WHERE id = ?').get(item.id);
        if (!product) continue;

        const newQty = product.stock_qty + item.qty;

        db.prepare(`
          UPDATE products
          SET stock_qty = ?, in_stock = 1, updated_at = datetime('now')
          WHERE id = ?
        `).run(newQty, item.id);
      }
    }

    // ── Update order status ────────────────────────────────────────────────────
    db.prepare('UPDATE orders SET status = ? WHERE id = ?').run(newStatus, req.params.id);

    db.prepare('INSERT INTO activity_log (admin_id, action, detail) VALUES (?, ?, ?)').run(
      req.admin.id, 'UPDATE_ORDER',
      `Order ${order.order_ref}: "${oldStatus}" → "${newStatus}"` +
      (newStatus === 'confirmed' ? ` — stock deducted for ${items.length} item(s)` : '') +
      (newStatus === 'cancelled' && STOCK_DEDUCTED_STATES.includes(oldStatus) ? ` — stock restored for ${items.length} item(s)` : '')
    );
  });

  try {
    applyStatusChange();
  } catch (err) {
    console.error('Status update failed:', err);
    return res.status(500).json({ error: 'Failed to update order status. Transaction rolled back.' });
  }

  const updated = db.prepare('SELECT * FROM orders WHERE id = ?').get(req.params.id);
  res.json({ success: true, order: parseOrder(updated) });
});

// ── DELETE /api/orders/:id — Cancel/delete order (superadmin) ─────────────────
router.delete('/:id', requireAdmin, (req, res) => {
  if (req.admin.role !== 'superadmin') {
    return res.status(403).json({ error: 'Only superadmins can delete orders.' });
  }
  const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(req.params.id);
  if (!order) return res.status(404).json({ error: 'Order not found.' });

  db.prepare('DELETE FROM orders WHERE id = ?').run(req.params.id);

  db.prepare('INSERT INTO activity_log (admin_id, action, detail) VALUES (?, ?, ?)').run(
    req.admin.id, 'DELETE_ORDER', `Deleted order ${order.order_ref} (customer: ${order.customer})`
  );

  res.json({ success: true, message: `Order ${order.order_ref} deleted.` });
});

// ── Helper ────────────────────────────────────────────────────────────────────
function parseOrder(o) {
  if (!o) return null;
  return {
    ...o,
    items: typeof o.items === 'string' ? JSON.parse(o.items) : o.items
  };
}

module.exports = router;
