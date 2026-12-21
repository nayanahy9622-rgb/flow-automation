import { createHash, randomBytes } from "node:crypto";
import { setConnectorAsync, type ConnectorAuth } from "./connectorStore";
import { readCredentialFields } from "./credentials";
import { flipkartData } from "./flipkartProvider";
import { gmailData } from "./gmailProvider";
import { googleSheetsData } from "./googleSheetsProvider";
import { fetchShopifyResources, SHOPIFY_SCOPES } from "./shopify";

export type ProviderMode = "oauth" | "api-key" | "manual";
export type TokenField = { env: string; label: string; placeholder: string; secret?: boolean };
export type Provider = {
  id: string;
  name: string;
  mode: ProviderMode;
  requiresPkce?: boolean;
  clientId?: string;
  clientSecret?: string;
  scopes?: string;
  authorize?: (clientId: string, redirectUri: string, state: string, codeChallenge?: string) => string;
  exchange?: (
    clientId: string,
    clientSecret: string,
    code: string,
    redirectUri: string,
    codeVerifier?: string,
  ) => Promise<ConnectorAuth>;
  summary?: (auth: ConnectorAuth) => Promise<string>;
  data?: (auth: ConnectorAuth) => Promise<unknown>;
  apiKeys?: (string | undefined)[];
  tokenFields?: TokenField[];
  validate?: (auth: ConnectorAuth) => Promise<void>;
  manualNote?: string;
};

const appUrl = () => process.env.APP_URL?.trim() || "http://localhost:3000";
export const connectorCallback = (id: string) => `${appUrl().replace(/\/$/, "")}/api/connectors/${id}/callback`;

export function createPkcePair(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

async function jsonFetch(url: string, init: RequestInit = {}, fetchImpl: typeof fetch = fetch) {
  const res = await fetchImpl(url, { cache: "no-store", ...init });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(`${res.status}: ${JSON.stringify(json)}`);
  }
  return json;
}

async function tokenExchange(
  url: string,
  form: Record<string, string>,
  extraHeaders: Record<string, string> = {},
  fetchImpl: typeof fetch = fetch,
): Promise<ConnectorAuth> {
  const res = await fetchImpl(url, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", ...extraHeaders },
    body: new URLSearchParams(form),
    cache: "no-store",
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(`Token exchange failed (${res.status}).`);
  }
  const accessToken = json.access_token || json.accessToken;
  if (typeof accessToken !== "string" || !accessToken) {
    throw new Error("Token exchange returned no access_token.");
  }
  const providerData: Record<string, string> = {};
  for (const [from, to] of [
    ["context", "context"],
    ["store_hash", "storeHash"],
    ["user_id", "userId"],
    ["scope", "scope"],
  ]) {
    if (typeof json[from] === "string") providerData[to] = json[from];
  }
  return {
    accessToken,
    refreshToken: typeof json.refresh_token === "string" ? json.refresh_token : undefined,
    expiresAt: json.expires_in ? Date.now() + Number(json.expires_in) * 1000 : undefined,
    tokenType: typeof json.token_type === "string" ? json.token_type : undefined,
    scope: typeof json.scope === "string" ? json.scope : undefined,
    connectedAt: Date.now(),
    meta: null,
    providerData,
  };
}

export async function razorpayData(auth: ConnectorAuth, fetchImpl: typeof fetch = fetch) {
  const [keyId, keySecret] = readCredentialFields(auth, 2);
  if (!keyId || !keySecret) throw new Error("Razorpay Key ID and Key Secret are required.");
  const basic = Buffer.from(`${keyId}:${keySecret}`).toString("base64");
  const headers = { authorization: `Basic ${basic}`, accept: "application/json" };

  // Standard Razorpay Payments API has /v1/payments, /v1/orders, /v1/settlements (no /v1/balance).
  const [payments, orders] = await Promise.all([
    jsonFetch("https://api.razorpay.com/v1/payments?count=20", { headers }, fetchImpl),
    jsonFetch("https://api.razorpay.com/v1/orders?count=20", { headers }, fetchImpl),
  ]);
  let settlements: unknown = null;
  try {
    settlements = await jsonFetch("https://api.razorpay.com/v1/settlements?count=20", { headers }, fetchImpl);
  } catch {
    settlements = null;
  }
  return {
    source: "Razorpay Payments API",
    payments,
    orders,
    settlements,
  };
}

export async function woocommerceData(auth: ConnectorAuth, fetchImpl: typeof fetch = fetch) {
  const [storeUrl, key, secret] = readCredentialFields(auth, 3);
  if (!storeUrl || !key || !secret) throw new Error("WooCommerce store URL, consumer key, and secret are required.");
  const base = storeUrl.trim().replace(/\/$/, "");
  if (!/^https?:\/\//i.test(base)) throw new Error("WooCommerce store URL must start with https:// or http://.");
  const basic = Buffer.from(`${key}:${secret}`).toString("base64");
  const headers = { authorization: `Basic ${basic}`, accept: "application/json" };
  const [system, products, orders, customers] = await Promise.all([
    jsonFetch(`${base}/wp-json/wc/v3/system_status`, { headers }, fetchImpl),
    jsonFetch(`${base}/wp-json/wc/v3/products?per_page=20`, { headers }, fetchImpl),
    jsonFetch(`${base}/wp-json/wc/v3/orders?per_page=20`, { headers }, fetchImpl),
    jsonFetch(`${base}/wp-json/wc/v3/customers?per_page=20`, { headers }, fetchImpl),
  ]);
  return { source: "WooCommerce REST API v3", system, products, orders, customers };
}

export async function validateWooCommerce(auth: ConnectorAuth, fetchImpl: typeof fetch = fetch) {
  const [storeUrl, key, secret] = readCredentialFields(auth, 3);
  if (!storeUrl || !key || !secret) throw new Error("WooCommerce store URL, consumer key, and secret are required.");
  const base = storeUrl.trim().replace(/\/$/, "");
  if (!/^https?:\/\//i.test(base)) throw new Error("WooCommerce store URL must start with https:// or http://.");
  const basic = Buffer.from(`${key}:${secret}`).toString("base64");
  await jsonFetch(
    `${base}/wp-json/wc/v3/system_status`,
    { headers: { authorization: `Basic ${basic}`, accept: "application/json" } },
    fetchImpl,
  );
}

export async function whatsappData(auth: ConnectorAuth, fetchImpl: typeof fetch = fetch) {
  const [token, phoneId] = readCredentialFields(auth, 2);
  if (!token || !phoneId) throw new Error("WhatsApp access token and phone number ID are required.");
  return jsonFetch(
    `https://graph.facebook.com/v23.0/${encodeURIComponent(phoneId)}?fields=id,display_phone_number,verified_name,quality_rating`,
    { headers: { authorization: `Bearer ${token}`, accept: "application/json" } },
    fetchImpl,
  );
}

export async function shiprocketData(auth: ConnectorAuth, fetchImpl: typeof fetch = fetch) {
  const [token] = readCredentialFields(auth, 1);
  if (!token) throw new Error("Shiprocket API bearer token is required.");
  return jsonFetch(
    "https://apiv2.shiprocket.in/v1/external/orders?per_page=20&page=1",
    { headers: { authorization: `Bearer ${token}`, accept: "application/json" } },
    fetchImpl,
  );
}

export async function delhiveryData(auth: ConnectorAuth, fetchImpl: typeof fetch = fetch) {
  const [token] = readCredentialFields(auth, 1);
  if (!token) throw new Error("Delhivery API token is required.");
  // Delhivery's tracking endpoint requires waybill/ref_ids. Use the pincode serviceability API
  // to verify token authentication without requiring a specific shipment AWB.
  const serviceability = await jsonFetch(
    "https://track.delhivery.com/c/api/pin-codes/json/?filter_codes=110001",
    { headers: { authorization: `Token ${token}`, accept: "application/json" } },
    fetchImpl,
  );
  return {
    source: "Delhivery Express API",
    verified: true,
    note: "Delhivery token verified via pincode serviceability. Shipment tracking requires waybill or ref_ids.",
    serviceability,
  };
}

export async function magentoData(auth: ConnectorAuth, fetchImpl: typeof fetch = fetch) {
  const [storeUrl, adminToken] = readCredentialFields(auth, 2);
  if (!storeUrl || !adminToken) throw new Error("Magento store URL and admin bearer token are required.");
  const store = storeUrl.trim().replace(/\/$/, "");
  if (!/^https?:\/\//i.test(store)) throw new Error("Magento store URL must start with https:// or http://.");
  const headers = { authorization: `Bearer ${adminToken}`, accept: "application/json" };
  const [products, orders] = await Promise.all([
    jsonFetch(`${store}/rest/V1/products?searchCriteria[pageSize]=5`, { headers }, fetchImpl),
    jsonFetch(`${store}/rest/V1/orders?searchCriteria[pageSize]=5`, { headers }, fetchImpl),
  ]);
  return { source: "Magento REST API", products, orders };
}

function makeGoogleProvider(id: string, name: string, scopes: string, overrides: Partial<Provider> = {}): Provider {
  return {
    id,
    name,
    mode: "oauth",
    clientId: process.env.GOOGLE_CLIENT_ID,
    clientSecret: process.env.GOOGLE_CLIENT_SECRET,
    scopes,
    authorize: (clientId, redirectUri, state) => {
      const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
      url.searchParams.set("client_id", clientId);
      url.searchParams.set("redirect_uri", redirectUri);
      url.searchParams.set("response_type", "code");
      url.searchParams.set("scope", scopes);
      url.searchParams.set("access_type", "offline");
      url.searchParams.set("prompt", "consent");
      url.searchParams.set("state", state);
      return url.toString();
    },
    exchange: (clientId, clientSecret, code, redirectUri) =>
      tokenExchange("https://oauth2.googleapis.com/token", {
        client_id: clientId,
        client_secret: clientSecret,
        code,
        redirect_uri: redirectUri,
        grant_type: "authorization_code",
      }),
    summary: async (auth) => {
      const info = await jsonFetch("https://openidconnect.googleapis.com/v1/userinfo", {
        headers: { authorization: `Bearer ${auth.accessToken}` },
      });
      return `Connected as ${info.email || name}`;
    },
    ...overrides,
  };
}

const GOOGLE_SHEETS_SCOPES =
  "openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/spreadsheets.readonly https://www.googleapis.com/auth/drive.readonly";
const GOOGLE_GMAIL_SCOPES =
  "openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/gmail.readonly";
const GOOGLE_ADS_SCOPES =
  "openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/adwords";

export const providers: Record<string, Provider> = {
  shopify: {
    id: "shopify",
    name: "Shopify",
    mode: "oauth",
    clientId: process.env.SHOPIFY_CLIENT_ID,
    clientSecret: process.env.SHOPIFY_CLIENT_SECRET,
    scopes: SHOPIFY_SCOPES,
    data: (auth) => fetchShopifyResources(auth, { resource: "all", limit: 25 }),
  },
  "google-sheets": makeGoogleProvider("google-sheets", "Google Sheets", GOOGLE_SHEETS_SCOPES, {
    data: (auth) => googleSheetsData(auth),
  }),
  gmail: makeGoogleProvider("gmail", "Gmail", GOOGLE_GMAIL_SCOPES, {
    data: (auth) => gmailData(auth),
  }),
  "google-ads": makeGoogleProvider("google-ads", "Google Ads", GOOGLE_ADS_SCOPES, {
    data: async () => {
      throw new Error(
        "Google OAuth may be stored, but Google Ads reporting requires a developer token, customer ID, and reporting adapter.",
      );
    },
  }),
  meta: {
    id: "meta",
    name: "Meta",
    mode: "oauth",
    clientId: process.env.META_CLIENT_ID,
    clientSecret: process.env.META_CLIENT_SECRET,
    scopes: "ads_read,business_management",
    authorize: (clientId, redirectUri, state) =>
      `https://www.facebook.com/v23.0/dialog/oauth?client_id=${encodeURIComponent(clientId)}&redirect_uri=${encodeURIComponent(redirectUri)}&state=${encodeURIComponent(state)}&scope=${encodeURIComponent("ads_read,business_management")}`,
    exchange: (clientId, clientSecret, code, redirectUri) =>
      tokenExchange("https://graph.facebook.com/v23.0/oauth/access_token", {
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: redirectUri,
        code,
      }),
    summary: async (auth) => {
      const me = await jsonFetch("https://graph.facebook.com/v23.0/me?fields=id,name", {
        headers: { authorization: `Bearer ${auth.accessToken}` },
      });
      return `Connected to ${me.name || "Meta account"}`;
    },
    data: async (auth) => {
      const [me, adAccounts] = await Promise.all([
        jsonFetch("https://graph.facebook.com/v23.0/me?fields=id,name", {
          headers: { authorization: `Bearer ${auth.accessToken}` },
        }),
        jsonFetch("https://graph.facebook.com/v23.0/me/adaccounts?fields=id,name,account_status,currency&limit=50", {
          headers: { authorization: `Bearer ${auth.accessToken}` },
        }),
      ]);
      return { account: me, adAccounts: adAccounts.data || [] };
    },
  },
  tiktok: {
    id: "tiktok",
    name: "TikTok",
    mode: "oauth",
    clientId: process.env.TIKTOK_CLIENT_KEY,
    clientSecret: process.env.TIKTOK_CLIENT_SECRET,
    scopes: "user.info.basic,video.list",
    authorize: (clientId, redirectUri, state) =>
      `https://www.tiktok.com/v2/auth/authorize/?client_key=${encodeURIComponent(clientId)}&scope=${encodeURIComponent("user.info.basic,video.list")}&response_type=code&redirect_uri=${encodeURIComponent(redirectUri)}&state=${encodeURIComponent(state)}`,
    exchange: (clientId, clientSecret, code, redirectUri) =>
      tokenExchange("https://open.tiktokapis.com/v2/oauth/token/", {
        client_key: clientId,
        client_secret: clientSecret,
        code,
        grant_type: "authorization_code",
        redirect_uri: redirectUri,
      }),
    summary: async (auth) => {
      const me = await jsonFetch("https://open.tiktokapis.com/v2/user/info/?fields=open_id,display_name,avatar_url", {
        headers: { authorization: `Bearer ${auth.accessToken}` },
      });
      return `Connected as ${me.data?.user?.display_name || "TikTok user"}`;
    },
    data: (auth) =>
      jsonFetch("https://open.tiktokapis.com/v2/user/info/?fields=open_id,display_name,avatar_url", {
        headers: { authorization: `Bearer ${auth.accessToken}` },
      }),
  },
  klaviyo: {
    id: "klaviyo",
    name: "Klaviyo",
    mode: "oauth",
    requiresPkce: true,
    clientId: process.env.KLAVIYO_CLIENT_ID,
    clientSecret: process.env.KLAVIYO_CLIENT_SECRET,
    scopes: "accounts:read lists:read",
    authorize: (clientId, redirectUri, state, codeChallenge) => {
      const url = new URL("https://www.klaviyo.com/oauth/authorize");
      url.searchParams.set("client_id", clientId);
      url.searchParams.set("redirect_uri", redirectUri);
      url.searchParams.set("response_type", "code");
      url.searchParams.set("scope", "accounts:read lists:read");
      url.searchParams.set("state", state);
      if (codeChallenge) {
        url.searchParams.set("code_challenge_method", "S256");
        url.searchParams.set("code_challenge", codeChallenge);
      }
      return url.toString();
    },
    exchange: (clientId, clientSecret, code, redirectUri, codeVerifier) => {
      const basic = Buffer.from(`${clientId}:${clientSecret}`).toString("base64");
      const form: Record<string, string> = {
        grant_type: "authorization_code",
        code,
        redirect_uri: redirectUri,
      };
      if (codeVerifier) form.code_verifier = codeVerifier;
      return tokenExchange("https://a.klaviyo.com/oauth/token", form, { authorization: `Basic ${basic}` });
    },
    summary: async (auth) => {
      const r = await jsonFetch("https://a.klaviyo.com/api/accounts/", {
        headers: { authorization: `Bearer ${auth.accessToken}`, revision: "2026-01-15" },
      });
      return `Connected to ${r.data?.[0]?.attributes?.contact_information?.default_sender_email || "Klaviyo account"}`;
    },
    data: (auth) =>
      jsonFetch("https://a.klaviyo.com/api/accounts/", {
        headers: { authorization: `Bearer ${auth.accessToken}`, revision: "2026-01-15" },
      }),
  },
  stripe: {
    id: "stripe",
    name: "Stripe",
    mode: "oauth",
    clientId: process.env.STRIPE_CLIENT_ID,
    clientSecret: process.env.STRIPE_SECRET_KEY,
    scopes: "read_write",
    authorize: (clientId, redirectUri, state) =>
      `https://connect.stripe.com/oauth/authorize?response_type=code&client_id=${encodeURIComponent(clientId)}&scope=read_write&redirect_uri=${encodeURIComponent(redirectUri)}&state=${encodeURIComponent(state)}`,
    exchange: (clientId, clientSecret, code, redirectUri) =>
      tokenExchange("https://connect.stripe.com/oauth/token", {
        client_id: clientId,
        client_secret: clientSecret,
        code,
        grant_type: "authorization_code",
        redirect_uri: redirectUri,
      }),
    summary: async (auth) => {
      const account = await jsonFetch("https://api.stripe.com/v1/account", {
        headers: { authorization: `Bearer ${auth.accessToken}` },
      });
      return `Connected to ${account.business_profile?.name || account.settings?.dashboard?.display_name || account.email || "Stripe account"}`;
    },
    data: async (auth) => {
      const headers = { authorization: `Bearer ${auth.accessToken}` };
      const [account, balance, charges] = await Promise.all([
        jsonFetch("https://api.stripe.com/v1/account", { headers }),
        jsonFetch("https://api.stripe.com/v1/balance", { headers }),
        jsonFetch("https://api.stripe.com/v1/charges?limit=20", { headers }),
      ]);
      return { account, balance, charges };
    },
  },
  bigcommerce: {
    id: "bigcommerce",
    name: "BigCommerce",
    mode: "oauth",
    clientId: process.env.BIGCOMMERCE_CLIENT_ID,
    clientSecret: process.env.BIGCOMMERCE_CLIENT_SECRET,
    scopes: "store_v2_products store_v2_orders store_v2_customers store_v2_information",
    authorize: (clientId, redirectUri, state) =>
      `https://login.bigcommerce.com/oauth2/authorize?client_id=${encodeURIComponent(clientId)}&scope=${encodeURIComponent("store_v2_products store_v2_orders store_v2_customers store_v2_information")}&response_type=code&redirect_uri=${encodeURIComponent(redirectUri)}&state=${encodeURIComponent(state)}`,
    exchange: (clientId, clientSecret, code, redirectUri) =>
      tokenExchange("https://login.bigcommerce.com/oauth2/token", {
        client_id: clientId,
        client_secret: clientSecret,
        code,
        redirect_uri: redirectUri,
        grant_type: "authorization_code",
      }),
    summary: async (auth) => `Connected to BigCommerce${auth.providerData?.context ? ` (${auth.providerData.context})` : ""}`,
    data: async (auth) => {
      const context = typeof auth.providerData?.context === "string" ? auth.providerData.context : "";
      const storeHash =
        typeof auth.providerData?.storeHash === "string" ? auth.providerData.storeHash : context.split("/").pop() || "";
      if (!storeHash) {
        throw new Error("BigCommerce OAuth succeeded but no store context was returned.");
      }
      const headers = { "X-Auth-Token": auth.accessToken, accept: "application/json" };
      const [store, products, orders, customers] = await Promise.all([
        jsonFetch(`https://api.bigcommerce.com/stores/${storeHash}/v2/store`, { headers }),
        jsonFetch(`https://api.bigcommerce.com/stores/${storeHash}/v3/catalog/products?limit=20`, { headers }),
        jsonFetch(`https://api.bigcommerce.com/stores/${storeHash}/v2/orders?limit=20`, { headers }),
        jsonFetch(`https://api.bigcommerce.com/stores/${storeHash}/v2/customers?limit=20`, { headers }),
      ]);
      return { store, products, orders, customers };
    },
  },
  wix: {
    id: "wix",
    name: "Wix",
    mode: "oauth",
    clientId: process.env.WIX_CLIENT_ID,
    clientSecret: process.env.WIX_CLIENT_SECRET,
    authorize: (clientId, redirectUri, state) =>
      `https://www.wix.com/installer/install?appDefinitionId=${encodeURIComponent(clientId)}&redirectUrl=${encodeURIComponent(redirectUri)}&state=${encodeURIComponent(state)}`,
    exchange: (clientId, clientSecret, code) =>
      tokenExchange("https://www.wixapis.com/oauth2/token", {
        grant_type: "authorization_code",
        client_id: clientId,
        client_secret: clientSecret,
        code,
      }),
    summary: async () => "Wix authorization completed.",
    data: async () => {
      throw new Error(
        "Wix authorization may be stored, but live Wix business-data fetching is not implemented yet. No business data was returned.",
      );
    },
  },
  amazon: {
    id: "amazon",
    name: "Amazon",
    mode: "oauth",
    clientId: process.env.AMAZON_CLIENT_ID,
    clientSecret: process.env.AMAZON_CLIENT_SECRET,
    authorize: (clientId, redirectUri, state) =>
      `https://sellercentral.amazon.com/apps/authorize/consent?application_id=${encodeURIComponent(clientId)}&state=${encodeURIComponent(state)}&redirect_uri=${encodeURIComponent(redirectUri)}`,
    exchange: (clientId, clientSecret, code, redirectUri) =>
      tokenExchange("https://api.amazon.com/auth/o2/token", {
        grant_type: "authorization_code",
        client_id: clientId,
        client_secret: clientSecret,
        code,
        redirect_uri: redirectUri,
      }),
    summary: async () => "Amazon Seller Central authorization completed.",
    data: async () => {
      throw new Error(
        "Amazon Seller Central authorization may be stored, but live SP-API data fetching is not implemented yet. Configure SP-API roles and marketplace region before syncing.",
      );
    },
  },
  razorpay: {
    id: "razorpay",
    name: "Razorpay",
    mode: "api-key",
    apiKeys: [process.env.RAZORPAY_KEY_ID, process.env.RAZORPAY_KEY_SECRET],
    tokenFields: [
      { env: "RAZORPAY_KEY_ID", label: "Razorpay Key ID", placeholder: "rzp_live_xxxxxxxx" },
      { env: "RAZORPAY_KEY_SECRET", label: "Razorpay Key Secret", placeholder: "(key secret)", secret: true },
    ],
    data: (auth) => razorpayData(auth),
    validate: async (auth) => {
      await razorpayData(auth);
    },
  },
  woocommerce: {
    id: "woocommerce",
    name: "WooCommerce",
    mode: "api-key",
    apiKeys: [process.env.WOO_STORE_URL, process.env.WOO_CONSUMER_KEY, process.env.WOO_CONSUMER_SECRET],
    tokenFields: [
      { env: "WOO_STORE_URL", label: "Store URL", placeholder: "https://store.example.com" },
      { env: "WOO_CONSUMER_KEY", label: "Consumer key", placeholder: "ck_xxxx" },
      { env: "WOO_CONSUMER_SECRET", label: "Consumer secret", placeholder: "cs_xxxx", secret: true },
    ],
    data: (auth) => woocommerceData(auth),
    validate: (auth) => validateWooCommerce(auth),
  },
  whatsapp: {
    id: "whatsapp",
    name: "WhatsApp",
    mode: "api-key",
    apiKeys: [process.env.WHATSAPP_ACCESS_TOKEN, process.env.WHATSAPP_PHONE_NUMBER_ID],
    tokenFields: [
      { env: "WHATSAPP_ACCESS_TOKEN", label: "Access token", placeholder: "(long-lived system user token)", secret: true },
      { env: "WHATSAPP_PHONE_NUMBER_ID", label: "Phone number ID", placeholder: "(phone number id)" },
    ],
    data: (auth) => whatsappData(auth),
    validate: async (auth) => {
      await whatsappData(auth);
    },
  },
  shiprocket: {
    id: "shiprocket",
    name: "Shiprocket",
    mode: "api-key",
    apiKeys: [process.env.SHIPROCKET_API_TOKEN],
    tokenFields: [
      { env: "SHIPROCKET_API_TOKEN", label: "Shiprocket API token (JWT)", placeholder: "(bearer token from /auth/login)", secret: true },
    ],
    data: (auth) => shiprocketData(auth),
    validate: async (auth) => {
      await shiprocketData(auth);
    },
  },
  delhivery: {
    id: "delhivery",
    name: "Delhivery",
    mode: "api-key",
    apiKeys: [process.env.DELHIVERY_API_TOKEN],
    tokenFields: [{ env: "DELHIVERY_API_TOKEN", label: "Delhivery API Token", placeholder: "(api token)", secret: true }],
    data: (auth) => delhiveryData(auth),
    validate: async (auth) => {
      await delhiveryData(auth);
    },
  },
  magento: {
    id: "magento",
    name: "Magento",
    mode: "api-key",
    apiKeys: [process.env.MAGENTO_STORE_URL, process.env.MAGENTO_ADMIN_TOKEN],
    tokenFields: [
      { env: "MAGENTO_STORE_URL", label: "Magento store URL", placeholder: "https://store.example.com" },
      { env: "MAGENTO_ADMIN_TOKEN", label: "Admin API bearer token", placeholder: "(admin token)", secret: true },
    ],
    data: (auth) => magentoData(auth),
    validate: async (auth) => {
      await magentoData(auth);
    },
  },
  flipkart: {
    id: "flipkart",
    name: "Flipkart",
    mode: "api-key",
    apiKeys: [process.env.FLIPKART_API_KEY, process.env.FLIPKART_API_SECRET],
    tokenFields: [
      { env: "FLIPKART_API_KEY", label: "Flipkart App ID", placeholder: "(app id)" },
      { env: "FLIPKART_API_SECRET", label: "Flipkart App Secret", placeholder: "(app secret)", secret: true },
    ],
    data: (auth) => flipkartData(auth),
    validate: async (auth) => {
      await flipkartData(auth);
    },
  },
  meesho: {
    id: "meesho",
    name: "Meesho",
    mode: "manual",
    manualNote:
      "No verified public seller API adapter is configured. TenTran AI will not request credentials or claim a live connection until official API access and documentation are confirmed.",
  },
  myntra: {
    id: "myntra",
    name: "Myntra",
    mode: "manual",
    manualNote:
      "Myntra partner APIs require approved seller integration and credentials issued by Myntra Partner Services.",
  },
};

export function getProvider(id: string): Provider | undefined {
  const provider = providers[id];
  if (!provider) return undefined;
  if (provider.mode !== "oauth") return provider;
  const aliases: Record<string, [string, string]> = {
    amazon: ["AMAZON_CLIENT_ID", "AMAZON_CLIENT_SECRET"],
    "google-sheets": ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"],
    gmail: ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"],
    "google-ads": ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"],
    tiktok: ["TIKTOK_CLIENT_KEY", "TIKTOK_CLIENT_SECRET"],
    stripe: ["STRIPE_CLIENT_ID", "STRIPE_SECRET_KEY"],
  };
  const names = aliases[id] || [
    `${id.toUpperCase().replace(/-/g, "_")}_CLIENT_ID`,
    `${id.toUpperCase().replace(/-/g, "_")}_CLIENT_SECRET`,
  ];
  return {
    ...provider,
    clientId: process.env[names[0]] || provider.clientId,
    clientSecret: process.env[names[1]] || provider.clientSecret,
  };
}

export function providerState(): string {
  return randomBytes(32).toString("hex");
}

export async function refreshConnectorAuth(
  id: string,
  auth: ConnectorAuth,
  options: { fetchImpl?: typeof fetch; persist?: (updated: ConnectorAuth) => Promise<void> } = {},
): Promise<ConnectorAuth> {
  if (!auth.expiresAt || auth.expiresAt > Date.now() + 120_000) return auth;
  if (id === "shopify") {
    throw new Error("Shopify token refresh must use the store-specific Shopify refresh flow.");
  }
  if (!auth.refreshToken) {
    throw new Error("This connector token is expired and has no refresh token. Reconnect the provider.");
  }
  const provider = getProvider(id);
  if (!provider?.clientId || !provider.clientSecret) {
    throw new Error("OAuth client credentials are missing; reconnect after configuring this provider.");
  }

  const family = ["google-sheets", "gmail", "google-ads"].includes(id) ? "google" : id;
  let endpoint = "";
  let form: Record<string, string> = {};
  const headers: Record<string, string> = { "content-type": "application/x-www-form-urlencoded" };

  if (family === "google") {
    endpoint = "https://oauth2.googleapis.com/token";
    form = {
      client_id: provider.clientId,
      client_secret: provider.clientSecret,
      refresh_token: auth.refreshToken,
      grant_type: "refresh_token",
    };
  } else if (family === "amazon") {
    endpoint = "https://api.amazon.com/auth/o2/token";
    form = {
      client_id: provider.clientId,
      client_secret: provider.clientSecret,
      refresh_token: auth.refreshToken,
      grant_type: "refresh_token",
    };
  } else if (family === "tiktok") {
    endpoint = "https://open.tiktokapis.com/v2/oauth/token/";
    form = {
      client_key: provider.clientId,
      client_secret: provider.clientSecret,
      refresh_token: auth.refreshToken,
      grant_type: "refresh_token",
    };
  } else if (family === "klaviyo") {
    endpoint = "https://a.klaviyo.com/oauth/token";
    const basic = Buffer.from(`${provider.clientId}:${provider.clientSecret}`).toString("base64");
    headers.authorization = `Basic ${basic}`;
    form = { refresh_token: auth.refreshToken, grant_type: "refresh_token" };
  } else if (family === "stripe") {
    endpoint = "https://connect.stripe.com/oauth/token";
    form = {
      client_secret: provider.clientSecret,
      refresh_token: auth.refreshToken,
      grant_type: "refresh_token",
    };
  } else if (family === "wix") {
    endpoint = "https://www.wixapis.com/oauth2/token";
    form = {
      client_id: provider.clientId,
      client_secret: provider.clientSecret,
      refresh_token: auth.refreshToken,
      grant_type: "refresh_token",
    };
  } else {
    throw new Error(`Automatic token refresh is not configured for ${provider.name}. Reconnect the provider.`);
  }

  const fetchImpl = options.fetchImpl || fetch;
  const response = await fetchImpl(endpoint, {
    method: "POST",
    headers,
    body: new URLSearchParams(form),
    cache: "no-store",
  });
  const json = await response.json().catch(() => ({}));
  if (!response.ok || typeof json.access_token !== "string") {
    throw new Error(`${provider.name} token refresh failed (HTTP ${response.status}). Reconnect the provider.`);
  }

  const updated: ConnectorAuth = {
    ...auth,
    accessToken: json.access_token,
    refreshToken: typeof json.refresh_token === "string" ? json.refresh_token : auth.refreshToken,
    expiresAt: json.expires_in ? Date.now() + Number(json.expires_in) * 1000 : undefined,
    tokenType: typeof json.token_type === "string" ? json.token_type : auth.tokenType,
    scope: typeof json.scope === "string" ? json.scope : auth.scope,
  };
  if (options.persist) {
    await options.persist(updated);
  } else {
    await setConnectorAsync(id, updated);
  }
  return updated;
}

export async function completeOAuth(id: string, code: string, codeVerifier?: string): Promise<void> {
  const provider = getProvider(id);
  if (!provider || provider.mode !== "oauth" || !provider.exchange || !provider.clientId || !provider.clientSecret) {
    throw new Error("Unsupported connector or missing OAuth credentials.");
  }
  const auth = await provider.exchange(
    provider.clientId,
    provider.clientSecret,
    code,
    connectorCallback(id),
    codeVerifier,
  );
  if (provider.summary) {
    try {
      auth.meta = await provider.summary(auth);
    } catch {
      auth.meta = null;
    }
  }
  await setConnectorAsync(id, auth);
}

export function missingCredentials(provider: Provider): string[] {
  if (provider.mode === "oauth") {
    const missing: string[] = [];
    if (!provider.clientId) missing.push(`${provider.name} client ID`);
    if (!provider.clientSecret) missing.push(`${provider.name} client secret`);
    return missing;
  }
  if (provider.mode === "api-key") {
    return (provider.apiKeys || []).map((v, i) => (v ? "" : envVarFor(provider.id, i))).filter(Boolean);
  }
  return [];
}

export function envVarFor(id: string, index: number): string {
  const map: Record<string, string[]> = {
    shopify: ["SHOPIFY_CLIENT_ID", "SHOPIFY_CLIENT_SECRET"],
    "google-sheets": ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"],
    gmail: ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"],
    "google-ads": ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"],
    meta: ["META_CLIENT_ID", "META_CLIENT_SECRET"],
    tiktok: ["TIKTOK_CLIENT_KEY", "TIKTOK_CLIENT_SECRET"],
    klaviyo: ["KLAVIYO_CLIENT_ID", "KLAVIYO_CLIENT_SECRET"],
    stripe: ["STRIPE_CLIENT_ID", "STRIPE_SECRET_KEY"],
    bigcommerce: ["BIGCOMMERCE_CLIENT_ID", "BIGCOMMERCE_CLIENT_SECRET"],
    wix: ["WIX_CLIENT_ID", "WIX_CLIENT_SECRET"],
    amazon: ["AMAZON_CLIENT_ID", "AMAZON_CLIENT_SECRET"],
    razorpay: ["RAZORPAY_KEY_ID", "RAZORPAY_KEY_SECRET"],
    woocommerce: ["WOO_STORE_URL", "WOO_CONSUMER_KEY", "WOO_CONSUMER_SECRET"],
    whatsapp: ["WHATSAPP_ACCESS_TOKEN", "WHATSAPP_PHONE_NUMBER_ID"],
    shiprocket: ["SHIPROCKET_API_TOKEN"],
    delhivery: ["DELHIVERY_API_TOKEN"],
    magento: ["MAGENTO_STORE_URL", "MAGENTO_ADMIN_TOKEN"],
    flipkart: ["FLIPKART_API_KEY", "FLIPKART_API_SECRET"],
  };
  return map[id]?.[index] || "";
}

export async function pullConnectorData(id: string): Promise<unknown> {
  const provider = getProvider(id);
  if (!provider) throw new Error("unknown connector");
  const { getConnectorAsync } = await import("./connectorStore");
  let auth = await getConnectorAsync(id);
  if (!auth) throw new Error("connector not connected");
  if (id !== "shopify") {
    auth = await refreshConnectorAuth(id, auth);
  }
  if (provider.data) return provider.data(auth);
  throw new Error("provider data adapter unavailable");
}
