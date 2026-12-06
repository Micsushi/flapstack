import { getToolOutcome } from "../../../../shared/local-tool-outcome"
import { runtimePatchStats } from "./runtime-patch-stats"

export interface GitCommitInfo {
  type: "commit"
  message: string
  hash?: string
  pushed?: boolean
}

export interface GitPrInfo {
  type: "pr"
  title: string
  url: string
  number?: number
}

export type GitActivity = GitCommitInfo | GitPrInfo

export interface ChangedFileInfo {
  filePath: string
  displayPath: string
  additions: number
  deletions: number
}

function extractCommitInfo(command: string, stdout: string): GitCommitInfo | null {
  if (!/git\s+commit/.test(command)) return null

  const stdoutMatch = stdout.match(/\[[\w/.:-]+\s+([\da-f]+)\]\s+(.+)/)
  if (!stdoutMatch) return null

  const hash = stdoutMatch[1]
  let message = stdoutMatch[2]!.trim()

  const heredocMatch = command.match(/<<'?EOF'?\s*\n([\s\S]*?)\n\s*EOF/)
  if (heredocMatch) {
    const heredocFirstLine = heredocMatch[1]!.split("\n")[0]!.trim()
    if (heredocFirstLine) {
      message = heredocFirstLine
    }
  }

  if (!heredocMatch) {
    const mFlagMatch = command.match(/-m\s+["']([^"']+)["']/)
    if (mFlagMatch) {
      message = mFlagMatch[1]!.trim()
    }
  }

  return { type: "commit", message, hash }
}

function extractPrInfo(command: string, stdout: string): GitPrInfo | null {
  if (!/gh\s+pr\s+create/.test(command)) return null

  const urlMatch = stdout.match(/(https:\/\/github\.com\/[^\s]+\/pull\/\d+)/)
  if (!urlMatch) return null

  const url = urlMatch[1]!
  const numberMatch = url.match(/\/pull\/(\d+)/)
  const number = numberMatch ? parseInt(numberMatch[1]!, 10) : undefined

  const titleMatch = command.match(/--title\s+["']([^"']+)["']/)
  const title = titleMatch?.[1] || `PR #${number || ""}`

  return { type: "pr", title, url, number }
}

export function extractGitActivity(parts: any[]): GitActivity | null {
  let lastCommit: GitCommitInfo | null = null
  let lastPr: GitPrInfo | null = null
  let lastPushHash: string | null = null
  let hadRebase = false

  for (const part of parts) {
    if (part.type !== "tool-Bash") continue
    if (!part.output) continue

    const command: string = part.input?.command || ""
    const stdout: string = part.output?.stdout || part.output?.output || ""
    const stderr: string = part.output?.stderr || ""

    const commit = extractCommitInfo(command, stdout)
    if (commit) lastCommit = commit

    const pr = extractPrInfo(command, stdout)
    if (pr) lastPr = pr

    if (/git\s+pull\s+--rebase/.test(command)) {
      hadRebase = true
    }

    if (/git\s+push/.test(command) && !stderr.includes("error")) {
      const pushOutput = stdout + "\n" + stderr
      const pushMatch = pushOutput.match(/[\da-f]+\.\.([\da-f]+)\s+\S+\s*->\s*\S+/)
      if (pushMatch) {
        lastPushHash = pushMatch[1]!
      } else {
        lastPushHash = ""
      }
    }
  }

  if (lastCommit && lastPushHash !== null) {
    if (hadRebase && lastPushHash) {
      lastCommit.hash = lastPushHash
      lastCommit.pushed = true
    } else if (hadRebase && !lastPushHash) {
      lastCommit.pushed = false
    } else {
      lastCommit.pushed = true
    }
  }

  return lastPr || lastCommit
}

function countLines(text: string): number {
  if (!text) return 0
  return text.split("\n").length
}

function toRelativePath(filePath: string, projectPath?: string): string {
  if (projectPath && filePath.startsWith(projectPath)) {
    const relative = filePath.slice(projectPath.length)
    return relative.startsWith("/") ? relative.slice(1) : relative
  }
  const worktreeMatch = filePath.match(/\.flapstack\/worktrees\/[^/]+\/[^/]+\/(.+)$/)
  if (worktreeMatch) {
    return worktreeMatch[1]!
  }
  return filePath.split("/").pop() || filePath
}

export function fileChangeOutcome(part: any) {
  const result = part.output ?? part.result
  if (
    (part.type === "tool-Write" || part.type === "tool-Edit") &&
    part.state === "output-error" &&
    (part.errorText === "Error: User denied the tool request." ||
      part.errorText === "User denied the tool request.")
  )
    return "denied"
  if (["declined", "denied", "rejected"].includes(result?.state)) return "denied"
  if (result?.state === "cancelled") return "interrupted"
  if (result?.state === "failed" || result?.success === false) return "failed"
  return getToolOutcome(part).state
}

export function extractChangedFiles(
  parts: any[],
  projectPath?: string,
  runId?: string,
): ChangedFileInfo[] {
  if (runId) return []
  const fileMap = new Map<string, ChangedFileInfo>()

  for (const part of parts) {
    if (fileChangeOutcome(part) !== "completed") continue
    if (part.type === "tool-ApplyPatch") {
      const changes = part.input?.changes?.length
        ? part.input.changes
        : part.input?.path
          ? [{ path: part.input.path, diff: part.input.diff }]
          : []
      for (const change of changes) {
        const filePath = change.path || ""
        if (!filePath) continue
        if (filePath.includes("claude-sessions") || filePath.includes("Application Support")) {
          continue
        }
        const stats = runtimePatchStats({
          filePath,
          changeDiff: change.diff,
          aggregateDiff: part.input?.diff,
          changeCount: changes.length,
        })
        const existing = fileMap.get(filePath)
        if (existing) {
          existing.additions += stats.additions
          existing.deletions += stats.deletions
        } else {
          fileMap.set(filePath, {
            filePath,
            displayPath: toRelativePath(filePath, projectPath),
            ...stats,
          })
        }
      }
      continue
    }
    if (part.type !== "tool-Edit" && part.type !== "tool-Write") continue
    const filePath: string = part.input?.file_path || ""
    if (!filePath) continue

    if (filePath.includes("claude-sessions") || filePath.includes("Application Support")) continue

    const displayPath = toRelativePath(filePath, projectPath)

    const existing = fileMap.get(filePath)

    if (part.type === "tool-Edit") {
      const oldLines = countLines(part.input?.old_string || "")
      const newLines = countLines(part.input?.new_string || "")
      if (existing) {
        existing.additions += newLines
        existing.deletions += oldLines
      } else {
        fileMap.set(filePath, { filePath, displayPath, additions: newLines, deletions: oldLines })
      }
    } else {
      const lines = countLines(part.input?.content || "")
      if (existing) {
        existing.additions += lines
      } else {
        fileMap.set(filePath, { filePath, displayPath, additions: lines, deletions: 0 })
      }
    }
  }

  return Array.from(fileMap.values())
}
