import { NextResponse } from "next/server";
import { z } from "zod";
import { decryptApiKey } from "@/lib/crypto/key-vault";
import { ProviderError } from "@/lib/ai/providers/http";
import { gh } from "@/lib/github/client";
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
          let stats = await gh(token, path);
          // GitHub responds with 202 while it computes uncached statistics.
          if (!Array.isArray(stats)) {
            await new Promise((resolve) => setTimeout(resolve, 1_200));
            stats = await gh(token, path);
          }
          const weeks = Array.isArray(stats)
            ? stats.slice(-12).flatMap((item: { week?: number; total?: number }) => {
                if (!Number.isFinite(item?.week) || !Number.isFinite(item?.total)) return [];
                return [{ week: new Date(item.week! * 1000).toISOString(), total: Math.max(0, Math.floor(item.total!)) }];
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
  if (q.op === "branches") return json({ branches: (await gh(token, `${base}/branches?per_page=100`)).map((b: { name: string; commit: { sha: string } }) => ({ name: b.name, sha: b.commit.sha })) });
  if (q.op === "overview") {
    const warnings: string[] = [];
    const readPart = async (label: string, path: string) => {
      try {
        return { value: await gh(token, path), error: null as string | null };
      } catch (reason) {
        const message = reason instanceof Error ? reason.message : "Unknown GitHub API error";
        const status = reason instanceof ProviderError ? ` (HTTP ${reason.status})` : "";
        warnings.push(`${label}${status}: ${message}`);
        return { value: null, error: message };
      }
    };
    // Each endpoint is isolated: a 422 or permission failure must not discard
    // data returned successfully by the other independent GitHub resources.
    const [pullsResult, issuesResult, commitsResult, pullCountResult, issueCountResult] = await Promise.all([
      readPart("Pull requests", `${base}/pulls?state=open&per_page=5`),
      readPart("Issues", `${base}/issues?state=open&per_page=10`),
      readPart("Commits", `${base}/commits?sha=${encodeURIComponent(q.branch)}&per_page=5`),
      readPart("Pull request count", `/search/issues?q=${encodeURIComponent(`repo:${q.repo} is:pr is:open`)}&per_page=1`),
      readPart("Issue count", `/search/issues?q=${encodeURIComponent(`repo:${q.repo} is:issue is:open`)}&per_page=1`),
    ]);
    const pullsRaw = pullsResult.value;
    const allIssuesRaw = issuesResult.value;
    const commitsRaw = commitsResult.value;
    const pulls = Array.isArray(pullsRaw) ? pullsRaw : [];
    const allIssues = Array.isArray(allIssuesRaw) ? allIssuesRaw : [];
    const commits = Array.isArray(commitsRaw) ? commitsRaw : [];
    const pullCount = pullCountResult.value && typeof pullCountResult.value.total_count === "number"
      ? pullCountResult.value.total_count
      : pullsRaw && pulls.length < 5 ? pulls.length : null;
    const issueCount = issueCountResult.value && typeof issueCountResult.value.total_count === "number"
      ? issueCountResult.value.total_count
      : allIssuesRaw && allIssues.length < 10
        ? allIssues.filter((item: { pull_request?: unknown }) => !item.pull_request).length
        : null;
    return json({
      pullCount,
      issueCount,
      pulls: pulls.map((item: { number: number; title: string; html_url: string; head?: { ref?: string }; updated_at?: string }) => ({ number: item.number, title: item.title, url: item.html_url, branch: item.head?.ref ?? "branch unavailable", updatedAt: item.updated_at })),
      issues: allIssues.filter((item: { pull_request?: unknown }) => !item.pull_request).slice(0, 5).map((item: { number: number; title: string; html_url: string; updated_at?: string }) => ({ number: item.number, title: item.title, url: item.html_url, updatedAt: item.updated_at })),
      commits: commits.map((item: { sha: string; html_url: string; commit?: { message?: string; author?: { name?: string; date?: string } | null } }) => ({
        sha: item.sha,
        message: (item.commit?.message ?? "").split("\\n")[0],
        author: item.commit?.author?.name ?? "Unknown author",
        date: item.commit?.author?.date ?? "",
        url: item.html_url,
      })),
      warnings,
      endpointStatus: {
        pulls: pullsResult.error ? "error" : "ok",
        issues: issuesResult.error ? "error" : "ok",
        commits: commitsResult.error ? "error" : "ok",
        pullCount: pullCountResult.error ? "error" : "ok",
        issueCount: issueCountResult.error ? "error" : "ok",
      },
    });
  }
  if (q.op === "tree") {
    const data = await gh(token, `${base}/git/trees/${q.sha}?recursive=1`);
    return json({ truncated: data.truncated, tree: data.tree.map((e: { path: string; type: string; sha: string; size?: number }) => ({ path: e.path, type: e.type, sha: e.sha, size: e.size })) });
  }
  if (q.op === "blob") {
    const data = await gh(token, `${base}/git/blobs/${q.sha}`);
    if (data.size > 200_000) return fail("File is larger than 200 KB", 413);
    const text = Buffer.from(data.content, "base64").toString("utf8");
    return json({ content: text.includes("\0") ? "Binary file, not shown." : text });
  }
  const commits = await gh(token, `${base}/commits?sha=${q.sha}&per_page=20`);
  return json({ commits: commits.map((c: { sha: string; commit: { message: string; author: { name: string; date: string } | null } }) => ({ sha: c.sha, message: c.commit.message.split("\n")[0], author: c.commit.author?.name, date: c.commit.author?.date })) });
});
