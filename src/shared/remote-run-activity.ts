import { z } from "zod"

export const remoteRunActivityPageSize = 25

export const remoteRunActivityInput = z
  .object({
    chatId: z.string().min(1).max(200),
    subChatId: z.string().min(1).max(200),
    runId: z.string().min(1).max(200),
    offset: z
      .number()
      .int()
      .nonnegative()
      .max(Number.MAX_SAFE_INTEGER - remoteRunActivityPageSize),
  })
  .strict()

export const remoteRunActivityStep = z
  .object({
    title: z.string().min(1).max(200),
    state: z.enum(["queued", "running", "done", "failed", "cancelled", "unknown"]),
  })
  .strict()

export const remoteRunActivityPage = remoteRunActivityInput.extend({
  steps: z.array(remoteRunActivityStep).max(remoteRunActivityPageSize),
  hasMore: z.boolean(),
  live: z.boolean(),
})

export const remoteRunActivityRequest = remoteRunActivityInput.extend({
  kind: z.literal("run.activity.read"),
  requestId: z.string().uuid(),
})

export const remoteRunActivityResponse = z
  .object({
    kind: z.literal("run.activity"),
    requestId: z.string().uuid(),
    page: remoteRunActivityPage.nullable(),
  })
  .strict()

export type RemoteRunActivityInput = z.infer<typeof remoteRunActivityInput>
export type RemoteRunActivityPage = z.infer<typeof remoteRunActivityPage>
export type RemoteRunActivityStep = z.infer<typeof remoteRunActivityStep>
