import { test } from "node:test";
import assert from "node:assert/strict";
import { runChange, writable } from "../lib/agent/changes";
import type { RepoContext } from "../lib/agent/tools";

test("changes are staged only for safe paths and unique matches", async () => {
  const source = "a = 1\nb = 1\n";
  globalThis.fetch = async () => Response.json({
    size: Buffer.byteLength(source), encoding: "base64", content: Buffer.from(source).toString("base64"),
  });
  const ctx: RepoContext = { token: "t", repo: "o/r", branch: "main", sha: "s", tree: [{ path: "x.ts", type: "blob", mode: "100644", sha: "1" }] };
  for (const path of [".env", "../x", ".github/workflows/ci.yml", "/tmp/x", "a\\b", ".git/config"]) assert.equal(writable(path), false);
  assert.match(await runChange(ctx, "edit_file", { path: "x.ts", old_text: "= 1", new_text: "= 2" }), /exactly once/);
  await runChange(ctx, "edit_file", { path: "x.ts", old_text: "a = 1", new_text: "a = 2" });
  assert.equal(ctx.changes?.get("x.ts")?.after, "a = 2\nb = 1\n");
});


test("changes reject secret-bearing files and symlink targets", async () => {
  globalThis.fetch = async (url) => String(url).includes("/trees/")
    ? Response.json({ truncated: false, tree: [{ path: "linked", type: "blob", mode: "120000", sha: "link" }, { path: "config.ts", type: "blob", mode: "100644", sha: "cfg" }] })
    : Response.json({
      size: Buffer.byteLength('const apiKey = "abcdefgh12345678";'), encoding: "base64",
      content: Buffer.from('const apiKey = "abcdefgh12345678";').toString("base64"),
    });
  const ctx: RepoContext = { token: "t", repo: "o/r", branch: "main", sha: "s" };
  assert.match(await runChange(ctx, "delete_file", { path: "linked" }), /symbolic links/);
  assert.match(await runChange(ctx, "edit_file", { path: "config.ts", old_text: "abcdefgh", new_text: "redacted" }), /secret-like values/);
});

test("file operations distinguish create, full overwrite, partial edit, and delete", async () => {
  const source = "export const version = 1;\nexport const name = 'demo';\n";
  globalThis.fetch = async () => Response.json({
    size: Buffer.byteLength(source), encoding: "base64", content: Buffer.from(source).toString("base64"),
  });
  const ctx: RepoContext = {
    token: "t", repo: "o/r", branch: "main", sha: "s",
    tree: [{ path: "existing.ts", type: "blob", mode: "100644", sha: "existing" }],
  };

  assert.match(await runChange(ctx, "create_file", { path: "new.ts", content: "export const created = true;\n" }), /Proposed create operation/);
  assert.equal(ctx.changes?.get("new.ts")?.before, null);
  assert.equal(ctx.changes?.get("new.ts")?.after, "export const created = true;\n");
  assert.match(await runChange(ctx, "create_file", { path: "existing.ts", content: "no" }), /already exists/);
  assert.match(await runChange(ctx, "overwrite_file", { path: "missing.ts", content: "no" }), /does not exist/);

  assert.match(await runChange(ctx, "overwrite_file", { path: "existing.ts", content: "export const version = 2;\n" }), /Proposed modify operation/);
  assert.equal(ctx.changes?.get("existing.ts")?.after, "export const version = 2;\n");
  assert.match(await runChange(ctx, "edit_file", { path: "existing.ts", old_text: "version = 2", new_text: "version = 3" }), /Proposed modify operation/);
  assert.equal(ctx.changes?.get("existing.ts")?.after, "export const version = 3;\n");
  assert.match(await runChange(ctx, "delete_file", { path: "existing.ts" }), /Proposed delete operation/);
  assert.equal(ctx.changes?.get("existing.ts")?.after, null);
});
