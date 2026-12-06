import { createContext, useContext, useMemo } from "react"
import type { WorkspaceWindowInitialParams } from "../../shared/workspace-window-ownership"

const WindowContext = createContext<string>("default")

export function WindowProvider({ children }: { children: React.ReactNode }) {
  const windowId = useMemo(() => {
    return getWindowId()
  }, [])

  return <WindowContext.Provider value={windowId}>{children}</WindowContext.Provider>
}

export function useWindowId(): string {
  return useContext(WindowContext)
}

let globalWindowId: string | null = null

export function getWindowId(): string {
  if (globalWindowId) return globalWindowId

  const urlParams = new URLSearchParams(window.location.search)
  let id = urlParams.get("windowId")

  if (!id && window.location.hash) {
    const hashParams = new URLSearchParams(window.location.hash.slice(1))
    id = hashParams.get("windowId")
  }

  if (!id) {
    id = sessionStorage.getItem("windowId")
    if (!id) {
      id = "main"
      sessionStorage.setItem("windowId", id)
    }
  } else {
    sessionStorage.setItem("windowId", id)
  }

  globalWindowId = id
  console.log("[WindowContext] Window ID:", id)
  return id
}

let initialWindowParamsCache:
  (WorkspaceWindowInitialParams & { chatId?: string; subChatId?: string }) | null = null
const APPLICATION_LIFETIME_KEY = "__flapstackInitialWindowParamsApplicationV1"

export type InitialWindowParamsApplicationLifetime = { appliedKey?: string }

export function getInitialWindowParams(): WorkspaceWindowInitialParams & {
  chatId?: string
  subChatId?: string
} {
  if (initialWindowParamsCache) return initialWindowParamsCache

  const urlParams = new URLSearchParams(window.location.search)
  let chatId = urlParams.get("chatId")
  let subChatId = urlParams.get("subChatId")
  let projectId = urlParams.get("projectId")
  let workspaceId = urlParams.get("workspaceId")
  let paneId = urlParams.get("paneId")
  let skipPaneId = urlParams.get("skipPaneId")

  if (!chatId && window.location.hash) {
    const hashParams = new URLSearchParams(window.location.hash.slice(1))
    chatId = hashParams.get("chatId")
    subChatId = hashParams.get("subChatId")
    projectId = hashParams.get("projectId")
    workspaceId = hashParams.get("workspaceId")
    paneId = hashParams.get("paneId")
    skipPaneId = hashParams.get("skipPaneId")
  }

  initialWindowParamsCache = {
    chatId: chatId || undefined,
    subChatId: subChatId || undefined,
    projectId: projectId || undefined,
    workspaceId: workspaceId || undefined,
    paneId: paneId || undefined,
    skipPaneId: skipPaneId || undefined,
  }
  return initialWindowParamsCache
}

export function claimInitialWindowParamsApplication(
  params: WorkspaceWindowInitialParams & { chatId?: string; subChatId?: string },
  lifetime = getInitialWindowParamsApplicationLifetime(),
): boolean {
  if (!params.chatId && !params.subChatId && !params.workspaceId) return false
  const key = JSON.stringify([
    params.projectId ?? "",
    params.workspaceId ?? "",
    params.paneId ?? "",
    params.skipPaneId ?? "",
    params.chatId ?? "",
    params.subChatId ?? "",
  ])
  if (lifetime.appliedKey === key) return false
  lifetime.appliedKey = key
  return true
}

function getInitialWindowParamsApplicationLifetime(): InitialWindowParamsApplicationLifetime {
  const host = globalThis as typeof globalThis & {
    [APPLICATION_LIFETIME_KEY]?: InitialWindowParamsApplicationLifetime
  }
  return (host[APPLICATION_LIFETIME_KEY] ??= {})
}
