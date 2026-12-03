import { resolveCodexRuntimeCommand } from "../../agent-runtime/codex/binary"
import { spawnCodexProtocolClient } from "../../agent-runtime/codex/protocol-client"
import { eventRecord, eventString, eventArray } from "../../agent-runtime/event-values"
import {
  isChildThread,
  workerLabel,
  workerProgress,
  workerToolProgress,
  workerUserText,
} from "../../agent-runtime/codex/worker-details"
import { createHash, randomUUID } from "node:crypto"
import { queueChatRun } from "../../run-launch-service"
import { nowEpochSeconds } from "../../db/timestamps"
import { agentActivityQuerySchema } from "../../../../shared/agent-activity"
import { and, desc, eq, inArray } from "drizzle-orm"
import { readMobileConversation } from "../../mobile-actions/conversation"
import { agentRuns, getDatabase, getSqliteDatabase } from "../../db"
import { z } from "zod"
import { getAgentActivityStore } from "../../agent-runtime/activity-service"
import { publicProcedure, router } from "../index"

function listChildWorkers(input: { chatId: string; subChatId: string }) {
  const workers = new Map<
    string,
    {
      runId: string
      anchorRunId: string
      storageId: number
      label: string
      state: string
      message: string | null
      assignment: string | null
      hasTranscript: boolean
      startedAt: number
      updatedAt: number
      itemId: string | null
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
      if (
        id === event.providerThreadId ||
        event.payload.label === "/root" ||
        event.payload.state === "interacted"
      )
        continue
      const prior = workers.get(id)
      workers.set(id, {
        runId: event.runId,
        anchorRunId: prior?.anchorRunId ?? event.runId,
        storageId: event.storageId,
        hasTranscript:
          event.provider === "codex-app-server" &&
          event.privacyClass === "sensitive" &&
          Boolean(event.providerThreadId),
        label: event.payload.label || prior?.label || `Worker ${workers.size + 1}`,
        assignment: prior?.assignment ?? event.payload.assignment ?? null,
        state: event.payload.state,
        message: event.payload.message || prior?.message || null,
        startedAt: prior?.startedAt ?? event.receivedAt,
        updatedAt: event.receivedAt,
        itemId: prior?.itemId ?? event.providerItemId ?? null,
      })
    }
    cursor = page.nextCursor ?? undefined
  } while (cursor)
  const parentIds = [
    ...new Set([...workers.values()].flatMap(({ runId, anchorRunId }) => [runId, anchorRunId])),
  ]
  const parents = new Map(
    parentIds.length
      ? getDatabase()
          .select({
            id: agentRuns.id,
            status: agentRuns.status,
            completedAt: agentRuns.completedAt,
            promptMessageId: agentRuns.promptMessageId,
          })
          .from(agentRuns)
          .where(inArray(agentRuns.id, parentIds))
          .all()
          .map((run) => [run.id, run])
      : [],
  )
  const native = [...workers.entries()].map(([id, worker]) => {
    const parent = parents.get(worker.runId)
    const interrupted =
      ["pending", "pendingInit", "running", "started", "inProgress", "spawnAgent"].includes(
        worker.state,
      ) && ["failure", "cancelled", "interrupted"].includes(parent?.status ?? "")
    return {
      id,
      ...worker,
      label: workerLabel(worker.label, "Worker"),
      state: interrupted ? "interrupted" : worker.state,
      interruptedByRestart: interrupted && parent?.status === "interrupted",
      attemptId: worker.runId,
      result: worker.state === "completed" ? worker.message : null,
      updatedAt: interrupted
        ? (parent?.completedAt?.getTime() ?? worker.updatedAt)
        : worker.updatedAt,
      promptMessageId: parents.get(worker.anchorRunId)?.promptMessageId ?? null,
      localChatId: null as string | null,
      archived: false,
    }
  })
  const local = getSqliteDatabase()
    .prepare(
      `
    SELECT c.id, c.name, c.harness, c.parent_run_id AS parentRunId, c.archived_at AS archivedAt,
      worker.id AS workerRunId, worker.status AS state, worker.initial_prompt AS assignment,
      COALESCE(worker.started_at, c.created_at) AS startedAt,
      worker.completed_at AS updatedAt, parent.prompt_message_id AS promptMessageId
    FROM chats c JOIN agent_runs parent ON c.parent_run_id=parent.id
    LEFT JOIN agent_runs worker ON worker.id=(
      SELECT id FROM agent_runs WHERE chat_id=c.id ORDER BY started_at DESC, rowid DESC LIMIT 1
    )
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
    workerRunId: string | null
    promptMessageId: string | null
    assignment: string | null
    startedAt: number
    updatedAt: number | null
  }[]
  const latestTool = (runId: string | null) =>
    runId
      ? getAgentActivityStore()
          .query({
            runId,
            kinds: ["tool", "command"],
            limit: 12,
            direction: "backward",
          })
          .events.find(
            (event) =>
              event.redactionState === "none" &&
              !["private", "encrypted"].includes(event.privacyClass) &&
              ((event.kind === "tool" && event.payload.input != null) ||
                (event.kind === "command" && event.payload.command)),
          )
      : undefined
  return [
    ...native,
    ...local.map((child) => {
      const tool = ["running", "pending"].includes(child.state ?? "")
        ? latestTool(child.workerRunId)
        : undefined
      return {
        id: "local:" + child.id,
        localChatId: child.id,
        archived: child.archivedAt !== null,
        runId: child.parentRunId,
        anchorRunId: child.parentRunId,
        storageId: null,
        label: workerLabel(child.name, child.harness),
        state: child.state ?? "idle",
        interruptedByRestart: child.state === "interrupted",
        attemptId: child.workerRunId,
        result: child.state === "success" ? latestChildReply(child.id) : null,
        assignment: child.assignment,
        message:
          tool?.kind === "tool"
            ? workerToolProgress(tool.payload.name, tool.payload.input)
            : tool?.kind === "command"
              ? workerProgress({ type: "commandExecution", command: tool.payload.command })
              : null,
        startedAt: child.startedAt * 1000,
        updatedAt: (child.updatedAt ?? child.startedAt) * 1000,
        itemId: null,
        promptMessageId: child.promptMessageId,
        hasTranscript: true,
      }
    }),
  ]
}

function latestChildReply(chatId: string) {
  const row = getSqliteDatabase()
    .prepare(
      `SELECT json_extract(part.value, '$.text') AS text
     FROM sub_chats s, json_each(s.messages) message, json_each(message.value, '$.parts') part
     WHERE s.chat_id = ? AND json_extract(message.value, '$.role') = 'assistant'
       AND json_extract(part.value, '$.type') = 'text'
     ORDER BY s.updated_at DESC, message.key DESC, part.key DESC LIMIT 1`,
    )
    .get(chatId) as { text: string } | undefined
  return row?.text.trim().slice(0, 500) ?? null
}

export const agentActivityRouter = router({
  childWorkers: publicProcedure
    .input(z.object({ chatId: z.string().min(1).max(512), subChatId: z.string().min(1).max(512) }))
    .query(({ input }) => listChildWorkers(input)),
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
          const worker = listChildWorkers(input).find(({ id }) => id === input.workerId)
          if (!worker || !["interrupted", "cancelled", "shutdown"].includes(worker.state))
            throw new Error("This worker cannot be retried.")
          if (!worker.assignment?.trim()) throw new Error("Original task was not saved.")
          const key = createHash("sha256")
            .update(JSON.stringify([input.chatId, input.subChatId, worker.id, worker.attemptId]))
            .digest("hex")
            .slice(0, 32)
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
          return { workerId: `local:${chatId}` }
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
