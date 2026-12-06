import type { Message, MessagePart } from "../stores/message-store"
import type { SearchMatch } from "./chat-search-atoms"
import { extractVisibleMessageParts } from "../../../../shared/chat-visible-content"

interface ExtractedText {
  messageId: string
  partIndex: number
  partType: string
  text: string
}

function extractTextFromPart(
  messageId: string,
  partIndex: number,
  part: MessagePart,
): ExtractedText[] {
  return extractVisibleMessageParts({ parts: [part] }).map((entry) => ({
    messageId,
    partIndex,
    partType: entry.partType,
    text: entry.text,
  }))
}

export function extractSearchableText(messages: Message[]): ExtractedText[] {
  const results: ExtractedText[] = []

  for (const message of messages) {
    if (!message.parts) continue

    if (message.role === "user") {
      const textParts = message.parts.flatMap((part) => {
        if (part.type === "text" && typeof part.text === "string" && part.text.trim()) {
          return [part.text]
        }
        return []
      })
      if (textParts.length > 0) {
        const combinedText = textParts.join("\n")
        results.push({
          messageId: message.id,
          partIndex: 0,
          partType: "text",
          text: combinedText,
        })
      }
      continue
    }

    for (let partIndex = 0; partIndex < message.parts.length; partIndex++) {
      const part = message.parts[partIndex]
      const extracted = extractTextFromPart(message.id, partIndex, part)
      results.push(...extracted)
    }
  }

  return results
}

export function findMatches(extractedTexts: ExtractedText[], query: string): SearchMatch[] {
  if (!query.trim()) return []

  const matches: SearchMatch[] = []
  const lowerQuery = query.toLowerCase()

  for (const extracted of extractedTexts) {
    const lowerText = extracted.text.toLowerCase()
    let searchStart = 0

    while (true) {
      const index = lowerText.indexOf(lowerQuery, searchStart)
      if (index === -1) break

      const matchId = `${extracted.messageId}:${extracted.partIndex}:${extracted.partType}:${index}`

      matches.push({
        id: matchId,
        messageId: extracted.messageId,
        partIndex: extracted.partIndex,
        partType: extracted.partType,
        offset: index,
        length: query.length,
      })

      searchStart = index + 1
    }
  }

  return matches
}

export interface TextSegment {
  text: string
  isHighlight: boolean
  isCurrent: boolean
}

export function splitTextByHighlights(
  text: string,
  highlights: Array<{ offset: number; length: number; isCurrent: boolean }>,
): TextSegment[] {
  if (highlights.length === 0) {
    return [{ text, isHighlight: false, isCurrent: false }]
  }

  const sorted = [...highlights].sort((a, b) => a.offset - b.offset)

  const result: TextSegment[] = []
  let cursor = 0

  for (const h of sorted) {
    if (h.offset < cursor || h.offset >= text.length) continue

    if (h.offset > cursor) {
      result.push({
        text: text.slice(cursor, h.offset),
        isHighlight: false,
        isCurrent: false,
      })
    }

    const endOffset = Math.min(h.offset + h.length, text.length)
    result.push({
      text: text.slice(h.offset, endOffset),
      isHighlight: true,
      isCurrent: h.isCurrent,
    })

    cursor = endOffset
  }

  if (cursor < text.length) {
    result.push({
      text: text.slice(cursor),
      isHighlight: false,
      isCurrent: false,
    })
  }

  return result
}

export function debounce<T extends (...args: any[]) => void>(
  fn: T,
  delay: number,
): T & { cancel: () => void } {
  let timeoutId: ReturnType<typeof setTimeout> | null = null

  const debounced = ((...args: Parameters<T>) => {
    if (timeoutId) {
      clearTimeout(timeoutId)
    }
    timeoutId = setTimeout(() => {
      fn(...args)
      timeoutId = null
    }, delay)
  }) as T & { cancel: () => void }

  debounced.cancel = () => {
    if (timeoutId) {
      clearTimeout(timeoutId)
      timeoutId = null
    }
  }

  return debounced
}
