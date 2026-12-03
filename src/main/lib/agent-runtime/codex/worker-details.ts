import { win32 } from "node:path"
import { eventArray, eventRecord, eventString } from "../event-values"
import { sanitizeRuntimeText } from "../sanitizer"

export function workerLabel(value: string | null | undefined, fallback: string) {
  const label = value?.trim()
  if (!label) return fallback
  if (!/[\\/]/.test(label)) return label
  const name = win32.basename(label).replace(/[_-]+/g, " ").trim()
  return name ? name[0]!.toUpperCase() + name.slice(1) : fallback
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
    for (const raw of eventArray(item.commandActions)) {
      const action = eventRecord(raw)
      const path = eventString(action.path)
      if (action.type === "read" && path) return "Reading " + win32.basename(path)
      if (action.type === "search") return "Searching " + (eventString(action.query) ?? "files")
      if (action.type === "listFiles") return "Listing files"
    }
    const command = eventString(item.command)
    if (!command) return null
    const step = command.replace(/^"[^"]*(?:pwsh|powershell)(?:\.exe)?"\s+-Command\s+["']?/i, "")
    const file = /^Get-Content\s+(?:-(?:Literal)?Path\s+)?["']?([^\s"';|&]+)/i.exec(step)?.[1]
    if (file) return "Reading " + win32.basename(file)
    return "Running " + sanitizeRuntimeText(step, { maxLength: 96, mode: "diagnostic" })
  }
  if (item.type === "fileChange") return "Editing files"
  if (item.type === "mcpToolCall" || item.type === "dynamicToolCall") return eventString(item.tool)
  if (item.type === "webSearch") return "Searching the web"
  return null
}
