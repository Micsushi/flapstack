import { parseMessageReply, type MessageReply } from "../../../shared/message-replies"
import type Database from "better-sqlite3"
import { redactMobileText } from "../../../shared/mobile-control"
import { createAgentActivityStore } from "../agent-runtime/activity-store"
import { eventRecord, eventString } from "../agent-runtime/event-values"
import { workerToolProgress } from "../agent-runtime/codex/worker-details"
import { commandStep } from "../../../shared/command-step"
import { listChildWorkers } from "../agent-runtime/chat-workers"
import { repairWorkerReplies } from "../agent-runtime/worker-replies"

type RemoteTool = { title: string; state: "running" | "done" | "failed"; command?: string }

function remoteCommand(
  command: string,
  state: RemoteTool["state"],
  actions?: unknown[],
): RemoteTool {
  const title = redactMobileText(
    commandStep(command, state === "running", actions?.map(eventRecord)),
    200,
  )
  return {
    title: /\[redacted/i.test(title)
      ? state === "running"
        ? "Running a shell command"
        : "Ran a shell command"
      : title,
    state,
    command: redactMobileText(
      command.replace(
        /(?:[a-z]:[\\/]+users[\\/]+|\/(?:Users|home)\/)[^\s"';&|]+/gi,
        (path) => path.split(/[\\/]+/).at(-1) ?? "",
      ),
      2_000,
    ),
  }
}

function visibleTool(value: unknown): RemoteTool[] {
  const part = eventRecord(value)
  const type = eventString(part.type)
  if (!type?.startsWith("tool-") || type === "tool-AskUserQuestion" || type === "tool-ExitPlanMode")
    return []
  const input = eventRecord(part.input)
  const name = type.slice(5)
  const title = eventString(input.toolName) ?? workerToolProgress(name, input) ?? name
  const state =
    part.state === "output-error" || part.isError
      ? "failed"
      : part.state === "input-available" || part.state === "input-streaming"
        ? "running"
        : "done"
  if (typeof input.command === "string") return [remoteCommand(input.command, state)]
  return [
    {
      title: redactMobileText(title, 200),
      state,
    },
  ]
}

export function readMobileConversation(
  database: Database.Database,
  chatId: string,
  subChatId?: string,
  before?: number,
  messageId?: string,
  desktop = false,
  runControls?: (runId: string) => { delivery?: "running" | "paused"; steer: boolean },
) {
  const conversations = database
    .prepare("SELECT id, name FROM sub_chats WHERE chat_id = ? ORDER BY created_at, rowid")
    .all(chatId) as Array<{ id: string; name: string | null }>
  const selected = subChatId ?? conversations[0]?.id
  const row = database
    .prepare(
      "SELECT messages, harness, model, reasoning_effort AS reasoningEffort FROM sub_chats WHERE chat_id = ? AND id = ?",
    )
    .get(chatId, selected ?? "") as
    | {
        messages: string
        harness: string | null
        model: string | null
        reasoningEffort: string | null
      }
    | undefined
  if (!row) throw new Error("Conversation unavailable.")
  const messages: Array<{
    id: string
    role: "user" | "assistant"
    text: string
    reply?: MessageReply
    tools?: RemoteTool[]
    runId?: string
    durationMs?: number
  }> = []
  const append = (
    id: string,
    role: "user" | "assistant",
    text: string,
    tools: RemoteTool[] = [],
    runId?: string,
    durationMs?: number,
  ) => {
    const separator = text.indexOf("\n\n")
    let reference = separator >= 0 ? parseMessageReply(text.slice(0, separator)) : null
    if (reference) text = text.slice(separator + 2)
    // Desktop selection quotes and reply references can appear together, in
    // either order. Decode every quote before applying phone redaction.
    text = text.replace(/@\[quote:[^:\]]*:([A-Za-z0-9+/=]+)\]\s*/g, (_token, encoded: string) => {
      const decoded = Buffer.from(encoded, "base64").toString("utf8")
      const reply = parseMessageReply(decoded)
      if (reply && !reference) {
        reference = reply
        return ""
      }
      return "Quoted context:\n" + (reply?.text ?? decoded) + "\n\n"
    })
    const reply = reference
      ? {
          ...reference,
          messageId: redactMobileText(reference.messageId, reference.messageId.length),
          text: redactMobileText(reference.text, reference.text.length),
        }
      : undefined
    const safe = redactMobileText(text, text.length)
    // Keep reference metadata outside text chunks so a long quote cannot split
    // its JSON framing or turn redacted credentials into malformed metadata.
    for (let offset = 0; offset < Math.max(1, safe.length); offset += 8_000)
      messages.push({
        id: `${id}:${offset}`,
        role,
        text: safe.slice(offset, offset + 8_000),
        ...(offset === 0 && reply ? { reply } : {}),
        ...(offset === 0 && tools.length ? { tools: tools.slice(-20) } : {}),
        ...(offset === 0 && runId ? { runId } : {}),
        ...(offset === 0 && durationMs !== undefined ? { durationMs } : {}),
      })
  }
  const parsed: unknown = JSON.parse(repairWorkerReplies(database, selected!, row.messages))
  if (Array.isArray(parsed))
    for (const message of parsed) {
      if (!message || (message.role !== "user" && message.role !== "assistant")) continue
      const text = Array.isArray(message.parts)
        ? message.parts
            .filter(
              (part: { type?: string; text?: unknown }) =>
                part?.type === "text" && typeof part.text === "string",
            )
            .map((part: { text: string }) => part.text)
            .join("\n\n")
        : typeof message.content === "string"
          ? message.content
          : ""
      const tools =
        Array.isArray(message.parts) && message.role === "assistant"
          ? message.parts.flatMap(visibleTool)
          : []
      const runId =
        message.role === "assistant" && typeof message.metadata?.runId === "string"
          ? message.metadata.runId
          : undefined
      const durationMs = message.metadata?.durationMs
      append(
        String(message.id ?? messages.length),
        message.role,
        text,
        tools,
        runId,
        desktop &&
          message.role === "assistant" &&
          typeof durationMs === "number" &&
          Number.isFinite(durationMs) &&
          durationMs >= 0 &&
          !message.metadata?.stoppedByUser &&
          !["failure", "cancelled"].includes(message.metadata?.streamState)
          ? durationMs
          : undefined,
      )
    }
  const runs = database
    .prepare(
      "SELECT id, initial_prompt, prompt_message_id, status FROM agent_runs WHERE chat_id = ? AND sub_chat_id = ? AND (status IN ('pending', 'running') OR prompt_message_id LIKE 'mcp-mobile-%') ORDER BY started_at, rowid",
    )
    .all(chatId, selected) as Array<{
    id: string
    initial_prompt: string
    prompt_message_id: string
    status: string
  }>
  for (const run of runs) {
    if (!Array.isArray(parsed) || !parsed.some((message) => message?.id === run.prompt_message_id))
      append(run.prompt_message_id, "user", run.initial_prompt)
    if (
      run.status === "running" &&
      (!desktop || !messages.some((message) => message.runId === run.id))
    ) {
      const live = liveAssistant(database, run.id)
      append(`live-${run.id}`, "assistant", live.text, live.tools, desktop ? run.id : undefined)
    }
  }
  const end = Math.min(before ?? messages.length, messages.length)
  const start = Math.max(0, end - 10)
  const acceptedCommands = database
    .prepare(
      "SELECT prompt_message_id FROM agent_runs WHERE sub_chat_id = ? AND prompt_message_id LIKE 'mcp-mobile-%' ORDER BY started_at DESC LIMIT 100",
    )
    .all(selected) as Array<{ prompt_message_id: string }>
  const lastSelection = database
    .prepare(
      `SELECT id, harness, model, reasoning_effort AS reasoningEffort FROM agent_runs
       WHERE chat_id = ? AND sub_chat_id = ?
       ORDER BY CASE WHEN started_at < 1000000000000 THEN started_at * 1000 ELSE started_at END DESC, rowid DESC LIMIT 1`,
    )
    .get(chatId, selected) as
    | { id: string; harness: string; model: string | null; reasoningEffort: string | null }
    | undefined
  const selection = lastSelection ?? row
  const visible = messageId
    ? messages.filter((message) => message.id === messageId)
    : messages.slice(start, end)
  const ownedRun = database.prepare(
    "SELECT status, started_at, completed_at FROM agent_runs WHERE id = ? AND chat_id = ? AND sub_chat_id = ?",
  )
  const running = runs.filter((run) => run.status === "running")
  const activeId = running.length === 1 ? running[0].id : undefined
  const desktopInfo = desktop
    ? {
        name: (() => {
          const chat = database.prepare("SELECT name FROM chats WHERE id = ?").get(chatId) as
            { name: string | null } | undefined
          return chat?.name ? redactMobileText(chat.name, 240) : null
        })(),
        activeRun: activeId && runControls ? { id: activeId, ...runControls(activeId) } : undefined,
        latestRunId: lastSelection?.id ?? null,
        workers: listChildWorkers(database, { chatId, subChatId: selected! })
          .slice(-50)
          .map((worker) => ({
            id: worker.id,
            label: redactMobileText(worker.label, 100),
            state: worker.state,
            attempt: worker.attempt,
            progress: worker.progress ? redactMobileText(worker.progress, 200) : null,
            failure: worker.failure ? redactMobileText(worker.failure, 200) : null,
            result: worker.result ? redactMobileText(worker.result, 4_000) : null,
            startedAt: worker.startedAt,
            updatedAt: worker.updatedAt,
          })),
        usage: database
          .prepare(
            `SELECT count(*) AS runs,
      sum((SELECT max(total_tokens) FROM usage_samples WHERE run_id = r.id)) AS tokens
      FROM agent_runs r WHERE r.chat_id = ? AND r.sub_chat_id = ? AND r.status = 'success'`,
          )
          .get(chatId, selected) as { runs: number; tokens: number | null },
      }
    : {}
  return {
    ...desktopInfo,
    chatId,
    subChatId: selected,
    conversations: conversations.map((item) => ({
      ...item,
      name: item.name ? redactMobileText(item.name) : null,
    })),
    messages: visible.map(({ runId, ...message }) => {
      const run = runId
        ? (ownedRun.get(runId, chatId, selected) as
            { status: string; started_at: number; completed_at: number | null } | undefined)
        : undefined
      if (!run || !runId) return message
      const tools = message.tools ?? liveAssistant(database, runId, false).tools
      // Raw launcher and automation rows store epoch seconds and milliseconds, respectively.
      const startedMs = run.started_at < 1e12 ? run.started_at * 1_000 : run.started_at
      const completedMs =
        run.completed_at == null
          ? undefined
          : run.completed_at < 1e12
            ? run.completed_at * 1_000
            : run.completed_at
      const durationMs =
        message.durationMs ??
        (completedMs !== undefined && startedMs > 0 && completedMs >= startedMs
          ? completedMs - startedMs
          : undefined)
      return {
        ...message,
        ...(tools.length ? { tools } : {}),
        ...(desktop
          ? {
              runId,
              durationMs: run.status === "success" ? durationMs : undefined,
            }
          : {}),
      }
    }),
    acceptedCommands: acceptedCommands.map((row) =>
      row.prompt_message_id.slice("mcp-mobile-".length),
    ),
    pageBefore: before ?? null,
    before: start || null,
    selection: {
      harness: selection.harness,
      model: selection.model,
      reasoningEffort: selection.reasoningEffort,
    },
    status: runs.some((run) => run.status === "running")
      ? "running"
      : runs.some((run) => run.status === "pending")
        ? "pending"
        : runs.at(-1)?.status === "failure"
          ? "failed"
          : "idle",
  }
}

function liveAssistant(database: Database.Database, runId: string, includeText = true) {
  const store = createAgentActivityStore(database)
  const parts = new Map<string, string>()
  const tools = new Map<string, RemoteTool>()
  let cursor: number | undefined
  do {
    const page = store.query({
      runId,
      kinds: includeText ? ["agent-text", "tool", "command"] : ["tool", "command"],
      afterStorageId: cursor,
      direction: "forward",
      limit: 500,
      corruptionMode: "redacted-placeholder",
    })
    for (const event of page.events) {
      if (
        event.redactionState !== "none" ||
        event.privacyClass === "private" ||
        event.privacyClass === "encrypted"
      )
        continue
      const key = `${event.providerMessageId ?? ""}:${event.providerItemId ?? ""}:${event.contentIndex ?? 0}`
      if (event.kind === "tool" || event.kind === "command") {
        const toolKey = event.providerItemId ?? event.providerToolId ?? key
        const state =
          event.phase === "failed" ? "failed" : event.phase === "completed" ? "done" : "running"
        const command =
          event.kind === "command"
            ? event.payload.command
            : eventString(eventRecord(event.payload.input).command)
        if (command) {
          const item = remoteCommand(command, state)
          const step = event.kind === "command" ? event.payload.step : null
          if (step && !/\[redacted/i.test(step)) item.title = redactMobileText(step, 200)
          tools.set(toolKey, item)
        } else {
          const previous = tools.get(toolKey)
          if (previous) tools.set(toolKey, { ...previous, state })
          else if (event.kind === "tool") {
            const title = workerToolProgress(event.payload.name, event.payload.input)
            if (title) tools.set(toolKey, { title: redactMobileText(title, 200), state })
          }
        }
        continue
      }
      if (event.kind !== "agent-text") continue
      if (event.phase === "delta") parts.set(key, (parts.get(key) ?? "") + event.payload.text)
      else if (event.phase === "started" || event.phase === "completed")
        parts.set(key, event.payload.text)
    }
    cursor = page.nextCursor ?? undefined
  } while (cursor)
  return { text: [...parts.values()].join("\n\n"), tools: [...tools.values()].slice(-20) }
}
