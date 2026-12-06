import { app } from "electron"
import { join } from "path"
import { appendFile, mkdir, stat, readdir, unlink } from "fs/promises"

function isEnabled(): boolean {
  try {
    return process.env.CLAUDE_RAW_LOG === "1" || !app.isPackaged
  } catch {
    return process.env.CLAUDE_RAW_LOG === "1"
  }
}
const MAX_LOG_SIZE = 10 * 1024 * 1024
const LOG_RETENTION_DAYS = 7

let logsDir: string | null = null
let currentLogFile: string | null = null
let currentSessionId: string | null = null

async function ensureLogsDir(): Promise<string> {
  if (!logsDir) {
    logsDir = join(app.getPath("userData"), "logs", "claude")
    await mkdir(logsDir, { recursive: true })
  }
  return logsDir
}

async function shouldRotateLog(file: string): Promise<boolean> {
  try {
    const stats = await stat(file)
    return stats.size > MAX_LOG_SIZE
  } catch {
    return false
  }
}

export async function cleanupOldLogs(): Promise<void> {
  if (!isEnabled()) return

  try {
    const dir = await ensureLogsDir()
    const files = await readdir(dir)

    const now = Date.now()
    const maxAge = LOG_RETENTION_DAYS * 24 * 60 * 60 * 1000

    for (const file of files) {
      if (!file.endsWith(".jsonl")) continue

      const filePath = join(dir, file)
      try {
        const stats = await stat(filePath)
        const age = now - stats.mtime.getTime()

        if (age > maxAge) {
          await unlink(filePath)
          console.log(`[raw-logger] Cleaned up old log: ${file}`)
        }
      } catch (err) {
        console.warn(`[raw-logger] Failed to check file ${file}:`, err)
      }
    }
  } catch (err) {
    console.error("[raw-logger] Failed to cleanup old logs:", err)
  }
}

export async function logRawClaudeMessage(sessionId: string, msg: unknown): Promise<void> {
  if (!isEnabled()) return

  try {
    const dir = await ensureLogsDir()

    const needsNewFile =
      sessionId !== currentSessionId || (currentLogFile && (await shouldRotateLog(currentLogFile)))

    if (needsNewFile) {
      currentSessionId = sessionId
      const timestamp = new Date().toISOString().replace(/[:.]/g, "-")
      const suffix = currentLogFile ? `-${Date.now()}` : ""
      currentLogFile = join(dir, `${sessionId}_${timestamp}${suffix}.jsonl`)

      if (sessionId !== currentSessionId) {
        cleanupOldLogs().catch((err) =>
          console.error("[raw-logger] Background cleanup failed:", err),
        )
      }
    }

    const entry = {
      timestamp: new Date().toISOString(),
      data: msg,
    }

    await appendFile(currentLogFile!, JSON.stringify(entry) + "\n")
  } catch (err) {
    console.error("[raw-logger] Failed to log:", err)
  }
}

export function getLogsDirectory(): string {
  return join(app.getPath("userData"), "logs", "claude")
}
