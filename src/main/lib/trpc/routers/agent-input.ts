import { z } from "zod"
import { inArray } from "drizzle-orm"
import { agentInputLifecycle } from "../../agent-input/service"
import { getDatabase, subChats } from "../../db"
import { agentInputResponseSchema, type AgentInputSnapshot } from "../../../../shared/agent-input"
import { publicProcedure, router } from "../index"

export const agentInputRouter = router({
  list: publicProcedure
    .input(z.object({ chatId: z.string().optional() }).optional())
    .query(({ input }) => agentInputLifecycle.list(input?.chatId)),

  listWithContext: publicProcedure.query((): AgentInputSnapshot => {
    const { revision, requests } = agentInputLifecycle.snapshot()
    if (requests.length === 0) return { revision, entries: [] }

    const subChatIds = Array.from(new Set(requests.map(({ request }) => request.chatId)))
    const db = getDatabase()
    const parentChatIds = new Map<string, string>()
    for (const row of db
      .select({ id: subChats.id, chatId: subChats.chatId })
      .from(subChats)
      .where(inArray(subChats.id, subChatIds))
      .all()) {
      parentChatIds.set(row.id, row.chatId)
    }

    return {
      revision,
      entries: requests.map((entry) => ({
        ...entry,
        parentChatId: parentChatIds.get(entry.request.chatId) ?? null,
      })),
    }
  }),

  respond: publicProcedure.input(agentInputResponseSchema).mutation(({ input }) => ({
    ok: agentInputLifecycle.answer(input),
    revision: agentInputLifecycle.currentRevision,
  })),

  skip: publicProcedure
    .input(z.object({ requestId: z.string(), message: z.string().optional() }))
    .mutation(({ input }) => ({
      ok: agentInputLifecycle.skip(input.requestId, input.message),
      revision: agentInputLifecycle.currentRevision,
    })),

  cancel: publicProcedure
    .input(z.object({ requestId: z.string(), message: z.string().optional() }))
    .mutation(({ input }) => ({
      ok: agentInputLifecycle.cancel(input.requestId, input.message),
    })),
})
