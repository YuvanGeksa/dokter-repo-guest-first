export type AgentStreamEvent =
  | { type: "step"; text: string; state?: "active" | "done" | "failed" }
  | { type: "changes"; text: string }
  | { type: "answer"; text: string }
  | { type: "error"; text: string };

export function parseAgentStreamEvent(line: string): AgentStreamEvent {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    throw new Error("The agent stream contained malformed JSON. Retry the request; no partial result was accepted.");
  }
  if (!value || typeof value !== "object") throw new Error("The agent stream contained an invalid event.");
  const event = value as Record<string, unknown>;
  if (typeof event.text !== "string") throw new Error("The agent stream event was missing its text payload.");
  if (event.type === "step") {
    const state = event.state;
    if (state !== undefined && !["active", "done", "failed"].includes(String(state))) {
      throw new Error("The agent stream contained an unknown activity state.");
    }
    return { type: "step", text: event.text, ...(state ? { state: state as "active" | "done" | "failed" } : {}) };
  }
  if (event.type === "changes" || event.type === "answer" || event.type === "error") {
    return { type: event.type, text: event.text };
  }
  throw new Error("The agent stream contained an unknown event type.");
}

/** Consumes NDJSON correctly, including a final non-newline-terminated event. */
export async function readAgentEventStream(stream: ReadableStream<Uint8Array>, onEvent: (event: AgentStreamEvent) => void) {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const consume = (chunk: string) => {
    const lines = (buffer + chunk).split("\n");
    buffer = lines.pop() ?? "";
    for (const line of lines) if (line.trim()) onEvent(parseAgentStreamEvent(line));
  };
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      consume(decoder.decode(value, { stream: true }));
    }
    consume(decoder.decode());
    if (buffer.trim()) onEvent(parseAgentStreamEvent(buffer));
  } finally {
    reader.releaseLock();
  }
}
