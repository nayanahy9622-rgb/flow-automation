import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser, workspaceKeyForUser } from "@/lib/authStore";
import { getConnectorForWorkspace } from "@/lib/connectorStore";
import {
  fetchShopifyResources,
  MAX_SHOPIFY_PAGE_SIZE,
  type ShopifyResourceName,
} from "@/lib/shopify";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ALLOWED_RESOURCES: ShopifyResourceName[] = ["all", "products", "orders", "inventory", "locations"];

export async function GET(request: NextRequest) {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401, headers: { "cache-control": "no-store" } });
  }

  const workspaceId = workspaceKeyForUser(user.id);
  const auth = await getConnectorForWorkspace(workspaceId, "shopify");
  if (!auth) {
    return NextResponse.json(
      { ok: false, error: "shopify_not_connected" },
      { status: 401, headers: { "cache-control": "no-store" } },
    );
  }

  const params = request.nextUrl.searchParams;
  const rawResource = params.get("resource") || "all";
  if (!ALLOWED_RESOURCES.includes(rawResource as ShopifyResourceName)) {
    return NextResponse.json({ ok: false, error: "invalid_resource" }, { status: 400 });
  }
  const resource = rawResource as ShopifyResourceName;
  const requestedLimit = Number(params.get("limit") || 25);
  if (!Number.isInteger(requestedLimit) || requestedLimit < 1 || requestedLimit > MAX_SHOPIFY_PAGE_SIZE) {
    return NextResponse.json(
      { ok: false, error: "invalid_limit", message: `limit must be between 1 and ${MAX_SHOPIFY_PAGE_SIZE}` },
      { status: 400 },
    );
  }

  const sharedAfter = params.get("after");
  const cursorFor = (name: "products" | "orders" | "inventory" | "locations") =>
    params.get(`after${name[0].toUpperCase()}${name.slice(1)}`) || (resource === name ? sharedAfter : null);

  try {
    const result = await fetchShopifyResources(auth, {
      resource,
      limit: requestedLimit,
      workspaceId,
      cursors: {
        products: cursorFor("products"),
        orders: cursorFor("orders"),
        inventory: cursorFor("inventory"),
        locations: cursorFor("locations"),
      },
    });

    return NextResponse.json({ ok: true, ...result }, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return NextResponse.json(
      {
        ok: false,
        error: "shopify_sync_failed",
        message: error instanceof Error ? error.message : "Shopify data sync failed",
      },
      { status: 502, headers: { "cache-control": "no-store" } },
    );
  }
}
