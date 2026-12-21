import { timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/authStore";
import { completeOAuth, getProvider } from "@/lib/oauth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function equal(a: string, b: string): boolean {
  const left = Buffer.from(a, "utf8");
  const right = Buffer.from(b, "utf8");
  return left.length === right.length && timingSafeEqual(left, right);
}

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!(await getCurrentUser())) {
    return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
  }

  const { id } = await params;
  const provider = getProvider(id);
  const url = new URL(req.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  const error = url.searchParams.get("error");
  const savedState = req.cookies.get("tentran_oauth_state")?.value;
  const verifier = req.cookies.get("tentran_oauth_verifier")?.value;

  if (error) {
    return NextResponse.redirect(
      new URL(`/?connector_error=${encodeURIComponent(error)}`, process.env.APP_URL || req.url),
    );
  }
  if (!provider || provider.mode !== "oauth" || !code || !state || !savedState || !equal(state, savedState)) {
    return new NextResponse("Invalid OAuth callback", { status: 403 });
  }
  if (provider.requiresPkce && !verifier) {
    return new NextResponse("Missing PKCE verifier cookie", { status: 403 });
  }

  try {
    await completeOAuth(id, code, verifier);
  } catch {
    return NextResponse.redirect(
      new URL(`/?connector_error=${encodeURIComponent(id)}`, process.env.APP_URL || req.url),
    );
  }

  const redirect = NextResponse.redirect(
    new URL(`/?connected=${encodeURIComponent(id)}`, process.env.APP_URL || req.url),
  );
  const clearCookie = {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 0,
  };
  redirect.cookies.set("tentran_oauth_state", "", clearCookie);
  redirect.cookies.set("tentran_oauth_verifier", "", clearCookie);
  return redirect;
}
