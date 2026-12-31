import { test } from "node:test";
import assert from "node:assert/strict";
import { gh } from "../lib/github/client";

const originalFetch = globalThis.fetch;

async function expectForbidden(path: string, init: RequestInit, expected: string, headers?: Record<string, string>) {
  globalThis.fetch = async () => new Response(null, { status: 403, headers });
  try {
    await assert.rejects(() => gh("token", path, init), (error: unknown) =>
      error instanceof Error && error.message.includes(expected));
  } finally { globalThis.fetch = originalFetch; }
}

test("installation repository permission errors identify Metadata read access", async () => {
  await expectForbidden("/user/installations/123/repositories?per_page=100&page=1", {}, "Metadata: Read-only");
});

test("repository read permission errors identify Contents read access", async () => {
  await expectForbidden("/repos/owner/repo/branches", {}, "Contents: Read access");
});

test("pull request write permission errors identify Pull requests write access", async () => {
  await expectForbidden("/repos/owner/repo/pulls", { method: "POST", body: "{}" }, "Pull requests: Read and write");
});


test("GitHub reports the exact accepted permission set when its API returns the diagnostic header", async () => {
  await expectForbidden(
    "/repos/owner/repo/git/trees/main?recursive=1",
    {},
    "contents=read",
    { "x-accepted-github-permissions": "contents=read" },
  );
});

test("issue read errors identify the separate Issues permission", async () => {
  await expectForbidden("/repos/owner/repo/issues?state=open", {}, "Issues: Read-only");
});

test("pull request read errors identify the separate Pull requests permission", async () => {
  await expectForbidden("/repos/owner/repo/pulls?state=open", {}, "Pull requests: Read-only");
});


test("GitHub 422 validation errors identify the failing endpoint without exposing credentials", async () => {
  const secret = "ghp_test_secret_that_must_not_be_logged";
  globalThis.fetch = async () => Response.json({ message: "Validation Failed" }, { status: 422 });
  try {
    await assert.rejects(
      () => gh(secret, "/repos/owner/repo/commits?sha=feature%2Fone&per_page=5"),
      (error: unknown) => error instanceof Error
        && error.message.includes("GET /repos/owner/repo/commits")
        && error.message.includes("Validation Failed")
        && !error.message.includes(secret),
    );
  } finally { globalThis.fetch = originalFetch; }
});
