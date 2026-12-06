import { useState, useEffect, useRef, useCallback, useMemo } from "react"
import { mentionSearchEngine } from "../search"
import type { MentionItem, AggregatedSearchResult } from "../types"

const DEFAULT_DEBOUNCE_MS = 200

export interface UseMentionSearchOptions {
  /**
   * Trigger character to search for
   * @default '@'
   */
  trigger?: string

  projectPath?: string

  sessionId?: string

  /**
   * Debounce delay in milliseconds
   * @default 200
   */
  debounceMs?: number

  /**
   * Whether search is enabled
   * @default true
   */
  enabled?: boolean

  providerIds?: string[]

  changedFiles?: Array<{
    path: string
    filePath?: string
    additions: number
    deletions: number
  }>

  mcpTools?: string[]

  mcpServers?: Array<{
    name: string
    status: "connected" | "connecting" | "disconnected" | "failed"
  }>
}

export interface UseMentionSearchResult {
  items: MentionItem[]

  error: string | null

  hasMore: boolean

  warnings: string[]

  result: AggregatedSearchResult | null

  clear: () => void
}

/**
 * Hook for searching mentions with stale-while-revalidate pattern
 *
 * @example
 * ```tsx
 * const { items } = useMentionSearch(query, {
 *   projectPath: '/path/to/project',
 *   trigger: '@',
 * })
 *
 * // Items always available (stale data shown during fetch)
 * return (
 *   <div>
 *     {items.map(item => <Item key={item.id} {...item} />)}
 *   </div>
 * )
 * ```
 */
export function useMentionSearch(
  query: string,
  options: UseMentionSearchOptions = {},
): UseMentionSearchResult {
  const {
    trigger = "@",
    projectPath,
    sessionId,
    debounceMs = DEFAULT_DEBOUNCE_MS,
    enabled = true,
    providerIds,
    changedFiles,
    mcpTools,
    mcpServers,
  } = options

  const [result, setResult] = useState<AggregatedSearchResult | null>(null)

  const [previousResult, setPreviousResult] = useState<AggregatedSearchResult | null>(null)

  const [error, setError] = useState<string | null>(null)

  const debounceRef = useRef<NodeJS.Timeout | null>(null)
  const abortRef = useRef<AbortController | null>(null)
  const mountedRef = useRef(true)
  const resultRef = useRef<AggregatedSearchResult | null>(null)

  resultRef.current = result

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const clear = useCallback(() => {
    setResult(null)
    setPreviousResult(null)
    setError(null)

    if (debounceRef.current) {
      clearTimeout(debounceRef.current)
      debounceRef.current = null
    }
    if (abortRef.current) {
      abortRef.current.abort()
      abortRef.current = null
    }
  }, [])

  const normalizedChangedFiles = useMemo(() => {
    if (!changedFiles) return undefined
    return changedFiles
      .filter((f) => f.filePath || f.path)
      .map((f) => ({
        path: f.filePath || f.path,
        additions: f.additions,
        deletions: f.deletions,
      }))
  }, [changedFiles])

  useEffect(() => {
    if (debounceRef.current) {
      clearTimeout(debounceRef.current)
      debounceRef.current = null
    }

    if (abortRef.current) {
      abortRef.current.abort()
      abortRef.current = null
    }

    if (!enabled) {
      clear()
      return
    }

    if (resultRef.current) {
      setPreviousResult(resultRef.current)
    }

    debounceRef.current = setTimeout(() => {
      debounceRef.current = null
      const controller = new AbortController()
      abortRef.current = controller

      mentionSearchEngine
        .search(
          trigger,
          query,
          {
            projectPath,
            sessionId,
            changedFiles: normalizedChangedFiles,
            ...(mcpTools && { mcpTools }),
            ...(mcpServers && { mcpServers }),
          } as any,
          {
            providerIds,
          },
        )

        .then((searchResult) => {
          if (controller.signal.aborted || !mountedRef.current) return

          setResult(searchResult)
          setError(null)

          if (searchResult.items.length === 0 && searchResult.warnings.length > 0) {
            setError(searchResult.warnings[0] || null)
          }
        })
        .catch((error: unknown) => {
          if (controller.signal.aborted || !mountedRef.current) return
          if (error instanceof Error && error.name === "AbortError") return

          setError("Search failed")
        })
    }, debounceMs)

    return () => {
      if (debounceRef.current) {
        clearTimeout(debounceRef.current)
        debounceRef.current = null
      }
      if (abortRef.current) {
        abortRef.current.abort()
        abortRef.current = null
      }
    }
  }, [
    query,
    trigger,
    projectPath,
    sessionId,
    debounceMs,
    enabled,
    providerIds,
    normalizedChangedFiles,
    mcpTools,
    mcpServers,
    clear,
  ])

  const items = useMemo(() => {
    return result?.items ?? previousResult?.items ?? []
  }, [result, previousResult])

  return {
    items,
    error,
    hasMore: result?.hasMore ?? previousResult?.hasMore ?? false,
    warnings: result?.warnings ?? [],
    result,
    clear,
  }
}

export default useMentionSearch
