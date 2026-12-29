# Lushlyn Store

A responsive Nigerian storefront for Beauty, Water Bottles and Ladies' Essentials. Includes search, category filters, sorting, a browser-persistent demo cart, WhatsApp ordering and a Paystack-hosted online checkout flow.

## Run locally

Requirements: Node.js 18 or later.

```powershell
npm install
Copy-Item .env.example .env
```

On Windows Command Prompt, use `copy .env.example .env` instead of `Copy-Item`.

Open `.env` in Notepad and set a strong `ADMIN_PASSWORD`. Leave Paystack payments disabled until you have a Paystack account and test secret key; then add your **Paystack test secret key** to `.env`. Start the store with:

```bash
npm start
```

Open `http://localhost:3000`. Do not use a live key until the website has been deployed over HTTPS and tested.

## Payments

- WhatsApp: edit `WHATSAPP_NUMBER` near the top of `app.js`, using international format without `+` (Nigeria example: `2348012345678`).
- Paystack: the browser sends cart product IDs and quantities to the server. The server calculates prices from its own catalogue, initializes the transaction with Paystack, and redirects to Paystack-hosted checkout. The return page asks the server to verify the transaction. The secret key stays server-side.
- Copy `.env.example` to `.env` and set `PAYSTACK_SECRET_KEY`, `PUBLIC_SITE_URL`, and a strong unique `ADMIN_PASSWORD`. Configure the Paystack webhook URL as `https://YOUR-DOMAIN/api/payments/webhook`.
- For production, use your Paystack **live** secret key only in the hosting provider's server-side environment variables. Never put secret keys in `app.js`, HTML, source control, or a public file.
- The backend stores checkout order snapshots in a local JSON file, verifies payments against the saved checkout prices (not the current catalogue), and includes a signed Paystack webhook for reconciliation. This is file-based storage, not a transactional database. Inventory is deducted once after verified payment; simultaneous checkouts can still race for the last unit, so use a database-backed stock reservation system before scaling.

## Before launch

1. The initial catalogue is populated from the product photos and prices supplied by Lushlyn. Manage products through `/admin`; the server now supports Beauty, Water Bottles and Ladies’ Essentials.
2. Product photos supplied by Lushlyn are cropped and lightly enhanced in the `images/` folder. Add future product photos there and set each product image path in `app.js`.
3. The WhatsApp number is set to +234 902 547 1562. Update contact details in `index.html` if they change.
4. Online payments remain unavailable until Lushlyn opens and verifies a Paystack account and configures a server-side test secret key.
5. Deploy the Node app to a host that supports server-side Node.js, HTTPS and environment variables. Set `PUBLIC_SITE_URL` to the final HTTPS domain.
6. Before scaling, migrate JSON files to a database, add stock reservations and an admin order-management screen, configure delivery fees, and test the signed Paystack webhook on your deployed HTTPS domain.

## Files

- `index.html`, `styles.css`, `app.js`: storefront and customer checkout UI
- `server.js`: server-side Paystack initialization and verification
- `payment-success.html`: payment return and verification page
- `.env.example`: server environment template

## Admin: managing products

1. Set `ADMIN_PASSWORD` in your `.env` file (or your host's environment settings).
2. Start the server with `npm install` then `npm start`.
3. Open `/admin` on your site, sign in, and add, edit or delete products. Prices, descriptions and photos update on the store straight away.

Products are saved to `data/products.json`. On hosts with temporary storage, set `DATA_DIR` to a folder on a persistent disk, or the product list resets when the server restarts.

Photos: in the admin, choose a JPG, PNG or WebP photo (up to 5 MB). It is saved in `DATA_DIR/uploads` and served at `/uploads/...`. You can also paste a photo link instead.

Stock: each product has an "Items left in stock" number. The store shows "Only N left" at 5 or fewer and "Sold out" at 0, and the bag can't go above the number left. Paystack orders are checked against stock at checkout, and stock goes down once a payment is confirmed. WhatsApp orders don't change stock automatically, so update the number in the admin after you confirm a WhatsApp order. Products saved before stock was added show no stock limit until you set a number.

Checkout order snapshots and payment status are stored in `DATA_DIR/orders.json`. Back up this folder and use persistent storage on your host. This file-based implementation is suitable for initial testing, not concurrent high-volume sales.

## Product colour options

The admin can add colour choices while creating or editing a product. Each option has a customer-facing name and a swatch colour (for example, Blue `#2563eb` or Black `#171717`). Save the product to publish its available colours. Customers can select one of those colours on the product card; the selected colour is carried into the cart, WhatsApp order message, and Paystack order metadata/record. Products with no configured colours do not show a colour selector.

Colour options are choices for the product as a whole. The existing stock field remains the total stock across all colours; it does not track separate stock quantities per colour.


### Individual stock per colour
Products with colour options now have a separate quantity for every colour in the admin editor. For example, Blue = 5, Black = 3, White = 8. The storefront shows each colour's remaining quantity, disables sold-out swatches, and prevents adding more of a selected colour than is available. Paystack checkout checks each colour separately, and successful verified payments reduce only the purchased colour's stock. For products without colour options, use the regular product stock field. WhatsApp orders are still requests for the store to confirm; update stock in the admin after confirming a WhatsApp sale.

## Bundle and bulk deals

Each product can have bundle deals and one bulk deal, set in the admin:

- Bundle deals: `12:9500, 6:5000` means 12 for ₦9,500 and 6 for ₦5,000. Larger bundles are applied first; leftover items are charged at the normal price.
- Bulk deal: `3:800` means 3 or more cost ₦800 each. When it applies, it replaces the bundle and normal pricing for that line.

The same rule runs on the server (which sets the charged amount) and in the browser (which shows the cart total), so keep the two copies in `lib/pricing.js` and `public/pricing.js` matching. Run `node test/pricing.test.mjs` after changing either one.

## Reverse proxies and security

- If the site runs behind a host's reverse proxy, set `TRUST_PROXY=1` so admin login throttling uses the real visitor IP.
- The server sends a Content-Security-Policy header. Scripts may only come from the site itself, so keep scripts in separate `.js` files rather than inline.
- Pending orders are saved before a Paystack transaction starts. Orders with status `pending` that never completed are marked `failed`.
- Product IDs are never reused, even after a product is deleted.

## Customer accounts and wishlist

- Customers create an account at `/account.html` (name, email, password of at least 8 characters). Passwords are hashed with scrypt. Sign-in uses an httpOnly cookie that lasts 30 days. Checkout still works without an account.
- Heart buttons on product cards save items to the wishlist, including the chosen colour. Signed-out visitors are sent to the account page first.
- Reminders: once a day the server emails users who have items in stock on their wishlist, at most once a week. Users can switch reminders off in their account, or with the unsubscribe link in every email.
- Alerts: when an admin saves a product, users who saved it get an email if the price has dropped below the price they saw when they saved it, or if a colour or product is back in stock. Each alert is sent once per change.
- Password reset: "Forgot your password?" emails a link that works for one hour and only once.

### Setup
1. Create a Resend account, verify your sending domain, and create an API key.
2. Set `RESEND_API_KEY`, `RESEND_FROM`, `ACCOUNT_SECRET` (a long random string) and `PUBLIC_SITE_URL` (the HTTPS domain) in your host's environment.
3. Without `RESEND_API_KEY` the emails are printed to the server log, so you can test the flow locally.

### Limits to know about
- Users, wishlists and sessions are stored in JSON files (`DATA_DIR/users.json`). Sessions are held in memory, so customers are signed out after a server restart. Move users and sessions into a database before growing.
- Keep `ACCOUNT_SECRET` fixed. Changing it breaks unsubscribe and reset links already sent.
- The sign-up form says when an email is already registered. This is a common trade-off; it can be hidden later if needed.

## Database, admin data and backups (replaces the JSON files)

- Everything is stored in one SQLite file: `DATA_DIR/lushlyn.sqlite`. It needs Node 22.13 or newer (set on your host).
- On first start, the server imports your old JSON files and renames them `*.migrated`. Keep those until you've checked the data.
- Admin → "Orders, customers and backups" shows the latest 300 orders (with customer details and any stock shortfall flag), all customer accounts (never password hashes), and a button to download a backup.
- Backups: the server also saves a copy daily to `DATA_DIR/backups` and keeps the newest 14. Download an off-site copy regularly too, because a disk failure takes the backups with it.
- To inspect the file directly, open it with DB Browser for SQLite on your computer, or run `sqlite3 lushlyn.sqlite` on the server.
- Run `npm test` to check pricing, accounts and the database layer.
