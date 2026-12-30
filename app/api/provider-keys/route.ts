import { NextResponse } from "next/server";
import { z } from "zod";
import { encryptApiKey, decryptApiKey } from "@/lib/crypto/key-vault";
import { diagnoseProvider } from "@/lib/ai/providers/diagnostics";
import { validateKey } from "@/lib/ai/providers/validate";
import { fail, handle } from "@/lib/http/guard";

const provider = z.enum(["gemini", "openai", "anthropic", "deepseek"]);
const saveBody = z.object({ provider, apiKey: z.string().trim().min(12).max(500).regex(/^[\x21-\x7e]+$/) });
const testBody = z.object({ action: z.literal("test"), provider, apiKey: z.string().trim().min(12).max(500).regex(/^[\x21-\x7e]+$/).optional() });

export const POST = handle("keys", 10, async (body, { userId, db }) => {
  const test = testBody.safeParse(body);
  if (test.success) {
    let apiKey = test.data.apiKey;
    if (!apiKey) {
      const { data, error } = await db.from("provider_credentials")
        .select("ciphertext,iv,auth_tag")
        .eq("user_id", userId)
        .eq("provider", test.data.provider)
        .maybeSingle();
      if (error) throw error;
      if (!data) return fail("No key is saved for this provider. Enter a key to test it.", 404);
      apiKey = decryptApiKey({ ciphertext: data.ciphertext, iv: data.iv, authTag: data.auth_tag });
    }
    // A test never persists the supplied or decrypted key.
    const result = await diagnoseProvider(test.data.provider, apiKey);
    return NextResponse.json(result);
  }

  const parsed = saveBody.safeParse(body);
  if (!parsed.success) return fail("Invalid provider or API key", 400);
  const { provider: selectedProvider, apiKey } = parsed.data;
  const check = await validateKey(selectedProvider, apiKey);
  if (check === "invalid") return fail("The provider rejected this API key (HTTP 401). Check the key and try again.", 422);
  if (check === "forbidden") return fail("The provider denied API or project permission (HTTP 403). Enable the API or check model access for this key/project.", 403);
  if (check === "unavailable") return fail("Could not reach the provider model-list endpoint. Try again.", 503);
  const { ciphertext, iv, authTag, keyVersion } = encryptApiKey(apiKey);
  const now = new Date().toISOString();
  const { error } = await db.from("provider_credentials").upsert({
    user_id: userId,
    provider: selectedProvider,
    ciphertext,
    iv,
    auth_tag: authTag,
    key_version: keyVersion,
    key_hint: apiKey.slice(-4),
    // validated_at means the provider accepted the key for authentication/catalog access,
    // not that every model or tool-calling feature is production-ready.
    validated_at: now,
    updated_at: now,
  }, { onConflict: "user_id,provider" });
  if (error) throw error;
  return NextResponse.json({ ok: true });
});

export const DELETE = handle("keys", 10, async (body, { userId, db }) => {
  const p = z.object({ provider }).safeParse(body);
  if (!p.success) return fail("Invalid provider", 400);
  const { error } = await db.from("provider_credentials").delete().eq("user_id", userId).eq("provider", p.data.provider);
  if (error) throw error;
  return NextResponse.json({ ok: true });
});
