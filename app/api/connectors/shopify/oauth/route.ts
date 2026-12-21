import { randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/authStore";
import {
  normalizeShopSlug,
  shopDomain,
  SHOPIFY_OAUTH_SHOP_COOKIE,
  SHOPIFY_OAUTH_STATE_COOKIE,
  SHOPIFY_SCOPES,
} from "@/lib/shopify";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const url = new URL(request.url);
  if (!(await getCurrentUser())) {
    const next = `${url.pathname}${url.search}`;
    return NextResponse.redirect(new URL(`/auth?next=${encodeURIComponent(next)}`, process.env.APP_URL || url.origin));
  }

  const shop = normalizeShopSlug(url.searchParams.get("shop"));
  const clientId = process.env.SHOPIFY_CLIENT_ID?.trim();
  if (!shop) {
    return NextResponse.json({ ok: false, error: "invalid_shop_domain" }, { status: 400 });
  }
  if (!clientId) {
    return NextResponse.json({ ok: false, error: "shopify_app_not_configured" }, { status: 503 });
  }

  const state = randomBytes(32).toString("base64url");
  const callbackUrl = new URL("/api/connectors/shopify/callback", process.env.APP_URL || request.url).toString();
  const authorizeUrl = new URL(`https://${shopDomain(shop)}/admin/oauth/authorize`);
  authorizeUrl.searchParams.set("client_id", clientId);
  authorizeUrl.searchParams.set("scope", SHOPIFY_SCOPES);
  authorizeUrl.searchParams.set("redirect_uri", callbackUrl);
  authorizeUrl.searchParams.set("state", state);

  const response = NextResponse.redirect(authorizeUrl);
  const cookieOptions = {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 600,
  };
  response.cookies.set(SHOPIFY_OAUTH_STATE_COOKIE, state, cookieOptions);
  response.cookies.set(SHOPIFY_OAUTH_SHOP_COOKIE, shop, cookieOptions);
  return response;
}
