import { timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/authStore";
import { setConnectorAsync } from "@/lib/connectorStore";
import {
  exchangeShopifyCode,
  normalizeShopSlug,
  shopDomain,
  SHOPIFY_OAUTH_SHOP_COOKIE,
  SHOPIFY_OAUTH_STATE_COOKIE,
  verifyShopifyHmac,
} from "@/lib/shopify";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function safeEqual(left: string, right: string): boolean {
  const a = Buffer.from(left, "utf8");
  const b = Buffer.from(right, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function GET(request: NextRequest) {
  if (!(await getCurrentUser())) {
    return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
  }

  const url = new URL(request.url);
  if (url.searchParams.has("error")) {
    return NextResponse.json({ ok: false, error: "shopify_authorization_denied" }, { status: 400 });
  }

  const state = url.searchParams.get("state");
  const code = url.searchParams.get("code");
  const shop = normalizeShopSlug(url.searchParams.get("shop"));
  const savedState = request.cookies.get(SHOPIFY_OAUTH_STATE_COOKIE)?.value;
  const savedShop = normalizeShopSlug(request.cookies.get(SHOPIFY_OAUTH_SHOP_COOKIE)?.value);
  const clientId = process.env.SHOPIFY_CLIENT_ID?.trim();
  const clientSecret = process.env.SHOPIFY_CLIENT_SECRET?.trim();

  if (!state || !savedState || !safeEqual(state, savedState) || !code || !shop || shop !== savedShop) {
    return NextResponse.json({ ok: false, error: "invalid_oauth_state_or_shop" }, { status: 403 });
  }
  if (!clientId || !clientSecret) {
    return NextResponse.json({ ok: false, error: "shopify_app_not_configured" }, { status: 503 });
  }
  if (!verifyShopifyHmac(url, clientSecret)) {
    return NextResponse.json({ ok: false, error: "invalid_shopify_callback_signature" }, { status: 403 });
  }

  try {
    const auth = await exchangeShopifyCode(shop, code);
    await setConnectorAsync("shopify", auth);

    const response = NextResponse.json(
      {
        ok: true,
        connectorId: "shopify",
        shop: shopDomain(shop),
        grantedScopes: auth.scope ? auth.scope.split(",").map((s) => s.trim()).filter(Boolean) : [],
        connectedAt: new Date(auth.connectedAt).toISOString(),
      },
      { headers: { "cache-control": "no-store" } },
    );
    const clearCookie = {
      httpOnly: true,
      sameSite: "lax" as const,
      secure: process.env.NODE_ENV === "production",
      path: "/",
      maxAge: 0,
    };
    response.cookies.set(SHOPIFY_OAUTH_STATE_COOKIE, "", clearCookie);
    response.cookies.set(SHOPIFY_OAUTH_SHOP_COOKIE, "", clearCookie);
    return response;
  } catch (error) {
    return NextResponse.json(
      {
        ok: false,
        error: "shopify_token_exchange_failed",
        message: error instanceof Error ? error.message : "Token exchange failed",
      },
      { status: 502, headers: { "cache-control": "no-store" } },
    );
  }
}
