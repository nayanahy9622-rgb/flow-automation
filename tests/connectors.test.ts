import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { describe, it } from "node:test";
import type { PoolClient } from "pg";
import { encodeCredentialFields, readCredentialFields } from "../lib/credentials";
import { decryptJson, encryptJson, getBlobApiBase, safeRedirectPath } from "../lib/crypto";
import { connectors } from "../lib/data";
import { flipkartData } from "../lib/flipkartProvider";
import { gmailData } from "../lib/gmailProvider";
import { googleSheetsData } from "../lib/googleSheetsProvider";
import {
  createPkcePair,
  delhiveryData,
  getProvider,
  missingCredentials,
  razorpayData,
  refreshConnectorAuth,
} from "../lib/oauth";
import {
  exchangeShopifyCode,
  fetchShopifyResources,
  isValidShopifyTimestamp,
  normalizeShopSlug,
  refreshShopifyAuth,
  shopifyGraphQL,
  verifyShopifyHmac,
} from "../lib/shopify";
import {
  persistShopifyInventory,
  persistShopifyLocations,
  persistShopifyOrders,
  persistShopifyProducts,
} from "../lib/shopifySync";

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

describe("crypto & redirect safety", () => {
  it("encrypts and decrypts payloads with AES-256-GCM", () => {
    const sample = { accessToken: "secret|with|pipes", nested: { ok: true } };
    const encrypted = encryptJson(sample);
    assert.ok(!encrypted.includes("secret|with|pipes"));
    assert.deepEqual(decryptJson(encrypted), sample);
  });

  it("blocks open redirects", () => {
    assert.equal(safeRedirectPath("/connectors/shopify"), "/connectors/shopify");
    assert.equal(safeRedirectPath("//evil.com"), "/");
    assert.equal(safeRedirectPath("https://evil.com"), "/");
    assert.equal(safeRedirectPath("/\\evil.com"), "/");
    assert.equal(safeRedirectPath(null), "/");
  });

  it("uses official Vercel Blob API base URL", () => {
    assert.equal(getBlobApiBase(), "https://blob.vercel-storage.com");
  });
});

describe("safe multi-field credential encoding", () => {
  it("preserves pipe characters inside secrets", () => {
    const values = ["https://store.example.com", "ck_123", "cs_abc|def|ghi"];
    const encoded = encodeCredentialFields(values);
    assert.deepEqual(
      readCredentialFields(
        {
          accessToken: encoded.accessToken,
          providerData: { credentialFieldsJson: encoded.credentialFieldsJson },
        },
        3,
      ),
      values,
    );
  });

  it("falls back to legacy pipe-delimited strings", () => {
    assert.deepEqual(readCredentialFields({ accessToken: "key1|secret1" }, 2), ["key1", "secret1"]);
  });
});

describe("Shopify helpers & GraphQL client", () => {
  it("normalizes store slugs and enforces requireFullDomain when requested", () => {
    assert.equal(normalizeShopSlug("My-Store.myshopify.com"), "my-store");
    assert.equal(normalizeShopSlug("https://my-store.myshopify.com/admin"), "my-store");
    assert.equal(normalizeShopSlug("my-store"), "my-store");
    assert.equal(normalizeShopSlug("my-store", { requireFullDomain: true }), null);
    assert.equal(normalizeShopSlug("my-store.myshopify.com", { requireFullDomain: true }), "my-store");
    assert.equal(normalizeShopSlug("evil.com"), null);
    assert.equal(normalizeShopSlug("../bad"), null);
  });

  it("verifies Shopify HMAC with code-point sorting and rejects tampered/malformed signatures", () => {
    const secret = "shpss_test_secret";
    const base = new URL("https://app.example.com/api/connectors/shopify/callback");
    base.searchParams.set("shop", "demo-store.myshopify.com");
    base.searchParams.set("code", "abc123");
    base.searchParams.set("state", "xyz");
    base.searchParams.set("timestamp", String(Math.floor(Date.now() / 1000)));
    const message = [...base.searchParams.entries()]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, v]) => `${k}=${v}`)
      .join("&");
    const hmac = createHmac("sha256", secret).update(message).digest("hex");
    base.searchParams.set("hmac", hmac);

    assert.equal(verifyShopifyHmac(base, secret), true);
    assert.equal(verifyShopifyHmac(base, "wrong_secret"), false);
    base.searchParams.set("shop", "other-store.myshopify.com");
    assert.equal(verifyShopifyHmac(base, secret), false);
    base.searchParams.set("hmac", "not-hex");
    assert.equal(verifyShopifyHmac(base, secret), false);
  });

  it("validates Shopify install timestamps", () => {
    assert.equal(isValidShopifyTimestamp(String(Math.floor(Date.now() / 1000))), true);
    assert.equal(isValidShopifyTimestamp(String(Math.floor(Date.now() / 1000) - 9999)), false);
    assert.equal(isValidShopifyTimestamp("0"), false);
    assert.equal(isValidShopifyTimestamp("abc"), false);
  });

  it("exchanges OAuth code with expiring=1 and persists rotated refresh tokens", async () => {
    process.env.SHOPIFY_CLIENT_ID = "cid";
    process.env.SHOPIFY_CLIENT_SECRET = "csec";
    let exchangedBody = "";
    const auth = await exchangeShopifyCode("demo-store", "code123", async (_url, init) => {
      exchangedBody = String(init?.body || "");
      return jsonResponse({
        access_token: "shpat_1",
        refresh_token: "shprt_1",
        expires_in: 3600,
        refresh_token_expires_in: 7776000,
        scope: "read_products,read_orders",
      });
    });
    assert.match(exchangedBody, /expiring=1/);
    assert.equal(auth.accessToken, "shpat_1");
    assert.equal(auth.refreshToken, "shprt_1");
    assert.equal(auth.providerData?.shop, "demo-store");

    let persistedToken = "";
    const refreshed = await refreshShopifyAuth(
      "demo-store",
      { ...auth, expiresAt: Date.now() - 1000 },
      {
        fetchImpl: async () =>
          jsonResponse({
            access_token: "shpat_2",
            refresh_token: "shprt_2",
            expires_in: 3600,
            refresh_token_expires_in: 7776000,
          }),
        persist: async (updated) => {
          persistedToken = updated.accessToken;
        },
      },
    );
    assert.equal(refreshed.accessToken, "shpat_2");
    assert.equal(persistedToken, "shpat_2");
    assert.equal(refreshed.refreshToken, "shprt_2");
  });

  it("retries GraphQL calls on HTTP 429 and GraphQL THROTTLED errors", async () => {
    let calls = 0;
    const result = await shopifyGraphQL<{ ok: boolean }>(
      "demo-store",
      "tok",
      "query { shop { id } }",
      {},
      {
        maxRetries: 2,
        fetchImpl: async () => {
          calls++;
          if (calls === 1) return jsonResponse({}, 429, { "retry-after": "0" });
          if (calls === 2) {
            return jsonResponse({ errors: [{ message: "Throttled", extensions: { code: "THROTTLED" } }] });
          }
          return jsonResponse({ data: { ok: true } });
        },
      },
    );
    assert.equal(calls, 3);
    assert.deepEqual(result.data, { ok: true });
  });

  it("uses independent cursors across Shopify resources", async () => {
    const seenCursors: Record<string, unknown> = {};
    const res = await fetchShopifyResources(
      { accessToken: "tok", connectedAt: Date.now(), meta: null, providerData: { shop: "demo" } },
      {
        resource: "all",
        limit: 10,
        cursors: { products: "cp1", orders: "co1", inventory: "ci1", locations: "cl1" },
        fetchImpl: async (_url, init) => {
          const parsed = JSON.parse(String(init?.body || "{}"));
          const q = String(parsed.query || "");
          if (q.includes("TenTranProducts")) {
            seenCursors.products = parsed.variables.after;
            return jsonResponse({ data: { products: { edges: [], pageInfo: { hasNextPage: false, endCursor: null } } } });
          }
          if (q.includes("TenTranOrders")) {
            seenCursors.orders = parsed.variables.after;
            return jsonResponse({ data: { orders: { edges: [], pageInfo: { hasNextPage: false, endCursor: null } } } });
          }
          if (q.includes("TenTranInventory")) {
            seenCursors.inventory = parsed.variables.after;
            return jsonResponse({ data: { inventoryItems: { edges: [], pageInfo: { hasNextPage: false, endCursor: null } } } });
          }
          seenCursors.locations = parsed.variables.after;
          return jsonResponse({ data: { locations: { edges: [], pageInfo: { hasNextPage: false, endCursor: null } } } });
        },
      },
    );
    assert.deepEqual(seenCursors, { products: "cp1", orders: "co1", inventory: "ci1", locations: "cl1" });
    assert.equal(res.shop, "demo.myshopify.com");
  });
});

describe("Shopify -> PostgreSQL persistence queries", () => {
  it("upserts products, variants, orders, line items, locations, and inventory scoped by workspace", async () => {
    const queries: Array<{ sql: string; params: unknown[] }> = [];
    const mockClient = {
      query: async (sql: string, params: unknown[] = []) => {
        queries.push({ sql, params });
        return { rows: [], rowCount: 1 };
      },
    } as unknown as PoolClient;

    const pCount = await persistShopifyProducts(mockClient, "user:u1", [
      {
        id: "gid://shopify/Product/1",
        title: "Black T-shirt",
        handle: "black-t-shirt",
        status: "ACTIVE",
        vendor: "TenTran",
        productType: "Apparel",
        createdAt: "2026-12-01T00:00:00Z",
        updatedAt: "2026-12-02T00:00:00Z",
        variants: {
          nodes: [
            {
              id: "gid://shopify/ProductVariant/11",
              title: "M",
              sku: "TEE-BLK-M",
              price: "999.00",
              inventoryQuantity: 12,
              inventoryItem: { id: "gid://shopify/InventoryItem/21", tracked: true },
            },
          ],
          pageInfo: { hasNextPage: false, endCursor: null },
        },
      },
    ]);
    assert.deepEqual(pCount, { products: 1, variants: 1 });

    const oCount = await persistShopifyOrders(mockClient, "user:u1", [
      {
        id: "gid://shopify/Order/99",
        name: "#1001",
        createdAt: "2026-12-02T00:00:00Z",
        processedAt: "2026-12-02T00:05:00Z",
        displayFinancialStatus: "PAID",
        displayFulfillmentStatus: "FULFILLED",
        totalPriceSet: { shopMoney: { amount: "999.00", currencyCode: "INR" } },
        lineItems: {
          nodes: [{ title: "Black T-shirt", quantity: 1, sku: "TEE-BLK-M", variant: { id: "gid://shopify/ProductVariant/11" } }],
          pageInfo: { hasNextPage: false, endCursor: null },
        },
      },
    ]);
    assert.deepEqual(oCount, { orders: 1, lineItems: 1 });

    const lCount = await persistShopifyLocations(mockClient, "user:u1", [
      {
        id: "gid://shopify/Location/7",
        name: "Bengaluru Warehouse",
        isActive: true,
        address: { city: "Bengaluru", province: "KA", country: "India" },
      },
    ]);
    assert.equal(lCount, 1);

    const iCount = await persistShopifyInventory(mockClient, "user:u1", [
      {
        id: "gid://shopify/InventoryItem/21",
        sku: "TEE-BLK-M",
        tracked: true,
        inventoryLevels: {
          nodes: [
            {
              id: "gid://shopify/InventoryLevel/55",
              quantities: [
                { name: "available", quantity: 10 },
                { name: "on_hand", quantity: 12 },
              ],
              location: { id: "gid://shopify/Location/7", name: "Bengaluru Warehouse", isActive: true },
            },
          ],
          pageInfo: { hasNextPage: false, endCursor: null },
        },
      },
    ]);
    assert.deepEqual(iCount, { inventoryItems: 1, inventoryLevels: 1 });
    assert.ok(queries.every((q) => q.params[0] === "user:u1"));
    assert.ok(queries.some((q) => q.sql.includes("INSERT INTO raw_records")));
    assert.ok(queries.some((q) => q.sql.includes("INSERT INTO product_variants")));
    assert.ok(queries.some((q) => q.sql.includes("INSERT INTO order_line_items")));
    assert.ok(queries.some((q) => q.sql.includes("INSERT INTO inventory_levels")));
  });
});

describe("Non-Shopify provider adapters & honest catalog", () => {
  it("calls official Flipkart Seller API v3 /sellers/v3/shipments/filter/ endpoint", async () => {
    const called: string[] = [];
    const data = await flipkartData(
      { accessToken: "appId|appSecret", connectedAt: Date.now(), meta: null },
      async (url, init) => {
        called.push(`${init?.method || "GET"} ${String(url)}`);
        if (String(url).includes("/oauth-service/oauth/token")) {
          return jsonResponse({ access_token: "fk_tok", expires_in: 3600 });
        }
        return jsonResponse({ shipments: [] });
      },
    );
    assert.ok(called.some((c) => c.includes("api.flipkart.net/sellers/v3/shipments/filter/")));
    assert.ok(!called.some((c) => c.includes("sellerservice")));
    assert.equal(data.tokenExpiresIn, 3600);
  });

  it("calls Razorpay /v1/payments, /v1/orders, /v1/settlements (never /v1/balance)", async () => {
    const called: string[] = [];
    await razorpayData(
      { accessToken: "rzp_test_1|sec_1", connectedAt: Date.now(), meta: null },
      async (url) => {
        called.push(String(url));
        return jsonResponse({ items: [] });
      },
    );
    assert.ok(called.some((u) => u.includes("/v1/payments")));
    assert.ok(called.some((u) => u.includes("/v1/orders")));
    assert.ok(called.some((u) => u.includes("/v1/settlements")));
    assert.ok(!called.some((u) => u.includes("/v1/balance")));
  });

  it("verifies Delhivery token via pincode serviceability API", async () => {
    const called: string[] = [];
    const res = await delhiveryData(
      { accessToken: "dlv_tok", connectedAt: Date.now(), meta: null },
      async (url) => {
        called.push(String(url));
        return jsonResponse({ delivery_codes: [] });
      },
    );
    assert.equal(res.verified, true);
    assert.ok(called[0].includes("track.delhivery.com/c/api/pin-codes/json/"));
  });

  it("reads Google Sheets rows and Gmail metadata", async () => {
    const sheets = await googleSheetsData(
      { accessToken: "g_tok", connectedAt: Date.now(), meta: null },
      async (url) => {
        const s = String(url);
        if (s.includes("drive/v3/files")) return jsonResponse({ files: [{ id: "sheet1", name: "Sales" }] });
        if (s.includes("/values/")) return jsonResponse({ range: "Sheet1!A1:Z100", values: [["SKU", "Qty"]] });
        return jsonResponse({ sheets: [{ properties: { title: "Sheet1", index: 0 } }] });
      },
    );
    assert.equal(sheets.spreadsheetCount, 1);
    assert.deepEqual(sheets.spreadsheets[0].values, [["SKU", "Qty"]]);

    const gmail = await gmailData(
      { accessToken: "g_tok", connectedAt: Date.now(), meta: null },
      async (url) => {
        const s = String(url);
        if (s.endsWith("/profile")) return jsonResponse({ emailAddress: "ops@example.com", messagesTotal: 1, threadsTotal: 1 });
        if (s.includes("/messages?maxResults=20")) return jsonResponse({ messages: [{ id: "m1", threadId: "t1" }] });
        return jsonResponse({
          id: "m1",
          threadId: "t1",
          snippet: "Order update",
          payload: { headers: [{ name: "Subject", value: "Test" }] },
        });
      },
    );
    assert.equal(gmail.emailAddress, "ops@example.com");
    assert.equal(gmail.messages[0].subject, "Test");
  });

  it("supports Klaviyo PKCE S256 and Basic auth refresh", async () => {
    process.env.KLAVIYO_CLIENT_ID = "k_id";
    process.env.KLAVIYO_CLIENT_SECRET = "k_sec";
    const { verifier, challenge } = createPkcePair();
    assert.ok(verifier.length >= 43 && challenge.length >= 43);
    const provider = getProvider("klaviyo")!;
    const authUrl = provider.authorize!("k_id", "https://app.example.com/cb", "st", challenge);
    assert.match(authUrl, /code_challenge_method=S256/);

    let authHeader = "";
    const refreshed = await refreshConnectorAuth(
      "klaviyo",
      {
        accessToken: "old",
        refreshToken: "rt",
        expiresAt: Date.now() - 1000,
        connectedAt: Date.now(),
        meta: null,
      },
      {
        fetchImpl: async (_url, init) => {
          authHeader = String((init?.headers as Record<string, string>)?.authorization || "");
          return jsonResponse({ access_token: "new_k", expires_in: 3600 });
        },
        persist: async () => undefined,
      },
    );
    assert.ok(authHeader.startsWith("Basic "));
    assert.equal(refreshed.accessToken, "new_k");
  });

  it("marks Meesho/Amazon/Google Ads/Wix honestly and does not require SHOPIFY_SHOP env var", async () => {
    assert.equal(getProvider("meesho")?.mode, "manual");
    assert.equal(connectors.find((c) => c.id === "meesho")?.status, "coming-soon");
    assert.equal(connectors.find((c) => c.id === "amazon")?.status, "coming-soon");
    assert.equal(connectors.find((c) => c.id === "google-ads")?.status, "coming-soon");
    assert.equal(connectors.find((c) => c.id === "wix")?.status, "coming-soon");

    await assert.rejects(() => getProvider("wix")!.data!({ accessToken: "t", connectedAt: 0, meta: null }));
    await assert.rejects(() => getProvider("amazon")!.data!({ accessToken: "t", connectedAt: 0, meta: null }));
    await assert.rejects(() => getProvider("google-ads")!.data!({ accessToken: "t", connectedAt: 0, meta: null }));

    const shopifyMissing = missingCredentials({
      ...getProvider("shopify")!,
      clientId: "cid",
      clientSecret: "csec",
    });
    assert.deepEqual(shopifyMissing, []);
  });
});
