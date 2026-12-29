// Run with: node test/pricing.test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { lineTotal } from '../lib/pricing.js';

const browserSource = fs.readFileSync(new URL('../public/pricing.js', import.meta.url), 'utf8');
const sandbox = {};
vm.runInNewContext(browserSource, sandbox);
const browser = sandbox.lushlynPricing.lineTotal;

const handCream = { price: 1000, pricing: { bundles: [{ size: 12, price: 9500 }, { size: 6, price: 5000 }], bulk: null } };
const holder = { price: 1000, pricing: { bundles: [], bulk: { minQty: 3, unitPrice: 800 } } };
const plain = { price: 300, pricing: { bundles: [], bulk: null } };

const cases = [
  [handCream, 1, 1000], [handCream, 6, 5000], [handCream, 7, 6000], [handCream, 12, 9500], [handCream, 13, 10500], [handCream, 18, 14500],
  [holder, 1, 1000], [holder, 2, 2000], [holder, 3, 2400], [holder, 10, 8000],
  [plain, 4, 1200],
];

for (const [product, qty, expected] of cases) {
  assert.equal(lineTotal(product, qty), expected, `server: qty ${qty} expected ${expected}`);
  assert.equal(browser(product, qty), expected, `browser: qty ${qty} expected ${expected}`);
}
console.log(`pricing tests passed (${cases.length} cases, server and browser agree)`);
