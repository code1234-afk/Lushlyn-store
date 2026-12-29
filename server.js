import express from 'express';
import dotenv from 'dotenv';
import path from 'node:path';
import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import { lineTotal } from './lib/pricing.js';
import { sendEmail } from './lib/mailer.js';
import { openDatabase, migrateLegacyFiles, inTransaction, replaceProducts, upsertOrder, upsertUser, addPaid, setCounter, getCounter, backupDatabase } from './lib/db.js';
import { hashPassword, verifyPassword, makeResetToken, checkResetToken, unsubscribeToken } from './lib/account.js';

dotenv.config();
const app = express();
const PORT = process.env.PORT || 3000;
const PAYSTACK_SECRET_KEY = process.env.PAYSTACK_SECRET_KEY;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const PRODUCTS_FILE = path.join(DATA_DIR, 'products.json');
const COUNTERS_FILE = path.join(DATA_DIR, 'counters.json');
const SEED_FILE = path.join(__dirname, 'products.seed.json');
const db = openDatabase(DATA_DIR);
migrateLegacyFiles(db, DATA_DIR, SEED_FILE);
const CATEGORIES = { beauty: 'Beauty', bottles: 'Water bottles', essentials: 'Ladies’ essentials' };
const SESSION_MS = 12 * 60 * 60 * 1000;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const sessions = new Map(); // token -> expiry time
const loginAttempts = new Map(); // ip -> { count, until, last }
const UPLOADS_DIR = path.join(DATA_DIR, 'uploads');
const PAID_FILE = path.join(DATA_DIR, 'paid-references.json');
const ORDERS_FILE = path.join(DATA_DIR, 'orders.json');
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

// Only trust X-Forwarded-For when the server sits behind a reverse proxy (set TRUST_PROXY=1 on most hosts).
const trustProxy = Number(process.env.TRUST_PROXY || 0);
app.set('trust proxy', Number.isInteger(trustProxy) && trustProxy > 0 ? trustProxy : false);

// Content-Security-Policy: blocks scripts from anywhere but this site, and limits where styles, fonts and images load from.
const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com",
  "img-src 'self' data: https:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

// Runs one change at a time, so two admin saves or payments can't overwrite each other.
// Never call withLock from inside another withLock callback: that would deadlock.
let queue = Promise.resolve();
const withLock = fn => {
  const run = queue.then(fn);
  queue = run.catch(() => {});
  return run;
};

// Writes to a temporary file first, then swaps it in, so a crash mid-write can't leave a broken file.
async function writeJsonAtomic(file, data) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(data, null, 2));
  await fs.rename(tmp, file);
}

async function readJsonFile(file, fallback) {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return fallback;
    throw error;
  }
}

// ---------- product storage (the server is the source of truth for prices) ----------
// stock: a number = items left (admin sets it); null = not tracked, so no limit applies.
// pricing: bundle and bulk deals stored on each product. Older saved products that lack pricing
// take it from the seed catalogue with the same ID (a one-time fallback for existing stores).
// Products come from SQLite. Stock and deal defaults were filled in during migration.
const readProducts = async () => db.prepare('SELECT data FROM products ORDER BY id').all().map(row => JSON.parse(row.data));
const writeProducts = list => inTransaction(db, () => replaceProducts(db, list));

const readOrders = async () => db.prepare('SELECT data FROM orders ORDER BY created_at').all().map(row => JSON.parse(row.data));
const writeOrders = orders => inTransaction(db, () => { for (const order of orders) upsertOrder(db, order); });

// Changes one order. Call this outside withLock callbacks, not inside them.
async function updateOrder(reference, mutate) {
  await withLock(async () => {
    const orders = await readOrders();
    const order = orders.find(item => item.reference === reference);
    if (!order) return;
    mutate(order);
    await writeOrders(orders);
  });
}

const readPaidReferences = async () => db.prepare('SELECT reference FROM paid_references').all().map(row => row.reference);

// Takes stock off once for each verified payment. Repeat checks of the same reference do nothing.
// Returns a list of stock shortfalls (paid for more than was left), so the order can be flagged for review.
async function recordPaid(reference, orderItems) {
  if (!Array.isArray(orderItems)) return [];
  return withLock(async () => {
    const paid = await readPaidReferences();
    if (paid.includes(reference)) return [];
    const list = await readProducts();
    const shortfalls = [];
    for (const item of orderItems) {
      const product = list.find(p => Number(p.id) === Number(item.product_id));
      if (!product) {
        shortfalls.push({ product_id: item.product_id, name: item.name, color: item.color || null, reason: 'product was deleted before payment was recorded' });
        continue;
      }
      const quantity = Number(item.quantity);
      const color = String(item.color || '').trim();
      const option = color && Array.isArray(product.colors) ? product.colors.find(entry => entry.name.toLowerCase() === color.toLowerCase()) : null;
      if (option && Number.isInteger(option.stock)) {
        if (quantity > option.stock) shortfalls.push({ product_id: product.id, name: product.name, color, ordered: quantity, available: option.stock });
        option.stock = Math.max(0, option.stock - quantity);
        product.stock = product.colors.reduce((sum, entry) => sum + (Number(entry.stock) || 0), 0);
      } else if (!color && typeof product.stock === 'number') {
        if (quantity > product.stock) shortfalls.push({ product_id: product.id, name: product.name, color: null, ordered: quantity, available: product.stock });
        product.stock = Math.max(0, product.stock - quantity);
      }
    }
    // Stock changes and the paid record are saved together, so a retry can't deduct stock twice.
    inTransaction(db, () => {
      replaceProducts(db, list);
      addPaid(db, reference);
    });
    if (shortfalls.length) console.warn(`Stock shortfall on paid order ${reference}: ${JSON.stringify(shortfalls)}`);
    return shortfalls;
  });
}

async function markOrderPaid(reference, shortfalls) {
  await updateOrder(reference, order => {
    if (order.status === 'paid') return;
    order.status = 'paid';
    order.paid_at = new Date().toISOString();
    if (shortfalls.length) order.stock_shortfall = shortfalls;
  });
}

async function markOrderFailed(reference) {
  await updateOrder(reference, order => {
    if (order.status === 'pending') order.status = 'failed';
  });
}

function catalogueMap(list) {
  return new Map(list.map(product => [Number(product.id), product]));
}

// ---------- admin sign-in ----------
function requireAdmin(req, res, next) {
  const token = (req.get('authorization') || '').replace(/^Bearer /, '');
  const expiry = sessions.get(token);
  if (!token || !expiry || expiry < Date.now()) {
    sessions.delete(token);
    return res.status(401).json({ message: 'Please sign in again.' });
  }
  next();
}

function cleanPricing(input) {
  const rawBundles = Array.isArray(input?.bundles) ? input.bundles : [];
  if (rawBundles.length > 10) return { error: 'A product can have at most 10 bundle deals.' };
  const bundles = [];
  const sizes = new Set();
  for (const bundle of rawBundles) {
    const size = Number(bundle?.size);
    const price = Number(bundle?.price);
    if (!Number.isInteger(size) || size < 2 || size > 100 || !Number.isInteger(price) || price < 1 || price > 10000000) {
      return { error: 'Bundle deals need a quantity from 2 to 100 and a whole-naira price.' };
    }
    if (sizes.has(size)) return { error: 'Each bundle deal needs a different quantity.' };
    sizes.add(size);
    bundles.push({ size, price });
  }
  let bulk = null;
  if (input?.bulk) {
    const minQty = Number(input.bulk.minQty);
    const unitPrice = Number(input.bulk.unitPrice);
    if (!Number.isInteger(minQty) || minQty < 2 || minQty > 100 || !Number.isInteger(unitPrice) || unitPrice < 1 || unitPrice > 10000000) {
      return { error: 'The bulk deal needs a quantity from 2 to 100 and a whole-naira unit price.' };
    }
    bulk = { minQty, unitPrice };
  }
  return { pricing: { bundles, bulk } };
}

function cleanProduct(input, id) {
  const name = String(input.name || '').trim().slice(0, 120);
  const category = String(input.category || '');
  const price = Number(input.price);
  const image = String(input.image || '').trim();
  if (!name) return { error: 'Product name is required.' };
  if (!CATEGORIES[category]) return { error: 'Choose a category.' };
  if (!Number.isInteger(price) || price < 1 || price > 10000000) return { error: 'Enter the price in naira as a whole number.' };
  if (image && !/^(https:\/\/|images\/|uploads\/)[^\s"'<>]+$/.test(image)) return { error: 'Photo must be an https link or an uploaded photo.' };
  const stock = Number(input.stock);
  if (!Number.isInteger(stock) || stock < 0 || stock > 100000) return { error: 'Enter how many items are in stock (0 or more).' };
  const pricingResult = cleanPricing(input.pricing);
  if (pricingResult.error) return { error: pricingResult.error };
  const bg = /^#[0-9a-fA-F]{6}$/.test(String(input.bg || '')) ? String(input.bg) : '#f2e4df';
  const rawColors = Array.isArray(input.colors) ? input.colors : [];
  if (rawColors.length > 20) return { error: 'A product can have at most 20 colour options.' };
  const colors = [];
  const seenColors = new Set();
  for (const entry of rawColors) {
    const colorName = String(entry?.name || '').trim().slice(0, 32);
    const hex = /^#[0-9a-fA-F]{6}$/.test(String(entry?.hex || '')) ? String(entry.hex).toLowerCase() : '';
    const key = colorName.toLowerCase();
    if (!colorName || !hex || seenColors.has(key)) return { error: 'Each colour needs a name, a valid colour code, and a unique name.' };
    seenColors.add(key);
    const colorStock = Number(entry?.stock);
    if (!Number.isInteger(colorStock) || colorStock < 0 || colorStock > 100000) return { error: `Enter a valid stock quantity for ${colorName || 'each colour'}.` };
    colors.push({ name: colorName, hex, stock: colorStock });
  }
  return {
    product: {
      id,
      name,
      category,
      categoryLabel: CATEGORIES[category],
      description: String(input.description || '').trim().slice(0, 500),
      price,
      stock: colors.length ? colors.reduce((sum, entry) => sum + entry.stock, 0) : stock,
      tag: String(input.tag || '').trim().slice(0, 60),
      image,
      bg,
      colors,
      pricing: pricingResult.pricing,
    },
  };
}

const wrap = fn => (req, res) => Promise.resolve(fn(req, res)).catch(error => {
  console.error(error.message);
  res.status(500).json({ message: 'Something went wrong. Please try again.' });
});

app.use((req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'X-Frame-Options': 'DENY',
    'Content-Security-Policy': CONTENT_SECURITY_POLICY,
  });
  next();
});
app.use(express.json({ limit: '32kb', verify: (req, _res, buffer) => { if (req.originalUrl === '/api/payments/webhook') req.rawBody = Buffer.from(buffer); } }));
// ---------- sign-up gate: the store is only visible to signed-in customers ----------
// Deny by default. Only the pages and endpoints listed here work without a customer session.
const GATE_PUBLIC_PATHS = new Set([
  '/account.html', '/account.js', '/styles.css', '/favicon.ico', '/health',
  '/payment-success.html', '/payment-success.js', '/api/payments/webhook',
  '/admin', '/admin.html', '/admin.js', '/admin-data.html', '/admin-data.js',
]);
const GATE_PUBLIC_PREFIXES = ['/api/account/', '/api/admin/', '/api/payments/verify/'];
app.use((req, res, next) => {
  const requestPath = req.path;
  if (GATE_PUBLIC_PATHS.has(requestPath) || GATE_PUBLIC_PREFIXES.some(prefix => requestPath.startsWith(prefix))) return next();
  const session = userSessions.get(readCookie(req, COOKIE_NAME));
  if (session && session.expiry > Date.now()) return next();
  if (req.method === 'GET' && !requestPath.startsWith('/api/') && req.accepts('html')) {
    return res.redirect(302, '/account.html?next=index.html');
  }
  res.status(401).json({ message: 'Please create an account or sign in to see the Lushlyn store.' });
});
app.use(express.static(PUBLIC_DIR)); // only the public folder is served
app.use('/uploads', express.static(UPLOADS_DIR)); // photos added by the admin
app.get('/admin', (_req, res) => res.sendFile(path.join(PUBLIC_DIR, 'admin.html')));

// ---------- public product list ----------
app.get('/api/products', wrap(async (_req, res) => {
  res.set('Cache-Control', 'no-cache');
  res.json(await readProducts());
}));

// ---------- admin API ----------
app.post('/api/admin/login', wrap(async (req, res) => {
  const ip = req.ip;
  const attempts = loginAttempts.get(ip) || { count: 0, until: 0, last: 0 };
  if (attempts.until > Date.now()) return res.status(429).json({ message: 'Too many sign-in attempts. Please wait 15 minutes.' });
  if (!ADMIN_PASSWORD) return res.status(503).json({ message: 'Admin sign-in is not set up yet. Add ADMIN_PASSWORD on the server.' });
  const given = Buffer.from(String(req.body?.password || ''));
  const actual = Buffer.from(ADMIN_PASSWORD);
  const ok = given.length === actual.length && crypto.timingSafeEqual(given, actual);
  if (!ok) {
    attempts.count += 1;
    attempts.last = Date.now();
    if (attempts.count >= 5) { attempts.count = 0; attempts.until = Date.now() + LOGIN_WINDOW_MS; }
    loginAttempts.set(ip, attempts);
    await new Promise(resolve => setTimeout(resolve, 800));
    return res.status(401).json({ message: 'Wrong password.' });
  }
  loginAttempts.delete(ip);
  const token = crypto.randomBytes(32).toString('hex');
  sessions.set(token, Date.now() + SESSION_MS);
  res.json({ token });
}));

app.get('/api/admin/check', requireAdmin, (_req, res) => res.json({ ok: true }));

app.post('/api/admin/upload', requireAdmin, express.raw({ type: ['image/jpeg', 'image/png', 'image/webp'], limit: '5mb' }), wrap(async (req, res) => {
  const buffer = req.body;
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) return res.status(400).json({ message: 'Choose a JPG, PNG or WebP photo (up to 5 MB).' });
  let ext = null;
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) ext = 'jpg';
  else if (buffer.subarray(0, 8).equals(PNG_SIGNATURE)) ext = 'png';
  else if (buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP') ext = 'webp';
  if (!ext) return res.status(400).json({ message: 'That file is not a JPG, PNG or WebP photo.' });
  await fs.mkdir(UPLOADS_DIR, { recursive: true });
  const name = `${crypto.randomBytes(12).toString('hex')}.${ext}`;
  await fs.writeFile(path.join(UPLOADS_DIR, name), buffer);
  res.status(201).json({ image: `uploads/${name}` });
}));

app.post('/api/admin/products', requireAdmin, wrap(async (req, res) => {
  const result = await withLock(async () => {
    const list = await readProducts();
    // Product IDs never get reused: a new product takes the next number after the highest ever issued.
    const counters = { lastProductId: getCounter(db, 'lastProductId') };
    const id = Math.max(Number(counters.lastProductId) || 0, 0, ...list.map(product => Number(product.id))) + 1;
    const { error, product } = cleanProduct(req.body || {}, id);
    if (error) return { status: 400, body: { message: error } };
    list.push(product);
    await writeProducts(list);
    setCounter(db, 'lastProductId', id);
    return { status: 201, body: product };
  });
  res.status(result.status).json(result.body);
}));

app.put('/api/admin/products/:id', requireAdmin, wrap(async (req, res) => {
  const id = Number(req.params.id);
  const result = await withLock(async () => {
    const list = await readProducts();
    const index = list.findIndex(product => Number(product.id) === id);
    if (index === -1) return { status: 404, body: { message: 'That product no longer exists.' } };
    const { error, product } = cleanProduct(req.body || {}, id);
    if (error) return { status: 400, body: { message: error } };
    const before = list[index];
    list[index] = product;
    await writeProducts(list);
    return { status: 200, body: product, before };
  });
  res.status(result.status).json(result.body);
  if (result.before) notifyWishlistChanges(result.before, result.body).catch(error => console.error('Wishlist alerts failed:', error.message));
}));

app.delete('/api/admin/products/:id', requireAdmin, wrap(async (req, res) => {
  const id = Number(req.params.id);
  const result = await withLock(async () => {
    const list = await readProducts();
    const remaining = list.filter(product => Number(product.id) !== id);
    if (remaining.length === list.length) return { status: 404, body: { message: 'That product no longer exists.' } };
    await writeProducts(remaining);
    return { status: 200, body: { ok: true } };
  });
  res.status(result.status).json(result.body);
}));

// ---------- payments (prices come from the saved product list) ----------
app.post('/api/payments/initialize', async (req, res) => {
  let reference = null;
  try {
    if (!PAYSTACK_SECRET_KEY) return res.status(503).json({ message: 'Online payments are not configured yet. Please use WhatsApp ordering.' });
    const { email, name, phone, address, note = '', items } = req.body || {};
    if (!/^\S+@\S+\.\S+$/.test(String(email || '')) || !String(name || '').trim() || !String(phone || '').trim() || !String(address || '').trim()) {
      return res.status(400).json({ message: 'Please provide your name, valid email, phone number and delivery address.' });
    }
    if (!Array.isArray(items) || items.length < 1 || items.length > 30) return res.status(400).json({ message: 'Your cart is empty or invalid.' });
    const catalogue = catalogueMap(await readProducts());
    const quantities = new Map();
    for (const item of items) {
      const id = Number(item?.id);
      const quantity = Number(item?.quantity);
      const color = String(item?.color || '').trim().slice(0, 32);
      if (!Number.isSafeInteger(id) || !Number.isInteger(quantity) || quantity < 1 || quantity > 20) return res.status(400).json({ message: 'Your cart contains an invalid item or quantity.' });
      const product = catalogue.get(id);
      if (!product) return res.status(400).json({ message: 'Your cart contains an invalid product.' });
      const availableColors = Array.isArray(product.colors) ? product.colors : [];
      if (availableColors.length && !availableColors.some(option => option.name.toLowerCase() === color.toLowerCase())) return res.status(400).json({ message: `Please choose an available colour for ${product.name}.` });
      if (!availableColors.length && color) return res.status(400).json({ message: `Colour selection is not available for ${product.name}.` });
      const key = `${id}::${color.toLowerCase()}`;
      const existing = quantities.get(key) || { id, color, quantity: 0 };
      existing.quantity += quantity;
      if (existing.quantity > 20) return res.status(400).json({ message: 'Your cart contains an invalid item quantity.' });
      quantities.set(key, existing);
    }
    let total = 0;
    const orderItems = [];
    for (const { id, color, quantity } of quantities.values()) {
      const product = catalogue.get(id);
      const option = color && Array.isArray(product.colors) ? product.colors.find(entry => entry.name.toLowerCase() === color.toLowerCase()) : null;
      const available = option ? Number(option.stock) : product.stock;
      if (typeof available === 'number' && quantity > available) {
        const label = color ? `${product.name} (${color})` : product.name;
        return res.status(400).json({ message: available === 0 ? `${label} is sold out.` : `Only ${available} ${label} left in stock.` });
      }
      const amount = lineTotal(product, quantity);
      total += amount;
      orderItems.push({ product_id: id, name: product.name, color: color || null, quantity, unit_price: product.price, line_total: amount });
    }
    if (!Number.isSafeInteger(total) || total < 100) return res.status(400).json({ message: 'The order total is invalid.' });

    reference = `LUSHL-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
    // Save the order before calling Paystack, so every payment that can happen has a matching record.
    await withLock(async () => {
      const orders = await readOrders();
      orders.push({
        reference,
        customer: { name: String(name).trim().slice(0, 100), email: String(email).trim().slice(0, 200), phone: String(phone).trim().slice(0, 30), address: String(address).trim().slice(0, 500), note: String(note).slice(0, 500) },
        items: orderItems, amount: total, currency: 'NGN', status: 'pending', created_at: new Date().toISOString(),
      });
      await writeOrders(orders);
    });
    const origin = process.env.PUBLIC_SITE_URL || `${req.protocol}://${req.get('host')}`;
    const paystackResponse = await fetch('https://api.paystack.co/transaction/initialize', {
      method: 'POST',
      headers: { Authorization: `Bearer ${PAYSTACK_SECRET_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: String(email).trim(), amount: total * 100, currency: 'NGN', reference,
        callback_url: `${origin}/payment-success.html`,
        metadata: {
          custom_fields: [
            { display_name: 'Customer name', variable_name: 'customer_name', value: String(name).slice(0, 100) },
            { display_name: 'Customer phone', variable_name: 'customer_phone', value: String(phone).slice(0, 30) },
          ],
          order_items: orderItems,
          delivery_address: String(address).slice(0, 500),
          note: String(note).slice(0, 500),
        },
      }),
    });
    const result = await paystackResponse.json();
    if (!paystackResponse.ok || !result.status || !result.data?.authorization_url) {
      await markOrderFailed(reference);
      return res.status(502).json({ message: result.message || 'Paystack could not initialize this payment.' });
    }
    res.json({ authorization_url: result.data.authorization_url, reference: result.data.reference });
  } catch (error) {
    console.error('Payment initialization failed:', error.message);
    if (reference) await markOrderFailed(reference).catch(() => {});
    res.status(500).json({ message: 'Unable to start checkout. Please try again or order through WhatsApp.' });
  }
});

app.get('/api/payments/verify/:reference', async (req, res) => {
  try {
    if (!PAYSTACK_SECRET_KEY) return res.status(503).json({ message: 'Payment verification is not configured.' });
    const reference = String(req.params.reference || '');
    if (!/^LUSHL-[A-Za-z0-9-]{8,80}$/.test(reference)) return res.status(400).json({ message: 'Invalid payment reference.' });
    const response = await fetch(`https://api.paystack.co/transaction/verify/${encodeURIComponent(reference)}`, {
      headers: { Authorization: `Bearer ${PAYSTACK_SECRET_KEY}` },
    });
    const result = await response.json();
    if (!response.ok || !result.status) return res.status(502).json({ message: result.message || 'Could not verify payment.' });
    const transaction = result.data;
    const metaItems = transaction.metadata?.order_items;
    // Verify against the immutable checkout snapshot, not today's catalogue prices.
    const expectedAmount = Array.isArray(metaItems) && metaItems.length > 0 && metaItems.length <= 30
      ? metaItems.reduce((sum, item) => {
          const quantity = Number(item.quantity);
          const unitPrice = Number(item.unit_price);
          const lineAmount = Number(item.line_total);
          if (!Number.isInteger(quantity) || quantity < 1 || quantity > 20 || !Number.isSafeInteger(unitPrice) || unitPrice < 1 || !Number.isSafeInteger(lineAmount) || lineAmount < 0) return NaN;
          return sum + lineAmount;
        }, 0)
      : NaN;
    const paid = transaction.reference === reference && transaction.status === 'success' && transaction.currency === 'NGN' && Number.isInteger(transaction.amount) && Number.isFinite(expectedAmount) && transaction.amount === expectedAmount * 100;
    if (paid) {
      try {
        const shortfalls = await recordPaid(transaction.reference, metaItems);
        await markOrderPaid(transaction.reference, shortfalls);
      } catch (error) {
        // The customer has paid, so say so and ask them to keep the reference. The webhook retries this too.
        console.error('Could not record paid order:', error.message);
        return res.status(500).json({ message: `Your payment was received (reference ${transaction.reference}), but we could not finish recording the order. Please keep this reference and contact Lushlyn.` });
      }
    }
    res.json({ verified: paid, status: transaction.status, reference: transaction.reference, amount: paid ? transaction.amount / 100 : null, currency: transaction.currency });
  } catch (error) {
    console.error('Payment verification failed:', error.message);
    res.status(500).json({ message: 'Unable to verify payment right now.' });
  }
});

// Paystack webhook: independently reconciles successful payments if the customer
// closes the browser before returning to the store. Returns 500 on failure so Paystack retries.
app.post('/api/payments/webhook', async (req, res) => {
  try {
    if (!PAYSTACK_SECRET_KEY || !Buffer.isBuffer(req.rawBody)) return res.sendStatus(400);
    const signature = req.get('x-paystack-signature') || '';
    const expected = crypto.createHmac('sha512', PAYSTACK_SECRET_KEY).update(req.rawBody).digest('hex');
    const a = Buffer.from(signature); const b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return res.sendStatus(401);
    const event = JSON.parse(req.rawBody.toString('utf8'));
    if (event.event !== 'charge.success' || !event.data?.reference) return res.sendStatus(200);
    const reference = String(event.data.reference);
    if (!/^LUSHL-[A-Za-z0-9-]{8,80}$/.test(reference)) return res.sendStatus(200);
    const verifyResponse = await fetch(`https://api.paystack.co/transaction/verify/${encodeURIComponent(reference)}`, {
      headers: { Authorization: `Bearer ${PAYSTACK_SECRET_KEY}` },
    });
    const verified = await verifyResponse.json();
    const transaction = verified.data;
    const items = transaction?.metadata?.order_items;
    const amount = Array.isArray(items) ? items.reduce((sum, item) => sum + Number(item.line_total), 0) : NaN;
    if (!verifyResponse.ok || !verified.status || transaction?.reference !== reference || transaction?.status !== 'success' || transaction.currency !== 'NGN' || !Number.isSafeInteger(amount) || transaction.amount !== amount * 100) return res.sendStatus(200);
    const shortfalls = await recordPaid(reference, items);
    await markOrderPaid(reference, shortfalls);
    return res.sendStatus(200);
  } catch (error) {
    console.error('Paystack webhook failed:', error.message);
    return res.sendStatus(500);
  }
});

// ---------- customer accounts, wishlist, reminders ----------
const USERS_FILE = path.join(DATA_DIR, 'users.json');
const USER_SESSION_MS = 30 * 24 * 60 * 60 * 1000;
const REMINDER_GAP_MS = 7 * 24 * 60 * 60 * 1000;
const WISHLIST_LIMIT = 100;
const COOKIE_NAME = 'lushlyn_session';
const SECURE_COOKIES = (process.env.PUBLIC_SITE_URL || '').startsWith('https://');
const userSessions = new Map(); // token -> { userId, expiry }
const ACCOUNT_SECRET = process.env.ACCOUNT_SECRET || crypto.randomBytes(32).toString('hex');
if (!process.env.ACCOUNT_SECRET) console.warn('ACCOUNT_SECRET is not set: password-reset and unsubscribe links will stop working after each restart.');
const money = amount => new Intl.NumberFormat('en-NG', { style: 'currency', currency: 'NGN', maximumFractionDigits: 0 }).format(amount);
const siteUrl = () => process.env.PUBLIC_SITE_URL || `http://localhost:${PORT}`;
const readUsers = async () => db.prepare('SELECT data FROM users ORDER BY id').all().map(row => JSON.parse(row.data));
const writeUsers = users => inTransaction(db, () => { for (const user of users) upsertUser(db, user); });

// Applies one change to a user under the shared lock. change() returns an error object to stop, or nothing to save.
// Never call this from inside another withLock callback.
async function changeUser(userId, change) {
  return withLock(async () => {
    const users = await readUsers();
    const user = users.find(entry => entry.id === userId);
    if (!user) return { status: 401, message: 'Please sign in again.' };
    const problem = change(user);
    if (problem) return problem;
    await writeUsers(users);
    return { status: 200, user };
  });
}

// Stock left for one colour (or the whole product). null means stock isn't tracked.
function stockFor(product, color = '') {
  const options = Array.isArray(product.colors) ? product.colors : [];
  if (options.length) {
    const option = options.find(entry => entry.name.toLowerCase() === String(color).toLowerCase());
    return option && Number.isInteger(option.stock) ? option.stock : 0;
  }
  return typeof product.stock === 'number' ? product.stock : null;
}

function readCookie(req, name) {
  for (const part of String(req.get('cookie') || '').split(';')) {
    const index = part.indexOf('=');
    if (index > 0 && part.slice(0, index).trim() === name) return decodeURIComponent(part.slice(index + 1).trim());
  }
  return '';
}

function startUserSession(res, userId) {
  const token = crypto.randomBytes(32).toString('hex');
  userSessions.set(token, { userId, expiry: Date.now() + USER_SESSION_MS });
  res.append('Set-Cookie', `${COOKIE_NAME}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${USER_SESSION_MS / 1000}${SECURE_COOKIES ? '; Secure' : ''}`);
}

async function requireUser(req, res, next) {
  try {
    const token = readCookie(req, COOKIE_NAME);
    const session = userSessions.get(token);
    const signedOut = () => res.status(401).json({ message: 'Please sign in to use your wishlist.' });
    if (!session || session.expiry < Date.now()) { userSessions.delete(token); return signedOut(); }
    const user = (await readUsers()).find(entry => entry.id === session.userId);
    if (!user) { userSessions.delete(token); return signedOut(); }
    req.user = user;
    next();
  } catch (error) {
    console.error(error.message);
    res.status(500).json({ message: 'Something went wrong. Please try again.' });
  }
}

const publicUser = user => ({ email: user.email, name: user.name, reminders: user.reminders });

function isLockedOut(key) {
  const attempts = loginAttempts.get(key);
  return Boolean(attempts && attempts.until > Date.now());
}

function recordFailure(key) {
  const attempts = loginAttempts.get(key) || { count: 0, until: 0, last: 0 };
  attempts.count += 1;
  attempts.last = Date.now();
  if (attempts.count >= 5) { attempts.count = 0; attempts.until = Date.now() + LOGIN_WINDOW_MS; }
  loginAttempts.set(key, attempts);
}

// ----- email messages -----
async function sendWishlistReminders(now = Date.now()) {
  const users = await readUsers();
  const products = catalogueMap(await readProducts());
  let sent = 0;
  for (const user of users) {
    if (!user.reminders || user.wishlist.length === 0) continue;
    if (user.lastReminderAt && now - Date.parse(user.lastReminderAt) < REMINDER_GAP_MS) continue;
    const lines = user.wishlist
      .map(item => ({ item, product: products.get(item.productId) }))
      .filter(({ item, product }) => product && stockFor(product, item.color) !== 0)
      .map(({ item, product }) => `- ${product.name}${item.color ? ` (${item.color})` : ''} · ${money(product.price)}`);
    if (lines.length === 0) continue;
    try {
      await sendEmail({
        to: user.email,
        subject: 'Your Lushlyn wishlist is still waiting',
        text: `Hello ${user.name},\n\nThese items on your wishlist are still available:\n\n${lines.join('\n')}\n\nSee them here: ${siteUrl()}/#shop\n\nTo stop these reminders: ${siteUrl()}/api/account/unsubscribe?u=${user.id}&t=${unsubscribeToken(ACCOUNT_SECRET, user.id)}`,
      });
      await changeUser(user.id, entry => { entry.lastReminderAt = new Date(now).toISOString(); });
      sent += 1;
    } catch (error) {
      console.error(`Wishlist reminder for user ${user.id} failed: ${error.message}`);
    }
  }
  return sent;
}

// Called after an admin saves a product: sends a price-drop or back-in-stock email, once per change.
async function notifyWishlistChanges(before, after) {
  const outgoing = await withLock(async () => {
    const users = await readUsers();
    const emails = [];
    let changed = false;
    for (const user of users) {
      if (!user.reminders) continue;
      const messages = [];
      for (const item of user.wishlist) {
        if (item.productId !== Number(after.id)) continue;
        const label = `${after.name}${item.color ? ` (${item.color})` : ''}`;
        const nowAvailable = stockFor(after, item.color);
        const wasAvailable = stockFor(before, item.color);
        if (nowAvailable === 0) {
          if (item.restockAlerted) { item.restockAlerted = false; changed = true; }
        } else if (wasAvailable === 0 && !item.restockAlerted) {
          messages.push(`${label} is back in stock.`);
          item.restockAlerted = true;
          changed = true;
        }
        if (after.price < item.priceAtAdd && item.alertedPrice !== after.price && nowAvailable !== 0) {
          messages.push(`${label} is now ${money(after.price)}, down from ${money(item.priceAtAdd)} when you saved it.`);
          item.alertedPrice = after.price;
          changed = true;
        }
      }
      if (messages.length) emails.push({ user, messages });
    }
    if (changed) await writeUsers(users);
    return emails;
  });
  for (const { user, messages } of outgoing) {
    try {
      await sendEmail({
        to: user.email,
        subject: 'An item on your Lushlyn wishlist has changed',
        text: `Hello ${user.name},\n\n${messages.join('\n')}\n\nView your wishlist: ${siteUrl()}/account.html\n\nTo stop these emails: ${siteUrl()}/api/account/unsubscribe?u=${user.id}&t=${unsubscribeToken(ACCOUNT_SECRET, user.id)}`,
      });
    } catch (error) {
      console.error(`Wishlist alert for user ${user.id} failed: ${error.message}`);
    }
  }
}

// ----- account routes -----
app.get('/api/account/me', requireUser, (req, res) => res.json(publicUser(req.user)));

app.post('/api/account/signup', wrap(async (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase().slice(0, 200);
  const name = String(req.body?.name || '').trim().slice(0, 80);
  const password = String(req.body?.password || '');
  if (!/^\S+@\S+\.\S+$/.test(email) || !name) return res.status(400).json({ message: 'Enter your name and a valid email address.' });
  if (password.length < 8 || password.length > 200) return res.status(400).json({ message: 'Your password needs at least 8 characters.' });
  const user = await withLock(async () => {
    const users = await readUsers();
    if (users.some(entry => entry.email === email)) return null;
    const created = {
      id: Math.max(0, ...users.map(entry => entry.id)) + 1, email, name, passwordHash: hashPassword(password),
      createdAt: new Date().toISOString(), reminders: req.body?.reminders === true, lastReminderAt: null, wishlist: [],
    };
    users.push(created);
    await writeUsers(users);
    return created;
  });
  if (!user) return res.status(409).json({ message: 'An account with this email already exists. Please sign in instead.' });
  startUserSession(res, user.id);
  res.status(201).json(publicUser(user));
}));

app.post('/api/account/login', wrap(async (req, res) => {
  const key = `account:${req.ip}`;
  if (isLockedOut(key)) return res.status(429).json({ message: 'Too many sign-in attempts. Please wait 15 minutes.' });
  const email = String(req.body?.email || '').trim().toLowerCase();
  const user = (await readUsers()).find(entry => entry.email === email);
  if (!user || !verifyPassword(String(req.body?.password || ''), user.passwordHash)) {
    recordFailure(key);
    await new Promise(resolve => setTimeout(resolve, 800));
    return res.status(401).json({ message: 'Wrong email or password.' });
  }
  loginAttempts.delete(key);
  startUserSession(res, user.id);
  res.json(publicUser(user));
}));

app.post('/api/account/logout', (req, res) => {
  userSessions.delete(readCookie(req, COOKIE_NAME));
  res.append('Set-Cookie', `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
  res.json({ ok: true });
});

app.put('/api/account/preferences', requireUser, wrap(async (req, res) => {
  const result = await changeUser(req.user.id, user => { user.reminders = req.body?.reminders === true; });
  if (result.message) return res.status(result.status).json({ message: result.message });
  res.json(publicUser(result.user));
}));

app.get('/api/account/wishlist', requireUser, wrap(async (req, res) => {
  const products = catalogueMap(await readProducts());
  const items = req.user.wishlist
    .map(item => {
      const product = products.get(item.productId);
      if (!product) return null;
      return {
        productId: product.id, color: item.color, name: product.name, price: product.price, image: product.image, bg: product.bg,
        categoryLabel: product.categoryLabel, available: stockFor(product, item.color), addedAt: item.addedAt,
      };
    })
    .filter(Boolean);
  res.json({ items });
}));

app.post('/api/account/wishlist', requireUser, wrap(async (req, res) => {
  const productId = Number(req.body?.productId);
  const color = String(req.body?.color || '').trim().slice(0, 32);
  const product = catalogueMap(await readProducts()).get(productId);
  if (!product) return res.status(400).json({ message: 'That product is no longer available.' });
  const options = Array.isArray(product.colors) ? product.colors : [];
  const option = options.find(entry => entry.name.toLowerCase() === color.toLowerCase());
  if (options.length && !option) return res.status(400).json({ message: 'Please choose a colour to save.' });
  if (!options.length && color) return res.status(400).json({ message: 'This product has no colour options.' });
  const canonicalColor = option ? option.name : '';
  const result = await changeUser(req.user.id, user => {
    if (user.wishlist.some(item => item.productId === productId && item.color === canonicalColor)) return undefined;
    if (user.wishlist.length >= WISHLIST_LIMIT) return { status: 400, message: `Your wishlist can hold up to ${WISHLIST_LIMIT} items.` };
    user.wishlist.push({ productId, color: canonicalColor, addedAt: new Date().toISOString(), priceAtAdd: product.price, alertedPrice: null, restockAlerted: false });
    return undefined;
  });
  if (result.message) return res.status(result.status).json({ message: result.message });
  res.status(201).json({ ok: true });
}));

app.delete('/api/account/wishlist', requireUser, wrap(async (req, res) => {
  const productId = Number(req.query.productId);
  const color = String(req.query.color || '');
  const result = await changeUser(req.user.id, user => {
    user.wishlist = user.wishlist.filter(item => !(item.productId === productId && item.color === color));
  });
  if (result.message) return res.status(result.status).json({ message: result.message });
  res.json({ ok: true });
}));

app.post('/api/account/forgot', wrap(async (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  const user = (await readUsers()).find(entry => entry.email === email);
  if (user) {
    const token = makeResetToken(ACCOUNT_SECRET, user);
    try {
      await sendEmail({
        to: user.email,
        subject: 'Reset your Lushlyn password',
        text: `Hello ${user.name},\n\nUse this link to choose a new password. It works for one hour and only once:\n${siteUrl()}/account.html?reset=${encodeURIComponent(token)}\n\nIf you did not ask for this, you can ignore this email.`,
      });
    } catch (error) {
      console.error(`Password reset email failed: ${error.message}`);
    }
  }
  // Same reply whether or not the account exists, so this form can't be used to find accounts.
  res.json({ message: 'If an account exists for that email, a reset link is on its way.' });
}));

app.post('/api/account/reset', wrap(async (req, res) => {
  const token = String(req.body?.token || '');
  const password = String(req.body?.password || '');
  if (password.length < 8 || password.length > 200) return res.status(400).json({ message: 'Your password needs at least 8 characters.' });
  const userId = Number(token.split('.')[0]);
  const user = (await readUsers()).find(entry => entry.id === userId);
  if (!user || !checkResetToken(ACCOUNT_SECRET, user, token)) return res.status(400).json({ message: 'This reset link is invalid or has expired. Please request a new one.' });
  await changeUser(userId, entry => { entry.passwordHash = hashPassword(password); });
  for (const [sessionToken, session] of userSessions) if (session.userId === userId) userSessions.delete(sessionToken);
  res.json({ message: 'Your password has been changed. You can sign in now.' });
}));

app.get('/api/account/unsubscribe', wrap(async (req, res) => {
  const userId = Number(req.query.u);
  const given = Buffer.from(String(req.query.t || ''));
  const expected = Buffer.from(unsubscribeToken(ACCOUNT_SECRET, userId));
  const valid = Number.isInteger(userId) && given.length === expected.length && crypto.timingSafeEqual(given, expected);
  if (valid) await changeUser(userId, user => { user.reminders = false; });
  res.type('html').send(valid
    ? '<p>You will no longer receive wishlist emails. <a href="/">Back to Lushlyn</a></p>'
    : '<p>This link is not valid. You can change email preferences from your account page.</p>');
}));

// ---------- admin data: orders, customers, backups ----------
app.get('/api/admin/orders', requireAdmin, wrap(async (_req, res) => {
  const rows = db.prepare('SELECT data FROM orders ORDER BY created_at DESC LIMIT 300').all();
  res.json(rows.map(row => JSON.parse(row.data)));
}));

app.get('/api/admin/customers', requireAdmin, wrap(async (_req, res) => {
  const users = await readUsers();
  res.json(users.map(user => ({ id: user.id, name: user.name, email: user.email, reminders: user.reminders, wishlistItems: user.wishlist.length, createdAt: user.createdAt })));
}));

app.get('/api/admin/backup', requireAdmin, wrap(async (_req, res) => {
  const file = backupDatabase(db, DATA_DIR);
  res.download(file, 'lushlyn-backup.sqlite');
}));

app.get('/health', (_req, res) => res.json({ ok: true }));

// Clear out expired admin sessions and old failed-login records, so memory doesn't grow forever.
setInterval(() => {
  const now = Date.now();
  for (const [token, expiry] of sessions) if (expiry < now) sessions.delete(token);
  for (const [ip, attempts] of loginAttempts) if (attempts.until < now && now - attempts.last > LOGIN_WINDOW_MS) loginAttempts.delete(ip);
  for (const [token, session] of userSessions) if (session.expiry < now) userSessions.delete(token);
}, LOGIN_WINDOW_MS).unref();

// Daily wishlist reminders: at most one email per user per week, only for items still in stock.
setInterval(() => {
  sendWishlistReminders()
    .then(count => { if (count) console.log(`Sent ${count} wishlist reminder email(s).`); })
    .catch(error => console.error('Wishlist reminder run failed:', error.message));
}, 24 * 60 * 60 * 1000).unref();

// Daily database backup, keeping the newest 14 copies in DATA_DIR/backups.
setInterval(() => {
  try { backupDatabase(db, DATA_DIR); } catch (error) { console.error('Backup failed:', error.message); }
}, 24 * 60 * 60 * 1000).unref();

app.listen(PORT, () => console.log(`Lushlyn store running on http://localhost:${PORT}`));
