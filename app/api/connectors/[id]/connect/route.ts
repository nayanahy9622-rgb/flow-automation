import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/authStore";
import { createPkcePair, getProvider, missingCredentials, providerState, connectorCallback } from "@/lib/oauth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const url = new URL(req.url);
  if (!(await getCurrentUser())) {
    const next = `${url.pathname}${url.search}`;
    return NextResponse.redirect(new URL(`/auth?next=${encodeURIComponent(next)}`, process.env.APP_URL || url.origin));
  }

  if (id === "shopify") {
    return NextResponse.redirect(new URL("/connectors/shopify", process.env.APP_URL || url.origin));
  }

  const provider = getProvider(id);
  if (!provider) return NextResponse.json({ ok: false, error: "unknown_connector" }, { status: 404 });
  const missing = missingCredentials(provider);
  if (missing.length) {
    return NextResponse.json(
      { ok: false, error: "provider_not_configured", message: `Configure ${missing.join(", ")} before connecting.` },
      { status: 503 },
    );
  }
  if (provider.mode !== "oauth" || !provider.authorize) {
    return NextResponse.json(
      { ok: false, error: "oauth_not_supported", message: `${provider.name} uses API credentials.` },
      { status: 405 },
    );
  }

  const state = providerState();
  const pkce = provider.requiresPkce ? createPkcePair() : null;
  const redirect = NextResponse.redirect(
    provider.authorize(provider.clientId!, connectorCallback(id), state, pkce?.challenge),
  );
  const store = await cookies();
  const cookieOpts = {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 600,
  };
  store.set("tentran_oauth_state", state, cookieOpts);
  if (pkce) {
    store.set("tentran_oauth_verifier", pkce.verifier, cookieOpts);
  }
  return redirect;
}

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  return GET(req, { params });
}
