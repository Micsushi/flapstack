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

const peerBranchReadVersion = 1
const peerBranchReadVersions = z.array(z.number().int().positive().max(65535)).max(16)

export function supportsPeerBranchRead(versions: unknown): boolean {
  const parsed = peerBranchReadVersions.safeParse(versions)
  return parsed.success && parsed.data.includes(peerBranchReadVersion)
}

export const remotePeerBranchRef = z
  .string()
  .max(1024)
  .startsWith("refs/heads/")
  .refine((ref) => {
    const forbidden = "~^:?*[\\"
    for (const char of ref) {
      const code = char.charCodeAt(0)
      if (code <= 32 || code === 127 || forbidden.includes(char)) return false
    }
    return (
      !ref.includes("..") &&
      !ref.includes("@{") &&
      !ref.endsWith(".") &&
      ref.split("/").every((part) => part && !part.startsWith(".") && !part.endsWith(".lock"))
    )
  })

const exactBranchLocator = z
  .object({
    checkout: z.string().uuid(),
    ref: remotePeerBranchRef,
    oid: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})(?![\s\S])/),
  })
  .strict()

const branchReadFields = {
  version: z.literal(peerBranchReadVersion),
  requestId: z.string().uuid(),
  projectId: id,
}

export const remotePeerBranchReadRequest = z
  .object({
    kind: z.literal("peer.branch.read"),
    ...branchReadFields,
    input: z.discriminatedUnion("operation", [
      z
        .object({ operation: z.literal("search"), query: z.string().trim().min(1).max(160) })
        .strict(),
      z.object({ operation: z.literal("resolve"), locator: exactBranchLocator }).strict(),
    ]),
  })
  .strict()

export const remotePeerBranchReadResponse = z
  .object({
    kind: z.literal("peer.branch"),
    ...branchReadFields,
    result: z.discriminatedUnion("operation", [
      z
        .object({
          operation: z.literal("search"),
          hits: z.array(exactBranchLocator).max(20),
          incomplete: z.boolean(),
        })
        .strict(),
      z.object({ operation: z.literal("resolve"), hit: exactBranchLocator.nullable() }).strict(),
    ]),
  })
  .strict()
