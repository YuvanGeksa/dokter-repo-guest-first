export type GitHubRepository = { id: number; name: string; fullName: string; private: boolean; defaultBranch: string; updatedAt: string };
export type RepositoryFile = { path: string; type: "file" | "dir"; size?: number; sha?: string };
export type ProposedFileChange = { path: string; operation: "create" | "update" | "delete"; before?: string; after?: string };
export type ApprovedChangeSet = { repositoryId: number; baseBranch: string; workingBranch: string; changes: ProposedFileChange[]; approvedAt: string };

/** Minimal, reusable shapes for GitHub REST API responses used by the server. */
export type GitHubBranch = {
  name: string;
  commit: { sha: string; url?: string };
  protected?: boolean;
};
export type GitHubBranchList = GitHubBranch[];

export type GitHubTreeEntry = {
  path: string;
  mode: string;
  type: "blob" | "tree" | "commit" | string;
  sha: string;
  size?: number;
  url?: string;
};
export type GitHubTree = {
  sha: string;
  url?: string;
  truncated: boolean;
  tree: GitHubTreeEntry[];
};

/** Git Database commit response (GET/POST /git/commits). */
export type GitHubCommit = {
  sha: string;
  url?: string;
  html_url?: string;
  message?: string;
  tree: { sha: string; url?: string };
  parents?: Array<{ sha: string; url?: string; html_url?: string }>;
  author?: { name?: string; email?: string; date?: string } | null;
  committer?: { name?: string; email?: string; date?: string } | null;
};
export type GitHubGitCommit = GitHubCommit;
export type GitHubCommitCreationResponse = GitHubCommit;
export type GitHubCreatedCommit = GitHubCommitCreationResponse;

/** Git Trees API response returned by POST /git/trees. */
export type GitHubTreeCreationResponse = {
  sha: string;
  url?: string;
  tree?: GitHubTreeEntry[];
};
export type GitHubCreatedTree = GitHubTreeCreationResponse;

/** Git Blobs API response returned by GET /git/blobs/{sha}. */
export type GitHubBlob = {
  sha: string;
  size: number;
  url?: string;
  encoding: string;
  content: string;
};

/** Pull request response returned by POST /pulls. */
export type GitHubPullRequestCreationResponse = {
  id: number;
  number: number;
  html_url: string;
  url?: string;
  state: "open" | "closed";
  title: string;
  head?: { ref: string; sha: string };
  base?: { ref: string; sha: string };
};
export type GitHubPullRequest = GitHubPullRequestCreationResponse;

/** Commit list response returned by GET /commits. */
export type GitHubCommitHistoryItem = {
  sha: string;
  html_url?: string;
  commit: {
    message: string;
    author?: { name?: string; email?: string; date?: string } | null;
  };
};

export type GitHubCommitActivityWeek = { week: number; total: number };
