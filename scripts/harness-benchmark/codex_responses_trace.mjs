// Keep counts, effective settings and timestamps from the Codex Responses stream.
// Never retain HTTP headers, prompt text, response content or auth data.
import { appendFileSync } from "node:fs";
import * as zlib from "node:zlib";

const baseFetch = globalThis.fetch;
let nextId = 0;
const trace = (event) => appendFileSync(
  process.env.HARNESS_BENCH_CODEX_TRACE,
  JSON.stringify(event) + "\n",
);

if (process.env.HARNESS_BENCH_CODEX_FETCH_PRELOAD === "1") globalThis.fetch = async function (input, init) {
  const url = new URL(input instanceof Request ? input.url : input);
  if (url.hostname !== "chatgpt.com" || url.pathname !== "/backend-api/codex/responses") {
    return baseFetch(input, init);
  }
  const id = ++nextId;
  try {
    const body = init?.body instanceof Uint8Array
      ? zlib.zstdDecompressSync(init.body).toString("utf8")
      : typeof init?.body === "string" ? init.body
      : input instanceof Request ? await input.clone().text() : "";
    recordRequest(JSON.parse(body), id, "sse");
  } catch {
    trace({ event: "request_capture_error", id, ms: Date.now() });
  }
  const response = await baseFetch(input, init);
  const isSse = response.headers.get("content-type")?.includes("text/event-stream") ?? false;
  trace({ event: "headers", id, ms: Date.now(), status: response.status, is_sse: isSse });
  if (response.ok && response.body) {
    void recordUsage(response.clone(), id).catch(() => {
      trace({ event: "usage_capture_error", id, ms: Date.now() });
    });
  }
  return response;
};

export function recordRequest(request, id, transport) {
  const roles = {};
  const embeddedTools = [];
  for (const item of Array.isArray(request.input) ? request.input : []) {
    const type = item.type && item.type !== "message" ? item.type : item.role ?? "unknown";
    roles[type] = (roles[type] ?? 0) + 1;
    if (Array.isArray(item.tools)) embeddedTools.push(...item.tools);
  }
  trace({
    event: "request", id, ms: Date.now(), model: request.model, transport,
    effort: request.reasoning?.effort, roles,
    input_bytes: Buffer.byteLength(JSON.stringify(request.input ?? "")),
    instruction_bytes: Buffer.byteLength(request.instructions ?? ""),
    tool_count: (request.tools ?? []).length,
    tool_bytes: Buffer.byteLength(JSON.stringify(request.tools ?? [])),
    embedded_tool_count: embeddedTools.length,
    embedded_tool_bytes: Buffer.byteLength(JSON.stringify(embeddedTools)),
    previous_response: Boolean(request.previous_response_id),
    cache_mode: request.prompt_cache_options?.mode,
    cache_key_present: Boolean(request.prompt_cache_key),
    fixture_context_seen: process.env.HARNESS_BENCH_VERIFY_VAULT === "1"
      ? JSON.stringify([request.instructions, request.input]).includes("BENCH_VAULT_CONTEXT_6481")
      : undefined,
  });
}

async function recordUsage(response, id) {
  let buffer = "";
  let first = true;
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop();
    for (const line of lines) {
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trimStart();
      if (!data.startsWith("{")) continue;
      first = recordEvent(JSON.parse(data), id, first);
    }
  }
  trace({ event: "stream_drained", id, ms: Date.now() });
}

export function recordStatus(id, status) {
  trace({ event: "headers", id, ms: Date.now(), status });
}

export function recordEvent(event, id, first) {
  if (first && event.type === "response.output_text.delta") {
    first = false;
    trace({ event: "first_text", id, ms: Date.now() });
  }
  if (event.response?.usage) {
    const usage = event.response.usage;
    trace({
      event: "usage", id, ms: Date.now(), response_id: event.response.id, response_model: event.response.model,
      input_tokens: usage.input_tokens, output_tokens: usage.output_tokens,
      cached_input_tokens: usage.input_tokens_details?.cached_tokens,
      cache_write_input_tokens: usage.input_tokens_details?.cache_write_tokens,
      reasoning_output_tokens: usage.output_tokens_details?.reasoning_tokens,
    });
  }
  return first;
}
