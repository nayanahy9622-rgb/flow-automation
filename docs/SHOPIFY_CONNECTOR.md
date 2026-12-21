# Shopify connector (FlowOS)

This is a server-side, read-only Shopify Admin API connector. It does not add a frontend.

## Data retrieved

- Store-independent product records and variants (including SKU, price, status and inventory quantity).
- Orders and line items (financial and fulfilment statuses, totals and currency).
- Inventory items and per-location available/on-hand quantities.
- Store locations.

Customer names, email addresses and other customer personal data are deliberately not requested.

## Shopify app configuration

1. Create an app in the Shopify Dev Dashboard.
2. Set the app URL to the deployed FlowOS origin.
3. Add this allowed redirection URL exactly:
   `https://YOUR-FLOWOS-DOMAIN/api/connectors/shopify/callback`
4. Configure these minimum Admin API access scopes:
   - `read_products`
   - `read_orders`
   - `read_inventory`
   - `read_locations`
5. Install the app on a Shopify development store first. Shopify must approve the scopes on that store.

## Environment variables

Set these on the server/deployment, never in browser code:

- `APP_URL`: canonical FlowOS origin, for example `https://flowos.example.com`.
- `SHOPIFY_CLIENT_ID`: app client ID.
- `SHOPIFY_CLIENT_SECRET`: app client secret.
- `ENCRYPTION_KEY`: long, random secret used by the existing encrypted credential store.
- `BLOB_READ_WRITE_TOKEN`: persistent private Vercel Blob storage token used by the existing connector store in production.
- `SHOPIFY_API_VERSION`: optional; defaults to `2026-10`.

Do not commit real credentials. The Shopify OAuth callback also requires the merchant to remain signed in to FlowOS so the connection is saved to that user's workspace.

## Connect a store

While signed in to FlowOS, open:

`GET /api/connectors/shopify/oauth?shop=YOUR-STORE.myshopify.com`

The route validates the store hostname, creates a short-lived OAuth state cookie and redirects the merchant to Shopify. Shopify returns to the registered callback URL. The callback validates the state and Shopify HMAC before exchanging the authorization code and storing the expiring offline token.

The `/api/connectors/shopify/install` route is reserved for Shopify-signed installation requests that include Shopify's `shop`, `timestamp` and `hmac` parameters.

## Read live data

While signed in, call:

`GET /api/connectors/shopify/data?resource=all&limit=25`

Supported resources: `all`, `products`, `orders`, `inventory`, `locations`.

For a single resource, pass `after=END_CURSOR` to request its next page. For `resource=all`, use independent cursors: `afterProducts`, `afterOrders`, `afterInventory`, and `afterLocations`. Each response includes the corresponding GraphQL `pageInfo`, Shopify API version, sync timestamp and available query-cost metadata.

The endpoint uses Shopify's GraphQL Admin API and never returns access or refresh tokens.

## Important Shopify limits

- The app can read only the scopes the merchant actually approved.
- Shopify's standard `read_orders` access is limited to the most recent 60 days. Older orders require Shopify's additional all-orders access approval.
- Shopify may require separate approval for protected customer data. This connector intentionally avoids requesting customer personal data.
- Shopify GraphQL API cost limits and store-specific permissions apply. A successful OAuth connection does not guarantee every resource is available until a real store test succeeds.
