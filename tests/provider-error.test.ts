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
    [408, true], [429, false], [500, true], [502, true], [503, true], [504, true],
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

test("providerFetch suppresses generic 429 retries and bounds temporary 503 retries", async () => {
  for (const status of [429, 503]) {
    let calls = 0;
    globalThis.fetch = async () => {
      calls++;
      return Response.json({ error: { message: "busy" } }, { status, headers: { "retry-after": "0" } });
    };
    await assert.rejects(providerFetch("https://provider.example", {}), (error: unknown) =>
      error instanceof ProviderError && error.status === status && error.retryable === (status === 503));
    assert.equal(calls, status === 503 ? 3 : 1);
  }
  globalThis.fetch = originalFetch;
});


test("Gemini 429 with zero model quota is classified and never retried", async () => {
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return Response.json({ error: {
      code: 429,
      status: "RESOURCE_EXHAUSTED",
      message: "You exceeded your current quota. The limit is 0.",
      details: [{
        "@type": "type.googleapis.com/google.rpc.QuotaFailure",
        violations: [{
          quotaMetric: "generativelanguage.googleapis.com/generate_content_free_tier_input_token_count",
          quotaId: "GenerateInputTokensPerDayPerModel-FreeTier",
          quotaDimensions: { model: "gemini-3.8-flash", location: "global" },
          quotaValue: "0",
          description: "Free tier input-token quota has a limit of 0.",
        }],
      }],
    } }, { status: 429, headers: { "retry-after": "0" } });
  };
  try {
    await assert.rejects(providerFetch("https://provider.example", {}, { provider: "gemini", model: "gemini-3.8-flash" }), (error: unknown) =>
      error instanceof ProviderError && error.status === 429 && !error.retryable && error.fallbackEligible &&
      error.quota?.kind === "zero_quota" && error.quota.scope === "model" && error.quota.limit === "0" &&
      error.message.includes("quota is zero") && error.message.includes("will not be retried"));
    assert.equal(calls, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("Gemini project-wide daily quota is not retried and is distinct from model-specific quota", async () => {
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return Response.json({ error: {
      status: "RESOURCE_EXHAUSTED",
      message: "Daily request quota exceeded",
      details: [{
        "@type": "type.googleapis.com/google.rpc.QuotaFailure",
        violations: [{
          quotaMetric: "generativelanguage.googleapis.com/generate_requests_per_day",
          quotaId: "GenerateRequestsPerDayPerProject-FreeTier",
          quotaDimensions: { project: "test-project" },
          quotaValue: "50",
        }],
      }],
    } }, { status: 429 });
  };
  try {
    await assert.rejects(providerFetch("https://provider.example", {}, { provider: "gemini" }), (error: unknown) =>
      error instanceof ProviderError && error.quota?.kind === "daily_quota" && error.quota.scope === "project" && error.fallbackEligible);
    assert.equal(calls, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("Gemini temporary input-token-per-minute throttling respects Retry-After and uses bounded retries", async () => {
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return Response.json({ error: {
      status: "RESOURCE_EXHAUSTED",
      message: "Input token rate limit exceeded",
      details: [{
        "@type": "type.googleapis.com/google.rpc.QuotaFailure",
        violations: [{
          quotaMetric: "generativelanguage.googleapis.com/generate_content_input_tokens_per_minute",
          quotaId: "GenerateInputTokensPerMinutePerProject",
          quotaDimensions: { project: "test-project" },
          quotaValue: "100000",
        }],
      }],
    } }, { status: 429, headers: { "retry-after": "0" } });
  };
  try {
    await assert.rejects(providerFetch("https://provider.example", {}, {}, { maxRetries: 1 }), (error: unknown) =>
      error instanceof ProviderError && error.retryable && error.fallbackEligible && error.quota?.kind === "input_tokens_per_minute");
    assert.equal(calls, 2);
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("invalid API key failures are not retried", async () => {
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return Response.json({ error: { message: "API key not valid", status: "UNAUTHENTICATED" } }, { status: 401 });
  };
  try {
    await assert.rejects(providerFetch("https://provider.example", {}), (error: unknown) =>
      error instanceof ProviderError && error.status === 401 && !error.retryable && !error.fallbackEligible);
    assert.equal(calls, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("Gemini quota classifier prefers the strongest violation when Google reports multiple quotas", async () => {
  globalThis.fetch = async () => Response.json({ error: {
    status: "RESOURCE_EXHAUSTED",
    message: "Free Tier quota exhausted",
    details: [{
      "@type": "type.googleapis.com/google.rpc.QuotaFailure",
      violations: [
        {
          quotaMetric: "generativelanguage.googleapis.com/generate_requests_per_minute",
          quotaId: "GenerateRequestsPerMinutePerProject-FreeTier",
          quotaDimensions: { project: "project-a" },
          quotaValue: "15",
        },
        {
          quotaMetric: "generativelanguage.googleapis.com/generate_content_free_tier_input_token_count",
          quotaId: "GenerateInputTokensPerDayPerModel-FreeTier",
          quotaDimensions: { project: "project-a", model: "gemini-3.8-flash" },
          quotaValue: "0",
          description: "model input token limit is 0",
        },
      ],
    }],
  } }, { status: 429 });
  try {
    await assert.rejects(providerFetch("https://provider.example", {}, { provider: "gemini", model: "gemini-3.8-flash" }), (error: unknown) =>
      error instanceof ProviderError && error.quota?.kind === "zero_quota" && error.quota.scope === "model" && !error.retryable);
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("Gemini does not assume project scope when quota dimensions omit both model and project", async () => {
  globalThis.fetch = async () => Response.json({ error: {
    status: "RESOURCE_EXHAUSTED",
    message: "Quota exceeded",
    details: [{
      "@type": "type.googleapis.com/google.rpc.QuotaFailure",
      violations: [{
        quotaMetric: "generativelanguage.googleapis.com/generate_content_free_tier_input_token_count",
        quotaValue: "0",
      }],
    }],
  } }, { status: 429 });
  try {
    await assert.rejects(providerFetch("https://provider.example", {}, { provider: "gemini" }), (error: unknown) =>
      error instanceof ProviderError && error.quota?.kind === "zero_quota" && error.quota.scope === "unknown" &&
      error.message.includes("current quota scope"));
  } finally {
    globalThis.fetch = originalFetch;
  }
});
