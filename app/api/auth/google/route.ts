import { randomBytes } from "node:crypto";
import { cookies } from "next/headers";
import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const clientId = process.env.GOOGLE_CLIENT_ID?.trim();
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) {
    return NextResponse.json(
      {
        ok: false,
        error:
          "Google sign-in is unavailable because GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are not configured on the running server.",
      },
      { status: 503 },
    );
  }
  const reqUrl = new URL(request.url);
  const state = randomBytes(24).toString("hex");
  const redirect = new URL("/api/auth/google/callback", process.env.APP_URL || reqUrl.origin).toString();
  const url = `https://accounts.google.com/o/oauth2/v2/auth?client_id=${encodeURIComponent(clientId)}&redirect_uri=${encodeURIComponent(redirect)}&response_type=code&scope=${encodeURIComponent("openid email profile")}&state=${state}&access_type=offline&prompt=select_account`;
  const response = NextResponse.redirect(url);
  (await cookies()).set("tentran_google_state", state, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 600,
  });
  return response;
}
