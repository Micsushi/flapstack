interface CachedToolState {
  state: string | undefined
  inputJson: string
  outputJson: string
}

const toolStateCache = new Map<string, CachedToolState>()

export function clearToolStateCachesByToolCallIds(toolCallIds: string[]) {
  for (const toolCallId of toolCallIds) {
    toolStateCache.delete(toolCallId)
    askUserStateCache.delete(toolCallId)
  }
}

function getToolStateSnapshot(part: any): CachedToolState {
  return {
    state: part.state,
    inputJson: JSON.stringify(part.input || {}),
    outputJson: JSON.stringify(part.output || {}),
  }
}

function hasToolStateChanged(toolCallId: string, part: any): boolean {
  const cached = toolStateCache.get(toolCallId)
  const current = getToolStateSnapshot(part)

  if (!cached) {
    toolStateCache.set(toolCallId, current)
    return true
  }

  const changed =
    cached.state !== current.state ||
    cached.inputJson !== current.inputJson ||
    cached.outputJson !== current.outputJson

  if (changed) {
    toolStateCache.set(toolCallId, current)
  }

  return changed
}

function arePartsEqual(prev: any, next: any): boolean {
  if (prev.toolCallId !== next.toolCallId) return false
  if (prev.type !== next.type) return false

  const toolCallId = next.toolCallId
  if (!toolCallId) {
    return prev.state === next.state
  }

  const changed = hasToolStateChanged(toolCallId, next)

  return !changed
}

function isToolCompleted(part: any): boolean {
  if (part.output !== undefined && part.output !== null) return true
  if (part.state === "error") return true
  if (part.state === "result") return true
  return false
}

export function areToolPropsEqual(
  prevProps: { part: any; chatStatus?: string },
  nextProps: { part: any; chatStatus?: string },
): boolean {
  const partsEqual = arePartsEqual(prevProps.part, nextProps.part)

  if (!partsEqual) return false

  if (isToolCompleted(nextProps.part)) {
    return true
  }

  if (prevProps.chatStatus !== nextProps.chatStatus) return false

  return true
}

export function areTaskToolPropsEqual(
  prevProps: { part: any; nestedTools: any[]; chatStatus?: string },
  nextProps: { part: any; nestedTools: any[]; chatStatus?: string },
): boolean {
  if (!arePartsEqual(prevProps.part, nextProps.part)) return false

  const prevNested = prevProps.nestedTools || []
  const nextNested = nextProps.nestedTools || []

  if (prevNested.length !== nextNested.length) return false

  for (let i = 0; i < prevNested.length; i++) {
    if (!arePartsEqual(prevNested[i], nextNested[i])) return false
  }

  const mainCompleted = isToolCompleted(nextProps.part)
  const allNestedCompleted = nextNested.every(isToolCompleted)

  if (mainCompleted && allNestedCompleted) {
    return true
  }

  if (prevProps.chatStatus !== nextProps.chatStatus) return false

  return true
}

export function areExploringGroupPropsEqual(
  prevProps: { parts: any[]; chatStatus?: string; isStreaming: boolean },
  nextProps: { parts: any[]; chatStatus?: string; isStreaming: boolean },
): boolean {
  const prevParts = prevProps.parts || []
  const nextParts = nextProps.parts || []

  if (prevParts.length !== nextParts.length) return false

  for (let i = 0; i < prevParts.length; i++) {
    if (!arePartsEqual(prevParts[i], nextParts[i])) return false
  }

  if (prevProps.isStreaming !== nextProps.isStreaming) return false

  const allCompleted = nextParts.every(isToolCompleted)
  if (allCompleted) {
    return true
  }

  if (prevProps.chatStatus !== nextProps.chatStatus) return false

  return true
}

export function isPlanFile(filePath: string): boolean {
  if (filePath.includes("claude-sessions") && filePath.includes("/plans/")) {
    return true
  }
  const fileName = filePath.split("/").pop()?.toLowerCase() || ""
  if (fileName.includes("plan") && fileName.endsWith(".md")) {
    return true
  }
  return false
}

interface CachedAskUserState {
  state: string
  isError: boolean | undefined
  errorText: string | undefined
  inputJson: string
  resultJson: string
}

const askUserStateCache = new Map<string, CachedAskUserState>()

export function areAskUserQuestionPropsEqual(
  prevProps: {
    input: any
    result?: any
    errorText?: string
    state: string
    isError?: boolean
    isStreaming?: boolean
    toolCallId?: string
  },
  nextProps: {
    input: any
    result?: any
    errorText?: string
    state: string
    isError?: boolean
    isStreaming?: boolean
    toolCallId?: string
  },
): boolean {
  if (prevProps.toolCallId !== nextProps.toolCallId) return false

  const toolCallId = nextProps.toolCallId
  if (!toolCallId) {
    return prevProps.state === nextProps.state
  }

  const current: CachedAskUserState = {
    state: nextProps.state,
    isError: nextProps.isError,
    errorText: nextProps.errorText,
    inputJson: JSON.stringify(nextProps.input || {}),
    resultJson: JSON.stringify(nextProps.result || {}),
  }

  const cached = askUserStateCache.get(toolCallId)

  if (!cached) {
    askUserStateCache.set(toolCallId, current)
    return false
  }

  const changed =
    cached.state !== current.state ||
    cached.isError !== current.isError ||
    cached.errorText !== current.errorText ||
    cached.inputJson !== current.inputJson ||
    cached.resultJson !== current.resultJson

  if (changed) {
    askUserStateCache.set(toolCallId, current)
    return false
  }

  if (nextProps.result !== undefined) {
    return true
  }

  if (prevProps.isStreaming !== nextProps.isStreaming) return false

  return true
}
