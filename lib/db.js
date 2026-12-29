// SQLite storage (built into Node 22.13+; no extra packages). The database is one file: DATA_DIR/lushlyn.sqlite.
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export function openDatabase(dataDir) {
  fs.mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(path.join(dataDir, 'lushlyn.sqlite'));
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS products (id INTEGER PRIMARY KEY, data TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS orders (reference TEXT PRIMARY KEY, status TEXT NOT NULL, created_at TEXT NOT NULL, data TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY, email TEXT NOT NULL UNIQUE, data TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS paid_references (reference TEXT PRIMARY KEY, paid_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS counters (name TEXT PRIMARY KEY, value INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `);
  return db;
}

// Runs fn inside one all-or-nothing transaction.
export function inTransaction(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function replaceProducts(db, list) {
  db.prepare('DELETE FROM products').run();
  const insert = db.prepare('INSERT INTO products (id, data) VALUES (?, ?)');
  for (const product of list) insert.run(Number(product.id), JSON.stringify(product));
}

export function upsertOrder(db, order) {
  db.prepare(`INSERT INTO orders (reference, status, created_at, data) VALUES (?, ?, ?, ?)
    ON CONFLICT(reference) DO UPDATE SET status = excluded.status, data = excluded.data`)
    .run(order.reference, order.status, order.created_at, JSON.stringify(order));
}

export function upsertUser(db, user) {
  db.prepare(`INSERT INTO users (id, email, data) VALUES (?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET email = excluded.email, data = excluded.data`)
    .run(user.id, user.email, JSON.stringify(user));
}

export function addPaid(db, reference) {
  db.prepare('INSERT OR IGNORE INTO paid_references (reference, paid_at) VALUES (?, ?)').run(reference, new Date().toISOString());
}

export function setCounter(db, name, value) {
  db.prepare('INSERT INTO counters (name, value) VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value').run(name, value);
}

export function getCounter(db, name) {
  const row = db.prepare('SELECT value FROM counters WHERE name = ?').get(name);
  return row ? Number(row.value) : 0;
}

// One-time import of the old JSON files (and the seed catalogue on a brand-new install).
// The old files are renamed to *.migrated, not deleted, so you can check the import.
export function migrateLegacyFiles(db, dataDir, seedFile) {
  if (db.prepare("SELECT value FROM meta WHERE key = 'legacy_import'").get()) return;
  const seed = JSON.parse(fs.readFileSync(seedFile, 'utf8'));
  const read = name => {
    const file = path.join(dataDir, name);
    return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
  };
  const seedById = new Map(seed.map(product => [Number(product.id), product]));
  const products = (read('products.json') || seed).map(product => ({
    ...product,
    stock: typeof product.stock === 'number' ? product.stock : null,
    pricing: product.pricing ?? seedById.get(Number(product.id))?.pricing ?? { bundles: [], bulk: null },
  }));
  const orders = read('orders.json') || [];
  const users = read('users.json') || [];
  const paid = read('paid-references.json') || [];
  const counters = read('counters.json') || {};
  inTransaction(db, () => {
    replaceProducts(db, products);
    for (const order of orders) upsertOrder(db, order);
    for (const user of users) upsertUser(db, user);
    for (const reference of paid) addPaid(db, reference);
    if (counters.lastProductId) setCounter(db, 'lastProductId', Number(counters.lastProductId));
    db.prepare("INSERT INTO meta (key, value) VALUES ('legacy_import', ?)").run(new Date().toISOString());
  });
  for (const name of ['products.json', 'orders.json', 'users.json', 'paid-references.json', 'counters.json']) {
    const file = path.join(dataDir, name);
    if (fs.existsSync(file)) fs.renameSync(file, `${file}.migrated`);
  }
}

// Writes a consistent copy of the database to DATA_DIR/backups and keeps only the newest `keep` copies.
export function backupDatabase(db, dataDir, keep = 14) {
  const folder = path.join(dataDir, 'backups');
  fs.mkdirSync(folder, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const file = path.join(folder, `lushlyn-${stamp}-${crypto.randomBytes(3).toString('hex')}.sqlite`);
  db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
  const files = fs.readdirSync(folder).filter(name => /^lushlyn-.*\.sqlite$/.test(name)).sort();
  for (const old of files.slice(0, Math.max(0, files.length - keep))) fs.rmSync(path.join(folder, old));
  return file;
}
