import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/authStore";
import { GMAIL_SCOPES } from "@/lib/gmail";
import { connectorCallback, providerState } from "@/lib/oauth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const url = new URL(req.url);
  if (!(await getCurrentUser())) {
    const next = `${url.pathname}${url.search}`;
    return NextResponse.redirect(new URL(`/auth?next=${encodeURIComponent(next)}`, process.env.APP_URL || url.origin));
  }

  const clientId = process.env.GOOGLE_CLIENT_ID?.trim();
  if (!clientId) {
    return NextResponse.json(
      { ok: false, error: "Gmail OAuth is not configured. Add GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET on the server." },
      { status: 503 },
    );
  }

  const state = providerState();
  const redirectUri = connectorCallback("gmail");
  const authorize = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  authorize.searchParams.set("client_id", clientId);
  authorize.searchParams.set("redirect_uri", redirectUri);
  authorize.searchParams.set("response_type", "code");
  authorize.searchParams.set("scope", GMAIL_SCOPES);
  authorize.searchParams.set("access_type", "offline");
  authorize.searchParams.set("prompt", "consent");
  authorize.searchParams.set("state", state);

  const response = NextResponse.redirect(authorize);
  response.cookies.set("tentran_oauth_state", state, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 600,
  });
  return response;
}
