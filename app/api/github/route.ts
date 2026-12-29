import { NextResponse } from "next/server";
import { z } from "zod";
import { decryptApiKey } from "@/lib/crypto/key-vault";
import { gh } from "@/lib/github/client";
import { hasInstalledRepositoryAccess, listInstalledRepositories } from "@/lib/github/access";
import { validRepositorySlug } from "@/lib/github/validation";
import { fail, handle } from "@/lib/http/guard";

const repo = z.string().min(3).max(201).refine(validRepositorySlug);
const sha = z.string().regex(/^[0-9a-f]{40}$/);
const schema = z.discriminatedUnion("op", [
  z.object({ op: z.literal("repos") }),
  z.object({ op: z.literal("disconnect") }),
  z.object({ op: z.literal("branches"), repo }),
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
      repos: repositories.map((r) => ({ name: r.full_name, private: r.private, branch: r.default_branch, description: r.description, language: r.language })),
    });
  }
  if (!(await hasInstalledRepositoryAccess(token, q.repo))) return fail("Repository is not included in a GitHub App installation authorized for this account", 403);
  const base = `/repos/${q.repo}`;
  if (q.op === "branches") return json({ branches: (await gh(token, `${base}/branches?per_page=100`)).map((b: { name: string; commit: { sha: string } }) => ({ name: b.name, sha: b.commit.sha })) });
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
