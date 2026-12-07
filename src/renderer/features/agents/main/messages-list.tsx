"use client"

import { useAtomValue } from "jotai"
import { memo, useCallback } from "react"
import {
  getPerChatMessageKey,
  isLastMessagePerChatAtomFamily,
  messageAtomFamily,
} from "../stores/message-store"
import { useStreamingStatusStore } from "../stores/streaming-status-store"
import { AssistantMessageItem } from "./assistant-message-item"

interface MessageItemWrapperProps {
  messageId: string
  subChatId: string
  chatId: string
  isMobile: boolean
  sandboxSetupStatus: "cloning" | "ready" | "error"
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

const MessageItemWrapper = memo(function MessageItemWrapper({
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
