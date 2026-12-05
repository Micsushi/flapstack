import type Database from "better-sqlite3"
import type { AgentActivityPhase } from "../../../shared/agent-activity"
import { redactMobileText } from "../../../shared/mobile-control"
import {
  remoteRunActivityPageSize,
  type RemoteRunActivityInput,
  type RemoteRunActivityPage,
  type RemoteRunActivityStep,
} from "../../../shared/remote-run-activity"
import { createAgentActivityStore } from "../agent-runtime/activity-store"
import { eventRecord } from "../agent-runtime/event-values"
import { projectLegacyActivity } from "../agent-runtime/legacy-activity-projection"
import { sanitizeRuntimeText } from "../agent-runtime/sanitizer"

function stepState(phase: AgentActivityPhase, state: string): RemoteRunActivityStep["state"] {
  if (phase === "cancelled" || /^(cancelled|canceled|interrupted|declined)$/.test(state))
    return "cancelled"
  if (phase === "failed" || /^(failed|error|denied)$/.test(state)) return "failed"
  if (phase === "completed") return "done"
  if (phase === "queued") return "queued"
  return phase === "snapshot" ? "unknown" : "running"
}

function toolTitle(name: string) {
  const title = sanitizeRuntimeText(redactMobileText(name, name.length), { maxLength: 200 }).trim()
  return title && !/\[redacted/i.test(title) ? title : "Tool"
}

function isPromptOrReasoningTool(name: string) {
  return /^(AskUserQuestion|ExitPlanMode|Thinking|Thought|ReasoningOutput)$/i.test(name)
}

function legacySteps(messages: string, runId: string): RemoteRunActivityStep[] {
  const parsed: unknown = JSON.parse(messages)
  if (!Array.isArray(parsed)) return []
  const owned = parsed.filter((value: unknown) => {
    const message = eventRecord(value)
    return message.role === "assistant" && eventRecord(message.metadata).runId === runId
  })
  return projectLegacyActivity(owned).flatMap((event) => {
    if (event.kind !== "tool" || !("name" in event.payload) || !("state" in event.payload))
      return []
    const name = event.payload.name
    return isPromptOrReasoningTool(name)
      ? []
      : [{ title: toolTitle(name), state: stepState(event.phase, event.payload.state) }]
  })
}

export function readRemoteRunActivity(
  database: Database.Database,
  input: RemoteRunActivityInput,
): RemoteRunActivityPage | null {
  const { chatId, subChatId, runId, offset } = input
  const run = database
    .prepare(
      `SELECT r.status, r.runtime_snapshot_version AS version, r.resolved_runtime AS runtime, r.harness
       FROM agent_runs r JOIN sub_chats s ON s.id = r.sub_chat_id AND s.chat_id = r.chat_id
       WHERE r.id = ? AND r.chat_id = ? AND s.id = ?`,
    )
    .get(runId, chatId, subChatId) as
    { status: string; version: number; runtime: string; harness: string } | undefined
  if (!run) return null

  const live = run.status === "running" || run.status === "pending"
  const steps = new Map<string, RemoteRunActivityStep>()
  const hidden = new Set<string>()
  const store = createAgentActivityStore(database)
  let cursor: number | undefined
  do {
    const page = store.query({
      chatId,
      subChatId,
      runId,
      kinds: ["tool", "command", "patch"],
      privacyClasses: ["public"],
      afterStorageId: cursor,
      direction: "forward",
      limit: 500,
      corruptionMode: "redacted-placeholder",
    })
    for (const event of page.events) {
      if (event.redactionState !== "none" || event.displayClass === "private") continue
      if (event.kind !== "tool" && event.kind !== "command" && event.kind !== "patch") continue
      if (event.kind === "patch" && event.payload.state === "turn-diff-snapshot") continue
      const name = event.kind === "tool" ? event.payload.name : ""
      // Providers can use the enclosing message as item ID and the call as tool ID.
      const itemId = event.providerToolId ?? event.providerItemId ?? event.providerMessageId
      const index = event.contentIndex ?? event.partIndex
      const key = itemId
        ? JSON.stringify([event.provider, itemId, event.providerToolId ? null : (index ?? null)])
        : String(event.sequence)
      if (isPromptOrReasoningTool(name)) {
        hidden.add(key)
        steps.delete(key)
      }
      if (hidden.has(key)) continue
      const previous = steps.get(key)
      if (!previous && !itemId && event.phase === "delta") continue
      const state = stepState(event.phase, event.payload.state)
      const title =
        event.kind === "command"
          ? "Shell command"
          : event.kind === "patch"
            ? "File change"
            : event.provider === "antigravity" || ["unknown", "tool-result"].includes(name)
              ? "Tool"
              : toolTitle(name)
      steps.set(key, {
        title: title === "Tool" ? (previous?.title ?? title) : title,
        state:
          previous &&
          ["done", "failed", "cancelled"].includes(previous.state) &&
          ["queued", "running", "unknown"].includes(state)
            ? previous.state
            : state,
      })
    }
    cursor = page.nextCursor ?? undefined
  } while (cursor !== undefined)

  let ordered = [...steps.values()]
  const usesTranscript =
    run.version === 0 || (run.runtime === "flapstack-native" && run.harness !== "antigravity")
  if (
    !ordered.length &&
    usesTranscript &&
    !database
      .prepare(
        `SELECT 1 FROM agent_activity_events
       WHERE run_id = ? AND (kind IN ('tool', 'command', 'patch') OR redaction_state <> 'none')
       LIMIT 1`,
      )
      .get(runId)
  ) {
    const row = database.prepare("SELECT messages FROM sub_chats WHERE id = ?").get(subChatId) as {
      messages: string
    }
    ordered = legacySteps(row.messages, runId)
  }
  return {
    ...input,
    steps: ordered.slice(offset, offset + remoteRunActivityPageSize).map((step) => {
      if (live || (step.state !== "running" && step.state !== "queued")) return step
      return { ...step, state: run.status === "cancelled" ? "cancelled" : "unknown" }
    }),
    hasMore: offset + remoteRunActivityPageSize < ordered.length,
    live,
  }
}
