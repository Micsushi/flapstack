interface CacheEntry<T> {
  value: T
  expires: number
  hitCount: number
}

export interface MentionCacheOptions {
  /**
   * Maximum number of entries in the cache
   * @default 500
   */
  maxSize?: number

  /**
   * Default TTL in milliseconds
   * @default 30000 (30 seconds)
   */
  defaultTtl?: number
}

export class MentionCache {
  private cache = new Map<string, CacheEntry<unknown>>()
  private maxSize: number
  private defaultTtl: number
  private hits = 0
  private misses = 0

  constructor(options: MentionCacheOptions = {}) {
    this.maxSize = options.maxSize ?? 500
    this.defaultTtl = options.defaultTtl ?? 30000
  }

  get<T>(key: string): T | null {
    const entry = this.cache.get(key)

    if (!entry) {
      this.misses++
      return null
    }

    if (Date.now() > entry.expires) {
      this.cache.delete(key)
      this.misses++
      return null
    }

    entry.hitCount++
    this.cache.delete(key)
    this.cache.set(key, entry)

    this.hits++
    return entry.value as T
  }

  set<T>(key: string, value: T, ttl?: number): void {
    if (this.cache.size >= this.maxSize) {
      const firstKey = this.cache.keys().next().value
      if (firstKey) {
        this.cache.delete(firstKey)
      }
    }

    this.cache.set(key, {
      value,
      expires: Date.now() + (ttl ?? this.defaultTtl),
      hitCount: 0,
    })
  }

  invalidate(pattern: string): number {
    const escapedPattern = pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")
    const regex = new RegExp("^" + escapedPattern + "$")
    let count = 0

    Array.from(this.cache.keys()).forEach((key) => {
      if (regex.test(key)) {
        this.cache.delete(key)
        count++
      }
    })

    return count
  }

  invalidateProvider(providerId: string): number {
    return this.invalidate(`${providerId}:*`)
  }

  clear(): void {
    this.cache.clear()
    this.hits = 0
    this.misses = 0
  }

  getStats(): {
    size: number
    maxSize: number
    hits: number
    misses: number
    hitRate: number
  } {
    const total = this.hits + this.misses
    return {
      size: this.cache.size,
      maxSize: this.maxSize,
      hits: this.hits,
      misses: this.misses,
      hitRate: total > 0 ? this.hits / total : 0,
    }
  }

  static createKey(providerId: string, query: string, context?: { projectPath?: string }): string {
    const parts = [providerId, query]
    if (context?.projectPath) {
      parts.push(context.projectPath)
    }
    return parts.map((p) => encodeURIComponent(p)).join(":")
  }
}

export const mentionCache = new MentionCache()

export class GitAwareCache extends MentionCache {
  private currentHead: string | null = null
  private headChangeListeners = new Set<() => void>()

  updateHead(newHead: string): void {
    if (this.currentHead && this.currentHead !== newHead) {
      this.invalidate("files:*")
      this.notifyHeadChange()
    }
    this.currentHead = newHead
  }

  onHeadChange(listener: () => void): () => void {
    this.headChangeListeners.add(listener)
    return () => this.headChangeListeners.delete(listener)
  }

  private notifyHeadChange(): void {
    Array.from(this.headChangeListeners).forEach((listener) => {
      try {
        listener()
      } catch (error) {
        console.error("[GitAwareCache] Listener error:", error)
      }
    })
  }
}

export const gitAwareCache = new GitAwareCache()
