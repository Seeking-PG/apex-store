# APEX Premium Store — Backend API

A complete Node.js / Express backend for the APEX luxury e-commerce store, powered by an embedded SQLite database (sql.js) — **no native bindings, no external database required**.

---

## 🚀 Quick Start

```bash
# 1. Install dependencies
npm install

# 2. Copy and configure environment variables
cp .env.example .env
#    → Edit .env and set a strong JWT_SECRET before deploying to production

# 3. Start the server
npm start          # production
npm run dev        # development (hot-reload via nodemon)
```

Server starts on **http://localhost:3001** by default.

---

## 📁 Project Structure

```
backend/
├── server.js              # App entry point — middleware, routes, server init
├── .env                   # Environment variables (never commit this)
├── .env.example           # Template for .env
├── apex.db                # SQLite database file (auto-created on first run)
│
├── db/
│   └── database.js        # sql.js wrapper — schema, seeding, DB proxy
│
├── routes/
│   ├── products.js        # Product CRUD + public storefront endpoints
│   ├── orders.js          # Order placement + admin order management
│   └── admin-auth.js      # Admin login/logout, user management
│
├── middleware/
│   └── auth.js            # JWT verification — requireAdmin, requireSuperAdmin
│
└── public/
    ├── admin/
    │   └── index.html     # Full admin panel (single-page app)
    └── uploads/           # Uploaded product images (auto-created)
```

---

## 🔑 Default Credentials

Created automatically on first startup:

| Field    | Value              |
|----------|--------------------|
| Username | `superadmin`       |
| Password | `Admin@Apex2024`   |
| Role     | `superadmin`       |

> ⚠️ **Change the default password immediately in production.**

---

## 🌐 API Reference

### Authentication

| Method | Endpoint                        | Auth       | Description                        |
|--------|---------------------------------|------------|------------------------------------|
| POST   | `/api/admin/login`              | —          | Login → returns JWT + sets cookie  |
| POST   | `/api/admin/logout`             | Admin      | Logout → clears cookie             |
| GET    | `/api/admin/me`                 | Admin      | Get current admin info             |
| GET    | `/api/admin/dashboard`          | Admin      | Dashboard stats                    |
| GET    | `/api/admin/activity`           | Admin      | Activity log (last 50 entries)     |
| GET    | `/api/admin/admins`             | Superadmin | List all admins                    |
| POST   | `/api/admin/admins`             | Superadmin | Create a new admin                 |
| DELETE | `/api/admin/admins/:id`         | Superadmin | Delete an admin                    |
| PUT    | `/api/admin/admins/:id/password`| Admin      | Change password                    |

### Products (Public)

| Method | Endpoint                        | Auth  | Description                                 |
|--------|---------------------------------|-------|---------------------------------------------|
| GET    | `/api/products`                 | —     | List active products (filter/sort/search)   |
| GET    | `/api/products/:id`             | —     | Get a single active product                 |

**Query params for `GET /api/products`:**
`cat`, `search`, `sort` (`price-asc`, `price-desc`, `rating`, `newest`, `featured`), `featured=1`, `bestseller=1`, `in_stock=1`

### Products (Admin)

| Method | Endpoint                           | Auth       | Description                    |
|--------|------------------------------------|------------|--------------------------------|
| GET    | `/api/products/admin/all`          | Admin      | All products incl. hidden      |
| GET    | `/api/products/admin/categories`   | Admin      | All unique categories          |
| POST   | `/api/products`                    | Admin      | Add new product                |
| PUT    | `/api/products/:id`                | Admin      | Update product                 |
| PATCH  | `/api/products/:id/stock`          | Admin      | Update stock status/qty        |
| PATCH  | `/api/products/:id/toggle`         | Admin      | Toggle active/hidden           |
| PATCH  | `/api/products/bulk/stock`         | Admin      | Bulk stock update              |
| DELETE | `/api/products/:id`                | Admin      | Soft delete (hide product)     |
| DELETE | `/api/products/:id/permanent`      | Superadmin | Hard delete                    |

### Orders

| Method | Endpoint                        | Auth       | Description                    |
|--------|---------------------------------|------------|--------------------------------|
| POST   | `/api/orders`                   | —          | Place an order (checkout)      |
| GET    | `/api/orders/:ref`              | —          | Get order by reference code    |
| GET    | `/api/orders`                   | Admin      | List all orders (with stats)   |
| GET    | `/api/orders/admin/:id`         | Admin      | Get order by DB id             |
| PATCH  | `/api/orders/:id/status`        | Admin      | Update order status            |
| DELETE | `/api/orders/:id`               | Superadmin | Delete an order                |

**Order statuses:** `pending` → `confirmed` → `shipped` → `delivered` → `cancelled`

### Image Upload

| Method | Endpoint      | Auth  | Description                              |
|--------|---------------|-------|------------------------------------------|
| POST   | `/api/upload` | Admin | Upload a product image (max 5 MB)        |

Accepted formats: `jpeg`, `jpg`, `png`, `webp`, `gif`, `avif`.  
Returns `{ success, url, filename }` — use `url` as the product `img` field.

---

## 📦 Stock Management

Stock deduction uses **Option B — deduct on admin confirmation**, not on order placement.

| Order transition | Stock effect |
|---|---|
| `pending` → `confirmed` | ✅ `stock_qty` decreases by ordered qty per item. If qty hits `0`, `in_stock` auto-flips to `false` |
| `confirmed` → `shipped` | No change (already deducted) |
| `shipped` → `delivered` | No change |
| `confirmed/shipped/delivered` → `cancelled` | ✅ `stock_qty` is fully restored. `in_stock` auto-flips back to `true` |
| `pending` → `cancelled` | No change (stock was never deducted) |

> All stock updates happen inside a **database transaction** — if anything fails, the whole operation rolls back atomically.

---

## 🛡️ Security


- JWT tokens expire after **8 hours**
- HTTP-only cookies prevent XSS token theft
- Login endpoint is rate-limited to **10 attempts per 15 minutes**
- General API rate limit: **200 requests per minute**
- Superadmin-only endpoints for hard deletes and admin management
- Server-side price calculation on checkout (no client-side price injection)

---

## 🗄️ Database

The app uses **sql.js** (pure JS SQLite — no native build required). The database is persisted to `apex.db` and seeded automatically on first run with:

- 1 superadmin account
- 16 sample luxury products across 9 categories

Tables: `admins`, `products`, `orders`, `activity_log`

---

## ⚙️ Environment Variables

| Variable     | Default                                          | Description              |
|--------------|--------------------------------------------------|--------------------------|
| `PORT`       | `3001`                                           | HTTP server port         |
| `JWT_SECRET` | `apex_super_secret_jwt_key_2024_...`             | JWT signing secret       |
| `NODE_ENV`   | `development`                                    | `development`/`production` |

---

## 🖥️ Admin Panel

Visit **http://localhost:3001/admin** in your browser.

Features:
- 📊 **Dashboard** — live stats (products, stock, admins, category breakdown, activity feed)
- 📦 **Products** — add, edit, delete, show/hide products; toggle stock
- 🔄 **Stock Manager** — bulk stock updates, per-product qty controls
- 👥 **Manage Admins** *(superadmin only)* — create, delete admin accounts
- 📋 **Activity Log** — full audit trail of all admin actions
