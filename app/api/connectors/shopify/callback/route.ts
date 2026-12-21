import { createHmac, timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/authStore";
import { setConnectorAsync } from "@/lib/connectorStore";

function safeEqual(left: string, right: string): boolean {
  const a = Buffer.from(left, "utf8");
  const b = Buffer.from(right, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

function normalizeShop(value: string | null | undefined): string | null {
  if (!value) return null;
  const host = value.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/$/, "");
  const slug = host.endsWith(".myshopify.com") ? host.slice(0, -".myshopify.com".length) : host;
  return /^[a-z0-9][a-z0-9-]*$/.test(slug) ? slug : null;
}

function validShopifyHmac(url: URL, secret: string): boolean {
  const supplied = url.searchParams.get("hmac");
  if (!supplied) return false;
  const message = [...url.searchParams.entries()]
    .filter(([key]) => key !== "hmac" && key !== "signature")
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, value]) => `${key}=${value}`)
    .join("&");
  const digest = createHmac("sha256", secret).update(message).digest("hex");
  return safeEqual(digest, supplied);
}

export async function GET(request: NextRequest) {
  if (!(await getCurrentUser())) {
    return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
  }

  const url = new URL(request.url);
  const state = url.searchParams.get("state");
  const code = url.searchParams.get("code");
  const shop = normalizeShop(url.searchParams.get("shop"));
  const savedState = request.cookies.get("flowos_shopify_oauth_state")?.value;
  const savedShop = normalizeShop(request.cookies.get("flowos_shopify_oauth_shop")?.value);
  const clientId = process.env.SHOPIFY_CLIENT_ID;
  const clientSecret = process.env.SHOPIFY_CLIENT_SECRET;

  if (url.searchParams.has("error")) {
    return NextResponse.json({ ok: false, error: "shopify_authorization_denied" }, { status: 400 });
  }
  if (!state || !savedState || !safeEqual(state, savedState) || !code || !shop || shop !== savedShop) {
    return NextResponse.json({ ok: false, error: "invalid_oauth_state_or_shop" }, { status: 403 });
  }
  if (!clientId || !clientSecret) {
    return NextResponse.json({ ok: false, error: "shopify_app_not_configured" }, { status: 503 });
  }
  if (!validShopifyHmac(url, clientSecret)) {
    return NextResponse.json({ ok: false, error: "invalid_shopify_callback_signature" }, { status: 403 });
  }

  const tokenResponse = await fetch(`https://${shop}.myshopify.com/admin/oauth/access_token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      code,
      expiring: "1",
    }),
    cache: "no-store",
  });
  const token = await tokenResponse.json().catch(() => ({}));
  if (!tokenResponse.ok || typeof token.access_token !== "string") {
    return NextResponse.json({ ok: false, error: "shopify_token_exchange_failed", providerStatus: tokenResponse.status }, { status: 502 });
  }

  const connectedAt = Date.now();
  const refreshTokenExpiresAt = token.refresh_token_expires_in
    ? connectedAt + Number(token.refresh_token_expires_in) * 1000
    : undefined;

  await setConnectorAsync("shopify", {
    accessToken: token.access_token,
    refreshToken: typeof token.refresh_token === "string" ? token.refresh_token : undefined,
    expiresAt: token.expires_in ? connectedAt + Number(token.expires_in) * 1000 : undefined,
    tokenType: typeof token.token_type === "string" ? token.token_type : "Bearer",
    scope: typeof token.scope === "string" ? token.scope : undefined,
    connectedAt,
    meta: `Shopify · ${shop}.myshopify.com`,
    providerData: {
      shop,
      refreshTokenExpiresAt: refreshTokenExpiresAt ? String(refreshTokenExpiresAt) : "",
    },
  });

  const response = NextResponse.json({
    ok: true,
    connectorId: "shopify",
    shop: `${shop}.myshopify.com`,
    grantedScopes: typeof token.scope === "string" ? token.scope.split(",") : [],
    connectedAt: new Date(connectedAt).toISOString(),
  });
  const clearCookie = {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 0,
  };
  response.cookies.set("flowos_shopify_oauth_state", "", clearCookie);
  response.cookies.set("flowos_shopify_oauth_shop", "", clearCookie);
  return response;
}
