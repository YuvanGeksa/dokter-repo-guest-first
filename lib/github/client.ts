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
    const acceptedPermissions = res.headers.get("x-accepted-github-permissions")?.trim();
    if (acceptedPermissions) {
      throw new ProviderError(
        `GitHub denied this ${method} request. The API reports these required GitHub App permissions: ${acceptedPermissions}. Update the app's Repository permissions, save the change, and approve the permission update for the existing installation. Also confirm the repository is selected in that installation.`,
        403,
      );
    }
    if (path.startsWith("/user/installations/") && path.includes("/repositories")) {
      throw new ProviderError("GitHub denied access to the App's repository list. Check that the GitHub App has Metadata: Read-only permission and is installed for this account.", 403);
    }
    if (path.startsWith("/repos/") && /\/pulls(?:[/?]|$)/.test(path)) {
      throw new ProviderError(`GitHub denied pull request ${method.toLowerCase()} access. Grant the GitHub App Pull requests: ${method === "GET" ? "Read-only" : "Read and write"} permission, save the change, and approve the permission update for the existing installation.`, 403);
    }
    if ((path.startsWith("/repos/") && /\/issues(?:[/?]|$)/.test(path)) || path.startsWith("/search/issues")) {
      throw new ProviderError(`GitHub denied issue ${method.toLowerCase()} access. Grant the GitHub App Issues: ${method === "GET" ? "Read-only" : "Read and write"} permission, save the change, and approve the permission update for the existing installation.`, 403);
    }
    if (path.startsWith("/repos/") && /\/(?:contents|git\/(?:trees|blobs|commits|refs)|branches|commits)(?:[/?]|$)/.test(path)) {
      throw new ProviderError(
        `GitHub denied repository ${method.toLowerCase()} access. Check that the App has Contents: ${method === "GET" ? "Read access" : "Read and write"} permission and that this repository is selected in the installation.`,
        403,
      );
    }
    if (path.startsWith("/repos/")) {
      throw new ProviderError(`GitHub denied this repository ${method.toLowerCase()} request. Check the app's required repository permission and confirm that the permission update was approved for this installation.`, 403);
    }
    throw new ProviderError("GitHub refused the request. Check the App installation and its requested permissions.", 403);
  }
  if (res.status === 422) {
    const message = (await res.json().catch(() => ({}))).message ?? "validation failed";
    const safePath = path.split("?")[0].replace(/[^A-Za-z0-9_./-]/g, "");
    throw new ProviderError(`GitHub validation failed for ${((init.method ?? "GET").toUpperCase())} ${safePath}: ${String(message).slice(0, 240)}`, 422);
  }
  if (res.status === 404 || res.status === 409) throw new ProviderError("Not found, empty, or not accessible to the app", 404);
  throw new ProviderError(`GitHub request failed (${res.status})`, 502);
}
