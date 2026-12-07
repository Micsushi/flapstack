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
