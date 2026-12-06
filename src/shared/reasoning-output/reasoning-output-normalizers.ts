import type { ReasoningOutputEvent, ReasoningOutputProvider } from "./reasoning-output-contract"

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined
}

function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined
}

function blockId(provider: ReasoningOutputProvider, raw: any, fallback: string): string {
  const candidate =
    asString(raw?.id) ??
    asString(raw?.item_id) ??
    (typeof raw?.index === "number" ? String(raw.index) : undefined)
  return `${provider}-${candidate ?? fallback}`
}

export function normalizeClaudeReasoningOutput(raw: any): ReasoningOutputEvent[] {
  if (raw?.type === "content_block_start" && raw?.content_block?.type === "thinking") {
    return [
      {
        provider: "claude-code",
        kind: "reasoning-output",
        phase: "start",
        id: blockId("claude-code", raw, "0"),
        text: "",
      },
    ]
  }

  if (raw?.delta?.type === "thinking_delta") {
    const text = asString(raw.delta.thinking)
    return text === undefined
      ? []
      : [
          {
            provider: "claude-code",
            kind: "reasoning-output",
            phase: "delta",
            id: blockId("claude-code", raw, "0"),
            text,
          },
        ]
  }

  if (raw?.type === "thinking" && typeof raw.thinking === "string") {
    return [
      {
        provider: "claude-code",
        kind: "reasoning-output",
        phase: "final",
        id: blockId("claude-code", raw, "0"),
        text: raw.thinking,
      },
    ]
  }

  return []
}

export function normalizeCodexReasoningOutput(raw: any): ReasoningOutputEvent[] {
  const events: ReasoningOutputEvent[] = []
  const id = blockId("codex", raw, "reasoning")

  const acpType = raw?.sessionUpdate ?? raw?.type
  if (acpType === "agent_thought_chunk" || acpType === "Thought") {
    const text = asString(raw?.content?.text) ?? asString(raw?.text) ?? asString(raw?.thought)
    if (text !== undefined) {
      events.push({ provider: "codex", kind: "thought", phase: "delta", id, text })
    }
    return events
  }

  if (
    raw?.type === "reasoning" ||
    raw?.type === "agent_reasoning" ||
    raw?.msg?.type === "agent_reasoning"
  ) {
    const summary = extractCodexSummary(raw)
    if (summary !== undefined) {
      events.push({
        provider: "codex",
        kind: "reasoning-summary",
        phase: "final",
        id,
        text: summary,
      })
    }
    if (raw?.encrypted_content != null) {
      events.push({
        provider: "codex",
        kind: "opaque",
        phase: "final",
        id,
        opaque: raw.encrypted_content,
      })
    }
    const tokens =
      asNumber(raw?.reasoning_output_tokens) ?? asNumber(raw?.usage?.reasoning_output_tokens)
    if (tokens !== undefined) {
      events.push({ provider: "codex", kind: "reasoning-tokens", phase: "final", id, tokens })
    }
  }

  return events
}

function extractCodexSummary(raw: any): string | undefined {
  const summary = raw?.summary
  if (typeof summary === "string") return asString(summary)
  if (Array.isArray(summary)) {
    const text = summary
      .map((entry: any) => asString(entry?.text) ?? asString(entry))
      .filter((entry: string | undefined): entry is string => entry !== undefined)
      .join("")
    return text.length > 0 ? text : undefined
  }
  return undefined
}

export function normalizeCursorReasoningOutput(raw: any): ReasoningOutputEvent[] {
  if (raw?.type !== "thinking") return []
  const id = blockId("cursor", raw, "thinking")
  const text = asString(raw?.text) ?? asString(raw?.delta?.text)

  if (raw?.subtype === "completed") {
    return [
      {
        provider: "cursor",
        kind: "reasoning-output",
        phase: "final",
        id,
        ...(text !== undefined ? { text } : {}),
      },
    ]
  }
  return text === undefined
    ? []
    : [{ provider: "cursor", kind: "reasoning-output", phase: "delta", id, text }]
}

export function normalizeOpenRouterReasoningOutput(raw: any): ReasoningOutputEvent[] {
  const events: ReasoningOutputEvent[] = []
  const id = blockId("openrouter", raw, "reasoning")

  const delta = raw?.choices?.[0]?.delta ?? raw?.delta
  const message = raw?.choices?.[0]?.message ?? raw?.message

  const deltaReasoning = asString(delta?.reasoning)
  if (deltaReasoning !== undefined) {
    events.push({
      provider: "openrouter",
      kind: "reasoning-output",
      phase: "delta",
      id,
      text: deltaReasoning,
    })
  }
  events.push(...reasoningDetailsToEvents("openrouter", id, delta?.reasoning_details, "delta"))

  const finalReasoning = asString(message?.reasoning)
  if (finalReasoning !== undefined) {
    events.push({
      provider: "openrouter",
      kind: "reasoning-output",
      phase: "final",
      id,
      text: finalReasoning,
    })
  }
  events.push(...reasoningDetailsToEvents("openrouter", id, message?.reasoning_details, "final"))

  const tokens = asNumber(raw?.usage?.completion_tokens_details?.reasoning_tokens)
  if (tokens !== undefined) {
    events.push({ provider: "openrouter", kind: "reasoning-tokens", phase: "final", id, tokens })
  }

  return events
}

function reasoningDetailsToEvents(
  provider: ReasoningOutputProvider,
  id: string,
  details: unknown,
  phase: "delta" | "final",
): ReasoningOutputEvent[] {
  if (!Array.isArray(details)) return []
  const events: ReasoningOutputEvent[] = []
  for (const [index, detail] of details.entries()) {
    const d: any = detail
    const type = asString(d?.type) ?? ""
    if (type.includes("summary")) {
      const text = asString(d?.summary) ?? asString(d?.text)
      if (text !== undefined) {
        events.push({
          provider,
          kind: "reasoning-summary",
          phase,
          id: `${id}:summary:${index}`,
          text,
        })
      }
    } else if (type.includes("encrypted") || d?.data != null) {
      events.push({
        provider,
        kind: "opaque",
        phase,
        id: `${id}:opaque:${index}`,
        opaque: d?.data ?? d,
      })
    } else {
      const text = asString(d?.text) ?? asString(d?.reasoning)
      if (text !== undefined) {
        events.push({
          provider,
          kind: "reasoning-output",
          phase,
          id: `${id}:reasoning-output:${index}`,
          text,
        })
      }
    }
  }
  return events
}

export function normalizeNanoGptReasoningOutput(raw: any): ReasoningOutputEvent[] {
  const events: ReasoningOutputEvent[] = []
  const id = blockId("nanogpt", raw, "reasoning")

  const delta = raw?.choices?.[0]?.delta ?? raw?.delta
  const message = raw?.choices?.[0]?.message ?? raw?.message

  const deltaText = asString(delta?.reasoning) ?? asString(delta?.reasoning_content)
  if (deltaText !== undefined) {
    events.push({
      provider: "nanogpt",
      kind: "reasoning-output",
      phase: "delta",
      id,
      text: deltaText,
    })
  }
  events.push(...reasoningDetailsToEvents("nanogpt", id, delta?.reasoning_details, "delta"))

  const finalText = asString(message?.reasoning) ?? asString(message?.reasoning_content)
  if (finalText !== undefined) {
    events.push({
      provider: "nanogpt",
      kind: "reasoning-output",
      phase: "final",
      id,
      text: finalText,
    })
  }
  events.push(...reasoningDetailsToEvents("nanogpt", id, message?.reasoning_details, "final"))

  const tokens = asNumber(raw?.usage?.completion_tokens_details?.reasoning_tokens)
  if (tokens !== undefined) {
    events.push({ provider: "nanogpt", kind: "reasoning-tokens", phase: "final", id, tokens })
  }

  return events
}

export function normalizeLocalReasoningOutput(raw: any): ReasoningOutputEvent[] {
  const part = raw?.properties?.part ?? raw?.part ?? raw
  const id = blockId("local", part, "reasoning")

  if (part?.type === "reasoning" && typeof raw?.properties?.delta === "string") {
    const text = asString(raw.properties.delta)
    return text === undefined
      ? []
      : [{ provider: "local", kind: "reasoning-output", phase: "delta", id, text }]
  }

  if (part?.type === "reasoning-delta" || part?.type === "reasoning_delta") {
    const text = asString(part?.text) ?? asString(part?.delta)
    return text === undefined
      ? []
      : [{ provider: "local", kind: "reasoning-output", phase: "delta", id, text }]
  }
  if (part?.type === "reasoning") {
    const text = asString(part?.text)
    return text === undefined
      ? []
      : [{ provider: "local", kind: "reasoning-output", phase: "final", id, text }]
  }

  return []
}

const NORMALIZERS: Record<ReasoningOutputProvider, (raw: any) => ReasoningOutputEvent[]> = {
  "claude-code": normalizeClaudeReasoningOutput,
  codex: normalizeCodexReasoningOutput,
  cursor: normalizeCursorReasoningOutput,
  openrouter: normalizeOpenRouterReasoningOutput,
  nanogpt: normalizeNanoGptReasoningOutput,
  local: normalizeLocalReasoningOutput,
}

export function normalizeReasoningOutput(
  provider: ReasoningOutputProvider,
  raw: unknown,
): ReasoningOutputEvent[] {
  const normalizer = NORMALIZERS[provider]
  if (!normalizer) return []
  try {
    return normalizer(raw)
  } catch {
    return []
  }
}
