export {
  buildReasoningTimerState,
  formatReasoningDuration,
  formatReasoningStatus,
} from "../../../../shared/reasoning-duration"

const reasoningStartedAtByMessage = new Map<string, number>()

export function getReasoningStartedAt(messageKey: string, preferred?: number): number {
  const existing = reasoningStartedAtByMessage.get(messageKey)
  if (existing !== undefined) return existing
  const startedAt = preferred ?? Date.now()
  reasoningStartedAtByMessage.set(messageKey, startedAt)
  return startedAt
}

export function clearReasoningStartedAtByMessageIds(
  subChatId: string,
  messageIds: readonly string[],
): void {
  for (const messageId of messageIds) {
    reasoningStartedAtByMessage.delete(`${subChatId}:${messageId}`)
  }
}

import.meta.hot?.dispose(() => reasoningStartedAtByMessage.clear())
