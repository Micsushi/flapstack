export interface AgentMessageMetadata {
  streamState?: "streaming" | "success" | "failure" | "cancelled"
  runId?: string
  transport?: string
  model?: string
  sessionId?: string
  totalCostUsd?: number
  inputTokens?: number
  outputTokens?: number
  reasoningTokens?: number
  totalTokens?: number
  cacheReadInputTokens?: number
  cacheCreationInputTokens?: number
  finalTextId?: string
  durationMs?: number
  startedAt?: number
  resultSubtype?: string
}

function tokenCount(value: number | undefined): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0
}

export function resolveMessageTokenUsage(metadata?: AgentMessageMetadata) {
  const inputTokens = tokenCount(metadata?.inputTokens)
  const cachedTokens =
    tokenCount(metadata?.cacheReadInputTokens) + tokenCount(metadata?.cacheCreationInputTokens)
  const outputTokens = tokenCount(metadata?.outputTokens)
  const normalizedModel = metadata?.model?.toLowerCase() ?? ""
  const inputIncludesCachedTokens =
    metadata?.transport === "codex-runtime" ||
    normalizedModel.includes("codex") ||
    normalizedModel.startsWith("gpt-")
  const totalTokens = Math.max(
    tokenCount(metadata?.totalTokens),
    inputTokens + outputTokens + (inputIncludesCachedTokens ? 0 : cachedTokens),
  )
  return { inputTokens, cachedTokens, outputTokens, totalTokens }
}

export function resolveChatTokenUsage(
  messages: ReadonlyArray<{ role?: string; metadata?: AgentMessageMetadata }>,
  latestUsage?: AgentMessageMetadata,
): number {
  const usageByRun = new Map<string, number>()
  let usageWithoutRun = 0
  for (const message of messages) {
    if (message.role !== "assistant") continue
    const total = resolveMessageTokenUsage(message.metadata).totalTokens
    if (total === 0) continue
    const runId = message.metadata?.runId
    if (runId) usageByRun.set(runId, Math.max(usageByRun.get(runId) ?? 0, total))
    else usageWithoutRun += total
  }
  if (latestUsage) {
    const total = resolveMessageTokenUsage(latestUsage).totalTokens
    if (latestUsage.runId) {
      usageByRun.set(latestUsage.runId, Math.max(usageByRun.get(latestUsage.runId) ?? 0, total))
    } else {
      usageWithoutRun += total
    }
  }
  return usageWithoutRun + [...usageByRun.values()].reduce((sum, value) => sum + value, 0)
}
