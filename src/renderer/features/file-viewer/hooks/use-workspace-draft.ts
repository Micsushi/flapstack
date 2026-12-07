import { useEffect, useMemo, useState, useSyncExternalStore } from "react"
import type { WorkspaceEditScope } from "../../../../shared/workspace-edits"
import { trpcClient } from "../../../lib/trpc"
import { recordAppAction } from "../../../lib/app-action-history"
import {
  createWorkspaceDraftSession,
  type WorkspaceDraftSessionState,
} from "../workspace-draft-session"

type Target = WorkspaceEditScope & { rootPath: string; relativePath: string }
type Session = ReturnType<typeof createWorkspaceDraftSession>
const sessions = new Map<
  string,
  { session: Session; users: number; owner: symbol | null; listeners: Set<() => void> }
>()
const keyFor = (target: Target) =>
  JSON.stringify([target.projectId, target.chatId, target.rootPath, target.relativePath])
const idleState: WorkspaceDraftSessionState = {
  phase: "opening",
  content: "",
  draft: null,
  disk: null,
  conflict: false,
  busy: false,
  error: null,
  interruptedSave: false,
  autosave: false,
  autosaveAllowed: false,
}
const idleSnapshot = () => idleState
const idleSubscribe = () => () => undefined
const idleOwner = () => null
const doesNotOwnEditor = () => false

function protectUnpersistedText(event: BeforeUnloadEvent) {
  if (![...sessions.values()].some(({ session }) => session.hasUnpersistedText())) return
  event.preventDefault()
  event.returnValue = ""
}

function acquireWorkspaceDraft(target: Target) {
  const key = keyFor(target)
  let entry = sessions.get(key)
  if (!entry) {
    if (sessions.size >= 64)
      throw new Error(
        "Too many retained editors. Save or recover an open draft before opening another.",
      )
    const session = createWorkspaceDraftSession(
      { projectId: target.projectId, chatId: target.chatId, relativePath: target.relativePath },
      {
        open: trpcClient.workspaceEditing.openDraft.mutate,
        update: trpcClient.workspaceEditing.updateDraft.mutate,
        save: trpcClient.workspaceEditing.saveDraft.mutate,
        release: trpcClient.workspaceEditing.releaseDraft.mutate,
        read: trpcClient.workspaceEditing.read.query,
        replace: trpcClient.workspaceEditing.replaceDraft.mutate,
        fileLink: trpcClient.workspaceEditing.fileLink.query,
      },
      (operation) => {
        let operationId = operation.id,
          pendingId: string | null = null
        const reverse = async () => {
          pendingId ??= crypto.randomUUID()
          const result = await trpcClient.workspaceEditing.revert.mutate({
            projectId: target.projectId,
            chatId: target.chatId,
            id: pendingId,
            operationId,
          })
          if (!result.ok) {
            if (result.reason === "failed") pendingId = null
            throw new Error(
              `File reversal did not complete (${result.reason}). The draft is preserved.`,
            )
          }
          operationId = result.operation.id
          pendingId = null
          await sessions.get(key)?.session.refreshDisk()
        }
        recordAppAction({ label: `Save ${target.relativePath}`, undo: reverse, redo: reverse })
      },
      (before, after) => {
        let restore = before,
          expected = after
        const reverse = async () => {
          const active = sessions.get(key)?.session
          if (!active) throw new Error("Reopen this file to undo or redo its discarded draft.")
          const previous = expected
          expected = await active.restoreDiscard(restore, expected)
          restore = previous
        }
        recordAppAction({
          label: `Discard draft ${target.relativePath}`,
          undo: reverse,
          redo: reverse,
        })
      },
    )
    entry = { users: 0, session, owner: null, listeners: new Set() }
    sessions.set(key, entry)
    if (sessions.size === 1) window.addEventListener("beforeunload", protectUnpersistedText)
  }
  const current = entry
  const view = Symbol()
  if (current.users === 0 && !current.owner) current.owner = view
  current.users++
  void current.session.open().catch(() => console.warn("[Workspace draft] Background open failed"))
  void current.session.refreshDisk().catch(() => {
    console.warn("[Workspace draft] Background refresh failed")
  })
  let released = false
  const setOwner = (owner: symbol | null) => {
    current.owner = owner
    for (const listener of current.listeners) listener()
  }
  return {
    session: current.session,
    view,
    getOwner: () => current.owner,
    ownsEditor: () => !released && current.owner === view,
    subscribeOwnership: (listener: () => void) => {
      current.listeners.add(listener)
      return () => current.listeners.delete(listener)
    },
    requestEdit: () => {
      if (!released && !current.owner && current.session.getSnapshot().phase === "ready")
        setOwner(view)
    },
    release: () => {
      if (released) return
      released = true
      if (current.owner === view) {
        current.session.setAutosave(false)
        setOwner(null)
      }
      if (--current.users > 0) return
      void current.session
        .release(() => current.users === 0)
        .then((success) => {
          const snapshot = current.session.getSnapshot()
          const disposable =
            success ||
            !snapshot.draft ||
            (snapshot.phase === "closed" && !current.session.hasUnpersistedText())
          if (disposable && current.users === 0 && sessions.get(key) === current) {
            sessions.delete(key)
            if (sessions.size === 0)
              window.removeEventListener("beforeunload", protectUnpersistedText)
          }
        })
        .catch(() => console.warn("[Workspace draft] Background release failed"))
    },
  }
}

function changeAutosave(key: string | null, enabled: boolean) {
  if (!key) return false
  const previous = sessions.get(key)?.session.getSnapshot().autosave
  if (previous === undefined || !sessions.get(key)?.session.setAutosave(enabled)) return false
  const apply = (value: boolean) => {
    if (!sessions.get(key)?.session.setAutosave(value))
      throw new Error("Reopen this editor with automatic edit permission to change autosave.")
  }
  recordAppAction({
    label: `${enabled ? "Enable" : "Disable"} editor autosave`,
    undo: () => apply(previous),
    redo: () => apply(enabled),
  })
  return true
}

export function useWorkspaceDraft(input: Target | null) {
  const projectId = input?.projectId,
    chatId = input?.chatId
  const rootPath = input?.rootPath,
    relativePath = input?.relativePath
  const target = useMemo(
    () =>
      projectId && chatId && rootPath && relativePath
        ? { projectId, chatId, rootPath, relativePath }
        : null,
    [projectId, chatId, rootPath, relativePath],
  )
  const key = target ? keyFor(target) : null
  const [binding, setBinding] = useState<{
    key: string
    view: ReturnType<typeof acquireWorkspaceDraft> | null
    error: string | null
  } | null>(null)
  useEffect(() => {
    if (!target) return
    try {
      const acquired = acquireWorkspaceDraft(target)
      setBinding({ key: keyFor(target), view: acquired, error: null })
      return acquired.release
    } catch (error) {
      setBinding({
        key: keyFor(target),
        view: null,
        error: error instanceof Error ? error.message : "Editor unavailable.",
      })
    }
  }, [target])
  const active = binding?.key === key ? binding : null
  const view = active?.view
  const session = view?.session ?? null
  const owner = useSyncExternalStore(
    view?.subscribeOwnership ?? idleSubscribe,
    view?.getOwner ?? idleOwner,
    idleOwner,
  )
  const state = useSyncExternalStore(
    session?.subscribe ?? idleSubscribe,
    session?.getSnapshot ?? idleSnapshot,
    idleSnapshot,
  )
  return {
    session,
    ownsEditor: view?.ownsEditor ?? doesNotOwnEditor,
    owned: !!view && owner === view.view,
    canRequestEdit: !!view && owner === null && state.phase === "ready",
    requestEdit: () => view?.requestEdit(),
    setAutosave: (enabled: boolean) =>
      !!view && view.getOwner() === view.view && changeAutosave(key, enabled),
    state: active?.error ? { ...state, phase: "error" as const, error: active.error } : state,
  }
}
