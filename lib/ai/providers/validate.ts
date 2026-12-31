import "server-only";
import type { ProviderId } from "./types";

const endpoints: Record<ProviderId, (key: string) => [string, Record<string, string>]> = {
  gemini: (key) => ["https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite", { "x-goog-api-key": key }],
  openai: (key) => ["https://api.openai.com/v1/models", { authorization: `Bearer ${key}` }],
  anthropic: (key) => ["https://api.anthropic.com/v1/models?limit=1", { "x-api-key": key, "anthropic-version": "2023-06-01" }],
  deepseek: (key) => ["https://api.deepseek.com/models", { authorization: `Bearer ${key}` }],
};

/** Authentication check only; this does not certify generation or tool-calling support. */
export async function validateKey(provider: ProviderId, key: string) {
  const [url, headers] = endpoints[provider](key);
  try {
    const response = await fetch(url, { headers, cache: "no-store", signal: AbortSignal.timeout(10_000) });
    if (response.ok) return "ok" as const;
    if (response.status === 401) return "invalid" as const;
    if (response.status === 403) return "forbidden" as const;
    return "unavailable" as const;
  } catch {
    return "unavailable" as const;
  }
}
