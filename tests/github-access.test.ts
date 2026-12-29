import { test } from "node:test";
import assert from "node:assert/strict";
import { hasInstalledRepositoryAccess } from "../lib/github/access";

const originalFetch = globalThis.fetch;

test("repository authorization checks installation repository membership, including later pages", async () => {
  const calls: string[] = [];
  globalThis.fetch = async (input) => {
    const url = String(input);
    calls.push(url);
    // Compare the real query param: the substring "page=1" also occurs inside "per_page=100".
    const page = new URL(url).searchParams.get("page");
    if (url.includes("/user/installations?")) {
      return Response.json({ total_count: 1, installations: [{ id: 42 }] });
    }
    if (url.includes("/user/installations/42/repositories?") && page === "1") {
      return Response.json({ total_count: 101, repositories: Array.from({ length: 100 }, (_, i) => ({ full_name: `owner/repo-${i}` })) });
    }
    if (url.includes("/user/installations/42/repositories?") && page === "2") {
      return Response.json({ total_count: 101, repositories: [{ full_name: "Owner/Private-Project" }] });
    }
    throw new Error(`Unexpected GitHub endpoint ${url}`);
  };
  try {
    assert.equal(await hasInstalledRepositoryAccess("token", "owner/private-project"), true);
    assert.equal(calls.length, 3);
    assert.ok(calls[2].includes("page=2"));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("public/readable repositories outside all listed app installations are denied", async () => {
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes("/user/installations?")) return Response.json({ total_count: 1, installations: [{ id: 7 }] });
    if (url.includes("/user/installations/7/repositories?")) return Response.json({ total_count: 1, repositories: [{ full_name: "someone/other-repo" }] });
    throw new Error(`Unexpected GitHub endpoint ${url}`);
  };
  try {
    assert.equal(await hasInstalledRepositoryAccess("token", "public/repo"), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("repository listing fetches every repository page", async () => {
  const { listInstalledRepositories } = await import("../lib/github/access");
  const calls: string[] = [];
  globalThis.fetch = async (input) => {
    const url = new URL(String(input));
    calls.push(`${url.pathname}${url.search}`);
    const page = url.searchParams.get("page");
    if (url.pathname === "/user/installations") {
      return Response.json({ total_count: 1, installations: [{ id: 11 }] });
    }
    if (url.pathname === "/user/installations/11/repositories" && page === "1") {
      return Response.json({ total_count: 101, repositories: Array.from({ length: 100 }, (_, i) => ({
        full_name: `owner/repo-${i}`, private: true, default_branch: "main", description: null, language: "TypeScript",
      })) });
    }
    if (url.pathname === "/user/installations/11/repositories" && page === "2") {
      return Response.json({ total_count: 101, repositories: [{
        full_name: "owner/repo-second-page", private: false, default_branch: "trunk", description: "Second page", language: "JavaScript",
      }] });
    }
    throw new Error(`Unexpected GitHub endpoint ${url.pathname}${url.search}`);
  };
  try {
    const result = await listInstalledRepositories("token");
    assert.equal(result.installationCount, 1);
    assert.equal(result.repositories.length, 101);
    assert.ok(result.repositories.some((repo) => repo.full_name === "owner/repo-second-page"));
    assert.ok(calls.some((call) => call.includes("/repositories?per_page=100&page=2")));
  } finally { globalThis.fetch = originalFetch; }
});

test("repository listing paginates through GitHub App installations", async () => {
  const { listInstalledRepositories } = await import("../lib/github/access");
  let secondPage = false;
  globalThis.fetch = async (input) => {
    const url = new URL(String(input));
    if (url.pathname === "/user/installations" && url.searchParams.get("page") === "1") {
      return Response.json({ total_count: 101, installations: Array.from({ length: 100 }, (_, i) => ({ id: i + 1 })) });
    }
    if (url.pathname === "/user/installations" && url.searchParams.get("page") === "2") {
      secondPage = true;
      return Response.json({ total_count: 101, installations: [{ id: 101 }] });
    }
    if (url.pathname.startsWith("/user/installations/") && url.pathname.endsWith("/repositories")) {
      return Response.json({ total_count: 0, repositories: [] });
    }
    throw new Error(`Unexpected GitHub endpoint ${url.pathname}${url.search}`);
  };
  try {
    const result = await listInstalledRepositories("token");
    assert.equal(result.installationCount, 101);
    assert.deepEqual(result.repositories, []);
    assert.equal(secondPage, true);
  } finally { globalThis.fetch = originalFetch; }
});

test("repository listing returns an empty list when no App installation exists", async () => {
  const { listInstalledRepositories } = await import("../lib/github/access");
  globalThis.fetch = async () => Response.json({ total_count: 0, installations: [] });
  try {
    assert.deepEqual(await listInstalledRepositories("token"), { installationCount: 0, repositories: [] });
  } finally { globalThis.fetch = originalFetch; }
});
