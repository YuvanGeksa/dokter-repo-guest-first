import "server-only";
import { diagnoseGeminiFunctionCalling } from "./gemini";
import { ProviderError } from "./http";
import { adapters, pickDefault, type Usable } from "./registry";
import { listToolModels } from "../router";
import { validateKey } from "./validate";
import type { ToolSpec } from "./types";

export type DiagnosticStatus = "passed" | "failed" | "skipped";
export type ProviderDiagnostic = { id: string; label: string; status: DiagnosticStatus; detail: string };

const testFunction: ToolSpec = {
  name: "dokter_repo_connection_test",
  description: "A no-side-effect connection check. Do not perform any other action.",
  parameters: { type: "object", properties: {} },
};

function errorDetail(error: unknown) {
  return error instanceof Error ? error.message : "Unexpected provider error";
}

/** Runs non-persistent checks. The supplied key is used only for these requests. */
export async function diagnoseProvider(provider: Usable, key: string) {
  const diagnostics: ProviderDiagnostic[] = [];
  const auth = await validateKey(provider, key);
  diagnostics.push({
    id: "authentication",
    label: "API key authentication",
    status: auth === "ok" ? "passed" : "failed",
    detail: auth === "ok"
      ? "The provider accepted this key for its model-list endpoint. This alone does not prove generation works."
      : auth === "invalid" ? "The provider rejected this API key (HTTP 401)."
        : auth === "forbidden" ? "The provider denied API or project permission (HTTP 403). The key may be recognized, but this endpoint is not accessible."
          : "Could not reach the provider's model-list endpoint.",
  });
  if (auth !== "ok") {
    diagnostics.push({ id: "model-discovery", label: "Agent-compatible model discovery", status: "skipped", detail: "Skipped because provider authentication could not be verified." });
    diagnostics.push({ id: "text-generation", label: "Text generation", status: "skipped", detail: "Skipped because provider authentication could not be verified." });
    diagnostics.push({ id: "function-calling", label: "Function calling", status: "skipped", detail: "Skipped because provider authentication could not be verified." });
    return { ok: false, provider, model: undefined, diagnostics };
  }

  let models: string[];
  try {
    models = await listToolModels(provider, key);
    diagnostics.push({
      id: "model-discovery",
      label: "Agent-compatible model discovery",
      status: models.length ? "passed" : "failed",
      detail: models.length ? `${models.length} model(s) passed the provider's agent compatibility filter.` : "No available model passed the agent compatibility checks.",
    });
  } catch (error) {
    diagnostics.push({ id: "model-discovery", label: "Agent-compatible model discovery", status: "failed", detail: errorDetail(error) });
    diagnostics.push({ id: "text-generation", label: "Text generation", status: "skipped", detail: "Skipped because model discovery failed." });
    diagnostics.push({ id: "function-calling", label: "Function calling", status: "skipped", detail: "Skipped because model discovery failed." });
    return { ok: false, provider, model: undefined, diagnostics };
  }

  const model = pickDefault(provider, models);
  if (!model) {
    diagnostics.push({ id: "text-generation", label: "Text generation", status: "skipped", detail: "No compatible model is available for a generation test." });
    diagnostics.push({ id: "function-calling", label: "Function calling", status: "skipped", detail: "No compatible model is available for a function-calling test." });
    return { ok: false, provider, model: undefined, diagnostics };
  }

  let textOk = false;
  try {
    const response = await adapters[provider].generate({
      model,
      messages: [{ role: "user", content: "Reply with the single word OK. This is a connection test." }],
    }, key);
    textOk = Boolean(response.content.trim());
    diagnostics.push({
      id: "text-generation",
      label: "Text generation",
      status: textOk ? "passed" : "failed",
      detail: textOk ? `The selected model (${model}) returned text.` : `The selected model (${model}) returned no text.`,
    });
  } catch (error) {
    diagnostics.push({ id: "text-generation", label: "Text generation", status: "failed", detail: errorDetail(error) });
  }

  try {
    if (provider === "gemini") {
      const result = await diagnoseGeminiFunctionCalling(model, key);
      diagnostics.push({ id: "function-calling", label: "Function calling", status: result.ok ? "passed" : "failed", detail: `${result.detail} Model stage: ${result.modelStage}.` });
    } else {
      const initialMessages = [{ role: "user" as const, content: "Call the supplied connection-test function exactly once, then reply OK after receiving its result." }];
      const response = await adapters[provider].generate({
        model,
        messages: initialMessages,
        tools: [testFunction],
        toolChoice: "required",
      }, key);
      const calls = response.toolCalls.filter((call) => call.name === testFunction.name);
      if (!calls.length || calls.length !== response.toolCalls.length) {
        diagnostics.push({ id: "function-calling", label: "Function calling", status: "failed", detail: "The model did not return only the expected connection-test function call." });
      } else {
        const followUp = await adapters[provider].generate({
          model,
          messages: [
            ...initialMessages,
            { role: "assistant", content: response.content, replay: response.replay },
            ...calls.map((call) => ({ role: "tool" as const, content: "OK", toolCallId: call.id, toolName: call.name })),
          ],
          tools: [testFunction],
        }, key);
        const ok = followUp.content.trim().length > 0 && followUp.toolCalls.length === 0;
        diagnostics.push({ id: "function-calling", label: "Function calling", status: ok ? "passed" : "failed", detail: ok ? "The model accepted the function response and completed the follow-up turn." : "The model returned no final text after the function response." });
      }
    }
  } catch (error) {
    const message = error instanceof ProviderError ? error.message : errorDetail(error);
    diagnostics.push({ id: "function-calling", label: "Function calling", status: "failed", detail: message });
  }

  return { ok: diagnostics.every((item) => item.status === "passed"), provider, model, diagnostics };
}
