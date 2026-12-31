import "server-only";

export type ProviderErrorContext = {
  provider?: string;
  model?: string;
  requestId?: string;
  reason?: string;
};

export class ProviderError extends Error {
  readonly provider?: string;
  readonly model?: string;
  readonly requestId?: string;
  readonly reason?: string;

  constructor(
    message: string,
    readonly status: number,
    readonly retryable = false,
    context: ProviderErrorContext = {},
  ) {
    super(message);
    this.name = "ProviderError";
    this.provider = context.provider;
    this.model = context.model;
    this.requestId = context.requestId;
    this.reason = context.reason;
  }
}

function safeText(value: unknown, secrets: string[]) {
  if (typeof value !== "string") return "";
  let text = value.replace(/[\r\n\t]+/g, " ").trim().slice(0, 600);
  for (const secret of secrets) {
    if (secret.length >= 4) text = text.replaceAll(secret, "[redacted]");
  }
  return text
    .replace(/\bAIza[\w-]{20,}\b/g, "[redacted]")
    .replace(/\b(?:sk|sk-ant|sk-proj)-[A-Za-z0-9_-]{12,}\b/g, "[redacted]")
    .replace(/\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, "[redacted]")
    .replace(/\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, "[redacted]")
    .replace(/\bBearer\s+\S+/gi, "Bearer [redacted]");
}

function headerSecrets(headers: HeadersInit | undefined) {
  const values: string[] = [];
  new Headers(headers).forEach((value, name) => {
    if (/authorization|api-key|api_key|token/i.test(name)) {
      const secret = value.replace(/^Bearer\s+/i, "").trim();
      if (secret) values.push(secret);
    }
  });
  return values;
}

function readErrorPayload(payload: unknown, secrets: string[]) {
  if (!payload || typeof payload !== "object") return { message: "", reason: "" };
  const root = payload as Record<string, unknown>;
  const error = root.error && typeof root.error === "object"
    ? root.error as Record<string, unknown>
    : root;
  const details = Array.isArray(error.details) ? error.details : [];
  const legacyErrors = Array.isArray(error.errors) ? error.errors : [];
  const reasonValue = details.map((item) => item && typeof item === "object" ? (item as Record<string, unknown>).reason : undefined)
    .concat(legacyErrors.map((item) => item && typeof item === "object" ? (item as Record<string, unknown>).reason : undefined))
    .find((item) => typeof item === "string");
  return {
    message: safeText(error.message, secrets),
    reason: safeText(reasonValue ?? error.status ?? error.code ?? error.type, secrets),
  };
}

function requestIdentifier(headers: Headers, secrets: string[]) {
  for (const key of ["x-request-id", "request-id", "x-goog-request-id", "x-amzn-requestid", "x-cloud-trace-context"]) {
    const value = headers.get(key);
    const safe = safeText(value, secrets);
    if (safe && /^[A-Za-z0-9._:/=-]{1,160}$/.test(safe)) return safe;
  }
  return undefined;
}

function statusMessage(status: number, upstream: string, reason: string) {
  const detail = upstream ? ` Provider detail: ${upstream}` : "";
  const code = reason ? ` (${reason})` : "";
  switch (status) {
    case 400:
      return `The provider rejected this request (HTTP 400)${code}. Check the selected model and its request/function-calling compatibility.${detail}`;
    case 401:
      return `The provider could not authenticate this API key (HTTP 401). Re-enter the key in Settings.${detail}`;
    case 403:
      return `The provider denied permission for this API key or project (HTTP 403). Check that the API is enabled and that this key or project is permitted to use the selected model.${detail}`;
    case 404:
      return `The selected provider model or endpoint was not found (HTTP 404). Refresh the model list and choose an available model.${detail}`;
    case 408:
    case 504:
      return `The provider request timed out (HTTP ${status}). Try again; automatic routing may use another provider.${detail}`;
    case 429:
      return `The provider quota or rate limit was reached (HTTP 429). Check billing, usage limits, and retry-after guidance.${detail}`;
    default:
      if (status >= 500) return `The provider service failed temporarily (HTTP ${status}). Try again; automatic routing may use another provider.${detail}`;
      return `The provider rejected the request (HTTP ${status})${code}.${detail}`;
  }
}

function retryDelay(response: Response | undefined, attempt: number) {
  const retryAfter = response?.headers.get("retry-after");
  if (retryAfter) {
    const seconds = Number(retryAfter);
    const parsed = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(retryAfter) - Date.now();
    if (Number.isFinite(parsed) && parsed >= 0) return parsed <= 8_000 ? parsed : null;
  }
  const ceiling = Math.min(4_000, 500 * 2 ** attempt);
  return Math.floor(ceiling * (0.65 + Math.random() * 0.7));
}

export async function providerFetch(
  url: string,
  init: RequestInit,
  context: ProviderErrorContext = {},
  policy: { timeoutMs?: number; maxRetries?: number } = {},
) {
  const secrets = headerSecrets(init.headers);
  const retryStatuses = new Set([408, 429, 500, 502, 503, 504]);
  const maxRetries = Math.max(0, Math.min(2, policy.maxRetries ?? 2));
  const timeoutMs = Math.max(1_000, Math.min(40_000, policy.timeoutMs ?? 40_000));
  let response: Response | undefined;
  let networkError: unknown;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      response = await fetch(url, {
        ...init,
        cache: "no-store",
        signal: AbortSignal.timeout(timeoutMs),
      });
      networkError = undefined;
    } catch (error) {
      networkError = error;
      response = undefined;
    }

    const retryable = response ? retryStatuses.has(response.status) : true;
    if (attempt >= maxRetries || !retryable) break;
    const delay = retryDelay(response, attempt);
    if (delay === null) break; // Retry-After exceeds the bounded retry budget.
    await new Promise((resolve) => setTimeout(resolve, delay));
  }

  if (!response) {
    const timedOut = networkError instanceof Error && (networkError.name === "TimeoutError" || /timed out|timeout/i.test(networkError.message));
    throw new ProviderError(
      timedOut
        ? `The provider request timed out after ${Math.round(timeoutMs / 1000)} seconds. Automatic routing can try another configured provider.`
        : "Could not connect to the provider. Check network or DNS access and try again.",
      timedOut ? 504 : 503,
      true,
      context,
    );
  }

  if (response.ok) {
    try {
      return await response.json();
    } catch {
      throw new ProviderError("The provider returned an invalid JSON response.", 502, true, {
        ...context,
        requestId: requestIdentifier(response.headers, secrets),
      });
    }
  }

  const payload = await response.json().catch(() => null);
  const { message, reason } = readErrorPayload(payload, secrets);
  const id = requestIdentifier(response.headers, secrets);
  const baseMessage = statusMessage(response.status, message, reason);
  const withId = id ? `${baseMessage} Request ID: ${id}.` : baseMessage;
  const retryable = retryStatuses.has(response.status);
  throw new ProviderError(withId, response.status, retryable, { ...context, requestId: id, reason: reason || undefined });
}

export function describeProviderError(error: unknown) {
  if (error instanceof ProviderError) {
    const where = [error.provider, error.model].filter(Boolean).join(" / ");
    return where ? `${where}: ${error.message}` : error.message;
  }
  return error instanceof Error ? safeText(error.message, []) || "Unexpected provider error" : "Unexpected provider error";
}
