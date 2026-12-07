import { z } from "zod"

const id = z.string().min(1).max(200)
const locator = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("branch"), chatId: id, branch: z.string().min(1).max(240) }).strict(),
  z
    .object({
      kind: z.literal("message"),
      chatId: id,
      subChatId: id,
      messageId: z.string().min(1).max(240),
      digest: z.string().regex(/^[a-f0-9]{64}$/),
    })
    .strict(),
])

export const remotePeerSearchInput = z.discriminatedUnion("operation", [
  z
    .object({
      operation: z.literal("search"),
      projectId: id,
      query: z.string().trim().min(1).max(160),
    })
    .strict(),
  z.object({ operation: z.literal("resolve"), projectId: id, locator }).strict(),
])

const hit = z
  .object({
    locator,
    chatName: z.string().max(240),
    label: z.string().max(240),
  })
  .strict()
const result = z.discriminatedUnion("operation", [
  z
    .object({
      operation: z.literal("search"),
      hits: z.array(hit).max(20),
      incomplete: z.boolean(),
    })
    .strict(),
  z
    .object({
      operation: z.literal("resolve"),
      hit: hit.nullable(),
      text: z.string().max(8000).optional(),
    })
    .strict(),
])

export const remotePeerSearchRequest = z
  .object({
    kind: z.literal("peer.search.read"),
    requestId: z.string().uuid(),
    input: remotePeerSearchInput,
  })
  .strict()

export const remotePeerSearchResponse = z
  .object({
    kind: z.literal("peer.search"),
    requestId: z.string().uuid(),
    result: result.nullable(),
  })
  .strict()

export type RemotePeerSearchInput = z.infer<typeof remotePeerSearchInput>
export type RemotePeerSearchResult = z.infer<typeof result>
