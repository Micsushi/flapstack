"use client"

const textPartStore = new Map<string, string>()

const textPartSubscribers = new Map<string, Set<() => void>>()

export function clearTextPartStoreByMessageIds(subChatId: string, messageIds: string[]) {
  if (messageIds.length === 0) return
  const subChatPrefix = `${subChatId}:`
  const messageIdSet = new Set(messageIds)

  for (const key of Array.from(textPartStore.keys())) {
    if (!key.startsWith(subChatPrefix)) continue
    const suffix = key.slice(subChatPrefix.length)
    const separatorIndex = suffix.lastIndexOf(":")
    if (separatorIndex === -1) continue
    const messageId = suffix.slice(0, separatorIndex)
    if (messageIdSet.has(messageId)) {
      textPartStore.delete(key)
    }
  }

  for (const key of Array.from(textPartSubscribers.keys())) {
    if (!key.startsWith(subChatPrefix)) continue
    const suffix = key.slice(subChatPrefix.length)
    const separatorIndex = suffix.lastIndexOf(":")
    if (separatorIndex === -1) continue
    const messageId = suffix.slice(0, separatorIndex)
    if (messageIdSet.has(messageId)) {
      textPartSubscribers.delete(key)
    }
  }
}
