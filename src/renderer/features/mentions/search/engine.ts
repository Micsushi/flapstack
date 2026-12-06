import { mentionRegistry } from "../registry"
import { MentionCache } from "./cache"
import type {
  MentionProvider,
  MentionItem,
  MentionSearchContext,
  MentionSearchResult,
  MentionSearchOptions,
  AggregatedSearchResult,
} from "../types"
import { sortByRelevance } from "../types"

const DEFAULT_OPTIONS: Required<MentionSearchOptions> = {
  debounceMs: 200,
  timeoutMs: 500,
  useCache: true,
  parallel: true,
  providerIds: [],
}

export class MentionSearchEngine {
  private cache: MentionCache
  private pendingSearches = new Map<string, AbortController>()

  constructor(cache?: MentionCache) {
    this.cache = cache ?? new MentionCache()
  }

  async search(
    trigger: string,
    query: string,
    baseContext: Omit<MentionSearchContext, "query" | "signal" | "limit">,
    options: MentionSearchOptions = {},
  ): Promise<AggregatedSearchResult> {
    const startTime = performance.now()
    const opts = { ...DEFAULT_OPTIONS, ...options }

    const searchKey = `${trigger}:${baseContext.projectPath ?? "global"}`
    const existingController = this.pendingSearches.get(searchKey)
    if (existingController) {
      existingController.abort()
    }

    const controller = new AbortController()
    this.pendingSearches.set(searchKey, controller)

    try {
      let providers = mentionRegistry.getByTrigger(trigger)

      if (opts.providerIds && opts.providerIds.length > 0) {
        const providerIdSet = new Set(opts.providerIds)
        providers = providers.filter((p) => providerIdSet.has(p.id))
      }

      providers = providers.filter(
        (p) => p.isAvailable?.({ projectPath: baseContext.projectPath }) ?? true,
      )

      if (providers.length === 0) {
        return this.createEmptyResult(startTime)
      }

      const context: MentionSearchContext = {
        ...baseContext,
        query,
        signal: controller.signal,
        limit: 50,
      }

      const results = opts.parallel
        ? await this.searchParallel(providers, context, opts)
        : await this.searchSequential(providers, context, opts)

      return this.aggregateResults(results, query, startTime)
    } finally {
      this.pendingSearches.delete(searchKey)
    }
  }

  async searchProvider(
    provider: MentionProvider,
    context: MentionSearchContext,
    options: MentionSearchOptions = {},
  ): Promise<MentionSearchResult> {
    const opts = { ...DEFAULT_OPTIONS, ...options }

    if (opts.useCache) {
      const cacheKey = MentionCache.createKey(provider.id, context.query, {
        projectPath: context.projectPath,
      })
      const cached = this.cache.get<MentionSearchResult>(cacheKey)
      if (cached) {
        return cached
      }
    }

    let timeoutId: NodeJS.Timeout | null = null

    try {
      const result = await Promise.race([
        provider.search(context),
        this.createCancellableTimeout(opts.timeoutMs, (id) => {
          timeoutId = id
        }),
      ])

      if (timeoutId !== null) {
        clearTimeout(timeoutId)
      }

      if (opts.useCache && result.items.length > 0) {
        const cacheKey = MentionCache.createKey(provider.id, context.query, {
          projectPath: context.projectPath,
        })
        this.cache.set(cacheKey, result)
      }

      return result
    } catch (error) {
      if (timeoutId !== null) {
        clearTimeout(timeoutId)
      }

      if (error instanceof Error && error.name === "AbortError") {
        return { items: [], hasMore: false }
      }
      console.error(`[SearchEngine] Provider "${provider.id}" error:`, error)
      return {
        items: [],
        hasMore: false,
        warning: `${provider.name} search failed`,
      }
    }
  }

  private async searchParallel(
    providers: MentionProvider[],
    context: MentionSearchContext,
    options: MentionSearchOptions,
  ): Promise<Map<string, MentionSearchResult>> {
    const results = new Map<string, MentionSearchResult>()

    const searchPromises = providers.map(async (provider) => {
      const result = await this.searchProvider(provider, context, options)
      results.set(provider.id, result)
    })

    await Promise.allSettled(searchPromises)
    return results
  }

  private async searchSequential(
    providers: MentionProvider[],
    context: MentionSearchContext,
    options: MentionSearchOptions,
  ): Promise<Map<string, MentionSearchResult>> {
    const results = new Map<string, MentionSearchResult>()

    for (const provider of providers) {
      if (context.signal.aborted) break

      const result = await this.searchProvider(provider, context, options)
      results.set(provider.id, result)
    }

    return results
  }

  private aggregateResults(
    resultsByProvider: Map<string, MentionSearchResult>,
    query: string,
    startTime: number,
  ): AggregatedSearchResult {
    const allItems: MentionItem[] = []
    const warnings: string[] = []
    let hasMore = false

    Array.from(resultsByProvider.values()).forEach((result) => {
      allItems.push(...result.items)
      if (result.hasMore) hasMore = true
      if (result.warning) warnings.push(result.warning)
    })

    const sortedItems = sortByRelevance(allItems, query)

    return {
      byProvider: resultsByProvider,
      items: sortedItems,
      hasMore,
      warnings,
      timing: performance.now() - startTime,
    }
  }

  private createEmptyResult(startTime: number): AggregatedSearchResult {
    return {
      byProvider: new Map(),
      items: [],
      hasMore: false,
      warnings: [],
      timing: performance.now() - startTime,
    }
  }

  private createCancellableTimeout(
    ms: number,
    onTimeoutId: (id: NodeJS.Timeout) => void,
  ): Promise<never> {
    return new Promise((_, reject) => {
      const timeoutId = setTimeout(() => {
        const error = new Error("Search timeout")
        error.name = "TimeoutError"
        reject(error)
      }, ms)
      onTimeoutId(timeoutId)
    })
  }

  cancelAll(): void {
    Array.from(this.pendingSearches.values()).forEach((controller) => {
      controller.abort()
    })
    this.pendingSearches.clear()
  }

  clearCache(): void {
    this.cache.clear()
  }

  invalidateProvider(providerId: string): void {
    this.cache.invalidateProvider(providerId)
  }

  getCacheStats() {
    return this.cache.getStats()
  }
}

export const mentionSearchEngine = new MentionSearchEngine()
