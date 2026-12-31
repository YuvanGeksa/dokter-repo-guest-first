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

type EndpointResult = { value: unknown; headers: Headers | null; error: string | null };
type PulseItem = { number: number; title: string; html_url: string; updated_at?: string; head?: { ref?: string }; pull_request?: unknown };
type CommitItem = { sha: string; html_url: string; commit?: { message?: string; author?: { name?: string; date?: string } | null } };

/** Assemble partial repository data without translating any failed endpoint into an empty success. */
export function assembleRepositoryPulse(input: { pulls: EndpointResult; issues: EndpointResult; commits: EndpointResult }) {
  const warnings: string[] = [];
  const endpointErrors = {
    pulls: input.pulls.error,
    issues: input.issues.error,
    commits: input.commits.error,
  };
  if (input.pulls.error) warnings.push(`Pull requests: ${input.pulls.error}`);
  if (input.issues.error) warnings.push(`Issues: ${input.issues.error}`);
  if (input.commits.error) warnings.push(`Commits: ${input.commits.error}`);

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
    endpointStatus: {
      pulls: input.pulls.error ? "error" : "ok",
      issues: input.issues.error ? "error" : "ok",
      commits: input.commits.error ? "error" : "ok",
    },
  };
}
