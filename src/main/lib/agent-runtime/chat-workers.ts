import type Database from "better-sqlite3"
import { createHash } from "node:crypto"
import { createAgentActivityStore } from "./activity-store"
import { workerLabel, workerProgress, workerToolProgress } from "./codex/worker-details"

const nativeRetryUnavailable = "Codex didn't share this worker's task, so it can't be retried here."
const failedStates = ["error", "errored", "failed", "failure", "notFound"]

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
      failure: string | null
      progress: string | null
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
        state: event.payload.state,
        message:
          event.payload.message ?? (prior?.state === event.payload.state ? prior.message : null),
        failure: failedStates.includes(event.payload.state)
          ? (event.payload.message ?? prior?.failure ?? null)
          : null,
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
    `SELECT r.id, r.status, r.completed_at AS completedAt, r.prompt_message_id AS promptMessageId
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
          }
        | undefined
      return row ? [[row.id, row] as const] : []
    }),
  )
  const native = [...workers.entries()].map(([id, worker]) => {
    const parent = parents.get(worker.runId)
    const source = parents.get(worker.anchorRunId)
    const interrupted =
      ["pending", "pendingInit", "running", "started", "inProgress", "spawnAgent"].includes(
        worker.state,
      ) && ["failure", "cancelled", "interrupted"].includes(parent?.status ?? "")
    return {
      id,
      ...worker,
      assignment: null,
      retryUnavailableReason: nativeRetryUnavailable,
      previousFailure: null as string | null,
      label: workerLabel(worker.label, "Worker"),
      state: interrupted ? "interrupted" : worker.state,
      interruptedByRestart: interrupted && parent?.status === "interrupted",
      attemptId: worker.anchorRunId,
      attempt: 1,
      result: worker.state === "completed" ? worker.message : null,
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
      delegation.attempt_id AS delegationId, delegation.prior_attempt_id AS priorAttemptId,
      delegation.attempt_number AS delegationAttempt, worker.rowid AS runOrder,
      original.initial_prompt AS originalAssignment, original.model AS originalModel,
      original.worktree_path AS originalWorktree,
      COALESCE(worker.started_at, c.created_at) AS startedAt,
      worker.completed_at AS updatedAt, parent.prompt_message_id AS promptMessageId,
      (SELECT count(*) FROM agent_runs WHERE chat_id = c.id AND prompt_message_id LIKE 'mcp-worker-retry-%') AS retries,
      (SELECT COALESCE(NULLIF(trim(json_extract(payload_json, '$.detail')), ''),
          CASE json_extract(payload_json, '$.state')
            WHEN 'uncertain' THEN 'The worker’s state was uncertain.'
          END) FROM agent_activity_events
       WHERE run_id = worker.id AND kind = 'lifecycle' AND phase = 'failed'
         AND privacy_class IN ('public','sensitive') AND redaction_state = 'none'
       ORDER BY storage_id DESC LIMIT 1) AS failure
    FROM chats c JOIN agent_runs parent ON c.parent_run_id=parent.id
    LEFT JOIN agent_runs worker ON worker.id=(
      SELECT id FROM agent_runs WHERE chat_id=c.id ORDER BY started_at DESC, rowid DESC LIMIT 1
    )
    LEFT JOIN runtime_composition_attempts delegation ON delegation.child_chat_id=c.id
    LEFT JOIN agent_runs original ON original.id=delegation.run_id
    WHERE c.parent_chat_id=? AND parent.chat_id=c.parent_chat_id AND parent.sub_chat_id=?
    ORDER BY c.created_at, c.id
  `,
    )
    .all(input.chatId, input.subChatId) as {
    id: string
    name: string | null
    harness: string
    parentRunId: string
    delegationId: string | null
    priorAttemptId: string | null
    delegationAttempt: number | null
    runOrder: number | null
    originalAssignment: string | null
    originalModel: string | null
    originalWorktree: string | null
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
      failure: child.state === "failure" ? child.failure : null,
      previousFailure: null as string | null,
      assignment: child.assignment,
      retryUnavailableReason: child.assignment?.trim() ? null : "Original task was not saved",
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
    return {
      ...retry,
      id: worker.id,
      assignment: null,
      retryUnavailableReason: nativeRetryUnavailable,
      itemId: worker.itemId,
      attempt: retry.attempt + 1,
    }
  })
  const delegations = new Map(
    local.flatMap((child) => (child.delegationId ? [[child.delegationId, child] as const] : [])),
  )
  const grouped = new Map<string, (typeof localWorkers)[number]>()
  const runOrder = new Map(local.map((child) => [child.id, child.runOrder ?? 0]))
  for (const child of local) {
    const worker = localById.get(child.id)
    if (!worker) continue
    let origin = child
    while (origin.priorAttemptId) {
      const prior = delegations.get(origin.priorAttemptId)
      if (
        !prior ||
        prior.parentRunId !== child.parentRunId ||
        (prior.delegationAttempt ?? 0) >= (origin.delegationAttempt ?? 0)
      )
        break
      origin = prior
    }
    // Older repeated delegations have no prior attempt ID. Match their saved task and parent.
    const key =
      origin.delegationId && origin.originalAssignment
        ? JSON.stringify([
            origin.parentRunId,
            origin.name,
            origin.harness,
            origin.originalModel,
            origin.originalWorktree,
            origin.originalAssignment,
          ])
        : origin.id
    const group = grouped.get(key)
    if (!group) {
      grouped.set(key, worker)
      continue
    }
    const isLatest =
      worker.startedAt > group.startedAt ||
      (worker.startedAt === group.startedAt &&
        (runOrder.get(worker.localChatId) ?? 0) > (runOrder.get(group.localChatId) ?? 0))
    const [latest, earlier] = isLatest ? [worker, group] : [group, worker]
    grouped.set(key, {
      ...latest,
      id: group.id,
      attempt: group.attempt + worker.attempt,
      previousFailure: earlier.failure ?? earlier.previousFailure ?? latest.previousFailure,
    })
  }
  return [...combined, ...grouped.values()]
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
