import { test } from "node:test";
import assert from "node:assert/strict";
import { getAgentExecutionLimits, runAgent } from "../lib/agent/run";
import type { AIProviderAdapter } from "../lib/ai/providers/types";
import { ProviderError } from "../lib/ai/providers/http";


test("agent execution budgets have safe configurable bounds", () => {
  assert.deepEqual(getAgentExecutionLimits({}), { maxTurns: 16, maxToolCalls: 24, timeoutMs: 200_000 });
  assert.deepEqual(getAgentExecutionLimits({
    DOKTER_AGENT_MAX_TURNS: "99",
    DOKTER_AGENT_MAX_TOOL_CALLS: "3",
    DOKTER_AGENT_TIMEOUT_MS: "10000",
  }), { maxTurns: 24, maxToolCalls: 8, timeoutMs: 30_000 });
  assert.deepEqual(getAgentExecutionLimits({
    DOKTER_AGENT_MAX_TURNS: "not-a-number",
    DOKTER_AGENT_MAX_TOOL_CALLS: "32",
    DOKTER_AGENT_TIMEOUT_MS: "180000",
  }), { maxTurns: 16, maxToolCalls: 32, timeoutMs: 180_000 });
});

test("agent runs tools, blocks secret files and redacts values", async () => {
  const oldFetch = globalThis.fetch;
  const secretSource = 'const apiKey = "abcdefgh12345678";';
  globalThis.fetch = async (url) => String(url).includes("/trees/")
    ? Response.json({ truncated: false, tree: [
      { path: ".env", type: "blob", sha: "e", size: 20, mode: "100644" },
      { path: "a.ts", type: "blob", sha: "a", size: Buffer.byteLength(secretSource), mode: "100644" },
    ] })
    : Response.json({ size: Buffer.byteLength(secretSource), encoding: "base64", content: Buffer.from(secretSource).toString("base64") });
  let turn = 0;
  let results: string[] = [];
  const adapter: AIProviderAdapter = {
    listModels: async () => [],
    generate: async (req) => {
      if (turn++ === 0) return { content: "", replay: {}, toolCalls: [".env", "a.ts"].map((path) => ({ id: path, name: "read_file", arguments: { path } })) };
      results = req.messages.filter((m) => m.role === "tool").map((m) => m.content);
      return { content: "done", replay: {}, toolCalls: [] };
    },
  };
  const answer = await runAgent({ adapter, model: "m", key: "k", ctx: { token: "t", repo: "o/r", branch: "main", sha: "s" }, instruction: "x", onStep: () => {} });
  assert.equal(answer, "done");
  assert.match(results[0], /^Blocked/);
  assert.match(results[1], /REDACTED/);
  assert.doesNotMatch(results.join(), /abcdefgh12345678/);
  globalThis.fetch = oldFetch;
});


test("agent enforces an eight-tool-call budget across the whole run", async () => {
  const oldFetch = globalThis.fetch;
  let turn = 0;
  let activeToolSteps = 0;
  let toolResults: string[] = [];
  let finalRequestHadNoTools = false;
  let fetchCalls = 0;
  globalThis.fetch = async () => { fetchCalls++; return Response.json([]); };
  const adapter: AIProviderAdapter = {
    listModels: async () => [],
    generate: async (req) => {
      if (turn++ === 0) return { content: "", replay: { role: "model", parts: Array.from({ length: 12 }, (_, i) => ({ functionCall: { id: `call-${i}`, name: "get_commit_history", args: { path: `path-${i}` } }, thoughtSignature: `signature-${i}` })) }, toolCalls: Array.from({ length: 12 }, (_, i) => ({ id: `call-${i}`, name: "get_commit_history", arguments: { path: `path-${i}` } })) };
      finalRequestHadNoTools = req.tools === undefined;
      toolResults = req.messages.filter((message) => message.role === "tool").map((message) => message.content);
      assert.ok(req.messages.some((message) => message.role === "assistant" && message.replay));
      return { content: "finished", replay: {}, toolCalls: [] };
    },
  };
  try {
    const answer = await runAgent({ adapter, model: "m", key: "k", ctx: { token: "t", repo: "o/r", branch: "main", sha: "s" }, instruction: "inspect", limits: { maxTurns: 8, maxToolCalls: 8 }, onStep: (text, state) => { if (state === "active" && text.startsWith("get_commit_history:")) activeToolSteps++; } });
    assert.equal(answer, "finished");
    assert.equal(activeToolSteps, 8);
    assert.equal(fetchCalls, 8);
    assert.equal(toolResults.length, 12);
    assert.equal(toolResults.filter((result) => result.includes("tool budget was reached")).length, 4);
    assert.equal(finalRequestHadNoTools, true);
  } finally {
    globalThis.fetch = oldFetch;
  }
});

test("all requested repository-overview prompts trigger a read-only inspection pass", async () => {
  const { needsRepositoryOverviewInspection } = await import("../lib/agent/run");
  const prompts = [
    "Jelaskan struktur repository ini.",
    "Explain the repository architecture.",
    "Jelaskan fungsi setiap folder utama.",
    "Periksa bagaimana authentication bekerja.",
    "Temukan file yang mengatur AI Agent.",
  ];
  for (const prompt of prompts) assert.equal(needsRepositoryOverviewInspection(prompt), true, prompt);
});

test("repository-overview requests inspect the branch, history, file tree, search and source files before answering", async () => {
  const oldFetch = globalThis.fetch;
  const files = [
    { path: "README.md", type: "blob", sha: "readme", size: 70 },
    { path: "package.json", type: "blob", sha: "package", size: 40 },
    { path: "lib/agent/run.ts", type: "blob", sha: "agent", size: 80 },
    { path: "app/page.tsx", type: "blob", sha: "page", size: 50 },
  ];
  const content: Record<string, string> = {
    readme: "# Dokter Repo\nRepository architecture and main folders.\n",
    package: '{"name":"dokter-repo","scripts":{"build":"next build"}}',
    agent: "export async function runAgent() { return 'repository agent'; }\n",
    page: "export default function HomePage() { return null; }\n",
  };
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes("/git/trees/")) return Response.json({ truncated: false, tree: files.map((file) => ({ ...file, mode: "100644" })) });
    if (url.includes("/commits?")) return Response.json([]);
    const sha = url.split("/git/blobs/")[1];
    if (sha && content[sha]) return Response.json({ size: content[sha].length, content: Buffer.from(content[sha]).toString("base64") });
    return Response.json({ message: "not found" }, { status: 404 });
  };
  let inspected = "";
  const adapter: AIProviderAdapter = {
    listModels: async () => [],
    generate: async (request) => {
      inspected = request.messages[0]?.content ?? "";
      return { content: "Repository inspected successfully.", replay: { role: "model", parts: [{ text: "Repository inspected successfully." }] }, toolCalls: [] };
    },
  };
  try {
    const answer = await runAgent({
      adapter, model: "test-model", key: "test-key",
      ctx: { token: "test-token", repo: "owner/repo", branch: "main", sha: "a".repeat(40) },
      instruction: "Temukan file yang mengatur AI Agent.", onStep: () => {},
    });
    assert.equal(answer, "Repository inspected successfully.");
    for (const expected of ["Tool: get_branch", "Tool: get_commit_history", "Tool: list_repository_files", "Tool: search_repository", "Tool: read_file", "README.md", "package.json", "lib/agent/run.ts"]) {
      assert.ok(inspected.includes(expected), `inspection should include ${expected}`);
    }
  } finally {
    globalThis.fetch = oldFetch;
  }
});

test("agent completes multiple sequential tool-call cycles before returning a final answer", async () => {
  const oldFetch = globalThis.fetch;
  globalThis.fetch = async () => Response.json([]);
  let turn = 0;
  let replayedRoles: string[] = [];
  const adapter: AIProviderAdapter = {
    listModels: async () => [],
    generate: async (request) => {
      if (turn === 0) {
        turn++;
        return { content: "", replay: { role: "model", parts: [{ functionCall: { id: "branch-call", name: "get_branch", args: {} } }] }, toolCalls: [{ id: "branch-call", name: "get_branch", arguments: {} }] };
      }
      if (turn === 1) {
        turn++;
        return { content: "", replay: { role: "model", parts: [{ functionCall: { id: "history-call", name: "get_commit_history", args: {} } }] }, toolCalls: [{ id: "history-call", name: "get_commit_history", arguments: {} }] };
      }
      replayedRoles = request.messages.map((message) => message.role);
      return { content: "Inspected branch and commit history.", replay: { role: "model", parts: [{ text: "Inspected branch and commit history." }] }, toolCalls: [] };
    },
  };
  try {
    const answer = await runAgent({ adapter, model: "test-model", key: "test-key", ctx: { token: "t", repo: "o/r", branch: "main", sha: "s" }, instruction: "Inspect these two things", onStep: () => {} });
    assert.equal(answer, "Inspected branch and commit history.");
    assert.deepEqual(replayedRoles, ["user", "assistant", "tool", "assistant", "tool"]);
  } finally {
    globalThis.fetch = oldFetch;
  }
});

test("agent returns tool execution errors to the model and still accepts its final answer", async () => {
  const oldFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error("network down"); };
  let turn = 0;
  let toolResult = "";
  const adapter: AIProviderAdapter = {
    listModels: async () => [],
    generate: async (request) => {
      if (turn++ === 0) return { content: "", replay: { role: "model", parts: [{ functionCall: { id: "files", name: "list_repository_files", args: {} } }] }, toolCalls: [{ id: "files", name: "list_repository_files", arguments: {} }] };
      toolResult = request.messages.find((message) => message.role === "tool")?.content ?? "";
      return { content: "GitHub could not be reached, so I cannot inspect the tree.", replay: { role: "model", parts: [{ text: "GitHub could not be reached, so I cannot inspect the tree." }] }, toolCalls: [] };
    },
  };
  try {
    const answer = await runAgent({ adapter, model: "test-model", key: "test-key", ctx: { token: "t", repo: "o/r", branch: "main", sha: "s" }, instruction: "List files", onStep: () => {} });
    assert.match(toolResult, /Error:/);
    assert.match(answer, /cannot inspect the tree/);
  } finally {
    globalThis.fetch = oldFetch;
  }
});

test("bug-investigation prompts trigger the dedicated preflight, not just overview prompts", async () => {
  const { needsBugInvestigationInspection, needsRepositoryOverviewInspection } = await import("../lib/agent/run");
  const prompts = [
    "Temukan error di project ini",
    "Find bugs in this repository",
    "Cari bug",
    "Audit source code",
    "Check TypeScript errors",
    "Find broken imports",
    "Investigate application failures",
    "Review this repository for logical problems",
  ];
  for (const prompt of prompts) assert.equal(needsBugInvestigationInspection(prompt), true, prompt);
  assert.equal(needsBugInvestigationInspection("Explain the repository architecture"), false);
  assert.equal(needsRepositoryOverviewInspection("Explain the repository architecture"), true);
});

test("bug-investigation preflight inspects manifests, framework config, CI and source paths progressively", async () => {
  const oldFetch = globalThis.fetch;
  const paths = [
    "package.json", "tsconfig.json", "next.config.ts", "eslint.config.mjs", ".env.example",
    ".github/workflows/build.yml", "middleware.ts", "app/layout.tsx", "app/page.tsx",
    "app/api/agent/route.ts", "app/api/github/route.ts", "lib/agent/run.ts", "lib/github/client.ts",
    "components/agent-workspace-panels.tsx", "tests/agent.test.ts", "tests/repository-activity.test.ts",
    ...Array.from({ length: 30 }, (_, index) => `src/modules/module-${index}.ts`),
  ];
  const files = paths.map((path, index) => ({ path, type: "blob", sha: `sha-${index}`, size: 50, mode: "100644" }));
  const blobs = new Map(files.map((file) => [file.sha, file.path === "lib/github/client.ts"
    ? "const endpoint = process.env.GITHUB_API_URL;\n// TODO: validate the runtime endpoint\nexport const value = endpoint;\n"
    : `${file.path} source line 1\nexport const value = 1;\n`]));
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes("/git/trees/")) return Response.json({ truncated: false, tree: files });
    const sha = url.split("/git/blobs/")[1];
    const content = sha ? blobs.get(sha) : undefined;
    if (content) return Response.json({ size: content.length, encoding: "base64", content: Buffer.from(content).toString("base64") });
    return Response.json({ message: "not found" }, { status: 404 });
  };
  let userContext = "";
  const adapter: AIProviderAdapter = {
    listModels: async () => [],
    generate: async (request) => {
      userContext = request.messages[0]?.content ?? "";
      return { content: "Partial bug review.", replay: {}, toolCalls: [] };
    },
  };
  try {
    const answer = await runAgent({
      adapter, model: "test", key: "key",
      ctx: { token: "token", repo: "owner/repo", branch: "main", sha: "a".repeat(40) },
      instruction: "Temukan error di project ini", onStep: () => {},
    });
    assert.equal(answer, "Partial bug review.");
    for (const path of ["package.json", "tsconfig.json", "next.config.ts", ".github/workflows/build.yml", "app/api/agent/route.ts", "lib/agent/run.ts"]) {
      assert.ok(userContext.includes(path), `preflight should include ${path}`);
    }
    assert.match(userContext, /targeted sample, not a full repository scan/i);
    assert.match(userContext, /Relevant candidates not read in preflight/);
    assert.match(userContext, /Targeted text-search signals within the inspected sample/);
    assert.match(userContext, /process\.env\.GITHUB_API_URL/);
    assert.ok(!userContext.includes("Tool: read_file (src/modules/module-29.ts)"), "preflight should not blindly read every source file");
  } finally {
    globalThis.fetch = oldFetch;
  }
});

test("duplicate read_file calls share one repository read and still receive one response each", async () => {
  const oldFetch = globalThis.fetch;
  let blobReads = 0;
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes("/git/trees/")) return Response.json({ truncated: false, tree: [{ path: "src/app.ts", type: "blob", sha: "app", size: 30, mode: "100644" }] });
    if (url.includes("/git/blobs/app")) {
      blobReads++;
      const source = "export const app = true;";
      return Response.json({ size: Buffer.byteLength(source), encoding: "base64", content: Buffer.from(source).toString("base64") });
    }
    return Response.json({ message: "not found" }, { status: 404 });
  };
  let turn = 0;
  let returned: string[] = [];
  const adapter: AIProviderAdapter = {
    listModels: async () => [],
    generate: async (request) => {
      if (turn++ === 0) return { content: "", replay: { role: "model", parts: [
        { functionCall: { id: "read-a", name: "read_file", args: { path: "src/app.ts" } }, thoughtSignature: "signature-a" },
        { functionCall: { id: "read-b", name: "read_file", args: { path: "src/app.ts" } }, thoughtSignature: "signature-b" },
      ] }, toolCalls: [
        { id: "read-a", name: "read_file", arguments: { path: "src/app.ts" } },
        { id: "read-b", name: "read_file", arguments: { path: "src/app.ts" } },
      ] };
      returned = request.messages.filter((message) => message.role === "tool").map((message) => message.content);
      return { content: "Read once and reused safely.", replay: {}, toolCalls: [] };
    },
  };
  try {
    const answer = await runAgent({ adapter, model: "test", key: "key", ctx: { token: "token", repo: "owner/repo", branch: "main", sha: "a".repeat(40) }, instruction: "Read this file", onStep: () => {} });
    assert.equal(answer, "Read once and reused safely.");
    assert.equal(blobReads, 1);
    assert.equal(returned.length, 2);
    assert.equal(returned[0], returned[1]);
  } finally {
    globalThis.fetch = oldFetch;
  }
});

test("provider failure during graceful finalization returns an actionable partial-evidence error", async () => {
  let turn = 0;
  const adapter: AIProviderAdapter = {
    listModels: async () => [],
    generate: async () => {
      if (turn++ === 0) return { content: "", replay: { role: "model", parts: [{ functionCall: { id: "one", name: "get_branch", args: {} } }] }, toolCalls: [{ id: "one", name: "get_branch", arguments: {} }] };
      throw new ProviderError("Provider request timed out", 504, true);
    },
  };
  await assert.rejects(
    runAgent({ adapter, model: "test", key: "key", ctx: { token: "t", repo: "o/r", branch: "main", sha: "s" }, instruction: "inspect", limits: { maxTurns: 6, maxToolCalls: 1 }, onStep: () => {} }),
    (error: unknown) => error instanceof ProviderError && error.status === 504 && /collected partial repository evidence/.test(error.message) && /narrower request/.test(error.message),
  );
});

test("agent reports empty model replies and retryable provider timeouts instead of silently stopping", async () => {
  const base = { model: "test-model", key: "test-key", ctx: { token: "t", repo: "o/r", branch: "main", sha: "s" }, instruction: "Explain this source", onStep: () => {} };
  const emptyAdapter: AIProviderAdapter = { listModels: async () => [], generate: async () => ({ content: "", replay: {}, toolCalls: [] }) };
  await assert.rejects(runAgent({ ...base, adapter: emptyAdapter }), /empty response/);
  const timeoutAdapter: AIProviderAdapter = { listModels: async () => [], generate: async () => { throw new ProviderError("The provider request timed out", 504, true); } };
  await assert.rejects(runAgent({ ...base, adapter: timeoutAdapter }), (error: unknown) => error instanceof ProviderError && error.status === 504 && error.retryable);
});

test("repeated duplicate tool cycles stop and request a final report without tools", async () => {
  let turn = 0;
  let finalTurnHadTools = true;
  let replayedToolResponses = 0;
  const adapter: AIProviderAdapter = {
    listModels: async () => [],
    generate: async (request) => {
      turn++;
      if (turn <= 3) {
        return {
          content: "",
          replay: { role: "model", parts: [{ functionCall: { id: `branch-${turn}`, name: "get_branch", args: {} }, thoughtSignature: `sig-${turn}` }] },
          toolCalls: [{ id: `branch-${turn}`, name: "get_branch", arguments: {} }],
        };
      }
      finalTurnHadTools = request.tools !== undefined;
      replayedToolResponses = request.messages.filter((message) => message.role === "tool").length;
      return { content: "Stopped the repeated tool cycle and summarized the evidence.", replay: {}, toolCalls: [] };
    },
  };
  const answer = await runAgent({
    adapter, model: "test", key: "key",
    ctx: { token: "token", repo: "owner/repo", branch: "main", sha: "abc" },
    instruction: "Inspect the branch", onStep: () => {},
    limits: { maxTurns: 8, maxToolCalls: 8 },
  });
  assert.match(answer, /summarized the evidence/);
  assert.equal(turn, 4);
  assert.equal(finalTurnHadTools, false);
  assert.equal(replayedToolResponses, 3);
});



test("GitHub authentication and rate-limit failures stop the agent instead of being hidden as ordinary tool output", async () => {
  const originalFetch = globalThis.fetch;
  const adapter: AIProviderAdapter = {
    listModels: async () => [],
    generate: async () => ({
      content: "",
      replay: { role: "model", parts: [{ functionCall: { id: "list-files", name: "list_repository_files", args: {} } }] },
      toolCalls: [{ id: "list-files", name: "list_repository_files", arguments: {} }],
    }),
  };
  try {
    for (const status of [401, 429]) {
      globalThis.fetch = async () => Response.json({ message: status === 401 ? "Bad credentials" : "API rate limit exceeded" }, { status });
      await assert.rejects(
        runAgent({
          adapter, model: "test", key: "key",
          ctx: { token: "token", repo: "owner/repo", branch: "main", sha: "a".repeat(40) },
          instruction: "List repository files", onStep: () => {},
        }),
        (error: unknown) => error instanceof ProviderError && error.status === status,
      );
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("search tool propagates GitHub authentication and rate-limit failures", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes("/git/trees/")) return Response.json({ truncated: false, tree: [
      { path: "src/app.ts", type: "blob", mode: "100644", sha: "a".repeat(40), size: 20 },
    ] });
    return Response.json({ message: "Bad credentials" }, { status: 401 });
  };
  const adapter: AIProviderAdapter = {
    listModels: async () => [],
    generate: async () => ({
      content: "", replay: {},
      toolCalls: [{ id: "search", name: "search_repository", arguments: { query: "value" } }],
    }),
  };
  try {
    await assert.rejects(
      runAgent({
        adapter, model: "test", key: "key",
        ctx: { token: "expired-token", repo: "owner/repo", branch: "main", sha: "a".repeat(40) },
        instruction: "Search repository source", onStep: () => {},
      }),
      (error: unknown) => error instanceof ProviderError && error.status === 401,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

