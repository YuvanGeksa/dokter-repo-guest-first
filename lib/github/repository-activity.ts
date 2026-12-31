/** Stable identity for an activity view; both repository and branch are required. */
export function repositoryActivityKey(repo: string, branch: string) {
  return repo && branch ? `${repo}\u0000${branch}` : "";
}

/** Coalesce identical in-flight requests without retaining stale completed data. */
export function createInFlightRequestDeduper<T>() {
  const pending = new Map<string, Promise<T>>();
  return (key: string, request: () => Promise<T>): Promise<T> => {
    const existing = pending.get(key);
    if (existing) return existing;
    const next = request().finally(() => {
      if (pending.get(key) === next) pending.delete(key);
    });
    pending.set(key, next);
    return next;
  };
}

/** Capture the optional account's repositories once for an async activity run. */
export function snapshotAccountRepositories<T>(account?: { repos: T[] } | null): T[] | undefined {
  return account ? [...account.repos] : undefined;
}

/** Whether a REST collection response advertises another results page. */
export function hasNextPage(linkHeader: string | null | undefined) {
  if (!linkHeader) return false;
  return linkHeader.split(",").some((part) => /;\s*rel="?next"?/i.test(part));
}

/** The first page gives an exact count only when GitHub says there is no next page. */
export function exactCountFromFirstPage<T>(items: T[], linkHeader: string | null | undefined, include: (item: T) => boolean = () => true) {
  if (hasNextPage(linkHeader)) return null;
  return items.filter(include).length;
}

export type ActivityFailureKind = "permission_denied" | "repository_unavailable" | "rate_limited" | "network_error" | "error";
export type ActivityEndpointStatus = "ok" | ActivityFailureKind;
type EndpointResult = { value: unknown; headers: Headers | null; error: string | null; status?: number };
type PulseItem = { number: number; title: string; html_url: string; updated_at?: string; head?: { ref?: string }; pull_request?: unknown };
type CommitItem = { sha: string; html_url: string; commit?: { message?: string; author?: { name?: string; date?: string } | null } };
type EndpointName = "pulls" | "issues" | "commits";

function failureKind(status: number | undefined, message: string): ActivityFailureKind {
  if (status === 403 || /HTTP 403|permission|denied/i.test(message)) return "permission_denied";
  if (status === 404 || /HTTP 404|not found|not accessible/i.test(message)) return "repository_unavailable";
  if (status === 429 || /HTTP 429|rate limit/i.test(message)) return "rate_limited";
  if (status === 504 || /unreachable|network|timed out|timeout/i.test(message)) return "network_error";
  return "error";
}

function requiredPermission(endpoint: EndpointName) {
  if (endpoint === "issues") return "Issues: Read-only";
  if (endpoint === "pulls") return "Pull requests: Read-only";
  return "Contents: Read-only";
}

function warningFor(endpoint: EndpointName, status: ActivityFailureKind) {
  const label = endpoint === "pulls" ? "Pull Requests" : endpoint === "issues" ? "GitHub Issues" : "Commits";
  if (status === "permission_denied") return `${label} permission is unavailable.`;
  if (status === "repository_unavailable") return `${label} could not be accessed for this repository.`;
  if (status === "rate_limited") return `${label} is temporarily unavailable because GitHub rate-limited the request.`;
  if (status === "network_error") return `${label} could not be loaded because of a network or timeout error.`;
  return `${label} could not be loaded.`;
}

/** Assemble partial repository data without translating any failed endpoint into an empty success. */
export function assembleRepositoryPulse(input: { pulls: EndpointResult; issues: EndpointResult; commits: EndpointResult }) {
  const endpointErrors = {
    pulls: input.pulls.error,
    issues: input.issues.error,
    commits: input.commits.error,
  };
  const endpointResults: Record<EndpointName, EndpointResult> = {
    pulls: input.pulls,
    issues: input.issues,
    commits: input.commits,
  };
  const endpointNames: EndpointName[] = ["pulls", "issues", "commits"];
  const endpointStatus = Object.fromEntries(endpointNames.map((name) => [
    name,
    endpointResults[name].error ? failureKind(endpointResults[name].status, endpointResults[name].error ?? "") : "ok",
  ])) as Record<EndpointName, ActivityEndpointStatus>;
  const endpointDetails = Object.fromEntries(endpointNames.flatMap((name) => {
    const result = endpointResults[name];
    if (!result.error) return [];
    const kind = endpointStatus[name] as ActivityFailureKind;
    return [[name, {
      kind,
      status: result.status ?? null,
      message: result.error,
      requiredPermission: kind === "permission_denied" ? requiredPermission(name) : null,
    }]];
  })) as Partial<Record<EndpointName, { kind: ActivityFailureKind; status: number | null; message: string; requiredPermission: string | null }>>;

  const warnings = endpointNames.flatMap((name) => endpointStatus[name] === "ok" ? [] : [warningFor(name, endpointStatus[name] as ActivityFailureKind)]);
  const pulls = Array.isArray(input.pulls.value) ? input.pulls.value as PulseItem[] : [];
  const allIssues = Array.isArray(input.issues.value) ? input.issues.value as PulseItem[] : [];
  const commits = Array.isArray(input.commits.value) ? input.commits.value as CommitItem[] : [];
  const issueOnly = allIssues.filter((item) => !item.pull_request);
  const pullCount = input.pulls.error ? null : exactCountFromFirstPage(pulls, input.pulls.headers?.get("link"));
  const issueCount = input.issues.error ? null : exactCountFromFirstPage(allIssues, input.issues.headers?.get("link"), (item) => !item.pull_request);

  if (pullCount === null && !input.pulls.error && hasNextPage(input.pulls.headers?.get("link"))) {
    warnings.push("Pull request count: more than 100 open pull requests exist; the exact total is unavailable without paging through the repository list.");
  }
  if (issueCount === null && !input.issues.error && hasNextPage(input.issues.headers?.get("link"))) {
    warnings.push("Issue count: more than 100 open issue/pull-request records exist; the exact issue total is unavailable without paging through the repository list.");
  }

  return {
    pullCount,
    issueCount,
    pulls: pulls.slice(0, 5).map((item) => ({
      number: item.number,
      title: item.title,
      url: item.html_url,
      branch: item.head?.ref ?? "branch unavailable",
      updatedAt: item.updated_at,
    })),
    issues: issueOnly.slice(0, 5).map((item) => ({
      number: item.number,
      title: item.title,
      url: item.html_url,
      updatedAt: item.updated_at,
    })),
    commits: commits.map((item) => ({
      sha: item.sha,
      message: (item.commit?.message ?? "").split("\n")[0],
      author: item.commit?.author?.name ?? "Unknown author",
      date: item.commit?.author?.date ?? "",
      url: item.html_url,
    })),
    warnings,
    endpointErrors,
    endpointStatus,
    endpointDetails,
  };
}
