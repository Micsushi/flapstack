import { createHash } from "crypto"

interface CacheEntry<T> {
  data: T
  hash: string
  timestamp: number
  accessCount: number
  sizeBytes: number
}

interface CacheConfig {
  maxAge: number
  maxEntries: number
  maxSizeBytes?: number
}

class LRUCache<T> {
  private cache: Map<string, CacheEntry<T>> = new Map()
  private config: CacheConfig
  private currentSizeBytes = 0

  constructor(config: CacheConfig) {
    this.config = config
  }

  get(key: string): T | null {
    const entry = this.cache.get(key)
    if (!entry) return null

    if (Date.now() - entry.timestamp > this.config.maxAge) {
      this.delete(key)
      return null
    }

    entry.accessCount++
    return entry.data
  }

  getIfHashMatches(key: string, hash: string): T | null {
    const entry = this.cache.get(key)
    if (!entry) return null

    if (Date.now() - entry.timestamp > this.config.maxAge) {
      this.delete(key)
      return null
    }

    if (entry.hash !== hash) {
      return null
    }

    entry.accessCount++
    return entry.data
  }

  set(key: string, data: T, hash: string, sizeBytes = 0): void {
    this.evictIfNeeded(sizeBytes)

    if (this.cache.has(key)) {
      this.delete(key)
    }

    const entry: CacheEntry<T> = {
      data,
      hash,
      timestamp: Date.now(),
      accessCount: 1,
      sizeBytes,
    }

    this.cache.set(key, entry)
    this.currentSizeBytes += sizeBytes
  }

  delete(key: string): boolean {
    const entry = this.cache.get(key)
    if (entry) {
      this.currentSizeBytes -= entry.sizeBytes
      return this.cache.delete(key)
    }
    return false
  }

  invalidateByPrefix(prefix: string): number {
    let count = 0
    const keys = Array.from(this.cache.keys())
    for (const key of keys) {
      if (key.startsWith(prefix)) {
        this.delete(key)
        count++
      }
    }
    return count
  }

  clear(): void {
    this.cache.clear()
    this.currentSizeBytes = 0
  }

  getStats(): {
    entries: number
    sizeBytes: number
    maxEntries: number
    maxSizeBytes: number | undefined
  } {
    return {
      entries: this.cache.size,
      sizeBytes: this.currentSizeBytes,
      maxEntries: this.config.maxEntries,
      maxSizeBytes: this.config.maxSizeBytes,
    }
  }

  private evictIfNeeded(incomingSizeBytes: number): void {
    while (this.cache.size >= this.config.maxEntries) {
      this.evictLRU()
    }

    if (this.config.maxSizeBytes) {
      while (
        this.currentSizeBytes + incomingSizeBytes > this.config.maxSizeBytes &&
        this.cache.size > 0
      ) {
        this.evictLRU()
      }
    }
  }

  private evictLRU(): void {
    let lruKey: string | null = null
    let lruAccessCount = Number.POSITIVE_INFINITY
    let lruTimestamp = Number.POSITIVE_INFINITY

    const entries = Array.from(this.cache.entries())
    for (const [key, entry] of entries) {
      if (
        entry.accessCount < lruAccessCount ||
        (entry.accessCount === lruAccessCount && entry.timestamp < lruTimestamp)
      ) {
        lruKey = key
        lruAccessCount = entry.accessCount
        lruTimestamp = entry.timestamp
      }
    }

    if (lruKey) {
      this.delete(lruKey)
    }
  }
}

export function computeContentHash(content: string): string {
  return createHash("sha256").update(content).digest("hex").slice(0, 16)
}

export function estimateSizeBytes(value: unknown): number {
  if (typeof value === "string") {
    return value.length * 2
  }
  if (typeof value === "number") {
    return 8
  }
  if (typeof value === "boolean") {
    return 4
  }
  if (value === null || value === undefined) {
    return 0
  }
  if (Array.isArray(value)) {
    return value.reduce((sum, item) => sum + estimateSizeBytes(item), 64)
  }
  if (typeof value === "object") {
    return Object.entries(value).reduce(
      (sum, [key, val]) => sum + key.length * 2 + estimateSizeBytes(val),
      64,
    )
  }
  return 0
}

const CACHE_CONFIGS = {
  status: {
    maxAge: 5000,
    maxEntries: 20,
  },
  parsedDiff: {
    maxAge: 60000,
    maxEntries: 100,
    maxSizeBytes: 50 * 1024 * 1024,
  },
  fileContents: {
    maxAge: 300000,
    maxEntries: 500,
    maxSizeBytes: 100 * 1024 * 1024,
  },
} as const

class GitCache {
  private statusCache: LRUCache<unknown>
  private parsedDiffCache: LRUCache<unknown>
  private fileContentsCache: LRUCache<string>

  constructor() {
    this.statusCache = new LRUCache(CACHE_CONFIGS.status)
    this.parsedDiffCache = new LRUCache(CACHE_CONFIGS.parsedDiff)
    this.fileContentsCache = new LRUCache(CACHE_CONFIGS.fileContents)
  }

  getStatus<T>(worktreePath: string): T | null {
    return this.statusCache.get(worktreePath) as T | null
  }

  setStatus<T>(worktreePath: string, status: T): void {
    const hash = computeContentHash(JSON.stringify(status))
    this.statusCache.set(worktreePath, status, hash)
  }

  invalidateStatus(worktreePath: string): void {
    this.statusCache.delete(worktreePath)
  }

  getParsedDiff<T>(worktreePath: string, diffHash: string): T | null {
    const key = `${worktreePath}:${diffHash}`
    return this.parsedDiffCache.getIfHashMatches(key, diffHash) as T | null
  }

  setParsedDiff<T>(worktreePath: string, diffHash: string, parsed: T): void {
    const key = `${worktreePath}:${diffHash}`
    const sizeBytes = estimateSizeBytes(parsed)
    this.parsedDiffCache.set(key, parsed, diffHash, sizeBytes)
  }

  invalidateParsedDiff(worktreePath: string): number {
    return this.parsedDiffCache.invalidateByPrefix(worktreePath)
  }

  getFileContent(worktreePath: string, filePath: string): string | null {
    const key = `${worktreePath}:${filePath}`
    return this.fileContentsCache.get(key)
  }

  getFileContentIfHashMatches(
    worktreePath: string,
    filePath: string,
    contentHash: string,
  ): string | null {
    const key = `${worktreePath}:${filePath}`
    return this.fileContentsCache.getIfHashMatches(key, contentHash)
  }

  setFileContent(worktreePath: string, filePath: string, content: string): void {
    const key = `${worktreePath}:${filePath}`
    const hash = computeContentHash(content)
    this.fileContentsCache.set(key, content, hash, content.length * 2)
  }

  invalidateFileContent(worktreePath: string, filePath: string): void {
    const key = `${worktreePath}:${filePath}`
    this.fileContentsCache.delete(key)
  }

  invalidateAllFileContents(worktreePath: string): number {
    return this.fileContentsCache.invalidateByPrefix(worktreePath)
  }

  invalidateWorktree(worktreePath: string): void {
    this.statusCache.delete(worktreePath)
    this.parsedDiffCache.invalidateByPrefix(worktreePath)
    this.fileContentsCache.invalidateByPrefix(worktreePath)
  }

  getStats(): {
    status: ReturnType<LRUCache<unknown>["getStats"]>
    parsedDiff: ReturnType<LRUCache<unknown>["getStats"]>
    fileContents: ReturnType<LRUCache<string>["getStats"]>
  } {
    return {
      status: this.statusCache.getStats(),
      parsedDiff: this.parsedDiffCache.getStats(),
      fileContents: this.fileContentsCache.getStats(),
    }
  }

  clearAll(): void {
    this.statusCache.clear()
    this.parsedDiffCache.clear()
    this.fileContentsCache.clear()
  }
}

export const gitCache = new GitCache()
