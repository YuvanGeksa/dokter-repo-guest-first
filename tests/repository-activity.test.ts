import { test } from "node:test";
import assert from "node:assert/strict";
import {
  assembleRepositoryPulse,
  createInFlightRequestDeduper,
  exactCountFromFirstPage,
  hasNextPage,
  repositoryActivityKey,
  snapshotAccountRepositories,
} from "../lib/github/repository-activity";

const headers = (link?: string) => new Headers(link ? { link } : {});
const endpoint = (value: unknown, link?: string) => ({ value, headers: headers(link), error: null });

function samplePull(number: number) {
  return { number, title: `PR ${number}`, html_url: `https://github.com/owner/repo/pull/${number}`, head: { ref: `feature-${number}` } };
}
function sampleIssue(number: number) {
  return { number, title: `Issue ${number}`, html_url: `https://github.com/owner/repo/issues/${number}` };
}
function sampleCommit(sha: string) {
  return { sha, html_url: `https://github.com/owner/repo/commit/${sha}`, commit: { message: "First line\nBody", author: { name: "Test author", date: "2026-12-31T00:00:00Z" } } };
}

test("activity identity changes for repository and branch switches", () => {
  assert.equal(repositoryActivityKey("owner/one", "main"), "owner/one\u0000main");
  assert.notEqual(repositoryActivityKey("owner/one", "main"), repositoryActivityKey("owner/two", "main"));
  assert.notEqual(repositoryActivityKey("owner/one", "main"), repositoryActivityKey("owner/one", "feature"));
  assert.equal(repositoryActivityKey("owner/one", ""), "");
});

test("identical in-flight activity requests are coalesced and removed after completion", async () => {
  const dedupe = createInFlightRequestDeduper<number>();
  let calls = 0;
  let finish: ((value: number) => void) | undefined;
  const request = () => {
    calls++;
    return new Promise<number>((resolve) => { finish = resolve; });
  };
  const first = dedupe("owner/repo\u0000main", request);
  const second = dedupe("owner/repo\u0000main", request);
  assert.equal(calls, 1);
  finish?.(42);
  assert.equal(await first, 42);
  assert.equal(await second, 42);
  assert.equal(await dedupe("owner/repo\u0000main", async () => { calls++; return 43; }), 43);
  assert.equal(calls, 2);
});

test("repository activity snapshot handles an undefined account and an empty list", () => {
  assert.equal(snapshotAccountRepositories(undefined), undefined);
  assert.deepEqual(snapshotAccountRepositories({ repos: [] }), []);
});

test("repository activity snapshot is captured independently from account state", () => {
  const account = { repos: [{ name: "one" }, { name: "two" }] };
  const snapshot = snapshotAccountRepositories(account);
  account.repos.splice(0, 1);
  assert.deepEqual(snapshot, [{ name: "one" }, { name: "two" }]);
});

test("Link pagination is parsed and exact counts are withheld when another page exists", () => {
  assert.equal(hasNextPage('<https://api.github.com/page=2>; rel="next", <https://api.github.com/page=5>; rel="last"'), true);
  assert.equal(hasNextPage('<https://api.github.com/page=1>; rel="prev", <https://api.github.com/page=5>; rel="last"'), false);
  assert.equal(exactCountFromFirstPage([1, 2, 3], null), 3);
  assert.equal(exactCountFromFirstPage([1, 2, 3], '<https://api.github.com/page=2>; rel="next"'), null);
});

test("successful repository endpoints return exact counts and preserve independent activity cards", () => {
  const pulse = assembleRepositoryPulse({
    pulls: endpoint([samplePull(1), samplePull(2)]),
    issues: endpoint([sampleIssue(3), { ...sampleIssue(4), pull_request: { url: "https://api.github.com/pulls/4" } }, sampleIssue(5)]),
    commits: endpoint([sampleCommit("abc123")]),
  });
  assert.equal(pulse.pullCount, 2);
  assert.equal(pulse.issueCount, 2);
  assert.deepEqual(pulse.pulls.map((item) => item.number), [1, 2]);
  assert.deepEqual(pulse.issues.map((item) => item.number), [3, 5]);
  assert.equal(pulse.commits[0].message, "First line");
  assert.deepEqual(pulse.warnings, []);
  assert.deepEqual(pulse.endpointStatus, { pulls: "ok", issues: "ok", commits: "ok" });
});

test("an Issues 403 does not erase successful Pull Requests and Commits or become an empty count", () => {
  const pulse = assembleRepositoryPulse({
    pulls: endpoint([samplePull(1)]),
    issues: { value: null, headers: null, error: "GitHub denied GET /repos/owner/repo/issues (HTTP 403). Required GitHub App permissions: issues=read.", status: 403 },
    commits: endpoint([sampleCommit("def456")]),
  });
  assert.equal(pulse.pullCount, 1);
  assert.equal(pulse.issueCount, null);
  assert.deepEqual(pulse.pulls.map((item) => item.number), [1]);
  assert.equal(pulse.issues.length, 0);
  assert.equal(pulse.commits.length, 1);
  assert.match(pulse.warnings.join(" "), /GitHub Issues permission is unavailable/);
  assert.equal(pulse.endpointStatus.issues, "permission_denied");
  assert.equal(pulse.endpointDetails.issues?.requiredPermission, "Issues: Read-only");
  assert.match(pulse.endpointDetails.issues?.message ?? "", /issues=read/);
});

test("a pull-request 422 does not erase successful issue and commit cards", () => {
  const pulse = assembleRepositoryPulse({
    pulls: { value: null, headers: null, error: "GitHub validation failed for GET /repos/owner/repo/pulls (HTTP 422): Validation Failed." },
    issues: endpoint([sampleIssue(7)]),
    commits: endpoint([sampleCommit("fedcba")]),
  });
  assert.equal(pulse.pullCount, null);
  assert.equal(pulse.issueCount, 1);
  assert.equal(pulse.pulls.length, 0);
  assert.equal(pulse.issues[0].number, 7);
  assert.equal(pulse.commits.length, 1);
  assert.equal(pulse.endpointStatus.pulls, "error");
});

test("a capped REST first page keeps visible cards but reports an unavailable exact count", () => {
  const next = '<https://api.github.com/repos/owner/repo/pulls?page=2>; rel="next", <https://api.github.com/repos/owner/repo/pulls?page=4>; rel="last"';
  const pulse = assembleRepositoryPulse({
    pulls: endpoint(Array.from({ length: 100 }, (_, index) => samplePull(index + 1)), next),
    issues: endpoint([sampleIssue(8)]),
    commits: endpoint([]),
  });
  assert.equal(pulse.pullCount, null);
  assert.equal(pulse.pulls.length, 5);
  assert.equal(pulse.issueCount, 1);
  assert.match(pulse.warnings.join(" "), /exact total is unavailable/);
});

test("a Pull Requests 403 does not erase successful Issues and Commits", () => {
  const pulse = assembleRepositoryPulse({
    pulls: { value: null, headers: null, error: "GitHub denied pull request GET access (HTTP 403).", status: 403 },
    issues: endpoint([sampleIssue(12)]),
    commits: endpoint([sampleCommit("pulls-ok")]),
  });
  assert.equal(pulse.pullCount, null);
  assert.equal(pulse.issueCount, 1);
  assert.equal(pulse.issues[0].number, 12);
  assert.equal(pulse.commits.length, 1);
  assert.equal(pulse.endpointStatus.pulls, "permission_denied");
  assert.equal(pulse.endpointDetails.pulls?.requiredPermission, "Pull requests: Read-only");
});

test("a Commits 403 does not erase successful Pull Requests and Issues", () => {
  const pulse = assembleRepositoryPulse({
    pulls: endpoint([samplePull(21)]),
    issues: endpoint([sampleIssue(22)]),
    commits: { value: null, headers: null, error: "GitHub denied repository GET access (HTTP 403).", status: 403 },
  });
  assert.equal(pulse.pullCount, 1);
  assert.equal(pulse.issueCount, 1);
  assert.equal(pulse.pulls[0].number, 21);
  assert.equal(pulse.issues[0].number, 22);
  assert.equal(pulse.commits.length, 0);
  assert.equal(pulse.endpointStatus.commits, "permission_denied");
  assert.equal(pulse.endpointDetails.commits?.requiredPermission, "Contents: Read-only");
});

test("all endpoint failures remain explicit and never become successful zero counts", () => {
  const pulse = assembleRepositoryPulse({
    pulls: { value: null, headers: null, error: "GitHub denied access", status: 403 },
    issues: { value: null, headers: null, error: "GitHub rate limit reached", status: 429 },
    commits: { value: null, headers: null, error: "GitHub is unreachable", status: 504 },
  });
  assert.equal(pulse.pullCount, null);
  assert.equal(pulse.issueCount, null);
  assert.deepEqual(pulse.endpointStatus, { pulls: "permission_denied", issues: "rate_limited", commits: "network_error" });
  assert.equal(pulse.endpointErrors.pulls, "GitHub denied access");
  assert.equal(pulse.endpointErrors.issues, "GitHub rate limit reached");
  assert.equal(pulse.endpointErrors.commits, "GitHub is unreachable");
  assert.equal(pulse.warnings.length, 3);
});

test("empty successful endpoints are distinguishable from failed endpoints", () => {
  const pulse = assembleRepositoryPulse({ pulls: endpoint([]), issues: endpoint([]), commits: endpoint([]) });
  assert.equal(pulse.pullCount, 0);
  assert.equal(pulse.issueCount, 0);
  assert.equal(pulse.endpointStatus.pulls, "ok");
  assert.equal(pulse.endpointStatus.issues, "ok");
  assert.equal(pulse.endpointStatus.commits, "ok");
  assert.deepEqual(pulse.warnings, []);
});

test("repository, rate-limit, network and generic GitHub failures get separate classifications", () => {
  const pulse = assembleRepositoryPulse({
    pulls: { value: null, headers: null, error: "GitHub resource was not found", status: 404 },
    issues: { value: null, headers: null, error: "GitHub rate limit reached", status: 429 },
    commits: { value: null, headers: null, error: "Unexpected GitHub response", status: 502 },
  });
  assert.deepEqual(pulse.endpointStatus, { pulls: "repository_unavailable", issues: "rate_limited", commits: "error" });
  assert.equal(pulse.endpointDetails.pulls?.requiredPermission, null);
  assert.equal(pulse.endpointDetails.issues?.requiredPermission, null);
  assert.equal(pulse.endpointDetails.commits?.requiredPermission, null);
});


test("malformed successful endpoint payloads are reported as invalid responses, not zero counts", () => {
  const pulse = assembleRepositoryPulse({
    pulls: endpoint([null]),
    issues: endpoint([sampleIssue(31)]),
    commits: endpoint([sampleCommit("good-commit")]),
  });
  assert.equal(pulse.pullCount, null);
  assert.equal(pulse.endpointStatus.pulls, "error");
  assert.equal(pulse.endpointDetails.pulls?.status, 502);
  assert.match(pulse.endpointDetails.pulls?.message ?? "", /invalid Pull Requests response/);
  assert.equal(pulse.issueCount, 1);
  assert.equal(pulse.commits.length, 1);
});

test("a GitHub 401 is distinguished from permission denial and empty repositories", () => {
  const pulse = assembleRepositoryPulse({
    pulls: { value: null, headers: null, error: "GitHub returned HTTP 401: authorization expired. Reconnect GitHub.", status: 401 },
    issues: endpoint([sampleIssue(32)]),
    commits: endpoint([sampleCommit("session-commit")]),
  });
  assert.equal(pulse.pullCount, null);
  assert.equal(pulse.endpointStatus.pulls, "authentication_required");
  assert.equal(pulse.endpointDetails.pulls?.requiredPermission, null);
  assert.equal(pulse.issueCount, 1);
  assert.equal(pulse.commits.length, 1);
});
