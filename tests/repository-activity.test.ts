import { test } from "node:test";
import assert from "node:assert/strict";
import { snapshotAccountRepositories } from "../lib/github/repository-activity";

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
