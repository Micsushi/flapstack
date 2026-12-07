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
