import { test } from "node:test";
import assert from "node:assert/strict";
import { gemini, toGeminiContents } from "../lib/ai/providers/gemini";
import { ProviderError } from "../lib/ai/providers/http";
import { pickDefault } from "../lib/ai/providers/registry";
import type { AgentMessage } from "../lib/ai/providers/types";

const originalFetch = globalThis.fetch;
test("Gemini discovery checks and exposes only Gemini 3.5 Flash-Lite", async () => {
  const requests: string[] = [];
  globalThis.fetch = async (input) => {
    const url = String(input);
    requests.push(url);
    assert.match(url, /\/models\/gemini-3\.5-flash-lite$/);
    return Response.json({
      name: "models/gemini-3.5-flash-lite",
      supportedGenerationMethods: ["generateContent"],
    });
  };
  try {
    const key = "test-gemini-single-model-registry-key-91";
    const models = await gemini.listModels(key);
    assert.deepEqual(models, ["gemini-3.5-flash-lite"]);
    assert.deepEqual(await gemini.listModels(key), models);
    assert.equal(requests.length, 1);
    assert.equal(requests.some((url) => url.includes("/models?")), false);
    assert.equal(requests.some((url) => url.includes(":generateContent")), false);
    assert.equal(pickDefault("gemini", models), "gemini-3.5-flash-lite");
    assert.equal(pickDefault("gemini", ["gemini-3.8-flash", "gemini-3.1-flash-lite"]), undefined);
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("manual Gemini validation checks only the explicitly selected allowlisted model", async () => {
  const requests: string[] = [];
  globalThis.fetch = async (input) => {
    const url = String(input);
    requests.push(url);
    return Response.json({ name: "models/gemini-3.5-flash-lite", supportedGenerationMethods: ["generateContent"] });
  };
  try {
    const { validateGeminiModel } = await import("../lib/ai/providers/gemini");
    const key = "test-gemini-manual-validation-key-92";
    await validateGeminiModel("gemini-3.5-flash-lite", key);
    await validateGeminiModel("gemini-3.5-flash-lite", key);
    assert.equal(requests.length, 1);
    assert.match(requests[0], /\/models\/gemini-3.5-flash-lite$/);
    await assert.rejects(validateGeminiModel("gemini-3.8-pro", key), /only Gemini 3.5 Flash-Lite/);
    assert.equal(requests.length, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("Gemini caches a model-specific unavailable result and never queries the broad catalogue", async () => {
  let requests = 0;
  globalThis.fetch = async (input) => {
    requests++;
    assert.match(String(input), /\/models\/gemini-3\.5-flash-lite$/);
    return new Response(JSON.stringify({ error: { message: "Model not found" } }), { status: 404 });
  };
  try {
    const key = "test-gemini-unavailable-cache-key-95";
    assert.deepEqual(await gemini.listModels(key), []);
    assert.deepEqual(await gemini.listModels(key), []);
    const { validateGeminiModel } = await import("../lib/ai/providers/gemini");
    await assert.rejects(validateGeminiModel("gemini-3.5-flash-lite", key), /not available to this API project/);
    assert.equal(requests, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Gemini function-calling diagnostic performs a round trip only on explicit request", async () => {
  const requests: Array<{ url: string; body?: Record<string, unknown> }> = [];
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    const body = typeof init?.body === "string" ? JSON.parse(init.body) as Record<string, unknown> : undefined;
    requests.push({ url, body });
    if (!url.includes(":generateContent")) {
      return Response.json({ name: "models/gemini-3.5-flash-lite", supportedGenerationMethods: ["generateContent"] });
    }
    if (requests.length === 2) {
      const sentTools = body?.tools as Array<{ functionDeclarations?: Array<{ name?: string }> }>;
      assert.equal(sentTools[0].functionDeclarations?.[0]?.name, "dokter_repo_function_check");
      return Response.json({ candidates: [{ content: { role: "model", parts: [{
        functionCall: { name: "dokter_repo_function_check", id: "diag-call", args: {} },
        thoughtSignature: "diag-signature",
      }] } }] });
    }
    const contents = body?.contents as Array<{ role: string; parts: Array<Record<string, unknown>> }>;
    assert.equal(contents[1].role, "model");
    assert.equal((contents[1].parts[0] as { thoughtSignature: string }).thoughtSignature, "diag-signature");
    assert.equal((contents[2].parts[0].functionResponse as { id: string }).id, "diag-call");
    return Response.json({ candidates: [{ content: { role: "model", parts: [{ text: "OK" }] } }] });
  };
  try {
    const { diagnoseGeminiFunctionCalling } = await import("../lib/ai/providers/gemini");
    const result = await diagnoseGeminiFunctionCalling("gemini-3.5-flash-lite", "test-gemini-diagnostic-key-93");
    assert.equal(result.ok, true);
    assert.equal(requests.length, 3);
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("Gemini preserves exact assistant parts and matches parallel responses by name, ID and order", () => {
  const replay = {
    role: "model",
    parts: [
      { functionCall: { id: "call-1", name: "read_file", args: { path: "README.md" } }, thoughtSignature: "opaque-signature-1" },
      { functionCall: { id: "call-2", name: "search_repository", args: { query: "auth" } }, thoughtSignature: "opaque-signature-2" },
    ],
  };
  const messages: AgentMessage[] = [
    { role: "user", content: "Inspect the repository" },
    { role: "assistant", content: "", replay },
    { role: "tool", toolName: "read_file", toolCallId: "call-1", content: "README" },
    { role: "tool", toolName: "search_repository", toolCallId: "call-2", content: "auth.ts:4" },
  ];
  const contents = toGeminiContents(messages);
  assert.deepEqual(contents[1], replay);
  assert.equal(contents[2].role, "user");
  assert.deepEqual(contents[2].parts.map((part) => (part as { functionResponse: { name: string; id: string } }).functionResponse), [
    { name: "read_file", id: "call-1", response: { result: "README" } },
    { name: "search_repository", id: "call-2", response: { result: "auth.ts:4" } },
  ]);
});

test("Gemini rejects missing, mismatched, duplicate and out-of-order function responses", () => {
  const replay = { role: "model", parts: [
    { functionCall: { id: "call-1", name: "read_file", args: {} }, thoughtSignature: "sig" },
    { functionCall: { id: "call-2", name: "search_repository", args: {} }, thoughtSignature: "sig-2" },
  ] };
  const assistant: AgentMessage = { role: "assistant", content: "", replay };
  assert.throws(() => toGeminiContents([{ role: "user", content: "x" }, assistant]), ProviderError);
  assert.throws(() => toGeminiContents([
    { role: "user", content: "x" }, assistant,
    { role: "tool", toolName: "read_file", toolCallId: "wrong-id", content: "x" },
  ]), /ID mismatch/);
  assert.throws(() => toGeminiContents([
    { role: "user", content: "x" }, assistant,
    { role: "tool", toolName: "search_repository", toolCallId: "call-2", content: "x" },
  ]), /function response mismatch/);
  assert.throws(() => toGeminiContents([
    { role: "user", content: "x" },
    { role: "assistant", content: "", replay: { role: "model", parts: [
      { functionCall: { id: "same", name: "read_file" } },
      { functionCall: { id: "same", name: "read_file" } },
    ] } },
  ]), /IDs must be unique/);
});

test("Gemini tool errors are returned using the function-response error object", () => {
  const contents = toGeminiContents([
    { role: "user", content: "read a file" },
    { role: "assistant", content: "", replay: { role: "model", parts: [{ functionCall: { id: "x", name: "read_file", args: {} }, thoughtSignature: "sig" }] } },
    { role: "tool", toolName: "read_file", toolCallId: "x", content: "Error: file not found" },
  ]);
  assert.deepEqual((contents[2].parts[0] as { functionResponse: { response: unknown } }).functionResponse.response, {
    error: { message: "Error: file not found" },
  });
});


test("Gemini function-calling execution rejects a missing required thought signature", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (!url.includes(":generateContent")) {
      return Response.json({ name: "models/gemini-3.5-flash-lite", supportedGenerationMethods: ["generateContent"] });
    }
    return Response.json({ candidates: [{ content: { role: "model", parts: [
      { functionCall: { id: "missing-signature", name: "dokter_repo_function_check", args: {} } },
    ] } }] });
  };
  try {
    const { diagnoseGeminiFunctionCalling } = await import("../lib/ai/providers/gemini");
    await assert.rejects(
      diagnoseGeminiFunctionCalling("gemini-3.5-flash-lite", "test-gemini-missing-signature-key-94"),
      /required thought signature/,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("Gemini caches a successful live tool round trip and reuses it for diagnostics", async () => {
  const { hasCachedGeminiToolCompatibility, diagnoseGeminiFunctionCalling } = await import("../lib/ai/providers/gemini");
  const key = "test-gemini-compatibility-cache-key-95";
  let calls = 0;
  globalThis.fetch = async (_input, init) => {
    calls++;
    if (calls === 1) {
      return Response.json({ candidates: [{ content: { role: "model", parts: [{
        functionCall: { name: "read_repository", id: "read-1", args: {} },
        thoughtSignature: "thought-signature-1",
      }] } }] });
    }
    if (calls === 2) {
      return Response.json({ candidates: [{ content: { role: "model", parts: [{ text: "Repository read complete." }] } }] });
    }
    return Response.json({ name: "models/gemini-3.5-flash-lite", supportedGenerationMethods: ["generateContent"] });
  };
  try {
    const first = await gemini.generate({
      model: "gemini-3.5-flash-lite",
      messages: [{ role: "user", content: "Read the repository." }],
      tools: [{ name: "read_repository", description: "Read only", parameters: { type: "object", properties: {} } }],
      toolChoice: "required",
    }, key);
    await gemini.generate({
      model: "gemini-3.5-flash-lite",
      messages: [
        { role: "user", content: "Read the repository." },
        { role: "assistant", content: first.content, replay: first.replay },
        { role: "tool", content: "OK", toolCallId: first.toolCalls[0].id, toolName: first.toolCalls[0].name },
      ],
      tools: [{ name: "read_repository", description: "Read only", parameters: { type: "object", properties: {} } }],
    }, key);
    assert.equal(hasCachedGeminiToolCompatibility("gemini-3.5-flash-lite", key), true);
    const result = await diagnoseGeminiFunctionCalling("gemini-3.5-flash-lite", key);
    assert.equal(result.ok, true);
    assert.match(result.detail, /already completed successfully/);
    assert.equal(calls, 3, "diagnostic should only refresh targeted model metadata, not repeat generation probes");
  } finally {
    globalThis.fetch = originalFetch;
  }
});
