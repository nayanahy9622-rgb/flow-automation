import { NextResponse } from "next/server";
import { getCurrentUser, workspaceKeyForUser } from "@/lib/authStore";
import { getConnectorForWorkspace, getConnectorStorageBackend } from "@/lib/connectorStore";
import { connectors } from "@/lib/data";
import { getProvider } from "@/lib/oauth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json(
      { ok: false, error: "unauthorized" },
      { status: 401, headers: { "cache-control": "no-store" } },
    );
  }

  const workspaceId = workspaceKeyForUser(user.id);
  const data = await Promise.all(
    connectors.map(async (connector) => {
      const provider = getProvider(connector.id);
      const isImplemented =
        connector.status === "available" && Boolean(provider && (provider.mode === "oauth" || provider.mode === "api-key"));
      const auth = isImplemented ? await getConnectorForWorkspace(workspaceId, connector.id) : undefined;
      const connected = Boolean(auth);
      const mode = provider?.mode || "manual";
      return {
        ...connector,
        mode: isImplemented ? mode : "manual",
        manualNote: provider?.manualNote || null,
        fields: provider?.mode === "api-key" ? provider.tokenFields || null : null,
        status: connected ? "connected" : connector.status,
        meta: auth?.meta || null,
      };
    }),
  );

  return NextResponse.json(
    { data, storageBackend: getConnectorStorageBackend() },
    { headers: { "cache-control": "no-store" } },
  );
}

export async function POST() {
  return NextResponse.json(
    { ok: false, error: "Use the provider-specific connection route." },
    { status: 405, headers: { allow: "GET" } },
  );
}
