import { test } from "node:test";
import assert from "node:assert/strict";
import { ProviderError, providerFetch } from "../lib/ai/providers/http";

const originalFetch = globalThis.fetch;

test("provider errors retain actionable upstream messages and request IDs without exposing secrets", async () => {
  const secret = "sk-secret-value-should-not-leak";
  globalThis.fetch = async () => new Response(JSON.stringify({
    error: {
      code: 403,
      status: "PERMISSION_DENIED",
      message: `Project denied access for ${secret}`,
      details: [{ reason: "API_KEY_SERVICE_BLOCKED" }],
    },
  }), { status: 403, headers: { "x-request-id": "req_123456" } });
  try {
    await assert.rejects(
      providerFetch("https://provider.example/v1/models", {
        headers: { authorization: `Bearer ${secret}` },
      }, { provider: "gemini", model: "gemini-3.8-flash" }),
      (error: unknown) => error instanceof ProviderError
        && error.status === 403
        && !error.retryable
        && error.provider === "gemini"
        && error.model === "gemini-3.8-flash"
        && error.requestId === "req_123456"
        && error.reason === "API_KEY_SERVICE_BLOCKED"
        && error.message.includes("Project denied access")
        && !error.message.includes(secret),
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("provider HTTP status codes retain retryable classification", async () => {
  const cases = [
    [400, false], [401, false], [403, false], [404, false],
    [408, true], [429, true], [500, true], [502, true], [503, true], [504, true],
  ] as const;
  try {
    for (const [status, retryable] of cases) {
      globalThis.fetch = async () => Response.json({ error: { message: "Upstream detail", status: "SAMPLE_REASON" } }, { status });
      await assert.rejects(providerFetch("https://provider.example", {}), (error: unknown) =>
        error instanceof ProviderError && error.status === status && error.retryable === retryable &&
        error.message.includes(`HTTP ${status}`) && error.message.includes("Upstream detail"));
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("provider network failures and timeouts remain retryable and distinct", async () => {
  try {
    globalThis.fetch = async () => { throw new Error("getaddrinfo ENOTFOUND provider.example"); };
    await assert.rejects(providerFetch("https://provider.example", {}), (error: unknown) =>
      error instanceof ProviderError && error.status === 503 && error.retryable && error.message.includes("network or DNS"));

    globalThis.fetch = async () => { throw Object.assign(new Error("request timed out"), { name: "TimeoutError" }); };
    await assert.rejects(providerFetch("https://provider.example", {}), (error: unknown) =>
      error instanceof ProviderError && error.status === 504 && error.retryable && error.message.includes("timed out"));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("provider invalid successful JSON is classified as retryable upstream failure", async () => {
  try {
    globalThis.fetch = async () => new Response("not-json", { status: 200 });
    await assert.rejects(providerFetch("https://provider.example", {}), (error: unknown) =>
      error instanceof ProviderError && error.status === 502 && error.retryable && error.message.includes("invalid JSON"));
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("providerFetch retries a transient 503 once and returns the successful response", async () => {
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return calls === 1
      ? Response.json({ error: { message: "capacity temporarily unavailable" } }, { status: 503, headers: { "retry-after": "0" } })
      : Response.json({ candidates: [] });
  };
  try {
    const result = await providerFetch("https://provider.example", {});
    assert.deepEqual(result, { candidates: [] });
    assert.equal(calls, 2);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("providerFetch caps retries for persistent 429 and 503 responses", async () => {
  for (const status of [429, 503]) {
    let calls = 0;
    globalThis.fetch = async () => {
      calls++;
      return Response.json({ error: { message: "busy" } }, { status, headers: { "retry-after": "0" } });
    };
    await assert.rejects(providerFetch("https://provider.example", {}), (error: unknown) =>
      error instanceof ProviderError && error.status === status && error.retryable);
    assert.equal(calls, 3);
  }
  globalThis.fetch = originalFetch;
});
