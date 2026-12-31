import { test } from "node:test";
import assert from "node:assert/strict";
import { apiModelId, gemini, toGeminiContents } from "../lib/ai/providers/gemini";
import { ProviderError } from "../lib/ai/providers/http";
import { pickDefault } from "../lib/ai/providers/registry";
import type { AgentMessage } from "../lib/ai/providers/types";

const originalFetch = globalThis.fetch;
const model = (id: string, methods = ["generateContent"]) => ({
  name: `models/${id}-001`, baseModelId: id, supportedGenerationMethods: methods,
});

test("Gemini model discovery paginates and requires a complete tool-call round-trip", async () => {
  const requests: Array<{ url: string; body?: Record<string, unknown> }> = [];
  const modelTurns = new Map<string, number>();
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    const body = typeof init?.body === "string" ? JSON.parse(init.body) as Record<string, unknown> : undefined;
    requests.push({ url, body });
    if (url.includes("/models?")) {
      const page = new URL(url).searchParams.get("pageToken");
      return Response.json(page === "next"
        ? { models: [model("gemini-3.6-flash")] }
        : {
          models: [
            { name: "models/gemini-3.8-flash", supportedGenerationMethods: ["generateContent"] },
            model("gemini-3.5-flash"),
            model("gemma-4-26b-a4b-it"),
            model("gemini-3.8-flash-preview"),
            model("gemini-3.8-tts"),
            model("gemini-embed", ["embedContent"]),
            model("gemini-3.4-pro-deprecated"),
            model("gemini-3.2-flash-invalid"),
            { ...model("gemini-3.7-flash-lab"), description: "Experimental preview model." },
          ],
          nextPageToken: "next",
        });
    }
    const match = url.match(/\/models\/([^:]+):generateContent/);
    const id = match ? decodeURIComponent(match[1]) : "unknown";
    const turn = modelTurns.get(id) ?? 0;
    modelTurns.set(id, turn + 1);
    if (turn === 0) {
      const sentTools = body?.tools as Array<{ functionDeclarations?: Array<{ name?: string }> }> | undefined;
      assert.equal(sentTools?.[0]?.functionDeclarations?.[0]?.name, "dokter_repo_function_check");
      assert.equal((body?.toolConfig as { functionCallingConfig?: { mode?: string } })?.functionCallingConfig?.mode, "ANY");
      return Response.json({
        modelStatus: { modelStage: id.includes("deprecated") ? "DEPRECATED" : "STABLE" },
        candidates: [{
          finishReason: id.includes("invalid") ? "MALFORMED_FUNCTION_CALL" : "STOP",
          content: { role: "model", parts: [{
            functionCall: { name: "dokter_repo_function_check", id: `probe-${id}`, args: {} },
            thoughtSignature: `sig-${id}`,
          }] },
        }],
      });
    }
    const contents = body?.contents as Array<{ role: string; parts: Array<Record<string, unknown>> }>;
    assert.equal(contents[1].role, "model");
    assert.equal((contents[1].parts[0] as { thoughtSignature: string }).thoughtSignature, `sig-${id}`);
    assert.equal(contents[2].role, "user");
    assert.equal((contents[2].parts[0].functionResponse as { id: string }).id, `probe-${id}`);
    return Response.json({ candidates: [{ content: { role: "model", parts: [{ text: "OK" }] } }] });
  };

  try {
    const models = await gemini.listModels("test-gemini-pagination-key-01");
    assert.deepEqual(models, ["gemini-3.8-flash", "gemini-3.6-flash"]);
    assert.equal(requests.filter((request) => request.url.includes("/models?")).length, 2);
    assert.equal(requests.some((request) => request.url.includes("gemini-3.5-flash")), false);
    assert.equal(requests.some((request) => request.url.includes("gemma-4-26b-a4b-it")), false);
    assert.equal(models.some((id) => id.startsWith("gemma-")), false);
    assert.equal(models.includes("gemini-3.4-pro-deprecated"), false);
    assert.equal(models.includes("gemini-3.2-flash-invalid"), false);
    assert.equal(models.includes("gemini-3.7-flash-lab"), false);
    assert.equal(pickDefault("gemini", models), "gemini-3.8-flash");
    assert.equal(pickDefault("gemini", ["gemini-3.6-flash"]), "gemini-3.6-flash");
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("Gemini accepts canonical model names when baseModelId is omitted", () => {
  assert.equal(apiModelId({ name: "models/gemini-3.8-flash" }), "gemini-3.8-flash");
  assert.equal(apiModelId({ name: "gemini-3.8-flash" }), "gemini-3.8-flash");
  assert.equal(apiModelId({ baseModelId: "gemini-3.8-flash" }), "gemini-3.8-flash");
  assert.equal(apiModelId({ baseModelId: "bad model id", name: "models/gemini-3.8-flash" }), "gemini-3.8-flash");
  assert.equal(apiModelId({ name: "models/not a valid model id" }), undefined);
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


test("Gemini rejects incomplete tool rounds and requires thought signatures for future model generations", async () => {
  const originalFetch = globalThis.fetch;
  const calls = new Map<string, number>();
  globalThis.fetch = async (input) => {
    const url = String(input);
    const modelId = decodeURIComponent(url.match(/\/models\/([^:]+):generateContent/)?.[1] ?? "");
    const count = calls.get(modelId) ?? 0;
    calls.set(modelId, count + 1);
    if (count > 0) {
      return Response.json({ candidates: [{ content: { role: "model", parts: [{ functionCall: { id: "still-open", name: "dokter_repo_function_check", args: {} } }] } }] });
    }
    const part = { functionCall: { id: "call-4", name: "dokter_repo_function_check", args: {} }, ...(modelId.includes("no-signature") ? {} : { thoughtSignature: "signature-4" }) };
    return Response.json({ candidates: [{ content: { role: "model", parts: [part] } }] });
  };
  try {
    const { probeGeminiFunctionCalling } = await import("../lib/ai/providers/gemini");
    const missingSignature = await probeGeminiFunctionCalling("gemini-4.0-flash-no-signature", "test-gemini-signature-key-02");
    assert.equal(missingSignature.ok, false);
    assert.match(missingSignature.detail, /compatible function-call turn/);

    const unfinished = await probeGeminiFunctionCalling("gemini-4.0-flash", "test-gemini-signature-key-03");
    assert.equal(unfinished.ok, false);
    assert.match(unfinished.detail, /follow-up response/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
