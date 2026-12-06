import { useEffect, useRef } from "react"
import { useQueryClient, type QueryClient } from "@tanstack/react-query"

function invalidateWorktreeQueries(queryClient: QueryClient, includeDiff: boolean) {
  const keys = [
    ["changes", "getStatus"],
    ["chats", "resolveWorktreeStatus"],
  ]
  if (includeDiff) keys.push(["changes", "getParsedDiff"], ["chats", "getParsedDiff"])
  void Promise.all(keys.map((key) => queryClient.invalidateQueries({ queryKey: [key] }))).catch(
    () => console.warn("[Worktree changes] Could not refresh Git status or diff"),
  )
}

export function useFileChangeListener(
  worktreePath: string | null | undefined,
  options?: {
    onChange?: (data: { filePath: string; type: string; subChatId: string }) => void
  },
) {
  const queryClient = useQueryClient()
  const onChangeRef = useRef(options?.onChange)

  useEffect(() => {
    onChangeRef.current = options?.onChange
  }, [options?.onChange])

  useEffect(() => {
    if (!worktreePath) return

    const cleanup = window.desktopApi?.onFileChanged((data) => {
      if (data.filePath.startsWith(worktreePath)) {
        invalidateWorktreeQueries(queryClient, true)
        onChangeRef.current?.(data)
      }
    })

    return () => {
      cleanup?.()
    }
  }, [worktreePath, queryClient])
}

export function useGitWatcher(
  worktreePath: string | null | undefined,
  options?: {
    onChange?: (data: {
      worktreePath: string
      changes: Array<{ path: string; type: "add" | "change" | "unlink" }>
    }) => void
    debounceMs?: number
  },
) {
  const queryClient = useQueryClient()
  const onChangeRef = useRef(options?.onChange)
  const debounceMsRef = useRef(options?.debounceMs ?? 0)
  const debounceTimerRef = useRef<NodeJS.Timeout | null>(null)
  const pendingEventRef = useRef<{
    worktreePath: string
    changes: Array<{ path: string; type: "add" | "change" | "unlink" }>
  } | null>(null)

  useEffect(() => {
    onChangeRef.current = options?.onChange
    debounceMsRef.current = options?.debounceMs ?? 0
  }, [options?.onChange, options?.debounceMs])

  useEffect(() => {
    const api = window.desktopApi
    if (!worktreePath || !api) return
    let active = true
    const leaseId = crypto.randomUUID()
    void api
      .subscribeToGitWatcher(worktreePath, leaseId)
      .then((result) => {
        if (active && result.status === "blocked") {
          console.warn(`[useGitWatcher] ${result.reason}`)
        }
      })
      .catch(() => {
        if (active) console.warn("[useGitWatcher] Failed to subscribe")
      })

    const cleanup = api.onGitStatusChanged((data) => {
      if (active && data.worktreePath === worktreePath) {
        const hasModifiedFiles = data.changes.some(
          (change) => change.type === "change" || change.type === "add",
        )
        invalidateWorktreeQueries(queryClient, hasModifiedFiles)

        const onChange = onChangeRef.current
        if (onChange) {
          const debounceMs = debounceMsRef.current
          if (debounceMs > 0) {
            pendingEventRef.current = data
            if (debounceTimerRef.current) {
              clearTimeout(debounceTimerRef.current)
            }
            debounceTimerRef.current = setTimeout(() => {
              debounceTimerRef.current = null
              const pending = pendingEventRef.current
              pendingEventRef.current = null
              if (pending) onChangeRef.current?.(pending)
            }, debounceMs)
          } else {
            onChange(data)
          }
        }
      }
    })

    return () => {
      active = false
      cleanup()
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current)
        debounceTimerRef.current = null
      }
      pendingEventRef.current = null

      void api.unsubscribeFromGitWatcher(worktreePath, leaseId).catch(() => {
        console.warn("[useGitWatcher] Failed to unsubscribe")
      })
    }
  }, [worktreePath, queryClient])
}
