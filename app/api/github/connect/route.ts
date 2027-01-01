import { createHash, randomBytes } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export async function GET(req: NextRequest) {
  const { data: { user } } = await (await createSupabaseServerClient()).auth.getUser();
  if (!user) return NextResponse.redirect(new URL("/setup?reason=anonymous", req.url));
  const id = process.env.GITHUB_CLIENT_ID;
  const secret = process.env.GITHUB_CLIENT_SECRET;
  if (!id || !secret) return NextResponse.redirect(new URL("/repositories?error=config", req.url));
  const state = randomBytes(24).toString("hex");
  const codeVerifier = randomBytes(32).toString("base64url");
  const codeChallenge = createHash("sha256").update(codeVerifier).digest("base64url");
  const authorizationUrl = new URL("https://github.com/login/oauth/authorize");
  authorizationUrl.search = new URLSearchParams({
    client_id: id,
    state,
    scope: "offline_access",
    code_challenge: codeChallenge,
    code_challenge_method: "S256",
  }).toString();
  const res = NextResponse.redirect(authorizationUrl);
  res.cookies.set("gh_state", `${state}.${user.id}.${codeVerifier}`, { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/api/github", maxAge: 600 });
  return res;
}
