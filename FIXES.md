# Lushlyn V3 → V4 fixes

## Changes made
- Added Water Bottles as a supported backend and admin product category.
- Escaped catalogue-controlled text before inserting it into storefront HTML; constrained image paths and product background colours.
- Validated and normalized the saved browser cart, and aggregated duplicate product IDs before server-side stock/quantity validation.
- Saved immutable order and price snapshots when Paystack initializes checkout; payment verification now compares against the checkout snapshot rather than the live product catalogue.
- Added a signed Paystack webhook endpoint at `/api/payments/webhook`, with a server-side transaction verification call before updating payment status and stock.
- Persisted basic checkout order records and payment status in `DATA_DIR/orders.json`.
- Added basic admin login throttling and baseline security response headers.
- Updated the setup guide for Windows PowerShell and Command Prompt.

## Validation performed
- `node --check server.js`
- `node --check public/app.js`
- `node --check public/admin.js`
- Parsed the seed catalogue and confirmed all referenced local product images exist.

## Still required before a live launch
- Install dependencies with `npm install` on your Windows computer; package installation could not be completed in this review environment.
- Configure a strong `ADMIN_PASSWORD` and your Paystack test credentials in `.env` after opening a Paystack account.
- Test the complete Paystack test-mode checkout and configure the webhook URL in Paystack.
- Use HTTPS and persistent storage on the hosting provider.
- This version uses JSON files, not a transactional database. Simultaneous purchases can still race for the last stock unit. Add database-backed stock reservations and a full admin order-management screen before scaling.
- Test all pages in real desktop and mobile browsers before accepting customers.

## Colour selection feature update
- Added administrator-managed per-product colour options with a name and hex swatch value.
- Added customer-facing colour swatches and a selected-colour label on product cards.
- Preserved the selected colour as a separate cart line, and included it in WhatsApp order text and Paystack order metadata/records.
- Server validates requested colours against each product's saved available-colour list.
- Stock remains a shared total for the product across all colours; individual colour-level inventory is not implemented.


### Individual stock per colour
Products with colour options now have a separate quantity for every colour in the admin editor. For example, Blue = 5, Black = 3, White = 8. The storefront shows each colour's remaining quantity, disables sold-out swatches, and prevents adding more of a selected colour than is available. Paystack checkout checks each colour separately, and successful verified payments reduce only the purchased colour's stock. For products without colour options, use the regular product stock field. WhatsApp orders are still requests for the store to confirm; update stock in the admin after confirming a WhatsApp sale.

# Lushlyn V4 → V5 fixes

## Changes made
- Bundle and bulk deals are now stored on each product (`pricing`), set in the admin, and calculated by one shared rule (`lib/pricing.js` on the server, `public/pricing.js` in the browser). The hardcoded product IDs 2 and 4 are gone. Seed products carry the same deals as before.
- Existing saved products that have no `pricing` field take it from the seed catalogue with the same ID, so the Hand Cream and Phone Suction Holder deals keep working after upgrading. Check the admin once after upgrading.
- Product IDs are never reused: a counter in `DATA_DIR/counters.json` records the highest ID issued.
- Every JSON file (products, orders, paid references, counters) is written to a temporary file and then swapped in, so a crash mid-write can't corrupt it.
- Checkout saves a pending order before calling Paystack. If Paystack fails, the order is marked `failed`. If the order can't be saved, Paystack is not called.
- Verification returns an error, not a false success, when a payment is confirmed but stock or the order record can't be updated. The customer is asked to keep their reference, and the webhook retries.
- Stock shortfalls (paid for more than was left) are logged and saved on the order as `stock_shortfall` for review, instead of being silently clamped to zero.
- `TRUST_PROXY` setting added, so login throttling uses the real visitor IP behind a reverse proxy.
- Content-Security-Policy header added. The inline script on the payment page moved to `payment-success.js` so inline scripts can be blocked.
- Expired admin sessions and old failed-login records are pruned every 15 minutes.
- Storefront: checkout is disabled if the product list fails to load; order lines skip missing products; products without an art type render a plain block instead of `art-undefined`.
- Admin: bundle and bulk deal fields added; the total stock field is only required when a product has no colour options.

## Testing
- `node --check` on server.js, lib/pricing.js, and all public JavaScript files.
- `node test/pricing.test.mjs` checks 11 quantity cases on both the server and browser copies of the pricing rule.
- Not run against a live server or real Paystack account in this environment (no package install is available here). Complete the Paystack test-mode checkout and the webhook test on your deployed HTTPS domain before accepting real orders.

## Still required before a live launch
- Run `npm install`, then `npm start`, and test checkout in Paystack test mode, including a failed payment and a webhook retry.
- Set `TRUST_PROXY=1` if the host uses a reverse proxy.
- Check `orders.json` for any order with a `stock_shortfall` field after each payment batch.
- Still JSON-file storage: concurrent checkouts for the last unit can still oversell. Use a database for stock reservations before scaling.

# Lushlyn v7 changes

## Bigger text
- All font sizes in `public/styles.css` scaled up by 30% (base text 14px → 18.2px; hero heading and mobile heading scaled to match).

## Sign-up gate
- The storefront, product list (`/api/products`), product photos (`/images`, `/uploads`), and checkout (`/api/payments/initialize`) now require a signed-in customer session. Signed-out visitors are redirected to `/account.html?next=index.html`.
- Enforced on the server (deny by default), so the catalogue cannot be read by calling the API directly.
- Left public on purpose: account pages and sign-in/reset API, admin pages and admin API (admin has its own login), Paystack webhook and payment-return page, `/health`.
- Known side effect: admin thumbnails of photos uploaded through the admin (`/uploads/...`) will not load in the admin page, because the admin browser has no customer session. Fix options: serve uploads from a public path, or let the admin page load them with its token.

## Not yet tested
- Could not run `npm install` or the test suite in the review environment. Run `npm test` and check sign-up → store, and signed-out → redirect, on a local server before launch.
