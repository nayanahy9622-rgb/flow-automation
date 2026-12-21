import { NextResponse } from "next/server";
import { getCurrentUser, workspaceKeyForUser } from "@/lib/authStore";
import { setConnectorForWorkspace, type ConnectorAuth } from "@/lib/connectorStore";
import { encodeCredentialFields } from "@/lib/credentials";
import { validateFlipkart } from "@/lib/flipkartProvider";
import { getProvider } from "@/lib/oauth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
  }

  const { id } = await params;
  const provider = getProvider(id);
  if (!provider) {
    return NextResponse.json({ ok: false, error: "unknown_connector" }, { status: 404 });
  }
  if (provider.mode === "oauth") {
    return NextResponse.json(
      { ok: false, error: `This connector uses OAuth. Use the Connect button to authenticate with ${provider.name}.` },
      { status: 405 },
    );
  }
  if (!provider.tokenFields?.length) {
    return NextResponse.json({ ok: false, error: "This connector does not accept pasted API keys." }, { status: 405 });
  }

  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const values = provider.tokenFields.map((f) => (typeof body[f.env] === "string" ? String(body[f.env]).trim() : ""));
  const empty = provider.tokenFields.filter((_, i) => !values[i]);
  if (empty.length) {
    return NextResponse.json({ ok: false, error: `Missing fields: ${empty.map((f) => f.label).join(", ")}` }, { status: 400 });
  }

  const encoded = encodeCredentialFields(values);
  const auth: ConnectorAuth = {
    accessToken: encoded.accessToken,
    connectedAt: Date.now(),
    meta: `${provider.name} API credentials configured`,
    providerData: {
      connectionMethod: "api-token",
      credentialFieldsJson: encoded.credentialFieldsJson,
    },
  };

  try {
    if (id === "flipkart") await validateFlipkart(auth);
    else if (provider.validate) await provider.validate(auth);
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: `${provider.name} rejected these credentials: ${error instanceof Error ? error.message : String(error)}` },
      { status: 502 },
    );
  }

  await setConnectorForWorkspace(workspaceKeyForUser(user.id), id, auth);
  return NextResponse.json({ ok: true, connectorId: id });
}
