import type Database from "better-sqlite3"
import { createHash } from "node:crypto"
import { createAgentActivityStore } from "./activity-store"
import {
  explicitWorkerAssignment,
  workerLabel,
  workerProgress,
  workerTaskKey,
  workerToolProgress,
} from "./codex/worker-details"
import { retryableWorkerAssignment } from "./sanitizer"

export function workerRetryKey(
  input: { chatId: string; subChatId: string },
  worker: { id: string; attemptId: string | null },
) {
  return createHash("sha256")
    .update(JSON.stringify([input.chatId, input.subChatId, worker.id, worker.attemptId]))
    .digest("hex")
    .slice(0, 32)
}

export function listChildWorkers(
  db: Database.Database,
  input: { chatId: string; subChatId: string },
) {
  const activity = createAgentActivityStore(db)
  const workers = new Map<
    string,
    {
      runId: string
      anchorRunId: string
      storageId: number
      label: string
      state: string
      message: string | null
      progress: string | null
      assignment: string | null
      hasTranscript: boolean
      startedAt: number
      updatedAt: number
      itemId: string | null
    }
  >()
  let cursor: number | undefined
  do {
    const page = activity.query({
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
        progress: event.payload.progress || prior?.progress || null,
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
  const parent = db.prepare(
    `SELECT r.id, r.status, r.completed_at AS completedAt, r.prompt_message_id AS promptMessageId,
      COALESCE(r.initial_prompt, (
        SELECT group_concat(json_extract(p.value, '$.text'), char(10))
        FROM sub_chats s, json_each(s.messages) m, json_each(m.value, '$.parts') p
        WHERE s.id = r.sub_chat_id AND json_extract(m.value, '$.id') = r.prompt_message_id
          AND json_extract(m.value, '$.role') = 'user' AND json_extract(p.value, '$.type') = 'text'
      )) AS prompt
     FROM agent_runs r WHERE r.id = ?`,
  )
  const parents = new Map(
    parentIds.flatMap((id) => {
      const row = parent.get(id) as
        | {
            id: string
            status: string
            completedAt: number | null
            promptMessageId: string | null
            prompt: string | null
          }
        | undefined
      return row ? [[row.id, row] as const] : []
    }),
  )
  const native = [...workers.entries()].map(([id, worker]) => {
    const parent = parents.get(worker.runId)
    const source = parents.get(worker.anchorRunId)
    const requested = worker.assignment ? null : explicitWorkerAssignment(source?.prompt ?? "")
    const key = workerTaskKey(worker.label)
    const matches =
      requested?.key === key &&
      [...workers.values()].filter(
        (item) => item.anchorRunId === worker.anchorRunId && workerTaskKey(item.label) === key,
      ).length === 1
    const interrupted =
      ["pending", "pendingInit", "running", "started", "inProgress", "spawnAgent"].includes(
        worker.state,
      ) && ["failure", "cancelled", "interrupted"].includes(parent?.status ?? "")
    return {
      id,
      ...worker,
      assignment:
        worker.assignment ?? (matches ? retryableWorkerAssignment(requested?.task) : null),
      label: workerLabel(worker.label, "Worker"),
      state: interrupted ? "interrupted" : worker.state,
      interruptedByRestart: interrupted && parent?.status === "interrupted",
      attemptId: worker.anchorRunId,
      attempt: 1,
      result: worker.state === "completed" ? worker.message : null,
      failure: ["error", "errored", "failed", "failure", "notFound"].includes(worker.state)
        ? worker.message
        : null,
      updatedAt: interrupted
        ? parent?.completedAt
          ? parent.completedAt * 1000
          : worker.updatedAt
        : worker.updatedAt,
      promptMessageId: source?.promptMessageId ?? null,
      localChatId: null as string | null,
      archived: false,
    }
  })
  const local = db
    .prepare(
      `
    SELECT c.id, c.name, c.harness, c.parent_run_id AS parentRunId, c.archived_at AS archivedAt,
      worker.id AS workerRunId, worker.status AS state, worker.initial_prompt AS assignment,
      COALESCE(worker.started_at, c.created_at) AS startedAt,
      worker.completed_at AS updatedAt, parent.prompt_message_id AS promptMessageId,
      (SELECT count(*) FROM agent_runs WHERE chat_id = c.id AND prompt_message_id LIKE 'mcp-worker-retry-%') AS retries,
      (SELECT json_extract(payload_json, '$.detail') FROM agent_activity_events
       WHERE run_id = worker.id AND kind = 'lifecycle' AND phase = 'failed'
         AND privacy_class IN ('public','sensitive') AND redaction_state = 'none'
       ORDER BY storage_id DESC LIMIT 1) AS failure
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
    retries: number
    failure: string | null
  }[]
  const latestTool = (runId: string | null) =>
    runId
      ? activity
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
  const localWorkers = local.map((child) => {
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
      attempt: child.retries + (child.id.startsWith("worker-") ? 0 : 1),
      result: child.state === "success" ? latestChildReply(db, child.id, child.workerRunId) : null,
      failure: child.failure,
      assignment: child.assignment,
      progress:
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
  })
  const localById = new Map(localWorkers.map((worker) => [worker.localChatId, worker]))
  const combined = native.map((worker) => {
    const childId = `worker-${workerRetryKey(input, worker)}`
    const retry = localById.get(childId)
    if (!retry) return worker
    localById.delete(childId)
    return { ...retry, id: worker.id, itemId: worker.itemId, attempt: retry.attempt + 1 }
  })
  const visible = [...combined, ...localById.values()]
  const counts = new Map<string, number>()
  return visible.map((worker) => {
    const key = worker.label.toLocaleLowerCase()
    const count = (counts.get(key) ?? 0) + 1
    counts.set(key, count)
    return count === 1 ? worker : { ...worker, label: `${worker.label} · ${count}` }
  })
}

function latestChildReply(db: Database.Database, chatId: string, runId: string | null) {
  if (runId) {
    const reply = db
      .prepare(
        `SELECT json_extract(payload_json, '$.text') AS text FROM agent_activity_events
         WHERE run_id = ? AND chat_id = ? AND kind = 'agent-text' AND phase = 'completed'
           AND section_boundary IS NOT 'commentary' AND redaction_state = 'none'
           AND privacy_class IN ('public', 'sensitive') AND json_valid(payload_json)
           AND trim(json_extract(payload_json, '$.text')) != ''
         ORDER BY storage_id DESC LIMIT 1`,
      )
      .get(runId, chatId) as { text: string } | undefined
    if (reply) return reply.text.trim().slice(0, 500)
  }
  const row = db
    .prepare(
      `SELECT json_extract(part.value, '$.text') AS text
     FROM sub_chats s, json_each(s.messages) message, json_each(message.value, '$.parts') part
     WHERE s.chat_id = ? AND json_extract(message.value, '$.role') = 'assistant'
       AND json_extract(part.value, '$.type') = 'text'
       AND json_extract(part.value, '$.providerMetadata.runtime.phase') IS NOT 'commentary'
       AND COALESCE(json_extract(message.value, '$.metadata.runId'), ?) IS ?
     ORDER BY s.updated_at DESC, message.key DESC, part.key DESC LIMIT 1`,
    )
    .get(chatId, runId, runId) as { text: string } | undefined
  return row?.text.trim().slice(0, 500) ?? null
}
