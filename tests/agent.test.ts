import { test } from "node:test";
import assert from "node:assert/strict";
import { runAgent } from "../lib/agent/run";
import type { AIProviderAdapter } from "../lib/ai/providers/types";
import { ProviderError } from "../lib/ai/providers/http";

test("agent runs tools, blocks secret files and redacts values", async () => {
  globalThis.fetch = async (url) => Response.json(String(url).includes("/trees/")
    ? { tree: [{ path: ".env", type: "blob", sha: "e" }, { path: "a.ts", type: "blob", sha: "a" }] }
    : { content: Buffer.from('const apiKey = "abcdefgh12345678";').toString("base64") });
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
});


test("agent enforces an eight-tool-call budget across the whole run", async () => {
  let turn = 0;
  let activeSteps = 0;
  let toolResults: string[] = [];
  const adapter: AIProviderAdapter = {
    listModels: async () => [],
    generate: async (req) => {
      if (turn++ === 0) return { content: "", replay: {}, toolCalls: Array.from({ length: 12 }, (_, i) => ({ id: `call-${i}`, name: "get_branch", arguments: {} })) };
      toolResults = req.messages.filter((message) => message.role === "tool").map((message) => message.content);
      return { content: "finished", replay: {}, toolCalls: [] };
    },
  };
  const answer = await runAgent({ adapter, model: "m", key: "k", ctx: { token: "t", repo: "o/r", branch: "main", sha: "s" }, instruction: "inspect", onStep: (_text, state) => { if (state === "active") activeSteps++; } });
  assert.equal(answer, "finished");
  assert.equal(activeSteps, 8);
  assert.equal(toolResults.length, 12);
  assert.equal(toolResults.filter((result) => result.includes("tool budget was reached")).length, 4);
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
    if (url.includes("/git/trees/")) return Response.json({ tree: files });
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

test("agent reports empty model replies and retryable provider timeouts instead of silently stopping", async () => {
  const base = { model: "test-model", key: "test-key", ctx: { token: "t", repo: "o/r", branch: "main", sha: "s" }, instruction: "Explain this source", onStep: () => {} };
  const emptyAdapter: AIProviderAdapter = { listModels: async () => [], generate: async () => ({ content: "", replay: {}, toolCalls: [] }) };
  await assert.rejects(runAgent({ ...base, adapter: emptyAdapter }), /empty response/);
  const timeoutAdapter: AIProviderAdapter = { listModels: async () => [], generate: async () => { throw new ProviderError("The provider request timed out", 504, true); } };
  await assert.rejects(runAgent({ ...base, adapter: timeoutAdapter }), (error: unknown) => error instanceof ProviderError && error.status === 504 && error.retryable);
});
