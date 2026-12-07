import { createHash } from "node:crypto"
import type Database from "better-sqlite3"
import { redactMobileText } from "../../../shared/mobile-control"
import type {
  RemotePeerSearchInput,
  RemotePeerSearchResult,
} from "../../../shared/remote-peer-search"
import { eventRecord, eventString } from "../agent-runtime/event-values"
import { mobilePublicMessageText } from "./conversation"

type SearchResult = Extract<RemotePeerSearchResult, { operation: "search" }>
type Hit = SearchResult["hits"][number]
type Chat = { chatId: string; name: string | null; branch: string | null }
type Conversation = Chat & { subChatId: string; messages: string | null }
const rowLimit = 48
const byteLimit = 65_536
const hitLimit = 20
const chunkSize = 8000

function publicChatName(chat: Chat): string {
  const name = chat.name ?? "Chat"
  return redactMobileText(name, name.length).slice(0, 240)
}

function branchHit(chat: Chat): Hit | null {
  const { branch } = chat
  if (!branch || branch.length > 240 || redactMobileText(branch, 240) !== branch) return null
  return {
    locator: { kind: "branch", chatId: chat.chatId, branch },
    chatName: publicChatName(chat),
    label: branch,
  }
}

function* publicChunks(row: Conversation) {
  if (!row.messages) return
  let messages: unknown
  try {
    messages = JSON.parse(row.messages)
  } catch {
    return
  }
  if (!Array.isArray(messages)) return
  for (const value of messages) {
    const message = eventRecord(value)
    const id = eventString(message.id)
    if (!id || id.length > 225 || (message.role !== "user" && message.role !== "assistant"))
      continue
    const content = Array.isArray(message.parts)
      ? message.parts
          .map(eventRecord)
          .filter((part) => part.type === "text" && typeof part.text === "string")
          .map((part) => String(part.text))
          .join("\n\n")
      : (eventString(message.content) ?? "")
    const { text } = mobilePublicMessageText(content)
    for (let offset = 0; offset < text.length; offset += chunkSize)
      yield { messageId: `${id}:${offset}`, text: text.slice(offset, offset + chunkSize) }
  }
}

function messageHit(row: Conversation, messageId: string, text: string, matchOffset = 0): Hit {
  const start = Math.max(0, matchOffset - 40)
  return {
    locator: {
      kind: "message",
      chatId: row.chatId,
      subChatId: row.subChatId,
      messageId,
      digest: createHash("sha256").update(text).digest("hex"),
    },
    chatName: publicChatName(row),
    label: text.slice(start, start + 240),
  }
}

export function readPeerSearch(
  db: Database.Database,
  input: RemotePeerSearchInput,
): RemotePeerSearchResult {
  const scope = "c.project_id = ? AND c.archived_at IS NULL"
  const fields = "c.id AS chatId, c.name, c.branch"
  const conversation = `SELECT ${fields}, s.id AS subChatId,
    CASE WHEN length(CAST(s.messages AS BLOB)) <= ? THEN s.messages END AS messages
    FROM sub_chats s JOIN chats c ON c.id = s.chat_id WHERE ${scope}`

  if (input.operation === "resolve") {
    const { locator } = input
    const missing = { operation: "resolve", hit: null } as const
    if (locator.kind === "branch") {
      const row = db
        .prepare(`SELECT ${fields} FROM chats c WHERE ${scope} AND c.id = ?`)
        .get(input.projectId, locator.chatId) as Chat | undefined
      const hit = row && branchHit(row)
      return row?.branch === locator.branch && hit ? { operation: "resolve", hit } : missing
    }
    const row = db
      .prepare(`${conversation} AND c.id = ? AND s.id = ?`)
      .get(byteLimit, input.projectId, locator.chatId, locator.subChatId) as
      Conversation | undefined
    if (!row) return missing
    for (const chunk of publicChunks(row)) {
      if (chunk.messageId !== locator.messageId) continue
      const hit = messageHit(row, chunk.messageId, chunk.text)
      if (hit.locator.kind === "message" && hit.locator.digest === locator.digest)
        return { operation: "resolve", hit, text: chunk.text }
    }
    return missing
  }

  const query = input.query.toLowerCase()
  const branchRows = db
    .prepare(
      `SELECT ${fields} FROM chats c WHERE ${scope} AND c.branch IS NOT NULL
     ORDER BY c.updated_at DESC, c.id LIMIT ?`,
    )
    .all(input.projectId, rowLimit) as Chat[]
  const rows = db
    .prepare(`${conversation} ORDER BY c.updated_at DESC, c.id, s.id LIMIT ?`)
    .all(byteLimit, input.projectId, rowLimit) as Conversation[]
  const hits: Hit[] = []
  for (const row of branchRows) {
    const hit = branchHit(row)
    if (hit?.label.toLowerCase().includes(query)) hits.push(hit)
    if (hits.length >= hitLimit) break
  }
  for (const row of rows) {
    if (hits.length >= hitLimit) break
    for (const chunk of publicChunks(row)) {
      const offset = chunk.text.toLowerCase().indexOf(query)
      if (offset >= 0) hits.push(messageHit(row, chunk.messageId, chunk.text, offset))
      if (hits.length >= hitLimit) break
    }
  }
  return { operation: "search", hits, incomplete: true }
}
