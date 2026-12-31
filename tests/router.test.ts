import { test } from "node:test";
import assert from "node:assert/strict";
import { adapters } from "../lib/ai/providers/registry";
import { listToolModels, resolveManualModel, routeAuto, validateExplicitModel } from "../lib/ai/router";
import { ProviderError } from "../lib/ai/providers/http";

function installToolProbe(provider: "openai" | "anthropic" | "deepseek") {
  const original = adapters[provider].generate;
  adapters[provider].generate = async ({ model, messages }) => {
    if (/embedding|audio|codex/i.test(model)) return { content: "", toolCalls: [], replay: {} };
    return messages.some((message) => message.role === "tool")
      ? { content: "OK", toolCalls: [], replay: {} }
      : { content: "", toolCalls: [{ id: "probe-call", name: "dokter_repo_tool_compatibility_check", arguments: {} }], replay: {} };
  };
  return () => { adapters[provider].generate = original; };
}

test("automatic provider routing falls back only after a retryable provider failure", async () => {
  const oldGemini = adapters.gemini.listModels;
  const oldOpenAI = adapters.openai.listModels;
  const restoreOpenAIProbe = installToolProbe("openai");
  adapters.gemini.listModels = async () => ["gemini-3.5-flash-lite"];
  adapters.openai.listModels = async () => ["gpt-4.1-mini"];
  const attempted: string[] = [];
  try {
    const result = await routeAuto({ gemini: "gemini-test-key-first", openai: "openai-test-key-first" }, async (provider, model) => {
      attempted.push(`${provider}:${model}`);
      if (provider === "gemini") throw new ProviderError("temporary upstream failure", 503, true, { provider, model });
      return provider;
    });
    assert.equal(result, "openai");
    assert.deepEqual(attempted, ["gemini:gemini-3.5-flash-lite", "openai:gpt-4.1-mini"]);
  } finally {
    adapters.gemini.listModels = oldGemini;
    adapters.openai.listModels = oldOpenAI;
    restoreOpenAIProbe();
  }
});

test("automatic routing respects the existing priority when Gemini and Claude keys are both saved", async () => {
  const oldGemini = adapters.gemini.listModels;
  const oldAnthropic = adapters.anthropic.listModels;
  adapters.gemini.listModels = async () => ["gemini-3.5-flash-lite"];
  adapters.anthropic.listModels = async () => ["claude-sonnet-example"];
  let selected = "";
  try {
    const result = await routeAuto({ gemini: "gemini-plus-claude-gemini-key", anthropic: "gemini-plus-claude-claude-key" }, async (provider, model) => {
      selected = `${provider}:${model}`;
      return selected;
    });
    assert.equal(result, "gemini:gemini-3.5-flash-lite");
    assert.equal(selected, "gemini:gemini-3.5-flash-lite");
  } finally {
    adapters.gemini.listModels = oldGemini;
    adapters.anthropic.listModels = oldAnthropic;
  }
});

test("automatic routing does not silently switch after authentication or model configuration errors", async () => {
  const oldGemini = adapters.gemini.listModels;
  const oldOpenAI = adapters.openai.listModels;
  adapters.gemini.listModels = async () => ["gemini-3.5-flash-lite"];
  adapters.openai.listModels = async () => ["gpt-4.1-mini"];
  let openAIAttempts = 0;
  try {
    await assert.rejects(routeAuto({ gemini: "gemini-test-key-second", openai: "openai-test-key-second" }, async (provider) => {
      if (provider === "gemini") throw new ProviderError("invalid configuration", 400, false, { provider, model: "gemini-3.5-flash-lite" });
      openAIAttempts++;
      return provider;
    }), (error: unknown) => error instanceof ProviderError && error.provider === "gemini" && error.status === 400);
    assert.equal(openAIAttempts, 0);
  } finally {
    adapters.gemini.listModels = oldGemini;
    adapters.openai.listModels = oldOpenAI;
  }
});

test("automatic routing reports missing provider keys clearly", async () => {
  await assert.rejects(routeAuto({}, async () => "unreachable"), /No provider API key is saved/);
});

test("automatic routing can fall back when a provider model catalog is temporarily unavailable", async () => {
  const oldGemini = adapters.gemini.listModels;
  const oldOpenAI = adapters.openai.listModels;
  const restoreOpenAIProbe = installToolProbe("openai");
  adapters.gemini.listModels = async () => { throw new ProviderError("Gemini catalog timeout", 504, true, { provider: "gemini" }); };
  adapters.openai.listModels = async () => ["gpt-4.1-mini"];
  try {
    const result = await routeAuto({ gemini: "gemini-catalog-timeout-key", openai: "openai-fallback-key" }, async (provider) => provider);
    assert.equal(result, "openai");
  } finally {
    adapters.gemini.listModels = oldGemini;
    adapters.openai.listModels = oldOpenAI;
    restoreOpenAIProbe();
  }
});

test("automatic routing can select Anthropic when it is the only configured provider", async () => {
  const oldAnthropic = adapters.anthropic.listModels;
  const restoreAnthropicProbe = installToolProbe("anthropic");
  adapters.anthropic.listModels = async () => ["claude-sonnet-example"];
  try {
    const result = await routeAuto({ anthropic: "claude-only-test-key" }, async (provider, model) => `${provider}:${model}`);
    assert.equal(result, "anthropic:claude-sonnet-example");
  } finally {
    adapters.anthropic.listModels = oldAnthropic;
    restoreAnthropicProbe();
  }
});

test("provider model discovery retains exact returned IDs and filters tool-incompatible categories", async () => {
  const oldAnthropic = adapters.anthropic.listModels;
  const oldOpenAI = adapters.openai.listModels;
  const oldDeepSeek = adapters.deepseek.listModels;
  const restoreAnthropicProbe = installToolProbe("anthropic");
  const restoreOpenAIProbe = installToolProbe("openai");
  const restoreDeepSeekProbe = installToolProbe("deepseek");
  adapters.anthropic.listModels = async () => ["claude-fable-5-2", "claude-opus-5-6", "claude-haiku-audio"];
  adapters.openai.listModels = async () => ["gpt-4.1-mini", "gpt-4.1-audio", "gpt-4.1-codex"];
  adapters.deepseek.listModels = async () => ["deepseek-chat", "deepseek-embedding"];
  try {
    assert.deepEqual(await listToolModels("anthropic", "dynamic-anthropic-test-key"), ["claude-fable-5-2", "claude-opus-5-6"]);
    assert.deepEqual(await listToolModels("openai", "dynamic-openai-test-key"), ["gpt-4.1-mini"]);
    assert.deepEqual(await listToolModels("deepseek", "dynamic-deepseek-test-key"), ["deepseek-chat"]);
  } finally {
    adapters.anthropic.listModels = oldAnthropic;
    adapters.openai.listModels = oldOpenAI;
    adapters.deepseek.listModels = oldDeepSeek;
    restoreAnthropicProbe();
    restoreOpenAIProbe();
    restoreDeepSeekProbe();
  }
});


test("manual model resolution preserves the exact requested provider model and never substitutes a fallback", () => {
  assert.equal(resolveManualModel("anthropic", "claude-opus-5-6", ["claude-fable-5-2", "claude-opus-5-6"]), "claude-opus-5-6");
  assert.equal(resolveManualModel("deepseek", "auto", ["deepseek-chat"]), "deepseek-chat");
  assert.equal(resolveManualModel("openai", "gpt-4.1-mini", ["gpt-4.1-mini"]), "gpt-4.1-mini");
  assert.throws(() => resolveManualModel("anthropic", "claude-explicit-unavailable", ["claude-fable-5-2"]), /no fallback was attempted/);
});


test("automatic routing explains when configured models fail the repository tool-calling check", async () => {
  const oldGemini = adapters.gemini.listModels;
  adapters.gemini.listModels = async () => [];
  try {
    await assert.rejects(
      routeAuto({ gemini: "gemini-no-tool-models-test-key" }, async () => "unreachable"),
      (error: unknown) => error instanceof ProviderError &&
        error.message.includes("gemini: no model passed the repository tool-calling compatibility check"),
    );
  } finally {
    adapters.gemini.listModels = oldGemini;
  }
});


test("automatic Gemini routing never tries another Gemini model after the single model is quota-blocked", async () => {
  const oldGemini = adapters.gemini.listModels;
  const oldOpenAI = adapters.openai.listModels;
  const restoreOpenAIProbe = installToolProbe("openai");
  adapters.gemini.listModels = async () => ["gemini-3.5-flash-lite", "gemini-3.8-flash", "gemini-3.1-flash-lite"];
  adapters.openai.listModels = async () => ["gpt-4.1-mini"];
  const attempted: string[] = [];
  try {
    const result = await routeAuto({ gemini: "gemini-model-quota-fallback-key-11", openai: "openai-model-quota-fallback-key-11" }, async (provider, model) => {
      attempted.push(`${provider}:${model}`);
      if (provider === "gemini") {
        throw new ProviderError("model quota zero", 429, false, {
          provider, model,
          quota: { kind: "zero_quota", scope: "model", limit: "0" },
          fallbackEligible: true,
        });
      }
      return provider;
    });
    assert.equal(result, "openai");
    assert.deepEqual(attempted, ["gemini:gemini-3.5-flash-lite", "openai:gpt-4.1-mini"]);
  } finally {
    adapters.gemini.listModels = oldGemini;
    adapters.openai.listModels = oldOpenAI;
    restoreOpenAIProbe();
  }
});


test("automatic Gemini routing skips remaining Gemini models after project-wide daily quota and tries only configured providers", async () => {
  const oldGemini = adapters.gemini.listModels;
  const oldOpenAI = adapters.openai.listModels;
  const restoreOpenAIProbe = installToolProbe("openai");
  adapters.gemini.listModels = async () => ["gemini-3.5-flash-lite", "gemini-3.5-flash-lite"];
  adapters.openai.listModels = async () => ["gpt-4.1-mini"];
  const attempted: string[] = [];
  try {
    const result = await routeAuto({ gemini: "gemini-project-quota-key-12", openai: "openai-configured-fallback-key-12" }, async (provider, model) => {
      attempted.push(`${provider}:${model}`);
      if (provider === "gemini") {
        throw new ProviderError("project quota exhausted", 429, false, {
          provider, model,
          quota: { kind: "daily_quota", scope: "project" },
          fallbackEligible: true,
        });
      }
      return provider;
    });
    assert.equal(result, "openai");
    assert.deepEqual(attempted, ["gemini:gemini-3.5-flash-lite", "openai:gpt-4.1-mini"]);
  } finally {
    adapters.gemini.listModels = oldGemini;
    adapters.openai.listModels = oldOpenAI;
    restoreOpenAIProbe();
  }
});


test("automatic routing skips the known blocked Gemini model without trying another Gemini model", async () => {
  const oldGemini = adapters.gemini.listModels;
  const oldOpenAI = adapters.openai.listModels;
  const restoreOpenAIProbe = installToolProbe("openai");
  adapters.gemini.listModels = async () => ["gemini-3.5-flash-lite", "gemini-3.8-flash", "gemini-3.1-flash-lite"];
  adapters.openai.listModels = async () => ["gpt-4.1-mini"];
  const attempted: string[] = [];
  try {
    const result = await routeAuto({ gemini: "gemini-persistently-blocked-key-13", openai: "openai-persistently-blocked-fallback-key-13" }, async (provider, model) => {
      attempted.push(`${provider}:${model}`);
      return provider;
    }, { blockedGeminiModels: ["gemini-3.5-flash-lite"] });
    assert.equal(result, "openai");
    assert.deepEqual(attempted, ["openai:gpt-4.1-mini"]);
  } finally {
    adapters.gemini.listModels = oldGemini;
    adapters.openai.listModels = oldOpenAI;
    restoreOpenAIProbe();
  }
});


test("manual Gemini validation checks the selected model only and never silently changes it", async () => {
  const originalFetch = globalThis.fetch;
  const requests: string[] = [];
  globalThis.fetch = async (input) => {
    requests.push(String(input));
    return Response.json({ name: "models/gemini-3.5-flash-lite", supportedGenerationMethods: ["generateContent"] });
  };
  try {
    const key = "gemini-manual-explicit-model-key-14";
    const selected = await validateExplicitModel("gemini", "gemini-3.5-flash-lite", key);
    assert.equal(selected, "gemini-3.5-flash-lite");
    assert.equal(requests.length, 1);
    assert.match(requests[0], /\/models\/gemini-3.5-flash-lite$/);
    await assert.rejects(validateExplicitModel("gemini", "gemini-3.8-pro", key), /only Gemini 3.5 Flash-Lite/);
    await assert.rejects(validateExplicitModel("gemini", "gemini-3.1-flash-lite", key), /only Gemini 3.5 Flash-Lite/);
    assert.equal(requests.length, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("manual non-Gemini selection verifies only that selected model on a cold instance", async () => {
  const originalList = adapters.openai.listModels;
  const originalGenerate = adapters.openai.generate;
  let generationCalls = 0;
  adapters.openai.listModels = async () => { throw new Error("full catalog must not be requested for a manual selection"); };
  adapters.openai.generate = async ({ messages }) => {
    generationCalls++;
    return messages.some((message) => message.role === "tool")
      ? { content: "OK", toolCalls: [], replay: {} }
      : { content: "", toolCalls: [{ id: "selected-model-check", name: "dokter_repo_tool_compatibility_check", arguments: {} }], replay: { role: "assistant" } };
  };
  try {
    const selected = await validateExplicitModel("openai", "gpt-4.1-mini", "manual-single-model-check-key-15");
    assert.equal(selected, "gpt-4.1-mini");
    assert.equal(generationCalls, 2);
  } finally {
    adapters.openai.listModels = originalList;
    adapters.openai.generate = originalGenerate;
  }
});
