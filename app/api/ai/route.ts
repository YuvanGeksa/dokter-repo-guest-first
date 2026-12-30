import { NextResponse } from "next/server";
import { z } from "zod";
import { decryptApiKey } from "@/lib/crypto/key-vault";
import { adapters, isUsable, priority, toolCapable, type Usable } from "@/lib/ai/providers/registry";
import { listToolModels, routeAuto } from "@/lib/ai/router";
import type { AgentMessage, ToolSpec } from "@/lib/ai/providers/types";
import { fail, handle } from "@/lib/http/guard";

export const maxDuration = 60;
const providerId = z.enum(["gemini", "openai", "anthropic", "deepseek"]);
const schema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("models"), provider: providerId.optional() }),
  z.object({ action: z.literal("generate"), model: z.string().max(200), prompt: z.string().trim().min(1).max(8000), probe: z.boolean() }),
]);
const clock: ToolSpec = { name: "get_current_time", description: "Returns the current UTC time", parameters: { type: "object", properties: { reason: { type: "string" } } } };

export const POST = handle("ai", 20, async (body, { userId, db }) => {
  const parsed = schema.safeParse(body);
  if (!parsed.success) return fail("Invalid request", 400);
  const { data: rows, error } = await db.from("provider_credentials").select("provider,ciphertext,iv,auth_tag").eq("user_id", userId);
  if (error) throw error;
  const keys: Partial<Record<Usable, string>> = {};
  for (const row of rows ?? []) if (isUsable(row.provider)) keys[row.provider] = decryptApiKey({ ciphertext: row.ciphertext, iv: row.iv, authTag: row.auth_tag });

  if (parsed.data.action === "models") {
    const selected = parsed.data.provider ? [parsed.data.provider as Usable] : [];
    const discovered = await Promise.all(selected.map(async (provider) => {
      const key = keys[provider];
      if (!key) return { provider, models: [], error: undefined };
      try {
        return { provider, models: await listToolModels(provider, key), error: undefined };
      } catch (reason) {
        return { provider, models: [], error: reason instanceof Error ? reason.message : "Model discovery failed." };
      }
    }));
    const discoveredByProvider = new Map(discovered.map((item) => [item.provider, item]));
    const providers = Object.fromEntries(priority.map((provider) => {
      const item = discoveredByProvider.get(provider);
      return [provider, {
        connected: Boolean(keys[provider]),
        models: item?.models ?? [],
        loaded: Boolean(item),
        ...(item?.error ? { error: item.error } : {}),
      }];
    }));
    const errors = discovered.flatMap((item) => item.error ? [`${item.provider}: ${item.error}`] : []);
    const models = discovered.flatMap((item) => item.models.map((id) => `${item.provider}:${id}`));
    return NextResponse.json({ providers, models, errors });
  }

  const { model, prompt, probe } = parsed.data;
  const run = async (provider: Usable, id: string, key: string) => {
    const messages: AgentMessage[] = [{ role: "user", content: probe ? `${prompt}\n\nCall get_current_time before answering.` : prompt }];
    const tools = probe ? [clock] : undefined;
    let res = await adapters[provider].generate({ model: id, messages, tools, toolChoice: probe ? "required" : "auto" }, key);
    const toolsUsed = res.toolCalls.map((call) => call.name);
    if (toolsUsed.length) {
      messages.push({ role: "assistant", content: res.content, replay: res.replay },
        ...res.toolCalls.map((call) => ({ role: "tool" as const, content: call.name === "get_current_time" ? new Date().toISOString() : `Error: unexpected function ${call.name}`, toolCallId: call.id, toolName: call.name })));
      res = await adapters[provider].generate({ model: id, messages, tools }, key);
    }
    return NextResponse.json({ provider, model: id, content: res.content, toolsUsed });
  };
  if (model === "auto") return routeAuto(keys, run);
  const [provider, ...rest] = model.split(":");
  const id = rest.join(":");
  if (!isUsable(provider) || !toolCapable[provider].test(id)) return fail("This model is not in the tool-capable registry", 400);
  const key = keys[provider];
  if (!key) return fail(`No ${provider} API key is saved. Add it in Settings first.`, 400);
  const available = await listToolModels(provider, key);
  if (!available.includes(id)) return fail(`The selected ${provider} model is not currently available with function calling. Refresh the model list and choose another model.`, 404);
  return run(provider, id, key);
});
