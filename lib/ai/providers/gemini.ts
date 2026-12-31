import "server-only";
import { createHash } from "node:crypto";
import { providerFetch, ProviderError } from "./http";
import type { AgentMessage, AIProviderAdapter, ProviderRequest } from "./types";

const base = "https://generativelanguage.googleapis.com/v1beta";
const headers = (key: string) => ({ "x-goog-api-key": key, "content-type": "application/json" });
const PROBE_NAME = "dokter_repo_function_check";
const CACHE_TTL = 10 * 60_000;
const cache = new Map<string, { expiresAt: number; models: string[] }>();
const pendingDiscovery = new Map<string, Promise<string[]>>();
const MAX_MODELS_TO_VERIFY = 4;

type Part = {
  text?: string;
  thought?: boolean;
  thoughtSignature?: string;
  functionCall?: { id?: string; name: string; args?: Record<string, unknown> };
  [key: string]: unknown;
};
type GeminiModel = {
  name?: string;
  baseModelId?: string;
  supportedGenerationMethods?: string[];
  description?: string;
};
type GeminiResponse = {
  candidates?: Array<{ content?: { role?: string; parts?: Part[] }; finishReason?: string }>;
  promptFeedback?: { blockReason?: string };
  modelStage?: string;
  modelStatus?: { modelStage?: string };
  modelVersion?: string;
  responseId?: string;
};

export function apiModelId(model: GeminiModel) {
  // Some current stable base-model entries omit baseModelId and only expose
  // `name: "models/<model-id>"`. The name field is still the canonical model
  // resource returned by models.list, so use it as a safe fallback.
  const candidates = [model.baseModelId, model.name];
  for (const candidate of candidates) {
    if (typeof candidate !== "string" || !candidate.trim()) continue;
    const id = candidate.trim().replace(/^models\//, "");
    if (/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id)) return id;
  }
  return undefined;
}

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

function isSpecializedModel(model: string) {
  return /(embedding|imagen|veo|tts|audio|live|aqa|robotics|chirp|transcri|image-generation|computer-use|(?:^|[-_])image(?:[-_]|$))/i.test(model);
}

function isPreviewModel(model: string) {
  return /(preview|experimental|(?:^|[-_])exp(?:[-_]|$)|alpha|beta)/i.test(model);
}

function requiresThoughtSignature(model: string) {
  const major = Number(model.match(/^gemini-(\d+)/i)?.[1] ?? 0);
  return major >= 3;
}

function stageOf(data: GeminiResponse, model: string) {
  if (isPreviewModel(model)) return "PREVIEW";
  // Gemini API responses do not always expose lifecycle metadata. Honor it
  // when present, but never infer stability from an absent status field.
  const stageValue = data.modelStatus?.modelStage ?? data.modelStage;
  const stage = typeof stageValue === "string" ? stageValue.toUpperCase() : "";
  if (["DEPRECATED", "LEGACY", "RETIRED"].includes(stage)) return stage;
  if (["PREVIEW", "EXPERIMENTAL", "UNSTABLE_EXPERIMENTAL"].includes(stage)) return stage;
  if (stage === "STABLE") return "STABLE";
  return "UNKNOWN";
}

export async function probeGeminiFunctionCalling(
  model: string,
  key: string,
  policy?: { timeoutMs?: number; maxRetries?: number },
) {
  const userMessage: AgentMessage = {
    role: "user",
    content: "Call the supplied function exactly once with an empty object, then use its result to reply OK.",
  };
  const first = await generateRaw(model, {
    model,
    messages: [userMessage],
    tools: [{ name: PROBE_NAME, description: "Verifies the function-calling interface.", parameters: { type: "object", properties: {} } }],
    toolChoice: "required",
  }, key, policy);
  const candidate = first.candidates?.[0];
  const replay = candidate?.content;
  const parts = replay?.parts ?? [];
  const calls = parts.flatMap((part) => part.functionCall ? [part.functionCall] : []);
  const firstFinishReason = candidate?.finishReason ?? "no candidate";
  const invalidFinishReasons = new Set([
    "MALFORMED_FUNCTION_CALL",
    "UNEXPECTED_TOOL_CALL",
    "TOO_MANY_TOOL_CALLS",
    "MISSING_THOUGHT_SIGNATURE",
    "MALFORMED_RESPONSE",
    "SAFETY",
    "RECITATION",
    "BLOCKLIST",
    "PROHIBITED_CONTENT",
    "SPII",
    "IMAGE_SAFETY",
  ]);
  const stage = stageOf(first, model);
  const signature = parts.find((part) => part.functionCall)?.thoughtSignature;
  const hasSignature = !requiresThoughtSignature(model) || (typeof signature === "string" && signature.length > 0);
  const ids = calls.flatMap((call) => typeof call.id === "string" ? [call.id] : []);
  const uniqueIds = new Set(ids).size === ids.length;

  if (calls.length === 0 || calls.some((call) => call.name !== PROBE_NAME) || !hasSignature || !uniqueIds ||
    invalidFinishReasons.has(firstFinishReason) ||
    ["DEPRECATED", "LEGACY", "RETIRED", "PREVIEW", "EXPERIMENTAL", "UNSTABLE_EXPERIMENTAL"].includes(stage)) {
    return {
      ok: false,
      modelStage: stage,
      detail: `The model did not return a compatible function-call turn (${candidate?.finishReason ?? "no candidate"}).`,
    };
  }

  // Complete the full tool round-trip. Keep the original model Content object
  // intact (including opaque thought signatures) and answer every parallel call
  // once, in the same order and with the original call IDs.
  const second = await generateRaw(model, {
    model,
    messages: [
      userMessage,
      { role: "assistant", content: "", replay },
      ...calls.map((call, index) => ({
        role: "tool" as const,
        content: "OK",
        toolCallId: call.id ?? `probe-call-${index}`,
        toolName: call.name,
      })),
    ],
  }, key, policy);
  const secondCandidate = second.candidates?.[0];
  const finalParts = secondCandidate?.content?.parts ?? [];
  const finalText = finalParts.filter((part) => typeof part.text === "string" && !part.thought).map((part) => part.text).join("").trim();
  const unfinishedCalls = finalParts.some((part) => Boolean(part.functionCall));
  if (!finalText || unfinishedCalls || invalidFinishReasons.has(secondCandidate?.finishReason ?? "no candidate")) {
    return {
      ok: false,
      modelStage: stage,
      detail: `The model called the function but did not complete the follow-up response (${second.candidates?.[0]?.finishReason ?? "empty response"}).`,
    };
  }
  return { ok: true, modelStage: stage, detail: "Text generation, function calling, thought-signature replay and function-response continuation all passed." };
}

async function discoverModelsUncached(key: string) {
  const cacheKey = createHash("sha256").update(key).digest("hex");
  const cached = cache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return [...cached.models];

  const discovered: GeminiModel[] = [];
  let pageToken: string | undefined;
  let pageCount = 0;
  do {
    const query = new URLSearchParams({ pageSize: "100" });
    if (pageToken) query.set("pageToken", pageToken);
    const page = await providerFetch(`${base}/models?${query.toString()}`, { headers: headers(key) }, { provider: "gemini" });
    if (Array.isArray(page.models)) discovered.push(...page.models as GeminiModel[]);
    pageToken = typeof page.nextPageToken === "string" && page.nextPageToken ? page.nextPageToken : undefined;
    pageCount++;
    if (pageCount >= 20 && pageToken) {
      throw new ProviderError("Gemini returned too many model-list pages; narrow the provider catalog and try again.", 502, true, { provider: "gemini" });
    }
  } while (pageToken);

  const candidates = [...new Set(discovered
    .filter((item) => item.supportedGenerationMethods?.includes("generateContent"))
    .filter((item) => {
      const id = apiModelId(item);
      if (!id) return false;
      const name = item.name ?? "";
      const description = item.description ?? "";
      // Gemma is a separate model family and is not accepted by the
      // repository-tool registry; do not spend probe requests on it.
      return /^gemini-/i.test(id) && !isSpecializedModel(id) && !isSpecializedModel(name) &&
        !isPreviewModel(id) && !isPreviewModel(name) && !/\b(?:preview|experimental)\b/i.test(description) &&
        // Google has deprecated 3.5 Flash; its alias routes to 3.6 with
        // breaking API behavior, so do not offer it as an independent choice.
        !/^gemini-3\.5-flash(?:-|$)/.test(id);
    })
    .map(apiModelId)
    .filter((id): id is string => Boolean(id)))].slice(0, MAX_MODELS_TO_VERIFY);

  const compatible: Array<{ id: string; stable: boolean }> = [];
  for (let offset = 0; offset < candidates.length; offset += 4) {
    const batch = candidates.slice(offset, offset + 4);
    const results = await Promise.all(batch.map(async (id) => {
      try {
        const probe = await probeGeminiFunctionCalling(id, key, { timeoutMs: 12_000, maxRetries: 1 });
        if (!probe.ok) return null;
        return { id, stable: probe.modelStage === "STABLE" };
      } catch (error) {
        if (error instanceof ProviderError && (error.retryable || error.status === 401)) throw error;
        // A 400/403/404 for an individual model means it is not compatible
        // or not exposed to this project; continue probing other model entries.
        return null;
      }
    }));
    compatible.push(...results.filter((item): item is { id: string; stable: boolean } => item !== null));
  }

  const stable = compatible.filter((item) => item.stable).map((item) => item.id);
  const unknownStage = compatible.filter((item) => !item.stable).map((item) => item.id);
  const ordered = [...stable, ...unknownStage];
  const now = Date.now();
  for (const [keyHash, item] of cache) if (item.expiresAt <= now) cache.delete(keyHash);
  while (cache.size >= 100) {
    const oldest = cache.keys().next().value;
    if (!oldest) break;
    cache.delete(oldest);
  }
  cache.set(cacheKey, { expiresAt: now + CACHE_TTL, models: ordered });
  return ordered;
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
  return probeGeminiFunctionCalling(model, key);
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
