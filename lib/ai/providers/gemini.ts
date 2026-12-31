import "server-only";
import { createHash } from "node:crypto";
import { providerFetch, ProviderError } from "./http";
import type { AgentMessage, AIProviderAdapter, ProviderRequest, ToolSpec } from "./types";

const base = "https://generativelanguage.googleapis.com/v1beta";
const headers = (key: string) => ({ "x-goog-api-key": key, "content-type": "application/json" });
const CACHE_TTL = 30 * 60_000;
const MODEL_CACHE_TTL = 10 * 60_000;
const cache = new Map<string, { expiresAt: number; models: string[] }>();
const pendingDiscovery = new Map<string, Promise<string[]>>();
const modelCheckCache = new Map<string, { expiresAt: number; available: boolean }>();
const pendingModelChecks = new Map<string, Promise<boolean>>();
const compatibilityCache = new Map<string, number>();

/**
 * Dokter Repo intentionally exposes exactly one Gemini model for repository
 * Agent work. Google documents Gemini 3.5 Flash-Lite for Free Tier use and
 * function calling. Project-level eligibility and remaining quota are still
 * runtime facts; this registry never assumes that a key has available quota.
 */
export const GEMINI_PRIMARY_MODEL = {
  id: "gemini-3.5-flash-lite",
  label: "Gemini 3.5 Flash-Lite",
  family: "flash-lite",
  freeTier: "documented",
  functionCalling: "documented",
  lifecycle: "stable",
  apiAvailability: "runtime-verified-per-api-key",
  knownQuotaRestrictions: "Free Tier eligibility and RPM/TPM/RPD are project-specific; Google AI Studio is authoritative.",
  verifiedAt: "2026-12-31",
} as const;
export const GEMINI_FREE_TIER_MODELS = [GEMINI_PRIMARY_MODEL] as const;
const freeTierModels = new Set<string>(GEMINI_FREE_TIER_MODELS.map((item) => item.id));

type Part = {
  text?: string;
  thought?: boolean;
  thoughtSignature?: string;
  functionCall?: { id?: string; name: string; args?: Record<string, unknown> };
  [key: string]: unknown;
};
type GeminiResponse = {
  candidates?: Array<{ content?: { role?: string; parts?: Part[] }; finishReason?: string }>;
  promptFeedback?: { blockReason?: string };
  modelStage?: string;
  modelStatus?: { modelStage?: string };
  modelVersion?: string;
  responseId?: string;
};



function rawFunctionCalls(replay: unknown) {
  if (!replay || typeof replay !== "object") return [] as Array<{ id?: string; name: string }>;
  const parts = (replay as { parts?: unknown }).parts;
  if (!Array.isArray(parts)) throw new ProviderError("Invalid Gemini assistant replay: the original Content parts are missing.", 400);
  const calls = parts.flatMap((part) => {
    if (!part || typeof part !== "object" || !("functionCall" in part)) return [];
    const call = (part as { functionCall?: unknown }).functionCall;
    if (!call || typeof call !== "object") {
      throw new ProviderError("Invalid Gemini assistant replay: a function-call part is malformed.", 400);
    }
    const fn = call as { id?: unknown; name?: unknown };
    if (typeof fn.name !== "string" || !fn.name.trim() || (fn.id !== undefined && (typeof fn.id !== "string" || !fn.id))) {
      throw new ProviderError("Invalid Gemini assistant replay: a function call is missing its name or has an invalid ID.", 400);
    }
    return [{ id: typeof fn.id === "string" ? fn.id : undefined, name: fn.name }];
  });
  const ids = calls.flatMap((call) => call.id ? [call.id] : []);
  if (new Set(ids).size !== ids.length) {
    throw new ProviderError("Invalid Gemini assistant replay: function-call IDs must be unique within one turn.", 400);
  }
  return calls;
}

export function toGeminiContents(messages: AgentMessage[]) {
  const out: { role: string; parts: unknown[] }[] = [];
  let pending: Array<{ id?: string; name: string }> = [];

  for (const message of messages) {
    if (message.role === "assistant") {
      if (pending.length) {
        throw new ProviderError("The previous Gemini function-call turn is incomplete: one or more tool responses are missing.", 400);
      }
      const replay = message.replay && typeof message.replay === "object"
        ? message.replay as { role?: string; parts?: unknown[] }
        : { role: "model", parts: [{ text: message.content }] };
      if (replay.role !== "model" || !Array.isArray(replay.parts)) {
        throw new ProviderError("Invalid Gemini conversation history: the original assistant Content must have role model and parts.", 400);
      }
      // Preserve the original candidate Content object, including every Part and thoughtSignature.
      out.push(replay as { role: string; parts: unknown[] });
      pending = rawFunctionCalls(replay);
      continue;
    }

    if (message.role === "user") {
      if (pending.length) {
        throw new ProviderError("Invalid Gemini conversation history: a new user message arrived before all function calls were answered.", 400);
      }
      const last = out.at(-1);
      if (last?.role === "user") last.parts.push({ text: message.content });
      else out.push({ role: "user", parts: [{ text: message.content }] });
      continue;
    }

    const expected = pending.shift();
    if (!expected) {
      throw new ProviderError(`Unexpected Gemini function response for '${message.toolName ?? "unknown"}'.`, 400);
    }
    if (message.toolName !== expected.name) {
      throw new ProviderError(`Gemini function response mismatch: expected '${expected.name}', received '${message.toolName ?? "missing name"}'.`, 400);
    }
    if (expected.id && message.toolCallId !== expected.id) {
      throw new ProviderError(`Gemini function response ID mismatch for '${expected.name}'.`, 400);
    }

    const functionResponse: Record<string, unknown> = {
      name: expected.name,
      response: /^(Error:|Failed:|Skipped:)/i.test(message.content)
        ? { error: { message: message.content } }
        : { result: message.content },
    };
    // Gemini REST uses role=user for FunctionResponse Content. Omit IDs that were
    // synthesized locally; match those responses by name and original part order.
    if (expected.id) functionResponse.id = expected.id;
    const last = out.at(-1);
    if (last?.role === "user" && last.parts.every((part) => part && typeof part === "object" && "functionResponse" in part)) {
      last.parts.push({ functionResponse });
    } else {
      out.push({ role: "user", parts: [{ functionResponse }] });
    }
  }

  if (pending.length) {
    throw new ProviderError(`Gemini conversation ended with ${pending.length} unanswered function call(s).`, 400);
  }
  return out;
}

function requestBody(request: ProviderRequest) {
  return {
    contents: toGeminiContents(request.messages),
    systemInstruction: request.system ? { parts: [{ text: request.system }] } : undefined,
    tools: request.tools?.length ? [{ functionDeclarations: request.tools }] : undefined,
    toolConfig: request.tools?.length && request.toolChoice === "required"
      ? { functionCallingConfig: { mode: "ANY" } }
      : undefined,
    generationConfig: { maxOutputTokens: 8192 },
  };
}

async function generateRaw(
  model: string,
  request: ProviderRequest,
  key: string,
  policy?: { timeoutMs?: number; maxRetries?: number },
): Promise<GeminiResponse> {
  return providerFetch(`${base}/models/${encodeURIComponent(model)}:generateContent`, {
    method: "POST",
    headers: headers(key),
    body: JSON.stringify(requestBody(request)),
  }, { provider: "gemini", model }, policy) as Promise<GeminiResponse>;
}

function requiresThoughtSignature(model: string) {
  const major = Number(model.match(/^gemini-(\d+)/i)?.[1] ?? 0);
  return major >= 3;
}

function markCompatibility(key: string, model: string) {
  const cacheKey = `${createHash("sha256").update(key).digest("hex")}:${model}`;
  compatibilityCache.set(cacheKey, Date.now() + MODEL_CACHE_TTL);
  for (const [existingKey, expiresAt] of compatibilityCache) {
    if (expiresAt <= Date.now()) compatibilityCache.delete(existingKey);
  }
}

export function hasCachedGeminiToolCompatibility(model: string, key: string) {
  const cacheKey = `${createHash("sha256").update(key).digest("hex")}:${model}`;
  const expiresAt = compatibilityCache.get(cacheKey);
  if (!expiresAt || expiresAt <= Date.now()) {
    compatibilityCache.delete(cacheKey);
    return false;
  }
  return true;
}

async function discoverModelsUncached(key: string) {
  const cacheKey = createHash("sha256").update(key).digest("hex");
  const cached = cache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return [...cached.models];

  // Ask Google about only the configured model. This avoids retrieving or
  // exposing a broad Gemini catalogue and confirms generateContent availability
  // without spending generation tokens or running a function-calling probe.
  let models: string[] = [];
  try {
    await validateGeminiModel(GEMINI_PRIMARY_MODEL.id, key);
    models = [GEMINI_PRIMARY_MODEL.id];
  } catch (error) {
    // A model-not-found / unsupported-method response means this key cannot use
    // this model. Authentication, permission, quota, and transient errors must
    // remain visible instead of being converted into an empty model list.
    if (!(error instanceof ProviderError) || error.status !== 404) throw error;
  }

  const now = Date.now();
  for (const [keyHash, item] of cache) if (item.expiresAt <= now) cache.delete(keyHash);
  while (cache.size >= 100) {
    const oldest = cache.keys().next().value;
    if (!oldest) break;
    cache.delete(oldest);
  }
  cache.set(cacheKey, { expiresAt: now + CACHE_TTL, models });
  return [...models];
}

/**
 * Validate one manually selected model only. This costs one lightweight
 * models.get request and never probes the entire catalog or silently changes
 * the user's selection.
 */
export async function validateGeminiModel(model: string, key: string) {
  if (!freeTierModels.has(model)) {
    throw new ProviderError(
      `The selected Gemini model (${model}) is not in Dokter Repo's single-model Gemini allowlist. Dokter Repo supports only Gemini 3.5 Flash-Lite for Gemini Agent execution.`,
      400,
      false,
      { provider: "gemini", model },
    );
  }
  const keyHash = createHash("sha256").update(key).digest("hex");
  const cacheKey = `${keyHash}:${model}`;
  const cached = modelCheckCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    if (cached.available) return;
    throw new ProviderError(`Gemini model ${model} is not available to this API project or does not expose generateContent.`, 404, false, { provider: "gemini", model });
  }
  const pending = pendingModelChecks.get(cacheKey);
  if (pending) {
    if (await pending) return;
    throw new ProviderError(`Gemini model ${model} is not available to this API project or does not expose generateContent.`, 404, false, { provider: "gemini", model });
  }

  const task = (async () => {
    try {
      const response = await providerFetch(`${base}/models/${encodeURIComponent(model)}`, { headers: headers(key) }, { provider: "gemini", model });
      const available = Array.isArray(response.supportedGenerationMethods) && response.supportedGenerationMethods.includes("generateContent");
      modelCheckCache.set(cacheKey, { expiresAt: Date.now() + MODEL_CACHE_TTL, available });
      return available;
    } catch (error) {
      // A model-specific 404 is stable enough to cache briefly; authentication,
      // permission, quota and transient errors must still reach the caller.
      if (error instanceof ProviderError && error.status === 404) {
        modelCheckCache.set(cacheKey, { expiresAt: Date.now() + MODEL_CACHE_TTL, available: false });
        return false;
      }
      throw error;
    }
  })();
  pendingModelChecks.set(cacheKey, task);
  try {
    if (!(await task)) throw new ProviderError(`Gemini model ${model} does not expose generateContent to this API project.`, 404, false, { provider: "gemini", model });
  } finally {
    if (pendingModelChecks.get(cacheKey) === task) pendingModelChecks.delete(cacheKey);
  }
}

export function refreshGeminiModelDiscovery(key: string) {
  const keyHash = createHash("sha256").update(key).digest("hex");
  cache.delete(keyHash);
  modelCheckCache.delete(`${keyHash}:${GEMINI_PRIMARY_MODEL.id}`);
}

async function discoverModels(key: string) {
  const cacheKey = createHash("sha256").update(key).digest("hex");
  const cached = cache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return [...cached.models];
  const pending = pendingDiscovery.get(cacheKey);
  if (pending) return [...await pending];
  const task = discoverModelsUncached(key);
  pendingDiscovery.set(cacheKey, task);
  try {
    return [...await task];
  } finally {
    if (pendingDiscovery.get(cacheKey) === task) pendingDiscovery.delete(cacheKey);
  }
}

export async function diagnoseGeminiFunctionCalling(model: string, key: string) {
  // This two-request round trip runs only when a user explicitly asks to test
  // the connection; it is never part of catalog discovery or Agent startup.
  await validateGeminiModel(model, key);
  if (hasCachedGeminiToolCompatibility(model, key)) {
    return {
      ok: true,
      detail: "A real function-call / function-response round trip for this model and API key was already completed successfully in this runtime.",
      modelStage: "stable model; function calling previously verified",
    };
  }
  const toolName = "dokter_repo_function_check";
  const tools: ToolSpec[] = [{
    name: toolName,
    description: "A no-side-effect function-calling compatibility test. Do not perform any other action.",
    parameters: { type: "object", properties: {} },
  }];
  const initial: AgentMessage[] = [{
    role: "user",
    content: "Call the supplied function exactly once with an empty object, then reply OK after receiving its result.",
  }];
  const first = await gemini.generate({ model, messages: initial, tools, toolChoice: "required" }, key);
  if (first.toolCalls.length !== 1 || first.toolCalls[0].name !== toolName || !first.toolCalls[0].id) {
    return { ok: false, detail: "The model did not return exactly the requested function call.", modelStage: "unknown" };
  }
  const second = await gemini.generate({
    model,
    messages: [
      ...initial,
      { role: "assistant", content: first.content, replay: first.replay },
      { role: "tool", content: "OK", toolCallId: first.toolCalls[0].id, toolName },
    ],
    tools,
  }, key);
  const ok = Boolean(second.content.trim()) && second.toolCalls.length === 0;
  return {
    ok,
    detail: ok
      ? "The model completed a real function-call and function-response round trip."
      : "The model did not return final text after the function response.",
    modelStage: "stable model; function calling verified by live round trip",
  };
}

export const gemini: AIProviderAdapter = {
  async listModels(key) {
    return discoverModels(key);
  },
  async generate(request, key) {
    const data = await generateRaw(request.model, request, key);
    const candidate = data.candidates?.[0];
    const turn = candidate?.content;
    const parts = turn?.parts ?? [];
    const finishReason = candidate?.finishReason ?? "no candidate";
    const calls = parts.flatMap((part, index) => {
      if (!part.functionCall || typeof part.functionCall.name !== "string") return [];
      if (part.functionCall.args !== undefined && (!part.functionCall.args || typeof part.functionCall.args !== "object" || Array.isArray(part.functionCall.args))) {
        throw new ProviderError(`Gemini returned invalid arguments for function '${part.functionCall.name}'.`, 502, false, { provider: "gemini", model: request.model });
      }
      const args = part.functionCall.args ?? {};
      return [{ id: part.functionCall.id ?? `local-${index}`, name: part.functionCall.name, arguments: args }];
    });

    if (calls.length) {
      if (!turn || turn.role !== "model") {
        throw new ProviderError("Gemini returned a function call without a replayable model Content turn.", 502, false, { provider: "gemini", model: request.model });
      }
      // Validate names and call IDs before allowing repository tools to execute.
      rawFunctionCalls(turn);
      if (requiresThoughtSignature(request.model)) {
        const firstCallPart = parts.find((part) => part.functionCall);
        if (typeof firstCallPart?.thoughtSignature !== "string" || !firstCallPart.thoughtSignature) {
          throw new ProviderError("Gemini omitted the required thought signature for this function-call turn. Select another compatible model or retry.", 502, true, { provider: "gemini", model: request.model });
        }
      }
    }

    if (["MALFORMED_FUNCTION_CALL", "UNEXPECTED_TOOL_CALL", "TOO_MANY_TOOL_CALLS", "MISSING_THOUGHT_SIGNATURE", "MALFORMED_RESPONSE"].includes(finishReason)) {
      throw new ProviderError(`Gemini returned an invalid function-calling response (${finishReason}). The model may not support this tool configuration.`, 502, false, { provider: "gemini", model: request.model });
    }
    if (["SAFETY", "RECITATION", "BLOCKLIST", "PROHIBITED_CONTENT", "SPII", "IMAGE_SAFETY"].includes(finishReason) || data.promptFeedback?.blockReason) {
      throw new ProviderError(`Gemini blocked this response (${data.promptFeedback?.blockReason ?? finishReason}). Adjust the request and try again.`, 400, false, { provider: "gemini", model: request.model });
    }

    const content = parts.filter((part) => typeof part.text === "string" && !part.thought).map((part) => part.text).join("");
    if (!calls.length && content.trim()) {
      const previousAssistantCall = request.messages.some((message) => message.role === "assistant" && rawFunctionCalls(message.replay).length > 0);
      const previousToolResponse = request.messages.some((message) => message.role === "tool");
      if (previousAssistantCall && previousToolResponse) markCompatibility(key, request.model);
    }
    if (!calls.length && !content.trim()) {
      const block = data.promptFeedback?.blockReason;
      throw new ProviderError(`Gemini returned no usable output (${block ?? finishReason}). Check the prompt and selected model.`, 502, true, { provider: "gemini", model: request.model });
    }
    return {
      content,
      toolCalls: calls,
      replay: turn ?? { role: "model", parts },
      modelStage: data.modelStage,
      modelVersion: data.modelVersion,
    };
  },
};
