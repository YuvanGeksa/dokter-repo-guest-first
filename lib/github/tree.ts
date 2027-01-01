import type { GitHubTreeEntry } from "./types";

export type ParsedGitHubTree = {
  truncated: boolean;
  tree: GitHubTreeEntry[];
};

/** Validate GitHub's tree payload without discarding mode metadata. */
export function parseGitHubTreeResponse(value: unknown): ParsedGitHubTree | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const response = value as Record<string, unknown>;
  if (typeof response.truncated !== "boolean" || !Array.isArray(response.tree)) return null;

  const entries: GitHubTreeEntry[] = [];
  for (const raw of response.tree) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const entry = raw as Record<string, unknown>;
    if (typeof entry.path !== "string" || entry.path.length === 0 ||
        typeof entry.mode !== "string" || entry.mode.length === 0 ||
        typeof entry.type !== "string" || entry.type.length === 0 ||
        typeof entry.sha !== "string" || entry.sha.length === 0 ||
        (entry.size !== undefined && (!Number.isSafeInteger(entry.size) || Number(entry.size) < 0)) ||
        (entry.url !== undefined && typeof entry.url !== "string")) return null;
    entries.push({
      path: entry.path,
      mode: entry.mode,
      type: entry.type,
      sha: entry.sha,
      ...(typeof entry.size === "number" ? { size: entry.size } : {}),
      ...(typeof entry.url === "string" ? { url: entry.url } : {}),
    });
  }
  return { truncated: response.truncated, tree: entries };
}
