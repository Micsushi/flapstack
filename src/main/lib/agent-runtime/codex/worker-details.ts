import { win32 } from "node:path"
import { commandStep } from "../../../../shared/command-step"
import { eventArray, eventRecord, eventString } from "../event-values"
import { sanitizeRuntimeText } from "../sanitizer"

export const WORKER_ASSIGNMENT_TOOL = "record_worker_assignment"

export function workerLabel(value: string | null | undefined, fallback: string) {
  const label = value?.trim()
  if (!label) return fallback
  if (!/[\\/]/.test(label)) return label
  const name = win32.basename(label).replace(/[_-]+/g, " ").trim()
  return name ? name[0]!.toUpperCase() + name.slice(1) : fallback
}

export function workerTaskKey(name: string) {
  return win32
    .basename(name.trim())
    .toLowerCase()
    .replace(/[\s_-]+/g, "_")
}

export function workerSpawnCall(item: Record<string, unknown>) {
  if (item.type !== "function_call" || item.name !== "spawn_agent") return null
  try {
    const args = eventRecord(JSON.parse(eventString(item.arguments) ?? ""))
    const name = eventString(args.task_name)
    const id = eventString(item.call_id)
    const message = eventString(args.message)
    return id && name
      ? { id, name, assignment: message?.startsWith("gAAAA") ? null : message }
      : null
  } catch {
    return null
  }
}

// Older sessions have no assignment tool. An explicitly named and quoted task is unambiguous.
export function explicitWorkerAssignment(prompt: string) {
  const match =
    /\b(?:spawn_agent|worker)\b[^\r\n]{0,100}?\bnamed\s+([^.!?\r\n]+)[.!?]\s+(?:Give (?:it|the worker) (?:this|the) exact task|Exact task):\s*["“]([^"”]+)["”]/i.exec(
      prompt,
    )
  return match && { key: workerTaskKey(match[1]!), task: match[2]! }
}

export function workerTurnItems(thread: Record<string, unknown>) {
  return eventArray(thread.turns)
    .map(eventRecord)
    .flatMap((turn) => eventArray(turn.items).map(eventRecord))
}

export function isChildThread(thread: Record<string, unknown>, parentId: string, id: string) {
  const source = eventRecord(thread.source)
  const spawn = eventRecord(eventRecord(source.subAgent ?? source.subagent).thread_spawn)
  return thread.id === id && spawn.parent_thread_id === parentId
}

export function workerUserText(item: Record<string, unknown>) {
  if (item.type !== "userMessage") return null
  return (
    eventArray(item.content)
      .map(eventRecord)
      .filter((part) => part.type === "text")
      .map((part) => eventString(part.text))
      .filter(Boolean)
      .join("\n\n") || null
  )
}

export function workerToolProgress(name: string, value: unknown) {
  const input = eventRecord(value)
  const path = eventString(input.file_path ?? input.path)
  const command = eventString(input.command)
  if (command) return workerProgress({ type: "commandExecution", command })
  if (name === "Read" && path) return "Reading " + win32.basename(path)
  if (name === "Grep") return "Searching files"
  if (name === "Glob") return "Listing files"
  return name
}

export function workerProgress(item: Record<string, unknown>) {
  if (item.type === "commandExecution") {
    const command = eventString(item.command)
    const actions = eventArray(item.commandActions).map(eventRecord)
    return command || actions.length
      ? sanitizeRuntimeText(commandStep(command ?? "", true, actions), { maxLength: 120 })
      : null
  }
  if (item.type === "fileChange") return "Editing files"
  if (item.type === "mcpToolCall" || item.type === "dynamicToolCall") return eventString(item.tool)
  if (item.type === "webSearch") return "Searching the web"
  return null
}
