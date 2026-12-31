import "server-only";
import { z } from "zod";
import type { ToolSpec } from "@/lib/ai/providers/types";
import { gh } from "@/lib/github/client";
import type { GitHubBlob } from "@/lib/github/types";
import { redact, secretFile, tree, type RepoContext } from "./tools";

export const writable = (path: string) => path.length <= 300 && path.length > 0
  && !path.startsWith("/") && !path.includes("\\") && !/[\u0000-\u001f\u007f]/.test(path)
  && !secretFile.test(path) && !/^\.github\/workflows\//i.test(path)
  && !path.split("/").some((s) => s === "" || s === "." || s === ".." || s.toLowerCase() === ".git");

const str = { type: "string" };
export const changeSpecs: ToolSpec[] = [
  { name: "create_file", description: "Create a new text file at a path that does not already exist. Provide the complete file content. This creates a proposed change; it does not write to GitHub until the user approves the diff.", parameters: { type: "object", properties: { path: str, content: { type: "string" } }, required: ["path", "content"] } },
  { name: "overwrite_file", description: "Replace the entire contents of an existing text file. Use this when the full file should be rewritten. This creates a proposed change; it does not write to GitHub until the user approves the diff.", parameters: { type: "object", properties: { path: str, content: { type: "string" } }, required: ["path", "content"] } },
  { name: "edit_file", description: "Edit part of an existing text file by replacing one exact, unique old_text with new_text. This creates a proposed change; it does not write to GitHub until the user approves the diff.", parameters: { type: "object", properties: { path: str, old_text: str, new_text: str }, required: ["path", "old_text", "new_text"] } },
  { name: "delete_file", description: "Delete an existing text file. This creates a proposed change; it does not delete from GitHub until the user approves the diff.", parameters: { type: "object", properties: { path: str }, required: ["path"] } },
];
const schemas = {
  create_file: z.object({ path: z.string().min(1).max(300), content: z.string().max(100_000) }).strict(),
  overwrite_file: z.object({ path: z.string().min(1).max(300), content: z.string().max(100_000) }).strict(),
  edit_file: z.object({ path: z.string().min(1).max(300), old_text: z.string().min(1).max(50_000), new_text: z.string().max(50_000) }).strict(),
  delete_file: z.object({ path: z.string().min(1).max(300) }).strict(),
};

/** Stages a change in memory. Nothing is written to GitHub here. */
export async function runChange(c: RepoContext, name: string, raw: unknown): Promise<string> {
  if (!Object.hasOwn(schemas, name)) return "Error: unknown file-change tool";
  const parsed = schemas[name as keyof typeof schemas].safeParse(raw);
  if (!parsed.success) return "Error: invalid arguments for file-change operation";
  const args = parsed.data as { path: string; content?: string; old_text?: string; new_text?: string };
  const { path } = args;
  if (!writable(path)) return "Error: the agent may not change this path";
  const changes = (c.changes ??= new Map());
  const staged = changes.get(path);
  if (!staged && changes.size >= 20) return "Error: too many files";
  const file = (await tree(c)).find((f) => f.path === path);
  if (file?.mode === "120000") return "Error: symbolic links cannot be changed";
  if ((file?.size ?? 0) > 100_000) return "Error: file too large to edit";
  const blob = !staged && file ? await gh<GitHubBlob>(c.token, `/repos/${c.repo}/git/blobs/${file.sha}`) : null;
  if (blob && (typeof blob.content !== "string" || typeof blob.size !== "number" || blob.encoding !== "base64")) {
    return "Error: file too large or invalid to edit";
  }
  if (blob && blob.size > 100_000) return "Error: file too large or invalid to edit";
  const blobBytes = blob ? Buffer.from(blob.content, "base64") : null;
  if (blobBytes && blobBytes.byteLength > 100_000) return "Error: file too large or invalid to edit";
  const before = staged ? staged.before : blobBytes ? blobBytes.toString("utf8") : null;
  const current = staged ? staged.after : before;
  if (before && Buffer.byteLength(before, "utf8") > 100_000) return "Error: file too large to edit";
  if (before?.includes("\0")) return "Error: binary file";
  if (before && redact(before) !== before) return "Error: this file contains secret-like values and cannot be changed";

  let after: string | null;
  if (name === "delete_file") {
    if (current === null) return "Error: file not found";
    after = null;
  } else if (name === "edit_file") {
    const { old_text, new_text } = args;
    if (current === null || old_text === undefined || new_text === undefined) return "Error: file not found or replacement text missing";
    if (current.split(old_text).length !== 2) return "Error: old_text must match exactly once";
    after = current.replace(old_text, () => new_text);
  } else {
    const content = args.content;
    if (content === undefined) return "Error: file content missing";
    if (name === "create_file" && current !== null) return "Error: file already exists; use edit_file or overwrite_file";
    if (name === "overwrite_file" && current === null) return "Error: file does not exist; use create_file";
    if (content.includes("[REDACTED]")) return "Error: do not write redacted placeholders";
    after = content;
  }

  if (after !== null && Buffer.byteLength(after, "utf8") > 100_000) return "Error: proposed file exceeds the 100 KB limit";
  if (after !== null && redact(after) !== after) return "Error: proposed content contains secret-like values";
  if (after === before) changes.delete(path);
  else changes.set(path, { before, after });
  const operation = after === null ? "delete" : before === null ? "create" : "modify";
  return `Proposed ${operation} operation for ${path}. The change is staged for review and is written to a new GitHub branch only after the user approves the exact diff.`;
}
