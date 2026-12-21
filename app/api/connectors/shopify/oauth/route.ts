import { randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/authStore";

const REQUIRED_SCOPES = "read_products,read_orders,read_inventory,read_locations";

function normalizeShop(value: string | null): string | null {
  if (!value) return null;
  const host = value.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/$/, "");
  if (!/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(host)) return null;
  return host.slice(0, -".myshopify.com".length);
}

export async function GET(request: Request) {
  if (!(await getCurrentUser())) {
    return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
  }

  const shop = normalizeShop(new URL(request.url).searchParams.get("shop"));
  const clientId = process.env.SHOPIFY_CLIENT_ID;
  if (!shop) return NextResponse.json({ ok: false, error: "invalid_shop_domain" }, { status: 400 });
  if (!clientId) return NextResponse.json({ ok: false, error: "shopify_app_not_configured" }, { status: 503 });

  const state = randomBytes(32).toString("base64url");
  const callbackUrl = new URL("/api/connectors/shopify/callback", process.env.APP_URL || request.url).toString();
  const authorizeUrl = new URL(`https://${shop}.myshopify.com/admin/oauth/authorize`);
  authorizeUrl.searchParams.set("client_id", clientId);
  authorizeUrl.searchParams.set("scope", REQUIRED_SCOPES);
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
  response.cookies.set("flowos_shopify_oauth_state", state, cookieOptions);
  response.cookies.set("flowos_shopify_oauth_shop", shop, cookieOptions);
  return response;
}
