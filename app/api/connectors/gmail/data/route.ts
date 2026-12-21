import { NextResponse } from "next/server";
import { getCurrentUser, workspaceKeyForUser } from "@/lib/authStore";
import { getConnectorForWorkspace } from "@/lib/connectorStore";
import { gmailData } from "@/lib/gmailProvider";
import { refreshConnectorAuth } from "@/lib/oauth";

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

  try {
    let auth = await getConnectorForWorkspace(workspaceKeyForUser(user.id), "gmail");
    if (!auth) {
      return NextResponse.json(
        { ok: false, error: "gmail_not_connected" },
        { status: 401, headers: { "cache-control": "no-store" } },
      );
    }
    auth = await refreshConnectorAuth("gmail", auth);
    const data = await gmailData(auth);
    return NextResponse.json({ ok: true, connectorId: "gmail", data }, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: error instanceof Error ? error.message : "gmail_data_failed" },
      { status: 502, headers: { "cache-control": "no-store" } },
    );
  }
}
