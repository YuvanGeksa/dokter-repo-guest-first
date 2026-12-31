import "server-only";
import { z } from "zod";
import { ProviderError } from "@/lib/ai/providers/http";
import type { ToolSpec } from "@/lib/ai/providers/types";
import { gh } from "@/lib/github/client";
import type { GitHubBlob, GitHubCommitHistoryItem, GitHubTree, GitHubTreeEntry } from "@/lib/github/types";

export type RepoContext = {
  token: string;
  repo: string;
  branch: string;
  sha: string;
  tree?: GitHubTreeEntry[];
  treePromise?: Promise<GitHubTreeEntry[]>;
  blobCache?: Map<string, Promise<{ content: string; size: number }>>;
  changes?: Map<string, { before: string | null; after: string | null }>;
};

export const secretFile = /(^|\/)(\.env(\.(?!example$|sample$|template$)[^/]*)?|\.npmrc|\.pypirc|\.netrc|id_(rsa|dsa|ecdsa|ed25519)|credentials(\.json)?|secrets?(\.(json|ya?ml|toml))?|service[-_]?account[^/]*\.json|[^/]*\.(pem|key|p12|pfx|jks|keystore|env))$/i;
const noise = /(^|\/)(node_modules|dist|build|\.next|vendor)\/|\.(lock|min\.js|png|jpe?g|gif|webp|ico|pdf|zip|woff2?)$|package-lock\.json$/i;
const tokens = [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g, /\b(AKIA[0-9A-Z]{16}|gh[pousr]_[A-Za-z0-9]{30,}|github_pat_\w{40,}|AIza[\w-]{35}|sk-[\w-]{20,}|xox[abprs]-[\w-]{10,}|eyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{10,})/g, /(?<=:\/\/[^\s/:@]+:)[^\s/@]+(?=@)/g];
const assigned = /((?:password|passwd|secret|token|api[_-]?key)\w*["']?\s*[:=]\s*["'])[^"'\n]{8,}/gi;
export const redact = (text: string) => tokens.reduce((t, r) => t.replace(r, "[REDACTED]"), text).replace(assigned, "$1[REDACTED]");

const str = { type: "string" };
export const toolSpecs: ToolSpec[] = [
  { name: "list_repository_files", description: "List file paths under a directory (omit for all)", parameters: { type: "object", properties: { directory: str } } },
  { name: "read_file", description: "Read a file with line numbers, 400 lines per call", parameters: { type: "object", properties: { path: str, start_line: { type: "integer" } }, required: ["path"] } },
  { name: "search_repository", description: "Case-insensitive text search in paths and file contents", parameters: { type: "object", properties: { query: str }, required: ["query"] } },
  { name: "get_branch", description: "Show the active repository, branch and head commit" },
  { name: "get_commit_history", description: "Recent commits, optionally for one path", parameters: { type: "object", properties: { path: str } } },
];
const schemas = {
  list_repository_files: z.object({ directory: z.string().max(300).optional() }),
  read_file: z.object({ path: z.string().min(1).max(300), start_line: z.number().int().min(1).optional() }),
  search_repository: z.object({ query: z.string().min(2).max(100) }),
  get_branch: z.object({}),
  get_commit_history: z.object({ path: z.string().max(300).optional() }),
};

export async function tree(c: RepoContext) {
  if (c.tree) return c.tree;
  if (!c.treePromise) {
    c.treePromise = (async () => {
      const result = await gh<GitHubTree>(c.token, `/repos/${c.repo}/git/trees/${c.sha}?recursive=1`);
      if (!result || typeof result !== "object" || typeof result.truncated !== "boolean" || !Array.isArray(result.tree)) {
        throw new Error("GitHub returned an invalid repository tree response.");
      }
      if (result.truncated || result.tree.length > 50_000) {
        throw new Error("Repository tree is too large to inspect safely in one pass.");
      }
      if (!result.tree.every((entry) => entry && typeof entry.path === "string" && typeof entry.type === "string" && typeof entry.sha === "string" && typeof entry.mode === "string")) {
        throw new Error("GitHub returned an invalid repository tree entry.");
      }
      c.tree = result.tree.filter((entry) => entry.type === "blob");
      return c.tree;
    })().catch((error) => {
      c.treePromise = undefined;
      throw error;
    });
  }
  const pending = c.treePromise;
  if (!pending) throw new Error("Repository tree request was not initialized.");
  return pending;
}

const read = async (c: RepoContext, sha: string, maxBytes = 100_000) => {
  c.blobCache ??= new Map();
  let pending = c.blobCache.get(sha);
  if (!pending) {
    pending = (async () => {
      const blob = await gh<GitHubBlob>(c.token, `/repos/${c.repo}/git/blobs/${sha}`);
      if (!blob || typeof blob !== "object" || typeof blob.content !== "string" || typeof blob.size !== "number" || blob.encoding !== "base64") {
        throw new Error("GitHub returned an invalid blob response.");
      }
      const bytes = Buffer.from(blob.content, "base64");
      return { content: bytes.toString("utf8"), size: Math.max(blob.size, bytes.byteLength) };
    })().catch((error) => {
      c.blobCache?.delete(sha);
      throw error;
    });
    c.blobCache.set(sha, pending);
  }
  const blob = await pending;
  if (blob.size > maxBytes || Buffer.byteLength(blob.content, "utf8") > maxBytes) throw new Error("File is too large to send to the model.");
  return redact(blob.content);
};

export async function runTool(c: RepoContext, name: string, raw: unknown): Promise<string> {
  if (!Object.hasOwn(schemas, name)) return "Error: unknown tool";
  const parsed = schemas[name as keyof typeof schemas].safeParse(raw);
  if (!parsed.success) return "Error: invalid arguments";
  const a = parsed.data as { directory?: string; path?: string; start_line?: number; query?: string };
  try {
    if (name === "get_branch") return JSON.stringify({ repo: c.repo, branch: c.branch, commit: c.sha });
    if (name === "get_commit_history") {
      const query = new URLSearchParams({ sha: c.sha, per_page: "15", ...(a.path ? { path: a.path } : {}) });
      const list = await gh<GitHubCommitHistoryItem[]>(c.token, `/repos/${c.repo}/commits?${query}`);
      if (!Array.isArray(list)) throw new Error("GitHub returned an invalid commit history response.");
      return redact(list.flatMap((item) => {
        if (!item || typeof item.sha !== "string" || !item.commit || typeof item.commit.message !== "string") return [];
        return [`${item.sha.slice(0, 7)} ${item.commit.message.split("\n")[0]}`];
      }).join("\n")) || "No commits";
    }
    const files = await tree(c);
    if (name === "list_repository_files") {
      const prefix = a.directory ? a.directory.replace(/\/?$/, "/") : "";
      const found = files.filter((f) => f.path.startsWith(prefix));
      return (found.slice(0, 600).map((f) => f.path).join("\n") || "No files") + (found.length > 600 ? `\n(${found.length - 600} more not shown)` : "");
    }
    if (name === "read_file") {
      const file = files.find((f) => f.path === a.path);
      if (!file) return "Error: file not found";
      if (secretFile.test(file.path)) return "Blocked: this file may hold credentials and is never sent to the AI provider.";
      if ((file.size ?? 0) > 100_000) return "Error: file too large";
      if (file.mode === "120000") return "Error: symbolic link contents are not read by the agent.";
      const content = await read(c, file.sha);
      if (content.includes("\0")) return "Binary file, not shown.";
      if (Buffer.byteLength(content, "utf8") > 100_000) return "Error: file too large";
      const lines = content.split("\n");
      const start = a.start_line ?? 1;
      return `${file.path} (${lines.length} lines)\n${lines.slice(start - 1, start + 399).map((l, i) => `${start + i}: ${l}`).join("\n").slice(0, 16_000)}`;
    }
    const needle = a.query!.toLowerCase();
    const scan = files.filter((f) => !secretFile.test(f.path) && !noise.test(f.path) && (f.size ?? 0) <= 60_000).slice(0, 60);
    const hits = files.filter((f) => f.path.toLowerCase().includes(needle)).slice(0, 20).map((f) => f.path);
    let searched = 0;
    for (let i = 0; i < scan.length; i += 10) {
      const batch = await Promise.all(scan.slice(i, i + 10).map(async (f) => {
        try {
          const content = await read(c, f.sha, 60_000);
          if (content.includes("\0")) return { path: f.path, lines: [] as string[] };
          searched++;
          return { path: f.path, lines: content.split("\n") };
        } catch { return { path: f.path, lines: [] as string[] }; }
      }));
      for (const f of batch) f.lines.forEach((l, n) => { if (l.toLowerCase().includes(needle)) hits.push(`${f.path}:${n + 1}: ${l.trim().slice(0, 200)}`); });
    }
    return `${hits.slice(0, 50).join("\n") || "No matches"}\n(contents searched in ${searched} of ${files.length} files)`;
  } catch (error) {
    // An expired GitHub session or rate limit ends the run; other failures go back to the model.
    if (error instanceof ProviderError && (error.status === 409 || error.status === 429)) throw error;
    return `Error: ${redact(error instanceof Error ? error.message : "Repository tool failed.")}`;
  }
}
