"use client"

import { useAtomValue } from "jotai"
import {
  createContext,
  memo,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from "react"
import { showMessageJsonAtom } from "../atoms"
import { extractTextMentions, TextMentionBlocks } from "../mentions/render-file-mentions"
import {
  getPerChatMessageKey,
  isLastMessagePerChatAtomFamily,
  messageAtomFamily,
} from "../stores/message-store"
import { useStreamingStatusStore } from "../stores/streaming-status-store"
import { MessageJsonDisplay } from "../ui/message-json-display"
import { AssistantMessageItem } from "./assistant-message-item"

type Message = any

interface MessageStore {
  messages: Message[]
  status: string
  subscribe: (listener: () => void) => () => void
  getSnapshot: () => { messages: Message[]; status: string }
  initMessages: (messages: Message[], status: string) => void
  setMessages: (messages: Message[], status: string) => void
}

function createMessageStore(): MessageStore {
  let messages: Message[] = []
  let status = "ready"
  let listeners = new Set<() => void>()

  const messageSnapshotsMap = new Map<
    string,
    {
      partsCount: number
      textLengths: number[]
      partStates: (string | undefined)[]
    }
  >()

  function getMessageSnapshot(msg: Message) {
    const parts = msg.parts || []
    return {
      partsCount: parts.length,
      textLengths: parts.map((p: any) => (p.type === "text" ? p.text?.length || 0 : -1)),
      partStates: parts.map((p: any) => p.state),
    }
  }

  function hasMessageChanged(msgId: string, newMsg: Message): boolean {
    const existingSnapshot = messageSnapshotsMap.get(msgId)
    const newSnapshot = getMessageSnapshot(newMsg)

    if (!existingSnapshot) {
      return true
    }

    if (existingSnapshot.partsCount !== newSnapshot.partsCount) {
      return true
    }

    for (let i = 0; i < newSnapshot.textLengths.length; i++) {
      if (existingSnapshot.textLengths[i] !== newSnapshot.textLengths[i]) {
        return true
      }
    }

    for (let i = 0; i < newSnapshot.partStates.length; i++) {
      if (existingSnapshot.partStates[i] !== newSnapshot.partStates[i]) {
        return true
      }
    }

    return false
  }

  function stabilizeMessages(newMessages: Message[]): Message[] {
    let anyChanged = false

    for (const msg of newMessages) {
      if (hasMessageChanged(msg.id, msg)) {
        anyChanged = true
        messageSnapshotsMap.set(msg.id, getMessageSnapshot(msg))
      }
    }

    if (newMessages.length !== messages.length) {
      anyChanged = true
    }

    return anyChanged ? [...newMessages] : messages
  }

  return {
    get messages() {
      return messages
    },
    get status() {
      return status
    },

    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },

    getSnapshot() {
      return { messages, status }
    },

    initMessages(newMessages: Message[], newStatus: string) {
      const stabilized = stabilizeMessages(newMessages)
      messages = stabilized
      status = newStatus
    },

    setMessages(newMessages: Message[], newStatus: string) {
      const stabilized = stabilizeMessages(newMessages)
      const messagesChanged = stabilized !== messages
      const statusChanged = newStatus !== status

      if (messagesChanged || statusChanged) {
        messages = stabilized
        status = newStatus
        listeners.forEach((l) => l())
      }
    },
  }
}

const MessageStoreContext = createContext<MessageStore | null>(null)

export function useMessageStoreSync(_messages: Message[], _status: string) {}

export function MessageStoreProvider({
  children,
  messages,
  status,
}: {
  children: React.ReactNode
  messages: Message[]
  status: string
}) {
  const storeRef = useRef<MessageStore | null>(null)
  if (!storeRef.current) {
    storeRef.current = createMessageStore()
    storeRef.current.initMessages(messages, status)
  }

  useLayoutEffect(() => {
    storeRef.current?.setMessages(messages, status)
  }, [messages, status])

  return (
    <MessageStoreContext.Provider value={storeRef.current}>{children}</MessageStoreContext.Provider>
  )
}

export function useMessage(messageId: string) {
  const store = useContext(MessageStoreContext)
  if (!store) throw new Error("useMessage must be used within MessageStoreProvider")

  const prevMessageRef = useRef<any>(null)

  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      return store.subscribe(() => {
        const currentMsg = store.messages.find((m) => m.id === messageId)
        if (currentMsg !== prevMessageRef.current) {
          prevMessageRef.current = currentMsg
          onStoreChange()
        }
      })
    },
    [store, messageId],
  )

  const getSnapshot = useCallback(() => {
    const msg = store.messages.find((m) => m.id === messageId)
    prevMessageRef.current = msg
    return msg
  }, [store, messageId])

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}

export function useMessageIds() {
  const store = useContext(MessageStoreContext)
  if (!store) throw new Error("useMessageIds must be used within MessageStoreProvider")

  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      return store.subscribe(onStoreChange)
    },
    [store],
  )

  const idsRef = useRef<string[]>([])

  const getSnapshot = useCallback(() => {
    const newIds = store.messages.filter((m) => m.role === "assistant").map((m) => m.id)
    if (
      newIds.length === idsRef.current.length &&
      newIds.every((id, i) => id === idsRef.current[i])
    ) {
      return idsRef.current
    }
    idsRef.current = newIds
    return newIds
  }, [store])

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}

export function useStreamingStatus() {
  const store = useContext(MessageStoreContext)
  if (!store) throw new Error("useStreamingStatus must be used within MessageStoreProvider")

  const cacheRef = useRef<{
    isStreaming: boolean
    status: string
    lastMessageId: string | null
  } | null>(null)

  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      return store.subscribe(() => {
        const isStreaming = store.status === "streaming" || store.status === "submitted"
        const lastMsgId =
          store.messages.length > 0 ? store.messages[store.messages.length - 1]?.id : null

        if (
          !cacheRef.current ||
          cacheRef.current.isStreaming !== isStreaming ||
          cacheRef.current.status !== store.status ||
          cacheRef.current.lastMessageId !== lastMsgId
        ) {
          cacheRef.current = { isStreaming, status: store.status, lastMessageId: lastMsgId }
          onStoreChange()
        }
      })
    },
    [store],
  )

  const getSnapshot = useCallback(() => {
    const isStreaming = store.status === "streaming" || store.status === "submitted"
    const lastMsgId =
      store.messages.length > 0 ? store.messages[store.messages.length - 1]?.id : null

    if (
      cacheRef.current &&
      cacheRef.current.isStreaming === isStreaming &&
      cacheRef.current.status === store.status &&
      cacheRef.current.lastMessageId === lastMsgId
    ) {
      return cacheRef.current
    }

    cacheRef.current = { isStreaming, status: store.status, lastMessageId: lastMsgId }
    return cacheRef.current
  }, [store])

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}

interface MessageItemWrapperProps {
  messageId: string
  subChatId: string
  chatId: string
  isMobile: boolean
  sandboxSetupStatus: "cloning" | "ready" | "error"
}

function useIsLastMessage(messageId: string) {
  const store = useContext(MessageStoreContext)
  if (!store) throw new Error("useIsLastMessage must be used within MessageStoreProvider")

  const prevIsLastRef = useRef<boolean>(false)

  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      return store.subscribe(() => {
        const lastMsgId =
          store.messages.length > 0 ? store.messages[store.messages.length - 1]?.id : null
        const isLast = messageId === lastMsgId

        if (prevIsLastRef.current !== isLast) {
          prevIsLastRef.current = isLast
          onStoreChange()
        }
      })
    },
    [store, messageId],
  )

  const getSnapshot = useCallback(() => {
    const lastMsgId =
      store.messages.length > 0 ? store.messages[store.messages.length - 1]?.id : null
    const isLast = messageId === lastMsgId
    prevIsLastRef.current = isLast
    return isLast
  }, [store, messageId])

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}

function useIsStreaming() {
  const store = useContext(MessageStoreContext)
  if (!store) throw new Error("useIsStreaming must be used within MessageStoreProvider")

  const cacheRef = useRef<{ isStreaming: boolean; status: string } | null>(null)

  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      return store.subscribe(() => {
        const isStreaming = store.status === "streaming" || store.status === "submitted"
        if (
          !cacheRef.current ||
          cacheRef.current.isStreaming !== isStreaming ||
          cacheRef.current.status !== store.status
        ) {
          cacheRef.current = { isStreaming, status: store.status }
          onStoreChange()
        }
      })
    },
    [store],
  )

  const getSnapshot = useCallback(() => {
    const isStreaming = store.status === "streaming" || store.status === "submitted"
    if (
      cacheRef.current &&
      cacheRef.current.isStreaming === isStreaming &&
      cacheRef.current.status === store.status
    ) {
      return cacheRef.current
    }
    cacheRef.current = { isStreaming, status: store.status }
    return cacheRef.current
  }, [store])

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}

const NonStreamingMessageItem = memo(function NonStreamingMessageItem({
  messageId,
  subChatId,
  chatId,
  isMobile,
  sandboxSetupStatus,
}: {
  messageId: string
  subChatId: string
  chatId: string
  isMobile: boolean
  sandboxSetupStatus: "cloning" | "ready" | "error"
}) {
  const messageKey = getPerChatMessageKey(subChatId, messageId)
  const message = useAtomValue(messageAtomFamily(messageKey))

  if (!message) return null

  return (
    <AssistantMessageItem
      message={message}
      isLastMessage={false}
      isStreaming={false}
      status="ready"
      subChatId={subChatId}
      chatId={chatId}
      isMobile={isMobile}
      sandboxSetupStatus={sandboxSetupStatus}
    />
  )
})

const StreamingMessageItem = memo(function StreamingMessageItem({
  messageId,
  subChatId,
  chatId,
  isMobile,
  sandboxSetupStatus,
}: {
  messageId: string
  subChatId: string
  chatId: string
  isMobile: boolean
  sandboxSetupStatus: "cloning" | "ready" | "error"
}) {
  const messageKey = getPerChatMessageKey(subChatId, messageId)
  const message = useAtomValue(messageAtomFamily(messageKey))

  const status = useStreamingStatusStore(
    useCallback((state) => state.statuses[subChatId] ?? "ready", [subChatId]),
  )
  const isStreaming = status === "streaming" || status === "submitted"

  if (!message) return null

  return (
    <AssistantMessageItem
      message={message}
      isLastMessage={true}
      isStreaming={isStreaming}
      status={status}
      subChatId={subChatId}
      chatId={chatId}
      isMobile={isMobile}
      sandboxSetupStatus={sandboxSetupStatus}
    />
  )
})

function useMessageWithLastStatus(messageId: string) {
  const store = useContext(MessageStoreContext)
  if (!store) throw new Error("useMessageWithLastStatus must be used within MessageStoreProvider")

  const lastReturnedRef = useRef<{ message: any; isLast: boolean } | null>(null)

  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      return store.subscribe(() => {
        const currentMsg = store.messages.find((m) => m.id === messageId)
        const lastMsgId =
          store.messages.length > 0 ? store.messages[store.messages.length - 1]?.id : null
        const isLast = messageId === lastMsgId

        const msgChanged = lastReturnedRef.current?.message !== currentMsg
        const isLastChanged = lastReturnedRef.current?.isLast !== isLast

        if (!lastReturnedRef.current || msgChanged || isLastChanged) {
          onStoreChange()
        }
      })
    },
    [store, messageId],
  )

  const getSnapshot = useCallback(() => {
    const currentMsg = store.messages.find((m) => m.id === messageId)
    const lastMsgId =
      store.messages.length > 0 ? store.messages[store.messages.length - 1]?.id : null
    const isLast = messageId === lastMsgId

    if (
      lastReturnedRef.current &&
      lastReturnedRef.current.message === currentMsg &&
      lastReturnedRef.current.isLast === isLast
    ) {
      return lastReturnedRef.current
    }

    lastReturnedRef.current = { message: currentMsg, isLast }
    return lastReturnedRef.current
  }, [store, messageId])

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}

export const MessageItemWrapper = memo(function MessageItemWrapper({
  messageId,
  subChatId,
  chatId,
  isMobile,
  sandboxSetupStatus,
}: MessageItemWrapperProps) {
  const perChatKey = `${subChatId}:${messageId}`
  const isLast = useAtomValue(isLastMessagePerChatAtomFamily(perChatKey))

  if (isLast) {
    return (
      <StreamingMessageItem
        messageId={messageId}
        subChatId={subChatId}
        chatId={chatId}
        isMobile={isMobile}
        sandboxSetupStatus={sandboxSetupStatus}
      />
    )
  }

  return (
    <NonStreamingMessageItem
      messageId={messageId}
      subChatId={subChatId}
      chatId={chatId}
      isMobile={isMobile}
      sandboxSetupStatus={sandboxSetupStatus}
    />
  )
})

interface MemoizedAssistantMessagesProps {
  assistantMsgIds: string[]
  subChatId: string
  chatId?: string
  isMobile: boolean
  sandboxSetupStatus: "cloning" | "ready" | "error"
}

function areMemoizedAssistantMessagesEqual(
  prev: MemoizedAssistantMessagesProps,
  next: MemoizedAssistantMessagesProps,
): boolean {
  if (prev.assistantMsgIds.length !== next.assistantMsgIds.length) {
    return false
  }

  for (let i = 0; i < prev.assistantMsgIds.length; i++) {
    if (prev.assistantMsgIds[i] !== next.assistantMsgIds[i]) {
      return false
    }
  }

  if (prev.subChatId !== next.subChatId) return false
  if (prev.chatId !== next.chatId) return false
  if (prev.isMobile !== next.isMobile) return false
  if (prev.sandboxSetupStatus !== next.sandboxSetupStatus) return false

  return true
}

export const MemoizedAssistantMessages = memo(function MemoizedAssistantMessages({
  assistantMsgIds,
  subChatId,
  chatId,
  isMobile,
  sandboxSetupStatus,
}: MemoizedAssistantMessagesProps) {
  return (
    <>
      {assistantMsgIds.map((id) => (
        <MessageItemWrapper
          key={id}
          messageId={id}
          subChatId={subChatId}
          chatId={chatId ?? subChatId}
          isMobile={isMobile}
          sandboxSetupStatus={sandboxSetupStatus}
        />
      ))}
    </>
  )
}, areMemoizedAssistantMessagesEqual)

export function useAllMessages() {
  const store = useContext(MessageStoreContext)
  if (!store) throw new Error("useAllMessages must be used within MessageStoreProvider")

  const cacheRef = useRef<Message[]>([])

  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      return store.subscribe(onStoreChange)
    },
    [store],
  )

  const getSnapshot = useCallback(() => {
    if (cacheRef.current === store.messages) {
      return cacheRef.current
    }
    cacheRef.current = store.messages
    return cacheRef.current
  }, [store])

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}

interface MessageGroup {
  userMsg: Message
  assistantMsgIds: string[]
  assistantMsgsCount: number
}

export function useMessageGroups() {
  const store = useContext(MessageStoreContext)
  if (!store) throw new Error("useMessageGroups must be used within MessageStoreProvider")

  const groupsCacheRef = useRef<MessageGroup[]>([])
  const assistantIdsCacheRef = useRef<Map<string, string[]>>(new Map())

  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      return store.subscribe(onStoreChange)
    },
    [store],
  )

  const getSnapshot = useCallback(() => {
    const messages = store.messages

    const groups: MessageGroup[] = []
    let currentGroup: MessageGroup | null = null

    for (const msg of messages) {
      if (msg.role === "user") {
        if (currentGroup) {
          groups.push(currentGroup)
        }
        currentGroup = {
          userMsg: msg,
          assistantMsgIds: [],
          assistantMsgsCount: 0,
        }
      } else if (currentGroup && msg.role === "assistant") {
        currentGroup.assistantMsgIds.push(msg.id)
        currentGroup.assistantMsgsCount++
      }
    }
    if (currentGroup) {
      groups.push(currentGroup)
    }

    if (groups.length !== groupsCacheRef.current.length) {
      for (let i = 0; i < groups.length; i++) {
        const newGroup = groups[i]
        const cachedGroup = groupsCacheRef.current[i]
        const cachedIds = assistantIdsCacheRef.current.get(newGroup.userMsg.id)

        if (
          cachedIds &&
          cachedIds.length === newGroup.assistantMsgIds.length &&
          cachedIds.every((id, j) => id === newGroup.assistantMsgIds[j])
        ) {
          newGroup.assistantMsgIds = cachedIds
        } else {
          assistantIdsCacheRef.current.set(newGroup.userMsg.id, newGroup.assistantMsgIds)
        }

        if (
          cachedGroup &&
          cachedGroup.userMsg === newGroup.userMsg &&
          cachedGroup.assistantMsgIds === newGroup.assistantMsgIds &&
          cachedGroup.assistantMsgsCount === newGroup.assistantMsgsCount
        ) {
          groups[i] = cachedGroup
        }
      }
      groupsCacheRef.current = groups
      return groups
    }

    let anyChanged = false
    for (let i = 0; i < groups.length; i++) {
      const newGroup = groups[i]
      const cachedGroup = groupsCacheRef.current[i]
      const cachedIds = assistantIdsCacheRef.current.get(newGroup.userMsg.id)

      if (
        cachedIds &&
        cachedIds.length === newGroup.assistantMsgIds.length &&
        cachedIds.every((id, j) => id === newGroup.assistantMsgIds[j])
      ) {
        newGroup.assistantMsgIds = cachedIds
      } else {
        assistantIdsCacheRef.current.set(newGroup.userMsg.id, newGroup.assistantMsgIds)
        anyChanged = true
      }

      if (
        !cachedGroup ||
        cachedGroup.userMsg !== newGroup.userMsg ||
        cachedGroup.assistantMsgIds !== newGroup.assistantMsgIds ||
        cachedGroup.assistantMsgsCount !== newGroup.assistantMsgsCount
      ) {
        anyChanged = true
      } else {
        groups[i] = cachedGroup
      }
    }

    if (anyChanged) {
      groupsCacheRef.current = groups
      return groups
    }

    return groupsCacheRef.current
  }, [store])

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}

interface MessagesListProps {
  subChatId: string
  chatId: string
  isMobile: boolean
  sandboxSetupStatus: "cloning" | "ready" | "error"
}

export const MessagesList = memo(function MessagesList({
  subChatId,
  chatId,
  isMobile,
  sandboxSetupStatus,
}: MessagesListProps) {
  const messageIds = useMessageIds()

  return (
    <>
      {messageIds.map((id) => (
        <MessageItemWrapper
          key={id}
          messageId={id}
          subChatId={subChatId}
          chatId={chatId}
          isMobile={isMobile}
          sandboxSetupStatus={sandboxSetupStatus}
        />
      ))}
    </>
  )
})

export function useUserMessageIds() {
  const store = useContext(MessageStoreContext)
  if (!store) throw new Error("useUserMessageIds must be used within MessageStoreProvider")

  const idsRef = useRef<string[]>([])

  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      return store.subscribe(onStoreChange)
    },
    [store],
  )

  const getSnapshot = useCallback(() => {
    const newIds = store.messages.filter((m) => m.role === "user").map((m) => m.id)
    if (
      newIds.length === idsRef.current.length &&
      newIds.every((id, i) => id === idsRef.current[i])
    ) {
      return idsRef.current
    }
    idsRef.current = newIds
    return newIds
  }, [store])

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}

export function useUserMessageWithAssistants(userMsgId: string) {
  const store = useContext(MessageStoreContext)
  if (!store)
    throw new Error("useUserMessageWithAssistants must be used within MessageStoreProvider")

  const cacheRef = useRef<{
    userMsg: Message | undefined
    assistantMsgIds: string[]
    isLastGroup: boolean
  } | null>(null)

  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      return store.subscribe(() => {
        const userMsg = store.messages.find((m) => m.id === userMsgId)
        if (!userMsg) {
          if (cacheRef.current?.userMsg !== undefined) {
            onStoreChange()
          }
          return
        }

        const userIndex = store.messages.findIndex((m) => m.id === userMsgId)
        const assistantMsgIds: string[] = []
        for (let i = userIndex + 1; i < store.messages.length; i++) {
          const msg = store.messages[i]
          if (msg.role === "user") break
          if (msg.role === "assistant") {
            assistantMsgIds.push(msg.id)
          }
        }

        const userMsgIds = store.messages.filter((m) => m.role === "user").map((m) => m.id)
        const isLastGroup = userMsgIds[userMsgIds.length - 1] === userMsgId

        if (cacheRef.current) {
          const idsChanged =
            assistantMsgIds.length !== cacheRef.current.assistantMsgIds.length ||
            !assistantMsgIds.every((id, i) => id === cacheRef.current!.assistantMsgIds[i])
          const isLastChanged = isLastGroup !== cacheRef.current.isLastGroup
          const userMsgChanged = userMsg !== cacheRef.current.userMsg

          if (!idsChanged && !isLastChanged && !userMsgChanged) {
            return
          }
        }

        onStoreChange()
      })
    },
    [store, userMsgId],
  )

  const getSnapshot = useCallback(() => {
    const userMsg = store.messages.find((m) => m.id === userMsgId)
    if (!userMsg) {
      if (!cacheRef.current || cacheRef.current.userMsg !== undefined) {
        cacheRef.current = { userMsg: undefined, assistantMsgIds: [], isLastGroup: false }
      }
      return cacheRef.current
    }

    const userIndex = store.messages.findIndex((m) => m.id === userMsgId)
    const assistantMsgIds: string[] = []
    for (let i = userIndex + 1; i < store.messages.length; i++) {
      const msg = store.messages[i]
      if (msg.role === "user") break
      if (msg.role === "assistant") {
        assistantMsgIds.push(msg.id)
      }
    }

    const userMsgIds = store.messages.filter((m) => m.role === "user").map((m) => m.id)
    const isLastGroup = userMsgIds[userMsgIds.length - 1] === userMsgId

    if (cacheRef.current) {
      const idsMatch =
        assistantMsgIds.length === cacheRef.current.assistantMsgIds.length &&
        assistantMsgIds.every((id, i) => id === cacheRef.current!.assistantMsgIds[i])

      if (
        userMsg === cacheRef.current.userMsg &&
        idsMatch &&
        isLastGroup === cacheRef.current.isLastGroup
      ) {
        return cacheRef.current
      }

      if (idsMatch) {
        cacheRef.current = {
          userMsg,
          assistantMsgIds: cacheRef.current.assistantMsgIds,
          isLastGroup,
        }
        return cacheRef.current
      }
    }

    cacheRef.current = { userMsg, assistantMsgIds, isLastGroup }
    return cacheRef.current
  }, [store, userMsgId])

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}

interface SimpleIsolatedGroupProps {
  userMsgId: string
  subChatId: string
  isMobile: boolean
  sandboxSetupStatus: "cloning" | "ready" | "error"
  isSubChatsSidebarOpen: boolean
  stickyTopClass: string
  sandboxSetupError?: string
  onRetrySetup?: () => void
  UserBubbleComponent: React.ComponentType<{
    messageId: string
    textContent: string
    imageParts: any[]
    skipTextMentionBlocks?: boolean
  }>
  ToolCallComponent: React.ComponentType<{
    icon: any
    title: string
    isPending: boolean
    isError: boolean
  }>
  MessageGroupComponent: React.ComponentType<{ children: React.ReactNode }>
  toolRegistry: Record<string, { icon: any; title: (args: any) => string }>
}

function areSimpleGroupPropsEqual(
  prev: SimpleIsolatedGroupProps,
  next: SimpleIsolatedGroupProps,
): boolean {
  return (
    prev.userMsgId === next.userMsgId &&
    prev.subChatId === next.subChatId &&
    prev.isMobile === next.isMobile &&
    prev.sandboxSetupStatus === next.sandboxSetupStatus &&
    prev.isSubChatsSidebarOpen === next.isSubChatsSidebarOpen &&
    prev.stickyTopClass === next.stickyTopClass &&
    prev.sandboxSetupError === next.sandboxSetupError &&
    prev.onRetrySetup === next.onRetrySetup &&
    prev.UserBubbleComponent === next.UserBubbleComponent &&
    prev.ToolCallComponent === next.ToolCallComponent &&
    prev.MessageGroupComponent === next.MessageGroupComponent &&
    prev.toolRegistry === next.toolRegistry
  )
}

export const SimpleIsolatedGroup = memo(function SimpleIsolatedGroup({
  userMsgId,
  subChatId,
  isMobile,
  sandboxSetupStatus,
  stickyTopClass,
  sandboxSetupError,
  onRetrySetup,
  UserBubbleComponent,
  ToolCallComponent,
  MessageGroupComponent,
  toolRegistry,
}: SimpleIsolatedGroupProps) {
  const { userMsg, assistantMsgIds, isLastGroup } = useUserMessageWithAssistants(userMsgId)
  const { isStreaming } = useStreamingStatus()
  const showMessageJson = useAtomValue(showMessageJsonAtom)
  const isDev = import.meta.env.DEV

  const rawTextContent =
    userMsg?.parts
      ?.filter((p: any) => p.type === "text")
      .map((p: any) => p.text)
      .join("\n") || ""

  const { textMentions, cleanedText: textContent } = useMemo(
    () => extractTextMentions(rawTextContent),
    [rawTextContent],
  )

  if (!userMsg) return null

  const imageParts = userMsg.parts?.filter((p: any) => p.type === "data-image") || []

  const shouldShowCloning =
    sandboxSetupStatus === "cloning" && isLastGroup && assistantMsgIds.length === 0

  const shouldShowSetupError =
    sandboxSetupStatus === "error" && isLastGroup && assistantMsgIds.length === 0

  return (
    <MessageGroupComponent>
      {}
      {imageParts.length > 0 && (
        <div className="mb-2 pointer-events-auto">
          <UserBubbleComponent
            messageId={userMsg.id}
            textContent=""
            imageParts={imageParts}
            skipTextMentionBlocks
          />
        </div>
      )}

      {}
      {textMentions.length > 0 && (
        <div className="mb-2 pointer-events-auto">
          <TextMentionBlocks mentions={textMentions} />
        </div>
      )}

      {}
      <div
        data-user-message-id={userMsg.id}
        className={`[&>div]:!mb-4 pointer-events-auto sticky z-10 ${stickyTopClass}`}
      >
        {}
        {!textContent.trim() && (imageParts.length > 0 || textMentions.length > 0) ? (
          <div
            className="flex justify-end drop-shadow-[0_10px_20px_hsl(var(--background))]"
            data-user-bubble
          >
            <div className="space-y-2 min-w-0 max-w-[85%]">
              <div className="bg-input-background border px-3 py-2 rounded-xl text-sm text-muted-foreground italic">
                {(() => {
                  const parts: string[] = []
                  if (imageParts.length > 0) {
                    parts.push(imageParts.length === 1 ? "image" : `${imageParts.length} images`)
                  }
                  const quoteCount = textMentions.filter((m) => m.type === "quote").length
                  const pastedCount = textMentions.filter((m) => m.type === "pasted").length
                  const codeCount = textMentions.filter((m) => m.type === "diff").length
                  if (quoteCount > 0) {
                    parts.push(quoteCount === 1 ? "selected text" : `${quoteCount} text selections`)
                  }
                  if (pastedCount > 0) {
                    parts.push(pastedCount === 1 ? "pasted text" : `${pastedCount} pasted texts`)
                  }
                  if (codeCount > 0) {
                    parts.push(codeCount === 1 ? "code selection" : `${codeCount} code selections`)
                  }
                  return `Using ${parts.join(", ")}`
                })()}
              </div>
            </div>
          </div>
        ) : (
          <UserBubbleComponent
            messageId={userMsg.id}
            textContent={textContent}
            imageParts={[]}
            skipTextMentionBlocks
          />
        )}

        {}
        {shouldShowCloning && (
          <div className="mt-4">
            <ToolCallComponent
              icon={toolRegistry["tool-cloning"]?.icon}
              title={toolRegistry["tool-cloning"]?.title({}) || "Cloning..."}
              isPending={true}
              isError={false}
            />
          </div>
        )}

        {}
        {shouldShowSetupError && (
          <div className="mt-4 p-3 bg-destructive/10 border border-destructive/20 rounded-lg">
            <div className="flex items-center gap-2 text-destructive text-sm">
              <span>
                Failed to set up sandbox
                {sandboxSetupError ? `: ${sandboxSetupError}` : ""}
              </span>
              {onRetrySetup && (
                <button
                  className="px-2 py-1 text-sm hover:bg-destructive/20 rounded"
                  onClick={onRetrySetup}
                >
                  Retry
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      {}
      {isDev && showMessageJson && (
        <div className="pointer-events-auto mt-1 mb-2">
          <MessageJsonDisplay message={userMsg} label="User" />
        </div>
      )}

      {}
      {assistantMsgIds.length > 0 && (
        <MemoizedAssistantMessages
          assistantMsgIds={assistantMsgIds}
          subChatId={subChatId}
          isMobile={isMobile}
          sandboxSetupStatus={sandboxSetupStatus}
        />
      )}
    </MessageGroupComponent>
  )
}, areSimpleGroupPropsEqual)

interface SimpleIsolatedListProps {
  subChatId: string
  isMobile: boolean
  sandboxSetupStatus: "cloning" | "ready" | "error"
  isSubChatsSidebarOpen: boolean
  stickyTopClass: string
  sandboxSetupError?: string
  onRetrySetup?: () => void
  UserBubbleComponent: SimpleIsolatedGroupProps["UserBubbleComponent"]
  ToolCallComponent: SimpleIsolatedGroupProps["ToolCallComponent"]
  MessageGroupComponent: SimpleIsolatedGroupProps["MessageGroupComponent"]
  toolRegistry: SimpleIsolatedGroupProps["toolRegistry"]
}

function areSimpleListPropsEqual(
  prev: SimpleIsolatedListProps,
  next: SimpleIsolatedListProps,
): boolean {
  return (
    prev.subChatId === next.subChatId &&
    prev.isMobile === next.isMobile &&
    prev.sandboxSetupStatus === next.sandboxSetupStatus &&
    prev.isSubChatsSidebarOpen === next.isSubChatsSidebarOpen &&
    prev.stickyTopClass === next.stickyTopClass &&
    prev.sandboxSetupError === next.sandboxSetupError &&
    prev.onRetrySetup === next.onRetrySetup &&
    prev.UserBubbleComponent === next.UserBubbleComponent &&
    prev.ToolCallComponent === next.ToolCallComponent &&
    prev.MessageGroupComponent === next.MessageGroupComponent &&
    prev.toolRegistry === next.toolRegistry
  )
}

export const SimpleIsolatedMessagesList = memo(function SimpleIsolatedMessagesList({
  subChatId,
  isMobile,
  sandboxSetupStatus,
  isSubChatsSidebarOpen,
  stickyTopClass,
  sandboxSetupError,
  onRetrySetup,
  UserBubbleComponent,
  ToolCallComponent,
  MessageGroupComponent,
  toolRegistry,
}: SimpleIsolatedListProps) {
  const userMsgIds = useUserMessageIds()

  return (
    <>
      {userMsgIds.map((userMsgId) => (
        <SimpleIsolatedGroup
          key={userMsgId}
          userMsgId={userMsgId}
          subChatId={subChatId}
          isMobile={isMobile}
          sandboxSetupStatus={sandboxSetupStatus}
          isSubChatsSidebarOpen={isSubChatsSidebarOpen}
          stickyTopClass={stickyTopClass}
          sandboxSetupError={sandboxSetupError}
          onRetrySetup={onRetrySetup}
          UserBubbleComponent={UserBubbleComponent}
          ToolCallComponent={ToolCallComponent}
          MessageGroupComponent={MessageGroupComponent}
          toolRegistry={toolRegistry}
        />
      ))}
    </>
  )
}, areSimpleListPropsEqual)
