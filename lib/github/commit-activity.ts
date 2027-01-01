import type { GitHubCommitActivityWeek } from "./types";

export type RepositoryCommitActivityWeek = { week: string; total: number };

/** Return null for pending/malformed GitHub stats instead of implying zero activity. */
export function parseCommitActivity(value: unknown): RepositoryCommitActivityWeek[] | null {
  if (!Array.isArray(value)) return null;
  const weeks: RepositoryCommitActivityWeek[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return null;
    const record = item as Partial<GitHubCommitActivityWeek>;
    if (typeof record.week !== "number" || !Number.isSafeInteger(record.week) ||
        typeof record.total !== "number" || !Number.isSafeInteger(record.total) || record.total < 0) return null;
    const date = new Date(record.week * 1000);
    if (!Number.isFinite(date.getTime())) return null;
    weeks.push({ week: date.toISOString(), total: record.total });
  }
  return weeks.slice(-12);
}

export function describeCommitActivityFailure(reason: unknown) {
  const status = reason instanceof Error && "status" in reason && typeof (reason as { status?: unknown }).status === "number"
    ? (reason as { status: number }).status
    : null;
  const message = reason instanceof Error ? reason.message.slice(0, 600) : "Could not load GitHub commit activity.";
  return { status, message };
}

export function pendingCommitActivityFailure() {
  return { status: 202, message: "GitHub is still preparing commit activity for this repository. Refresh later." };
}
