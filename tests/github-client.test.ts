import { test } from "node:test";
import assert from "node:assert/strict";
import { gh } from "../lib/github/client";

const originalFetch = globalThis.fetch;

async function expectForbidden(path: string, init: RequestInit, expected: string) {
  globalThis.fetch = async () => new Response(null, { status: 403 });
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
