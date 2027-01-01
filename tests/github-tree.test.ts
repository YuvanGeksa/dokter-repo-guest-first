import { test } from "node:test";
import assert from "node:assert/strict";
import { parseGitHubTreeResponse } from "../lib/github/tree";

test("GitHub Tree normalization preserves file modes, including symlink modes", () => {
  const parsed = parseGitHubTreeResponse({
    truncated: false,
    tree: [
      { path: "src/index.ts", mode: "100644", type: "blob", sha: "a".repeat(40), size: 12 },
      { path: "bin/tool", mode: "100755", type: "blob", sha: "b".repeat(40) },
      { path: "config-link", mode: "120000", type: "blob", sha: "c".repeat(40), size: 10 },
      { path: "src", mode: "040000", type: "tree", sha: "d".repeat(40) },
    ],
  });
  assert.ok(parsed);
  assert.equal(parsed.tree[0].mode, "100644");
  assert.equal(parsed.tree[1].mode, "100755");
  assert.equal(parsed.tree[2].mode, "120000");
  assert.equal(parsed.tree[3].mode, "040000");
});

test("GitHub Tree normalization rejects entries missing mandatory mode metadata", () => {
  assert.equal(parseGitHubTreeResponse({
    truncated: false,
    tree: [{ path: "src/index.ts", type: "blob", sha: "a".repeat(40) }],
  }), null);
});

test("GitHub Tree normalization rejects malformed payloads instead of dropping entries", () => {
  assert.equal(parseGitHubTreeResponse({ truncated: false, tree: [{ path: "x", mode: "100644", type: "blob" }] }), null);
  assert.equal(parseGitHubTreeResponse({ truncated: "false", tree: [] }), null);
  assert.equal(parseGitHubTreeResponse({ truncated: false, tree: [{ path: "", mode: "100644", type: "blob", sha: "a" }] }), null);
});
