import "server-only";
import { ProviderError } from "@/lib/ai/providers/http";

export async function gh(token: string, path: string, init: RequestInit = {}) {
  const res = await fetch(`https://api.github.com${path}`, {
    ...init,
    headers: { ...(init.headers as Record<string, string> | undefined), authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", ...(init.body ? { "content-type": "application/json" } : {}) },
    cache: "no-store", signal: AbortSignal.timeout(20_000),
  }).catch(() => { throw new ProviderError("GitHub is unreachable", 504); });
  if (res.ok) {
    if (res.status === 204) return null;
    const text = await res.text();
    return text ? JSON.parse(text) : null;
  }
  if (res.status === 401) throw new ProviderError("GitHub session expired. Connect GitHub again.", 409);
  if (res.status === 429 || res.headers.has("retry-after") || res.headers.get("x-ratelimit-remaining") === "0") throw new ProviderError("GitHub rate limit reached. Try again later.", 429);
  if (res.status === 403) {
    const method = (init.method ?? "GET").toUpperCase();
    if (path.startsWith("/user/installations/") && path.includes("/repositories")) {
      throw new ProviderError("GitHub denied access to the App's repository list. Check that the GitHub App has Metadata: Read-only permission and is installed for this account.", 403);
    }
    if (path.startsWith("/repos/") && method === "GET") {
      throw new ProviderError("GitHub denied repository read access. Check that the App has Contents: Read access and that this repository is selected in the installation.", 403);
    }
    if (path.startsWith("/repos/") && /\/pulls(?:[/?]|$)/.test(path) && method !== "GET") {
      throw new ProviderError("GitHub denied pull request creation. Check that the App has Pull requests: Read and write access.", 403);
    }
    if (path.startsWith("/repos/")) {
      throw new ProviderError("GitHub denied repository write access. Check that the App has Contents: Read and write access and that this repository is selected in the installation.", 403);
    }
    throw new ProviderError("GitHub refused the request. Check the App installation and its requested permissions.", 403);
  }
  if (res.status === 422) throw new ProviderError(`GitHub rejected the request: ${(await res.json().catch(() => ({}))).message ?? "validation failed"}`, 422);
  if (res.status === 404 || res.status === 409) throw new ProviderError("Not found, empty, or not accessible to the app", 404);
  throw new ProviderError(`GitHub request failed (${res.status})`, 502);
}
