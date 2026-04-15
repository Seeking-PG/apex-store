// routes/products.js — Full product management API
const express = require('express');
const router = express.Router();
const db = require('../db/database');
const { requireAdmin } = require('../middleware/auth');

// ── Helper: parse product for API response ─────────────────────────────────────
function parseProduct(p) {
  if (!p) return null;
  const discount = p.discount || 0;
  // Compute original price from discount % if not already stored
  const original = p.original || (discount > 0 ? Math.round(p.price / (1 - discount / 100)) : null);
  return {
    ...p,
    discount,
    original,
    tags: JSON.parse(p.tags || '[]'),
    imgs: JSON.parse(p.imgs || '[]'),
    sizes: JSON.parse(p.sizes || '[]'),
    in_stock: p.in_stock === 1,
    featured: p.featured === 1,
    bestseller: p.bestseller === 1,
    active: p.active === 1
  };
}

// ════════════════════════════════════════════════════════════════════════════════
//  PUBLIC ENDPOINTS (no auth needed — for the storefront)
// ════════════════════════════════════════════════════════════════════════════════

// ── GET /api/products — List all active products ──────────────────────────────
router.get('/', (req, res) => {
  const { cat, search, sort, featured, bestseller, in_stock } = req.query;
  let query = 'SELECT * FROM products WHERE active = 1';
  const params = [];

  if (cat) { query += ' AND cat = ?'; params.push(cat); }
  if (search) {
    query += ' AND (name LIKE ? OR brand LIKE ? OR desc LIKE ?)';
    const s = `%${search}%`;
    params.push(s, s, s);
  }
  if (featured === '1') { query += ' AND featured = 1'; }
  if (bestseller === '1') { query += ' AND bestseller = 1'; }
  if (in_stock === '1') { query += ' AND in_stock = 1'; }

  const sortMap = {
    'price-asc': 'price ASC',
    'price-desc': 'price DESC',
    'rating': 'rating DESC',
    'newest': 'created_at DESC',
    'featured': 'featured DESC, id ASC'
  };
  query += ` ORDER BY ${sortMap[sort] || 'id ASC'}`;

  const products = db.prepare(query).all(...params).map(parseProduct);
  res.json({ products, total: products.length });
});

// NOTE: /admin/all and /admin/categories must be defined BEFORE /:id
// otherwise Express will try to match "admin" as an :id param.

// ── GET /api/products/admin/all — All products including inactive (admin) ─────
router.get('/admin/all', requireAdmin, (req, res) => {
  const { search, cat, in_stock, active } = req.query;
  let query = 'SELECT * FROM products WHERE 1=1';
  const params = [];

  if (search) {
    query += ' AND (name LIKE ? OR brand LIKE ?)';
    const s = `%${search}%`;
    params.push(s, s);
  }
  if (cat) { query += ' AND cat = ?'; params.push(cat); }
  if (in_stock !== undefined) { query += ' AND in_stock = ?'; params.push(in_stock === '1' ? 1 : 0); }
  if (active !== undefined) { query += ' AND active = ?'; params.push(active === '1' ? 1 : 0); }

  query += ' ORDER BY created_at DESC';

  const products = db.prepare(query).all(...params).map(parseProduct);

  // Stats
  const stats = db.prepare(`
    SELECT
      COUNT(*) as total,
      SUM(CASE WHEN in_stock = 1 THEN 1 ELSE 0 END) as in_stock,
      SUM(CASE WHEN in_stock = 0 THEN 1 ELSE 0 END) as out_of_stock,
      SUM(CASE WHEN active = 0 THEN 1 ELSE 0 END) as inactive
    FROM products
  `).get();

  res.json({ products, stats, total: products.length });
});

// ── GET /api/products/admin/categories — All unique categories ────────────────
router.get('/admin/categories', requireAdmin, (req, res) => {
  const cats = db.prepare('SELECT DISTINCT cat, COUNT(*) as count FROM products GROUP BY cat ORDER BY cat').all();
  res.json({ categories: cats });
});

// ── PATCH /api/products/bulk/stock — Bulk stock update (admin) ───────────────
router.patch('/bulk/stock', requireAdmin, (req, res) => {
  const { ids, in_stock } = req.body;
  if (!Array.isArray(ids) || !ids.length) {
    return res.status(400).json({ error: 'ids array is required.' });
  }
  const stockVal = in_stock ? 1 : 0;
  const placeholders = ids.map(() => '?').join(',');
  db.prepare(`UPDATE products SET in_stock = ?, updated_at = datetime("now") WHERE id IN (${placeholders})`).run(stockVal, ...ids);

  db.prepare('INSERT INTO activity_log (admin_id, action, detail) VALUES (?, ?, ?)').run(
    req.admin.id, 'BULK_STOCK_UPDATE',
    `Bulk updated ${ids.length} products to ${stockVal ? 'IN STOCK' : 'OUT OF STOCK'}`
  );

  res.json({ success: true, updated: ids.length, in_stock: stockVal === 1 });
});

// ── GET /api/products/:id — Get single product ───────────────────────────────
router.get('/:id', (req, res) => {
  const product = db.prepare('SELECT * FROM products WHERE id = ? AND active = 1').get(req.params.id);
  if (!product) return res.status(404).json({ error: 'Product not found.' });
  res.json({ product: parseProduct(product) });
});

// ════════════════════════════════════════════════════════════════════════════════
//  ADMIN ENDPOINTS (require auth)
// ════════════════════════════════════════════════════════════════════════════════

// ── POST /api/products — Add new product (admin) ─────────────────────────────
router.post('/', requireAdmin, (req, res) => {
  const {
    name, brand, price, original = null,
    rating = 4.5, reviews = 0, badge = null,
    cat, tags = [], img, imgs = [],
    desc = '', sizes = [],
    in_stock = true, stock_qty = 100,
    featured = false, bestseller = false,
    discount = 0
  } = req.body;

  if (!name || !brand || !price || !cat || !img) {
    return res.status(400).json({ error: 'name, brand, price, cat, and img are required.' });
  }
  if (price <= 0) return res.status(400).json({ error: 'Price must be greater than 0.' });

  // Compute original from discount if not explicitly provided
  const discountPct  = Math.min(99, Math.max(0, parseInt(discount) || 0));
  const originalPrice = original
    ? parseFloat(original)
    : (discountPct > 0 ? Math.round(parseFloat(price) / (1 - discountPct / 100)) : null);

  const result = db.prepare(`
    INSERT INTO products
      (name, brand, price, original, rating, reviews, badge, cat, tags, img, imgs, desc, sizes, in_stock, stock_qty, featured, bestseller, discount)
    VALUES
      (@name, @brand, @price, @original, @rating, @reviews, @badge, @cat, @tags, @img, @imgs, @desc, @sizes, @in_stock, @stock_qty, @featured, @bestseller, @discount)
  `).run({
    name, brand, price: parseFloat(price), original: originalPrice,
    rating: parseFloat(rating), reviews: parseInt(reviews), badge: badge || null, cat,
    tags: JSON.stringify(Array.isArray(tags) ? tags : [tags]),
    img, imgs: JSON.stringify(Array.isArray(imgs) ? imgs : [img]),
    desc,
    sizes: JSON.stringify(Array.isArray(sizes) ? sizes : [sizes]),
    in_stock: in_stock ? 1 : 0, stock_qty: parseInt(stock_qty),
    featured: featured ? 1 : 0, bestseller: bestseller ? 1 : 0,
    discount: discountPct
  });

  db.prepare('INSERT INTO activity_log (admin_id, action, detail) VALUES (?, ?, ?)').run(
    req.admin.id, 'ADD_PRODUCT', `Added product "${name}" (id: ${result.lastInsertRowid})`
  );

  const product = db.prepare('SELECT * FROM products WHERE id = ?').get(result.lastInsertRowid);
  res.status(201).json({ success: true, product: parseProduct(product) });
});

// ── PUT /api/products/:id — Update product (admin) ───────────────────────────
router.put('/:id', requireAdmin, (req, res) => {
  const existing = db.prepare('SELECT * FROM products WHERE id = ?').get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Product not found.' });

  // Handle discount → auto-update original price
  if (req.body.discount !== undefined) {
    const discountPct = Math.min(99, Math.max(0, parseInt(req.body.discount) || 0));
    req.body.discount = discountPct;
    const priceToUse = req.body.price ? parseFloat(req.body.price) : existing.price;
    req.body.original = discountPct > 0
      ? Math.round(priceToUse / (1 - discountPct / 100))
      : null;
  }

  const fields = ['name','brand','price','original','rating','reviews','badge','cat','tags','img','imgs','desc','sizes','in_stock','stock_qty','featured','bestseller','active','discount'];
  const updates = [];
  const values = [];

  for (const f of fields) {
    if (req.body[f] !== undefined) {
      let val = req.body[f];
      if (['tags','imgs','sizes'].includes(f)) val = JSON.stringify(Array.isArray(val) ? val : [val]);
      if (['in_stock','featured','bestseller','active'].includes(f)) val = val ? 1 : 0;
      if (['price','original','rating'].includes(f)) val = val !== null ? parseFloat(val) : null;
      if (['reviews','stock_qty','discount'].includes(f)) val = parseInt(val);
      updates.push(`${f} = ?`);
      values.push(val);
    }
  }

  if (!updates.length) return res.status(400).json({ error: 'No fields to update.' });

  updates.push('updated_at = datetime("now")');
  values.push(req.params.id);

  db.prepare(`UPDATE products SET ${updates.join(', ')} WHERE id = ?`).run(...values);

  db.prepare('INSERT INTO activity_log (admin_id, action, detail) VALUES (?, ?, ?)').run(
    req.admin.id, 'UPDATE_PRODUCT', `Updated product id ${req.params.id}: ${Object.keys(req.body).join(', ')}`
  );

  const product = db.prepare('SELECT * FROM products WHERE id = ?').get(req.params.id);
  res.json({ success: true, product: parseProduct(product) });
});

// ── PATCH /api/products/:id/stock — Toggle in_stock status (admin) ────────────
router.patch('/:id/stock', requireAdmin, (req, res) => {
  const product = db.prepare('SELECT * FROM products WHERE id = ?').get(req.params.id);
  if (!product) return res.status(404).json({ error: 'Product not found.' });

  // Accept explicit value or just toggle
  const newStatus = req.body.in_stock !== undefined ? (req.body.in_stock ? 1 : 0) : (product.in_stock ? 0 : 1);
  const newQty = req.body.stock_qty !== undefined ? parseInt(req.body.stock_qty) : product.stock_qty;

  db.prepare('UPDATE products SET in_stock = ?, stock_qty = ?, updated_at = datetime("now") WHERE id = ?').run(newStatus, newQty, req.params.id);

  db.prepare('INSERT INTO activity_log (admin_id, action, detail) VALUES (?, ?, ?)').run(
    req.admin.id, 'STOCK_UPDATE',
    `Product "${product.name}" (id: ${product.id}) marked as ${newStatus ? 'IN STOCK' : 'OUT OF STOCK'} (qty: ${newQty})`
  );

  res.json({
    success: true,
    id: product.id,
    name: product.name,
    in_stock: newStatus === 1,
    stock_qty: newQty,
    message: `"${product.name}" is now ${newStatus ? 'IN STOCK' : 'OUT OF STOCK'}.`
  });
});

// ── PATCH /api/products/:id/toggle — Toggle active/visible (admin) ────────────
router.patch('/:id/toggle', requireAdmin, (req, res) => {
  const product = db.prepare('SELECT * FROM products WHERE id = ?').get(req.params.id);
  if (!product) return res.status(404).json({ error: 'Product not found.' });

  const newActive = product.active ? 0 : 1;
  db.prepare('UPDATE products SET active = ?, updated_at = datetime("now") WHERE id = ?').run(newActive, req.params.id);

  db.prepare('INSERT INTO activity_log (admin_id, action, detail) VALUES (?, ?, ?)').run(
    req.admin.id, 'TOGGLE_PRODUCT',
    `Product "${product.name}" (id: ${product.id}) ${newActive ? 'ACTIVATED' : 'DEACTIVATED'}`
  );

  res.json({
    success: true,
    id: product.id,
    active: newActive === 1,
    message: `"${product.name}" is now ${newActive ? 'active' : 'hidden'}.`
  });
});

// ── DELETE /api/products/:id/permanent — Hard delete (superadmin) ────────────
// Must be defined BEFORE /:id DELETE to avoid route conflict
router.delete('/:id/permanent', requireAdmin, (req, res) => {
  if (req.admin.role !== 'superadmin') {
    return res.status(403).json({ error: 'Only superadmins can permanently delete products.' });
  }
  const product = db.prepare('SELECT * FROM products WHERE id = ?').get(req.params.id);
  if (!product) return res.status(404).json({ error: 'Product not found.' });

  db.prepare('DELETE FROM products WHERE id = ?').run(req.params.id);

  db.prepare('INSERT INTO activity_log (admin_id, action, detail) VALUES (?, ?, ?)').run(
    req.admin.id, 'HARD_DELETE_PRODUCT', `PERMANENTLY deleted product "${product.name}" (id: ${product.id})`
  );

  res.json({ success: true, message: `"${product.name}" permanently deleted.` });
});

// ── DELETE /api/products/:id — Soft delete (admin) ───────────────────────────
router.delete('/:id', requireAdmin, (req, res) => {
  const product = db.prepare('SELECT * FROM products WHERE id = ?').get(req.params.id);
  if (!product) return res.status(404).json({ error: 'Product not found.' });

  // Soft delete
  db.prepare('UPDATE products SET active = 0, updated_at = datetime("now") WHERE id = ?').run(req.params.id);

  db.prepare('INSERT INTO activity_log (admin_id, action, detail) VALUES (?, ?, ?)').run(
    req.admin.id, 'DELETE_PRODUCT', `Deleted product "${product.name}" (id: ${product.id})`
  );

  res.json({ success: true, message: `"${product.name}" has been removed from the store.` });
});

module.exports = router;
