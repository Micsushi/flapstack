import type { MCPServer, MCPServerStatus, MessageMetadata, UIMessageChunk } from "./types"
import { normalizeClaudeReasoningOutput } from "../../../shared/reasoning-output"

export function createTransformer(options?: {
  isUsingOllama?: boolean
  emitSdkMessageUuid?: boolean
}) {
  const isUsingOllama = options?.isUsingOllama === true
  let textId: string | null = null
  let textStarted = false
  let started = false
  let startTime: number | null = null

  let currentToolCallId: string | null = null
  let currentToolName: string | null = null
  let accumulatedToolInput = ""

  const emittedToolIds = new Set<string>()

  let lastTextId: string | null = null

  let currentParentToolUseId: string | null = null

  const toolIdMapping = new Map<string, string>()

  let lastCompactId: string | null = null
  let compactCounter = 0

  let currentReasoningOutputId: string | null = null
  let accumulatedReasoningOutput = ""
  let inReasoningOutputBlock = false
  let reasoningOutputJsonStarted = false

  let lastMainAssistantUsage: {
    input_tokens: number
    cache_read_input_tokens: number
    cache_creation_input_tokens: number
    output_tokens: number
  } | null = null

  const makeCompositeId = (originalId: string, parentId: string | null): string => {
    if (parentId) return `${parentId}:${originalId}`
    return originalId
  }

  const genId = () => `text-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`

  function* endTextBlock(): Generator<UIMessageChunk> {
    if (textStarted && textId) {
      yield { type: "text-end", id: textId }
      lastTextId = textId
      textStarted = false
      textId = null
    }
  }

  function* endToolInput(): Generator<UIMessageChunk> {
    if (currentToolCallId) {
      emittedToolIds.add(currentToolCallId)

      let parsedInput = {}
      if (accumulatedToolInput) {
        try {
          parsedInput = JSON.parse(accumulatedToolInput)
        } catch (e) {
          console.error(
            "[transform] Failed to parse tool input JSON:",
            (e as Error).message,
            "partial:",
            accumulatedToolInput.slice(0, 120),
          )
          parsedInput = { _raw: accumulatedToolInput, _parseError: true }
        }
      }

      yield {
        type: "tool-input-available",
        toolCallId: currentToolCallId,
        toolName: currentToolName || "unknown",
        input: parsedInput,
        providerMetadata: { custom: { startedAt: Date.now() } },
      }
      currentToolCallId = null
      currentToolName = null
      accumulatedToolInput = ""
    }
  }

  return function* transform(msg: any): Generator<UIMessageChunk> {
    if (msg.parent_tool_use_id !== undefined) {
      currentParentToolUseId = msg.parent_tool_use_id
    }

    if (!started) {
      started = true
      startTime = Date.now()
      yield { type: "start" }
      yield { type: "start-step" }
    }

    if (msg.type === "stream_event" && msg.event?.type === "message_start") {
      currentReasoningOutputId = null
      accumulatedReasoningOutput = ""
      inReasoningOutputBlock = false
    }

    if (msg.type === "stream_event") {
      const event = msg.event
      if (!event) return

      if (event.type === "content_block_start" && event.content_block?.type === "text") {
        yield* endTextBlock()
        yield* endToolInput()
        textId = genId()
        yield { type: "text-start", id: textId }
        textStarted = true
      }

      if (event.type === "content_block_delta" && event.delta?.type === "text_delta") {
        if (!textStarted) {
          yield* endToolInput()
          textId = genId()
          yield { type: "text-start", id: textId }
          textStarted = true
        }
        yield { type: "text-delta", id: textId!, delta: event.delta.text || "" }
      }

      if (event.type === "content_block_stop") {
        if (textStarted) {
          yield* endTextBlock()
        }
        if (currentToolCallId) {
          yield* endToolInput()
        }
      }

      if (event.type === "content_block_start" && event.content_block?.type === "tool_use") {
        yield* endTextBlock()
        yield* endToolInput()

        const originalId = event.content_block.id || genId()
        const compositeId = makeCompositeId(originalId, currentParentToolUseId)
        const toolName = event.content_block.name || "unknown"
        currentToolCallId = compositeId
        currentToolName = toolName
        accumulatedToolInput = ""

        toolIdMapping.set(originalId, compositeId)

        yield {
          type: "tool-input-start",
          toolCallId: compositeId,
          toolName,
        }
      }

      if (event.delta?.type === "input_json_delta" && currentToolCallId) {
        const partialJson = event.delta.partial_json || ""
        accumulatedToolInput += partialJson

        yield {
          type: "tool-input-delta",
          toolCallId: currentToolCallId,
          inputTextDelta: partialJson,
        }
      }

      if (event.type === "content_block_start" && event.content_block?.type === "thinking") {
        const [reasoningOutputStart] = normalizeClaudeReasoningOutput(event)
        if (!reasoningOutputStart) return

        currentReasoningOutputId = reasoningOutputStart.id
        accumulatedReasoningOutput = ""
        inReasoningOutputBlock = true
        reasoningOutputJsonStarted = false
        yield {
          type: "tool-input-start",
          toolCallId: currentReasoningOutputId,
          toolName: "ReasoningOutput",
        }
      }

      if (
        event.delta?.type === "thinking_delta" &&
        currentReasoningOutputId &&
        inReasoningOutputBlock
      ) {
        const [reasoningOutputDelta] = normalizeClaudeReasoningOutput(event)
        if (!reasoningOutputDelta?.text) return

        accumulatedReasoningOutput += reasoningOutputDelta.text

        const escaped = JSON.stringify(reasoningOutputDelta.text).slice(1, -1)
        const prefix = !reasoningOutputJsonStarted ? '{"text":"' : ""
        reasoningOutputJsonStarted = true

        yield {
          type: "tool-input-delta",
          toolCallId: currentReasoningOutputId,
          inputTextDelta: prefix + escaped,
        }
      }

      if (
        event.type === "content_block_stop" &&
        inReasoningOutputBlock &&
        currentReasoningOutputId
      ) {
        const [reasoningOutputFinal] = normalizeClaudeReasoningOutput({
          type: "thinking",
          thinking: accumulatedReasoningOutput,
        })
        yield {
          type: "tool-input-available",
          toolCallId: currentReasoningOutputId,
          toolName: "ReasoningOutput",
          input: { text: reasoningOutputFinal?.text || accumulatedReasoningOutput },
        }
        yield {
          type: "tool-output-available",
          toolCallId: currentReasoningOutputId,
          output: { completed: true },
        }
        emittedToolIds.add(currentReasoningOutputId)
        currentReasoningOutputId = null
        accumulatedReasoningOutput = ""
        inReasoningOutputBlock = false
      }
    }

    if (msg.type === "assistant" && msg.message?.usage && msg.parent_tool_use_id == null) {
      lastMainAssistantUsage = {
        input_tokens: msg.message.usage.input_tokens ?? 0,
        cache_read_input_tokens: msg.message.usage.cache_read_input_tokens ?? 0,
        cache_creation_input_tokens: msg.message.usage.cache_creation_input_tokens ?? 0,
        output_tokens: msg.message.usage.output_tokens ?? 0,
      }
    }

    if (msg.type === "assistant" && msg.message?.content) {
      for (const block of msg.message.content) {
        if (block.type === "thinking" && block.thinking) {
          const [reasoningOutputFinal] = normalizeClaudeReasoningOutput(block)
          const reasoningOutputId = reasoningOutputFinal?.id
          const wasStreamed = reasoningOutputId ? emittedToolIds.has(reasoningOutputId) : false
          const isCurrentlyStreaming = inReasoningOutputBlock

          if (wasStreamed || isCurrentlyStreaming) {
            continue
          }

          const fallbackReasoningOutputId = reasoningOutputId || genId()
          yield {
            type: "tool-input-available",
            toolCallId: fallbackReasoningOutputId,
            toolName: "ReasoningOutput",
            input: { text: reasoningOutputFinal?.text || block.thinking },
          }
          yield {
            type: "tool-output-available",
            toolCallId: fallbackReasoningOutputId,
            output: { completed: true },
          }
        }

        if (block.type === "text") {
          yield* endToolInput()

          if (!textStarted) {
            textId = genId()
            yield { type: "text-start", id: textId }
            yield { type: "text-delta", id: textId, delta: block.text }
            yield { type: "text-end", id: textId }
            lastTextId = textId
            textId = null
          }
        }

        if (block.type === "tool_use") {
          yield* endTextBlock()
          yield* endToolInput()

          if (emittedToolIds.has(block.id)) {
            continue
          }

          emittedToolIds.add(block.id)

          const compositeId = makeCompositeId(block.id, currentParentToolUseId)

          toolIdMapping.set(block.id, compositeId)

          yield {
            type: "tool-input-available",
            toolCallId: compositeId,
            toolName: block.name,
            input: block.input,
            providerMetadata: { custom: { startedAt: Date.now() } },
          }
        }
      }
    }

    if (msg.type === "user" && msg.message?.content && Array.isArray(msg.message.content)) {
      for (const block of msg.message.content) {
        if (block.type === "tool_result") {
          const compositeId = toolIdMapping.get(block.tool_use_id) || block.tool_use_id

          if (block.is_error) {
            yield {
              type: "tool-output-error",
              toolCallId: compositeId,
              errorText: String(block.content),
            }
          } else {
            let output = msg.tool_use_result
            if (!output && typeof block.content === "string") {
              try {
                const parsed = JSON.parse(block.content)
                if (parsed && typeof parsed === "object") {
                  output = parsed
                }
              } catch {}
            }
            output = output || block.content

            yield {
              type: "tool-output-available",
              toolCallId: compositeId,
              output,
            }
          }
        }
      }
    }

    if (msg.type === "system") {
      if (msg.subtype === "init") {
        const mcpServers: MCPServer[] = (msg.mcp_servers || []).map(
          (s: {
            name: string
            status: string
            serverInfo?: {
              name: string
              version: string
              icons?: {
                src: string
                mimeType?: string
                sizes?: string[]
                theme?: "light" | "dark"
              }[]
            }
            error?: string
          }) => ({
            name: s.name,
            status: (["connected", "failed", "pending", "needs-auth"].includes(s.status)
              ? s.status
              : "pending") as MCPServerStatus,
            ...(s.serverInfo && { serverInfo: s.serverInfo }),
            ...(s.error && { error: s.error }),
          }),
        )
        yield {
          type: "session-init",
          tools: msg.tools || [],
          mcpServers,
          plugins: msg.plugins || [],
          skills: msg.skills || [],
        }
      }

      if (msg.subtype === "status" && msg.status === "compacting") {
        lastCompactId = `compact-${Date.now()}-${compactCounter++}`
        yield {
          type: "tool-input-available",
          toolCallId: lastCompactId,
          toolName: "Compact",
          input: { status: "compacting" },
        }
      }

      if (msg.subtype === "compact_boundary") {
        let compactId = lastCompactId
        if (!compactId) {
          compactId = `compact-${Date.now()}-${compactCounter++}`
          yield {
            type: "tool-input-available",
            toolCallId: compactId,
            toolName: "Compact",
            input: { status: "compacting" },
          }
        }
        yield {
          type: "tool-output-available",
          toolCallId: compactId,
          output: { status: "compacted" },
        }
        lastCompactId = null
      }
    }

    if (msg.type === "result") {
      currentParentToolUseId = null
      yield* endTextBlock()
      yield* endToolInput()

      const resultOutputTokens = msg.usage?.output_tokens
      const fallbackUsage = {
        input_tokens: msg.usage?.input_tokens ?? 0,
        cache_read_input_tokens: msg.usage?.cache_read_input_tokens ?? 0,
        cache_creation_input_tokens: msg.usage?.cache_creation_input_tokens ?? 0,
        output_tokens: resultOutputTokens ?? 0,
      }

      const usage = lastMainAssistantUsage ?? fallbackUsage

      const resolvedInputTokens = usage.input_tokens
      const resolvedOutputTokens = resultOutputTokens ?? usage.output_tokens
      const metadata: MessageMetadata = {
        sessionId: msg.session_id,
        inputTokens: resolvedInputTokens,
        cacheReadInputTokens: usage.cache_read_input_tokens,
        cacheCreationInputTokens: usage.cache_creation_input_tokens,
        outputTokens: resolvedOutputTokens,
        totalTokens:
          resolvedInputTokens != null && resolvedOutputTokens != null
            ? resolvedInputTokens + resolvedOutputTokens
            : undefined,
        totalCostUsd: msg.total_cost_usd,
        durationMs: startTime ? Date.now() - startTime : undefined,
        resultSubtype: msg.subtype || "success",
        finalTextId: lastTextId || undefined,
      }
      yield { type: "message-metadata", messageMetadata: metadata }
      yield { type: "finish-step" }
      yield { type: "finish", messageMetadata: metadata }
    }
  }
}
