import "server-only";
import { createHash } from "node:crypto";
import { adapters, pickDefault, priority, toolCapable, type Usable } from "./providers/registry";
import { ProviderError } from "./providers/http";
import type { AgentMessage, ToolSpec } from "./providers/types";

const CATALOG_TTL = 5 * 60_000;
const catalogCache = new Map<string, { expiresAt: number; models: string[] }>();
const catalogPending = new Map<string, Promise<string[]>>();
const compatibilityTool: ToolSpec = {
  name: "dokter_repo_tool_compatibility_check",
  description: "A no-side-effect compatibility probe. Do not perform any other action.",
  parameters: { type: "object", properties: {} },
};

async function supportsToolRoundTrip(provider: Usable, model: string, key: string) {
  // Gemini's own catalog already performs its full function-call/signature probe.
  if (provider === "gemini") return true;
  const initial: AgentMessage[] = [{
    role: "user",
    content: "Call the supplied compatibility function exactly once with an empty object, then reply OK after receiving its result.",
  }];
  const first = await adapters[provider].generate({ model, messages: initial, tools: [compatibilityTool], toolChoice: "required" }, key);
  if (first.toolCalls.length !== 1 || first.toolCalls[0].name !== compatibilityTool.name ||
      !first.toolCalls[0].id || first.toolCalls[0].arguments === null || typeof first.toolCalls[0].arguments !== "object") {
    return false;
  }
  const replay: AgentMessage[] = [
    ...initial,
    { role: "assistant", content: first.content, replay: first.replay },
    { role: "tool", content: "OK", toolCallId: first.toolCalls[0].id, toolName: first.toolCalls[0].name },
  ];
  const second = await adapters[provider].generate({ model, messages: replay, tools: [compatibilityTool] }, key);
  return Boolean(second.content.trim()) && second.toolCalls.length === 0;
}

/** Discover and verify model IDs; cache by a one-way key digest, never by the key itself. */
export const listToolModels = async (provider: Usable, key: string) => {
  const digest = createHash("sha256").update(`${provider}\0${key}`).digest("hex");
  const cacheKey = `${provider}:${digest}`;
  const cached = catalogCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return [...cached.models];
  if (cached) catalogCache.delete(cacheKey);

  const pending = catalogPending.get(cacheKey);
  if (pending) return [...await pending];

  const task = (async () => {
  const listed = await adapters[provider].listModels(key);
  const candidates = [...new Set(listed.filter((model) => typeof model === "string" && toolCapable[provider].test(model)))];
  const models: string[] = [];
  // Bounded concurrency keeps discovery from creating a burst against providers.
  for (let offset = 0; offset < candidates.length; offset += 3) {
    const batch = candidates.slice(offset, offset + 3);
    const result = await Promise.all(batch.map(async (model) => {
      try {
        return await supportsToolRoundTrip(provider, model, key) ? model : null;
      } catch (error) {
        // A model-specific 4xx means this model cannot be used by this key.
        // Authentication and retryable errors are provider-wide and remain visible.
        if (error instanceof ProviderError && (error.status === 401 || error.retryable)) throw error;
        return null;
      }
    }));
    models.push(...result.filter((model): model is string => model !== null));
  }

  const now = Date.now();
  for (const [existingKey, value] of catalogCache) if (value.expiresAt <= now) catalogCache.delete(existingKey);
  while (catalogCache.size >= 100) {
    const oldest = catalogCache.keys().next().value;
    if (!oldest) break;
    catalogCache.delete(oldest);
  }
  catalogCache.set(cacheKey, { expiresAt: now + CATALOG_TTL, models });
  return [...models];
  })();
  catalogPending.set(cacheKey, task);
  try {
    return [...await task];
  } finally {
    if (catalogPending.get(cacheKey) === task) catalogPending.delete(cacheKey);
  }
};

/** Resolve a model for one explicit provider without ever substituting another provider or model. */
export function resolveManualModel(provider: Usable, requestedModel: string, available: string[]) {
  if (requestedModel === "auto") {
    const selected = pickDefault(provider, available);
    if (!selected) throw new ProviderError(`No tool-compatible ${provider} model is available for this API key.`, 422, false, { provider });
    return selected;
  }
  if (!available.includes(requestedModel)) {
    throw new ProviderError(`The explicitly selected ${provider} model (${requestedModel}) is not currently tool-compatible or available. Choose a discovered model; no fallback was attempted.`, 404, false, { provider, model: requestedModel });
  }
  return requestedModel;
}

function withProviderContext(error: unknown, provider: Usable, model?: string) {
  if (error instanceof ProviderError) {
    return new ProviderError(
      `${provider}${model ? ` (${model})` : ""}: ${error.message}`,
      error.status,
      error.retryable,
      { provider, model, requestId: error.requestId, reason: error.reason },
    );
  }
  return error;
}

/** Automatic routing only falls back for retryable failures; explicit models never use this function. */
export async function routeAuto<T>(
  keys: Partial<Record<Usable, string>>,
  run: (provider: Usable, model: string, key: string) => Promise<T>,
): Promise<T> {
  let configured = 0;
  let lastRetryable: ProviderError | undefined;
  const providersWithoutModels: string[] = [];
  for (const provider of priority) {
    const key = keys[provider];
    if (!key) continue;
    configured++;
    let models: string[];
    try {
      models = await listToolModels(provider, key);
    } catch (error) {
      if (!(error instanceof ProviderError) || !error.retryable) throw withProviderContext(error, provider);
      lastRetryable = withProviderContext(error, provider) as ProviderError;
      continue;
    }
    const model = pickDefault(provider, models);
    if (!model) {
      providersWithoutModels.push(`${provider}: no model passed the repository tool-calling compatibility check`);
      continue;
    }
    try {
      return await run(provider, model, key);
    } catch (error) {
      if (!(error instanceof ProviderError) || !error.retryable) throw withProviderContext(error, provider, model);
      lastRetryable = withProviderContext(error, provider, model) as ProviderError;
    }
  }

  if (lastRetryable) throw lastRetryable;
  if (!configured) throw new ProviderError("No provider API key is saved. Add a provider key in Settings first.", 400);
  const detail = providersWithoutModels.length ? ` Details: ${providersWithoutModels.join("; ")}.` : "";
  throw new ProviderError(`No configured provider exposes a compatible model for repository tools.${detail} Check model access, API availability, and provider settings.`, 422);
}
