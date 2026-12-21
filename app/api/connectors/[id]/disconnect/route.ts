import { NextResponse } from "next/server";
import { getCurrentUser, workspaceKeyForUser } from "@/lib/authStore";
import { removeConnectorForWorkspace } from "@/lib/connectorStore";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
  }
  const { id } = await params;
  await removeConnectorForWorkspace(workspaceKeyForUser(user.id), id);
  return NextResponse.json({ ok: true, connectorId: id, status: "disconnected" });
}
