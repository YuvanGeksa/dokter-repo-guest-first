import { test } from "node:test";
import assert from "node:assert/strict";
import { parseAgentStreamEvent, readAgentEventStream } from "../lib/agent/stream";

function stream(chunks: string[]) {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
}

test("agent stream parser consumes the final event even without a trailing newline", async () => {
  const received: string[] = [];
  const first = JSON.stringify({ type: "step", text: "read_file", state: "done" }) + "\n";
  const last = JSON.stringify({ type: "answer", text: "Selesai" });
  await readAgentEventStream(stream([first + last]), (event) => {
    received.push(`${event.type}:${event.text}`);
  });
  assert.deepEqual(received, ["step:read_file", "answer:Selesai"]);
});

test("agent stream parser handles split UTF-8 chunks and reports explicit errors", async () => {
  const encoded = new TextEncoder().encode('{"type":"answer","text":"Struktur repository ✅"}');
  const chunks = [encoded.slice(0, 29), encoded.slice(29, 42), encoded.slice(42)];
  const received: string[] = [];
  await readAgentEventStream(new ReadableStream<Uint8Array>({
    start(controller) { chunks.forEach((chunk) => controller.enqueue(chunk)); controller.close(); },
  }), (event) => received.push(event.text));
  assert.deepEqual(received, ["Struktur repository ✅"]);
  assert.deepEqual(parseAgentStreamEvent('{"type":"error","text":"Gemini quota exceeded"}'), {
    type: "error", text: "Gemini quota exceeded",
  });
});

test("agent stream parser rejects malformed and incomplete event payloads", async () => {
  assert.throws(() => parseAgentStreamEvent("{"), /malformed JSON/);
  await assert.rejects(readAgentEventStream(stream(['{"type":"answer"}']), () => {}), /missing its text/);
});
