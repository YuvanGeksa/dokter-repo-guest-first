import { NextResponse } from "next/server";
import { z } from "zod";
import { decryptApiKey } from "@/lib/crypto/key-vault";
import { ProviderError } from "@/lib/ai/providers/http";
import { gh, ghWithMeta } from "@/lib/github/client";
import type { GitHubBlob, GitHubBranchList, GitHubCommitHistoryItem, GitHubCommitActivityWeek, GitHubTree } from "@/lib/github/types";
import { assembleRepositoryPulse } from "@/lib/github/repository-activity";
import { hasInstalledRepositoryAccess, listInstalledRepositories } from "@/lib/github/access";
import { validBranchName, validRepositorySlug } from "@/lib/github/validation";
import { fail, handle } from "@/lib/http/guard";

const repo = z.string().min(3).max(201).refine(validRepositorySlug);
const sha = z.string().regex(/^[0-9a-f]{40}$/);
const schema = z.discriminatedUnion("op", [
  z.object({ op: z.literal("repos") }),
  z.object({ op: z.literal("activity"), repositories: z.array(repo).max(100) }),
  z.object({ op: z.literal("disconnect") }),
  z.object({ op: z.literal("branches"), repo }),
  z.object({ op: z.literal("overview"), repo, branch: z.string().min(1).max(255).refine(validBranchName) }),
  z.object({ op: z.literal("tree"), repo, sha }),
  z.object({ op: z.literal("blob"), repo, sha }),
  z.object({ op: z.literal("commits"), repo, sha }),
]);

export const POST = handle("github", 60, async (body, { userId, db }) => {
  const parsed = schema.safeParse(body);
  if (!parsed.success) return fail("Invalid request", 400);
  const q = parsed.data;
  if (q.op === "disconnect") {
    const { error } = await db.from("github_connections").delete().eq("user_id", userId);
    if (error) throw error;
    return NextResponse.json({ ok: true });
  }
  const { data: row, error } = await db.from("github_connections").select("login,ciphertext,iv,auth_tag").eq("user_id", userId).maybeSingle();
  if (error) throw error;
  if (!row) return fail("Connect GitHub first", 409);
  const token = decryptApiKey({ ciphertext: row.ciphertext, iv: row.iv, authTag: row.auth_tag });
  const json = (data: unknown) => NextResponse.json(data);

  if (q.op === "repos") {
    const { installationCount, installations, repositories } = await listInstalledRepositories(token);
    return json({
      login: row.login,
      installationCount,
      installations,
      truncated: false,
      installUrl: process.env.GITHUB_APP_SLUG ? `https://github.com/apps/${encodeURIComponent(process.env.GITHUB_APP_SLUG)}/installations/new` : null,
      repos: repositories.map((r) => ({ name: r.full_name, private: r.private, branch: r.default_branch, description: r.description, language: r.language, pushedAt: r.pushed_at ?? null })),
    });
  }
  if (q.op === "activity") {
    // Check the entire batch against the repositories exposed by the connected
    // GitHub App installations before requesting any repository statistics.
    const installed = await listInstalledRepositories(token);
    const allowed = new Set(installed.repositories.map((item) => item.full_name.toLowerCase()));
    if (q.repositories.some((name) => !allowed.has(name.toLowerCase()))) {
      return fail("One or more repositories are not included in a GitHub App installation authorized for this account", 403);
    }

    const activities: { repo: string; weeks: { week: string; total: number }[] }[] = [];
    // GitHub's commit-activity endpoint returns real weekly totals for the
    // default branch. Keep concurrency bounded for large installations.
    for (let offset = 0; offset < q.repositories.length; offset += 12) {
      const batch = q.repositories.slice(offset, offset + 12);
      const result = await Promise.all(batch.map(async (name) => {
        try {
          const path = `/repos/${name}/stats/commit_activity`;
          let stats: unknown = await gh<unknown>(token, path);
          // GitHub responds with 202 while it computes uncached statistics.
          if (!Array.isArray(stats)) {
            await new Promise((resolve) => setTimeout(resolve, 1_200));
            stats = await gh<unknown>(token, path);
          }
          const weeks = Array.isArray(stats)
            ? (stats as unknown[]).slice(-12).flatMap((item): { week: string; total: number }[] => {
                if (!item || typeof item !== "object") return [];
                const record = item as Partial<GitHubCommitActivityWeek>;
                if (typeof record.week !== "number" || !Number.isFinite(record.week)
                  || typeof record.total !== "number" || !Number.isFinite(record.total)) return [];
                return [{ week: new Date(record.week * 1000).toISOString(), total: Math.max(0, Math.floor(record.total)) }];
              })
            : [];
          return { repo: name, weeks };
        } catch (reason) {
          if (reason instanceof Error && "status" in reason && [403, 404, 422].includes(Number((reason as { status?: unknown }).status))) {
            return { repo: name, weeks: [] };
          }
          throw reason;
        }
      }));
      activities.push(...result);
    }
    return json({ activities });
  }

  if (!(await hasInstalledRepositoryAccess(token, q.repo))) return fail("Repository is not included in a GitHub App installation authorized for this account", 403);
  const base = `/repos/${q.repo}`;
  if (q.op === "branches") {
    const branches = await gh<GitHubBranchList>(token, `${base}/branches?per_page=100`);
    if (!Array.isArray(branches)) return fail("GitHub returned an invalid branch list", 502);
    return json({ branches: branches.flatMap((branch) =>
      typeof branch?.name === "string" && branch.commit && typeof branch.commit.sha === "string"
        ? [{ name: branch.name, sha: branch.commit.sha }]
        : [],
    ) });
  }
  if (q.op === "overview") {
    const readPart = async (path: string) => {
      try {
        const result = await ghWithMeta<unknown>(token, path);
        return { value: result.data, headers: result.headers, error: null as string | null, status: result.status };
      } catch (reason) {
        const message = reason instanceof Error ? reason.message : "Unknown GitHub API error";
        const status = reason instanceof ProviderError ? reason.status : undefined;
        return { value: null, headers: null as Headers | null, error: message, status };
      }
    };

    // Repository-scoped REST endpoints replace Search API qualifiers. Each
    // result is isolated so one missing permission does not erase other cards.
    const [pulls, issues, commits] = await Promise.all([
      readPart(`${base}/pulls?state=open&per_page=100`),
      readPart(`${base}/issues?state=open&per_page=100`),
      readPart(`${base}/commits?sha=${encodeURIComponent(q.branch)}&per_page=5`),
    ]);
    return json(assembleRepositoryPulse({ pulls, issues, commits }));
  }
  if (q.op === "tree") {
    const data = await gh<GitHubTree>(token, `${base}/git/trees/${q.sha}?recursive=1`);
    if (!data || typeof data.truncated !== "boolean" || !Array.isArray(data.tree)) return fail("GitHub returned an invalid tree response", 502);
    const entries = data.tree.flatMap((entry) => {
      if (!entry || typeof entry.path !== "string" || typeof entry.type !== "string" || typeof entry.sha !== "string") return [];
      return [{ path: entry.path, type: entry.type, sha: entry.sha, size: typeof entry.size === "number" ? entry.size : undefined }];
    });
    return json({ truncated: data.truncated, tree: entries });
  }
  if (q.op === "blob") {
    const data = await gh<GitHubBlob>(token, `${base}/git/blobs/${q.sha}`);
    if (!data || typeof data.content !== "string" || typeof data.size !== "number" || data.encoding !== "base64") {
      return fail("GitHub returned an invalid file response", 502);
    }
    if (data.size > 200_000) return fail("File is larger than 200 KB", 413);
    const bytes = Buffer.from(data.content, "base64");
    if (bytes.byteLength > 200_000) return fail("File is larger than 200 KB", 413);
    const text = bytes.toString("utf8");
    return json({ content: text.includes("\0") ? "Binary file, not shown." : text });
  }
  const commits = await gh<GitHubCommitHistoryItem[]>(token, `${base}/commits?sha=${q.sha}&per_page=20`);
  if (!Array.isArray(commits)) return fail("GitHub returned an invalid commit history", 502);
  return json({ commits: commits.flatMap((commit: GitHubCommitHistoryItem) => {
    if (!commit || typeof commit.sha !== "string" || !commit.commit || typeof commit.commit.message !== "string") return [];
    return [{
      sha: commit.sha,
      message: commit.commit.message.split("\n")[0],
      author: commit.commit.author?.name,
      date: commit.commit.author?.date,
    }];
  }) });
});
