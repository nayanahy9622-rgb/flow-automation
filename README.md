# TenTran AI — E-commerce Operations & Automation Platform

TenTran AI is a Next.js 15 + TypeScript e-commerce operations platform designed to connect merchant channels, persist cleaned commerce data in PostgreSQL, and run reliable automations.

## Architecture

- **Auth & workspaces**: Session cookies + scrypt password hashes + optional Google sign-in. Stored in PostgreSQL (`DATABASE_URL`), or encrypted private Vercel Blob (`BLOB_READ_WRITE_TOKEN`) when Postgres isn't configured yet. Fails closed in production if neither durable store is configured.
- **Credential security**: All connector tokens/secrets are encrypted at rest with AES-256-GCM (`ENCRYPTION_KEY`) and scoped per authenticated workspace (`user:<id>`). Multi-field API keys are stored as JSON arrays (backward compatible with legacy pipe-delimited strings).
- **Shopify connector**: Unified in `lib/shopify.ts` (least-privilege read scopes, expiring offline tokens with `expiring=1`, rotating refresh, HMAC verification, retry/backoff for `429`/`THROTTLED`, independent cursor pagination).
- **PostgreSQL sync engine**: `sql/schema.sql` + `lib/db.ts` + `lib/shopifySync.ts`. `POST /api/sync` writes raw payloads (`raw_records`), normalized commerce tables (`products`, `product_variants`, `orders`, `order_line_items`, `locations`, `inventory_items`, `inventory_levels`), and run watermarks (`sync_runs`).
- **Webhooks**: `POST /api/events` verifies Shopify/generic HMAC signatures and persists events idempotently to `webhook_events` when PostgreSQL is configured.

## Connector status (honest)

An adapter existing in code does **not** mean it is live-verified against a merchant account. All connectors require real provider credentials and a live test before production use.

- **Adapters implemented (pending live verification)**: Shopify, WooCommerce, BigCommerce, Magento, Flipkart (Seller API v3 `/sellers/v3/shipments/filter/`), Razorpay (`/v1/payments`, `/v1/orders`, `/v1/settlements`), Stripe, Shiprocket, Delhivery (serviceability token check), WhatsApp (business phone profile), Gmail (read-only metadata), Google Sheets (read-only), Meta Ads (account/ad accounts), Klaviyo (OAuth + PKCE), TikTok (basic profile).
- **Coming soon / incomplete**: Amazon SP-API, Google Ads reporting, Wix Stores data, Meesho (no verified public seller API), Myntra (Partner Services onboarding), Quick Commerce.

## Setup

```sh
npm install
cp .env.example .env.local
# Configure ENCRYPTION_KEY, DATABASE_URL (recommended), and provider OAuth/API credentials.
psql "$DATABASE_URL" -f sql/schema.sql   # Schema also initializes automatically on first query.
npm run dev
```

## Verification

```sh
npx tsc --noEmit
npm test
npm run build
```

See [docs/SHOPIFY_CONNECTOR.md](docs/SHOPIFY_CONNECTOR.md) for Shopify app setup and sync endpoints.
