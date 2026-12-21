import { NextResponse } from "next/server";
import { getConnectorForWorkspace } from "@/lib/connectorStore";
import { isDatabaseConfigured } from "@/lib/db";
import { getProvider, refreshConnectorAuth } from "@/lib/oauth";
import { addRecords, audit, listRecords, workspace } from "@/lib/runtimeStore";
import { type ShopifyResourceCursors, type ShopifyResourceName } from "@/lib/shopify";
import { syncShopifyToPostgres } from "@/lib/shopifySync";
import { normalizeProviderPayload, summarizeRecords } from "@/lib/unified";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SHOPIFY_RESOURCES: ShopifyResourceName[] = ["all", "products", "orders", "inventory", "locations"];

export async function POST(req: Request) {
  const w = await workspace().catch(() => null);
  if (!w) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const body = (await req.json().catch(() => ({}))) as {
    provider?: unknown;
    resource?: unknown;
    pageSize?: unknown;
    maxPages?: unknown;
    cursors?: ShopifyResourceCursors;
  };
  const provider = typeof body?.provider === "string" ? body.provider.trim() : "";
  if (!provider) return NextResponse.json({ error: "provider_required" }, { status: 400 });

  let auth = await getConnectorForWorkspace(w, provider);
  if (!auth) return NextResponse.json({ error: "connector_not_connected" }, { status: 409 });

  if (provider === "shopify" && isDatabaseConfigured()) {
    const rawResource = typeof body.resource === "string" ? body.resource : "all";
    const resource: ShopifyResourceName = SHOPIFY_RESOURCES.includes(rawResource as ShopifyResourceName)
      ? (rawResource as ShopifyResourceName)
      : "all";
    try {
      const summary = await syncShopifyToPostgres(w, auth, {
        resource,
        pageSize: typeof body.pageSize === "number" ? body.pageSize : undefined,
        maxPages: typeof body.maxPages === "number" ? body.maxPages : undefined,
        cursors: body.cursors && typeof body.cursors === "object" ? body.cursors : undefined,
      });
      await audit(w, "sync.completed", provider, { storage: "postgres", ...summary });
      return NextResponse.json({ ok: true, storage: "postgres", provider, ...summary });
    } catch (error) {
      await audit(w, "sync.failed", provider, {
        storage: "postgres",
        message: error instanceof Error ? error.message : "Shopify sync failed",
      });
      return NextResponse.json(
        {
          ok: false,
          error: "shopify_postgres_sync_failed",
          message: error instanceof Error ? error.message : "Shopify PostgreSQL sync failed",
        },
        { status: 502 },
      );
    }
  }

  const p = getProvider(provider);
  if (!p?.data) return NextResponse.json({ error: "official_read_unavailable" }, { status: 501 });

  try {
    if (provider !== "shopify") {
      auth = await refreshConnectorAuth(provider, auth);
    }
    const data = await p.data(auth);
    const normalized = normalizeProviderPayload(w, provider, data);
    const count = await addRecords(w, normalized);
    const storage = isDatabaseConfigured() ? "postgres" : "local_dev_ephemeral";
    await audit(w, "sync.completed", provider, { storage, records: count, byType: summarizeRecords(normalized) });
    return NextResponse.json({
      ok: true,
      storage,
      provider,
      records: count,
      byType: summarizeRecords(normalized),
      syncedAt: Date.now(),
    });
  } catch (error) {
    await audit(w, "sync.failed", provider, {
      message: error instanceof Error ? error.message : "official API request failed",
    });
    return NextResponse.json(
      {
        ok: false,
        error: "official_api_read_failed",
        message: error instanceof Error ? error.message : "Official API read failed",
      },
      { status: 502 },
    );
  }
}

export async function GET() {
  const w = await workspace().catch(() => null);
  if (!w) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  return NextResponse.json({
    storage: isDatabaseConfigured() ? "postgres" : "local_dev_ephemeral",
    data: await listRecords(w),
  });
}
