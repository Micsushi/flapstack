"use client"

import { memo, useMemo, useEffect, useRef, useSyncExternalStore, useCallback } from "react"
import { useAtomValue } from "jotai"
import { cn } from "../../../lib/utils"
import { MemoizedMarkdown } from "../../../components/chat-markdown-renderer"
import {
  getPerChatMessageKey,
  messageAtomFamily,
  isMessageStreamingAtomFamily,
} from "../stores/message-store"
import { useSearchHighlight, useSearchQuery } from "../search"
import { appStore } from "../../../lib/jotai-store"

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

function getTextPart(subChatId: string, messageId: string, partIndex: number): string {
  const key = `${subChatId}:${messageId}:${partIndex}`
  const cached = textPartStore.get(key)
  if (cached !== undefined) return cached

  const message = appStore.get(messageAtomFamily(getPerChatMessageKey(subChatId, messageId)))
  const parts = message?.parts || []
  const part = parts[partIndex]
  const text = part?.type === "text" ? part.text || "" : ""
  textPartStore.set(key, text)
  return text
}

function subscribeToTextPart(
  subChatId: string,
  messageId: string,
  partIndex: number,
  callback: () => void,
): () => void {
  const key = `${subChatId}:${messageId}:${partIndex}`
  const messageKey = getPerChatMessageKey(subChatId, messageId)

  if (!textPartSubscribers.has(key)) {
    textPartSubscribers.set(key, new Set())
  }
  textPartSubscribers.get(key)!.add(callback)

  const unsubscribe = appStore.sub(messageAtomFamily(messageKey), () => {
    const message = appStore.get(messageAtomFamily(messageKey))
    const parts = message?.parts || []
    const part = parts[partIndex]
    const newText = part?.type === "text" ? part.text || "" : ""

    const oldText = textPartStore.get(key)
    if (oldText !== newText) {
      textPartStore.set(key, newText)
      const subs = textPartSubscribers.get(key)
      if (subs) {
        subs.forEach((cb) => cb())
      }
    }
  })

  return () => {
    textPartSubscribers.get(key)?.delete(callback)
    unsubscribe()
  }
}

function useTextPart(subChatId: string, messageId: string, partIndex: number): string {
  const subscribe = useCallback(
    (callback: () => void) => subscribeToTextPart(subChatId, messageId, partIndex, callback),
    [subChatId, messageId, partIndex],
  )

  const getSnapshot = useCallback(
    () => getTextPart(subChatId, messageId, partIndex),
    [subChatId, messageId, partIndex],
  )

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}

interface IsolatedTextPartProps {
  subChatId: string
  messageId: string
  partIndex: number
  isFinalText: boolean
  visibleStepsCount: number
}

function arePropsEqual(prev: IsolatedTextPartProps, next: IsolatedTextPartProps): boolean {
  return (
    prev.subChatId === next.subChatId &&
    prev.messageId === next.messageId &&
    prev.partIndex === next.partIndex &&
    prev.isFinalText === next.isFinalText &&
    prev.visibleStepsCount === next.visibleStepsCount
  )
}

function highlightTextInDom(
  container: HTMLElement,
  searchText: string,
  currentMatchIndex: number | null = null,
) {
  const existingHighlights = container.querySelectorAll(".search-highlight")
  existingHighlights.forEach((el) => {
    const parent = el.parentNode
    if (parent) {
      parent.replaceChild(document.createTextNode(el.textContent || ""), el)
      parent.normalize()
    }
  })

  if (!searchText) return

  const lowerSearch = searchText.toLowerCase()
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT, null)

  const textNodes: Text[] = []
  let node: Text | null
  while ((node = walker.nextNode() as Text | null)) {
    if (node.nodeValue && node.nodeValue.toLowerCase().includes(lowerSearch)) {
      textNodes.push(node)
    }
  }

  let matchCounter = 0
  for (const textNode of textNodes) {
    const text = textNode.nodeValue || ""
    const lowerText = text.toLowerCase()
    let lastIndex = 0
    const fragments: (string | HTMLElement)[] = []
    let searchIndex = 0

    while ((searchIndex = lowerText.indexOf(lowerSearch, lastIndex)) !== -1) {
      if (searchIndex > lastIndex) {
        fragments.push(text.slice(lastIndex, searchIndex))
      }

      const mark = document.createElement("mark")
      mark.className = "search-highlight"
      mark.textContent = text.slice(searchIndex, searchIndex + searchText.length)

      if (currentMatchIndex !== null && matchCounter === currentMatchIndex) {
        mark.classList.add("search-highlight-current")
      }
      matchCounter++

      fragments.push(mark)
      lastIndex = searchIndex + searchText.length
    }

    if (lastIndex < text.length) {
      fragments.push(text.slice(lastIndex))
    }

    if (fragments.length > 0) {
      const parent = textNode.parentNode
      if (parent) {
        fragments.forEach((frag, i) => {
          if (typeof frag === "string") {
            parent.insertBefore(document.createTextNode(frag), textNode)
          } else {
            parent.insertBefore(frag, textNode)
          }
        })
        parent.removeChild(textNode)
      }
    }
  }
}

export const IsolatedTextPart = memo(function IsolatedTextPart({
  subChatId,
  messageId,
  partIndex,
  isFinalText,
  visibleStepsCount,
}: IsolatedTextPartProps) {
  const contentRef = useRef<HTMLDivElement>(null)

  const text = useTextPart(subChatId, messageId, partIndex)

  const isTextStreaming = useAtomValue(isMessageStreamingAtomFamily(messageId))

  const highlights = useSearchHighlight(messageId, partIndex, "text")

  const searchQuery = useSearchQuery()

  const currentHighlight = highlights.find((h) => h.isCurrent)
  const currentMatchIndexInPart = currentHighlight?.indexInPart ?? null

  useEffect(() => {
    if (!contentRef.current || isTextStreaming) return

    highlightTextInDom(contentRef.current, searchQuery, currentMatchIndexInPart)

    return () => {
      if (contentRef.current) {
        const existingHighlights = contentRef.current.querySelectorAll(".search-highlight")
        existingHighlights.forEach((el) => {
          const parent = el.parentNode
          if (parent) {
            parent.replaceChild(document.createTextNode(el.textContent || ""), el)
            parent.normalize()
          }
        })
      }
    }
  }, [searchQuery, currentMatchIndexInPart, isTextStreaming, text])

  if (!text?.trim()) return null

  return (
    <div
      className={cn(
        "text-foreground px-2",
        isFinalText && visibleStepsCount > 0 && "pt-3 border-t border-border/50",
      )}
      data-message-id={messageId}
      data-part-index={partIndex}
      data-part-type="text"
    >
      {isFinalText && visibleStepsCount > 0 && (
        <div className="text-[12px] uppercase tracking-wider text-muted-foreground/60 font-medium mb-1">
          Response
        </div>
      )}
      <div ref={contentRef} data-assistant-text>
        <MemoizedMarkdown content={text} id={`${messageId}-${partIndex}`} size="sm" />
      </div>
    </div>
  )
}, arePropsEqual)

interface IsolatedTextPartsProps {
  subChatId: string
  messageId: string
  finalTextIndex: number
  visibleStepsCount: number
  showOnlyFinalText?: boolean
}

function areListPropsEqual(prev: IsolatedTextPartsProps, next: IsolatedTextPartsProps): boolean {
  return (
    prev.subChatId === next.subChatId &&
    prev.messageId === next.messageId &&
    prev.finalTextIndex === next.finalTextIndex &&
    prev.visibleStepsCount === next.visibleStepsCount &&
    prev.showOnlyFinalText === next.showOnlyFinalText
  )
}

export const IsolatedTextPartsList = memo(function IsolatedTextPartsList({
  subChatId,
  messageId,
  finalTextIndex,
  visibleStepsCount,
  showOnlyFinalText = false,
}: IsolatedTextPartsProps) {
  const message = useAtomValue(messageAtomFamily(getPerChatMessageKey(subChatId, messageId)))

  const textPartIndices = useMemo(() => {
    const parts = message?.parts || []
    const indices: number[] = []

    for (let i = 0; i < parts.length; i++) {
      const part = parts[i]
      if (part.type === "text" && part.text?.trim()) {
        if (showOnlyFinalText) {
          if (finalTextIndex !== -1 && i >= finalTextIndex) {
            indices.push(i)
          }
        } else {
          if (finalTextIndex === -1 || i < finalTextIndex) {
            indices.push(i)
          }
        }
      }
    }

    return indices
  }, [message?.parts?.length, finalTextIndex, showOnlyFinalText])

  if (textPartIndices.length === 0) return null

  return (
    <>
      {textPartIndices.map((partIndex) => (
        <IsolatedTextPart
          key={`${messageId}-text-${partIndex}`}
          subChatId={subChatId}
          messageId={messageId}
          partIndex={partIndex}
          isFinalText={showOnlyFinalText && finalTextIndex !== -1 && partIndex === finalTextIndex}
          visibleStepsCount={visibleStepsCount}
        />
      ))}
    </>
  )
}, areListPropsEqual)
