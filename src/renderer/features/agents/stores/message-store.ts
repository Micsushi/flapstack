"use client"

import { atom } from "jotai"
import { atomFamily } from "jotai/utils"
import { appStore } from "../../../lib/jotai-store"
import { getMessageDate } from "../lib/message-timestamp"

export interface MessagePart {
  type: string
  text?: string
  toolCallId?: string
  state?: string
  input?: any
  output?: any
  result?: any
  [key: string]: any
}

export interface Message {
  id: string
  role: "user" | "assistant" | "system"
  parts?: MessagePart[]
  metadata?: any
  createdAt?: Date
}

export const getPerChatMessageKey = (subChatId: string, messageId: string) =>
  `${subChatId}:::${messageId}`

export const messagesByChatAtom = atomFamily((_subChatId: string) =>
  atom<Map<string, Message>>(new Map()),
)

export const messageAtomFamily = atomFamily((messageKey: string) => {
  const separatorIndex = messageKey.indexOf(":::")
  const subChatId = messageKey.slice(0, separatorIndex)
  const messageId = messageKey.slice(separatorIndex + 3)
  return atom((get) => get(messagesByChatAtom(subChatId)).get(messageId) ?? null)
})

const activeMessageIdsByChat = new Map<string, Set<string>>()

export const messageIdsAtom = atom<string[]>([])

const messageRolesAtom = atom<Map<string, "user" | "assistant" | "system">>(new Map())

export const messageIdsPerChatAtom = atomFamily((_subChatId: string) => atom<string[]>([]))

export const messageRolesPerChatAtom = atomFamily((_subChatId: string) =>
  atom<Map<string, "user" | "assistant" | "system">>(new Map()),
)

export const streamingMessageIdAtom = atom<string | null>(null)

export const chatStatusAtom = atom<string>("ready")

export const isRollingBackAtom = atom<boolean>(false)

export const currentSubChatIdAtom = atom<string>("default")

export const lastMessageIdAtom = atom((get) => {
  const ids = get(messageIdsAtom)
  return ids.length > 0 ? ids[ids.length - 1] : null
})

export const isLastMessageAtomFamily = atomFamily((messageId: string) =>
  atom((get) => get(lastMessageIdAtom) === messageId),
)

export const isLastMessagePerChatAtomFamily = atomFamily((key: string) => {
  const sepIdx = key.indexOf(":")
  const subChatId = key.slice(0, sepIdx)
  const messageId = key.slice(sepIdx + 1)
  return atom((get) => {
    const ids = get(messageIdsPerChatAtom(subChatId))
    return ids.length > 0 && ids[ids.length - 1] === messageId
  })
})

export const isMessageStreamingAtomFamily = atomFamily((messageId: string) =>
  atom((get) => {
    const streamingId = get(streamingMessageIdAtom)
    const lastId = get(lastMessageIdAtom)
    return messageId === lastId && streamingId === messageId
  }),
)

const textPartCache = new Map<string, string>()

export const textPartAtomFamily = atomFamily((key: string) => {
  const sepIdx = key.lastIndexOf(":")
  const messageKey = key.slice(0, sepIdx)
  const partIndexStr = key.slice(sepIdx + 1)
  const partIndex = parseInt(partIndexStr!, 10)

  return atom((get) => {
    const message = get(messageAtomFamily(messageKey))
    const parts = message?.parts || []
    const part = parts[partIndex]
    const text = part?.type === "text" ? part.text || "" : ""

    const cached = textPartCache.get(key)
    if (cached === text) {
      return cached
    }

    textPartCache.set(key, text)
    return text
  })
})

interface PartStructure {
  type: string
  toolCallId?: string
  state?: string
  inputJson?: string
  hasOutput?: boolean
  hasResult?: boolean
  hasError?: boolean
  hasText?: boolean
}

interface MessageStructure {
  id: string
  role: "user" | "assistant" | "system"
  partsStructure: PartStructure[]
  metadata?: any
}

const messageStructureCache = new Map<string, MessageStructure>()

export const messageStructureAtomFamily = atomFamily((messageKey: string) =>
  atom((get) => {
    const message = get(messageAtomFamily(messageKey))
    if (!message) return null

    const partsStructure: PartStructure[] = (message.parts || []).map((part: any) => {
      const structure: PartStructure = {
        type: part.type,
      }
      if (part.toolCallId) structure.toolCallId = part.toolCallId
      if (part.state) structure.state = part.state
      if (part.input) structure.inputJson = JSON.stringify(part.input)
      if (part.output !== undefined) structure.hasOutput = true
      if (part.result !== undefined) structure.hasResult = true
      if (part.error !== undefined || part.errorText !== undefined) structure.hasError = true
      if (part.type === "text") structure.hasText = !!part.text?.trim()
      return structure
    })

    const newStructure: MessageStructure = {
      id: message.id,
      role: message.role,
      partsStructure,
      metadata: message.metadata,
    }

    const cached = messageStructureCache.get(messageKey)
    if (cached) {
      if (
        cached.id === newStructure.id &&
        cached.role === newStructure.role &&
        cached.partsStructure.length === newStructure.partsStructure.length &&
        cached.partsStructure.every((p, i) => {
          const n = newStructure.partsStructure[i]
          return (
            p.type === n?.type &&
            p.toolCallId === n?.toolCallId &&
            p.state === n?.state &&
            p.inputJson === n?.inputJson &&
            p.hasOutput === n?.hasOutput &&
            p.hasResult === n?.hasResult &&
            p.hasError === n?.hasError &&
            p.hasText === n?.hasText
          )
        }) &&
        cached.metadata === message.metadata
      ) {
        return cached
      }
    }

    messageStructureCache.set(messageKey, newStructure)
    return newStructure
  }),
)

const userMessageIdsCacheByChat = new Map<string, string[]>()
export const userMessageIdsAtom = atom((get) => {
  const ids = get(messageIdsAtom)
  const roles = get(messageRolesAtom)
  const subChatId = get(currentSubChatIdAtom)
  const newUserIds = ids.filter((id) => roles.get(id) === "user")

  const cached = userMessageIdsCacheByChat.get(subChatId)
  if (
    cached &&
    newUserIds.length === cached.length &&
    newUserIds.every((id, i) => id === cached[i])
  ) {
    return cached
  }

  userMessageIdsCacheByChat.set(subChatId, newUserIds)
  return newUserIds
})

const userMessageIdsPerChatCache = new Map<string, string[]>()
export const userMessageIdsPerChatAtom = atomFamily((subChatId: string) =>
  atom((get) => {
    const ids = get(messageIdsPerChatAtom(subChatId))
    const roles = get(messageRolesPerChatAtom(subChatId))
    const newUserIds = ids.filter((id) => roles.get(id) === "user")

    const cached = userMessageIdsPerChatCache.get(subChatId)
    if (
      cached &&
      newUserIds.length === cached.length &&
      newUserIds.every((id, i) => id === cached[i])
    ) {
      return cached
    }

    userMessageIdsPerChatCache.set(subChatId, newUserIds)
    return newUserIds
  }),
)

export type MessageGroupType = { userMsgId: string; assistantMsgIds: string[] }
const messageGroupsCacheByChat = new Map<string, MessageGroupType[]>()

export const messageGroupsAtom = atom((get) => {
  const ids = get(messageIdsAtom)
  const roles = get(messageRolesAtom)
  const subChatId = get(currentSubChatIdAtom)

  const groups: MessageGroupType[] = []
  let currentGroup: MessageGroupType | null = null

  for (const id of ids) {
    const role = roles.get(id)
    if (!role) continue

    if (role === "user") {
      if (currentGroup) {
        groups.push(currentGroup)
      }
      currentGroup = { userMsgId: id, assistantMsgIds: [] }
    } else if (currentGroup && role === "assistant") {
      currentGroup.assistantMsgIds.push(id)
    }
  }

  if (currentGroup) {
    groups.push(currentGroup)
  }

  const cachedMessageGroups = messageGroupsCacheByChat.get(subChatId) ?? []
  if (groups.length === cachedMessageGroups.length) {
    let allMatch = true
    for (let i = 0; i < groups.length; i++) {
      const newGroup = groups[i]
      const cachedGroup = cachedMessageGroups[i]
      if (
        newGroup.userMsgId !== cachedGroup?.userMsgId ||
        newGroup.assistantMsgIds.length !== cachedGroup?.assistantMsgIds.length ||
        !newGroup.assistantMsgIds.every((id, j) => id === cachedGroup?.assistantMsgIds[j])
      ) {
        allMatch = false
        break
      }
    }
    if (allMatch) {
      return cachedMessageGroups
    }
  }

  messageGroupsCacheByChat.set(subChatId, groups)
  return groups
})

function buildMessageGroups(ids: string[], roles: Map<string, string>): MessageGroupType[] {
  const groups: MessageGroupType[] = []
  let currentGroup: MessageGroupType | null = null

  for (const id of ids) {
    const role = roles.get(id)
    if (!role) continue

    if (role === "user") {
      if (currentGroup) groups.push(currentGroup)
      currentGroup = { userMsgId: id, assistantMsgIds: [] }
    } else if (currentGroup && role === "assistant") {
      currentGroup.assistantMsgIds.push(id)
    }
  }

  if (currentGroup) groups.push(currentGroup)
  return groups
}

const messageGroupsPerChatCache = new Map<string, MessageGroupType[]>()
export const messageGroupsPerChatAtom = atomFamily((subChatId: string) =>
  atom((get) => {
    const ids = get(messageIdsPerChatAtom(subChatId))
    const roles = get(messageRolesPerChatAtom(subChatId))
    const groups = buildMessageGroups(ids, roles as Map<string, string>)

    const cached = messageGroupsPerChatCache.get(subChatId) ?? []
    if (groups.length === cached.length) {
      let allMatch = true
      for (let i = 0; i < groups.length; i++) {
        const newGroup = groups[i]
        const cachedGroup = cached[i]
        if (
          newGroup?.userMsgId !== cachedGroup?.userMsgId ||
          newGroup?.assistantMsgIds.length !== cachedGroup?.assistantMsgIds.length ||
          !newGroup?.assistantMsgIds.every((id, j) => id === cachedGroup?.assistantMsgIds[j])
        ) {
          allMatch = false
          break
        }
      }
      if (allMatch) {
        return cached
      }
    }

    messageGroupsPerChatCache.set(subChatId, groups)
    return groups
  }),
)

const assistantIdsPerChatCache = new Map<string, string[]>()
export const assistantIdsPerChatAtomFamily = atomFamily((key: string) => {
  const sepIdx = key.indexOf(":")
  const subChatId = key.slice(0, sepIdx)
  const userMsgId = key.slice(sepIdx + 1)
  return atom((get) => {
    const groups = get(messageGroupsPerChatAtom(subChatId))
    const group = groups.find((g) => g.userMsgId === userMsgId)
    const newIds = group?.assistantMsgIds ?? []
    const cached = assistantIdsPerChatCache.get(key)

    if (cached && cached.length === newIds.length && cached.every((id, i) => id === newIds[i])) {
      return cached
    }

    assistantIdsPerChatCache.set(key, newIds)
    return newIds
  })
})

export const isLastUserMessagePerChatAtomFamily = atomFamily((key: string) => {
  const sepIdx = key.indexOf(":")
  const subChatId = key.slice(0, sepIdx)
  const userMsgId = key.slice(sepIdx + 1)
  return atom((get) => {
    const userIds = get(userMessageIdsPerChatAtom(subChatId))
    return userIds[userIds.length - 1] === userMsgId
  })
})

const assistantIdsCacheByChat = new Map<string, string[]>()
export const assistantIdsForUserMsgAtomFamily = atomFamily((userMsgId: string) =>
  atom((get) => {
    const groups = get(messageGroupsAtom)
    const subChatId = get(currentSubChatIdAtom)
    const group = groups.find((g) => g.userMsgId === userMsgId)
    const newIds = group?.assistantMsgIds ?? []

    const cacheKey = `${subChatId}:${userMsgId}`
    const cached = assistantIdsCacheByChat.get(cacheKey)
    if (cached && cached.length === newIds.length && cached.every((id, i) => id === newIds[i])) {
      return cached
    }

    assistantIdsCacheByChat.set(cacheKey, newIds)
    return newIds
  }),
)

export const isLastUserMessageAtomFamily = atomFamily((userMsgId: string) =>
  atom((get) => {
    const userIds = get(userMessageIdsAtom)
    return userIds[userIds.length - 1] === userMsgId
  }),
)

export const isStreamingAtom = atom((get) => {
  const status = get(chatStatusAtom)
  return status === "streaming" || status === "submitted"
})

export const hasMessagesAtom = atom((get) => {
  const ids = get(messageIdsAtom)
  return ids.length > 0
})

const lastAssistantCacheByChat = new Map<string, { id: string | null; msg: Message | null }>()

export const lastAssistantMessageAtom = atom((get) => {
  const ids = get(messageIdsAtom)
  const roles = get(messageRolesAtom)
  const subChatId = get(currentSubChatIdAtom)

  let lastAssistantId: string | null = null
  for (let i = ids.length - 1; i >= 0; i--) {
    if (roles.get(ids[i]!) === "assistant") {
      lastAssistantId = ids[i]!
      break
    }
  }

  const cached = lastAssistantCacheByChat.get(subChatId)

  if (!lastAssistantId) {
    lastAssistantCacheByChat.set(subChatId, { id: null, msg: null })
    return null
  }

  if (lastAssistantId === cached?.id && cached.msg) {
    const freshMsg = get(messageAtomFamily(getPerChatMessageKey(subChatId, lastAssistantId)))
    if (freshMsg === cached.msg) {
      return cached.msg
    }
    lastAssistantCacheByChat.set(subChatId, { id: lastAssistantId, msg: freshMsg })
    return freshMsg
  }

  const msg = get(messageAtomFamily(getPerChatMessageKey(subChatId, lastAssistantId)))
  lastAssistantCacheByChat.set(subChatId, { id: lastAssistantId, msg })
  return msg
})

export const hasUnapprovedPlanAtom = atom((get) => {
  const lastAssistant = get(lastAssistantMessageAtom)
  if (!lastAssistant) return false

  const parts = lastAssistant.parts || []
  for (const part of parts) {
    if (part.type === "tool-invocation" && part.toolName === "ExitPlanMode") {
      if (!part.result) return true
    }
  }
  return false
})

type TokenData = {
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  reasoningTokens: number
  totalTokens: number
  messageCount: number
  totalMessageCount: number
  lastMsgOutputTokens: number
  lastMsgPartsKey: string
}
const tokenDataCacheByChat = new Map<string, TokenData>()

export const messageTokenDataAtom = atom((get) => {
  const ids = get(messageIdsAtom)
  const subChatId = get(currentSubChatIdAtom)

  const lastId = ids[ids.length - 1]
  const lastMsg = lastId ? get(messageAtomFamily(getPerChatMessageKey(subChatId, lastId))) : null
  const lastMsgOutputTokens = (lastMsg?.metadata as any)?.outputTokens || 0
  const lastMsgParts = (lastMsg as any)?.parts as
    Array<{ type?: string; state?: string }> | undefined
  const lastPart = lastMsgParts?.[lastMsgParts.length - 1]
  const lastMsgPartsKey = `${lastMsgParts?.length ?? 0}:${lastPart?.type ?? ""}:${(lastPart as any)?.state ?? ""}`

  const cached = tokenDataCacheByChat.get(subChatId)

  if (
    cached &&
    ids.length === cached.totalMessageCount &&
    lastMsgOutputTokens === cached.lastMsgOutputTokens &&
    lastMsgPartsKey === cached.lastMsgPartsKey
  ) {
    return cached
  }

  let startIndex = 0
  for (let i = 0; i < ids.length; i++) {
    const msg = get(messageAtomFamily(getPerChatMessageKey(subChatId, ids[i]!)))
    const parts = (msg as any)?.parts as Array<{ type?: string; state?: string }> | undefined
    if (
      parts?.some(
        (part) =>
          part.type === "tool-Compact" &&
          (part.state === "output-available" || part.state === "result"),
      )
    ) {
      startIndex = i
    }
  }

  let inputTokens = 0
  let outputTokens = 0
  let cacheReadTokens = 0
  let cacheWriteTokens = 0
  let reasoningTokens = 0
  for (let i = startIndex; i < ids.length; i++) {
    const msg = get(messageAtomFamily(getPerChatMessageKey(subChatId, ids[i]!)))
    const metadata = msg?.metadata as any
    if (metadata) {
      inputTokens += metadata.inputTokens || 0
      outputTokens += metadata.outputTokens || 0
      cacheReadTokens += metadata.cacheReadInputTokens || 0
      cacheWriteTokens += metadata.cacheCreationInputTokens || 0
      reasoningTokens += metadata.reasoningTokens || 0
    }
  }
  const messageCount = Math.max(0, ids.length - startIndex)

  const newTokenData: TokenData = {
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    reasoningTokens,
    totalTokens: inputTokens + outputTokens,
    messageCount,
    totalMessageCount: ids.length,
    lastMsgOutputTokens,
    lastMsgPartsKey,
  }

  tokenDataCacheByChat.set(subChatId, newTokenData)
  return newTokenData
})

const previousMessageState = new Map<
  string,
  {
    partsLength: number
    lastPartText: string | undefined
    lastPartState: string | undefined
    lastPartInputJson: string | undefined
    metadataJson: string | undefined
    lastPartInputRef: unknown
    metadataRef: unknown
  }
>()

function hasMessageChanged(subChatId: string, msgId: string, msg: Message): boolean {
  const cacheKey = `${subChatId}:${msgId}`
  const prev = previousMessageState.get(cacheKey)
  const parts = msg.parts || []
  const lastPart = parts[parts.length - 1]
  const lastPartInput = lastPart?.input
  const metadata = msg.metadata

  const canReuseJson =
    prev !== undefined && prev.lastPartInputRef === lastPartInput && prev.metadataRef === metadata

  const current = {
    partsLength: parts.length,
    lastPartText: lastPart?.text,
    lastPartState: lastPart?.state,
    lastPartInputJson: canReuseJson
      ? prev.lastPartInputJson
      : lastPartInput
        ? JSON.stringify(lastPartInput)
        : undefined,
    metadataJson: canReuseJson
      ? prev.metadataJson
      : metadata
        ? JSON.stringify(metadata)
        : undefined,
    lastPartInputRef: lastPartInput,
    metadataRef: metadata,
  }

  if (!prev) {
    previousMessageState.set(cacheKey, current)
    return true
  }

  const changed =
    prev.partsLength !== current.partsLength ||
    prev.lastPartText !== current.lastPartText ||
    prev.lastPartState !== current.lastPartState ||
    prev.lastPartInputJson !== current.lastPartInputJson ||
    prev.metadataJson !== current.metadataJson

  if (changed) {
    previousMessageState.set(cacheKey, current)
  } else if (!canReuseJson) {
    prev.lastPartInputRef = lastPartInput
    prev.metadataRef = metadata
  }

  return changed
}

function messageIdsMatch(messages: Message[], ids: readonly string[]): boolean {
  if (messages.length !== ids.length) return false
  for (let i = 0; i < messages.length; i++) {
    if (messages[i].id !== ids[i]) return false
  }
  return true
}

function messageRolesMatch(
  messages: Message[],
  roles: Map<string, "user" | "assistant" | "system">,
): boolean {
  for (const msg of messages) {
    if (roles.get(msg.id) !== msg.role) return false
  }
  return true
}

export const syncMessagesWithStatusAtom = atom(
  null,
  (
    get,
    set,
    payload: { messages: Message[]; status: string; subChatId?: string; updateGlobal?: boolean },
  ) => {
    const { messages, status, subChatId, updateGlobal = true } = payload

    const prevSubChatId = get(currentSubChatIdAtom)
    const currentSubChatId = subChatId ?? prevSubChatId
    let globalIdsChanged = false
    let globalRolesChanged = false

    if (updateGlobal) {
      if (subChatId && subChatId !== prevSubChatId) {
        set(currentSubChatIdAtom, subChatId)
      }

      const prevStatus = get(chatStatusAtom)
      if (status !== prevStatus) {
        set(chatStatusAtom, status)
      }
    }

    let previousMessageDate: Date | null = null
    for (const msg of messages) {
      const messageDate = getMessageDate(msg)
      if (messageDate) {
        previousMessageDate = messageDate
        if (!msg.metadata?.createdAt) {
          msg.metadata = { ...msg.metadata, createdAt: messageDate.toISOString() }
        }
      } else if (previousMessageDate) {
        msg.metadata = { ...msg.metadata, createdAt: previousMessageDate.toISOString() }
      }
    }

    let newIdsCache: string[] | null = null
    const buildIds = () => (newIdsCache ??= messages.map((m) => m.id))

    let newRolesCache: Map<string, "user" | "assistant" | "system"> | null = null
    const buildRoles = () => {
      if (!newRolesCache) {
        newRolesCache = new Map<string, "user" | "assistant" | "system">()
        for (const msg of messages) {
          newRolesCache.set(msg.id, msg.role)
        }
      }
      return newRolesCache
    }

    const rolesDiffer = (
      currentRoles: Map<string, "user" | "assistant" | "system">,
      idsChanged: boolean,
    ) => {
      if (idsChanged && buildRoles().size !== currentRoles.size) return true
      return !messageRolesMatch(messages, currentRoles)
    }

    if (updateGlobal) {
      const currentIds = get(messageIdsAtom)
      const currentRoles = get(messageRolesAtom)

      globalIdsChanged = !messageIdsMatch(messages, currentIds)

      if (globalIdsChanged) {
        set(messageIdsAtom, buildIds())
      }

      globalRolesChanged = rolesDiffer(currentRoles, globalIdsChanged)

      if (globalRolesChanged) {
        set(messageRolesAtom, buildRoles())
      }
    }

    const perChatIds = get(messageIdsPerChatAtom(currentSubChatId))
    const perChatIdsChanged = !messageIdsMatch(messages, perChatIds)

    if (perChatIdsChanged) {
      set(messageIdsPerChatAtom(currentSubChatId), buildIds())
    }

    const perChatRoles = get(messageRolesPerChatAtom(currentSubChatId))
    const perChatRolesChanged = rolesDiffer(perChatRoles, perChatIdsChanged)

    if (perChatRolesChanged) {
      set(messageRolesPerChatAtom(currentSubChatId), buildRoles())
    }

    const currentMessages = get(messagesByChatAtom(currentSubChatId))
    let messagesChanged = currentMessages.size !== messages.length
    const copyOnWrite = !perChatIdsChanged && !messagesChanged
    let nextMessages: Map<string, Message> | null = copyOnWrite ? null : new Map<string, Message>()
    const lastMessageId = messages[messages.length - 1]?.id ?? null
    for (const msg of messages) {
      const currentMessage = currentMessages.get(msg.id)
      const msgChanged = hasMessageChanged(currentSubChatId, msg.id, msg)
      const isLastMessage = msg.id === lastMessageId

      if (msgChanged || !currentMessage || isLastMessage) {
        nextMessages ??= new Map(currentMessages)
        nextMessages.set(msg.id, {
          ...msg,
          parts: msg.parts?.map((part: any) => ({
            ...part,
            input: part.input ? { ...part.input } : undefined,
          })),
        })
        messagesChanged = true
      } else if (nextMessages) {
        nextMessages.set(msg.id, currentMessage)
      }
    }
    if (messagesChanged && nextMessages) {
      set(messagesByChatAtom(currentSubChatId), nextMessages)
    }

    const previousIds = activeMessageIdsByChat.get(currentSubChatId)
    if (perChatIdsChanged || !previousIds) {
      const newIdsSet = new Set(buildIds())
      if (previousIds) {
        for (const oldId of previousIds) {
          if (!newIdsSet.has(oldId)) {
            messageAtomFamily.remove(getPerChatMessageKey(currentSubChatId, oldId))
            previousMessageState.delete(`${currentSubChatId}:${oldId}`)
            assistantIdsCacheByChat.delete(`${currentSubChatId}:${oldId}`)
            assistantIdsPerChatCache.delete(`${currentSubChatId}:${oldId}`)
            isLastMessagePerChatAtomFamily.remove(`${currentSubChatId}:${oldId}`)
            assistantIdsPerChatAtomFamily.remove(`${currentSubChatId}:${oldId}`)
            isLastUserMessagePerChatAtomFamily.remove(`${currentSubChatId}:${oldId}`)
          }
        }
      }

      activeMessageIdsByChat.set(currentSubChatId, newIdsSet)
    }

    if (updateGlobal) {
      if (status === "streaming" || status === "submitted") {
        set(streamingMessageIdAtom, lastMessageId)
      } else {
        set(streamingMessageIdAtom, null)
      }
    }
  },
)

export const syncMessagesAtom = atom(null, (get, set, messages: Message[]) => {
  set(syncMessagesWithStatusAtom, { messages, status: get(chatStatusAtom) })
})

export function clearSubChatCaches(subChatId: string): {
  messageIds: string[]
  toolCallIds: string[]
} {
  const clearedMessageIds: string[] = []
  const clearedToolCallIds = new Set<string>()

  const isMessageIdOwnedOnlyByThisChat = (messageId: string) => {
    for (const [otherSubChatId, ids] of activeMessageIdsByChat) {
      if (otherSubChatId === subChatId) continue
      if (ids.has(messageId)) return false
    }
    return true
  }

  const activeIds = activeMessageIdsByChat.get(subChatId)
  if (activeIds) {
    for (const id of activeIds) {
      const messageKey = getPerChatMessageKey(subChatId, id)
      const message = appStore.get(messageAtomFamily(messageKey))
      clearedMessageIds.push(id)

      for (const part of message?.parts || []) {
        if (typeof part?.toolCallId === "string" && part.toolCallId.length > 0) {
          clearedToolCallIds.add(part.toolCallId)
        }
      }

      messageAtomFamily.remove(messageKey)
      previousMessageState.delete(`${subChatId}:${id}`)
      assistantIdsCacheByChat.delete(`${subChatId}:${id}`)
      assistantIdsPerChatCache.delete(`${subChatId}:${id}`)
      isLastMessagePerChatAtomFamily.remove(`${subChatId}:${id}`)
      assistantIdsPerChatAtomFamily.remove(`${subChatId}:${id}`)
      isLastUserMessagePerChatAtomFamily.remove(`${subChatId}:${id}`)

      if (isMessageIdOwnedOnlyByThisChat(id)) {
        isLastMessageAtomFamily.remove(id)
        isMessageStreamingAtomFamily.remove(id)
        assistantIdsForUserMsgAtomFamily.remove(id)
        isLastUserMessageAtomFamily.remove(id)
      }

      messageStructureCache.delete(messageKey)
      messageStructureAtomFamily.remove(messageKey)

      const partPrefix = `${messageKey}:`
      const textPartKeysToDelete: string[] = []
      for (const key of textPartCache.keys()) {
        if (key.startsWith(partPrefix)) {
          textPartKeysToDelete.push(key)
        }
      }
      for (const key of textPartKeysToDelete) {
        textPartCache.delete(key)
        textPartAtomFamily.remove(key)
      }
    }
    activeMessageIdsByChat.delete(subChatId)
  }
  appStore.set(messagesByChatAtom(subChatId), new Map())
  messagesByChatAtom.remove(subChatId)

  messageIdsPerChatAtom.remove(subChatId)
  messageRolesPerChatAtom.remove(subChatId)
  userMessageIdsPerChatAtom.remove(subChatId)
  messageGroupsPerChatAtom.remove(subChatId)

  userMessageIdsCacheByChat.delete(subChatId)
  userMessageIdsPerChatCache.delete(subChatId)
  messageGroupsCacheByChat.delete(subChatId)
  messageGroupsPerChatCache.delete(subChatId)
  lastAssistantCacheByChat.delete(subChatId)
  tokenDataCacheByChat.delete(subChatId)

  return {
    messageIds: clearedMessageIds,
    toolCallIds: Array.from(clearedToolCallIds),
  }
}

export function clearAllCaches() {
  for (const subChatId of activeMessageIdsByChat.keys()) {
    clearSubChatCaches(subChatId)
  }

  const remainingStructureIds = Array.from(messageStructureCache.keys())
  for (const messageId of remainingStructureIds) {
    messageStructureAtomFamily.remove(messageId)
  }
  messageStructureCache.clear()

  const remainingTextPartKeys = Array.from(textPartCache.keys())
  for (const key of remainingTextPartKeys) {
    textPartAtomFamily.remove(key)
  }
  textPartCache.clear()
}
