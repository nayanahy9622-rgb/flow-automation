import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser, workspaceKeyForUser } from "@/lib/authStore";
import { getConnectorForWorkspace } from "@/lib/connectorStore";
import { flipkartData } from "@/lib/flipkartProvider";
import { gmailData } from "@/lib/gmailProvider";
import { googleSheetsData } from "@/lib/googleSheetsProvider";
import { getProvider, refreshConnectorAuth } from "@/lib/oauth";
import { fetchShopifyResources } from "@/lib/shopify";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json(
      { ok: false, error: "unauthorized" },
      { status: 401, headers: { "cache-control": "no-store" } },
    );
  }

  const id = req.nextUrl.searchParams.get("id")?.trim();
  if (!id) {
    return NextResponse.json({ ok: false, error: "missing_connector_id" }, { status: 400 });
  }

  const workspaceId = workspaceKeyForUser(user.id);

  try {
    let auth = await getConnectorForWorkspace(workspaceId, id);
    if (!auth) {
      return NextResponse.json(
        { ok: false, error: `${id}_not_connected`, message: "This connector is not connected." },
        { status: 401, headers: { "cache-control": "no-store" } },
      );
    }

    if (id === "shopify") {
      const result = await fetchShopifyResources(auth, { resource: "all", limit: 25, workspaceId });
      return NextResponse.json(
        { ok: true, connectorId: id, data: result.data, apiVersion: result.apiVersion, syncedAt: result.syncedAt },
        { headers: { "cache-control": "no-store" } },
      );
    }

    auth = await refreshConnectorAuth(id, auth);

    if (id === "google-sheets") {
      const data = await googleSheetsData(auth);
      return NextResponse.json({ ok: true, connectorId: id, data }, { headers: { "cache-control": "no-store" } });
    }
    if (id === "gmail") {
      const data = await gmailData(auth);
      return NextResponse.json({ ok: true, connectorId: id, data }, { headers: { "cache-control": "no-store" } });
    }
    if (id === "flipkart") {
      const data = await flipkartData(auth);
      return NextResponse.json({ ok: true, connectorId: id, data }, { headers: { "cache-control": "no-store" } });
    }

    const provider = getProvider(id);
    if (!provider || typeof provider.data !== "function") {
      return NextResponse.json(
        { ok: false, error: "connector_not_implemented", message: `${id} does not have a live data provider yet.` },
        { status: 501, headers: { "cache-control": "no-store" } },
      );
    }
    const data = await provider.data(auth);
    return NextResponse.json({ ok: true, connectorId: id, data }, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return NextResponse.json(
      {
        ok: false,
        error: `${id}_request_failed`,
        message: error instanceof Error ? error.message : "Request failed",
      },
      { status: 502, headers: { "cache-control": "no-store" } },
    );
  }
}
