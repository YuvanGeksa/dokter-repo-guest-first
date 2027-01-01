import { test } from "node:test";
import assert from "node:assert/strict";
import { decryptApiKey, encryptApiKey } from "../lib/crypto/key-vault";
import { getGitHubUserAccessToken } from "../lib/github/session";
import type { createSupabaseAdminClient } from "../lib/supabase/admin";

type AdminClient = ReturnType<typeof createSupabaseAdminClient>;
type State = { connection: Record<string, unknown> | null };

function mockDatabase(state: State) {
  const db = {
    from(table: string) {
      assert.equal(table, "github_connections");
      return {
        select() {
          const filters: Record<string, unknown> = {};
          const query = {
            eq(column: string, value: unknown) { filters[column] = value; return query; },
            async maybeSingle() {
              const row = state.connection;
              const matches = Boolean(row) && Object.entries(filters).every(([key, value]) => row?.[key] === value);
              return { data: matches ? { ...row } : null, error: null };
            },
          };
          return query;
        },
        update(values: Record<string, unknown>) {
          const filters: Record<string, unknown> = {};
          const execute = () => {
            const row = state.connection;
            const matches = Boolean(row) && Object.entries(filters).every(([key, value]) => row?.[key] === value);
            if (matches && row) Object.assign(row, values);
            return { data: matches ? { user_id: row?.user_id } : null, error: null };
          };
          const query = {
            eq(column: string, value: unknown) { filters[column] = value; return query; },
            select() { return query; },
            maybeSingle() { return Promise.resolve(execute()); },
            then(resolve: (value: ReturnType<typeof execute>) => unknown, reject?: (reason: unknown) => unknown) {
              return Promise.resolve(execute()).then(resolve, reject);
            },
          };
          return query;
        },
      };
    },
    async rpc(name: string, args: Record<string, string>) {
      assert.equal(name, "claim_github_token_refresh");
      const row = state.connection;
      if (!row) return { data: false, error: null };
      const lock = typeof row.refresh_lock_until === "string" ? Date.parse(row.refresh_lock_until) : 0;
      if (lock && lock > Date.parse(args.p_now)) return { data: false, error: null };
      row.refresh_lock_until = args.p_lock_until;
      return { data: true, error: null };
    },
  };
  return db as unknown as AdminClient;
}

function connectionRow(options: { expiresAt: string | null; withRefresh: boolean }) {
  const access = encryptApiKey("ghu_original_access_token");
  const refresh = options.withRefresh ? encryptApiKey("ghr_original_refresh_token") : null;
  return {
    user_id: "user-1",
    ciphertext: access.ciphertext,
    iv: access.iv,
    auth_tag: access.authTag,
    access_token_expires_at: options.expiresAt,
    refresh_token_ciphertext: refresh?.ciphertext ?? null,
    refresh_token_iv: refresh?.iv ?? null,
    refresh_token_auth_tag: refresh?.authTag ?? null,
    refresh_token_expires_at: options.withRefresh ? new Date(Date.now() + 30 * 24 * 60 * 60_000).toISOString() : null,
    refresh_lock_until: null,
  };
}

const originalFetch = globalThis.fetch;
const originalEnv = {
  encryption: process.env.BYOK_ENCRYPTION_KEY_BASE64,
  clientId: process.env.GITHUB_CLIENT_ID,
  clientSecret: process.env.GITHUB_CLIENT_SECRET,
};

test("non-expiring GitHub user tokens are reused without refresh", async () => {
  process.env.BYOK_ENCRYPTION_KEY_BASE64 = Buffer.alloc(32, 7).toString("base64");
  const row = connectionRow({ expiresAt: null, withRefresh: false });
  let calls = 0;
  globalThis.fetch = async () => { calls++; throw new Error("unexpected refresh"); };
  try {
    const token = await getGitHubUserAccessToken(mockDatabase({ connection: row }), "user-1");
    assert.equal(token, "ghu_original_access_token");
    assert.equal(calls, 0);
  } finally {
    globalThis.fetch = originalFetch;
    restoreEnv();
  }
});

test("expired GitHub tokens without refresh credentials require reconnecting", async () => {
  process.env.BYOK_ENCRYPTION_KEY_BASE64 = Buffer.alloc(32, 8).toString("base64");
  const row = connectionRow({ expiresAt: new Date(Date.now() - 1000).toISOString(), withRefresh: false });
  try {
    await assert.rejects(
      getGitHubUserAccessToken(mockDatabase({ connection: row }), "user-1"),
      (error: unknown) => error instanceof Error && "status" in error && error.status === 409 && /Reconnect GitHub/.test(error.message),
    );
  } finally {
    restoreEnv();
  }
});

test("expiring GitHub tokens rotate both access and refresh tokens before expiry", async () => {
  process.env.BYOK_ENCRYPTION_KEY_BASE64 = Buffer.alloc(32, 9).toString("base64");
  process.env.GITHUB_CLIENT_ID = "client-id";
  process.env.GITHUB_CLIENT_SECRET = "client-secret";
  const state = { connection: connectionRow({ expiresAt: new Date(Date.now() + 60_000).toISOString(), withRefresh: true }) };
  let refreshCalls = 0;
  globalThis.fetch = async (_input, init) => {
    refreshCalls++;
    const body = new URLSearchParams(String(init?.body ?? ""));
    assert.equal(body.get("grant_type"), "refresh_token");
    assert.equal(body.get("refresh_token"), "ghr_original_refresh_token");
    return Response.json({
      access_token: "ghu_rotated_access_token",
      expires_in: 28_800,
      refresh_token: "ghr_rotated_refresh_token",
      refresh_token_expires_in: 15_897_600,
    });
  };
  try {
    const token = await getGitHubUserAccessToken(mockDatabase(state), "user-1");
    assert.equal(token, "ghu_rotated_access_token");
    assert.equal(refreshCalls, 1);
    assert.equal(decryptApiKey({ ciphertext: String(state.connection?.ciphertext), iv: String(state.connection?.iv), authTag: String(state.connection?.auth_tag) }), "ghu_rotated_access_token");
    assert.equal(decryptApiKey({ ciphertext: String(state.connection?.refresh_token_ciphertext), iv: String(state.connection?.refresh_token_iv), authTag: String(state.connection?.refresh_token_auth_tag) }), "ghr_rotated_refresh_token");
    assert.equal(state.connection?.refresh_lock_until, null);
  } finally {
    globalThis.fetch = originalFetch;
    restoreEnv();
  }
});

test("a stale request uses the rotated token if another refresh completed before its lease", async () => {
  process.env.BYOK_ENCRYPTION_KEY_BASE64 = Buffer.alloc(32, 11).toString("base64");
  const state = { connection: connectionRow({ expiresAt: new Date(Date.now() + 60_000).toISOString(), withRefresh: true }) };
  const db = mockDatabase(state) as unknown as {
    rpc: (name: string, args: Record<string, string>) => Promise<{ data: boolean; error: null }>;
  };
  db.rpc = async (_name, args) => {
    const access = encryptApiKey("ghu_external_rotated_access_token");
    const refresh = encryptApiKey("ghr_external_rotated_refresh_token");
    Object.assign(state.connection!, {
      ciphertext: access.ciphertext,
      iv: access.iv,
      auth_tag: access.authTag,
      access_token_expires_at: new Date(Date.now() + 8 * 60 * 60_000).toISOString(),
      refresh_token_ciphertext: refresh.ciphertext,
      refresh_token_iv: refresh.iv,
      refresh_token_auth_tag: refresh.authTag,
      refresh_token_expires_at: new Date(Date.now() + 180 * 24 * 60 * 60_000).toISOString(),
      refresh_lock_until: args.p_lock_until,
    });
    return { data: true, error: null };
  };
  let refreshCalls = 0;
  globalThis.fetch = async () => { refreshCalls++; throw new Error("stale refresh token must not be consumed"); };
  try {
    const token = await getGitHubUserAccessToken(db as unknown as AdminClient, "user-1");
    assert.equal(token, "ghu_external_rotated_access_token");
    assert.equal(refreshCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
    restoreEnv();
  }
});

test("parallel GitHub requests consume a single-use refresh token only once", async () => {
  process.env.BYOK_ENCRYPTION_KEY_BASE64 = Buffer.alloc(32, 10).toString("base64");
  process.env.GITHUB_CLIENT_ID = "client-id";
  process.env.GITHUB_CLIENT_SECRET = "client-secret";
  const state = { connection: connectionRow({ expiresAt: new Date(Date.now() + 60_000).toISOString(), withRefresh: true }) };
  let refreshCalls = 0;
  globalThis.fetch = async () => {
    refreshCalls++;
    await new Promise((resolve) => setTimeout(resolve, 50));
    return Response.json({
      access_token: "ghu_parallel_rotated_access_token",
      expires_in: 28_800,
      refresh_token: "ghr_parallel_rotated_refresh_token",
      refresh_token_expires_in: 15_897_600,
    });
  };
  try {
    const db = mockDatabase(state);
    const [first, second] = await Promise.all([
      getGitHubUserAccessToken(db, "user-1"),
      getGitHubUserAccessToken(db, "user-1"),
    ]);
    assert.equal(first, "ghu_parallel_rotated_access_token");
    assert.equal(second, first);
    assert.equal(refreshCalls, 1);
  } finally {
    globalThis.fetch = originalFetch;
    restoreEnv();
  }
});

test("OAuth invalid_grant payload requires reconnect even when GitHub returns HTTP 200", async () => {
  process.env.BYOK_ENCRYPTION_KEY_BASE64 = Buffer.alloc(32, 12).toString("base64");
  process.env.GITHUB_CLIENT_ID = "client-id";
  process.env.GITHUB_CLIENT_SECRET = "client-secret";
  const row = connectionRow({ expiresAt: new Date(Date.now() + 60_000).toISOString(), withRefresh: true });
  globalThis.fetch = async () => Response.json({ error: "invalid_grant" });
  try {
    await assert.rejects(
      getGitHubUserAccessToken(mockDatabase({ connection: row }), "user-1"),
      (error: unknown) => error instanceof Error && "status" in error && error.status === 409 && /Reconnect GitHub/.test(error.message),
    );
  } finally {
    globalThis.fetch = originalFetch;
    restoreEnv();
  }
});

function restoreEnv() {
  if (originalEnv.encryption === undefined) delete process.env.BYOK_ENCRYPTION_KEY_BASE64;
  else process.env.BYOK_ENCRYPTION_KEY_BASE64 = originalEnv.encryption;
  if (originalEnv.clientId === undefined) delete process.env.GITHUB_CLIENT_ID;
  else process.env.GITHUB_CLIENT_ID = originalEnv.clientId;
  if (originalEnv.clientSecret === undefined) delete process.env.GITHUB_CLIENT_SECRET;
  else process.env.GITHUB_CLIENT_SECRET = originalEnv.clientSecret;
}
