import "server-only";

export type QuotaKind = "requests_per_minute" | "input_tokens_per_minute" | "daily_quota" | "zero_quota" | "unknown";
export type QuotaScope = "model" | "project" | "unknown";
export type ProviderQuotaInfo = {
  kind: QuotaKind;
  scope: QuotaScope;
  metric?: string;
  quotaId?: string;
  limit?: string;
  retryAfterMs?: number;
};

export type ProviderErrorContext = {
  provider?: string;
  model?: string;
  requestId?: string;
  reason?: string;
  quota?: ProviderQuotaInfo;
  /** Router fallback is separate from retrying the same HTTP request. */
  fallbackEligible?: boolean;
};

export class ProviderError extends Error {
  readonly provider?: string;
  readonly model?: string;
  readonly requestId?: string;
  readonly reason?: string;
  readonly quota?: ProviderQuotaInfo;
  readonly fallbackEligible: boolean;

  constructor(
    message: string,
    readonly status: number,
    /** Whether retrying the same provider request can plausibly succeed. */
    readonly retryable = false,
    context: ProviderErrorContext = {},
  ) {
    super(message);
    this.name = "ProviderError";
    this.provider = context.provider;
    this.model = context.model;
    this.requestId = context.requestId;
    this.reason = context.reason;
    this.quota = context.quota;
    this.fallbackEligible = context.fallbackEligible ?? retryable;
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

function getError(payload: unknown): Record<string, unknown> {
  if (!payload || typeof payload !== "object") return {};
  const root = payload as Record<string, unknown>;
  return root.error && typeof root.error === "object" ? root.error as Record<string, unknown> : root;
}

function readErrorPayload(payload: unknown, secrets: string[]) {
  const error = getError(payload);
  const details = Array.isArray(error.details) ? error.details : [];
  const legacyErrors = Array.isArray(error.errors) ? error.errors : [];
  const reasonValue = details.map((item) => item && typeof item === "object" ? (item as Record<string, unknown>).reason : undefined)
    .concat(legacyErrors.map((item) => item && typeof item === "object" ? (item as Record<string, unknown>).reason : undefined))
    .find((item) => typeof item === "string");
  return {
    message: safeText(error.message, secrets),
    reason: safeText(reasonValue ?? error.status ?? error.code ?? error.type, secrets),
    status: safeText(error.status, secrets),
  };
}

function durationMs(value: unknown): number | undefined {
  if (typeof value !== "string") return undefined;
  const match = value.trim().match(/^(\d+(?:\.\d+)?)(ms|s|m)$/i);
  if (!match) return undefined;
  const number = Number(match[1]);
  const unit = match[2].toLowerCase();
  const milliseconds = unit === "ms" ? number : unit === "m" ? number * 60_000 : number * 1_000;
  return Number.isFinite(milliseconds) && milliseconds >= 0 ? milliseconds : undefined;
}

function quotaFromPayload(payload: unknown, response: Response): ProviderQuotaInfo | undefined {
  const error = getError(payload);
  const details = Array.isArray(error.details) ? error.details : [];
  const violations: Record<string, unknown>[] = [];
  let providerRetryDelay: number | undefined;
  for (const item of details) {
    if (!item || typeof item !== "object") continue;
    const detail = item as Record<string, unknown>;
    const type = typeof detail["@type"] === "string" ? detail["@type"] as string : "";
    if (type.includes("QuotaFailure") && Array.isArray(detail.violations)) {
      for (const violation of detail.violations) {
        if (violation && typeof violation === "object") violations.push(violation as Record<string, unknown>);
      }
    }
    if (type.includes("RetryInfo")) providerRetryDelay = durationMs(detail.retryDelay);
  }

  const errorMessage = typeof error.message === "string" ? error.message : "";
  const classifyViolation = (violation?: Record<string, unknown>) => {
    const description = typeof violation?.description === "string" ? violation.description : "";
    const metric = typeof violation?.quotaMetric === "string" ? violation.quotaMetric : undefined;
    const quotaId = typeof violation?.quotaId === "string" ? violation.quotaId : undefined;
    const limitValue = violation?.quotaValue;
    const limit = typeof limitValue === "number" || typeof limitValue === "string" ? String(limitValue) : undefined;
    const dimensions = violation?.quotaDimensions && typeof violation.quotaDimensions === "object"
      ? violation.quotaDimensions as Record<string, unknown>
      : {};
    const metricText = `${metric ?? ""} ${quotaId ?? ""} ${description}`.toLowerCase();
    const zeroQuota = limit === "0" || /(?:limit|quota)[^\d]{0,12}0\b/i.test(`${errorMessage} ${description}`);
    const kind: QuotaKind = zeroQuota
      ? "zero_quota"
      : /requests?.*(?:per[_ -]?day|daily)|\brpd\b|tokens?.*(?:per[_ -]?day|daily)|\btpd\b/i.test(metricText)
        ? "daily_quota"
        : /(input.*tokens?|tokens?).*(?:per[_ -]?minute|per minute|_minute)|input_tokens_per_minute|\btpm\b/i.test(metricText)
          ? "input_tokens_per_minute"
          : /requests?.*(?:per[_ -]?minute|per minute|_minute)|requests_per_minute|\brpm\b/i.test(metricText)
            ? "requests_per_minute"
            : "unknown";
    const scope: QuotaScope = typeof dimensions.model === "string" || /per[_ -]?model/i.test(quotaId ?? "")
      ? "model"
      : typeof dimensions.project === "string" || /per[_ -]?project/i.test(quotaId ?? "")
        ? "project"
        : "unknown";
    return { kind, scope, metric, quotaId, limit };
  };
  // Google may report more than one violated quota in a single response.
  // Prefer the most restrictive classification so a zero/daily limit is not
  // mistaken for a temporary rate window just because it appeared later.
  const priority: Record<QuotaKind, number> = {
    zero_quota: 0,
    daily_quota: 1,
    input_tokens_per_minute: 2,
    requests_per_minute: 3,
    unknown: 4,
  };
  const classified = (violations.length ? violations : [undefined])
    .map((item) => classifyViolation(item))
    .sort((a, b) => priority[a.kind] - priority[b.kind]);
  const selected = classified[0];
  const { kind, scope, metric, quotaId, limit } = selected;

  const isQuotaFailure = violations.length > 0 || /quota|resource_exhausted|too many requests/i.test(`${error.status ?? ""} ${errorMessage}`);
  if (!isQuotaFailure) return undefined;

  const headerRetry = response.headers.get("retry-after");
  let retryAfterMs = providerRetryDelay;
  if (headerRetry) {
    const seconds = Number(headerRetry);
    const parsed = Number.isFinite(seconds) ? seconds * 1_000 : Date.parse(headerRetry) - Date.now();
    if (Number.isFinite(parsed) && parsed >= 0) retryAfterMs = parsed;
  }
  return { kind, scope, ...(metric ? { metric } : {}), ...(quotaId ? { quotaId } : {}), ...(limit ? { limit } : {}), ...(retryAfterMs !== undefined ? { retryAfterMs } : {}) };
}

function requestIdentifier(headers: Headers, secrets: string[]) {
  for (const key of ["x-request-id", "request-id", "x-goog-request-id", "x-amzn-requestid", "x-cloud-trace-context"]) {
    const value = headers.get(key);
    const safe = safeText(value, secrets);
    if (safe && /^[A-Za-z0-9._:/=-]{1,160}$/.test(safe)) return safe;
  }
  return undefined;
}

function statusMessage(status: number, upstream: string, reason: string, quota?: ProviderQuotaInfo) {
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
      return `The provider request timed out (HTTP ${status}). Try again; automatic routing may use another configured provider.${detail}`;
    case 429:
      if (quota?.kind === "zero_quota") {
        return `Gemini Free Tier quota is zero for the ${quota.scope === "model" ? "selected model" : quota.scope === "project" ? "Google API project" : "current quota scope (the API did not identify its scope)"}. This request will not be retried against the same quota. Check the model's active quota in Google AI Studio; billing was not enabled or changed by Dokter Repo.${detail}`;
      }
      if (quota?.kind === "daily_quota") {
        return `Gemini daily quota is exhausted for the ${quota.scope === "model" ? "selected model" : quota.scope === "project" ? "Google API project" : "current quota scope (the API did not identify its scope)"}. Repeated requests will not help until the quota resets. Check Google AI Studio for the active limit.${detail}`;
      }
      if (quota?.kind === "input_tokens_per_minute") {
        return `Gemini input-token rate limit reached for the ${quota.scope === "model" ? "selected model" : "Google API project"}. A short bounded retry may succeed after the provider's retry window.${detail}`;
      }
      if (quota?.kind === "requests_per_minute") {
        return `Gemini request-per-minute throttling detected. A short bounded retry may succeed after the provider's retry window.${detail}`;
      }
      return `The provider quota or rate limit was reached (HTTP 429). Repeated retries are suppressed unless Google reports a temporary rate-limit window.${detail}`;
    default:
      if (status >= 500) return `The provider service failed temporarily (HTTP ${status}). Try again; automatic routing may use another configured provider.${detail}`;
      return `The provider rejected the request (HTTP ${status})${code}.${detail}`;
  }
}

function retryDelay(response: Response | undefined, attempt: number, quota?: ProviderQuotaInfo) {
  const retryAfter = response?.headers.get("retry-after");
  let requested: number | undefined = quota?.retryAfterMs;
  if (retryAfter) {
    const seconds = Number(retryAfter);
    const parsed = Number.isFinite(seconds) ? seconds * 1_000 : Date.parse(retryAfter) - Date.now();
    if (Number.isFinite(parsed) && parsed >= 0) requested = parsed;
  }
  if (requested !== undefined) return requested <= 8_000 ? requested : null;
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
  const maxRetries = Math.max(0, Math.min(2, policy.maxRetries ?? 2));
  const timeoutMs = Math.max(1_000, Math.min(40_000, policy.timeoutMs ?? 40_000));
  let response: Response | undefined;
  let networkError: unknown;
  let finalPayload: unknown = null;
  let finalQuota: ProviderQuotaInfo | undefined;
  let finalReason = "";
  let finalMessage = "";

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

    if (!response) {
      if (attempt >= maxRetries) break;
      const delay = retryDelay(undefined, attempt);
      await new Promise((resolve) => setTimeout(resolve, delay ?? 0));
      continue;
    }
    if (response.ok) break;

    finalPayload = await response.clone().json().catch(() => null);
    const parsed = readErrorPayload(finalPayload, secrets);
    finalMessage = parsed.message;
    finalReason = parsed.reason;
    finalQuota = response.status === 429 ? quotaFromPayload(finalPayload, response) : undefined;
    const transientStatus = [408, 500, 502, 503, 504].includes(response.status);
    const retryableQuota = response.status === 429 && (
      finalQuota?.kind === "requests_per_minute" || finalQuota?.kind === "input_tokens_per_minute"
    );
    const retryable = transientStatus || retryableQuota;
    if (attempt >= maxRetries || !retryable) break;
    const delay = retryDelay(response, attempt, finalQuota);
    if (delay === null) break;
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

  if (finalPayload === null) finalPayload = await response.clone().json().catch(() => null);
  const parsed = readErrorPayload(finalPayload, secrets);
  const quota = finalQuota ?? (response.status === 429 ? quotaFromPayload(finalPayload, response) : undefined);
  const id = requestIdentifier(response.headers, secrets);
  const baseMessage = statusMessage(response.status, parsed.message || finalMessage, parsed.reason || finalReason, quota);
  const withId = id ? `${baseMessage} Request ID: ${id}.` : baseMessage;
  const retryable = [408, 500, 502, 503, 504].includes(response.status) ||
    (response.status === 429 && (quota?.kind === "requests_per_minute" || quota?.kind === "input_tokens_per_minute"));
  const fallbackEligible = retryable || (response.status === 429 && Boolean(quota));
  throw new ProviderError(withId, response.status, retryable, {
    ...context,
    requestId: id,
    reason: parsed.reason || undefined,
    quota,
    fallbackEligible,
  });
}

export function describeProviderError(error: unknown) {
  if (error instanceof ProviderError) {
    const where = [error.provider, error.model].filter(Boolean).join(" / ");
    return where ? `${where}: ${error.message}` : error.message;
  }
  return error instanceof Error ? safeText(error.message, []) || "Unexpected provider error" : "Unexpected provider error";
}
