export type ParsedGitHubBlob = {
  content: string;
  size: number;
};

export type GitHubBlobParseResult =
  | { ok: true; blob: ParsedGitHubBlob }
  | { ok: false; reason: "invalid" | "too_large" };

/** Validate GitHub's base64 blob payload and its declared byte size before decoding. */
export function parseGitHubBlob(value: unknown, maxBytes: number): GitHubBlobParseResult {
  if (!value || typeof value !== "object" || Array.isArray(value)) return { ok: false, reason: "invalid" };
  const record = value as Record<string, unknown>;
  if (typeof record.content !== "string" || typeof record.encoding !== "string" || record.encoding !== "base64" ||
      typeof record.size !== "number" || !Number.isSafeInteger(record.size) || record.size < 0 ||
      !Number.isSafeInteger(maxBytes) || maxBytes < 0) return { ok: false, reason: "invalid" };

  const encoded = record.content.replace(/\s/g, "");
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded)) {
    return { ok: false, reason: "invalid" };
  }
  if (record.size > maxBytes) return { ok: false, reason: "too_large" };

  const bytes = Buffer.from(encoded, "base64");
  if (bytes.byteLength !== record.size) return { ok: false, reason: "invalid" };
  if (bytes.byteLength > maxBytes) return { ok: false, reason: "too_large" };
  return { ok: true, blob: { content: bytes.toString("utf8"), size: bytes.byteLength } };
}
