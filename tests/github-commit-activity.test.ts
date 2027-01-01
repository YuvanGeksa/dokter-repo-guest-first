import { test } from "node:test";
import assert from "node:assert/strict";
import { describeCommitActivityFailure, parseCommitActivity, pendingCommitActivityFailure } from "../lib/github/commit-activity";

test("commit activity parser keeps valid recent weeks and non-negative integer totals", () => {
  const parsed = parseCommitActivity([
    { week: 1_700_000_000, total: 3 },
    { week: 1_700_604_800, total: 0 },
  ]);
  assert.deepEqual(parsed, [
    { week: new Date(1_700_000_000 * 1000).toISOString(), total: 3 },
    { week: new Date(1_700_604_800 * 1000).toISOString(), total: 0 },
  ]);
});

test("pending and malformed commit activity never become successful empty data", () => {
  assert.equal(parseCommitActivity(null), null);
  assert.equal(parseCommitActivity({ message: "still computing" }), null);
  assert.equal(parseCommitActivity([{ week: 1_700_000_000, total: -1 }]), null);
  assert.equal(parseCommitActivity([{ week: "not-a-date", total: 2 }]), null);
  assert.equal(pendingCommitActivityFailure().status, 202);
});

test("commit activity permission failures retain HTTP status and useful diagnostics", () => {
  const failure = describeCommitActivityFailure(Object.assign(new Error("GitHub denied GET /repos/owner/repo/stats/commit_activity. Required permissions: contents=read."), { status: 403 }));
  assert.equal(failure.status, 403);
  assert.match(failure.message, /contents=read/);
});
