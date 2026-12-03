import { resolveCodexRuntimeCommand } from "../../agent-runtime/codex/binary"
import { spawnCodexProtocolClient } from "../../agent-runtime/codex/protocol-client"
import { eventRecord, eventString, eventArray } from "../../agent-runtime/event-values"
import { agentActivityQuerySchema } from "../../../../shared/agent-activity"
import { and, desc, eq } from "drizzle-orm"
import { readMobileConversation } from "../../mobile-actions/conversation"
import { agentRuns, getDatabase, getSqliteDatabase } from "../../db"
import { z } from "zod"
import { getAgentActivityStore } from "../../agent-runtime/activity-service"
import { publicProcedure, router } from "../index"

export const agentActivityRouter = router({
  childWorkers: publicProcedure
    .input(z.object({ chatId: z.string().min(1).max(512), subChatId: z.string().min(1).max(512) }))
    .query(({ input }) => {
      const workers = new Map<
        string,
        {
          runId: string
          storageId: number
          label: string
          state: string
          message: string | null
          assignment: string | null
          hasTranscript: boolean
        }
      >()
      let cursor: number | undefined
      do {
        const page = getAgentActivityStore().query({
          chatId: input.chatId,
          subChatId: input.subChatId,
          kinds: ["subagent"],
          afterStorageId: cursor,
          limit: 500,
          direction: "forward",
          corruptionMode: "redacted-placeholder",
        })
        for (const event of page.events) {
          if (
            event.subChatId !== input.subChatId ||
            event.kind !== "subagent" ||
            !event.payload.agentId ||
            event.redactionState !== "none" ||
            event.privacyClass === "private" ||
            event.privacyClass === "encrypted"
          )
            continue
          const id = event.payload.agentId
          const prior = workers.get(id)
          workers.set(id, {
            runId: event.runId,
            storageId: event.storageId,
            hasTranscript:
              event.provider === "codex-app-server" &&
              event.privacyClass === "sensitive" &&
              Boolean(event.providerThreadId),
            label: event.payload.label || prior?.label || `Worker ${workers.size + 1}`,
            assignment: prior?.assignment ?? event.payload.assignment ?? null,
            state: event.payload.state,
            message: event.payload.message || prior?.message || null,
          })
        }
        cursor = page.nextCursor ?? undefined
      } while (cursor)
      const native = [...workers.entries()].map(([id, worker]) => ({
        id,
        ...worker,
        localChatId: null as string | null,
        archived: false,
      }))
      const local = getSqliteDatabase()
        .prepare(
          `
        SELECT c.id, c.name, c.harness, c.parent_run_id AS parentRunId, c.archived_at AS archivedAt,
          (SELECT status FROM agent_runs WHERE chat_id=c.id ORDER BY started_at DESC, rowid DESC LIMIT 1) AS state
        FROM chats c JOIN agent_runs parent ON c.parent_run_id=parent.id
        WHERE c.parent_chat_id=? AND parent.chat_id=c.parent_chat_id AND parent.sub_chat_id=?
        ORDER BY c.created_at, c.id
      `,
        )
        .all(input.chatId, input.subChatId) as {
        id: string
        name: string | null
        harness: string
        parentRunId: string
        archivedAt: number | null
        state: string | null
      }[]
      return [
        ...native,
        ...local.map((child) => ({
          id: "local:" + child.id,
          localChatId: child.id,
          archived: child.archivedAt !== null,
          runId: child.parentRunId,
          storageId: null,
          label: child.name || child.harness,
          state: child.state ?? "idle",
          assignment: null,
          message: null,
          hasTranscript: true,
        })),
      ]
    }),
  localChildTranscript: publicProcedure
    .input(
      z.object({
        chatId: z.string().min(1).max(512),
        subChatId: z.string().min(1).max(512),
        childChatId: z.string().min(1).max(512),
        before: z.number().int().nonnegative().optional(),
      }),
    )
    .query(({ input }) => {
      const db = getSqliteDatabase()
      if (
        !db
          .prepare(
            `SELECT 1 FROM chats c JOIN agent_runs parent ON c.parent_run_id=parent.id
       WHERE c.id=? AND c.parent_chat_id=? AND parent.chat_id=c.parent_chat_id AND parent.sub_chat_id=?`,
          )
          .get(input.childChatId, input.chatId, input.subChatId)
      )
        throw new Error("This chat does not belong to the selected parent conversation.")
      return readMobileConversation(db, input.childChatId, undefined, input.before)
    }),
  childTranscript: publicProcedure
    .input(
      z.object({
        runId: z.string().min(1).max(512),
        storageId: z.number().int().positive(),
        subChatId: z.string().min(1).max(512),
      }),
    )
    .query(async ({ input }) => {
      const event = getAgentActivityStore().query({
        runId: input.runId,
        beforeStorageId: input.storageId + 1,
        limit: 1,
        direction: "backward",
      }).events[0]
      if (
        !event ||
        event.storageId !== input.storageId ||
        event.subChatId !== input.subChatId ||
        event.kind !== "subagent" ||
        event.provider !== "codex-app-server" ||
        event.redactionState !== "none" ||
        event.privacyClass !== "sensitive" ||
        !event.payload.agentId ||
        !event.providerThreadId
      )
        throw new Error("This worker has no available native transcript.")
      const client = spawnCodexProtocolClient({
        command: resolveCodexRuntimeCommand(),
        disableInheritedMcp: true,
      })
      try {
        await client.request("initialize", {
          clientInfo: { name: "flapstack", title: "Flapstack", version: "1" },
          capabilities: { experimentalApi: true },
        })
        const response = eventRecord(
          await client.request("thread/read", {
            threadId: event.payload.agentId,
            includeTurns: true,
          }),
        )
        const thread = eventRecord(response.thread)
        const source = eventRecord(thread.source)
        const worker = eventRecord(eventRecord(source.subAgent ?? source.subagent).thread_spawn)
        if (
          thread.id !== event.payload.agentId ||
          worker.parent_thread_id !== event.providerThreadId
        )
          throw new Error("Codex could not verify this worker's parent.")
        const turns = eventArray(thread.turns).map(eventRecord)
        const messages = turns.flatMap((turn) =>
          eventArray(turn.items).flatMap((value) => {
            const item = eventRecord(value)
            if (item.type === "agentMessage" && typeof item.text === "string")
              return [{ role: "Assistant", text: item.text }]
            if (item.type !== "userMessage") return []
            const text = eventArray(item.content)
              .map(eventRecord)
              .filter((part) => part.type === "text")
              .map((part) => eventString(part.text))
              .filter(Boolean)
              .join("\n")
            return text ? [{ role: "User", text }] : []
          }),
        )
        return {
          label:
            eventString(thread.agentNickname) ??
            eventString(worker.agent_nickname) ??
            eventString(worker.agent_path),
          state: eventString(turns.at(-1)?.status),
          messages,
        }
      } finally {
        await client.close()
      }
    }),
  localRunStatuses: publicProcedure
    .input(z.object({ chatId: z.string().trim().min(1).max(512) }))
    .query(({ input }) => {
      const rows = getDatabase()
        .select({
          id: agentRuns.id,
          status: agentRuns.status,
          startedAt: agentRuns.startedAt,
          completedAt: agentRuns.completedAt,
        })
        .from(agentRuns)
        .where(and(eq(agentRuns.chatId, input.chatId), eq(agentRuns.harness, "local")))
        .orderBy(desc(agentRuns.startedAt), desc(agentRuns.id))
        .limit(501)
        .all()
      return {
        runs: rows
          .slice(0, 500)
          .reverse()
          .map((row) => ({
            ...row,
            startedAt: row.startedAt?.getTime() ?? null,
            completedAt: row.completedAt?.getTime() ?? null,
          })),
        hasMore: rows.length > 500,
      }
    }),
  list: publicProcedure.input(agentActivityQuerySchema).query(({ input }) => {
    return getAgentActivityStore().query(input)
  }),
  replayRun: publicProcedure
    .input(
      z.object({
        runId: z.string().trim().min(1).max(512),
        afterSequence: z.number().int().nonnegative().default(0),
        limit: z.number().int().min(1).max(10_000).default(500),
      }),
    )
    .query(({ input }) => {
      return getAgentActivityStore().replayRun(input.runId, input.afterSequence, input.limit)
    }),
  export: publicProcedure.input(agentActivityQuerySchema).query(({ input }) => {
    return getAgentActivityStore().export(input)
  }),
})
