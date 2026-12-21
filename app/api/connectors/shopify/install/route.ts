import { createHmac, timingSafeEqual, randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/authStore";

const REQUIRED_SCOPES = "read_products,read_orders,read_inventory,read_locations";

function safeEqual(left: string, right: string): boolean {
  const a = Buffer.from(left, "utf8");
  const b = Buffer.from(right, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

function normalizeShop(value: string | null): string | null {
  if (!value) return null;
  const host = value.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/$/, "");
  if (!/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(host)) return null;
  return host.slice(0, -".myshopify.com".length);
}

function validShopifyHmac(url: URL, secret: string): boolean {
  const supplied = url.searchParams.get("hmac");
  if (!supplied) return false;
  const message = [...url.searchParams.entries()]
    .filter(([key]) => key !== "hmac" && key !== "signature")
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => `${key}=${value}`)
    .join("&");
  const digest = createHmac("sha256", secret).update(message).digest("hex");
  return safeEqual(digest, supplied);
}

export async function GET(request: Request) {
  if (!(await getCurrentUser())) {
    return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
  }

  const url = new URL(request.url);
  const shop = normalizeShop(url.searchParams.get("shop"));
  const clientId = process.env.SHOPIFY_CLIENT_ID;
  const clientSecret = process.env.SHOPIFY_CLIENT_SECRET;
  const timestamp = Number(url.searchParams.get("timestamp") || 0);

  if (!shop || !clientId || !clientSecret) {
    return NextResponse.json({ ok: false, error: "invalid_shop_or_missing_shopify_app_credentials" }, { status: 400 });
  }
  if (!Number.isFinite(timestamp) || !timestamp || Math.abs(Date.now() / 1000 - timestamp) > 600) {
    return NextResponse.json({ ok: false, error: "expired_install_request" }, { status: 400 });
  }
  if (!validShopifyHmac(url, clientSecret)) {
    return NextResponse.json({ ok: false, error: "invalid_shopify_install_signature" }, { status: 403 });
  }

  const state = randomBytes(32).toString("base64url");
  const callbackUrl = new URL("/api/connectors/shopify/callback", url.origin).toString();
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
