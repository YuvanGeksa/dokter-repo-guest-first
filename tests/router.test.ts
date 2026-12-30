import { test } from "node:test";
import assert from "node:assert/strict";
import { adapters } from "../lib/ai/providers/registry";
import { routeAuto } from "../lib/ai/router";
import { ProviderError } from "../lib/ai/providers/http";

test("automatic provider routing falls back only after a retryable provider failure", async () => {
  const oldGemini = adapters.gemini.listModels;
  const oldOpenAI = adapters.openai.listModels;
  adapters.gemini.listModels = async () => ["gemini-3.8-flash"];
  adapters.openai.listModels = async () => ["gpt-4.1-mini"];
  const attempted: string[] = [];
  try {
    const result = await routeAuto({ gemini: "gemini-test-key", openai: "openai-test-key" }, async (provider, model) => {
      attempted.push(`${provider}:${model}`);
      if (provider === "gemini") throw new ProviderError("temporary upstream failure", 503, true, { provider, model });
      return provider;
    });
    assert.equal(result, "openai");
    assert.deepEqual(attempted, ["gemini:gemini-3.8-flash", "openai:gpt-4.1-mini"]);
  } finally {
    adapters.gemini.listModels = oldGemini;
    adapters.openai.listModels = oldOpenAI;
  }
});

test("automatic routing does not silently switch after authentication or model configuration errors", async () => {
  const oldGemini = adapters.gemini.listModels;
  const oldOpenAI = adapters.openai.listModels;
  adapters.gemini.listModels = async () => ["gemini-3.8-flash"];
  adapters.openai.listModels = async () => ["gpt-4.1-mini"];
  let openAIAttempts = 0;
  try {
    await assert.rejects(routeAuto({ gemini: "gemini-test-key", openai: "openai-test-key" }, async (provider) => {
      if (provider === "gemini") throw new ProviderError("invalid configuration", 400, false, { provider, model: "gemini-3.8-flash" });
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
  adapters.gemini.listModels = async () => { throw new ProviderError("Gemini catalog timeout", 504, true, { provider: "gemini" }); };
  adapters.openai.listModels = async () => ["gpt-4.1-mini"];
  try {
    const result = await routeAuto({ gemini: "gemini-test-key", openai: "openai-test-key" }, async (provider) => provider);
    assert.equal(result, "openai");
  } finally {
    adapters.gemini.listModels = oldGemini;
    adapters.openai.listModels = oldOpenAI;
  }
});
