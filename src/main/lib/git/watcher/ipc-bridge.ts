import { ipcMain, BrowserWindow } from "electron"
import { gitWatcherRegistry, type GitWatchEvent } from "./git-watcher"
import { gitCache } from "../cache"
import {
  assertRegisteredWorktree,
  PathValidationError,
  REPLACED_FILESYSTEM_ROOT_MESSAGE,
  type RegisteredFilesystemRoot,
} from "../security/path-validation"

export type GitWatcherSubscriptionResult =
  { status: "subscribed" } | { status: "blocked"; reason: string }

type ActiveSubscription = {
  windowId: number
  rootIdentity: string
  leases: Set<string>
  ready: Promise<GitWatcherSubscriptionResult>
  unsubscribe?: () => void
}

const activeSubscriptions = new Map<string, ActiveSubscription>()

function subscriptionKey(windowId: number, worktreePath: string) {
  return `${windowId}\0${worktreePath}`
}

function registeredIdentity(root: RegisteredFilesystemRoot) {
  return JSON.stringify([root.canonicalPath, root.deviceId, root.inodeId])
}

function retireSubscription(key: string, subscription: ActiveSubscription) {
  if (activeSubscriptions.get(key) !== subscription) return
  activeSubscriptions.delete(key)
  subscription.unsubscribe?.()
}

export function registerGitWatcherIPC(): void {
  ipcMain.handle(
    "git:subscribe-watcher",
    async (event, worktreePath: string, leaseId: string): Promise<GitWatcherSubscriptionResult> => {
      if (typeof worktreePath !== "string" || !worktreePath) {
        return { status: "blocked", reason: "No checkout path was provided." }
      }
      if (typeof leaseId !== "string" || !leaseId) {
        return { status: "blocked", reason: "No watcher subscription ID was provided." }
      }
      let registeredRoot
      try {
        registeredRoot = assertRegisteredWorktree(worktreePath)
      } catch (error) {
        const reason =
          error instanceof PathValidationError && error.code === "SYMLINK_ESCAPE"
            ? REPLACED_FILESYSTEM_ROOT_MESSAGE
            : error instanceof Error
              ? error.message
              : "Flapstack could not verify this checkout safely."
        console.warn(`[GitWatcher] Subscription blocked for ${worktreePath}: ${reason}`)
        return { status: "blocked", reason }
      }
      const rootIdentity = registeredIdentity(registeredRoot)

      const subscribingWindow = BrowserWindow.fromWebContents(event.sender)
      if (!subscribingWindow || subscribingWindow.isDestroyed()) {
        return { status: "blocked", reason: "The Flapstack window is no longer available." }
      }

      const windowId = subscribingWindow.id
      const key = subscriptionKey(windowId, worktreePath)
      const existing = activeSubscriptions.get(key)
      if (existing?.rootIdentity === rootIdentity) {
        existing.leases.add(leaseId)
        return existing.ready
      }
      if (existing) retireSubscription(key, existing)

      const start = async (): Promise<GitWatcherSubscriptionResult> => {
        if (activeSubscriptions.get(key) !== subscription) {
          return { status: "blocked", reason: "The watcher subscription was closed." }
        }
        try {
          const unsubscribe = await gitWatcherRegistry.subscribe(
            registeredRoot.canonicalPath,
            (watchEvent: GitWatchEvent) => {
              if (activeSubscriptions.get(key) !== subscription) return
              try {
                if (registeredIdentity(assertRegisteredWorktree(worktreePath)) !== rootIdentity) {
                  retireSubscription(key, subscription)
                  return
                }
              } catch {
                retireSubscription(key, subscription)
                return
              }
              if (subscribingWindow.isDestroyed()) {
                retireSubscription(key, subscription)
                return
              }

              gitCache.invalidateStatus(worktreePath)
              gitCache.invalidateParsedDiff(worktreePath)

              try {
                subscribingWindow.webContents.send("git:status-changed", {
                  worktreePath,
                  changes: watchEvent.changes,
                })
              } catch {}
            },
            rootIdentity,
            () => retireSubscription(key, subscription),
          )
          if (activeSubscriptions.get(key) !== subscription || subscribingWindow.isDestroyed()) {
            unsubscribe()
            retireSubscription(key, subscription)
            return { status: "blocked", reason: "The watcher subscription was closed." }
          }
          subscription.unsubscribe = unsubscribe
          return { status: "subscribed" }
        } catch (error) {
          retireSubscription(key, subscription)
          throw error
        }
      }
      const subscription: ActiveSubscription = {
        windowId,
        rootIdentity,
        leases: new Set([leaseId]),
        ready: Promise.resolve().then(start),
      }
      activeSubscriptions.set(key, subscription)
      return subscription.ready
    },
  )

  ipcMain.handle("git:unsubscribe-watcher", (event, worktreePath: string, leaseId: string) => {
    const window = BrowserWindow.fromWebContents(event.sender)
    if (!window || typeof worktreePath !== "string" || typeof leaseId !== "string") return
    const key = subscriptionKey(window.id, worktreePath)
    const subscription = activeSubscriptions.get(key)
    if (subscription?.leases.delete(leaseId) && subscription.leases.size === 0) {
      retireSubscription(key, subscription)
    }
  })
}

export function cleanupWindowSubscriptions(windowId: number): void {
  for (const [key, subscription] of activeSubscriptions) {
    if (subscription.windowId === windowId) {
      retireSubscription(key, subscription)
    }
  }
}

export async function cleanupGitWatchers(): Promise<void> {
  for (const [key, subscription] of activeSubscriptions) {
    retireSubscription(key, subscription)
  }

  await gitWatcherRegistry.disposeAll()
  console.log("[GitWatcher] All watchers cleaned up")
}
