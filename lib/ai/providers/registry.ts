import "server-only";
import { anthropic } from "./anthropic";
import { GEMINI_PRIMARY_MODEL, gemini } from "./gemini";
import { openAICompatible } from "./openai-compatible";

export const adapters = {
  gemini,
  anthropic,
  openai: openAICompatible("https://api.openai.com/v1", "max_completion_tokens", "openai"),
  deepseek: openAICompatible("https://api.deepseek.com", "max_tokens", "deepseek"),
};
export type Usable = keyof typeof adapters;
export const priority: Usable[] = ["gemini", "openai", "anthropic", "deepseek"];
export const isUsable = (p: string): p is Usable => Object.hasOwn(adapters, p);

// This is a coarse category guard. Gemini has a stricter single-model allowlist;
// Gemini 3.5 Flash-Lite is checked against the API for this key at runtime.
// The runtime still validates tool-call payloads and thought signatures.
export const toolCapable: Record<Usable, RegExp> = {
  gemini: /^gemini-(?!.*(image|tts|audio|live|embedding|robotics|computer|imagen|veo|chirp))/,
  anthropic: /^claude-(?!.*(instant|haiku-audio))/,
  openai: /^(gpt-[4-9]|o[1-9]|chatgpt-)(?!.*(audio|realtime|image|tts|transcribe|search|instruct|codex|-pro))/,
  deepseek: /^deepseek-/,
};

const preferred: Record<Usable, RegExp> = {
  gemini: /^gemini-[\d.]+-flash(?:-lite)?$/,
  openai: /^gpt-[\d.]+-mini$/,
  anthropic: /^claude-(?:sonnet|opus)-/,
  deepseek: /chat|flash/,
};
const version = (model: string) => Number.parseFloat(model.match(/\d+(\.\d+)?/)?.[0] ?? "0");

export function pickDefault(provider: Usable, models: string[]) {
  if (!models.length) return undefined;
  if (provider === "gemini") {
    // Gemini is intentionally pinned to one documented Free Tier model.
    // No other ID returned by a generic catalogue may become a fallback.
    return models.includes(GEMINI_PRIMARY_MODEL.id) ? GEMINI_PRIMARY_MODEL.id : undefined;
  }
  const sorted = [...models].sort((a, b) => version(b) - version(a));
  return sorted.find((model) => preferred[provider].test(model)) ?? sorted[0];
}
