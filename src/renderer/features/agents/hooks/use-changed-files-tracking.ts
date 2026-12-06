import { useSetAtom } from "jotai"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { subChatFilesAtom, subChatToChatMapAtom, type SubChatFileChange } from "../atoms"
import { trpc } from "../../../lib/trpc"
import { runtimePatchStats } from "../utils/runtime-patch-stats"
const REPO_ROOT_PATH = "/workspace"

interface MessagePart {
  type: string
  input?: {
    file_path?: string
    old_string?: string
    new_string?: string
    content?: string
    path?: string | null
    diff?: string | null
    changes?: Array<{ path?: string; diff?: string | null }>
  }
}

interface Message {
  metadata?: { runId?: string }
  role: string
  parts?: MessagePart[]
}

export function useChangedFilesTracking(
  messages: Message[],
  subChatId: string,
  isStreaming: boolean = false,
  chatId?: string,
  projectPath?: string,
) {
  const setSubChatFiles = useSetAtom(subChatFilesAtom)
  const setSubChatToChatMap = useSetAtom(subChatToChatMapAtom)

  const undone = trpc.runs.undoneForSubChat.useQuery(
    { subChatId },
    {
      enabled: messages.some(
        (message) =>
          message.metadata?.runId &&
          message.parts?.some((part) =>
            ["tool-ApplyPatch", "tool-Edit", "tool-Write"].includes(part.type),
          ),
      ),
    },
  )
  const undoneIds = useMemo(() => new Set(undone.data), [undone.data])
  const previousUndone = useRef(undoneIds)

  const getDisplayPath = useCallback(
    (filePath: string): string => {
      if (!filePath) return ""

      if (projectPath && filePath.startsWith(projectPath)) {
        const relative = filePath.slice(projectPath.length)
        return relative.startsWith("/") ? relative.slice(1) : relative
      }

      const prefixes = [`${REPO_ROOT_PATH}/`, "/project/sandbox/", "/project/"]

      for (const prefix of prefixes) {
        if (filePath.startsWith(prefix)) {
          return filePath.slice(prefix.length)
        }
      }

      const worktreeMatch = filePath.match(/\.flapstack\/worktrees\/[^/]+\/[^/]+\/(.+)$/)
      if (worktreeMatch) {
        return worktreeMatch[1]
      }

      if (filePath.startsWith("/")) {
        const parts = filePath.split("/")
        const rootIndicators = ["apps", "packages", "src", "lib", "components"]
        const rootIndex = parts.findIndex((p) => rootIndicators.includes(p))
        if (rootIndex > 0) {
          return parts.slice(rootIndex).join("/")
        }
      }

      return filePath
    },
    [projectPath],
  )

  const calculateDiffStats = useCallback(
    (oldStr: string, newStr: string): { additions: number; deletions: number } => {
      if (oldStr === newStr) return { additions: 0, deletions: 0 }

      const oldLines = oldStr ? oldStr.split("\n").length : 0
      const newLines = newStr ? newStr.split("\n").length : 0

      if (!oldStr) {
        return { additions: newLines, deletions: 0 }
      }

      return {
        additions: newLines,
        deletions: oldLines,
      }
    },
    [],
  )

  const [changedFiles, setChangedFiles] = useState<SubChatFileChange[]>([])
  const wasStreamingRef = useRef(false)
  const isInitializedRef = useRef(false)

  const isSessionFile = useCallback((filePath: string): boolean => {
    if (filePath.includes("claude-sessions")) return true
    if (filePath.includes("Application Support")) return true
    return false
  }, [])

  const calculateChangedFiles = useCallback(
    (inputMessages: Message[] = messages) => {
      const fileStates = new Map<
        string,
        {
          originalContent: string | null
          currentContent: string
          displayPath: string
        }
      >()
      const patchStates = new Map<
        string,
        { additions: number; deletions: number; displayPath: string }
      >()

      for (const msg of inputMessages) {
        if (msg.role !== "assistant" || (msg.metadata?.runId && undoneIds.has(msg.metadata.runId)))
          continue
        for (const part of msg.parts || []) {
          if (part.type === "tool-ApplyPatch") {
            const changes = part.input?.changes?.length
              ? part.input.changes
              : part.input?.path
                ? [{ path: part.input.path, diff: part.input.diff }]
                : []
            for (const change of changes) {
              const filePath = change.path
              if (!filePath || isSessionFile(filePath)) continue
              const stats = runtimePatchStats({
                filePath,
                changeDiff: change.diff,
                aggregateDiff: part.input?.diff,
                changeCount: changes.length,
              })
              const existing = patchStates.get(filePath)
              patchStates.set(filePath, {
                additions: (existing?.additions ?? 0) + stats.additions,
                deletions: (existing?.deletions ?? 0) + stats.deletions,
                displayPath: getDisplayPath(filePath),
              })
            }
            continue
          }
          if (part.type === "tool-Edit" || part.type === "tool-Write") {
            const filePath = part.input?.file_path
            if (!filePath) continue

            if (isSessionFile(filePath)) continue

            const oldString = part.input?.old_string || ""
            const newString = part.input?.new_string || part.input?.content || ""

            const existing = fileStates.get(filePath)
            if (existing) {
              existing.currentContent = newString
            } else {
              fileStates.set(filePath, {
                originalContent: part.type === "tool-Write" ? null : oldString,
                currentContent: newString,
                displayPath: getDisplayPath(filePath),
              })
            }
          }
        }
      }

      const result: SubChatFileChange[] = []
      for (const [filePath, state] of fileStates) {
        const originalContent = state.originalContent || ""

        if (originalContent === state.currentContent) {
          continue
        }

        const stats = calculateDiffStats(originalContent, state.currentContent)
        result.push({
          filePath,
          displayPath: state.displayPath,
          additions: stats.additions,
          deletions: stats.deletions,
        })
      }
      for (const [filePath, state] of patchStates) {
        const existing = result.find((file) => file.filePath === filePath)
        if (existing) {
          existing.additions += state.additions
          existing.deletions += state.deletions
        } else {
          result.push({ filePath, ...state })
        }
      }

      return result
    },
    [messages, getDisplayPath, calculateDiffStats, isSessionFile, undoneIds],
  )

  const recomputeChangedFiles = useCallback(
    (overrideMessages?: Message[]) => {
      const newChangedFiles = calculateChangedFiles(overrideMessages ?? messages)
      setChangedFiles(newChangedFiles)
      isInitializedRef.current = true
    },
    [calculateChangedFiles, messages],
  )

  useEffect(() => {
    if ((!isStreaming && wasStreamingRef.current) || previousUndone.current !== undoneIds) {
      const newChangedFiles = calculateChangedFiles()
      setChangedFiles(newChangedFiles)
      isInitializedRef.current = true
    } else if (!isInitializedRef.current && !isStreaming && messages.length > 0) {
      const newChangedFiles = calculateChangedFiles()
      setChangedFiles(newChangedFiles)
      isInitializedRef.current = true
    }

    previousUndone.current = undoneIds
    wasStreamingRef.current = isStreaming
  }, [isStreaming, calculateChangedFiles, messages.length, undoneIds])

  useEffect(() => {
    setSubChatFiles((prev) => {
      const next = new Map(prev)
      next.set(subChatId, changedFiles)
      return next
    })
  }, [subChatId, changedFiles, setSubChatFiles])

  useEffect(() => {
    if (chatId) {
      setSubChatToChatMap((prev) => {
        const next = new Map(prev)
        next.set(subChatId, chatId)
        return next
      })
    }
  }, [subChatId, chatId, setSubChatToChatMap])

  return { changedFiles, recomputeChangedFiles }
}
