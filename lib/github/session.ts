import "server-only";
import { decryptApiKey, encryptApiKey } from "@/lib/crypto/key-vault";
import { ProviderError } from "@/lib/ai/providers/http";
import type { createSupabaseAdminClient } from "@/lib/supabase/admin";

type AdminClient = ReturnType<typeof createSupabaseAdminClient>;
type GitHubConnectionRow = {
  ciphertext: string;
  iv: string;
  auth_tag: string;
  access_token_expires_at: string | null;
  refresh_token_ciphertext: string | null;
  refresh_token_iv: string | null;
  refresh_token_auth_tag: string | null;
  refresh_token_expires_at: string | null;
  refresh_lock_until: string | null;
};
type GitHubRefreshResponse = {
  access_token?: unknown;
  expires_in?: unknown;
  refresh_token?: unknown;
  refresh_token_expires_in?: unknown;
  error?: unknown;
};

const REFRESH_SKEW_MS = 2 * 60_000;
const REFRESH_LOCK_MS = 30_000;
const REFRESH_WAIT_MS = 10_000;
const REFRESH_POLL_MS = 250;

const pause = (milliseconds: number) => new Promise((resolve) => setTimeout(resolve, milliseconds));

async function readConnection(db: AdminClient, userId: string): Promise<GitHubConnectionRow | null> {
  const { data, error } = await db.from("github_connections")
    .select("ciphertext,iv,auth_tag,access_token_expires_at,refresh_token_ciphertext,refresh_token_iv,refresh_token_auth_tag,refresh_token_expires_at,refresh_lock_until")
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw error;
  return data as GitHubConnectionRow | null;
}

function decryptRefreshToken(row: GitHubConnectionRow) {
  if (!row.refresh_token_ciphertext || !row.refresh_token_iv || !row.refresh_token_auth_tag) return null;
  return decryptApiKey({
    ciphertext: row.refresh_token_ciphertext,
    iv: row.refresh_token_iv,
    authTag: row.refresh_token_auth_tag,
  });
}

function expiryTimestamp(value: string | null) {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

async function refreshAccessToken(
  db: AdminClient,
  userId: string,
  row: GitHubConnectionRow,
  lockUntil: string,
): Promise<string> {
  const refreshToken = decryptRefreshToken(row);
  if (!refreshToken) throw new ProviderError("GitHub authorization expired. Reconnect GitHub to continue.", 409);

  const refreshExpiresAt = expiryTimestamp(row.refresh_token_expires_at);
  if (row.refresh_token_expires_at !== null && refreshExpiresAt === null) {
    throw new ProviderError("The stored GitHub refresh-token expiry is invalid. Reconnect GitHub to repair the connection.", 503);
  }
  if (refreshExpiresAt !== null && refreshExpiresAt <= Date.now()) {
    throw new ProviderError("The GitHub refresh token expired. Reconnect GitHub to continue.", 409);
  }

  const clientId = process.env.GITHUB_CLIENT_ID;
  const clientSecret = process.env.GITHUB_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    throw new ProviderError("GitHub OAuth is not configured to refresh the connection. Check the server environment.", 503);
  }

  const body = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    grant_type: "refresh_token",
    refresh_token: refreshToken,
  });

  let response: Response;
  try {
    response = await fetch("https://github.com/login/oauth/access_token", {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/x-www-form-urlencoded" },
      body,
      signal: AbortSignal.timeout(15_000),
      cache: "no-store",
    });
  } catch {
    throw new ProviderError("GitHub token refresh could not reach GitHub. Try again shortly.", 504, true);
  }

  const payload = await response.json().catch(() => null) as GitHubRefreshResponse | null;
  if (!response.ok || !payload || typeof payload.access_token !== "string" ||
      typeof payload.refresh_token !== "string" ||
      !Number.isSafeInteger(payload.expires_in) || Number(payload.expires_in) <= 0 ||
      !Number.isSafeInteger(payload.refresh_token_expires_in) || Number(payload.refresh_token_expires_in) <= 0) {
    // GitHub OAuth may return OAuth error payloads independently of the HTTP
    // status, so classify invalid_grant from the body rather than status alone.
    if (payload?.error === "invalid_grant" || payload?.error === "bad_refresh_token") {
      throw new ProviderError("GitHub authorization expired or was revoked. Reconnect GitHub to continue.", 409);
    }
    if (response.status === 429 || response.headers.has("retry-after")) {
      throw new ProviderError("GitHub temporarily rate-limited token refresh. Try again after the retry window.", 429, true);
    }
    if (response.status === 401 || response.status === 403) {
      throw new ProviderError("GitHub refused the token refresh request. Check the GitHub App OAuth configuration and reconnect if authorization was revoked.", response.status);
    }
    throw new ProviderError("GitHub returned an invalid or unsuccessful token refresh response. Reconnect GitHub if the problem continues.", 502, true);
  }

  const access = encryptApiKey(payload.access_token);
  const refresh = encryptApiKey(payload.refresh_token);
  const now = Date.now();
  const { data, error } = await db.from("github_connections").update({
    ciphertext: access.ciphertext,
    iv: access.iv,
    auth_tag: access.authTag,
    access_token_expires_at: new Date(now + Number(payload.expires_in) * 1000).toISOString(),
    refresh_token_ciphertext: refresh.ciphertext,
    refresh_token_iv: refresh.iv,
    refresh_token_auth_tag: refresh.authTag,
    refresh_token_expires_at: new Date(now + Number(payload.refresh_token_expires_in) * 1000).toISOString(),
    refresh_lock_until: null,
    updated_at: new Date().toISOString(),
  }).eq("user_id", userId).eq("refresh_lock_until", lockUntil).select("user_id").maybeSingle();
  if (error) throw error;
  if (!data) throw new ProviderError("GitHub token refresh completed, but the connection changed before it could be saved. Retry the request.", 503, true);
  return payload.access_token;
}

/**
 * Return a usable GitHub App user token. Expiring user tokens are refreshed
 * before their eight-hour lifetime ends; a database lease prevents concurrent
 * Vercel instances from consuming the same single-use refresh token.
 */
export async function getGitHubUserAccessToken(db: AdminClient, userId: string): Promise<string | null> {
  const deadline = Date.now() + REFRESH_WAIT_MS;

  while (true) {
    const row = await readConnection(db, userId);
    if (!row) return null;

    const accessToken = decryptApiKey({ ciphertext: row.ciphertext, iv: row.iv, authTag: row.auth_tag });
    const accessExpiresAt = expiryTimestamp(row.access_token_expires_at);
    if (row.access_token_expires_at !== null && accessExpiresAt === null) {
      throw new ProviderError("The stored GitHub access-token expiry is invalid. Reconnect GitHub to repair the connection.", 503);
    }
    if (accessExpiresAt === null || accessExpiresAt - Date.now() > REFRESH_SKEW_MS) return accessToken;

    const refreshToken = decryptRefreshToken(row);
    if (!refreshToken) {
      throw new ProviderError("GitHub access token expired. Reconnect GitHub to authorize this workspace again.", 409);
    }
    const refreshExpiresAt = expiryTimestamp(row.refresh_token_expires_at);
    if (row.refresh_token_expires_at !== null && refreshExpiresAt === null) {
      throw new ProviderError("The stored GitHub refresh-token expiry is invalid. Reconnect GitHub to repair the connection.", 503);
    }
    if (refreshExpiresAt !== null && refreshExpiresAt <= Date.now()) {
      throw new ProviderError("GitHub refresh token expired. Reconnect GitHub to authorize this workspace again.", 409);
    }

    const now = new Date();
    const lockUntil = new Date(now.getTime() + REFRESH_LOCK_MS).toISOString();
    const { data: claimed, error: claimError } = await db.rpc("claim_github_token_refresh", {
      p_user_id: userId,
      p_now: now.toISOString(),
      p_lock_until: lockUntil,
    });
    if (claimError) throw claimError;
    if (claimed === true) {
      try {
        // The row read above may have gone stale while another request was
        // finishing a refresh. Re-read after acquiring the lease so we never
        // consume a refresh token that another request has already rotated.
        const current = await readConnection(db, userId);
        if (!current) throw new ProviderError("GitHub connection was removed while refreshing. Reconnect GitHub to continue.", 409);
        const currentExpiry = expiryTimestamp(current.access_token_expires_at);
        if (current.access_token_expires_at !== null && currentExpiry === null) {
          throw new ProviderError("The stored GitHub access-token expiry is invalid. Reconnect GitHub to repair the connection.", 503);
        }
        if (currentExpiry === null || currentExpiry - Date.now() > REFRESH_SKEW_MS) {
          return decryptApiKey({ ciphertext: current.ciphertext, iv: current.iv, authTag: current.auth_tag });
        }
        return await refreshAccessToken(db, userId, current, lockUntil);
      } finally {
        // Best-effort lease cleanup; an expired lease is also reclaimable.
        try {
          await db.from("github_connections").update({ refresh_lock_until: null })
            .eq("user_id", userId).eq("refresh_lock_until", lockUntil);
        } catch {
          // The persisted lease expires automatically after REFRESH_LOCK_MS.
        }
      }
    }

    if (Date.now() >= deadline) {
      throw new ProviderError("GitHub token refresh is already running in another request. Retry in a few seconds.", 503, true);
    }
    await pause(REFRESH_POLL_MS);
  }
}
