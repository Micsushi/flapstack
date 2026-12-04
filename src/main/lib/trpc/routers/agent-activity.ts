import { resolveCodexRuntimeCommand } from "../../agent-runtime/codex/binary"
import { spawnCodexProtocolClient } from "../../agent-runtime/codex/protocol-client"
import { eventRecord, eventString, eventArray } from "../../agent-runtime/event-values"
import {
  isChildThread,
  workerLabel,
  workerProgress,
  workerUserText,
} from "../../agent-runtime/codex/worker-details"
import { randomUUID } from "node:crypto"
import { listChildWorkers, workerRetryKey } from "../../agent-runtime/chat-workers"
import { queueChatRun } from "../../run-launch-service"
import { nowEpochSeconds } from "../../db/timestamps"
import { agentActivityQuerySchema } from "../../../../shared/agent-activity"
import { and, desc, eq, inArray } from "drizzle-orm"
import { readMobileConversation } from "../../mobile-actions/conversation"
import { agentRuns, getDatabase, getSqliteDatabase } from "../../db"
import { z } from "zod"
import { getAgentActivityStore } from "../../agent-runtime/activity-service"
import { publicProcedure, router } from "../index"

export const agentActivityRouter = router({
  childWorkers: publicProcedure
    .input(z.object({ chatId: z.string().min(1).max(512), subChatId: z.string().min(1).max(512) }))
    .query(({ input }) => listChildWorkers(getSqliteDatabase(), input)),
  retryChildWorker: publicProcedure
    .input(
      z.object({
        chatId: z.string().min(1).max(512),
        subChatId: z.string().min(1).max(512),
        workerId: z.string().min(1).max(512),
      }),
    )
    .mutation(({ input }) => {
      const db = getSqliteDatabase()
      return db
        .transaction(() => {
          const worker = listChildWorkers(db, input).find(({ id }) => id === input.workerId)
          if (
            !worker ||
            ![
              "interrupted",
              "cancelled",
              "shutdown",
              "failed",
              "failure",
              "errored",
              "notFound",
              "error",
            ].includes(worker.state)
          )
            throw new Error("This worker cannot be retried.")
          if (!worker.assignment?.trim()) throw new Error("Original task was not saved.")
          const key = workerRetryKey(input, worker)
          const chatId = worker.localChatId ?? `worker-${key}`
          if (!worker.localChatId && !db.prepare("SELECT 1 FROM chats WHERE id = ?").get(chatId)) {
            const now = nowEpochSeconds()
            const inserted = db
              .prepare(
                `INSERT INTO chats (id, name, scope, project_id, task_id, permission_mode,
               custom_permissions, harness, model, reasoning_effort, worktree_path, branch,
               base_branch, parent_chat_id, parent_run_id, created_at, updated_at)
             SELECT ?, ?, c.scope, c.project_id, c.task_id, r.permission_mode,
               r.custom_permissions, r.harness, r.model, r.reasoning_effort, r.worktree_path,
               c.branch, c.base_branch, c.id, r.id, ?, ?
             FROM chats c JOIN agent_runs r ON r.chat_id = c.id
             WHERE c.id = ? AND r.id = ? AND r.sub_chat_id = ? AND c.archived_at IS NULL`,
              )
              .run(
                chatId,
                worker.label,
                now,
                now,
                input.chatId,
                worker.anchorRunId,
                input.subChatId,
              )
            if (!inserted.changes) throw new Error("The worker's parent chat is unavailable.")
            db.prepare(
              `INSERT INTO sub_chats (id, chat_id, harness, model, reasoning_effort, permission_mode,
               worktree_path, mode, messages, created_at, updated_at)
             SELECT ?, c.id, c.harness, c.model, c.reasoning_effort, c.permission_mode,
               c.worktree_path, s.mode, '[]', ?, ?
             FROM chats c JOIN sub_chats s ON s.id = ? WHERE c.id = ?`,
            ).run(randomUUID(), now, now, input.subChatId, chatId)
          }
          const result = queueChatRun(db, {
            chatId,
            initialPrompt: worker.assignment,
            idempotencyKey: `worker-retry-${key}`,
          })
          if (!result.ok) throw new Error(result.message)
          return { workerId: worker.id }
        })
        .immediate()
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
        if (!isChildThread(thread, event.providerThreadId, event.payload.agentId))
          throw new Error("Codex could not verify this worker's parent.")
        const turns = eventArray(thread.turns).map(eventRecord)
        const messages = turns.flatMap((turn) =>
          eventArray(turn.items).flatMap((value) => {
            const item = eventRecord(value)
            if (item.type === "agentMessage" && typeof item.text === "string")
              return [{ role: "Assistant", text: item.text }]
            const text = workerUserText(item)
            return text ? [{ role: "User", text }] : []
          }),
        )
        return {
          label: workerLabel(eventString(thread.agentNickname) ?? event.payload.label, "Worker"),
          state: eventString(turns.at(-1)?.status),
          progress:
            eventArray(turns.at(-1)?.items)
              .map(eventRecord)
              .map(workerProgress)
              .findLast(Boolean) ?? null,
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
