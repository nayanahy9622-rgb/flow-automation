import { createHmac, timingSafeEqual } from "node:crypto";
import { setConnectorForWorkspace, type ConnectorAuth } from "./connectorStore";

export const SHOPIFY_SCOPES = "read_products,read_orders,read_inventory,read_locations";
export const SHOPIFY_OAUTH_STATE_COOKIE = "tentran_shopify_oauth_state";
export const SHOPIFY_OAUTH_SHOP_COOKIE = "tentran_shopify_oauth_shop";
export const DEFAULT_SHOPIFY_API_VERSION = "2026-10";
export const MAX_SHOPIFY_PAGE_SIZE = 50;

export function getShopifyApiVersion(): string {
  return process.env.SHOPIFY_API_VERSION?.trim() || DEFAULT_SHOPIFY_API_VERSION;
}

function safeEqual(left: string, right: string): boolean {
  const a = Buffer.from(left, "utf8");
  const b = Buffer.from(right, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Normalizes a Shopify store input to its subdomain slug (e.g. "my-store").
 * If `requireFullDomain` is true, rejects values that don't end in `.myshopify.com`.
 */
export function normalizeShopSlug(
  value: string | null | undefined,
  options: { requireFullDomain?: boolean } = {},
): string | null {
  if (!value) return null;
  const cleaned = value.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  if (options.requireFullDomain) {
    if (!/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(cleaned)) return null;
    return cleaned.slice(0, -".myshopify.com".length);
  }
  const slug = cleaned.endsWith(".myshopify.com") ? cleaned.slice(0, -".myshopify.com".length) : cleaned;
  return /^[a-z0-9][a-z0-9-]*$/.test(slug) ? slug : null;
}

export function shopDomain(slug: string): string {
  return `${slug}.myshopify.com`;
}

/**
 * Verifies Shopify OAuth/install query HMAC using code-point key sorting
 * (matching Shopify's documented verification algorithm).
 */
export function verifyShopifyHmac(url: URL, secret: string): boolean {
  const supplied = url.searchParams.get("hmac");
  if (!supplied || !/^[0-9a-f]{64}$/i.test(supplied) || !secret) return false;
  const message = [...url.searchParams.entries()]
    .filter(([key]) => key !== "hmac" && key !== "signature")
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, value]) => `${key}=${value}`)
    .join("&");
  const digest = createHmac("sha256", secret).update(message).digest("hex");
  return safeEqual(digest, supplied.toLowerCase());
}

export function isValidShopifyTimestamp(rawTimestamp: string | null, maxAgeSeconds = 600): boolean {
  const ts = Number(rawTimestamp || 0);
  if (!Number.isFinite(ts) || ts <= 0) return false;
  return Math.abs(Date.now() / 1000 - ts) <= maxAgeSeconds;
}

export function getSavedShopSlug(auth: ConnectorAuth): string {
  const raw = typeof auth.providerData?.shop === "string" ? auth.providerData.shop : "";
  const slug = normalizeShopSlug(raw);
  if (!slug) {
    throw new Error("The saved Shopify store domain is invalid. Reconnect the store.");
  }
  return slug;
}

export type ShopifyTokenResponse = {
  access_token: string;
  refresh_token?: string;
  expires_in?: number;
  refresh_token_expires_in?: number;
  token_type?: string;
  scope?: string;
};

export async function exchangeShopifyCode(
  shop: string,
  code: string,
  fetchImpl: typeof fetch = fetch,
): Promise<ConnectorAuth> {
  const clientId = process.env.SHOPIFY_CLIENT_ID?.trim() || "";
  const clientSecret = process.env.SHOPIFY_CLIENT_SECRET?.trim() || "";
  if (!clientId || !clientSecret) {
    throw new Error("SHOPIFY_CLIENT_ID and SHOPIFY_CLIENT_SECRET must be configured.");
  }

  const response = await fetchImpl(`https://${shopDomain(shop)}/admin/oauth/access_token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      code,
      // Required for all new Shopify public/custom apps (expiring 1h access + 90d rotating refresh tokens).
      expiring: "1",
    }),
    cache: "no-store",
  });
  const token = (await response.json().catch(() => ({}))) as Partial<ShopifyTokenResponse>;
  if (!response.ok || typeof token.access_token !== "string") {
    throw new Error(`Shopify token exchange failed (HTTP ${response.status}).`);
  }

  const connectedAt = Date.now();
  const refreshTokenExpiresAt = token.refresh_token_expires_in
    ? connectedAt + Number(token.refresh_token_expires_in) * 1000
    : undefined;

  return {
    accessToken: token.access_token,
    refreshToken: typeof token.refresh_token === "string" ? token.refresh_token : undefined,
    expiresAt: token.expires_in ? connectedAt + Number(token.expires_in) * 1000 : undefined,
    tokenType: typeof token.token_type === "string" ? token.token_type : "Bearer",
    scope: typeof token.scope === "string" ? token.scope : undefined,
    connectedAt,
    meta: `Shopify · ${shopDomain(shop)}`,
    providerData: {
      shop,
      refreshTokenExpiresAt: refreshTokenExpiresAt ? String(refreshTokenExpiresAt) : "",
    },
  };
}

export async function refreshShopifyAuth(
  shop: string,
  auth: ConnectorAuth,
  options: {
    workspaceId?: string;
    fetchImpl?: typeof fetch;
    persist?: (auth: ConnectorAuth) => Promise<void>;
  } = {},
): Promise<ConnectorAuth> {
  if (!auth.expiresAt || auth.expiresAt > Date.now() + 120_000) return auth;
  if (!auth.refreshToken) {
    throw new Error("Shopify access token expired and no refresh token is stored. Reconnect the store.");
  }
  const refreshExpiresAt = Number(auth.providerData?.refreshTokenExpiresAt || 0);
  if (refreshExpiresAt && refreshExpiresAt <= Date.now()) {
    throw new Error("Shopify refresh token expired. Reconnect the store.");
  }

  const fetchImpl = options.fetchImpl || fetch;
  const response = await fetchImpl(`https://${shopDomain(shop)}/admin/oauth/access_token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: process.env.SHOPIFY_CLIENT_ID?.trim() || "",
      client_secret: process.env.SHOPIFY_CLIENT_SECRET?.trim() || "",
      grant_type: "refresh_token",
      refresh_token: auth.refreshToken,
    }),
    cache: "no-store",
  });
  const token = (await response.json().catch(() => ({}))) as Partial<ShopifyTokenResponse>;
  if (!response.ok || typeof token.access_token !== "string") {
    throw new Error(`Shopify token refresh failed (HTTP ${response.status}). Reconnect the store.`);
  }

  const now = Date.now();
  const updated: ConnectorAuth = {
    ...auth,
    accessToken: token.access_token,
    refreshToken: typeof token.refresh_token === "string" ? token.refresh_token : auth.refreshToken,
    expiresAt: token.expires_in ? now + Number(token.expires_in) * 1000 : undefined,
    tokenType: typeof token.token_type === "string" ? token.token_type : auth.tokenType,
    scope: typeof token.scope === "string" ? token.scope : auth.scope,
    providerData: {
      ...auth.providerData,
      shop,
      refreshTokenExpiresAt: token.refresh_token_expires_in
        ? String(now + Number(token.refresh_token_expires_in) * 1000)
        : String(refreshExpiresAt || ""),
    },
  };

  if (options.persist) {
    await options.persist(updated);
  } else if (options.workspaceId) {
    await setConnectorForWorkspace(options.workspaceId, "shopify", updated);
  }
  return updated;
}

export type ShopifyGraphQLError = { message: string; extensions?: Record<string, unknown> };
export type ShopifyGraphQLResult<T> = {
  data?: T;
  errors?: ShopifyGraphQLError[];
  extensions?: Record<string, unknown>;
};

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function shopifyGraphQL<T>(
  shop: string,
  accessToken: string,
  query: string,
  variables: Record<string, unknown> = {},
  options: { fetchImpl?: typeof fetch; maxRetries?: number; apiVersion?: string } = {},
): Promise<{ data: T; extensions?: Record<string, unknown> }> {
  const fetchImpl = options.fetchImpl || fetch;
  const maxRetries = options.maxRetries ?? 3;
  const apiVersion = options.apiVersion || getShopifyApiVersion();

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const response = await fetchImpl(`https://${shopDomain(shop)}/admin/api/${apiVersion}/graphql.json`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "X-Shopify-Access-Token": accessToken,
        accept: "application/json",
      },
      body: JSON.stringify({ query, variables }),
      cache: "no-store",
    });

    if (response.status === 429 || (response.status >= 500 && response.status < 600)) {
      if (attempt < maxRetries) {
        const retryAfter = Number(response.headers.get("retry-after") || 0);
        const delayMs = retryAfter > 0 ? Math.min(retryAfter * 1000, 10_000) : 400 * 2 ** attempt;
        await sleep(delayMs);
        continue;
      }
    }

    const result = (await response.json().catch(() => ({}))) as ShopifyGraphQLResult<T>;
    const isThrottled =
      Array.isArray(result.errors) &&
      result.errors.some((e) => String(e.extensions?.code || "").toUpperCase() === "THROTTLED");

    if (isThrottled && attempt < maxRetries) {
      await sleep(500 * 2 ** attempt);
      continue;
    }

    if (!response.ok || result.errors?.length || !result.data) {
      const message =
        result.errors?.map((error) => error.message).join("; ") ||
        `Shopify API returned HTTP ${response.status}`;
      throw new Error(message);
    }

    return { data: result.data, extensions: result.extensions };
  }

  throw new Error("Shopify GraphQL request exhausted retry attempts.");
}

export type PageInfo = { hasNextPage: boolean; endCursor: string | null };
export type Connection<T> = {
  edges: Array<{ cursor: string; node: T }>;
  pageInfo: PageInfo;
};

export type ShopifyVariantNode = {
  id: string;
  title: string;
  sku: string | null;
  price: string;
  inventoryQuantity: number | null;
  inventoryItem: { id: string; tracked: boolean } | null;
};

export type ShopifyProductNode = {
  id: string;
  title: string;
  handle: string;
  status: string;
  vendor: string;
  productType: string;
  createdAt: string;
  updatedAt: string;
  variants: { nodes: ShopifyVariantNode[]; pageInfo: PageInfo };
};

export type ShopifyOrderLineItemNode = {
  title: string;
  quantity: number;
  sku: string | null;
  variant: { id: string } | null;
};

export type ShopifyOrderNode = {
  id: string;
  name: string;
  createdAt: string;
  processedAt: string | null;
  displayFinancialStatus: string | null;
  displayFulfillmentStatus: string | null;
  totalPriceSet: { shopMoney: { amount: string; currencyCode: string } } | null;
  lineItems: { nodes: ShopifyOrderLineItemNode[]; pageInfo: PageInfo };
};

export type ShopifyInventoryLevelNode = {
  id: string;
  quantities: Array<{ name: string; quantity: number }>;
  location: { id: string; name: string; isActive: boolean } | null;
};

export type ShopifyInventoryItemNode = {
  id: string;
  sku: string | null;
  tracked: boolean;
  inventoryLevels: { nodes: ShopifyInventoryLevelNode[]; pageInfo: PageInfo };
};

export type ShopifyLocationNode = {
  id: string;
  name: string;
  isActive: boolean;
  address: { city: string | null; province: string | null; country: string | null } | null;
};

export type ShopifyProductsQueryResult = { products: Connection<ShopifyProductNode> };
export type ShopifyOrdersQueryResult = { orders: Connection<ShopifyOrderNode> };
export type ShopifyInventoryQueryResult = { inventoryItems: Connection<ShopifyInventoryItemNode> };
export type ShopifyLocationsQueryResult = { locations: Connection<ShopifyLocationNode> };

export const SHOPIFY_PRODUCTS_QUERY = `query TenTranProducts($first: Int!, $after: String) {
  products(first: $first, after: $after, sortKey: UPDATED_AT, reverse: true) {
    edges {
      cursor
      node {
        id title handle status vendor productType createdAt updatedAt
        variants(first: 25) {
          nodes {
            id title sku price inventoryQuantity
            inventoryItem { id tracked }
          }
          pageInfo { hasNextPage endCursor }
        }
      }
    }
    pageInfo { hasNextPage endCursor }
  }
}`;

export const SHOPIFY_ORDERS_QUERY = `query TenTranOrders($first: Int!, $after: String) {
  orders(first: $first, after: $after, sortKey: PROCESSED_AT, reverse: true) {
    edges {
      cursor
      node {
        id name createdAt processedAt displayFinancialStatus displayFulfillmentStatus
        totalPriceSet { shopMoney { amount currencyCode } }
        lineItems(first: 50) {
          nodes { title quantity sku variant { id } }
          pageInfo { hasNextPage endCursor }
        }
      }
    }
    pageInfo { hasNextPage endCursor }
  }
}`;

export const SHOPIFY_INVENTORY_QUERY = `query TenTranInventory($first: Int!, $after: String) {
  inventoryItems(first: $first, after: $after) {
    edges {
      cursor
      node {
        id sku tracked
        inventoryLevels(first: 25) {
          nodes {
            id
            quantities(names: ["available", "on_hand"]) { name quantity }
            location { id name isActive }
          }
          pageInfo { hasNextPage endCursor }
        }
      }
    }
    pageInfo { hasNextPage endCursor }
  }
}`;

export const SHOPIFY_LOCATIONS_QUERY = `query TenTranLocations($first: Int!, $after: String) {
  locations(first: $first, after: $after) {
    edges { cursor node { id name isActive address { city province country } } }
    pageInfo { hasNextPage endCursor }
  }
}`;

export type ShopifyResourceName = "all" | "products" | "orders" | "inventory" | "locations";

export type ShopifyResourceCursors = {
  products?: string | null;
  orders?: string | null;
  inventory?: string | null;
  locations?: string | null;
};

export async function fetchShopifyResources(
  auth: ConnectorAuth,
  options: {
    resource?: ShopifyResourceName;
    limit?: number;
    cursors?: ShopifyResourceCursors;
    workspaceId?: string;
    fetchImpl?: typeof fetch;
    persist?: (auth: ConnectorAuth) => Promise<void>;
  } = {},
) {
  const resource = options.resource || "all";
  const limit = options.limit ?? 25;
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_SHOPIFY_PAGE_SIZE) {
    throw new Error(`limit must be an integer between 1 and ${MAX_SHOPIFY_PAGE_SIZE}`);
  }

  const shop = getSavedShopSlug(auth);
  const freshAuth = await refreshShopifyAuth(shop, auth, {
    workspaceId: options.workspaceId,
    fetchImpl: options.fetchImpl,
    persist: options.persist,
  });
  const apiVersion = getShopifyApiVersion();
  const cursors = options.cursors || {};
  const gqlOpts = { fetchImpl: options.fetchImpl, apiVersion };

  const [products, orders, inventory, locations] = await Promise.all([
    resource === "all" || resource === "products"
      ? shopifyGraphQL<ShopifyProductsQueryResult>(
          shop,
          freshAuth.accessToken,
          SHOPIFY_PRODUCTS_QUERY,
          { first: limit, after: cursors.products || null },
          gqlOpts,
        )
      : Promise.resolve(null),
    resource === "all" || resource === "orders"
      ? shopifyGraphQL<ShopifyOrdersQueryResult>(
          shop,
          freshAuth.accessToken,
          SHOPIFY_ORDERS_QUERY,
          { first: limit, after: cursors.orders || null },
          gqlOpts,
        )
      : Promise.resolve(null),
    resource === "all" || resource === "inventory"
      ? shopifyGraphQL<ShopifyInventoryQueryResult>(
          shop,
          freshAuth.accessToken,
          SHOPIFY_INVENTORY_QUERY,
          { first: limit, after: cursors.inventory || null },
          gqlOpts,
        )
      : Promise.resolve(null),
    resource === "all" || resource === "locations"
      ? shopifyGraphQL<ShopifyLocationsQueryResult>(
          shop,
          freshAuth.accessToken,
          SHOPIFY_LOCATIONS_QUERY,
          { first: limit, after: cursors.locations || null },
          gqlOpts,
        )
      : Promise.resolve(null),
  ]);

  return {
    connectorId: "shopify" as const,
    shop: shopDomain(shop),
    apiVersion,
    syncedAt: new Date().toISOString(),
    data: {
      products: products?.data.products,
      orders: orders?.data.orders,
      inventory: inventory?.data.inventoryItems,
      locations: locations?.data.locations,
    },
    extensions: {
      products: products?.extensions,
      orders: orders?.extensions,
      inventory: inventory?.extensions,
      locations: locations?.extensions,
    },
  };
}
