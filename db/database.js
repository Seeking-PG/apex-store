// db/database.js — SQLite setup with sql.js (pure JavaScript, no native build needed)
const initSqlJs = require('sql.js');
const bcrypt = require('bcryptjs');
const path = require('path');
const fs = require('fs');

const DB_PATH = path.join(__dirname, '..', 'apex.db');

// ── Synchronous-style wrapper around sql.js ───────────────────────────────────
// sql.js is async to initialize but sync for queries — we wrap it to provide
// a better-sqlite3 compatible API: db.prepare(sql).get(...), .all(...), .run(...)

class DatabaseWrapper {
  constructor(sqlDb) {
    this._db = sqlDb;
    this._saveTimer = null;
  }

  // Save DB to disk (debounced)
  _save() {
    if (this._saveTimer) clearTimeout(this._saveTimer);
    this._saveTimer = setTimeout(() => {
      try {
        const data = this._db.export();
        fs.writeFileSync(DB_PATH, Buffer.from(data));
      } catch (e) {
        console.error('DB save error:', e);
      }
    }, 100);
  }

  // Force immediate save
  saveNow() {
    if (this._saveTimer) clearTimeout(this._saveTimer);
    const data = this._db.export();
    fs.writeFileSync(DB_PATH, Buffer.from(data));
  }

  // Execute raw SQL (for schema creation)
  exec(sql) {
    this._db.run(sql);
    this._save();
  }

  // Mimic better-sqlite3's pragma()
  pragma(sql) {
    try {
      this._db.run(`PRAGMA ${sql}`);
    } catch (e) {
      // Some pragmas may not work in sql.js, that's ok
    }
  }

  // Mimic better-sqlite3's prepare() — returns a statement-like object
  prepare(sql) {
    const db = this._db;
    const self = this;

    return {
      // .get(...params) — returns first row as object or undefined
      get(...params) {
        // Handle named params (object) or positional params
        let bindParams;
        if (params.length === 1 && typeof params[0] === 'object' && params[0] !== null && !Array.isArray(params[0])) {
          // Named parameters — prefix keys with @ if not already
          bindParams = {};
          for (const [k, v] of Object.entries(params[0])) {
            bindParams[k.startsWith('@') || k.startsWith('$') || k.startsWith(':') ? k : `@${k}`] = v;
          }
        } else {
          bindParams = params;
        }

        try {
          const stmt = db.prepare(sql);
          if (Array.isArray(bindParams)) {
            stmt.bind(bindParams.length > 0 ? bindParams : undefined);
          } else {
            stmt.bind(bindParams);
          }

          if (stmt.step()) {
            const cols = stmt.getColumnNames();
            const vals = stmt.get();
            stmt.free();
            const row = {};
            cols.forEach((c, i) => row[c] = vals[i]);
            return row;
          }
          stmt.free();
          return undefined;
        } catch (e) {
          // In case of error, try to free statement and rethrow
          throw e;
        }
      },

      // .all(...params) — returns array of row objects
      all(...params) {
        let bindParams;
        if (params.length === 1 && typeof params[0] === 'object' && params[0] !== null && !Array.isArray(params[0])) {
          bindParams = {};
          for (const [k, v] of Object.entries(params[0])) {
            bindParams[k.startsWith('@') || k.startsWith('$') || k.startsWith(':') ? k : `@${k}`] = v;
          }
        } else {
          bindParams = params;
        }

        const results = [];
        try {
          const stmt = db.prepare(sql);
          if (Array.isArray(bindParams)) {
            if (bindParams.length > 0) stmt.bind(bindParams);
          } else {
            stmt.bind(bindParams);
          }

          const cols = stmt.getColumnNames();
          while (stmt.step()) {
            const vals = stmt.get();
            const row = {};
            cols.forEach((c, i) => row[c] = vals[i]);
            results.push(row);
          }
          stmt.free();
        } catch (e) {
          throw e;
        }
        return results;
      },

      // .run(...params) — execute statement and return { changes, lastInsertRowid }
      run(...params) {
        let bindParams;
        if (params.length === 1 && typeof params[0] === 'object' && params[0] !== null && !Array.isArray(params[0])) {
          bindParams = {};
          for (const [k, v] of Object.entries(params[0])) {
            bindParams[k.startsWith('@') || k.startsWith('$') || k.startsWith(':') ? k : `@${k}`] = v;
          }
        } else {
          bindParams = params;
        }

        try {
          const stmt = db.prepare(sql);
          if (Array.isArray(bindParams)) {
            if (bindParams.length > 0) stmt.bind(bindParams);
          } else {
            stmt.bind(bindParams);
          }
          stmt.step();
          stmt.free();

          const changes = db.getRowsModified();
          // Get last insert rowid
          const ridStmt = db.prepare('SELECT last_insert_rowid() as id');
          ridStmt.step();
          const lastInsertRowid = ridStmt.get()[0];
          ridStmt.free();

          self._save();
          return { changes, lastInsertRowid };
        } catch (e) {
          throw e;
        }
      }
    };
  }

  // Mimic better-sqlite3's transaction()
  transaction(fn) {
    const self = this;
    return function(...args) {
      self._db.run('BEGIN');
      try {
        const result = fn(...args);
        self._db.run('COMMIT');
        self._save();
        return result;
      } catch (e) {
        self._db.run('ROLLBACK');
        throw e;
      }
    };
  }
}

// ── Initialize database synchronously using a top-level await pattern ─────────
let db;

function initDB(SQL) {
  let sqlDb;

  // Load existing DB file or create new one
  if (fs.existsSync(DB_PATH)) {
    const buffer = fs.readFileSync(DB_PATH);
    sqlDb = new SQL.Database(buffer);
    console.log('📂 Loaded existing database from', DB_PATH);
  } else {
    sqlDb = new SQL.Database();
    console.log('🆕 Created new database');
  }

  db = new DatabaseWrapper(sqlDb);

  // Enable foreign keys
  db.pragma('foreign_keys = ON');

  // ── SCHEMA ──────────────────────────────────────────────────────────────────
  db.exec(`
    -- Admins table
    CREATE TABLE IF NOT EXISTS admins (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      username    TEXT    NOT NULL UNIQUE,
      email       TEXT    NOT NULL UNIQUE,
      password    TEXT    NOT NULL,
      role        TEXT    NOT NULL DEFAULT 'admin',
      created_at  TEXT    NOT NULL DEFAULT (datetime('now')),
      last_login  TEXT
    );

    -- Products table
    CREATE TABLE IF NOT EXISTS products (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      name        TEXT    NOT NULL,
      brand       TEXT    NOT NULL,
      price       REAL    NOT NULL,
      original    REAL,
      rating      REAL    NOT NULL DEFAULT 4.5,
      reviews     INTEGER NOT NULL DEFAULT 0,
      badge       TEXT,
      cat         TEXT    NOT NULL,
      tags        TEXT    NOT NULL DEFAULT '[]',
      img         TEXT    NOT NULL,
      imgs        TEXT    NOT NULL DEFAULT '[]',
      desc        TEXT    NOT NULL DEFAULT '',
      sizes       TEXT    NOT NULL DEFAULT '[]',
      in_stock    INTEGER NOT NULL DEFAULT 1,
      stock_qty   INTEGER NOT NULL DEFAULT 100,
      featured    INTEGER NOT NULL DEFAULT 0,
      bestseller  INTEGER NOT NULL DEFAULT 0,
      active      INTEGER NOT NULL DEFAULT 1,
      created_at  TEXT    NOT NULL DEFAULT (datetime('now')),
      updated_at  TEXT    NOT NULL DEFAULT (datetime('now'))
    );

    -- Orders table
    CREATE TABLE IF NOT EXISTS orders (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      order_ref   TEXT    NOT NULL UNIQUE,
      customer    TEXT    NOT NULL,
      email       TEXT    NOT NULL,
      total       REAL    NOT NULL,
      status      TEXT    NOT NULL DEFAULT 'pending',
      items       TEXT    NOT NULL,
      created_at  TEXT    NOT NULL DEFAULT (datetime('now'))
    );

    -- Activity log
    CREATE TABLE IF NOT EXISTS activity_log (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      admin_id    INTEGER,
      action      TEXT    NOT NULL,
      detail      TEXT,
      created_at  TEXT    NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (admin_id) REFERENCES admins(id)
    );

    -- Settings
    CREATE TABLE IF NOT EXISTS settings (
      key   TEXT PRIMARY KEY,
      value TEXT
    );
  `);

  // ── SEED DEFAULT SUPERADMIN ─────────────────────────────────────────────────
  const adminExists = db.prepare('SELECT id FROM admins WHERE role = ?').get('superadmin');
  if (!adminExists) {
    const hashed = bcrypt.hashSync('Admin@Apex2024', 10);
    db.prepare('INSERT INTO admins (username, email, password, role) VALUES (?, ?, ?, ?)').run('superadmin', 'admin@apex.store', hashed, 'superadmin');
    console.log('✅ Default superadmin created — username: superadmin | password: Admin@Apex2024');
  }

  // ── SEED PRODUCTS ───────────────────────────────────────────────────────────
  const productCount = db.prepare('SELECT COUNT(*) as c FROM products').get().c;
  if (productCount === 0) {
    const seedProducts = [
      { name:'Noir Leather Tote', brand:'Pelle Milano', price:18500, original:26000, rating:4.9, reviews:342, badge:'sale', cat:'Bags', tags:'["bags","leather","tote"]', img:'https://images.unsplash.com/photo-1548036328-c9fa89d128fa?w=600&q=80', imgs:'["https://images.unsplash.com/photo-1548036328-c9fa89d128fa?w=600&q=80"]', desc:'Full-grain Italian leather. Brass hardware. Interior suede lining.', sizes:'["One Size"]', in_stock:1, featured:1, bestseller:1 },
      { name:'Chronos GMT Watch', brand:'Maison Horologerie', price:85000, original:null, rating:4.8, reviews:89, badge:'new', cat:'Watches', tags:'["watches","luxury","gmt"]', img:'https://images.unsplash.com/photo-1523275335684-37898b6baf30?w=600&q=80', imgs:'["https://images.unsplash.com/photo-1523275335684-37898b6baf30?w=600&q=80"]', desc:'Swiss automatic movement. Sapphire crystal. 42mm titanium case.', sizes:'["One Size"]', in_stock:1, featured:1, bestseller:0 },
      { name:'Cashmere Overcoat — Camel', brand:'Nordic Atelier', price:42000, original:58000, rating:4.7, reviews:156, badge:'sale', cat:'Fashion', tags:'["fashion","cashmere","coat"]', img:'https://images.unsplash.com/photo-1539533018447-63fcce2678e3?w=600&q=80', imgs:'["https://images.unsplash.com/photo-1539533018447-63fcce2678e3?w=600&q=80"]', desc:'100% Mongolian cashmere. Double-faced weave. Fully lined.', sizes:'["XS","S","M","L","XL","XXL"]', in_stock:1, featured:1, bestseller:1 },
      { name:'Diamond Stud Earrings', brand:'Aurum Studio', price:55000, original:null, rating:5.0, reviews:67, badge:'best', cat:'Jewellery', tags:'["jewellery","diamond","earrings"]', img:'https://images.unsplash.com/photo-1617038260897-41a1f14a8ca0?w=600&q=80', imgs:'["https://images.unsplash.com/photo-1617038260897-41a1f14a8ca0?w=600&q=80"]', desc:'0.5ct total weight. F colour, VS1 clarity. 18k white gold settings.', sizes:'["One Size"]', in_stock:1, featured:1, bestseller:0 },
      { name:'Oud & Amber Parfum', brand:'Olfact Paris', price:8900, original:12000, rating:4.9, reviews:203, badge:'hot', cat:'Fragrance', tags:'["fragrance","oud","luxury"]', img:'https://images.unsplash.com/photo-1541643600914-78b084683702?w=600&q=80', imgs:'["https://images.unsplash.com/photo-1541643600914-78b084683702?w=600&q=80"]', desc:'Rare oud from Assam, ambergris, vetiver. Extrait de Parfum.', sizes:'["50ml","100ml"]', in_stock:1, featured:1, bestseller:1 },
      { name:'Oxford Derby Shoes', brand:'Saville & Co', price:24000, original:32000, rating:4.7, reviews:118, badge:'sale', cat:'Footwear', tags:'["shoes","leather","oxford"]', img:'https://images.unsplash.com/photo-1614252369475-531eba835eb1?w=600&q=80', imgs:'["https://images.unsplash.com/photo-1614252369475-531eba835eb1?w=600&q=80"]', desc:'Calf leather. Hand-welted. Leather outsole with rubber heel.', sizes:'["UK6","UK7","UK8","UK9","UK10","UK11"]', in_stock:1, featured:1, bestseller:0 },
      { name:'Polarised Aviator Sunglasses', brand:'Optic Luxe', price:12500, original:null, rating:4.6, reviews:95, badge:'new', cat:'Eyewear', tags:'["eyewear","sunglasses","titanium"]', img:'https://images.unsplash.com/photo-1511499767150-a48a237f0083?w=600&q=80', imgs:'["https://images.unsplash.com/photo-1511499767150-a48a237f0083?w=600&q=80"]', desc:'Ultra-lightweight titanium frame. Polarized sapphire glass.', sizes:'["One Size"]', in_stock:1, featured:1, bestseller:0 },
      { name:'Velvet Blazer — Midnight', brand:'Saville & Co', price:22000, original:30000, rating:4.8, reviews:133, badge:'hot', cat:'Fashion', tags:'["fashion","velvet","blazer"]', img:'https://images.unsplash.com/photo-1594938298603-c8148c4b4a7e?w=600&q=80', imgs:'["https://images.unsplash.com/photo-1594938298603-c8148c4b4a7e?w=600&q=80"]', desc:'Midnight blue crushed velvet. Half-canvas construction. Silk lining.', sizes:'["XS","S","M","L","XL","XXL"]', in_stock:1, featured:0, bestseller:1 },
      { name:'Rose Elixir Serum', brand:'Laboratoire Pur', price:4200, original:5800, rating:4.8, reviews:410, badge:'best', cat:'Beauty', tags:'["skincare","serum","anti-aging"]', img:'https://images.unsplash.com/photo-1608248543803-ba4f8c70ae0b?w=600&q=80', imgs:'["https://images.unsplash.com/photo-1608248543803-ba4f8c70ae0b?w=600&q=80"]', desc:'Rosa damascena extract with hyaluronic acid. Clinical results in 28 days.', sizes:'["30ml","50ml"]', in_stock:1, featured:0, bestseller:0 },
      { name:'Gold Link Bracelet', brand:'Aurum Studio', price:32000, original:null, rating:4.7, reviews:88, badge:'new', cat:'Jewellery', tags:'["bracelet","gold","18k"]', img:'https://images.unsplash.com/photo-1573408301185-9519f94816b5?w=600&q=80', imgs:'["https://images.unsplash.com/photo-1573408301185-9519f94816b5?w=600&q=80"]', desc:'18k solid yellow gold. Cuban link. 7.5 inch length, 8mm wide.', sizes:'["XS","S","M","L"]', in_stock:0, featured:0, bestseller:0 },
      { name:'Ceramic Lamp — Arc', brand:'Studio Forme', price:18000, original:24000, rating:4.5, reviews:62, badge:'sale', cat:'Home', tags:'["lamp","ceramic","home"]', img:'https://images.unsplash.com/photo-1507473885765-e6ed057f782c?w=600&q=80', imgs:'["https://images.unsplash.com/photo-1507473885765-e6ed057f782c?w=600&q=80"]', desc:'Hand-thrown stoneware. Brass fixtures. Each piece signed by artist.', sizes:'["One Size"]', in_stock:1, featured:0, bestseller:0 },
      { name:'Merino Turtleneck', brand:'Nordic Atelier', price:9200, original:null, rating:4.5, reviews:177, badge:'new', cat:'Fashion', tags:'["fashion","merino","knitwear"]', img:'https://images.unsplash.com/photo-1583743814966-8936f5b7be1a?w=600&q=80', imgs:'["https://images.unsplash.com/photo-1583743814966-8936f5b7be1a?w=600&q=80"]', desc:'Extra-fine Merino wool. Barely-there weight with exceptional warmth.', sizes:'["XS","S","M","L","XL"]', in_stock:1, featured:0, bestseller:0 },
      { name:'Aviator Leather Jacket', brand:'Saville & Co', price:38000, original:52000, rating:4.9, reviews:74, badge:'sale', cat:'Fashion', tags:'["fashion","leather","jacket"]', img:'https://images.unsplash.com/photo-1551028719-00167b16eac5?w=600&q=80', imgs:'["https://images.unsplash.com/photo-1551028719-00167b16eac5?w=600&q=80"]', desc:'Distressed lambskin leather. Shearling-lined collar. A forever jacket.', sizes:'["XS","S","M","L","XL"]', in_stock:1, featured:0, bestseller:0 },
      { name:'Eau de Parfum — Blanche', brand:'Olfact Paris', price:6500, original:null, rating:4.7, reviews:228, badge:'new', cat:'Fragrance', tags:'["perfume","floral","luxury"]', img:'https://images.unsplash.com/photo-1541643600914-78b084683702?w=600&q=80', imgs:'["https://images.unsplash.com/photo-1541643600914-78b084683702?w=600&q=80"]', desc:'White flowers, musk, warm sandalwood. The scent of Sunday morning.', sizes:'["30ml","50ml","100ml"]', in_stock:1, featured:0, bestseller:0 },
      { name:'Linen Suit — Summer', brand:'Maison Élite', price:29000, original:38000, rating:4.6, reviews:55, badge:'sale', cat:'Fashion', tags:'["fashion","linen","suit"]', img:'https://images.unsplash.com/photo-1507679799987-c73779587ccf?w=600&q=80', imgs:'["https://images.unsplash.com/photo-1507679799987-c73779587ccf?w=600&q=80"]', desc:'Lightweight Italian linen. Unstructured, unlined. Effortlessly elegant.', sizes:'["XS","S","M","L","XL"]', in_stock:1, featured:0, bestseller:0 },
      { name:'Platform Sneaker — Cloud', brand:'ArtMov Studio', price:14500, original:18000, rating:4.8, reviews:342, badge:'hot', cat:'Footwear', tags:'["sneakers","platform","comfort"]', img:'https://images.unsplash.com/photo-1542291026-7eec264c27ff?w=600&q=80', imgs:'["https://images.unsplash.com/photo-1542291026-7eec264c27ff?w=600&q=80"]', desc:'4cm sculptural EVA sole. Premium leather upper. Worn by artists.', sizes:'["UK6","UK7","UK8","UK9","UK10","UK11"]', in_stock:1, featured:0, bestseller:1 }
    ];

    const insertMany = db.transaction((products) => {
      for (const p of products) {
        db.prepare(`
          INSERT INTO products (name, brand, price, original, rating, reviews, badge, cat, tags, img, imgs, desc, sizes, in_stock, featured, bestseller)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(p.name, p.brand, p.price, p.original, p.rating, p.reviews, p.badge, p.cat, p.tags, p.img, p.imgs, p.desc, p.sizes, p.in_stock, p.featured, p.bestseller);
      }
    });
    insertMany(seedProducts);
    insertMany(seedProducts);
    console.log(`✅ Seeded ${seedProducts.length} products`);
  }

  // ── SEED SETTINGS ───────────────────────────────────────────────────────────
  const sCount = db.prepare('SELECT COUNT(*) as c FROM settings').get().c;
  if (sCount === 0) {
    db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run('contact_number', '');
    console.log('✅ Settings seeded');
  }

  // Save immediately after init
  db.saveNow();
  return db;
}

// ── Async init — export a promise that resolves to the db ──────────────────────
let dbReady;

async function getDB() {
  if (db) return db;
  if (!dbReady) {
    dbReady = initSqlJs().then(SQL => initDB(SQL));
  }
  return dbReady;
}

// We need synchronous access for routes, so we init eagerly
// and export a proxy that waits for init.
// The 'init' property is special — it returns getDB without checking db readiness.
const dbProxy = new Proxy({}, {
  get(target, prop) {
    // Allow access to 'init' even before DB is ready
    if (prop === 'init') return getDB;
    if (!db) throw new Error('Database not initialized yet. Ensure server waits for db.init()');
    return typeof db[prop] === 'function' ? db[prop].bind(db) : db[prop];
  }
});

module.exports = dbProxy;
