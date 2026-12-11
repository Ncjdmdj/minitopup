'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const express = require('express');
const cors = require('cors');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const multer = require('multer');

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const SECRET_KEY = process.env.MINISHOP_SECRET_KEY || 'minishop-dev-secret-change-me';
const PLATFORM_SHOP_USERNAME = process.env.PLATFORM_SHOP_USERNAME || 'demo';

const app = express();
app.use(cors({ origin: true, credentials: true }));
app.use(express.json({ limit: '15mb' }));
app.use(express.urlencoded({ extended: true }));

const uploadMem = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });

// ---------------------------------------------------------------------------
// In-memory store (seeded on boot)
// ---------------------------------------------------------------------------
let nextIds = {
  user: 1,
  shop: 1,
  category: 1,
  product: 1,
  order: 1,
  orderItem: 1,
  customer: 1,
  setting: 1,
  backup: 1,
  activity: 1,
};

const db = {
  users: [],
  shops: [],
  categories: [],
  products: [],
  orders: [],
  customers: [],
  settings: [],
  backups: [],
  activities: [],
  uploadedFiles: new Map(), // filename -> { buffer, mime }
  generatedBackups: new Map(), // filename -> { content, mime }
  unknownAttempts: new Map(),
};

const nowIso = () => new Date().toISOString();
const slugify = (s) => String(s || '').toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'item';

function hashPassword(pw) {
  return bcrypt.hashSync(String(pw || ''), 8);
}
function verifyPassword(pw, hash) {
  if (!hash) return false;
  return bcrypt.compareSync(String(pw || ''), hash);
}
function signToken(payload, expiresIn = '7d') {
  return jwt.sign(payload, SECRET_KEY, { expiresIn });
}
function verifyToken(token) {
  return jwt.verify(token, SECRET_KEY);
}

function logActivity(action, description, shopId = null, user = null) {
  db.activities.unshift({
    id: nextIds.activity++,
    shop_id: shopId,
    user_id: user ? user.id : null,
    username: user ? user.username : 'system',
    action,
    description,
    created_at: nowIso(),
  });
  if (db.activities.length > 500) db.activities.length = 500;
}

function isShopExpired(shop) {
  if (!shop || !shop.expires_at) return false;
  return new Date(shop.expires_at).getTime() < Date.now();
}

function serializeShop(shop, includePrivate = false) {
  const out = {
    id: shop.id,
    username: shop.username,
    shop_name: shop.shop_name,
    logo: shop.logo,
    banner: shop.banner,
    bio: shop.bio,
    description: shop.description,
    slideshow: shop.slideshow || [],
    social_media: shop.social_media || {},
    theme: shop.theme || {},
    currency: shop.currency || 'USD',
    status: shop.status || 'active',
    max_products: shop.max_products ?? null,
    max_categories: shop.max_categories ?? null,
    plan: shop.plan || '',
    plan_price: shop.plan_price || 0,
    plan_discount: shop.plan_discount || 0,
    plan_started_at: shop.plan_started_at || null,
    contact: shop.contact || '',
    created_at: shop.created_at,
  };
  if (includePrivate) {
    out.aba_settings = shop.aba_settings || {};
    out.telegram_settings = shop.telegram_settings || {};
    out.expires_at = shop.expires_at || null;
    out.reseller_id = shop.reseller_id ?? null;
  }
  return out;
}

function serializeProduct(p) {
  const cat = db.categories.find((c) => c.id === p.category_id);
  return {
    id: p.id,
    shop_id: p.shop_id,
    category_id: p.category_id,
    name: p.name,
    description: p.description || '',
    price: Number(p.price || 0),
    sale_price: p.sale_price !== null && p.sale_price !== undefined ? Number(p.sale_price) : null,
    quantity: Number(p.quantity || 0),
    images: p.images || [],
    custom_attributes: p.custom_attributes || [],
    variations: p.variations || [],
    metadata: p.metadata || {},
    featured: Boolean(p.featured),
    status: p.status || 'active',
    created_at: p.created_at,
    category_name: cat ? cat.name : null,
  };
}

function serializeOrder(o) {
  const shop = db.shops.find((s) => s.id === o.shop_id);
  return {
    ...o,
    shop_name: shop ? shop.shop_name : null,
    shop_username: shop ? shop.username : null,
    items: o.items || [],
  };
}

function serializeCustomer(c) {
  const { password_hash, ...rest } = c;
  return rest;
}

function seedDatabase() {
  const adminUsername = process.env.DEFAULT_ADMIN_USERNAME || 'admin';
  const adminPassword = process.env.DEFAULT_ADMIN_PASSWORD || 'ChangeMe123!';
  const adminEmail = process.env.DEFAULT_ADMIN_EMAIL || 'admin@example.com';

  db.users.push({
    id: nextIds.user++,
    username: adminUsername,
    email: adminEmail,
    password_hash: hashPassword(adminPassword),
    role: 'admin',
    shop_id: null,
    status: 'active',
    referral_code: null,
    commission_rate: 0,
    discount_max: 1.0,
    promo_discount: 0,
    commission_paid: 'not_yet',
    commission_paid_at: null,
    login_failed_count: 0,
    login_locked_count: 0,
    login_locked_until: null,
    created_at: nowIso(),
  });

  const demoShop = {
    id: nextIds.shop++,
    username: 'demo',
    shop_name: 'Demo Fashion Store',
    logo: '/uploads/demo/logo.jpg',
    banner: '/uploads/demo/banner1.jpg',
    bio: 'Your friendly neighbourhood demo shop for trying the Mini Shop platform.',
    description: 'Welcome to our demo store! Browse our products, pick your favourites, and experience the full checkout flow with ABA Pay (sandbox mode).',
    slideshow: ['/uploads/demo/banner1.jpg', '/uploads/demo/banner2.jpg'],
    social_media: {
      facebook: 'https://facebook.com/demostore',
      instagram: 'https://instagram.com/demostore',
      telegram: 'https://t.me/your_telegram',
      tiktok: 'https://tiktok.com/@demostore',
      youtube: '',
      whatsapp: '',
      twitter: '',
    },
    theme: { primary: '#6366f1', secondary: '#ec4899', font_family: 'Inter' },
    aba_settings: { profile_id: 'demo_sandbox', secret_key: 'demo_secret', test_mode: true },
    telegram_settings: {
      bot_token: process.env.TELEGRAM_BOT_TOKEN || '',
      chat_id: '',
      enabled: false,
      profile_id: 'DEMO-8842',
      secret_key: 'sec_demo_9911',
      linked_chats: [],
      mini_welcome_km: 'សូមស្វាគមន៍មកកាន់ Demo Fashion Store!',
      mini_welcome_en: 'Welcome to Demo Fashion Store!',
    },
    currency: 'USD',
    status: 'active',
    expires_at: null,
    max_products: null,
    max_categories: null,
    plan: 'premium',
    plan_price: 99.99,
    plan_discount: 0,
    plan_started_at: nowIso(),
    reseller_id: null,
    contact: 'Phnom Penh, Cambodia | Telegram: @your_telegram',
    created_at: nowIso(),
  };
  db.shops.push(demoShop);

  db.users.push({
    id: nextIds.user++,
    username: 'demo',
    email: 'demo@minishop.com',
    password_hash: hashPassword('demo123'),
    role: 'shop_owner',
    shop_id: demoShop.id,
    status: 'active',
    referral_code: null,
    commission_rate: 0,
    discount_max: 1.0,
    promo_discount: 0,
    commission_paid: 'not_yet',
    commission_paid_at: null,
    login_failed_count: 0,
    login_locked_count: 0,
    login_locked_until: null,
    created_at: nowIso(),
  });

  db.users.push({
    id: nextIds.user++,
    username: 'reseller1',
    email: 'reseller@minishop.com',
    password_hash: hashPassword('reseller123'),
    role: 'reseller',
    shop_id: null,
    status: 'active',
    referral_code: 'PROMO10',
    commission_rate: 15,
    discount_max: 2.0,
    promo_discount: 1.0,
    commission_paid: 'not_yet',
    commission_paid_at: null,
    login_failed_count: 0,
    login_locked_count: 0,
    login_locked_until: null,
    created_at: nowIso(),
  });

  const catMen = { id: nextIds.category++, shop_id: demoShop.id, name: 'Men', slug: 'men', parent_id: null, image: '', sort_order: 1 };
  const catWomen = { id: nextIds.category++, shop_id: demoShop.id, name: 'Women', slug: 'women', parent_id: null, image: '', sort_order: 2 };
  const catAccessories = { id: nextIds.category++, shop_id: demoShop.id, name: 'Accessories', slug: 'accessories', parent_id: null, image: '', sort_order: 3 };
  db.categories.push(catMen, catWomen, catAccessories);

  db.products.push(
    {
      id: nextIds.product++,
      shop_id: demoShop.id,
      category_id: catMen.id,
      name: 'Classic White T-Shirt',
      description: 'Soft cotton t-shirt, perfect for everyday wear. Available in multiple sizes.',
      price: 12.0,
      sale_price: 9.99,
      quantity: 100,
      featured: true,
      images: ['/uploads/demo/tshirt.jpg', '/uploads/demo/tshirt2.jpg'],
      custom_attributes: [
        { name: 'material', label: 'Material', type: 'text', value: '100% Cotton', options: '', required: false },
        { name: 'color', label: 'Color', type: 'color', value: '#ffffff', options: 'White,Black,Blue', required: true },
        { name: 'size', label: 'Size', type: 'select', value: '', options: 'S,M,L,XL', required: true },
      ],
      variations: [
        { attrs: { size: 'S' }, price: 9.99, quantity: 30, sku: 'TS-W-S' },
        { attrs: { size: 'M' }, price: 9.99, quantity: 40, sku: 'TS-W-M' },
        { attrs: { size: 'L' }, price: 9.99, quantity: 30, sku: 'TS-W-L' },
      ],
      metadata: {},
      status: 'active',
      created_at: nowIso(),
    },
    {
      id: nextIds.product++,
      shop_id: demoShop.id,
      category_id: catWomen.id,
      name: 'Summer Floral Dress',
      description: 'Light and breezy floral dress for the summer season.',
      price: 29.99,
      sale_price: null,
      quantity: 50,
      featured: true,
      images: ['/uploads/demo/dress.jpg'],
      custom_attributes: [
        { name: 'material', label: 'Material', type: 'text', value: 'Polyester Blend', options: '', required: false },
        { name: 'size', label: 'Size', type: 'select', value: '', options: 'XS,S,M,L', required: true },
      ],
      variations: [],
      metadata: {},
      status: 'active',
      created_at: nowIso(),
    },
    {
      id: nextIds.product++,
      shop_id: demoShop.id,
      category_id: catAccessories.id,
      name: 'Leather Crossbody Bag',
      description: 'Premium PU leather crossbody bag with adjustable strap.',
      price: 19.99,
      sale_price: 15.99,
      quantity: 25,
      featured: false,
      images: ['/uploads/demo/bag.jpg'],
      custom_attributes: [
        { name: 'color', label: 'Color', type: 'color', value: '#8b4513', options: 'Brown,Black', required: true },
      ],
      variations: [],
      metadata: {},
      status: 'active',
      created_at: nowIso(),
    },
    {
      id: nextIds.product++,
      shop_id: demoShop.id,
      category_id: catMen.id,
      name: 'Denim Jacket',
      description: 'Classic denim jacket with a modern fit.',
      price: 39.99,
      sale_price: null,
      quantity: 15,
      featured: false,
      images: ['/uploads/demo/jacket.jpg'],
      custom_attributes: [
        { name: 'size', label: 'Size', type: 'select', value: '', options: 'M,L,XL,XXL', required: true },
      ],
      variations: [],
      metadata: {},
      status: 'active',
      created_at: nowIso(),
    }
  );

  // Seed a sample customer & paid order so reports/charts are populated on boot
  const sampleCust = {
    id: nextIds.customer++,
    shop_id: demoShop.id,
    first_name: 'Sok',
    last_name: 'Dara',
    gender: 'male',
    name: 'Sok Dara',
    username: 'sokdara',
    phone: '+855 12 345 678',
    email: 'sokdara@example.com',
    password_hash: hashPassword('1234'),
    telegram: '@sokdara',
    telegram_username: 'sokdara',
    telegram_phone: '+855 12 345 678',
    telegram_id: null,
    address: 'St. 271, Phnom Penh',
    city: 'Phnom Penh',
    country: 'Cambodia',
    notes: 'Demo customer account',
    created_at: nowIso(),
  };
  db.customers.push(sampleCust);

  const sampleOrder = {
    id: nextIds.order++,
    shop_id: demoShop.id,
    customer_id: sampleCust.id,
    order_number: 'ORD10001',
    customer_name: 'Sok Dara',
    customer_email: 'sokdara@example.com',
    customer_phone: '+855 12 345 678',
    customer_telegram: '@sokdara',
    customer_address: 'St. 271',
    customer_city: 'Phnom Penh',
    customer_country: 'Cambodia',
    customer_note: '',
    items_total: 25.98,
    shipping_fee: 0,
    discount: 0,
    total: 25.98,
    currency: 'USD',
    payment_method: 'khqr',
    payment_status: 'paid',
    transaction_id: 'MSDEMO1001',
    order_status: 'delivered',
    receipt_url: '/uploads/receipts/receipt_ORD10001.html',
    created_at: nowIso(),
    paid_at: nowIso(),
    items: [
      { id: nextIds.orderItem++, order_id: 1, product_id: 1, product_name: 'Classic White T-Shirt', price: 9.99, quantity: 1, variations: { size: 'M', color: 'White' } },
      { id: nextIds.orderItem++, order_id: 1, product_id: 3, product_name: 'Leather Crossbody Bag', price: 15.99, quantity: 1, variations: { color: 'Brown' } },
    ],
  };
  db.orders.push(sampleOrder);
  logActivity('seed', 'Initialized demo store, admin, and reseller seed data', demoShop.id);
}

seedDatabase();

// ---------------------------------------------------------------------------
// Auth middlewares
// ---------------------------------------------------------------------------
function extractToken(req) {
  const h = req.headers.authorization || '';
  if (h.startsWith('Bearer ')) return h.slice(7).trim();
  return null;
}

function authUser(req, res, next) {
  const token = extractToken(req);
  if (!token) return res.status(401).json({ detail: 'Not authenticated' });
  try {
    const payload = verifyToken(token);
    if (payload.role === 'customer') return res.status(401).json({ detail: 'Invalid token role' });
    const user = db.users.find((u) => String(u.id) === String(payload.sub));
    if (!user || user.status !== 'active') return res.status(401).json({ detail: 'User not found or inactive' });
    req.user = user;
    next();
  } catch {
    return res.status(401).json({ detail: 'Invalid or expired token' });
  }
}

function authAdmin(req, res, next) {
  authUser(req, res, () => {
    if (req.user.role !== 'admin') return res.status(403).json({ detail: 'Admin privileges required' });
    next();
  });
}

function authCustomer(req, res, next) {
  const token = extractToken(req);
  if (!token) return res.status(401).json({ detail: 'Not authenticated' });
  try {
    const payload = verifyToken(token);
    if (payload.role !== 'customer') return res.status(401).json({ detail: 'Customer account required' });
    const customer = db.customers.find((c) => String(c.id) === String(payload.sub));
    if (!customer) return res.status(401).json({ detail: 'Customer not found' });
    req.customer = customer;
    next();
  } catch {
    return res.status(401).json({ detail: 'Invalid or expired token' });
  }
}

function hasShopAccess(shopId, user) {
  if (user.role === 'admin') return true;
  return Number(user.shop_id) === Number(shopId);
}

// ---------------------------------------------------------------------------
// SVG Demo / QR / Receipt generators
// ---------------------------------------------------------------------------
const DEMO_IMAGES = {
  'banner1.jpg': { w: 1200, h: 420, c1: '#6366f1', c2: '#8b5cf6', title: 'Demo Fashion Store', sub: 'Summer Sale — Up to 50% Off' },
  'banner2.jpg': { w: 1200, h: 420, c1: '#ec4899', c2: '#f97316', title: 'New Arrivals', sub: 'Shop the latest collection' },
  'logo.jpg': { w: 240, h: 240, c1: '#4f46e5', c2: '#ec4899', title: 'DF', sub: 'DEMO' },
  'tshirt.jpg': { w: 600, h: 600, c1: '#60a5fa', c2: '#3b82f6', title: 'Classic White T-Shirt', sub: '100% Cotton' },
  'tshirt2.jpg': { w: 600, h: 600, c1: '#34d399', c2: '#10b981', title: 'T-Shirt Back View', sub: 'Comfort Fit' },
  'dress.jpg': { w: 600, h: 600, c1: '#f472b6', c2: '#ec4899', title: 'Summer Floral Dress', sub: 'Breezy Collection' },
  'bag.jpg': { w: 600, h: 600, c1: '#a8a29e', c2: '#78716c', title: 'Crossbody Bag', sub: 'Premium PU Leather' },
  'jacket.jpg': { w: 600, h: 600, c1: '#818cf8', c2: '#4f46e5', title: 'Denim Jacket', sub: 'Modern Fit' },
};

function makeDemoSvg(spec) {
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${spec.w}" height="${spec.h}" viewBox="0 0 ${spec.w} ${spec.h}">
  <defs>
    <linearGradient id="g" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="${spec.c1}"/>
      <stop offset="100%" stop-color="${spec.c2}"/>
    </linearGradient>
  </defs>
  <rect width="100%" height="100%" fill="url(#g)"/>
  <circle cx="${spec.w * 0.15}" cy="${spec.h * 0.25}" r="${Math.min(spec.w, spec.h) * 0.22}" fill="#ffffff" fill-opacity="0.1"/>
  <circle cx="${spec.w * 0.85}" cy="${spec.h * 0.8}" r="${Math.min(spec.w, spec.h) * 0.28}" fill="#ffffff" fill-opacity="0.1"/>
  <text x="50%" y="48%" text-anchor="middle" fill="#ffffff" font-family="Inter,system-ui,sans-serif" font-weight="800" font-size="${Math.round(spec.h * 0.11)}">${esc(spec.title)}</text>
  <text x="50%" y="62%" text-anchor="middle" fill="#ffffff" fill-opacity="0.88" font-family="Inter,system-ui,sans-serif" font-weight="600" font-size="${Math.round(spec.h * 0.055)}">${esc(spec.sub)}</text>
</svg>`;
}

function makeDeterministicQrSvg(seedText) {
  const hash = crypto.createHash('sha256').update(String(seedText || 'minishop')).digest();
  const size = 21;
  const cell = 10;
  const pad = 16;
  const total = size * cell + pad * 2;
  let rects = '';

  const isFinder = (r, c) =>
    (r < 7 && c < 7) || (r < 7 && c >= size - 7) || (r >= size - 7 && c < 7);

  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      let dark = false;
      if (isFinder(r, c)) {
        const lr = r >= size - 7 ? r - (size - 7) : r;
        const lc = c >= size - 7 ? c - (size - 7) : c;
        dark = lr === 0 || lr === 6 || lc === 0 || lc === 6 || (lr >= 2 && lr <= 4 && lc >= 2 && lc <= 4);
      } else {
        const idx = (r * size + c) % hash.length;
        dark = ((hash[idx] >> ((r + c) % 8)) & 1) === 1;
      }
      if (dark) {
        rects += `<rect x="${pad + c * cell}" y="${pad + r * cell}" width="${cell}" height="${cell}" fill="#111827"/>`;
      }
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${total}" height="${total}" viewBox="0 0 ${total} ${total}"><rect width="100%" height="100%" fill="#ffffff"/>${rects}</svg>`;
}

function makeReceiptHtml(order, shop) {
  const primary = (shop?.theme?.primary) || '#6366f1';
  const rows = (order.items || []).map((i) =>
    `<tr><td>${i.product_name}</td><td>${i.quantity}</td><td>$${Number(i.price).toFixed(2)}</td><td>$${(Number(i.price) * Number(i.quantity)).toFixed(2)}</td></tr>`
  ).join('');
  return `<!doctype html><html><head><meta charset="utf-8"><title>Receipt #${order.order_number}</title>
<style>body{font-family:system-ui,sans-serif;background:#f8fafc;padding:32px;color:#0f172a}.card{max-width:640px;margin:auto;background:#fff;border-radius:16px;overflow:hidden;box-shadow:0 4px 20px rgba(0,0,0,.08)}.hd{background:${primary};color:#fff;padding:24px}.bd{padding:24px}table{width:100%;border-collapse:collapse;margin:16px 0}th,td{padding:10px;border-bottom:1px solid #e2e8f0;text-align:left}th{font-size:12px;text-transform:uppercase;color:#64748b}.tot{font-size:20px;font-weight:800;text-align:right;margin-top:12px}</style>
</head><body><div class="card"><div class="hd"><h1 style="margin:0">${shop?.shop_name || 'Mini Shop'}</h1><p style="margin:6px 0 0">Invoice #${order.order_number}</p></div>
<div class="bd"><p><strong>Customer:</strong> ${order.customer_name || 'Walk-in'} (${order.customer_phone || '-'})</p>
<p><strong>Status:</strong> ${String(order.payment_status || 'pending').toUpperCase()} · ${order.order_status}</p>
<table><thead><tr><th>Item</th><th>Qty</th><th>Price</th><th>Total</th></tr></thead><tbody>${rows}</tbody></table>
<div class="tot">Total: $${Number(order.total || 0).toFixed(2)} ${order.currency || 'USD'}</div>
</div></div></body></html>`;
}

// ---------------------------------------------------------------------------
// Static & generated uploads / backups routes
// ---------------------------------------------------------------------------
app.get('/uploads/demo/:name', (req, res) => {
  const spec = DEMO_IMAGES[req.params.name] || { w: 600, h: 600, c1: '#6366f1', c2: '#ec4899', title: req.params.name, sub: 'Mini Shop' };
  res.setHeader('Content-Type', 'image/svg+xml');
  res.send(makeDemoSvg(spec));
});

app.get('/uploads/qr/:file', (req, res) => {
  res.setHeader('Content-Type', 'image/svg+xml');
  res.send(makeDeterministicQrSvg(req.params.file));
});

app.get('/uploads/receipts/:file', (req, res) => {
  const match = req.params.file.match(/receipt_([^.]+)/);
  const orderNumber = match ? match[1] : '';
  const order = db.orders.find((o) => o.order_number === orderNumber) || db.orders[0];
  const shop = order ? db.shops.find((s) => s.id === order.shop_id) : db.shops[0];
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.send(makeReceiptHtml(order || { order_number: orderNumber, total: 0, items: [] }, shop));
});

app.get('/uploads/:filename', (req, res) => {
  const file = db.uploadedFiles.get(req.params.filename);
  if (file) {
    res.setHeader('Content-Type', file.mime || 'application/octet-stream');
    return res.send(file.buffer);
  }
  res.setHeader('Content-Type', 'image/svg+xml');
  return res.send(makeDemoSvg({ w: 400, h: 400, c1: '#94a3b8', c2: '#64748b', title: 'Image', sub: req.params.filename }));
});

app.get('/backups/:filename', (req, res) => {
  const b = db.generatedBackups.get(req.params.filename);
  if (!b) return res.status(404).json({ detail: 'Backup file not found' });
  res.setHeader('Content-Type', b.mime);
  res.setHeader('Content-Disposition', `attachment; filename="${req.params.filename}"`);
  return res.send(b.content);
});

// ---------------------------------------------------------------------------
// API Health
// ---------------------------------------------------------------------------
app.get('/api/health', (req, res) => res.json({ status: 'ok' }));

// ---------------------------------------------------------------------------
// Auth Routes (/api/auth)
// ---------------------------------------------------------------------------
const MAX_FAILED = 3;
const BASE_LOCK_MIN = 5;

function attemptLogin(username, password) {
  const ident = String(username || '').trim();
  const user = db.users.find((u) => u.username === ident || u.email === ident);
  const now = Date.now();

  if (!user) {
    const key = ident.toLowerCase();
    const ent = db.unknownAttempts.get(key) || { count: 0, locked_until: 0, level: 0 };
    db.unknownAttempts.set(key, ent);
    if (ent.locked_until && now < ent.locked_until) {
      const wait = Math.ceil((ent.locked_until - now) / 1000);
      const err = new Error(`Too many failed attempts. Account is locked — try again in ${Math.ceil(wait / 60)} min.`);
      err.status = 429;
      throw err;
    }
    ent.count += 1;
    if (ent.count >= MAX_FAILED) {
      ent.level += 1;
      const mins = BASE_LOCK_MIN * ent.level;
      ent.locked_until = now + mins * 60000;
      ent.count = 0;
      const err = new Error(`Too many failed attempts. Account locked for ${mins} minutes — try again later.`);
      err.status = 429;
      throw err;
    }
    const rem = MAX_FAILED - ent.count;
    const err = new Error(`Invalid username or password — ${rem} attempt(s) left.`);
    err.status = 401;
    throw err;
  }

  if (user.login_locked_until && new Date(user.login_locked_until).getTime() > now) {
    const wait = Math.ceil((new Date(user.login_locked_until).getTime() - now) / 1000);
    const err = new Error(`Too many failed attempts. Account is locked — try again in ${Math.ceil(wait / 60)} min.`);
    err.status = 429;
    throw err;
  }

  if (!verifyPassword(password, user.password_hash)) {
    user.login_failed_count = (user.login_failed_count || 0) + 1;
    if (user.login_failed_count >= MAX_FAILED) {
      user.login_locked_count = (user.login_locked_count || 0) + 1;
      const mins = BASE_LOCK_MIN * user.login_locked_count;
      user.login_locked_until = new Date(now + mins * 60000).toISOString();
      user.login_failed_count = 0;
      const err = new Error(`Too many failed attempts. Account locked for ${mins} minutes — try again later.`);
      err.status = 429;
      throw err;
    }
    const rem = MAX_FAILED - user.login_failed_count;
    const err = new Error(`Invalid username or password — ${rem} attempt(s) left.`);
    err.status = 401;
    throw err;
  }

  user.login_failed_count = 0;
  user.login_locked_until = null;
  return user;
}

app.post('/api/auth/login', (req, res) => {
  try {
    const user = attemptLogin(req.body.username, req.body.password);
    if (user.status !== 'active') {
      return res.status(403).json({ detail: 'Account is suspended.' });
    }
    const token = signToken({ sub: String(user.id), role: user.role });
    logActivity('login', `${user.username} logged in`, user.shop_id, user);
    return res.json({
      access_token: token,
      token_type: 'bearer',
      user: { id: user.id, username: user.username, email: user.email, role: user.role, shop_id: user.shop_id, status: user.status },
    });
  } catch (e) {
    return res.status(e.status || 401).json({ detail: e.message });
  }
});

app.post('/api/auth/login/oauth2', (req, res) => {
  try {
    const user = attemptLogin(req.body.username, req.body.password);
    const token = signToken({ sub: String(user.id), role: user.role });
    return res.json({ access_token: token, token_type: 'bearer' });
  } catch (e) {
    return res.status(e.status || 401).json({ detail: e.message });
  }
});

app.post('/api/auth/register', authAdmin, (req, res) => {
  const { username, email = '', password, role = 'shop_owner', shop_id = null, shop_username, shop_name } = req.body;
  if (!username || !password) return res.status(400).json({ detail: 'Username and password are required' });
  if (db.users.some((u) => u.username === username)) return res.status(400).json({ detail: 'Username already exists' });

  let targetShopId = shop_id ? Number(shop_id) : null;
  if (shop_username || shop_name) {
    let shop = db.shops.find((s) => s.username === shop_username);
    if (!shop && shop_username) {
      shop = {
        id: nextIds.shop++,
        username: shop_username,
        shop_name: shop_name || shop_username,
        logo: '', banner: '', bio: '', description: '', slideshow: [], social_media: {},
        theme: { primary: '#6366f1', secondary: '#ec4899', font_family: 'Inter' },
        aba_settings: { profile_id: 'demo_sandbox', secret_key: 'demo_secret', test_mode: true },
        telegram_settings: {}, currency: 'USD', status: 'active',
        plan: 'starter', plan_price: 0, plan_discount: 0, created_at: nowIso(),
      };
      db.shops.push(shop);
    }
    if (shop) targetShopId = shop.id;
  }

  const user = {
    id: nextIds.user++,
    username,
    email,
    password_hash: hashPassword(password),
    role: ['admin', 'shop_owner', 'staff'].includes(role) ? role : 'shop_owner',
    shop_id: targetShopId,
    status: 'active',
    created_at: nowIso(),
  };
  db.users.push(user);
  logActivity('create_user', `Admin created user ${user.username} (role=${user.role})`, targetShopId, req.user);
  const token = signToken({ sub: String(user.id), role: user.role });
  return res.json({
    access_token: token,
    token_type: 'bearer',
    user: { id: user.id, username: user.username, email: user.email, role: user.role, shop_id: user.shop_id, status: user.status },
  });
});

app.post('/api/auth/change-password', authUser, (req, res) => {
  const { current_password, new_password } = req.body;
  if (!verifyPassword(current_password, req.user.password_hash)) {
    return res.status(400).json({ detail: 'Current password is incorrect' });
  }
  if (!new_password || new_password.length < 4) {
    return res.status(400).json({ detail: 'New password must be at least 4 characters' });
  }
  req.user.password_hash = hashPassword(new_password);
  return res.json({ ok: true, detail: 'Password updated' });
});

app.get('/api/auth/me', authUser, (req, res) => {
  const u = req.user;
  res.json({ id: u.id, username: u.username, email: u.email, role: u.role, shop_id: u.shop_id, status: u.status });
});

app.get('/api/auth/users', authAdmin, (req, res) => {
  res.json(db.users.map((u) => {
    const s = db.shops.find((sh) => sh.id === u.shop_id);
    return {
      id: u.id, username: u.username, email: u.email, role: u.role,
      shop_id: u.shop_id, shop_name: s ? s.shop_name : null, status: u.status, created_at: u.created_at,
    };
  }));
});

app.put('/api/auth/users/:user_id', authAdmin, (req, res) => {
  const u = db.users.find((x) => x.id === Number(req.params.user_id));
  if (!u) return res.status(404).json({ detail: 'User not found' });
  if (req.body.email !== undefined) u.email = req.body.email;
  if (req.body.role !== undefined) u.role = req.body.role;
  if (req.body.shop_id !== undefined) u.shop_id = req.body.shop_id ? Number(req.body.shop_id) : null;
  if (req.body.status !== undefined) u.status = req.body.status;
  if (req.body.password) u.password_hash = hashPassword(req.body.password);
  logActivity('update_user', `Admin updated user ${u.username}`, u.shop_id, req.user);
  return res.json({ ok: true });
});

app.delete('/api/auth/users/:user_id', authAdmin, (req, res) => {
  const idx = db.users.findIndex((x) => x.id === Number(req.params.user_id));
  if (idx === -1) return res.status(404).json({ detail: 'User not found' });
  if (db.users[idx].id === req.user.id) return res.status(400).json({ detail: 'You cannot delete your own admin account' });
  db.users.splice(idx, 1);
  return res.json({ ok: true });
});

app.post('/api/auth/telegram/mini/login', (req, res) => {
  const shopId = Number(req.body.shop_id || 1);
  let cust = db.customers.find((c) => c.shop_id === shopId);
  if (!cust) {
    cust = {
      id: nextIds.customer++, shop_id: shopId, first_name: 'Telegram', last_name: 'User',
      name: 'Telegram User', username: `tg_user_${Date.now()}`, phone: '', email: '',
      password_hash: '', telegram: '@telegram_user', telegram_id: 10001, created_at: nowIso(),
    };
    db.customers.push(cust);
  }
  const token = signToken({ sub: String(cust.id), role: 'customer', shop_id: shopId });
  return res.json({ access_token: token, token_type: 'bearer', customer: serializeCustomer(cust) });
});

app.post('/api/auth/telegram/request-code', (req, res) => {
  res.status(400).json({ detail: 'Telegram Bot token is not configured in this local preview. Please use username/password sign in.' });
});
app.post('/api/auth/telegram/verify-code', (req, res) => {
  res.status(400).json({ detail: 'No verification code requested.' });
});
app.post('/api/auth/telegram/login', (req, res) => {
  res.status(400).json({ detail: 'Telegram login widget is not configured in this local preview.' });
});
app.get('/api/auth/telegram/me', authCustomer, (req, res) => res.json(serializeCustomer(req.customer)));

// ---------------------------------------------------------------------------
// Shops Routes (/api/shops)
// ---------------------------------------------------------------------------
app.get('/api/shops', authAdmin, (req, res) => {
  const out = db.shops.map((s) => ({
    ...serializeShop(s, true),
    product_count: db.products.filter((p) => p.shop_id === s.id).length,
    category_count: db.categories.filter((c) => c.shop_id === s.id).length,
    order_count: db.orders.filter((o) => o.shop_id === s.id).length,
    user_count: db.users.filter((u) => u.shop_id === s.id).length,
  }));
  res.json(out);
});

app.get('/api/shops/public/:shop_id', (req, res) => {
  const shop = db.shops.find((s) => s.id === Number(req.params.shop_id));
  if (!shop || shop.status !== 'active' || isShopExpired(shop)) {
    return res.status(404).json({ detail: 'Shop not found or unavailable' });
  }
  res.json(serializeShop(shop, false));
});

app.get('/api/shops/:shop_id/detail', authUser, (req, res) => {
  const shopId = Number(req.params.shop_id);
  if (!hasShopAccess(shopId, req.user)) return res.status(403).json({ detail: 'Access denied' });
  const shop = db.shops.find((s) => s.id === shopId);
  if (!shop) return res.status(404).json({ detail: 'Shop not found' });
  res.json({
    ...serializeShop(shop, true),
    product_count: db.products.filter((p) => p.shop_id === shop.id).length,
    category_count: db.categories.filter((c) => c.shop_id === shop.id).length,
    order_count: db.orders.filter((o) => o.shop_id === shop.id).length,
    user_count: db.users.filter((u) => u.shop_id === shop.id).length,
  });
});

app.get('/api/shops/:shop_id/owner', authUser, (req, res) => {
  const shopId = Number(req.params.shop_id);
  const is_owner = Number(req.user.shop_id) === shopId && ['shop_owner', 'staff'].includes(req.user.role);
  res.json({ shop_id: shopId, is_owner, role: req.user.role });
});

app.get('/api/shops/:username/mini', (req, res) => {
  const shop = db.shops.find((s) => s.username === req.params.username);
  if (!shop || shop.status !== 'active' || isShopExpired(shop)) {
    return res.status(404).json({ detail: 'Shop not found' });
  }
  const d = serializeShop(shop, false);
  const tg = shop.telegram_settings || {};
  d.welcome_km = tg.mini_welcome_km || '';
  d.welcome_en = tg.mini_welcome_en || '';
  d.mini_banner = tg.mini_banner || shop.banner || (shop.slideshow && shop.slideshow[0]) || '';
  res.json(d);
});

app.get('/api/shops/:username/qr', (req, res) => {
  const shop = db.shops.find((s) => s.username === req.params.username);
  if (!shop || shop.status !== 'active' || isShopExpired(shop)) {
    return res.status(404).json({ detail: 'Shop not found' });
  }
  const target = req.query.url || `/${shop.username}`;
  res.setHeader('Content-Type', 'image/svg+xml');
  res.send(makeDeterministicQrSvg(target));
});

app.get('/api/shops/:username', (req, res) => {
  const shop = db.shops.find((s) => s.username === req.params.username);
  if (!shop || shop.status !== 'active' || isShopExpired(shop)) {
    return res.status(404).json({ detail: 'Shop not found' });
  }
  const d = serializeShop(shop, false);
  const aba = shop.aba_settings || {};
  d.payment_configured = Boolean((aba.profile_id || '').trim() && (aba.secret_key || '').trim());
  const tg = shop.telegram_settings || {};
  d.telegram_login_enabled = Boolean((tg.bot_token || '').trim());
  d.telegram_bot_username = tg.bot_username || null;
  res.json(d);
});

app.post('/api/shops', authAdmin, (req, res) => {
  const { username, shop_name, currency = 'USD', email = '', password = 'demo123' } = req.body;
  if (!username) return res.status(400).json({ detail: 'Username is required' });
  if (db.shops.some((s) => s.username === username)) return res.status(400).json({ detail: 'Shop username already exists' });
  const shop = {
    id: nextIds.shop++,
    username,
    shop_name: shop_name || username,
    logo: '', banner: '', bio: '', description: '', slideshow: [], social_media: {},
    theme: { primary: '#6366f1', secondary: '#ec4899', font_family: 'Inter' },
    aba_settings: { profile_id: 'demo_sandbox', secret_key: 'demo_secret', test_mode: true },
    telegram_settings: { profile_id: `SHOP-${Date.now().toString().slice(-4)}`, secret_key: 'sec_demo', linked_chats: [] },
    currency, status: 'active', plan: 'starter', plan_price: 0, plan_discount: 0, created_at: nowIso(),
  };
  db.shops.push(shop);
  db.users.push({
    id: nextIds.user++, username, email, password_hash: hashPassword(password),
    role: 'shop_owner', shop_id: shop.id, status: 'active', created_at: nowIso(),
  });
  logActivity('create_shop', `Admin created shop ${shop.username}`, shop.id, req.user);
  res.json(serializeShop(shop, true));
});

app.put('/api/shops/:shop_id/update', authUser, (req, res) => {
  const shopId = Number(req.params.shop_id);
  if (!hasShopAccess(shopId, req.user)) return res.status(403).json({ detail: 'Access denied' });
  const shop = db.shops.find((s) => s.id === shopId);
  if (!shop) return res.status(404).json({ detail: 'Shop not found' });

  for (const k of ['shop_name', 'username', 'logo', 'banner', 'bio', 'description', 'currency', 'contact', 'status', 'slideshow', 'social_media', 'theme', 'aba_settings', 'telegram_settings']) {
    if (req.body[k] !== undefined && req.body[k] !== null) shop[k] = req.body[k];
  }
  logActivity('update_shop', `${req.user.username} updated shop ${shop.username}`, shop.id, req.user);
  res.json(serializeShop(shop, true));
});

app.put('/api/shops/:shop_id/status', authAdmin, (req, res) => {
  const shop = db.shops.find((s) => s.id === Number(req.params.shop_id));
  if (!shop) return res.status(404).json({ detail: 'Shop not found' });
  if (req.body.status) shop.status = req.body.status;
  logActivity('shop_status', `Admin set shop ${shop.username} status=${shop.status}`, shop.id, req.user);
  res.json(serializeShop(shop, true));
});

app.delete('/api/shops/:shop_id', authAdmin, (req, res) => {
  const idx = db.shops.findIndex((s) => s.id === Number(req.params.shop_id));
  if (idx === -1) return res.status(404).json({ detail: 'Shop not found' });
  db.shops.splice(idx, 1);
  res.json({ ok: true });
});

app.post('/api/shops/:shop_id/set-expiry', authAdmin, (req, res) => {
  const shop = db.shops.find((s) => s.id === Number(req.params.shop_id));
  if (!shop) return res.status(404).json({ detail: 'Shop not found' });
  const days = Number(req.body.days || 0);
  if (days < 0) return res.status(400).json({ detail: 'Days cannot be negative' });
  if (days === 0) shop.expires_at = null;
  else {
    const base = shop.expires_at && new Date(shop.expires_at).getTime() > Date.now() ? new Date(shop.expires_at).getTime() : Date.now();
    shop.expires_at = new Date(base + days * 86400000).toISOString();
  }
  res.json(serializeShop(shop, true));
});

app.post('/api/shops/:shop_id/set-limits', authAdmin, (req, res) => {
  const shop = db.shops.find((s) => s.id === Number(req.params.shop_id));
  if (!shop) return res.status(404).json({ detail: 'Shop not found' });
  if (req.body.max_products !== undefined) shop.max_products = Number(req.body.max_products) > 0 ? Number(req.body.max_products) : null;
  if (req.body.max_categories !== undefined) shop.max_categories = Number(req.body.max_categories) > 0 ? Number(req.body.max_categories) : null;
  res.json(serializeShop(shop, true));
});

// ---------------------------------------------------------------------------
// Plans & Resellers (/api/plans)
// ---------------------------------------------------------------------------
const PLANS = {
  starter: { name: 'Starter', price: 9.99, days: 30, max_products: 20, max_categories: 10, free: true, offer_ends: '2026-09-07' },
  growth: { name: 'Growth', price: 55.99, days: 180, max_products: 50, max_categories: 20 },
  premium: { name: 'Premium', price: 99.99, days: 365, max_products: 200, max_categories: 30 },
};

app.get('/api/plans', (req, res) => {
  res.json(Object.entries(PLANS).map(([id, v]) => ({ id, ...v })));
});

app.post('/api/plans/register', (req, res) => {
  const username = String(req.body.username || '').trim().toLowerCase();
  const password = req.body.password;
  if (!username || !password) return res.status(400).json({ detail: 'Username and password are required' });
  if (db.shops.some((s) => s.username === username) || db.users.some((u) => u.username === username)) {
    return res.status(400).json({ detail: 'Username already exists' });
  }
  const planId = String(req.body.plan || 'starter').trim().toLowerCase();
  const plan = PLANS[planId];
  if (!plan) return res.status(400).json({ detail: 'Invalid plan' });

  let reseller = null;
  const ref = String(req.body.referral_code || '').trim().toLowerCase();
  if (ref) {
    reseller = db.users.find((u) => u.role === 'reseller' && (u.referral_code || '').toLowerCase() === ref);
    if (!reseller) return res.status(400).json({ detail: 'Invalid referral code' });
  }

  let discount = 0;
  if (reseller) {
    const reqDisc = Number(req.body.discount || 0) || Number(reseller.promo_discount || 0);
    discount = Math.max(0, Math.min(reqDisc, Number(reseller.discount_max || 1)));
  }
  const freePlan = Boolean(plan.free);
  const amount = freePlan ? 0 : Math.max(0.01, Number((plan.price - discount).toFixed(2)));
  if (freePlan) discount = 0;

  const expiresAt = freePlan ? new Date(Date.now() + plan.days * 86400000).toISOString() : null;
  const shop = {
    id: nextIds.shop++,
    username,
    shop_name: req.body.shop_name || username,
    logo: '', banner: '', bio: '', description: '', slideshow: [], social_media: {},
    theme: { primary: '#6366f1', secondary: '#ec4899', font_family: 'Inter' },
    aba_settings: { profile_id: 'demo_sandbox', secret_key: 'demo_secret', test_mode: true },
    telegram_settings: { profile_id: `SHOP-${Date.now().toString().slice(-4)}`, secret_key: 'sec_demo', linked_chats: [] },
    currency: req.body.currency || 'USD',
    status: freePlan ? 'active' : 'pending',
    max_products: plan.max_products,
    max_categories: plan.max_categories,
    plan: planId,
    plan_price: amount,
    plan_discount: Number(discount.toFixed(2)),
    reseller_id: reseller ? reseller.id : null,
    plan_started_at: freePlan ? nowIso() : null,
    expires_at: expiresAt,
    contact: '',
    created_at: nowIso(),
  };
  db.shops.push(shop);

  const owner = {
    id: nextIds.user++,
    username,
    email: req.body.email || '',
    password_hash: hashPassword(password),
    role: 'shop_owner',
    shop_id: shop.id,
    status: 'active',
    created_at: nowIso(),
  };
  db.users.push(owner);

  const platform = db.shops.find((s) => s.username === PLATFORM_SHOP_USERNAME) || db.shops[0];
  let orderId = null;
  let payment = null;
  if (platform) {
    const tranId = `MSPLN${Date.now()}`;
    const order = {
      id: nextIds.order++,
      shop_id: platform.id,
      customer_id: null,
      order_number: `PLN${Date.now()}`,
      customer_name: shop.shop_name,
      customer_email: req.body.email || '',
      customer_phone: req.body.phone || '',
      items_total: amount,
      shipping_fee: 0,
      discount: 0,
      total: amount,
      currency: shop.currency,
      payment_method: freePlan ? 'free' : 'khqr',
      payment_status: freePlan ? 'paid' : 'pending',
      transaction_id: freePlan ? '' : tranId,
      paid_at: freePlan ? nowIso() : null,
      order_status: freePlan ? 'active' : 'pending',
      created_at: nowIso(),
      items: [{ id: nextIds.orderItem++, product_name: `Plan ${plan.name} (${plan.days} days)`, price: amount, quantity: 1, variations: {} }],
    };
    db.orders.push(order);
    orderId = order.id;
    if (!freePlan) {
      payment = {
        transaction_id: tranId,
        amount: amount.toFixed(2),
        sandbox: true,
        checkout_url: `/api/payments/aba/success?order_id=${order.id}`,
        qr_code_url: `/uploads/qr/qr_${tranId}.svg`,
      };
    }
  }

  logActivity('plan_register', `Shop ${shop.username} registered with plan ${plan.name}`, shop.id);
  const accessToken = signToken({ sub: String(owner.id), role: owner.role });
  res.json({
    shop_id: shop.id,
    username,
    dashboard_url: '/dashboard/',
    plan: { id: planId, ...plan },
    amount,
    discount: Number(discount.toFixed(2)),
    order_id: orderId,
    payment,
    free: freePlan,
    offer_ends: plan.offer_ends || null,
    expires_at: expiresAt,
    access_token: accessToken,
    token_type: 'bearer',
    user: { id: owner.id, username: owner.username, email: owner.email, role: owner.role, shop_id: owner.shop_id, status: owner.status },
  });
});

app.post('/api/plans/confirm', (req, res) => {
  const order = db.orders.find((o) => o.id === Number(req.body.order_id));
  const shop = db.shops.find((s) => s.id === Number(req.body.shop_id));
  if (!order) return res.status(404).json({ detail: 'Order not found' });
  if (!shop) return res.status(404).json({ detail: 'Shop not found' });

  let planId = shop.plan;
  if ((order.customer_note || '').startsWith('PLAN_UPGRADE:')) {
    planId = order.customer_note.split(':')[1].trim() || planId;
  }
  const plan = PLANS[planId] || {};
  order.payment_status = 'paid';
  order.paid_at = order.paid_at || nowIso();
  shop.status = 'active';
  shop.plan = planId;
  shop.plan_started_at = shop.plan_started_at || nowIso();
  shop.max_products = plan.max_products ?? shop.max_products;
  shop.max_categories = plan.max_categories ?? shop.max_categories;
  shop.plan_price = Number(order.total || plan.price || 0);
  const base = shop.expires_at && new Date(shop.expires_at).getTime() > Date.now() ? new Date(shop.expires_at).getTime() : Date.now();
  shop.expires_at = new Date(base + (plan.days || 30) * 86400000).toISOString();
  res.json({ ok: true, verified: true, shop: serializeShop(shop, true) });
});

app.post('/api/plans/upgrade', authUser, (req, res) => {
  const planId = String(req.body.plan || 'starter').toLowerCase();
  const plan = PLANS[planId];
  if (!plan) return res.status(400).json({ detail: 'Invalid plan' });
  const shop = db.shops.find((s) => s.id === Number(req.body.shop_id));
  if (!shop) return res.status(404).json({ detail: 'Shop not found' });
  if (!hasShopAccess(shop.id, req.user)) return res.status(403).json({ detail: 'Access denied' });

  const freePlan = Boolean(plan.free);
  const amount = freePlan ? 0 : Number(plan.price.toFixed(2));
  const tranId = `MSUPG${Date.now()}`;
  const order = {
    id: nextIds.order++,
    shop_id: shop.id,
    order_number: `UPG${Date.now()}`,
    customer_name: shop.shop_name,
    customer_phone: shop.username,
    customer_note: `PLAN_UPGRADE:${planId}`,
    items_total: amount,
    shipping_fee: 0,
    discount: 0,
    total: amount,
    currency: shop.currency || 'USD',
    payment_method: freePlan ? 'free' : 'khqr',
    payment_status: freePlan ? 'paid' : 'pending',
    transaction_id: freePlan ? '' : tranId,
    paid_at: freePlan ? nowIso() : null,
    order_status: freePlan ? 'active' : 'pending',
    created_at: nowIso(),
    items: [{ id: nextIds.orderItem++, product_name: `Plan ${plan.name} (${plan.days} days)`, price: amount, quantity: 1, variations: {} }],
  };
  db.orders.push(order);

  if (freePlan) {
    shop.status = 'active';
    shop.plan = planId;
    shop.plan_price = 0;
    const base = shop.expires_at && new Date(shop.expires_at).getTime() > Date.now() ? new Date(shop.expires_at).getTime() : Date.now();
    shop.expires_at = new Date(base + plan.days * 86400000).toISOString();
  }

  res.json({
    order_id: order.id,
    shop_id: shop.id,
    plan: { id: planId, ...plan },
    amount,
    payment: freePlan ? null : {
      transaction_id: tranId,
      amount: amount.toFixed(2),
      sandbox: true,
      checkout_url: `/api/payments/aba/success?order_id=${order.id}`,
      qr_code_url: `/uploads/qr/qr_${tranId}.svg`,
    },
    free: freePlan,
    applied: freePlan,
    offer_ends: plan.offer_ends || null,
    expires_at: shop.expires_at || null,
  });
});

app.get('/api/plans/charts', authAdmin, (req, res) => {
  const days = [];
  const revenue_series = [];
  for (let i = 29; i >= 0; i--) {
    const d = new Date(Date.now() - i * 86400000).toISOString().slice(0, 10);
    days.push(d);
    const dayRev = db.orders
      .filter((o) => o.payment_status === 'paid' && String(o.paid_at || o.created_at).slice(0, 10) === d)
      .reduce((acc, o) => acc + Number(o.total || 0), 0);
    revenue_series.push(Number(dayRev.toFixed(2)));
  }
  const statusMap = {};
  for (const o of db.orders) statusMap[o.payment_status || 'unknown'] = (statusMap[o.payment_status || 'unknown'] || 0) + 1;
  const planMap = {};
  for (const s of db.shops) planMap[s.plan || 'none'] = (planMap[s.plan || 'none'] || 0) + 1;
  const top_shops = db.shops.map((s) => ({
    id: s.id,
    username: s.username,
    shop_name: s.shop_name,
    revenue: Number(db.orders.filter((o) => o.shop_id === s.id && o.payment_status === 'paid').reduce((a, o) => a + Number(o.total || 0), 0).toFixed(2)),
  })).sort((a, b) => b.revenue - a.revenue).slice(0, 6);

  const resellers = db.users.filter((u) => u.role === 'reseller').map((r) => {
    const rshops = db.shops.filter((s) => s.reseller_id === r.id && s.status === 'active');
    const sales = rshops.reduce((a, s) => a + Number(s.plan_price || 0), 0);
    return {
      username: r.username,
      sales: Number(sales.toFixed(2)),
      commission: Number(((sales * Number(r.commission_rate || 0)) / 100).toFixed(2)),
      commission_paid: r.commission_paid || 'not_yet',
    };
  });

  const curMonth = new Date().toISOString().slice(0, 7);
  res.json({
    revenue_days: days,
    revenue_series,
    orders_by_status: Object.entries(statusMap).map(([status, count]) => ({ status, count })),
    shops_by_plan: Object.entries(planMap).map(([plan, count]) => ({ plan, count })),
    top_shops,
    resellers,
    signup_months: [curMonth],
    signup_series: [db.shops.length],
  });
});

app.get('/api/plans/resellers', authAdmin, (req, res) => {
  res.json(db.users.filter((u) => u.role === 'reseller').map((r) => {
    const shops = db.shops.filter((s) => s.reseller_id === r.id);
    const sales = shops.filter((s) => s.status === 'active').reduce((a, s) => a + Number(s.plan_price || 0), 0);
    const commission = Number(((sales * Number(r.commission_rate || 0)) / 100).toFixed(2));
    return {
      id: r.id, username: r.username, email: r.email, referral_code: r.referral_code,
      commission_rate: r.commission_rate, discount_max: r.discount_max ?? 1, promo_discount: r.promo_discount ?? 0,
      commission_paid: r.commission_paid || 'not_yet', commission_paid_at: r.commission_paid_at,
      status: r.status, shop_count: shops.length, customer_count: 0,
      sales: Number(sales.toFixed(2)), commission,
      shops: shops.map((s) => ({ id: s.id, username: s.username, shop_name: s.shop_name, plan: s.plan, plan_price: s.plan_price, status: s.status })),
    };
  }));
});

app.post('/api/plans/resellers', authAdmin, (req, res) => {
  const username = String(req.body.username || '').trim().toLowerCase();
  if (!username || !req.body.password) return res.status(400).json({ detail: 'Username and password are required' });
  if (db.users.some((u) => u.username === username)) return res.status(400).json({ detail: 'Username already exists' });
  const ref = String(req.body.referral_code || '').trim().toUpperCase() || username.toUpperCase().slice(0, 8);
  const r = {
    id: nextIds.user++, username, email: req.body.email || '',
    password_hash: hashPassword(req.body.password), role: 'reseller', shop_id: null, status: 'active',
    referral_code: ref, commission_rate: Number(req.body.commission_rate || 10),
    discount_max: 1.0, promo_discount: 0, commission_paid: 'not_yet', created_at: nowIso(),
  };
  db.users.push(r);
  res.json({ id: r.id, username: r.username, email: r.email, referral_code: r.referral_code, commission_rate: r.commission_rate, signup_link: `/create-shop?ref=${r.referral_code}` });
});

app.get('/api/plans/resellers/:id/customers', authAdmin, (req, res) => {
  const id = Number(req.params.id);
  const shopIds = new Set(db.shops.filter((s) => s.reseller_id === id).map((s) => s.id));
  const customers = db.customers.filter((c) => shopIds.has(c.shop_id)).map((c) => ({ ...serializeCustomer(c), type: 'registered', orders: 0 }));
  res.json({ reseller_id: id, count: customers.length, customers });
});

app.get('/api/plans/resellers/:id', authAdmin, (req, res) => {
  const r = db.users.find((u) => u.id === Number(req.params.id) && u.role === 'reseller');
  if (!r) return res.status(404).json({ detail: 'Reseller not found' });
  const shops = db.shops.filter((s) => s.reseller_id === r.id);
  const sales = shops.filter((s) => s.status === 'active').reduce((a, s) => a + Number(s.plan_price || 0), 0);
  const commission = Number(((sales * Number(r.commission_rate || 0)) / 100).toFixed(2));
  res.json({
    id: r.id, username: r.username, email: r.email, referral_code: r.referral_code,
    commission_rate: r.commission_rate, discount_max: r.discount_max ?? 1, promo_discount: r.promo_discount ?? 0,
    commission_paid: r.commission_paid || 'not_yet', commission_paid_at: r.commission_paid_at,
    status: r.status, created_at: r.created_at, signup_link: `/create-shop?ref=${r.referral_code}`,
    shop_count: shops.length, customer_count: 0, sales: Number(sales.toFixed(2)), commission,
    shops: shops.map((s) => ({ ...serializeShop(s, true), product_count: 0, category_count: 0, order_count: 0, customer_count: 0, revenue: 0 })),
    customers: [],
  });
});

app.put('/api/plans/resellers/:id', authAdmin, (req, res) => {
  const r = db.users.find((u) => u.id === Number(req.params.id) && u.role === 'reseller');
  if (!r) return res.status(404).json({ detail: 'Reseller not found' });
  if (req.body.email !== undefined) r.email = req.body.email;
  if (req.body.password) r.password_hash = hashPassword(req.body.password);
  if (req.body.referral_code !== undefined) r.referral_code = String(req.body.referral_code || '').toUpperCase();
  if (req.body.commission_rate !== undefined) r.commission_rate = Number(req.body.commission_rate);
  if (req.body.discount_max !== undefined) r.discount_max = Number(req.body.discount_max);
  if (req.body.status !== undefined) r.status = req.body.status;
  if (req.body.commission_paid !== undefined) {
    r.commission_paid = req.body.commission_paid;
    r.commission_paid_at = req.body.commission_paid === 'paid' ? nowIso() : null;
  }
  res.json({ ok: true, id: r.id, username: r.username, commission_rate: r.commission_rate, discount_max: r.discount_max, referral_code: r.referral_code, status: r.status });
});

app.delete('/api/plans/resellers/:id', authAdmin, (req, res) => {
  const id = Number(req.params.id);
  const idx = db.users.findIndex((u) => u.id === id && u.role === 'reseller');
  if (idx === -1) return res.status(404).json({ detail: 'Reseller not found' });
  db.shops.forEach((s) => { if (s.reseller_id === id) s.reseller_id = null; });
  db.users.splice(idx, 1);
  res.json({ ok: true });
});

app.get('/api/plans/reseller/me', authUser, (req, res) => {
  if (req.user.role !== 'reseller') return res.status(403).json({ detail: 'Reseller access only' });
  const r = req.user;
  const shops = db.shops.filter((s) => s.reseller_id === r.id);
  const sales = shops.filter((s) => s.status === 'active').reduce((a, s) => a + Number(s.plan_price || 0), 0);
  const commission = Number(((sales * Number(r.commission_rate || 0)) / 100).toFixed(2));
  const curMonth = new Date().toISOString().slice(0, 7);
  const shops_by_status = {};
  const shops_by_plan = {};
  shops.forEach((s) => {
    shops_by_status[s.status] = (shops_by_status[s.status] || 0) + 1;
    shops_by_plan[s.plan || 'none'] = (shops_by_plan[s.plan || 'none'] || 0) + 1;
  });
  res.json({
    username: r.username, email: r.email, referral_code: r.referral_code,
    commission_rate: r.commission_rate, discount_max: r.discount_max ?? 1, promo_discount: r.promo_discount ?? 0,
    commission_paid: r.commission_paid || 'not_yet', commission_paid_at: r.commission_paid_at,
    shop_count: shops.length, sales: Number(sales.toFixed(2)), commission,
    plans: Object.entries(PLANS).map(([id, v]) => ({ id, ...v })),
    shops: shops.map((s) => ({ id: s.id, username: s.username, shop_name: s.shop_name, plan: s.plan, plan_price: s.plan_price, plan_discount: s.plan_discount, status: s.status, created_at: s.created_at, expires_at: s.expires_at })),
    charts: {
      signup_months: [curMonth], signup_series: [shops.length],
      shops_by_status, shops_by_plan,
      commission_by_shop: shops.filter((s) => s.status === 'active').map((s) => ({
        username: s.username, shop_name: s.shop_name, paid: s.plan_price,
        commission: Number(((Number(s.plan_price || 0) * Number(r.commission_rate || 0)) / 100).toFixed(2)),
      })),
    },
  });
});

app.post('/api/plans/reseller/promo', authUser, (req, res) => {
  if (req.user.role !== 'reseller') return res.status(403).json({ detail: 'Reseller access only' });
  const cap = Number(req.user.discount_max ?? 1);
  req.user.promo_discount = Number(Math.max(0, Math.min(Number(req.body.promo_discount || 0), cap)).toFixed(2));
  res.json({ ok: true, promo_discount: req.user.promo_discount, discount_max: cap });
});

app.get('/api/plans/reseller/export', authUser, (req, res) => {
  if (req.user.role !== 'reseller') return res.status(403).json({ detail: 'Reseller access only' });
  const shops = db.shops.filter((s) => s.reseller_id === req.user.id);
  const payload = JSON.stringify({ version: 1, type: 'reseller', reseller: req.user.username, shops }, null, 2);
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Content-Disposition', `attachment; filename="reseller_${req.user.username}.json"`);
  res.send(payload);
});

app.post('/api/plans/reseller/import', authUser, uploadMem.single('file'), (req, res) => {
  if (req.user.role !== 'reseller') return res.status(403).json({ detail: 'Reseller access only' });
  res.json({ ok: true, records_restored: 0, duplicates_skipped: 0 });
});

// ---------------------------------------------------------------------------
// Categories (/api/categories)
// ---------------------------------------------------------------------------
app.get('/api/categories/public', (req, res) => {
  const shopId = Number(req.query.shop_id);
  const cats = db.categories.filter((c) => c.shop_id === shopId).sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0));
  res.json(cats.map((c) => ({
    ...c,
    product_count: db.products.filter((p) => p.category_id === c.id && p.status === 'active').length,
  })));
});

app.get('/api/categories', authUser, (req, res) => {
  const shopId = Number(req.query.shop_id);
  if (!hasShopAccess(shopId, req.user)) return res.status(403).json({ detail: 'Access denied' });
  const cats = db.categories.filter((c) => c.shop_id === shopId).sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0));
  res.json(cats.map((c) => ({
    ...c,
    product_count: db.products.filter((p) => p.category_id === c.id).length,
  })));
});

app.post('/api/categories', authUser, (req, res) => {
  const shopId = Number(req.body.shop_id);
  if (!hasShopAccess(shopId, req.user)) return res.status(403).json({ detail: 'Access denied' });
  const cat = {
    id: nextIds.category++,
    shop_id: shopId,
    name: req.body.name,
    slug: req.body.slug || slugify(req.body.name),
    parent_id: req.body.parent_id || null,
    image: req.body.image || '',
    sort_order: Number(req.body.sort_order || 0),
  };
  db.categories.push(cat);
  logActivity('create_category', `${req.user.username} created category '${cat.name}'`, shopId, req.user);
  res.json(cat);
});

app.put('/api/categories/:id', authUser, (req, res) => {
  const cat = db.categories.find((c) => c.id === Number(req.params.id));
  if (!cat) return res.status(404).json({ detail: 'Category not found' });
  if (!hasShopAccess(cat.shop_id, req.user)) return res.status(403).json({ detail: 'Access denied' });
  if (req.body.name !== undefined) cat.name = req.body.name;
  if (req.body.slug !== undefined) cat.slug = req.body.slug;
  if (req.body.parent_id !== undefined) cat.parent_id = req.body.parent_id;
  if (req.body.image !== undefined) cat.image = req.body.image;
  if (req.body.sort_order !== undefined) cat.sort_order = Number(req.body.sort_order);
  res.json(cat);
});

app.delete('/api/categories/:id', authUser, (req, res) => {
  const idx = db.categories.findIndex((c) => c.id === Number(req.params.id));
  if (idx === -1) return res.status(404).json({ detail: 'Category not found' });
  if (!hasShopAccess(db.categories[idx].shop_id, req.user)) return res.status(403).json({ detail: 'Access denied' });
  db.categories.splice(idx, 1);
  res.json({ ok: true });
});

// ---------------------------------------------------------------------------
// Products (/api/products)
// ---------------------------------------------------------------------------
app.get('/api/products/public', (req, res) => {
  const shopId = Number(req.query.shop_id);
  const categoryId = req.query.category_id ? Number(req.query.category_id) : null;
  const search = String(req.query.search || '').trim().toLowerCase();
  const featuredOnly = req.query.featured_only === 'true';
  const sort = req.query.sort || 'newest';

  let list = db.products.filter((p) => p.shop_id === shopId && p.status === 'active');
  if (categoryId) list = list.filter((p) => p.category_id === categoryId);
  if (search) list = list.filter((p) => (p.name || '').toLowerCase().includes(search));
  if (featuredOnly) list = list.filter((p) => p.featured);

  if (sort === 'price_asc') {
    list.sort((a, b) => (a.sale_price ?? a.price) - (b.sale_price ?? b.price));
  } else if (sort === 'price_desc') {
    list.sort((a, b) => (b.sale_price ?? b.price) - (a.sale_price ?? a.price));
  } else {
    list.sort((a, b) => b.id - a.id);
  }
  res.json(list.map(serializeProduct));
});

app.get('/api/products/:id/public', (req, res) => {
  const p = db.products.find((x) => x.id === Number(req.params.id) && x.status === 'active');
  if (!p) return res.status(404).json({ detail: 'Product not found' });
  res.json(serializeProduct(p));
});

app.get('/api/products', authUser, (req, res) => {
  const shopId = Number(req.query.shop_id);
  if (!hasShopAccess(shopId, req.user)) return res.status(403).json({ detail: 'Access denied' });
  const list = db.products.filter((p) => p.shop_id === shopId).sort((a, b) => b.id - a.id);
  res.json(list.map(serializeProduct));
});

app.get('/api/products/:id', authUser, (req, res) => {
  const p = db.products.find((x) => x.id === Number(req.params.id));
  if (!p) return res.status(404).json({ detail: 'Product not found' });
  if (!hasShopAccess(p.shop_id, req.user)) return res.status(403).json({ detail: 'Access denied' });
  res.json(serializeProduct(p));
});

app.post('/api/products', authUser, (req, res) => {
  const shopId = Number(req.body.shop_id);
  if (!hasShopAccess(shopId, req.user)) return res.status(403).json({ detail: 'Access denied' });
  const p = {
    id: nextIds.product++,
    shop_id: shopId,
    category_id: req.body.category_id ? Number(req.body.category_id) : null,
    name: req.body.name,
    description: req.body.description || '',
    price: Number(req.body.price || 0),
    sale_price: req.body.sale_price !== null && req.body.sale_price !== undefined && req.body.sale_price !== '' ? Number(req.body.sale_price) : null,
    quantity: Number(req.body.quantity || 0),
    images: req.body.images || [],
    custom_attributes: req.body.custom_attributes || [],
    variations: req.body.variations || [],
    metadata: req.body.metadata || {},
    featured: Boolean(req.body.featured),
    status: req.body.status || 'active',
    created_at: nowIso(),
  };
  db.products.push(p);
  logActivity('create_product', `${req.user.username} created product '${p.name}'`, shopId, req.user);
  res.json(serializeProduct(p));
});

app.put('/api/products/:id', authUser, (req, res) => {
  const p = db.products.find((x) => x.id === Number(req.params.id));
  if (!p) return res.status(404).json({ detail: 'Product not found' });
  if (!hasShopAccess(p.shop_id, req.user)) return res.status(403).json({ detail: 'Access denied' });
  for (const k of ['category_id', 'name', 'description', 'price', 'sale_price', 'quantity', 'images', 'custom_attributes', 'variations', 'metadata', 'featured', 'status']) {
    if (req.body[k] !== undefined) p[k] = req.body[k];
  }
  logActivity('update_product', `${req.user.username} updated product '${p.name}'`, p.shop_id, req.user);
  res.json(serializeProduct(p));
});

app.post('/api/products/:id/stock', authUser, (req, res) => {
  const p = db.products.find((x) => x.id === Number(req.params.id));
  if (!p) return res.status(404).json({ detail: 'Product not found' });
  if (!hasShopAccess(p.shop_id, req.user)) return res.status(403).json({ detail: 'Access denied' });
  const qty = Number(req.body.quantity || 0);
  if (req.body.mode === 'add') p.quantity = Math.max(0, Number(p.quantity || 0) + qty);
  else p.quantity = Math.max(0, qty);
  res.json({ id: p.id, name: p.name, quantity: p.quantity });
});

app.delete('/api/products/:id', authUser, (req, res) => {
  const idx = db.products.findIndex((x) => x.id === Number(req.params.id));
  if (idx === -1) return res.status(404).json({ detail: 'Product not found' });
  if (!hasShopAccess(db.products[idx].shop_id, req.user)) return res.status(403).json({ detail: 'Access denied' });
  db.products.splice(idx, 1);
  res.json({ ok: true });
});

// ---------------------------------------------------------------------------
// Customers (/api/customers)
// ---------------------------------------------------------------------------
function makeCustomerTokenResp(c) {
  const token = signToken({ sub: String(c.id), role: 'customer', shop_id: c.shop_id });
  return { access_token: token, token_type: 'bearer', customer: serializeCustomer(c) };
}

app.post('/api/customers/auth/signup', (req, res) => {
  const shopId = Number(req.body.shop_id);
  const shop = db.shops.find((s) => s.id === shopId && s.status === 'active');
  if (!shop) return res.status(404).json({ detail: 'Shop not found' });
  const password = String(req.body.password || '');
  const phone = String(req.body.phone || '').trim();
  const username = String(req.body.username || '').trim();
  if (password.length < 4) return res.status(400).json({ detail: 'Password must be at least 4 characters' });
  if (!phone) return res.status(400).json({ detail: 'Phone number is required' });
  if (!username) return res.status(400).json({ detail: 'Username is required' });

  const fullName = String(req.body.full_name || `${req.body.first_name || ''} ${req.body.last_name || ''}`).trim();
  if (!fullName) return res.status(400).json({ detail: 'Full name is required' });

  const email = String(req.body.email || '').trim();
  const dup = db.customers.find((c) =>
    c.shop_id === shopId && (c.phone === phone || (email && c.email === email) || (c.username || '').toLowerCase() === username.toLowerCase())
  );
  if (dup) return res.status(400).json({ detail: 'An account with this username, phone or email already exists' });

  const parts = fullName.split(/\s+/);
  const customer = {
    id: nextIds.customer++,
    shop_id: shopId,
    username,
    first_name: parts[0] || '',
    last_name: parts.slice(1).join(' '),
    gender: req.body.gender || '',
    name: fullName,
    phone,
    email,
    password_hash: hashPassword(password),
    telegram: req.body.telegram_username ? `@${req.body.telegram_username}` : (req.body.telegram_phone || ''),
    telegram_username: req.body.telegram_username || '',
    telegram_phone: req.body.telegram_phone || '',
    telegram_id: null,
    address: '',
    city: '',
    country: '',
    notes: '',
    created_at: nowIso(),
  };
  db.customers.push(customer);
  logActivity('customer_signup', `Customer ${customer.name} signed up at shop ${shop.id}`, shop.id);
  res.json(makeCustomerTokenResp(customer));
});

app.post('/api/customers/auth/signin', (req, res) => {
  const shopId = Number(req.body.shop_id);
  const ident = String(req.body.identifier || '').trim().toLowerCase();
  if (!ident) return res.status(400).json({ detail: 'Please enter your username, email or phone' });
  const customer = db.customers.find((c) =>
    c.shop_id === shopId && (
      (c.phone || '').toLowerCase() === ident ||
      (c.email || '').toLowerCase() === ident ||
      (c.username || '').toLowerCase() === ident
    )
  );
  if (!customer || !customer.password_hash) return res.status(401).json({ detail: 'No account found. Please sign up first.' });
  if (!verifyPassword(req.body.password, customer.password_hash)) return res.status(401).json({ detail: 'Invalid password' });
  res.json(makeCustomerTokenResp(customer));
});

app.get('/api/customers/auth/me', authCustomer, (req, res) => res.json(serializeCustomer(req.customer)));

app.put('/api/customers/auth/me', authCustomer, (req, res) => {
  const c = req.customer;
  if (req.body.full_name) {
    c.name = req.body.full_name.trim();
    const parts = c.name.split(/\s+/);
    c.first_name = parts[0] || '';
    c.last_name = parts.slice(1).join(' ');
  }
  for (const k of ['username', 'gender', 'email', 'phone', 'telegram_username', 'telegram_phone', 'address', 'city', 'country']) {
    if (req.body[k] !== undefined) c[k] = req.body[k];
  }
  if (req.body.telegram_username) c.telegram = `@${req.body.telegram_username}`;
  res.json(serializeCustomer(c));
});

app.post('/api/customers/auth/change-password', authCustomer, (req, res) => {
  if (!verifyPassword(req.body.current_password, req.customer.password_hash)) {
    return res.status(400).json({ detail: 'Current password is incorrect' });
  }
  if (!req.body.new_password || req.body.new_password.length < 4) {
    return res.status(400).json({ detail: 'New password must be at least 4 characters' });
  }
  req.customer.password_hash = hashPassword(req.body.new_password);
  res.json({ ok: true, detail: 'Password updated' });
});

app.get('/api/customers/auth/orders', authCustomer, (req, res) => {
  const c = req.customer;
  const orders = db.orders
    .filter((o) => o.shop_id === c.shop_id && (o.customer_id === c.id || (c.phone && o.customer_phone === c.phone)))
    .sort((a, b) => b.id - a.id)
    .map(serializeOrder);
  res.json({ customer: serializeCustomer(c), count: orders.length, orders });
});

app.get('/api/customers', authUser, (req, res) => {
  const shopId = Number(req.query.shop_id);
  if (!hasShopAccess(shopId, req.user)) return res.status(403).json({ detail: 'Access denied' });
  const search = String(req.query.search || '').trim().toLowerCase();
  let list = db.customers.filter((c) => c.shop_id === shopId);
  if (search) list = list.filter((c) => [c.name, c.phone, c.telegram].some((v) => String(v || '').toLowerCase().includes(search)));
  res.json(list.map((c) => ({
    ...serializeCustomer(c),
    order_count: db.orders.filter((o) => o.shop_id === shopId && (o.customer_id === c.id || o.customer_phone === c.phone)).length,
  })));
});

app.get('/api/customers/:id', authUser, (req, res) => {
  const c = db.customers.find((x) => x.id === Number(req.params.id));
  if (!c) return res.status(404).json({ detail: 'Customer not found' });
  if (!hasShopAccess(c.shop_id, req.user)) return res.status(403).json({ detail: 'Access denied' });
  const orders = db.orders.filter((o) => o.shop_id === c.shop_id && (o.customer_id === c.id || o.customer_phone === c.phone)).map(serializeOrder);
  res.json({ ...serializeCustomer(c), orders });
});

app.post('/api/customers', authUser, (req, res) => {
  const shopId = Number(req.body.shop_id);
  if (!hasShopAccess(shopId, req.user)) return res.status(403).json({ detail: 'Access denied' });
  const c = { id: nextIds.customer++, shop_id: shopId, ...req.body, created_at: nowIso() };
  db.customers.push(c);
  res.json(serializeCustomer(c));
});

app.put('/api/customers/:id', authUser, (req, res) => {
  const c = db.customers.find((x) => x.id === Number(req.params.id));
  if (!c) return res.status(404).json({ detail: 'Customer not found' });
  if (!hasShopAccess(c.shop_id, req.user)) return res.status(403).json({ detail: 'Access denied' });
  Object.assign(c, req.body);
  res.json(serializeCustomer(c));
});

app.delete('/api/customers/:id', authUser, (req, res) => {
  const idx = db.customers.findIndex((x) => x.id === Number(req.params.id));
  if (idx === -1) return res.status(404).json({ detail: 'Customer not found' });
  if (!hasShopAccess(db.customers[idx].shop_id, req.user)) return res.status(403).json({ detail: 'Access denied' });
  db.customers.splice(idx, 1);
  res.json({ ok: true });
});

// ---------------------------------------------------------------------------
// Orders & Payments (/api/orders, /api/payments)
// ---------------------------------------------------------------------------
function markOrderPaid(order, transactionId) {
  if (order.payment_status === 'paid') return false;
  order.payment_status = 'paid';
  order.paid_at = nowIso();
  if (transactionId) order.transaction_id = transactionId;
  order.receipt_url = `/uploads/receipts/receipt_${order.order_number}.html`;
  // Deduct stock
  for (const item of order.items || []) {
    const prod = db.products.find((p) => p.id === item.product_id);
    if (prod) prod.quantity = Math.max(0, Number(prod.quantity || 0) - Number(item.quantity || 1));
  }
  logActivity('payment_success', `Payment confirmed for #${order.order_number} (${order.total} ${order.currency})`, order.shop_id);
  return true;
}

app.post('/api/orders', authCustomer, (req, res) => {
  const shopId = Number(req.body.shop_id);
  const shop = db.shops.find((s) => s.id === shopId && s.status === 'active');
  if (!shop) return res.status(404).json({ detail: 'Shop not found or unavailable' });
  const items = req.body.items || [];
  if (items.length === 0) return res.status(400).json({ detail: 'Order must contain at least one item' });

  let itemsTotal = 0;
  const orderItems = items.map((it) => {
    const prod = db.products.find((p) => p.id === Number(it.product_id));
    const unitPrice = prod ? (prod.sale_price ?? prod.price) : Number(it.price || 0);
    itemsTotal += Number(unitPrice) * Number(it.quantity || 1);
    return {
      id: nextIds.orderItem++,
      product_id: it.product_id,
      product_name: it.name || (prod ? prod.name : 'Product'),
      price: Number(unitPrice),
      quantity: Number(it.quantity || 1),
      variations: it.variations || {},
    };
  });

  const shippingFee = Number(req.body.shipping_fee || 0);
  const discount = Number(req.body.discount || 0);
  const orderNumber = `ORD${shopId}${Date.now().toString().slice(-6)}`;
  const order = {
    id: nextIds.order++,
    shop_id: shopId,
    customer_id: req.customer.id,
    order_number: orderNumber,
    customer_name: req.body.customer_name || req.customer.name,
    customer_email: req.body.customer_email || req.customer.email || '',
    customer_phone: req.body.customer_phone || req.customer.phone || '',
    customer_telegram: req.body.customer_telegram || req.customer.telegram || '',
    customer_address: req.body.customer_address || '',
    customer_city: req.body.customer_city || '',
    customer_country: req.body.customer_country || '',
    customer_note: req.body.customer_note || '',
    items_total: Number(itemsTotal.toFixed(2)),
    shipping_fee: shippingFee,
    discount,
    total: Number((itemsTotal + shippingFee - discount).toFixed(2)),
    currency: req.body.currency || shop.currency || 'USD',
    payment_method: 'khqr',
    payment_status: 'pending',
    transaction_id: '',
    order_status: 'pending',
    receipt_url: '',
    created_at: nowIso(),
    paid_at: null,
    items: orderItems,
  };
  db.orders.push(order);
  logActivity('create_order', `New order #${order.order_number} (${order.total} ${order.currency})`, shopId);
  res.json(serializeOrder(order));
});

app.post('/api/orders/pos', authUser, (req, res) => {
  const shopId = Number(req.body.shop_id);
  if (!hasShopAccess(shopId, req.user)) return res.status(403).json({ detail: 'Access denied' });
  const shop = db.shops.find((s) => s.id === shopId);
  if (!shop) return res.status(404).json({ detail: 'Shop not found' });
  const items = req.body.items || [];
  if (items.length === 0) return res.status(400).json({ detail: 'Order must contain at least one item' });

  let itemsTotal = 0;
  const orderItems = items.map((it) => {
    const prod = db.products.find((p) => p.id === Number(it.product_id) && p.shop_id === shopId);
    const unitPrice = prod ? (prod.sale_price ?? prod.price) : Number(it.price || 0);
    itemsTotal += Number(unitPrice) * Number(it.quantity || 1);
    return {
      id: nextIds.orderItem++,
      product_id: it.product_id,
      product_name: it.name || (prod ? prod.name : 'Product'),
      price: Number(unitPrice),
      quantity: Number(it.quantity || 1),
      variations: it.variations || {},
    };
  });

  const discount = Number(req.body.discount || 0);
  const method = req.body.payment_method === 'khqr' ? 'khqr' : 'cash';
  const order = {
    id: nextIds.order++,
    shop_id: shopId,
    customer_id: null,
    order_number: `POS${shopId}${Date.now().toString().slice(-6)}`,
    customer_name: req.body.customer_name || 'POS Customer',
    customer_phone: req.body.customer_phone || '',
    customer_note: req.body.customer_note || 'POS sale',
    items_total: Number(itemsTotal.toFixed(2)),
    shipping_fee: 0,
    discount,
    total: Number((itemsTotal - discount).toFixed(2)),
    currency: shop.currency || 'USD',
    payment_method: method,
    payment_status: 'pending',
    transaction_id: '',
    order_status: 'delivered',
    receipt_url: '',
    created_at: nowIso(),
    paid_at: null,
    items: orderItems,
  };
  db.orders.push(order);

  let paid = false;
  if (method === 'cash') {
    markOrderPaid(order, `POS-${order.id}`);
    paid = true;
  }
  res.json({ order: serializeOrder(order), paid });
});

app.post('/api/orders/public/history', (req, res) => {
  const shopId = Number(req.body.shop_id);
  const phone = String(req.body.phone || '').trim();
  const telegram = String(req.body.telegram || '').trim();
  if (!phone && !telegram) return res.status(400).json({ detail: 'Please provide your phone number or Telegram username' });
  const orders = db.orders.filter((o) => o.shop_id === shopId && ((phone && o.customer_phone === phone) || (telegram && o.customer_telegram === telegram))).map(serializeOrder);
  res.json({ shop_id: shopId, customer: { phone, telegram }, count: orders.length, orders });
});

app.get('/api/orders/public/track', (req, res) => {
  const order = db.orders.find((o) => o.order_number === req.query.order_number);
  if (!order) return res.status(404).json({ detail: 'Order not found' });
  res.json(serializeOrder(order));
});

app.get('/api/orders/all', authUser, (req, res) => {
  res.json(db.orders.slice().sort((a, b) => b.id - a.id).map(serializeOrder));
});

app.get('/api/orders', authUser, (req, res) => {
  const shopId = Number(req.query.shop_id);
  if (!hasShopAccess(shopId, req.user)) return res.status(403).json({ detail: 'Access denied' });
  let list = db.orders.filter((o) => o.shop_id === shopId);
  if (req.query.status) list = list.filter((o) => o.order_status === req.query.status);
  res.json(list.sort((a, b) => b.id - a.id).map(serializeOrder));
});

app.get('/api/orders/:id/receipt', authUser, (req, res) => {
  const order = db.orders.find((o) => o.id === Number(req.params.id));
  if (!order) return res.status(404).json({ detail: 'Order not found' });
  if (!hasShopAccess(order.shop_id, req.user)) return res.status(403).json({ detail: 'Access denied' });
  order.receipt_url = `/uploads/receipts/receipt_${order.order_number}.html`;
  res.json({ receipt_url: order.receipt_url });
});

app.get('/api/orders/:id', authUser, (req, res) => {
  const order = db.orders.find((o) => o.id === Number(req.params.id));
  if (!order) return res.status(404).json({ detail: 'Order not found' });
  if (!hasShopAccess(order.shop_id, req.user)) return res.status(403).json({ detail: 'Access denied' });
  res.json(serializeOrder(order));
});

app.put('/api/orders/:id/status', authUser, (req, res) => {
  const order = db.orders.find((o) => o.id === Number(req.params.id));
  if (!order) return res.status(404).json({ detail: 'Order not found' });
  if (!hasShopAccess(order.shop_id, req.user)) return res.status(403).json({ detail: 'Access denied' });
  if (req.body.order_status) order.order_status = req.body.order_status;
  if (req.body.payment_status) order.payment_status = req.body.payment_status;
  res.json(serializeOrder(order));
});

app.delete('/api/orders/:id', authUser, (req, res) => {
  const idx = db.orders.findIndex((o) => o.id === Number(req.params.id));
  if (idx === -1) return res.status(404).json({ detail: 'Order not found' });
  if (!hasShopAccess(db.orders[idx].shop_id, req.user)) return res.status(403).json({ detail: 'Access denied' });
  db.orders.splice(idx, 1);
  res.json({ ok: true });
});

// Payments (ABA sandbox / KHQR simulation)
app.get('/api/payments/aba/status', (req, res) => {
  const shop = db.shops.find((s) => s.id === Number(req.query.shop_id));
  if (!shop) return res.status(404).json({ detail: 'Shop not found' });
  const aba = shop.aba_settings || {};
  res.json({ shop_id: shop.id, configured: Boolean((aba.profile_id || '').trim() && (aba.secret_key || '').trim()) });
});

app.post('/api/payments/aba/create', (req, res) => {
  const order = db.orders.find((o) => o.id === Number(req.body.order_id));
  if (!order) return res.status(404).json({ detail: 'Order not found' });
  const shop = db.shops.find((s) => s.id === order.shop_id);
  const aba = (shop && shop.aba_settings) || {};
  if (!aba.profile_id || !aba.secret_key) {
    return res.status(400).json({ detail: 'ABA Pay is not configured for this shop yet.' });
  }
  const tranId = `MS${Date.now()}${Math.floor(1000 + Math.random() * 9000)}`;
  order.transaction_id = tranId;
  order.payment_created_at = Date.now();
  res.json({
    transaction_id: tranId,
    amount: Number(order.total || 0).toFixed(2),
    remark: `Payment for order #${order.order_number}`,
    sandbox: true,
    checkout_url: `/api/payments/aba/success?order_id=${order.id}&redirect=${encodeURIComponent(req.body.success_url || '')}`,
    success_url: req.body.success_url || `/api/payments/aba/success?order_id=${order.id}`,
    error_url: req.body.error_url || `/api/payments/aba/error?order_id=${order.id}`,
    qr_code_url: `/uploads/qr/qr_${tranId}.svg`,
  });
});

app.post('/api/payments/aba/verify', (req, res) => {
  const order = db.orders.find((o) => o.id === Number(req.body.order_id));
  if (!order) return res.status(404).json({ detail: 'Order not found' });
  // In sandbox mode, auto-confirm after 2 seconds or on explicit verify
  if (order.payment_status === 'paid') {
    return res.json({ verified: true, status: 'success', amount: order.total, transaction_id: order.transaction_id });
  }
  const elapsed = Date.now() - (order.payment_created_at || Date.now());
  if (elapsed > 2000 || req.body.force) {
    markOrderPaid(order, req.body.transaction_id || order.transaction_id);
    return res.json({ verified: true, status: 'success', amount: order.total, transaction_id: order.transaction_id });
  }
  return res.json({ verified: false, status: 'pending', transaction_id: order.transaction_id });
});

app.post('/api/payments/aba/webhook', (req, res) => {
  const tranId = req.body.tran_id || req.body.transaction_id || '';
  const order = db.orders.find((o) => o.transaction_id === tranId);
  if (!order) return res.json({ ok: false, detail: 'transaction not found' });
  markOrderPaid(order, tranId);
  res.json({ ok: true });
});

app.get('/api/payments/aba/success', (req, res) => {
  const order = db.orders.find((o) => o.id === Number(req.query.order_id));
  if (order) markOrderPaid(order, order.transaction_id);
  if (req.query.redirect) return res.redirect(String(req.query.redirect));
  res.json({ ok: true, detail: 'Payment success', order_id: Number(req.query.order_id) });
});

app.get('/api/payments/aba/error', (req, res) => {
  const order = db.orders.find((o) => o.id === Number(req.query.order_id));
  if (order) order.payment_status = 'failed';
  res.json({ ok: false, detail: 'Payment error', order_id: Number(req.query.order_id) });
});

app.post('/api/payments/aba/test', authUser, (req, res) => {
  const shopId = Number(req.query.shop_id);
  if (!hasShopAccess(shopId, req.user)) return res.status(403).json({ detail: 'Access denied' });
  const shop = db.shops.find((s) => s.id === shopId);
  if (!shop) return res.status(404).json({ detail: 'Shop not found' });
  const aba = shop.aba_settings || {};
  if (!aba.profile_id || !aba.secret_key) {
    return res.status(400).json({ detail: 'ABA Pay profile ID and secret key are not configured' });
  }
  const tranId = `TEST${Date.now()}`;
  res.json({
    ok: true,
    profile_id: aba.profile_id,
    transaction_id: tranId,
    amount: '1.00',
    hash: crypto.createHash('sha1').update(tranId).digest('hex'),
    checkout_url: `/api/payments/aba/success?order_id=1`,
  });
});

// ---------------------------------------------------------------------------
// Reports (/api/reports)
// ---------------------------------------------------------------------------
app.get('/api/reports/overview', authUser, (req, res) => {
  const shopId = Number(req.query.shop_id);
  if (!hasShopAccess(shopId, req.user)) return res.status(403).json({ detail: 'Access denied' });
  const todayStr = new Date().toISOString().slice(0, 10);
  const orders = db.orders.filter((o) => o.shop_id === shopId);
  const todayOrders = orders.filter((o) => String(o.created_at).slice(0, 10) === todayStr);
  const paid = orders.filter((o) => o.payment_status === 'paid');
  res.json({
    today_orders: todayOrders.length,
    today_revenue: Number(todayOrders.filter((o) => o.payment_status === 'paid').reduce((a, o) => a + Number(o.total || 0), 0).toFixed(2)),
    total_orders: orders.length,
    total_revenue: Number(paid.reduce((a, o) => a + Number(o.total || 0), 0).toFixed(2)),
    pending_orders: orders.filter((o) => o.order_status === 'pending').length,
    total_products: db.products.filter((p) => p.shop_id === shopId).length,
    total_customers: db.customers.filter((c) => c.shop_id === shopId).length,
    total_categories: db.categories.filter((c) => c.shop_id === shopId).length,
    recent_orders: orders.slice().sort((a, b) => b.id - a.id).slice(0, 10).map(serializeOrder),
  });
});

app.get('/api/reports/sales', authUser, (req, res) => {
  const shopId = Number(req.query.shop_id);
  if (!hasShopAccess(shopId, req.user)) return res.status(403).json({ detail: 'Access denied' });
  const period = req.query.period || 'daily';
  const days = Number(req.query.days || 30);
  const since = Date.now() - days * 86400000;
  const buckets = new Map();
  db.orders.filter((o) => o.shop_id === shopId && o.payment_status === 'paid' && new Date(o.created_at).getTime() >= since)
    .forEach((o) => {
      const key = period === 'monthly' ? String(o.created_at).slice(0, 7) : String(o.created_at).slice(0, 10);
      const entry = buckets.get(key) || { date: key, orders: 0, revenue: 0 };
      entry.orders += 1;
      entry.revenue = Number((entry.revenue + Number(o.total || 0)).toFixed(2));
      buckets.set(key, entry);
    });
  const data = Array.from(buckets.values()).sort((a, b) => a.date.localeCompare(b.date));
  res.json({
    period, days,
    totals: { orders: data.reduce((a, x) => a + x.orders, 0), revenue: Number(data.reduce((a, x) => a + x.revenue, 0).toFixed(2)) },
    data,
  });
});

app.get('/api/reports/products', authUser, (req, res) => {
  const shopId = Number(req.query.shop_id);
  if (!hasShopAccess(shopId, req.user)) return res.status(403).json({ detail: 'Access denied' });
  const agg = new Map();
  db.orders.filter((o) => o.shop_id === shopId).forEach((o) => {
    (o.items || []).forEach((it) => {
      const entry = agg.get(it.product_name) || { name: it.product_name, units: 0, revenue: 0 };
      entry.units += Number(it.quantity || 1);
      entry.revenue = Number((entry.revenue + Number(it.price || 0) * Number(it.quantity || 1)).toFixed(2));
      agg.set(it.product_name, entry);
    });
  });
  res.json(Array.from(agg.values()).sort((a, b) => b.revenue - a.revenue));
});

app.get('/api/reports/customers', authUser, (req, res) => {
  const shopId = Number(req.query.shop_id);
  if (!hasShopAccess(shopId, req.user)) return res.status(403).json({ detail: 'Access denied' });
  res.json(db.customers.filter((c) => c.shop_id === shopId).map((c) => {
    const orders = db.orders.filter((o) => o.shop_id === shopId && (o.customer_id === c.id || o.customer_phone === c.phone));
    const total_spent = orders.filter((o) => o.payment_status === 'paid').reduce((a, o) => a + Number(o.total || 0), 0);
    return { ...serializeCustomer(c), order_count: orders.length, total_spent: Number(total_spent.toFixed(2)) };
  }));
});

app.get('/api/reports/stock', authUser, (req, res) => {
  const shopId = Number(req.query.shop_id);
  if (!hasShopAccess(shopId, req.user)) return res.status(403).json({ detail: 'Access denied' });
  const low = Number(req.query.low || 5);
  const high = Number(req.query.high || 50);
  const prods = db.products.filter((p) => p.shop_id === shopId).map(serializeProduct);
  res.json({
    out_of_stock: prods.filter((p) => p.quantity <= 0),
    low_stock: prods.filter((p) => p.quantity > 0 && p.quantity <= low),
    normal_stock: prods.filter((p) => p.quantity > low && p.quantity < high),
    high_stock: prods.filter((p) => p.quantity >= high),
    all: prods,
  });
});

// ---------------------------------------------------------------------------
// Uploads (/api/uploads)
// ---------------------------------------------------------------------------
app.post('/api/uploads', authUser, uploadMem.single('file'), (req, res) => {
  if (!req.file) return res.status(400).json({ detail: 'No file provided' });
  const ext = path.extname(req.file.originalname || '.png') || '.png';
  const filename = `${crypto.randomBytes(12).toString('hex')}${ext}`;
  db.uploadedFiles.set(filename, { buffer: req.file.buffer, mime: req.file.mimetype });
  res.json({ url: `/uploads/${filename}`, filename });
});

app.post('/api/uploads/product', authUser, uploadMem.array('files', 10), (req, res) => {
  const urls = (req.files || []).map((f) => {
    const ext = path.extname(f.originalname || '.png') || '.png';
    const filename = `${crypto.randomBytes(12).toString('hex')}${ext}`;
    db.uploadedFiles.set(filename, { buffer: f.buffer, mime: f.mimetype });
    return `/uploads/${filename}`;
  });
  res.json({ urls });
});

// ---------------------------------------------------------------------------
// Settings, Activity, Backup, Telegram
// ---------------------------------------------------------------------------
app.get('/api/settings', authUser, (req, res) => {
  const shopId = req.query.shop_id ? Number(req.query.shop_id) : null;
  if (shopId === null && req.user.role !== 'admin') return res.status(403).json({ detail: 'Admin privileges required' });
  res.json(db.settings.filter((s) => s.shop_id === shopId));
});

app.post('/api/settings', authUser, (req, res) => {
  const shopId = req.body.shop_id ? Number(req.body.shop_id) : null;
  if (shopId === null && req.user.role !== 'admin') return res.status(403).json({ detail: 'Admin privileges required' });
  const key = req.body.key;
  const val = typeof req.body.value === 'object' ? JSON.stringify(req.body.value) : String(req.body.value);
  let s = db.settings.find((x) => x.shop_id === shopId && x.key === key);
  if (s) s.value = val;
  else {
    s = { id: nextIds.setting++, shop_id: shopId, key, value: val };
    db.settings.push(s);
  }
  res.json(s);
});

app.get('/api/settings/platform', authAdmin, (req, res) => {
  const out = { default_admin: 'admin', contact_telegram: '@your_telegram' };
  db.settings.filter((s) => s.shop_id === null).forEach((s) => { out[s.key] = s.value; });
  res.json(out);
});

app.get('/api/settings/stats', authAdmin, (req, res) => {
  const paid = db.orders.filter((o) => o.payment_status === 'paid');
  res.json({
    shops: db.shops.length,
    active_shops: db.shops.filter((s) => s.status === 'active').length,
    products: db.products.length,
    orders: db.orders.length,
    revenue: Number(paid.reduce((a, o) => a + Number(o.total || 0), 0).toFixed(2)),
    customers: db.customers.length,
    users: db.users.length,
    resellers: db.users.filter((u) => u.role === 'reseller').length,
  });
});

app.get('/api/activity', authUser, (req, res) => {
  let logs = db.activities;
  if (req.user.role !== 'admin') logs = logs.filter((l) => l.shop_id === req.user.shop_id);
  else if (req.query.shop_id) logs = logs.filter((l) => l.shop_id === Number(req.query.shop_id));
  if (req.query.username) {
    const q = String(req.query.username).toLowerCase();
    logs = logs.filter((l) => (l.username || '').toLowerCase().includes(q));
  }
  res.json(logs.slice(0, Number(req.query.limit || 100)));
});

app.get('/api/backup/admin/export', authAdmin, (req, res) => {
  const payload = JSON.stringify({ version: 1, exported_at: nowIso(), shops: db.shops, products: db.products, categories: db.categories, orders: db.orders }, null, 2);
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Content-Disposition', 'attachment; filename="system_backup.json"');
  res.send(payload);
});

app.post('/api/backup/admin/create', authAdmin, (req, res) => {
  const filename = `system_backup_${Date.now()}.json`;
  const payload = JSON.stringify({ version: 1, exported_at: nowIso(), shops: db.shops, products: db.products, categories: db.categories }, null, 2);
  db.generatedBackups.set(filename, { content: payload, mime: 'application/json' });
  const rec = { id: nextIds.backup++, shop_id: null, filename, filepath: `/backups/${filename}`, kind: 'system', created_at: nowIso() };
  db.backups.unshift(rec);
  res.json(rec);
});

app.post('/api/backup/admin/import', authAdmin, uploadMem.single('file'), (req, res) => {
  res.json({ ok: true, records_restored: 0, duplicates_skipped: 0, images_restored: 0 });
});

app.get('/api/backup/shop/:shop_id/export', authUser, (req, res) => {
  const shopId = Number(req.params.shop_id);
  if (!hasShopAccess(shopId, req.user)) return res.status(403).json({ detail: 'Access denied' });
  const shop = db.shops.find((s) => s.id === shopId);
  const payload = JSON.stringify({
    version: 1, exported_at: nowIso(), shop,
    categories: db.categories.filter((c) => c.shop_id === shopId),
    products: db.products.filter((p) => p.shop_id === shopId),
    orders: db.orders.filter((o) => o.shop_id === shopId),
  }, null, 2);
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Content-Disposition', `attachment; filename="shop_${shopId}_backup.json"`);
  res.send(payload);
});

app.post('/api/backup/shop/:shop_id/create', authUser, (req, res) => {
  const shopId = Number(req.params.shop_id);
  if (!hasShopAccess(shopId, req.user)) return res.status(403).json({ detail: 'Access denied' });
  const filename = `shop_${shopId}_backup_${Date.now()}.json`;
  const payload = JSON.stringify({ shop: db.shops.find((s) => s.id === shopId), products: db.products.filter((p) => p.shop_id === shopId) }, null, 2);
  db.generatedBackups.set(filename, { content: payload, mime: 'application/json' });
  const rec = { id: nextIds.backup++, shop_id: shopId, filename, filepath: `/backups/${filename}`, kind: 'shop', created_at: nowIso() };
  db.backups.unshift(rec);
  res.json(rec);
});

app.post('/api/backup/shop/:shop_id/import', authUser, uploadMem.single('file'), (req, res) => {
  res.json({ ok: true, records_restored: 0, duplicates_skipped: 0, images_restored: 0 });
});

app.get('/api/backup/history', authUser, (req, res) => {
  let list = db.backups;
  if (req.query.shop_id) list = list.filter((b) => b.shop_id === Number(req.query.shop_id));
  else if (req.user.role !== 'admin') list = list.filter((b) => b.shop_id === req.user.shop_id);
  res.json(list);
});

app.get('/api/backup/download', authUser, (req, res) => {
  const safe = path.basename(String(req.query.filename || ''));
  if (!db.generatedBackups.has(safe)) return res.status(404).json({ detail: 'Backup file not found' });
  res.json({ url: `/backups/${safe}`, filename: safe });
});

app.get('/api/telegram/settings', authUser, (req, res) => {
  const shopId = Number(req.query.shop_id);
  if (!hasShopAccess(shopId, req.user)) return res.status(403).json({ detail: 'Access denied' });
  const shop = db.shops.find((s) => s.id === shopId);
  if (!shop) return res.status(404).json({ detail: 'Shop not found' });
  const tg = shop.telegram_settings || {};
  res.json({
    bot_token: tg.bot_token || '',
    chat_id: tg.chat_id || '',
    enabled: Boolean(tg.enabled),
    profile_id: tg.profile_id || `SHOP-${shop.id}`,
    secret_key: tg.secret_key || 'sec_demo',
    linked_chats: tg.linked_chats || [],
    bot_username: tg.bot_username || null,
  });
});

app.post('/api/telegram/setwebhook', authUser, (req, res) => {
  res.json({ ok: true, detail: 'Webhook registered (local preview mode).' });
});
app.post('/api/telegram/test', authUser, (req, res) => {
  res.json({ ok: true, detail: 'Test notification logged (local preview mode).' });
});
app.post('/api/telegram/stock-alert', authUser, (req, res) => {
  res.json({ ok: true, detail: 'Low-stock alert checked (local preview mode).' });
});

// ---------------------------------------------------------------------------
// Mount Built React Frontends
// ---------------------------------------------------------------------------
function mountSpa(mountPath, buildDir) {
  if (!fs.existsSync(buildDir)) return;
  if (mountPath === '/') {
    app.use(express.static(buildDir));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api/') || req.path.startsWith('/uploads/') || req.path.startsWith('/backups/')) {
        return next();
      }
      res.sendFile(path.join(buildDir, 'index.html'));
    });
  } else {
    app.use(mountPath, express.static(buildDir));
    app.get([mountPath, `${mountPath}/*`], (req, res) => {
      res.sendFile(path.join(buildDir, 'index.html'));
    });
  }
}

mountSpa('/dashboard', path.join(__dirname, 'Frontend_Dashboard_User', 'build'));
mountSpa('/admin', path.join(__dirname, 'Frontend_Admin', 'build'));
mountSpa('/reseller', path.join(__dirname, 'Frontend_Reseller', 'build'));
mountSpa('/miniapp', path.join(__dirname, 'Frontend_Telegram_Mini_APP', 'build'));
mountSpa('/', path.join(__dirname, 'Frontend_User', 'build'));

app.listen(PORT, HOST, () => {
  console.log(`Mini Shop server running at http://${HOST}:${PORT}`);
});
