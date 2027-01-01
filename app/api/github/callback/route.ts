import { NextRequest, NextResponse } from "next/server";
import { encryptApiKey } from "@/lib/crypto/key-vault";
import { gh } from "@/lib/github/client";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { createSupabaseServerClient } from "@/lib/supabase/server";

type GitHubUser = { id: number; login: string };

export async function GET(req: NextRequest) {
  const back = (query = "") => {
    const res = NextResponse.redirect(new URL(`/repositories${query}`, req.url));
    res.cookies.set("gh_state", "", { path: "/api/github", maxAge: 0 });
    return res;
  };

  try {
    const { data: { user } } = await (await createSupabaseServerClient()).auth.getUser();
    if (!user) return NextResponse.redirect(new URL("/setup?reason=anonymous", req.url));

    const code = req.nextUrl.searchParams.get("code");
    const state = req.nextUrl.searchParams.get("state");
    const [cookieState, cookieUserId, codeVerifier] = (req.cookies.get("gh_state")?.value ?? "").split(".");
    if (!code || !state || state !== cookieState || cookieUserId !== user.id ||
        !codeVerifier || !/^[A-Za-z0-9_-]{40,100}$/.test(codeVerifier)) return back("?error=state");

    const tokenResponse = await fetch("https://github.com/login/oauth/access_token", {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/json" },
      signal: AbortSignal.timeout(15_000),
      body: JSON.stringify({
        client_id: process.env.GITHUB_CLIENT_ID,
        client_secret: process.env.GITHUB_CLIENT_SECRET,
        code,
        code_verifier: codeVerifier,
      }),
    });
    if (!tokenResponse.ok) return back("?error=token");
    const tokenData = await tokenResponse.json() as {
      access_token?: string;
      expires_in?: number;
      refresh_token?: string;
      refresh_token_expires_in?: number;
      error?: string;
    };
    if (!tokenData.access_token) return back("?error=token");
    const hasRefreshToken = typeof tokenData.refresh_token === "string" && tokenData.refresh_token.length > 0;
    if (hasRefreshToken && (!Number.isSafeInteger(tokenData.expires_in) || Number(tokenData.expires_in) <= 0 ||
        !Number.isSafeInteger(tokenData.refresh_token_expires_in) || Number(tokenData.refresh_token_expires_in) <= 0)) {
      return back("?error=token");
    }
    if (tokenData.expires_in !== undefined && (!Number.isSafeInteger(tokenData.expires_in) || tokenData.expires_in <= 0 || !hasRefreshToken)) {
      // Never persist an expiring access token that the server cannot rotate.
      return back("?error=token");
    }

    const accessToken = tokenData.access_token;
    const githubUser = await gh(accessToken, "/user") as GitHubUser;
    if (!Number.isSafeInteger(githubUser.id) || githubUser.id <= 0 || !githubUser.login) return back("?error=identity");

    const db = createSupabaseAdminClient();
    const [{ data: currentConnection, error: currentError }, { data: linkedConnection, error: linkedError }] = await Promise.all([
      db.from("github_connections").select("login,github_user_id").eq("user_id", user.id).maybeSingle(),
      db.from("github_connections").select("user_id").eq("github_user_id", githubUser.id).maybeSingle(),
    ]);
    if (currentError || linkedError) throw currentError || linkedError;

    // Do not silently replace a different GitHub identity already connected
    // to this workspace. The user must disconnect it first.
    if (currentConnection && (
      currentConnection.login.toLowerCase() !== githubUser.login.toLowerCase() ||
      (currentConnection.github_user_id !== null && Number(currentConnection.github_user_id) !== githubUser.id)
    )) return back("?error=account");

    let previousOwner = linkedConnection?.user_id as string | undefined;

    // One-time compatibility path for connections created before github_user_id
    // was added. The user has just completed OAuth, so the current GitHub login
    // is verified by the token before this legacy lookup is used.
    if (!previousOwner) {
      const { data: legacyConnection, error: legacyError } = await db.from("github_connections")
        .select("user_id")
        .eq("login", githubUser.login)
        .is("github_user_id", null)
        .limit(1)
        .maybeSingle();
      if (legacyError) throw legacyError;
      previousOwner = legacyConnection?.user_id;
    }

    if (previousOwner && previousOwner !== user.id) {
      if (currentConnection) return back("?error=account");
      const { error: restoreError } = await db.rpc("restore_github_workspace", {
        p_previous_user_id: previousOwner,
        p_current_user_id: user.id,
      });
      if (restoreError) throw restoreError;
    }

    const access = encryptApiKey(accessToken);
    const refresh = hasRefreshToken ? encryptApiKey(tokenData.refresh_token!) : null;
    const now = Date.now();
    const { error: saveError } = await db.from("github_connections").upsert({
      user_id: user.id,
      github_user_id: githubUser.id,
      login: githubUser.login,
      ciphertext: access.ciphertext,
      iv: access.iv,
      auth_tag: access.authTag,
      access_token_expires_at: tokenData.expires_in ? new Date(now + tokenData.expires_in * 1000).toISOString() : null,
      refresh_token_ciphertext: refresh?.ciphertext ?? null,
      refresh_token_iv: refresh?.iv ?? null,
      refresh_token_auth_tag: refresh?.authTag ?? null,
      refresh_token_expires_at: refresh && tokenData.refresh_token_expires_in
        ? new Date(now + tokenData.refresh_token_expires_in * 1000).toISOString()
        : null,
      refresh_lock_until: null,
      updated_at: new Date().toISOString(),
    });
    if (saveError) throw saveError;

    return back();
  } catch {
    return back("?error=failed");
  }
}
