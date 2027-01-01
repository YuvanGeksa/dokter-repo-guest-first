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

test("GitHub Issues 403 preserves the exact issues=read permission diagnostic", async () => {
  await expectForbidden(
    "/repos/owner/repo/issues?state=open&per_page=100",
    {},
    "issues=read",
    { "x-accepted-github-permissions": "issues=read" },
  );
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


test("GitHub detailed 422 errors preserve endpoint, field errors, documentation URL and request ID with token redaction", async () => {
  const secret = "ghp_very_sensitive_test_token_12345678901234567890";
  globalThis.fetch = async () => Response.json({
    message: `Validation Failed for ${secret}`,
    errors: [{ resource: "Search", field: "q", code: "invalid", message: `bad qualifier ${secret}` }],
    documentation_url: "https://docs.github.com/rest/search/search#search-issues-and-pull-requests",
  }, { status: 422, headers: { "x-github-request-id": "ABCD:1234:5678" } });
  try {
    await assert.rejects(
      () => gh(secret, "/search/issues?q=repo%3Aowner%2Frepo+is%3Aissue"),
      (error: unknown) => error instanceof Error &&
        error.message.includes("GET /search/issues") &&
        error.message.includes("HTTP 422") &&
        error.message.includes("field=q") &&
        error.message.includes("https://docs.github.com/rest/search/search") &&
        error.message.includes("ABCD:1234:5678") &&
        !error.message.includes(secret),
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("GitHub list responses expose Link pagination metadata without exposing auth headers", async () => {
  const { ghWithMeta } = await import("../lib/github/client");
  globalThis.fetch = async (_input, init) => {
    const headers = new Headers(init?.headers);
    assert.equal(headers.get("authorization"), "Bearer test-github-token-meta");
    return Response.json([{ number: 1 }], {
      headers: { link: '<https://api.github.com/repos/owner/repo/issues?page=2>; rel="next", <https://api.github.com/repos/owner/repo/issues?page=5>; rel="last"' },
    });
  };
  try {
    const response = await ghWithMeta("test-github-token-meta", "/repos/owner/repo/issues?state=open&per_page=100");
    assert.deepEqual(response.data, [{ number: 1 }]);
    assert.match(response.headers.get("link") ?? "", /rel="next"/);
    assert.equal(response.status, 200);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("GitHub 401 keeps the upstream authentication status and never includes the token", async () => {
  const secret = "ghu_expired_test_token_12345678901234567890";
  globalThis.fetch = async () => Response.json({ message: `Bad credentials ${secret}` }, { status: 401 });
  try {
    await assert.rejects(
      () => gh(secret, "/user"),
      (error: unknown) => error instanceof Error &&
        "status" in error && error.status === 401 &&
        /HTTP 401/.test(error.message) && /Reconnect GitHub/.test(error.message) &&
        !error.message.includes(secret),
    );
  } finally { globalThis.fetch = originalFetch; }
});

test("GitHub 404 is preserved as a missing or inaccessible resource, not an empty list", async () => {
  globalThis.fetch = async () => Response.json({ message: "Not Found" }, { status: 404 });
  try {
    await assert.rejects(
      () => gh("token", "/repos/owner/repo/issues"),
      (error: unknown) => error instanceof Error && "status" in error && error.status === 404 && /HTTP 404/.test(error.message),
    );
  } finally { globalThis.fetch = originalFetch; }
});

test("GitHub secondary rate limits preserve HTTP 429 and retry-after details", async () => {
  globalThis.fetch = async () => Response.json({ message: "You have exceeded a secondary rate limit." }, {
    status: 403,
    headers: { "retry-after": "30" },
  });
  try {
    await assert.rejects(
      () => gh("token", "/repos/owner/repo/issues"),
      (error: unknown) => error instanceof Error && "status" in error && error.status === 429 && /rate limit reached/i.test(error.message),
    );
  } finally { globalThis.fetch = originalFetch; }
});

test("GitHub network timeouts are reported distinctly from permission failures", async () => {
  globalThis.fetch = async () => { const error = new Error("aborted"); error.name = "TimeoutError"; throw error; };
  try {
    await assert.rejects(
      () => gh("token", "/repos/owner/repo/issues"),
      (error: unknown) => error instanceof Error && "status" in error && error.status === 504 && /timed out after 20 seconds/i.test(error.message),
    );
  } finally { globalThis.fetch = originalFetch; }
});

test("GitHub successful responses with invalid JSON are rejected", async () => {
  globalThis.fetch = async () => new Response("{not-json", { status: 200 });
  try {
    await assert.rejects(
      () => gh("token", "/repos/owner/repo/issues"),
      /GitHub returned invalid JSON for GET \/repos\/owner\/repo\/issues/,
    );
  } finally { globalThis.fetch = originalFetch; }
});

test("GitHub requests preserve caller-provided Headers while enforcing auth and API headers", async () => {
  globalThis.fetch = async (_input, init) => {
    const headers = new Headers(init?.headers);
    assert.equal(headers.get("authorization"), "Bearer token");
    assert.equal(headers.get("x-test-header"), "preserved");
    assert.equal(headers.get("x-github-api-version"), "2022-11-28");
    return Response.json({ ok: true });
  };
  try {
    assert.deepEqual(await gh("token", "/user", { headers: new Headers({ "x-test-header": "preserved" }) }), { ok: true });
  } finally { globalThis.fetch = originalFetch; }
});
