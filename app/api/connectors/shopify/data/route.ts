import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/authStore";
import { getConnectorAsync, setConnectorAsync, type ConnectorAuth } from "@/lib/connectorStore";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const API_VERSION = process.env.SHOPIFY_API_VERSION || "2026-10";
const MAX_PAGE_SIZE = 50;

type ShopifyGraphQLResult<T> = {
  data?: T;
  errors?: Array<{ message: string; extensions?: Record<string, unknown> }>;
  extensions?: Record<string, unknown>;
};

function shopDomain(auth: ConnectorAuth): string {
  const shop = auth.providerData?.shop;
  if (typeof shop !== "string" || !/^[a-z0-9][a-z0-9-]*$/.test(shop)) {
    throw new Error("The saved Shopify store domain is invalid. Reconnect the store.");
  }
  return shop;
}

async function refreshAccessToken(shop: string, auth: ConnectorAuth): Promise<ConnectorAuth> {
  if (!auth.expiresAt || auth.expiresAt > Date.now() + 120_000) return auth;
  if (!auth.refreshToken) throw new Error("Shopify access token expired. Reconnect the store.");
  const refreshExpiresAt = Number(auth.providerData?.refreshTokenExpiresAt || 0);
  if (refreshExpiresAt && refreshExpiresAt <= Date.now()) {
    throw new Error("Shopify refresh token expired. Reconnect the store.");
  }

  const response = await fetch(`https://${shop}.myshopify.com/admin/oauth/access_token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: process.env.SHOPIFY_CLIENT_ID || "",
      client_secret: process.env.SHOPIFY_CLIENT_SECRET || "",
      grant_type: "refresh_token",
      refresh_token: auth.refreshToken,
    }),
    cache: "no-store",
  });
  const token = await response.json().catch(() => ({}));
  if (!response.ok || typeof token.access_token !== "string") {
    throw new Error("Shopify token refresh failed. Reconnect the store.");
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
  await setConnectorAsync("shopify", updated);
  return updated;
}

async function shopifyGraphQL<T>(
  shop: string,
  accessToken: string,
  query: string,
  variables: Record<string, unknown>,
): Promise<{ data: T; extensions?: Record<string, unknown> }> {
  const response = await fetch(`https://${shop}.myshopify.com/admin/api/${API_VERSION}/graphql.json`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "X-Shopify-Access-Token": accessToken,
    },
    body: JSON.stringify({ query, variables }),
    cache: "no-store",
  });
  const result = (await response.json().catch(() => ({}))) as ShopifyGraphQLResult<T>;
  if (!response.ok || result.errors?.length || !result.data) {
    const message = result.errors?.map((error) => error.message).join("; ") || `Shopify API returned HTTP ${response.status}`;
    throw new Error(message);
  }
  return { data: result.data, extensions: result.extensions };
}

const PRODUCTS_QUERY = `query FlowOSProducts($first: Int!, $after: String) {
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

const ORDERS_QUERY = `query FlowOSOrders($first: Int!, $after: String) {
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

const INVENTORY_QUERY = `query FlowOSInventory($first: Int!, $after: String) {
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

const LOCATIONS_QUERY = `query FlowOSLocations($first: Int!, $after: String) {
  locations(first: $first, after: $after) {
    edges { cursor node { id name isActive address { city province country } } }
    pageInfo { hasNextPage endCursor }
  }
}`;

export async function GET(request: NextRequest) {
  if (!(await getCurrentUser())) {
    return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401, headers: { "cache-control": "no-store" } });
  }

  const auth = await getConnectorAsync("shopify");
  if (!auth) {
    return NextResponse.json({ ok: false, error: "shopify_not_connected" }, { status: 401, headers: { "cache-control": "no-store" } });
  }

  const params = request.nextUrl.searchParams;
  const resource = params.get("resource") || "all";
  if (!["all", "products", "orders", "inventory", "locations"].includes(resource)) {
    return NextResponse.json({ ok: false, error: "invalid_resource" }, { status: 400 });
  }
  const requestedLimit = Number(params.get("limit") || 25);
  if (!Number.isInteger(requestedLimit) || requestedLimit < 1 || requestedLimit > MAX_PAGE_SIZE) {
    return NextResponse.json({ ok: false, error: "invalid_limit", message: `limit must be between 1 and ${MAX_PAGE_SIZE}` }, { status: 400 });
  }

  try {
    const shop = shopDomain(auth);
    const freshAuth = await refreshAccessToken(shop, auth);
    const sharedAfter = params.get("after");
    const cursorFor = (name: string) => params.get(`after${name[0].toUpperCase()}${name.slice(1)}`) || (resource === name ? sharedAfter : null);
    const variablesFor = (name: string) => ({ first: requestedLimit, after: cursorFor(name) });

    const [products, orders, inventory, locations] = await Promise.all([
      resource === "all" || resource === "products"
        ? shopifyGraphQL(shop, freshAuth.accessToken, PRODUCTS_QUERY, variablesFor("products"))
        : Promise.resolve(null),
      resource === "all" || resource === "orders"
        ? shopifyGraphQL(shop, freshAuth.accessToken, ORDERS_QUERY, variablesFor("orders"))
        : Promise.resolve(null),
      resource === "all" || resource === "inventory"
        ? shopifyGraphQL(shop, freshAuth.accessToken, INVENTORY_QUERY, variablesFor("inventory"))
        : Promise.resolve(null),
      resource === "all" || resource === "locations"
        ? shopifyGraphQL(shop, freshAuth.accessToken, LOCATIONS_QUERY, variablesFor("locations"))
        : Promise.resolve(null),
    ]);

    return NextResponse.json({
      ok: true,
      connectorId: "shopify",
      shop: `${shop}.myshopify.com`,
      apiVersion: API_VERSION,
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
    }, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return NextResponse.json({
      ok: false,
      error: "shopify_sync_failed",
      message: error instanceof Error ? error.message : "Shopify data sync failed",
    }, { status: 502, headers: { "cache-control": "no-store" } });
  }
}
