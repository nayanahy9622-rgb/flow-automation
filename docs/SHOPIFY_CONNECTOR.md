# Shopify connector (TenTran AI)

Server-side, read-only Shopify Admin GraphQL API connector with optional transactional PostgreSQL persistence.

## Data retrieved

- Products and variants (SKU, price, status, inventory quantity, tracked flag).
- Orders and line items (financial and fulfillment statuses, totals, currency).
- Inventory items and per-location `available` / `on_hand` quantities.
- Store locations.

Customer personal data (names, emails, addresses) is deliberately not requested.

## Shopify app configuration

1. Create an app in the Shopify Dev Dashboard.
2. Set the app URL to your deployed TenTran AI origin (`APP_URL`).
3. Add the exact allowed redirection URL:
   `https://YOUR-TENTRAN-DOMAIN/api/connectors/shopify/callback`
4. Configure these least-privilege Admin API scopes:
   - `read_products`
   - `read_orders`
   - `read_inventory`
   - `read_locations`
5. Install the app on a Shopify development store first and confirm live data against Shopify Admin.

## Environment variables

- `APP_URL`: canonical TenTran AI origin (e.g. `https://tentranai.vercel.app`).
- `SHOPIFY_CLIENT_ID`: Shopify app client ID.
- `SHOPIFY_CLIENT_SECRET`: Shopify app client secret.
- `SHOPIFY_API_VERSION`: optional; defaults to `2026-10`.
- `ENCRYPTION_KEY`: long random secret for AES-256-GCM credential encryption (required in production).
- `DATABASE_URL`: PostgreSQL connection string (primary durable storage for auth, credentials, raw records, normalized commerce tables, and sync runs).
- `BLOB_READ_WRITE_TOKEN`: optional fallback durable storage for auth/credentials via Vercel Blob when `DATABASE_URL` is not configured.

## Endpoints

### Connect a store
- `GET /api/connectors/shopify/oauth?shop=YOUR-STORE.myshopify.com` (requires signed-in user; redirects unauthenticated visitors to `/auth?next=...`).
- `GET /api/connectors/shopify/install?shop=...&timestamp=...&hmac=...` (for Shopify-signed installs; verifies timestamp and HMAC using code-point key sorting).
- `GET /api/connectors/shopify/callback` (validates state cookie, shop cookie, and HMAC; exchanges code with `expiring=1` for 1h access + 90d rotating refresh tokens; stores encrypted credentials per workspace).

### Read live data
- `GET /api/connectors/shopify/data?resource=all&limit=25`
- Also routed via `GET /api/connector-data?id=shopify`
- Supported resources: `all`, `products`, `orders`, `inventory`, `locations`.
- Single-resource pagination: `after=END_CURSOR`.
- `resource=all` independent cursors: `afterProducts`, `afterOrders`, `afterInventory`, `afterLocations`.
- Automatic retry with backoff on HTTP `429`, `5xx`, and GraphQL `THROTTLED` errors.

### Sync into PostgreSQL
- `POST /api/sync` with JSON body `{ "provider": "shopify", "resource": "all", "pageSize": 25, "maxPages": 4 }`
- Persists raw payloads to `raw_records`, normalized rows to `products`, `product_variants`, `orders`, `order_line_items`, `locations`, `inventory_items`, `inventory_levels`, and tracks progress/watermarks in `sync_runs`.
- Check table counts and recent sync runs at `GET /api/unified`.

## Constraints & verification status

- Code, typecheck, build, and mocked contract tests pass locally.
- **Not yet live-verified**: a real Shopify development store OAuth + data pull + PostgreSQL sync test is still required once `SHOPIFY_CLIENT_ID`, `SHOPIFY_CLIENT_SECRET`, and `DATABASE_URL` are configured.
- Standard `read_orders` access covers the most recent 60 days unless all-orders access is approved by Shopify.
