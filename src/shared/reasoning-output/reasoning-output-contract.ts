export const REASONING_OUTPUT_PROVIDERS = [
  "claude-code",
  "codex",
  "cursor",
  "openrouter",
  "nanogpt",
  "local",
] as const

export type ReasoningOutputProvider = (typeof REASONING_OUTPUT_PROVIDERS)[number]

export type ReasoningOutputKind =
  "reasoning-output" | "reasoning-summary" | "thought" | "reasoning-tokens" | "opaque"

export type ReasoningOutputPhase = "start" | "delta" | "final"

export type ReasoningOutputLabel = "Reasoning output" | "Reasoning summary" | "Reasoning tokens"

export type ReasoningVisibilityClass =
  "visible-text" | "visible-summary" | "token-only" | "opaque-private" | "absent" | "unsupported"

export const REASONING_OUTPUT_LABELS: Record<ReasoningOutputKind, ReasoningOutputLabel | null> = {
  "reasoning-output": "Reasoning output",
  "reasoning-summary": "Reasoning summary",
  thought: "Reasoning output",
  "reasoning-tokens": "Reasoning tokens",
  opaque: null,
}

export interface ReasoningOutputEvent {
  provider: ReasoningOutputProvider
  kind: ReasoningOutputKind
  phase: ReasoningOutputPhase
  id: string
  text?: string
  tokens?: number
  opaque?: unknown
}

export type ReasoningOutputPersistence = "message" | "opaque-metadata" | "usage-metadata"

export function classifyReasoningOutputPersistence(
  event: ReasoningOutputEvent,
): ReasoningOutputPersistence {
  if (event.kind === "opaque") return "opaque-metadata"
  if (event.kind === "reasoning-tokens") return "usage-metadata"
  return "message"
}

export function isDisplayableReasoningOutput(event: ReasoningOutputEvent): boolean {
  if (typeof event.text !== "string" || event.text.length === 0) return false
  return (
    event.kind === "reasoning-output" ||
    event.kind === "reasoning-summary" ||
    event.kind === "thought"
  )
}

export function reasoningOutputLabel(event: ReasoningOutputEvent): ReasoningOutputLabel | null {
  return REASONING_OUTPUT_LABELS[event.kind]
}

export function classifyReasoningVisibility(
  event?: ReasoningOutputEvent,
  capabilitySupported = true,
): ReasoningVisibilityClass {
  if (!capabilitySupported) return "unsupported"
  if (!event) return "absent"
  if (event.kind === "reasoning-summary" && isDisplayableReasoningOutput(event)) {
    return "visible-summary"
  }
  if (
    (event.kind === "reasoning-output" || event.kind === "thought") &&
    isDisplayableReasoningOutput(event)
  ) {
    return "visible-text"
  }
  if (event.kind === "reasoning-tokens") return "token-only"
  if (event.kind === "opaque") return "opaque-private"
  return "absent"
}

export interface ReasoningOutputUiPart {
  type: "tool-ReasoningOutput"
  toolCallId: string
  toolName: "ReasoningOutput"
  label: ReasoningOutputLabel | null
  input: { text: string }
  state: "input-streaming" | "output-available" | "output-error"
  output?: { completed: boolean }
  tokens?: number
}

interface ReasoningOutputBlock {
  provider: ReasoningOutputProvider
  kind: ReasoningOutputKind
  text: string
  tokens?: number
  done: boolean
  order: number
}

export class ReasoningOutputAccumulator {
  private blocks = new Map<string, ReasoningOutputBlock>()
  private nextOrder = 0

  apply(event: ReasoningOutputEvent): void {
    const existing = this.blocks.get(event.id)
    const block: ReasoningOutputBlock = existing ?? {
      provider: event.provider,
      kind: event.kind,
      text: "",
      done: false,
      order: this.nextOrder++,
    }

    if (typeof event.tokens === "number") {
      block.tokens = (block.tokens ?? 0) + event.tokens
    }
    if (event.kind !== "opaque" && event.kind !== "reasoning-tokens") {
      block.kind = event.kind
    }

    switch (event.phase) {
      case "start":
        break
      case "delta":
        if (typeof event.text === "string") block.text += event.text
        break
      case "final":
        if (typeof event.text === "string") {
          if (block.text.length === 0 || event.text.startsWith(block.text)) block.text = event.text
        }
        block.done = true
        break
    }

    this.blocks.set(event.id, block)
  }

  applyAll(events: Iterable<ReasoningOutputEvent>): void {
    for (const event of events) this.apply(event)
  }

  toParts(): ReasoningOutputUiPart[] {
    return [...this.blocks.entries()]
      .filter(([, block]) => block.kind !== "opaque")
      .sort((a, b) => a[1].order - b[1].order)
      .map(([id, block]) => ({
        type: "tool-ReasoningOutput" as const,
        toolCallId: id,
        toolName: "ReasoningOutput" as const,
        label: REASONING_OUTPUT_LABELS[block.kind],
        input: { text: block.text },
        state: block.done ? ("output-available" as const) : ("input-streaming" as const),
        ...(block.done ? { output: { completed: true } } : {}),
        ...(block.tokens !== undefined ? { tokens: block.tokens } : {}),
      }))
  }

  reset(): void {
    this.blocks.clear()
    this.nextOrder = 0
  }
}
