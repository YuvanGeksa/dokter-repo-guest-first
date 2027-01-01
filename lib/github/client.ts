import "server-only";
import { ProviderError } from "@/lib/ai/providers/http";

export type GitHubResponse<T = unknown> = {
  data: T;
  headers: Headers;
  status: number;
};

function redact(value: unknown, token: string) {
  if (typeof value !== "string") return "";
  let text = value.replace(/[\r\n\t]+/g, " ").trim().slice(0, 600);
  if (token.length >= 4) text = text.replaceAll(token, "[redacted]");
  return text
    .replace(/\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, "[redacted]")
    .replace(/\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, "[redacted]")
    .replace(/\bBearer\s+\S+/gi, "Bearer [redacted]");
}

function safeEndpoint(path: string) {
  return path.split("?")[0].replace(/[^A-Za-z0-9_./-]/g, "").slice(0, 180);
}

function requestId(headers: Headers) {
  const value = headers.get("x-github-request-id") ?? headers.get("x-request-id");
  return value && /^[A-Za-z0-9:._-]{1,100}$/.test(value) ? value : undefined;
}

function errorDetails(payload: unknown, token: string) {
  if (!payload || typeof payload !== "object") return { message: "GitHub returned an unexpected error.", errors: "" , documentationUrl: "" };
  const item = payload as Record<string, unknown>;
  const errors = Array.isArray(item.errors) ? item.errors : item.errors ? [item.errors] : [];
  const details = errors.map((entry) => {
    if (typeof entry === "string") return redact(entry, token);
    if (!entry || typeof entry !== "object") return "";
    const record = entry as Record<string, unknown>;
    return [
      ...(typeof record.resource === "string" ? [`resource=${redact(record.resource, token)}`] : []),
      ...(typeof record.field === "string" ? [`field=${redact(record.field, token)}`] : []),
      ...(typeof record.code === "string" ? [`code=${redact(record.code, token)}`] : []),
      ...(typeof record.message === "string" ? [`message=${redact(record.message, token)}`] : []),
    ].join(" ");
  }).filter(Boolean).slice(0, 5).join("; ");
  const documentationUrl = typeof item.documentation_url === "string" && /^https:\/\/docs\.github\.com\//.test(item.documentation_url)
    ? item.documentation_url
    : "";
  return {
    message: redact(item.message, token) || "GitHub returned an unexpected error.",
    errors: details,
    documentationUrl,
  };
}

function withRequestId(message: string, headers: Headers) {
  const id = requestId(headers);
  return id ? `${message} GitHub request ID: ${id}.` : message;
}

export async function ghWithMeta<T = unknown>(token: string, path: string, init: RequestInit = {}): Promise<GitHubResponse<T>> {
  const method = (init.method ?? "GET").toUpperCase();
  const endpoint = safeEndpoint(path);
  const headers = new Headers(init.headers);
  headers.set("authorization", `Bearer ${token}`);
  headers.set("accept", "application/vnd.github+json");
  headers.set("x-github-api-version", "2022-11-28");
  if (init.body && !headers.has("content-type")) headers.set("content-type", "application/json");
  const timeoutSignal = AbortSignal.timeout(20_000);
  const signal = init.signal ? AbortSignal.any([init.signal, timeoutSignal]) : timeoutSignal;
  const res = await fetch(`https://api.github.com${path}`, {
    ...init,
    headers,
    cache: "no-store",
    signal,
  }).catch((error: unknown) => {
    if (init.signal?.aborted) throw new ProviderError("GitHub request was cancelled before completion.", 499);
    if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) {
      throw new ProviderError(`GitHub request ${method} ${endpoint} timed out after 20 seconds.`, 504, true);
    }
    throw new ProviderError("GitHub is unreachable. Check network access and try again.", 504, true);
  });

  if (res.ok) {
    let data: unknown = null;
    if (res.status !== 204) {
      let text: string;
      try { text = await res.text(); }
      catch { throw new ProviderError(`GitHub response body could not be read for ${method} ${endpoint}.`, 502, true); }
      if (text) {
        try { data = JSON.parse(text); }
        catch { throw new ProviderError(`GitHub returned invalid JSON for ${method} ${endpoint}.`, 502); }
      }
    }
    return { data: data as T, headers: res.headers, status: res.status };
  }

  const payload = await res.clone().json().catch(() => null);
  const parsed = errorDetails(payload, token);
  const requestSuffix = requestId(res.headers) ? ` GitHub request ID: ${requestId(res.headers)}.` : "";
  const detail = parsed.errors ? ` Details: ${parsed.errors}.` : "";
  const doc = parsed.documentationUrl ? ` Documentation: ${parsed.documentationUrl}.` : "";

  if (res.status === 401) {
    throw new ProviderError(withRequestId("GitHub returned HTTP 401: the user authorization is expired or revoked. Reconnect GitHub to continue.", res.headers), 401);
  }
  if (res.status === 429 || res.headers.get("x-ratelimit-remaining") === "0" ||
      (res.status === 403 && (res.headers.has("retry-after") || /rate limit|secondary rate/i.test(parsed.message)))) {
    throw new ProviderError(withRequestId(`GitHub rate limit reached for ${method} ${endpoint}. ${parsed.message} Try again after the reset window.`, res.headers), 429);
  }
  if (res.status === 403) {
    const acceptedPermissions = redact(res.headers.get("x-accepted-github-permissions"), token);
    if (acceptedPermissions) {
      throw new ProviderError(withRequestId(
        `GitHub denied ${method} ${endpoint} (HTTP 403). Required GitHub App permissions reported by the API: ${acceptedPermissions}. Update the app's Repository permissions, save the change, and approve the permission update for the existing installation. Confirm the repository is selected in that installation.${detail}${doc}`,
        res.headers,
      ), 403);
    }
    if (path.startsWith("/user/installations/") && path.includes("/repositories")) {
      throw new ProviderError(withRequestId("GitHub denied access to the App's repository list. Check that the GitHub App has Metadata: Read-only permission and is installed for this account.", res.headers), 403);
    }
    if (path.startsWith("/repos/") && /\/pulls(?:[/?]|$)/.test(path)) {
      throw new ProviderError(withRequestId(`GitHub denied pull request ${method.toLowerCase()} access. Grant the GitHub App Pull requests: ${method === "GET" ? "Read-only" : "Read and write"} permission, save the change, and approve the permission update for the existing installation.${detail}${doc}`, res.headers), 403);
    }
    if ((path.startsWith("/repos/") && /\/issues(?:[/?]|$)/.test(path)) || path.startsWith("/search/issues")) {
      throw new ProviderError(withRequestId(`GitHub denied issue ${method.toLowerCase()} access. Grant the GitHub App Issues: ${method === "GET" ? "Read-only" : "Read and write"} permission, save the change, and approve the permission update for the existing installation.${detail}${doc}`, res.headers), 403);
    }
    if (path.startsWith("/repos/") && /\/(?:contents|git\/(?:trees|blobs|commits|refs)|branches|commits)(?:[/?]|$)/.test(path)) {
      throw new ProviderError(withRequestId(
        `GitHub denied repository ${method.toLowerCase()} access. Check that the App has Contents: ${method === "GET" ? "Read access" : "Read and write"} permission and that this repository is selected in the installation.${detail}${doc}`,
        res.headers,
      ), 403);
    }
    if (path.startsWith("/repos/")) {
      throw new ProviderError(withRequestId(`GitHub denied this repository ${method.toLowerCase()} request. Check the app's required repository permission and confirm that the permission update was approved for this installation.${detail}${doc}`, res.headers), 403);
    }
    throw new ProviderError(withRequestId(`GitHub refused ${method} ${endpoint} (HTTP 403). ${parsed.message}${detail}${doc}`, res.headers), 403);
  }
  if (res.status === 422) {
    throw new ProviderError(
      `GitHub validation failed for ${method} ${endpoint} (HTTP 422): ${parsed.message}.${detail}${doc}${requestSuffix}`,
      422,
    );
  }
  if (res.status === 404) {
    throw new ProviderError(withRequestId(`GitHub resource ${method} ${endpoint} was not found or is not accessible to this installation (HTTP 404).`, res.headers), 404);
  }
  if (res.status === 409) {
    throw new ProviderError(withRequestId(`GitHub reported a conflict for ${method} ${endpoint} (HTTP 409): ${parsed.message}`, res.headers), 409);
  }
  throw new ProviderError(withRequestId(`GitHub request ${method} ${endpoint} failed (HTTP ${res.status}): ${parsed.message}${detail}${doc}`, res.headers), 502);
}

export async function gh<T = unknown>(token: string, path: string, init: RequestInit = {}): Promise<T> {
  return (await ghWithMeta<T>(token, path, init)).data;
}
