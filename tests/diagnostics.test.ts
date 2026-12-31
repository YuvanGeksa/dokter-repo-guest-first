import { test } from "node:test";
import assert from "node:assert/strict";
import { diagnoseProvider } from "../lib/ai/providers/diagnostics";
import { validateKey } from "../lib/ai/providers/validate";

const originalFetch = globalThis.fetch;
const key = "test-gemini-diagnostic-key-2026";

function toolCall(id: string) {
  return Response.json({ candidates: [{ content: { role: "model", parts: [{
    functionCall: { id, name: "dokter_repo_function_check", args: {} },
    thoughtSignature: `signature-${id}`,
  }] } }] });
}

test("Gemini diagnostics separate auth, model discovery, text generation and a complete function cycle", async () => {
  const seenKeys: string[] = [];
  const seenUrls: string[] = [];
  let callNumber = 0;
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    seenUrls.push(url);
    const requestKey = new Headers(init?.headers).get("x-goog-api-key") ?? "";
    seenKeys.push(requestKey);
    if (/\/models\/gemini-3\.5-flash-lite$/.test(url)) {
      return Response.json({
        name: "models/gemini-3.5-flash-lite",
        supportedGenerationMethods: ["generateContent"],
      });
    }
    const body = typeof init?.body === "string" ? JSON.parse(init.body) as { contents?: Array<{ parts?: Array<{ functionResponse?: unknown }> }>; tools?: unknown[] } : {};
    if (body.tools?.length) {
      const hasFunctionResponse = body.contents?.some((content) => content.parts?.some((part) => part.functionResponse));
      if (hasFunctionResponse) return Response.json({ candidates: [{ content: { role: "model", parts: [{ text: "OK" }] } }] });
      return toolCall(`diag-${++callNumber}`);
    }
    return Response.json({ candidates: [{ content: { role: "model", parts: [{ text: "OK" }] } }] });
  };

  try {
    const result = await diagnoseProvider("gemini", key);
    assert.equal(result.ok, true);
    assert.equal(result.model, "gemini-3.5-flash-lite");
    assert.deepEqual(result.diagnostics.map((item) => [item.id, item.status]), [
      ["authentication", "passed"],
      ["model-discovery", "passed"],
      ["text-generation", "passed"],
      ["function-calling", "passed"],
    ]);
    assert.ok(seenKeys.length >= 5);
    assert.ok(seenKeys.every((value) => value === key));
    assert.ok(seenUrls.every((url) => !url.includes("/models?")), "Gemini diagnostics must never request the model catalogue");
    assert.ok(seenUrls.filter((url) => url.endsWith("/models/gemini-3.5-flash-lite")).length >= 2);
    assert.equal(JSON.stringify(result).includes(key), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("API key authentication distinguishes invalid keys and project permission failures", async () => {
  globalThis.fetch = async () => new Response(JSON.stringify({ error: { message: "denied" } }), { status: 403 });
  try { assert.equal(await validateKey("gemini", key), "forbidden"); }
  finally { globalThis.fetch = originalFetch; }

  globalThis.fetch = async () => new Response(JSON.stringify({ error: { message: "invalid key" } }), { status: 401 });
  try { assert.equal(await validateKey("gemini", key), "invalid"); }
  finally { globalThis.fetch = originalFetch; }
});
