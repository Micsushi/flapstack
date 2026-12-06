import { EventEmitter } from "events"
import { resolve } from "node:path"
import type { FSWatcher } from "chokidar"
import { createGit } from "../git-factory"

function debounce<T extends (...args: unknown[]) => unknown>(
  func: T,
  wait: number,
): (...args: Parameters<T>) => void {
  let timeoutId: NodeJS.Timeout | null = null
  return (...args: Parameters<T>) => {
    if (timeoutId) clearTimeout(timeoutId)
    timeoutId = setTimeout(() => func(...args), wait)
  }
}

export type FileChangeType = "add" | "change" | "unlink"

export interface FileChange {
  path: string
  type: FileChangeType
}

export interface GitWatchEvent {
  type: "batch"
  changes: FileChange[]
  timestamp: number
  worktreePath: string
}

interface GitWatcherConfig {
  worktreePath: string
  debounceMs?: number
  ignorePatterns?: string[]
}

export class GitWatcher extends EventEmitter {
  private watcher: FSWatcher | null = null
  private worktreePath: string
  private pendingChanges: Map<string, FileChangeType> = new Map()
  private isDisposed = false
  private debounceMs: number
  private initPromise: Promise<void>
  private stopWaitingForReady?: () => void

  constructor(config: GitWatcherConfig) {
    super()
    this.worktreePath = config.worktreePath
    this.debounceMs = config.debounceMs ?? 100
    this.initPromise = this.initWatcher(config)
  }

  private async initWatcher(config: GitWatcherConfig): Promise<void> {
    const chokidar = await import("chokidar")
    const git = createGit(config.worktreePath)
    const gitPaths = await Promise.all(
      ["index", "HEAD"].map((name) => git.raw(["rev-parse", "--git-path", name])),
    )
    if (this.isDisposed) return

    this.watcher = chokidar.watch(
      gitPaths.map((value) => resolve(config.worktreePath, value.trim())),
      {
        persistent: true,
        ignoreInitial: true,
        awaitWriteFinish: {
          stabilityThreshold: 50,
          pollInterval: 25,
        },
        usePolling: false,
        followSymlinks: false,
      },
    )

    const flushChanges = debounce(() => {
      if (this.isDisposed || this.pendingChanges.size === 0) return

      const changes: FileChange[] = Array.from(this.pendingChanges.entries()).map(
        ([path, type]) => ({
          path,
          type,
        }),
      )

      this.pendingChanges.clear()

      const event: GitWatchEvent = {
        type: "batch",
        changes,
        timestamp: Date.now(),
        worktreePath: this.worktreePath,
      }

      this.emit("change", event)
    }, this.debounceMs)

    this.watcher
      .on("add", (path: string) => {
        this.pendingChanges.set(path, "add")
        flushChanges()
      })
      .on("change", (path: string) => {
        this.pendingChanges.set(path, "change")
        flushChanges()
      })
      .on("unlink", (path: string) => {
        this.pendingChanges.set(path, "unlink")
        flushChanges()
      })
      .on("error", (error: unknown) => {
        console.error("[GitWatcher] Error:", error)
        this.emit("error", error instanceof Error ? error : new Error(String(error)))
      })

    await new Promise<void>((resolveReady) => {
      const ready = () => {
        this.stopWaitingForReady = undefined
        resolveReady()
      }
      this.stopWaitingForReady = () => {
        this.watcher?.off("ready", ready)
        ready()
      }
      this.watcher?.once("ready", ready)
    })
    if (this.isDisposed) return
    console.log(`[GitWatcher] Watching: ${config.worktreePath}`)
  }

  async waitForReady(): Promise<void> {
    await this.initPromise
  }

  getWorktreePath(): string {
    return this.worktreePath
  }

  async dispose(): Promise<void> {
    if (this.isDisposed) return
    this.isDisposed = true
    this.stopWaitingForReady?.()

    await this.initPromise.catch(() => {})

    await this.watcher?.close()
    this.pendingChanges.clear()
    this.removeAllListeners()
    console.log(`[GitWatcher] Disposed: ${this.worktreePath}`)
  }
}

type WatcherEntry = {
  watcher: GitWatcher
  listeners: Map<(event: GitWatchEvent) => void, () => void>
}

class GitWatcherRegistry {
  private watchers = new Map<string, WatcherEntry>()
  private disposing = new Set<Promise<void>>()
  private closed = false

  private retire(identity: string, entry: WatcherEntry) {
    if (this.watchers.get(identity) !== entry) return
    this.watchers.delete(identity)
    entry.listeners.clear()
    const disposing = entry.watcher.dispose()
    this.disposing.add(disposing)
    void disposing.then(
      () => {
        this.disposing.delete(disposing)
      },
      () => {
        this.disposing.delete(disposing)
        console.warn("[GitWatcherRegistry] Could not close a watcher")
      },
    )
  }

  async subscribe(
    worktreePath: string,
    callback: (event: GitWatchEvent) => void,
    identity = worktreePath,
    onUnavailable: () => void = () => {},
  ): Promise<() => void> {
    if (this.closed) throw new Error("Git watchers are shutting down.")
    let entry = this.watchers.get(identity)
    if (!entry) {
      const watcher = new GitWatcher({ worktreePath, debounceMs: 100 })
      const listeners: WatcherEntry["listeners"] = new Map()
      const created = { watcher, listeners }
      this.watchers.set(identity, created)
      watcher.on("change", (event: GitWatchEvent) => {
        for (const listener of Array.from(listeners.keys())) {
          try {
            listener(event)
          } catch (error) {
            console.error("[GitWatcherRegistry] Listener error:", error)
          }
        }
      })
      watcher.on("error", () => {
        const subscriptions = Array.from(listeners.values())
        this.retire(identity, created)
        for (const notify of subscriptions) notify()
      })
      entry = created
    }

    const { watcher, listeners } = entry
    listeners.set(callback, onUnavailable)
    try {
      await watcher.waitForReady()
    } catch (error) {
      this.retire(identity, entry)
      throw error
    }
    if (this.watchers.get(identity) !== entry) throw new Error("The Git watcher was closed.")

    return () => {
      if (listeners.delete(callback) && !listeners.size) this.retire(identity, entry)
    }
  }

  async disposeAll(): Promise<void> {
    this.closed = true
    for (const [identity, entry] of this.watchers) this.retire(identity, entry)
    await Promise.allSettled(this.disposing)
  }
}

export const gitWatcherRegistry = new GitWatcherRegistry()
