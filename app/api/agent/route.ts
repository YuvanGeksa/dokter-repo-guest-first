import { NextResponse } from "next/server";
import { createHash } from "node:crypto";
import { z } from "zod";
import { runAgent } from "@/lib/agent/run";
import type { RepoContext } from "@/lib/agent/tools";
import { canonicalizeChanges, hashCanonicalChanges } from "@/lib/agent/proposals";
import { ProviderError, describeProviderError } from "@/lib/ai/providers/http";
import { adapters, isUsable, toolCapable, type Usable } from "@/lib/ai/providers/registry";
import { routeAuto, validateExplicitModel } from "@/lib/ai/router";
import { GEMINI_FREE_TIER_MODELS } from "@/lib/ai/providers/gemini";
import { decryptApiKey } from "@/lib/crypto/key-vault";
import { validBranchName, validRepositorySlug } from "@/lib/github/validation";
import { gh } from "@/lib/github/client";
import type { GitHubBranch } from "@/lib/github/types";
import { hasInstalledRepositoryAccess } from "@/lib/github/access";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { fail, handle } from "@/lib/http/guard";

export const maxDuration = 300;
const schema = z.object({
  // `auto` selects the configured automatic route. `provider:auto` selects one
  // provider explicitly and asks the server to choose its discovered default.
  model: z.string().min(1).max(300),
  repo: z.string().refine(validRepositorySlug),
  branch: z.string().refine(validBranchName),
  sha: z.string().regex(/^[0-9a-f]{40}$/),
  instruction: z.string().trim().min(1).max(8000),
}).strict();
const open = (row: { ciphertext: string; iv: string; auth_tag: string }) => decryptApiKey({ ciphertext: row.ciphertext, iv: row.iv, authTag: row.auth_tag });
const QUOTA_BLOCK_TTL_MS = 24 * 60 * 60_000;

function geminiQuotaBucket(key: string, scope: "project" | "model", model?: string) {
  const keyDigest = createHash("sha256").update(key).digest("hex").slice(0, 16);
  return scope === "model" && model
    ? `quota:gemini:${keyDigest}:model:${model}`
    : `quota:gemini:${keyDigest}:project`;
}

async function readGeminiQuotaBlocks(db: ReturnType<typeof createSupabaseAdminClient>, userId: string, key: string) {
  const buckets = [
    geminiQuotaBucket(key, "project"),
    ...GEMINI_FREE_TIER_MODELS.map((model) => geminiQuotaBucket(key, "model", model.id)),
  ];
  const { data, error } = await db.from("rate_limits").select("bucket,window_start").eq("user_id", userId).in("bucket", buckets);
  if (error) return { projectBlocked: false, blockedModels: [] as string[] };
  const active = new Set((data ?? []).filter((row) => {
    const timestamp = Date.parse(row.window_start);
    return Number.isFinite(timestamp) && Date.now() - timestamp < QUOTA_BLOCK_TTL_MS;
  }).map((row) => row.bucket));
  return {
    projectBlocked: active.has(geminiQuotaBucket(key, "project")),
    blockedModels: GEMINI_FREE_TIER_MODELS.filter((model) => active.has(geminiQuotaBucket(key, "model", model.id))).map((model) => model.id),
  };
}

async function persistGeminiQuotaBlock(db: ReturnType<typeof createSupabaseAdminClient>, userId: string, key: string, error: ProviderError) {
  if (error.quota?.kind !== "zero_quota" && error.quota?.kind !== "daily_quota") return;
  const scope = error.quota.scope === "model" && error.model ? "model" : "project";
  const bucket = geminiQuotaBucket(key, scope, error.model);
  await db.from("rate_limits").upsert({
    user_id: userId,
    bucket,
    window_start: new Date().toISOString(),
    hits: 1,
  }, { onConflict: "user_id,bucket" });
}

export const POST = handle("agent", 10, async (body, { userId, db }) => {
  const parsed = schema.safeParse(body);
  if (!parsed.success) return fail("Invalid request", 400);
  const { model, repo, branch, sha, instruction } = parsed.data;
  const [saved, github] = await Promise.all([
    db.from("provider_credentials").select("provider,ciphertext,iv,auth_tag").eq("user_id", userId),
    db.from("github_connections").select("ciphertext,iv,auth_tag").eq("user_id", userId).maybeSingle(),
  ]);
  if (saved.error) throw saved.error;
  if (github.error) throw github.error;
  if (!github.data) return fail("Connect GitHub first", 409);
  const token = open(github.data);
  const keys: Partial<Record<Usable, string>> = {};
  for (const row of saved.data ?? []) if (isUsable(row.provider)) keys[row.provider] = open(row);

  const [provider, ...rest] = model.split(":");
  let id = rest.join(":");
  if (model !== "auto" && (!isUsable(provider) || (id !== "auto" && !toolCapable[provider].test(id)))) {
    return fail("That provider or model is not in the tool-capable registry.", 400);
  }
  const explicitKey = model !== "auto" && isUsable(provider) ? keys[provider] : undefined;
  if (model !== "auto" && !explicitKey) return fail(`No ${provider} API key is saved. Add it in Settings first.`, 400);
  const geminiQuotaBlocks = keys.gemini
    ? await readGeminiQuotaBlocks(db, userId, keys.gemini)
    : { projectBlocked: false, blockedModels: [] as string[] };
  if (model !== "auto" && provider === "gemini" && explicitKey) {
    if (geminiQuotaBlocks.projectBlocked || (id !== "auto" && geminiQuotaBlocks.blockedModels.includes(id))) {
      return fail("A previous request confirmed that this Gemini project/model has exhausted its Free Tier quota. Dokter Repo suppressed another request; check Google AI Studio or choose another configured provider/model.", 429);
    }
  }
  if (model !== "auto" && explicitKey && isUsable(provider)) {
    try {
      id = await validateExplicitModel(provider, id, explicitKey);
    } catch (reason) {
      return fail(reason instanceof Error ? reason.message : "The selected provider model is unavailable.", reason instanceof ProviderError ? reason.status : 404);
    }
  }

  // Repository visibility alone is not authorization; require App installation scope.
  if (!(await hasInstalledRepositoryAccess(token, repo))) return fail("Repository is not included in a GitHub App installation authorized for this account", 403);

  // Do not let a client pair an arbitrary SHA with a branch it can access.
  const branchInfo = await gh<GitHubBranch>(token, `/repos/${repo}/branches/${encodeURIComponent(branch)}`);
  if (!branchInfo || typeof branchInfo !== "object" || typeof branchInfo.commit?.sha !== "string" || branchInfo.commit.sha !== sha) {
    return fail("The selected branch changed. Refresh it and run the agent again.", 409);
  }

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const send = (type: "step" | "changes" | "answer" | "error", text: string, state?: "active" | "done" | "failed") => {
        try { controller.enqueue(encoder.encode(JSON.stringify({ type, text, ...(state ? { state } : {}) }) + "\n")); } catch { /* client left */ }
      };
      const run = async (selectedProvider: Usable, selectedModel: string, key: string) => {
        send("step", `Using ${selectedProvider}: ${selectedModel}`);
        const ctx: RepoContext = { token, repo, branch, sha };
        const answer = await runAgent({ adapter: adapters[selectedProvider], model: selectedModel, key, ctx, instruction, onStep: (text, state) => send("step", text, state) });
        if (ctx.changes?.size) {
          const changes = canonicalizeChanges([...ctx.changes].map(([path, change]) => ({ path, ...change })));
          const diffHash = hashCanonicalChanges(changes);
          const expiresAt = new Date(Date.now() + 15 * 60_000).toISOString();
          const { data, error } = await db.from("change_proposals").insert({
            user_id: userId, repo, source_branch: branch, base_sha: sha, changes,
            diff_hash: diffHash, status: "pending", expires_at: expiresAt,
          }).select("id").single();
          if (error || !data?.id) throw new Error("Could not persist the proposed changes. No GitHub write was made.");
          send("changes", JSON.stringify({ proposalId: data.id, changes }));
        }
        send("answer", answer);
      };
      try {
        if (model === "auto") {
          await routeAuto(keys, run, {
            blockedGeminiModels: geminiQuotaBlocks.blockedModels,
            geminiProjectBlocked: geminiQuotaBlocks.projectBlocked,
            onGeminiQuotaBlock: (quotaError) => keys.gemini
              ? persistGeminiQuotaBlock(db, userId, keys.gemini, quotaError)
              : undefined,
          });
        } else {
          const selectedProvider = provider as Usable;
          const selectedKey = keys[selectedProvider];
          if (!selectedKey) throw new ProviderError(`No ${selectedProvider} API key is saved. Add it in Settings first.`, 400, false, { provider: selectedProvider, model: id });
          await run(selectedProvider, id, selectedKey);
        }
      } catch (error) {
        if (error instanceof ProviderError && error.provider === "gemini" && keys.gemini) {
          await persistGeminiQuotaBlock(db, userId, keys.gemini, error).catch(() => undefined);
        }
        if (!(error instanceof ProviderError)) console.error("Agent failed with an unexpected error type.");
        send("error", describeProviderError(error));
      }
      try { controller.close(); } catch { /* already closed */ }
    },
  });
  return new NextResponse(stream, { headers: { "content-type": "application/x-ndjson", "cache-control": "no-store, no-transform", "x-content-type-options": "nosniff" } });
});
