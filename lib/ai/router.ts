import "server-only";
import { adapters, pickDefault, priority, toolCapable, type Usable } from "./providers/registry";
import { ProviderError } from "./providers/http";

export const listToolModels = async (provider: Usable, key: string) => {
  const listed = await adapters[provider].listModels(key);
  return listed.filter((model) => toolCapable[provider].test(model));
};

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
    if (!model) continue;
    try {
      return await run(provider, model, key);
    } catch (error) {
      if (!(error instanceof ProviderError) || !error.retryable) throw withProviderContext(error, provider, model);
      lastRetryable = withProviderContext(error, provider, model) as ProviderError;
    }
  }

  if (lastRetryable) throw lastRetryable;
  if (!configured) throw new ProviderError("No provider API key is saved. Add a provider key in Settings first.", 400);
  throw new ProviderError("No configured provider exposes a compatible model for repository tools. Check the provider's model access and settings.", 422);
}
