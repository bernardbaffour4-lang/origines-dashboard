# Origines Parts — Multi-channel Dashboard

One place for eBay and website (Wix) orders, stock and performance.

**Rule of the architecture:** channels are synced *into your own Postgres database*,
and the dashboard only ever reads from that database. That keeps it fast, lets you
combine channels, and keeps history beyond what each API returns.

```
eBay APIs ─┐
Wix APIs  ─┼─► /api/sync (cron, every 15 min) ─► Postgres ─► Dashboard pages
           │                                       │
           └──────── (next: push stock + tracking back to channels)
```

## What's in this first version

| Area | Status |
|---|---|
| Database schema: products, fitment, listings, stock movements, orders, items, shipments, fees, returns, sync log | ✅ |
| eBay OAuth (connect, callback, auto token refresh) | ✅ |
| eBay order sync (Sell Fulfillment API, incremental, incl. marketplace fees) | ✅ |
| Wix order sync (eCommerce Search Orders) | ✅ |
| Matching order lines to your products by SKU; stock is taken off once per new order and logged | ✅ |
| Overview: revenue, orders, AOV, revenue after fees (vs previous period), daily revenue by channel, channel split, alerts, latest orders | ✅ |
| Orders: unified list, search (order no., buyer, postcode, SKU, item title), filter by channel/status, late-dispatch highlight | ✅ |
| Connections: connect eBay, sync log | ✅ |
| Password protection for the whole dashboard | ✅ |
| Listings: eBay listing health (age, stock, watchers, missing SKUs, variations, auctions) | ✅ |
| Automatic end & relist of Buy It Now listings older than 25 days (6am UK daily), with on/off switch, retry of failed relists, and history | ✅ |
| Inventory, shipping labels, returns, messages, reports | Next |

## Stack

Next.js 15 (App Router) · TypeScript · Tailwind CSS 4 · Drizzle ORM · Postgres · Recharts

## 1. Run it locally

```bash
npm install
cp .env.example .env.local        # fill in DATABASE_URL and DASHBOARD_PASSWORD at least
npm run db:migrate                # creates the tables
npm run db:seed                   # optional: demo products + 60 days of fake orders
npm run dev                       # http://localhost:3000  (login: DASHBOARD_USER / DASHBOARD_PASSWORD)
```

Remove the demo data any time with `npm run db:seed -- --clear`.

**Database:** create a free Postgres on [Supabase](https://supabase.com) or [Neon](https://neon.tech)
and paste its connection string into `DATABASE_URL`. (Use the *pooled* connection string on Vercel.)

## 2. Connect eBay

1. developer.ebay.com → **Application Keys** → Production keyset: copy **App ID** → `EBAY_CLIENT_ID`
   and **Cert ID** → `EBAY_CLIENT_SECRET`.
2. **User Tokens** → *Get a Token from eBay via Your Application* → add / edit your **RuName**:
   - **Your auth accepted URL:** `https://YOUR-DOMAIN/api/ebay/callback`
   - Production only accepts **HTTPS** URLs, so localhost won't work. Either deploy first (step 4)
     or run `ngrok http 3000` and use the `https://….ngrok-free.app/api/ebay/callback` address.
   - Put the **RuName string** (looks like `Your_Name-YourApp-PRD-abc123-xyz`) in `EBAY_RUNAME`.
3. Open the dashboard → **Connections** → **Connect eBay** → sign in and agree.
4. Press **Sync now**. The first run pulls the last 90 days.

The refresh token lasts about 18 months; the Connections page shows when you'll need to reconnect.

> Item SKUs: stock matching works by SKU. Make sure your eBay listings (Custom label / SKU)
> and Wix products use the same SKU as the `products` table.

## 3. Connect Wix

1. Wix → **Account settings → API Keys** → generate a key with permission to read
   eCommerce / Stores orders → `WIX_API_KEY`.
2. Your site ID is the GUID in your Wix dashboard URL (`/dashboard/<site-id>/…`) → `WIX_SITE_ID`.
3. Press **Sync now**.

Wix's search can't filter by "last updated", so each sync re-reads the last 30 days of
orders to catch status changes (paid → shipped → refunded).

## 4. Deploy (Vercel)

1. Push this folder to a GitHub repo and import it in Vercel.
2. Add every variable from `.env.example` in Vercel → Settings → Environment Variables.
3. Run migrations against the production database once: `DATABASE_URL=... npm run db:migrate`.
4. **Scheduled sync:** `vercel.json` asks Vercel Cron to call `/api/sync` every 15 minutes and Vercel
   sends your `CRON_SECRET` automatically. Vercel's free Hobby plan only allows **daily** cron jobs;
   on Hobby, use [cron-job.org](https://cron-job.org) (free) to call
   `https://YOUR-DOMAIN/api/sync` every 15 min with header `Authorization: Bearer <CRON_SECRET>`.

## Listings & automatic relisting

- `/listings` shows every active eBay listing with its age, stock, sold count and watchers, plus filters for
  what's due, missing SKUs and out-of-stock items.
- Every morning at **06:00 UTC** (6am UK in winter, 7am in summer — Vercel schedules in UTC) `/api/relist`:
  1. refreshes all active listings from eBay (Trading API `GetMyeBaySelling`),
  2. retries any listing that was ended but not relisted last time,
  3. for each **Buy It Now** listing older than `RELIST_AGE_DAYS` (25): `EndFixedPriceItem` → `RelistFixedPriceItem`
     with the current available quantity, and points the listing row at the new item number.
- Not relisted automatically: auctions, multi-variation listings, listings with 0 stock.
- A relist gives a **new item number** — watchers and the "sold" count on the listing reset, and eBay insertion
  fees apply if you're over your free listing allowance.
- If ending works but relisting fails, the item is offline: it shows in red on Listings and Overview and is retried
  on every run (up to 5 times).
- Switch it off any time with the toggle on the Listings page (no redeploy needed).

## Dead-stock pricing

`/pricing` marks down items that haven't sold for 90+ days and adds a small flash discount in peak UK
browsing hours. It only manages eBay **Buy It Now** listings that have a **SKU** and a **cost**.

**Rules** (all in `src/lib/pricing/config.ts`):
- Days unsold = since the last sale of that SKU (any channel), or since first listed. Relisting doesn't reset it.
- Markdowns off the original price: 90d −10%, 120d −18%, 180d −28%, 270d −38%, 365d −50%.
  At most −15% per step and one step every 14 days.
- Floor: never below a **20% net margin** after cost, **7% VAT** (flat-rate style), eBay fees (13% + 30p) and postage.
  After 365 days the floor drops to break-even.
- Flash: −5% weekday 7–10pm, −7% Sunday 6–10pm, −4% Saturday 9am–12pm (UK time, BST handled), never below the floor.
- Under 15 views/month → "fix the listing" instead of a cut. 3+ watchers → "send them an offer" first.
- If you change a price yourself on eBay, the engine takes your price as the new starting point.

**Modes** (switch on the page): **Off** · **Preview** (default — shows what it would do, changes nothing) · **Live**.

**Set up:**
1. Run the migration once: `DATABASE_URL=... npm run db:migrate` (adds `pricing_items` and `pricing_log`).
2. Open **Dead-stock pricing** → *Download cost sheet* → fill in `cost` (ex-VAT) and `postage`, ideally
   `stocked_since` (YYYY-MM-DD or DD/MM/YYYY) → save as CSV → *Upload*.
3. Check the Preview, then switch to **Live**.
4. Cron: `vercel.json` calls `/api/pricing/run` every 15 minutes. On Vercel's Hobby plan add it to
   cron-job.org like `/api/sync` (header `Authorization: Bearer <CRON_SECRET>`).

Every change is logged in `pricing_log` (shown on the page) — your record of when each price applied.
Not automated yet: sending offers to watchers (shown as a to-do with the price) and Wix prices.

## Inventory — one record per physical item

`/inventory` treats every listed item as an individual **unit**, even when two listings have identical details.

- Each unit gets its own number (U0001, U0002 …). It is written onto the eBay **custom label** and the Wix
  **SKU** as `<part number>-U0012`, e.g. `7493639-U0012`. Each channel keeps its own part number; only the
  unit number is added.
- A unit is linked to at most one eBay listing and one Wix product. Sales are matched to the exact unit by the
  eBay item number / Wix product bought (then by the unit number in the SKU) — twins are never confused.
- **Every 5 minutes** (`/api/sync`): orders are fetched; eBay listings and Wix products refreshed; new ones get a
  unit; a part number that appears **exactly once on eBay and exactly once on Wix** is paired automatically;
  **sold units close their partner** (eBay listing ended, Wix product out of stock); missing unit numbers are
  written (time-limited per run — any left over continue next run).
- Twins and near-miss part numbers are **suggested** for pairing; you confirm. You can also pair by typing a unit
  number, or unpair (unpaired items are never auto-paired again).
- A listing copied with eBay "Sell similar" (which copies the custom label) gets its own new unit number.
- **Nothing re-opens automatically.** "Mark available again" changes the status only — relist yourself.
- Not closed automatically: eBay auctions and multi-variation listings (shown under "Needs you").
- The 6am relist job never relists a sold unit.
- Pricing and Sales insights read the part number without `-U0012`, so they work exactly as before.
- Off switch at the top of the page (no redeploy needed).

Wix needs `WIX_API_KEY` (permission to manage Wix Stores products and inventory, and read eCommerce orders) and
`WIX_SITE_ID`. Database change: run `drizzle/0003_inventory_units.sql` in Supabase SQL Editor (safe to run twice).

## Project map

```
src/
  db/schema.ts               ← all tables (edit here, then npm run db:generate && npm run db:migrate)
  db/index.ts                ← database connection
  lib/ebay/config.ts         ← env + scopes
  lib/ebay/auth.ts           ← consent URL, code exchange, token refresh, ebayFetch()
  lib/ebay/orders.ts         ← eBay → unified order mapping + sync
  lib/ebay/trading.ts        ← eBay Trading API (XML) client: active listings, end, relist
  lib/ebay/listings.ts       ← listing sync + the end & relist job
  app/listings/page.tsx      ← Listings health page
  app/api/relist             ← end & relist job (cron 6am + "Run now")
  lib/pricing/config.ts      ← dead-stock pricing settings (fees, VAT, margin, markdowns, flash hours)
  lib/pricing/engine.ts      ← the pricing rules (pure, no database)
  lib/pricing/run.ts         ← builds the price plan and pushes changes to eBay
  app/pricing/page.tsx       ← Dead-stock pricing page
  app/api/pricing/*          ← run (cron every 15 min), mode, cost upload, cost sheet download
  lib/wix/orders.ts          ← Wix → unified order mapping + sync
  lib/sync/upsert-order.ts   ← shared upsert, SKU matching, stock movements
  lib/queries.ts             ← all dashboard read queries (KPIs, charts, alerts, order list)
  app/page.tsx               ← Overview
  app/orders/page.tsx        ← Orders
  app/settings/page.tsx      ← Connections + sync log
  app/api/ebay/connect       ← starts eBay OAuth
  app/api/ebay/callback      ← eBay redirects here
  app/api/sync               ← runs all syncs (cron + "Sync now")
  middleware.ts              ← dashboard password + cron secret
scripts/seed.ts              ← demo data
drizzle/                     ← SQL migrations
```

## Suggested next steps

1. **Inventory page** – products table with OEM numbers, fitment, bin location, stock edits (writes `stock_movements`).
2. **Push stock to channels** – after each sale, update quantity on the *other* channel
   (eBay Inventory API `bulkUpdatePriceQuantity`, Wix Inventory API). Check first whether your eBay
   listings were made in Seller Hub: those must be migrated (`bulkMigrateListing`) before the
   Inventory API can manage them.
3. **Shipping** – Royal Mail Click & Drop API for labels, then send tracking back to eBay
   (Fulfillment API `createShippingFulfillment`) and Wix (Order Fulfillments API).
4. **Real profit** – add cost price + postage + eBay Finances API transactions for exact fees.
5. **Webhooks** – eBay Notification API and Wix webhooks for near-instant new orders.
6. Replace the Basic-auth login with proper user accounts (Auth.js or Clerk) when staff need access.

## Notes

- The original API payload of every order is kept in `orders.raw`, so if a field isn't mapped
  the way you want, check the real payload there and adjust the `normalise…Order` function.
- Never commit `.env.local` — it holds your eBay and Wix secrets.
