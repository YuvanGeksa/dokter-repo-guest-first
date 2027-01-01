import { test } from "node:test";
import assert from "node:assert/strict";
import { parseGitHubBlob } from "../lib/github/blob";

test("GitHub blob parser validates encoding and exact byte metadata", () => {
  const source = "hello ✅\n";
  const parsed = parseGitHubBlob({
    size: Buffer.byteLength(source),
    encoding: "base64",
    content: Buffer.from(source).toString("base64"),
  }, 100);
  assert.deepEqual(parsed, { ok: true, blob: { content: source, size: Buffer.byteLength(source) } });
});

test("GitHub blob parser rejects invalid base64, invalid metadata and mismatched sizes", () => {
  assert.deepEqual(parseGitHubBlob({ size: 2, encoding: "base64", content: "%%%=" }, 100), { ok: false, reason: "invalid" });
  assert.deepEqual(parseGitHubBlob({ size: 3, encoding: "base64", content: "YWI=" }, 100), { ok: false, reason: "invalid" });
  assert.deepEqual(parseGitHubBlob({ size: "2", encoding: "base64", content: "YWI=" }, 100), { ok: false, reason: "invalid" });
  assert.deepEqual(parseGitHubBlob({ size: 2, encoding: "utf8", content: "ab" }, 100), { ok: false, reason: "invalid" });
});

test("GitHub blob parser marks oversized valid blobs separately", () => {
  assert.deepEqual(parseGitHubBlob({ size: 3, encoding: "base64", content: "YWJj" }, 2), { ok: false, reason: "too_large" });
});
