// Run with: node test/db.test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openDatabase, migrateLegacyFiles, backupDatabase, getCounter } from '../lib/db.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lushlyn-test-'));
fs.writeFileSync(path.join(dir, 'products.json'), JSON.stringify([{ id: 2, name: 'Hand cream', price: 1000, stock: 5, category: 'beauty' }]));
fs.writeFileSync(path.join(dir, 'orders.json'), JSON.stringify([{ reference: 'LUSHL-1-abcdef12', status: 'paid', created_at: '2026-01-01T00:00:00.000Z', amount: 1000 }]));
fs.writeFileSync(path.join(dir, 'users.json'), JSON.stringify([{ id: 1, email: 'a@b.co', name: 'A', wishlist: [] }]));
fs.writeFileSync(path.join(dir, 'paid-references.json'), JSON.stringify(['LUSHL-1-abcdef12']));
fs.writeFileSync(path.join(dir, 'counters.json'), JSON.stringify({ lastProductId: 9 }));
const seed = new URL('../products.seed.json', import.meta.url).pathname;

const db = openDatabase(dir);
migrateLegacyFiles(db, dir, seed);
assert.equal(db.prepare('SELECT COUNT(*) AS n FROM products').get().n, 1);
const product = JSON.parse(db.prepare('SELECT data FROM products').get().data);
assert.deepEqual(product.pricing, { bundles: [{ size: 12, price: 9500 }, { size: 6, price: 5000 }], bulk: null }, 'deals filled from seed');
assert.equal(product.stock, 5);
assert.equal(getCounter(db, 'lastProductId'), 9);
assert.equal(db.prepare('SELECT COUNT(*) AS n FROM orders').get().n, 1);
assert.equal(db.prepare('SELECT COUNT(*) AS n FROM users').get().n, 1);
assert.equal(db.prepare('SELECT COUNT(*) AS n FROM paid_references').get().n, 1);
assert.ok(fs.existsSync(path.join(dir, 'orders.json.migrated')), 'old file kept as .migrated');

migrateLegacyFiles(db, dir, seed); // second run must do nothing
assert.equal(db.prepare('SELECT COUNT(*) AS n FROM orders').get().n, 1, 'no duplicate import');

const file = backupDatabase(db, dir, 2);
const copy = new DatabaseSync(file);
assert.equal(copy.prepare('SELECT COUNT(*) AS n FROM products').get().n, 1, 'backup readable');
copy.close();
for (let i = 0; i < 3; i++) backupDatabase(db, dir, 2);
assert.ok(fs.readdirSync(path.join(dir, 'backups')).length <= 2, 'old backups pruned');
db.close();
console.log('database tests passed');
