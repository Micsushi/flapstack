import type { MentionItem } from "./core"

export interface MentionSearchContext {
  query: string

  projectPath?: string

  repository?: string

  sessionId?: string

  subChatId?: string

  parentItem?: MentionItem

  signal: AbortSignal

  limit: number

  offset?: number

  changedFiles?: Array<{
    path: string
    additions: number
    deletions: number
  }>
}

export interface MentionSearchResult<TData = unknown> {
  items: MentionItem<TData>[]

  hasMore: boolean

  totalCount?: number

  warning?: string

  timing?: number
}

export interface AggregatedSearchResult {
  byProvider: Map<string, MentionSearchResult>

  items: MentionItem[]

  hasMore: boolean

  warnings: string[]

  timing: number
}

export interface MentionSearchOptions {
  /**
   * Debounce delay in milliseconds
   * @default 100
   */
  debounceMs?: number

  /**
   * Timeout for individual provider searches
   * @default 500
   */
  timeoutMs?: number

  /**
   * Whether to use cached results
   * @default true
   */
  useCache?: boolean

  /**
   * Whether to search providers in parallel
   * @default true
   */
  parallel?: boolean

  providerIds?: string[]
}

export interface RelevanceScore {
  exactMatch: number

  prefixMatch: number

  containsMatch: number

  pathMatch: number

  keywordsMatch: number

  recency: number

  priority: number

  total: number
}

export function calculateRelevance(item: MentionItem, query: string): RelevanceScore {
  const normalizedQuery = query.toLowerCase().trim()
  const normalizedLabel = item.label.toLowerCase()
  const normalizedDescription = item.description?.toLowerCase() ?? ""

  const queryWords = normalizedQuery.split(/\s+/).filter(Boolean)
  const firstWord = queryWords[0] ?? ""

  let exactMatch = 0
  let prefixMatch = 0
  let containsMatch = 0
  let pathMatch = 0
  let keywordsMatch = 0

  if (queryWords.length === 0 || !normalizedQuery) {
    return {
      exactMatch: 0,
      prefixMatch: 0,
      containsMatch: 0,
      pathMatch: 0,
      keywordsMatch: 0,
      recency: 0,
      priority: Math.min(Math.max(item.priority ?? 0, -100), 100),
      total: Math.min(Math.max(item.priority ?? 0, -100), 100),
    }
  }

  if (queryWords.length === 1) {
    if (normalizedLabel === normalizedQuery) {
      exactMatch = 100
    } else if (firstWord && normalizedLabel.startsWith(firstWord)) {
      prefixMatch = 80
    } else if (normalizedLabel.includes(normalizedQuery)) {
      containsMatch = 50
    }

    if (normalizedDescription.includes(normalizedQuery)) {
      pathMatch = 30
    }
  } else {
    const allWordsMatch = queryWords.every(
      (word) => normalizedLabel.includes(word) || normalizedDescription.includes(word),
    )

    if (allWordsMatch) {
      if (firstWord && normalizedLabel.startsWith(firstWord)) {
        prefixMatch = 60
      }
      containsMatch = 40
    }
  }

  if (item.keywords && item.keywords.length > 0 && queryWords.length > 0) {
    const normalizedKeywords = item.keywords.map((k) => k.toLowerCase())
    const matchedKeywords = queryWords.filter((word) =>
      normalizedKeywords.some((kw) => kw.includes(word)),
    )
    keywordsMatch = Math.min(matchedKeywords.length * 20, 60)
  }

  const priority = Math.min(Math.max(item.priority ?? 0, -100), 100)

  const total = exactMatch + prefixMatch + containsMatch + pathMatch + keywordsMatch + priority

  return {
    exactMatch,
    prefixMatch,
    containsMatch,
    pathMatch,
    keywordsMatch,
    recency: 0,
    priority,
    total,
  }
}

export function sortByRelevance<T extends MentionItem>(items: T[], query: string): T[] {
  if (!query.trim()) {
    return [...items].sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0))
  }

  return [...items]
    .map((item) => ({
      item,
      score: calculateRelevance(item, query),
    }))
    .sort((a, b) => {
      if (b.score.total !== a.score.total) {
        return b.score.total - a.score.total
      }
      return a.item.label.length - b.item.label.length
    })
    .map(({ item }) => item)
}
