import { test } from "node:test";
import assert from "node:assert/strict";
import {
  assembleRepositoryPulse,
  exactCountFromFirstPage,
  hasNextPage,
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
    issues: { value: null, headers: null, error: "GitHub denied GET /repos/owner/repo/issues (HTTP 403). Required GitHub App permissions: issues=read." },
    commits: endpoint([sampleCommit("def456")]),
  });
  assert.equal(pulse.pullCount, 1);
  assert.equal(pulse.issueCount, null);
  assert.deepEqual(pulse.pulls.map((item) => item.number), [1]);
  assert.equal(pulse.issues.length, 0);
  assert.equal(pulse.commits.length, 1);
  assert.match(pulse.warnings.join(" "), /Issues:.*issues=read/);
  assert.equal(pulse.endpointStatus.issues, "error");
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
