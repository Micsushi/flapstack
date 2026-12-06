import {
  createContext,
  createElement,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react"
import { useStore } from "zustand"
import { createStore, type StateCreator, type StoreApi } from "zustand/vanilla"
import { useMessageQueueStore } from "./message-queue-store"
import { useStreamingStatusStore } from "./streaming-status-store"
import { agentChatStore } from "./agent-chat-store"
import { getWindowId } from "../../../contexts/WindowContext"
import { clearTaskSnapshotCache } from "../ui/agent-task-tools"
import { clearSubChatRuntimeCaches } from "./sub-chat-runtime-cleanup"
import { getDefaultRatios, addPaneRatio, removePaneRatio } from "../atoms"
import { resolveQueuedSubChatNavigation } from "./sub-chat-navigation"
import type { ChatMode } from "../../../../shared/chat-mode"

const MAX_SPLIT_PANES = 4

export interface SubChatMeta {
  id: string
  name: string
  created_at?: string
  updated_at?: string
  mode?: ChatMode
}

export interface AgentSubChatStore {
  chatId: string | null

  activeSubChatId: string | null
  openSubChatIds: string[]
  pinnedSubChatIds: string[]
  allSubChats: SubChatMeta[]
  splitPaneIds: string[]
  splitRatios: number[]
  pendingNavigation: { chatId: string; subChatId: string } | null

  setChatId: (chatId: string | null) => void
  queueNavigation: (chatId: string, subChatId: string) => void
  setActiveSubChat: (subChatId: string) => void
  setOpenSubChats: (subChatIds: string[]) => void
  addToOpenSubChats: (subChatId: string) => void
  removeFromOpenSubChats: (subChatId: string) => void
  togglePinSubChat: (subChatId: string) => void
  setAllSubChats: (subChats: SubChatMeta[]) => void
  addToAllSubChats: (subChat: SubChatMeta) => void
  updateSubChatName: (subChatId: string, name: string) => void
  updateSubChatMode: (subChatId: string, mode: ChatMode) => void
  updateSubChatTimestamp: (subChatId: string) => void
  addToSplit: (subChatId: string) => void
  removeFromSplit: (subChatId: string) => void
  closeSplit: () => void
  setSplitRatios: (ratios: number[]) => void
  initSplitFromWindow: (paneIds: string[]) => void
  reset: () => void
}

const getStorageKey = (
  chatId: string,
  type: "open" | "active" | "pinned" | "split" | "splitOrigin" | "splitPanes" | "splitRatios",
) => `${getWindowId()}:agent-${type}-sub-chats-${chatId}`

const getLegacyStorageKey = (
  chatId: string,
  type: "open" | "active" | "pinned" | "split" | "splitOrigin" | "splitPanes" | "splitRatios",
) => `agent-${type}-sub-chats-${chatId}`

export const OPEN_SUB_CHATS_CHANGE_EVENT = "open-sub-chats-change"
export type OpenSubChatsChangeDetail = { chatId: string; openSubChatIds: string[] }

let openSubChatsChangeTimer: ReturnType<typeof setTimeout> | null = null

const saveToLS = (
  chatId: string,
  type: "open" | "active" | "pinned" | "split" | "splitOrigin" | "splitPanes" | "splitRatios",
  value: unknown,
) => {
  if (typeof window === "undefined") return
  localStorage.setItem(getStorageKey(chatId, type), JSON.stringify(value))
  if (type === "open") {
    if (openSubChatsChangeTimer) clearTimeout(openSubChatsChangeTimer)
    openSubChatsChangeTimer = setTimeout(() => {
      window.dispatchEvent(
        new CustomEvent<OpenSubChatsChangeDetail>(OPEN_SUB_CHATS_CHANGE_EVENT, {
          detail: { chatId, openSubChatIds: Array.isArray(value) ? (value as string[]) : [] },
        }),
      )
      openSubChatsChangeTimer = null
    }, 50)
  }
}

const findNumericWindowIdValue = (legacyKey: string, targetKey: string): string | null => {
  if (!targetKey.startsWith("main:")) return null

  for (let i = 0; i < localStorage.length; i++) {
    const storageKey = localStorage.key(i)
    if (!storageKey) continue

    const match = storageKey.match(/^(\d+):(.+)$/)
    if (match && match[2] === legacyKey) {
      const value = localStorage.getItem(storageKey)
      if (value !== null) {
        console.log(`[SubChatStore] Migrated from numeric ID: ${storageKey} to ${targetKey}`)
        return value
      }
    }
  }
  return null
}

const loadFromLS = <T>(
  chatId: string,
  type: "open" | "active" | "pinned" | "split" | "splitOrigin" | "splitPanes" | "splitRatios",
  fallback: T,
): T => {
  if (typeof window === "undefined") return fallback
  try {
    const key = getStorageKey(chatId, type)
    let stored = localStorage.getItem(key)

    if (stored === null) {
      const legacyKey = getLegacyStorageKey(chatId, type)
      const numericValue = findNumericWindowIdValue(legacyKey, key)
      if (numericValue !== null) {
        localStorage.setItem(key, numericValue)
        stored = numericValue
      }
    }

    if (stored === null) {
      const legacyKey = getLegacyStorageKey(chatId, type)
      const legacyStored = localStorage.getItem(legacyKey)
      if (legacyStored !== null) {
        localStorage.setItem(key, legacyStored)
        stored = legacyStored
        console.log(`[SubChatStore] Migrated ${legacyKey} to ${key}`)
      }
    }

    return stored ? JSON.parse(stored) : fallback
  } catch {
    return fallback
  }
}

const createAgentSubChatState: StateCreator<AgentSubChatStore> = (set, get) => ({
  chatId: null,
  activeSubChatId: null,
  openSubChatIds: [],
  pinnedSubChatIds: [],
  allSubChats: [],
  splitPaneIds: [],
  splitRatios: [],
  pendingNavigation: null,

  setChatId: (chatId) => {
    if (!chatId) {
      set({
        chatId: null,
        activeSubChatId: null,
        openSubChatIds: [],
        pinnedSubChatIds: [],
        allSubChats: [],
        splitPaneIds: [],
        splitRatios: [],
      })
      return
    }

    let openSubChatIds = loadFromLS<string[]>(chatId, "open", [])
    let activeSubChatId = loadFromLS<string | null>(chatId, "active", null)
    const pinnedSubChatIds = loadFromLS<string[]>(chatId, "pinned", [])
    const pendingNavigation = get().pendingNavigation
    if (pendingNavigation?.chatId === chatId) {
      const resolved = resolveQueuedSubChatNavigation(openSubChatIds, pendingNavigation.subChatId)
      if (resolved.openSubChatIds !== openSubChatIds) {
        openSubChatIds = resolved.openSubChatIds
        saveToLS(chatId, "open", openSubChatIds)
      }
      activeSubChatId = resolved.activeSubChatId
      saveToLS(chatId, "active", activeSubChatId)
    }

    let splitPaneIds = loadFromLS<string[]>(chatId, "splitPanes", [])
    if (splitPaneIds.length === 0) {
      const oldSplit = loadFromLS<string | null>(chatId, "split", null)
      const oldOrigin = loadFromLS<string | null>(chatId, "splitOrigin", null)
      if (oldSplit && oldOrigin) {
        splitPaneIds = [oldOrigin, oldSplit]
        saveToLS(chatId, "splitPanes", splitPaneIds)
      }
    }

    splitPaneIds = splitPaneIds
      .filter((id) => openSubChatIds.includes(id))
      .slice(0, MAX_SPLIT_PANES)
    if (splitPaneIds.length < 2) splitPaneIds = []

    let splitRatios = loadFromLS<number[]>(chatId, "splitRatios", [])
    if (splitRatios.length !== splitPaneIds.length) {
      splitRatios = getDefaultRatios(splitPaneIds.length)
    }

    set({
      chatId,
      openSubChatIds,
      activeSubChatId,
      pinnedSubChatIds,
      splitPaneIds,
      splitRatios,
      allSubChats: [],
      pendingNavigation: pendingNavigation?.chatId === chatId ? null : pendingNavigation,
    })
  },

  queueNavigation: (chatId, subChatId) => {
    if (get().chatId !== chatId) {
      set({ pendingNavigation: { chatId, subChatId } })
      return
    }
    const resolved = resolveQueuedSubChatNavigation(get().openSubChatIds, subChatId)
    set({ ...resolved, pendingNavigation: null })
    saveToLS(chatId, "open", resolved.openSubChatIds)
    saveToLS(chatId, "active", resolved.activeSubChatId)
  },

  setActiveSubChat: (subChatId) => {
    const { chatId } = get()
    set({ activeSubChatId: subChatId })
    if (chatId) saveToLS(chatId, "active", subChatId)
  },

  setOpenSubChats: (subChatIds) => {
    const { chatId } = get()
    set({ openSubChatIds: subChatIds })
    if (chatId) saveToLS(chatId, "open", subChatIds)
  },

  addToOpenSubChats: (subChatId) => {
    const { openSubChatIds, chatId } = get()
    if (openSubChatIds.includes(subChatId)) return
    const newIds = [...openSubChatIds, subChatId]
    set({ openSubChatIds: newIds })
    if (chatId) saveToLS(chatId, "open", newIds)
  },

  removeFromOpenSubChats: (subChatId) => {
    const { openSubChatIds, activeSubChatId, chatId, splitPaneIds, splitRatios } = get()
    const newIds = openSubChatIds.filter((id) => id !== subChatId)

    let newActive = activeSubChatId
    if (activeSubChatId === subChatId) {
      newActive = newIds[newIds.length - 1] || null
    }

    let newSplitPaneIds = splitPaneIds
    let newRatios = splitRatios
    if (splitPaneIds.includes(subChatId)) {
      const removeIdx = splitPaneIds.indexOf(subChatId)
      newSplitPaneIds = splitPaneIds.filter((id) => id !== subChatId)
      newRatios = removePaneRatio(splitRatios, removeIdx)
      if (newSplitPaneIds.length < 2) {
        newSplitPaneIds = []
        newRatios = []
      }
    }

    set({
      openSubChatIds: newIds,
      activeSubChatId: newActive,
      splitPaneIds: newSplitPaneIds,
      splitRatios: newRatios,
    })
    if (chatId) {
      saveToLS(chatId, "open", newIds)
      saveToLS(chatId, "active", newActive)
      if (newSplitPaneIds !== splitPaneIds) {
        saveToLS(chatId, "splitPanes", newSplitPaneIds)
        saveToLS(chatId, "splitRatios", newRatios)
      }
    }

    useMessageQueueStore.getState().clearQueue(subChatId)
    useStreamingStatusStore.getState().clearStatus(subChatId)
    clearSubChatRuntimeCaches(subChatId)
    agentChatStore.delete(subChatId)
    clearTaskSnapshotCache(subChatId)
  },

  togglePinSubChat: (subChatId) => {
    const { pinnedSubChatIds, chatId } = get()
    const newPinnedIds = pinnedSubChatIds.includes(subChatId)
      ? pinnedSubChatIds.filter((id) => id !== subChatId)
      : [...pinnedSubChatIds, subChatId]

    set({ pinnedSubChatIds: newPinnedIds })
    if (chatId) saveToLS(chatId, "pinned", newPinnedIds)
  },

  setAllSubChats: (subChats) => {
    set({ allSubChats: subChats })
  },

  addToAllSubChats: (subChat) => {
    const { allSubChats } = get()
    if (allSubChats.some((sc) => sc.id === subChat.id)) return
    set({ allSubChats: [...allSubChats, subChat] })
  },

  updateSubChatName: (subChatId, name) => {
    const { allSubChats } = get()
    set({
      allSubChats: allSubChats.map((sc) => (sc.id === subChatId ? { ...sc, name } : sc)),
    })
  },

  updateSubChatMode: (subChatId, mode) => {
    const { allSubChats } = get()
    set({
      allSubChats: allSubChats.map((sc) => (sc.id === subChatId ? { ...sc, mode } : sc)),
    })
  },

  updateSubChatTimestamp: (subChatId: string) => {
    const { allSubChats } = get()
    const newTimestamp = new Date().toISOString()

    set({
      allSubChats: allSubChats.map((sc) =>
        sc.id === subChatId ? { ...sc, updated_at: newTimestamp } : sc,
      ),
    })
  },

  addToSplit: (subChatId) => {
    const { chatId, activeSubChatId, splitPaneIds, splitRatios, openSubChatIds } = get()
    if (subChatId === activeSubChatId) return
    if (splitPaneIds.includes(subChatId)) return

    let newPaneIds: string[]
    let newRatios: number[]
    if (splitPaneIds.length === 0) {
      if (!activeSubChatId) return
      newPaneIds = [activeSubChatId, subChatId]
      newRatios = getDefaultRatios(2)
    } else if (splitPaneIds.length < MAX_SPLIT_PANES) {
      newPaneIds = [...splitPaneIds, subChatId]
      newRatios = addPaneRatio(
        splitRatios.length === splitPaneIds.length
          ? splitRatios
          : getDefaultRatios(splitPaneIds.length),
      )
    } else {
      return
    }

    let newOpenIds = openSubChatIds
    if (!openSubChatIds.includes(subChatId)) {
      newOpenIds = [...openSubChatIds, subChatId]
    }

    set({ splitPaneIds: newPaneIds, splitRatios: newRatios, openSubChatIds: newOpenIds })
    if (chatId) {
      saveToLS(chatId, "splitPanes", newPaneIds)
      saveToLS(chatId, "splitRatios", newRatios)
      if (newOpenIds !== openSubChatIds) saveToLS(chatId, "open", newOpenIds)
    }
  },

  removeFromSplit: (subChatId) => {
    const { chatId, splitPaneIds, splitRatios } = get()
    if (!splitPaneIds.includes(subChatId)) return

    const removeIdx = splitPaneIds.indexOf(subChatId)
    let newPaneIds = splitPaneIds.filter((id) => id !== subChatId)
    let newRatios = removePaneRatio(splitRatios, removeIdx)
    if (newPaneIds.length < 2) {
      newPaneIds = []
      newRatios = []
    }

    set({ splitPaneIds: newPaneIds, splitRatios: newRatios })
    if (chatId) {
      saveToLS(chatId, "splitPanes", newPaneIds)
      saveToLS(chatId, "splitRatios", newRatios)
    }
  },

  closeSplit: () => {
    const { chatId } = get()
    set({ splitPaneIds: [], splitRatios: [] })
    if (chatId) {
      saveToLS(chatId, "splitPanes", [])
      saveToLS(chatId, "splitRatios", [])
    }
  },

  setSplitRatios: (ratios) => {
    const { chatId } = get()
    set({ splitRatios: ratios })
    if (chatId) saveToLS(chatId, "splitRatios", ratios)
  },

  initSplitFromWindow: (paneIds) => {
    if (paneIds.length < 2) return
    const normalizedPaneIds = paneIds.slice(0, MAX_SPLIT_PANES)
    const { chatId, openSubChatIds } = get()
    const newOpenIds = [...openSubChatIds]
    for (const id of normalizedPaneIds) {
      if (!newOpenIds.includes(id)) newOpenIds.push(id)
    }
    const ratios = getDefaultRatios(normalizedPaneIds.length)
    set({
      openSubChatIds: newOpenIds,
      activeSubChatId: normalizedPaneIds[0],
      splitPaneIds: normalizedPaneIds,
      splitRatios: ratios,
    })
    if (chatId) {
      saveToLS(chatId, "open", newOpenIds)
      saveToLS(chatId, "active", normalizedPaneIds[0])
      saveToLS(chatId, "splitPanes", normalizedPaneIds)
      saveToLS(chatId, "splitRatios", ratios)
    }
  },

  reset: () => {
    set({
      chatId: null,
      activeSubChatId: null,
      openSubChatIds: [],
      pinnedSubChatIds: [],
      allSubChats: [],
      splitPaneIds: [],
      splitRatios: [],
      pendingNavigation: null,
    })
  },
})

export type AgentSubChatStoreApi = StoreApi<AgentSubChatStore>

export function createAgentSubChatStore(): AgentSubChatStoreApi {
  return createStore<AgentSubChatStore>()(createAgentSubChatState)
}

const globalAgentSubChatStore = createAgentSubChatStore()
const initialGlobalAgentSubChatState = globalAgentSubChatStore.getState()
let projectedAgentSubChatStore: AgentSubChatStoreApi | null = null
const scopedAgentSubChatStores = new Map<string, AgentSubChatStoreApi>()
const AgentSubChatStoreContext = createContext<AgentSubChatStoreApi | null>(null)

export function AgentSubChatStoreScope({
  chatId,
  children,
}: {
  chatId: string
  children: ReactNode
}) {
  const [store] = useState(() => {
    const scoped = createAgentSubChatStore()
    const pendingNavigation = globalAgentSubChatStore.getState().pendingNavigation
    if (pendingNavigation?.chatId === chatId) {
      scoped.setState({ pendingNavigation })
    }
    return scoped
  })
  useEffect(() => {
    scopedAgentSubChatStores.set(chatId, store)
    return () => {
      if (scopedAgentSubChatStores.get(chatId) === store) {
        scopedAgentSubChatStores.delete(chatId)
      }
    }
  }, [chatId, store])
  return createElement(AgentSubChatStoreContext.Provider, { value: store }, children)
}

export function useAgentSubChatStoreApi(): AgentSubChatStoreApi {
  return useContext(AgentSubChatStoreContext) ?? globalAgentSubChatStore
}

export function getAgentSubChatStore(chatId?: string | null): AgentSubChatStoreApi {
  return (chatId ? scopedAgentSubChatStores.get(chatId) : null) ?? globalAgentSubChatStore
}

export function getMountedAgentSubChatStore(chatId: string): AgentSubChatStoreApi | null {
  return scopedAgentSubChatStores.get(chatId) ?? null
}

export function projectAgentSubChatStore(store: AgentSubChatStoreApi): void {
  projectedAgentSubChatStore = store
  globalAgentSubChatStore.setState(store.getState(), true)
}

export function clearAgentSubChatStoreProjection(store: AgentSubChatStoreApi): void {
  if (projectedAgentSubChatStore !== store) return
  projectedAgentSubChatStore = null
  globalAgentSubChatStore.setState(initialGlobalAgentSubChatState, true)
}

type AgentSubChatStoreHook = {
  (): AgentSubChatStore
  <T>(selector: (state: AgentSubChatStore) => T): T
  getState: AgentSubChatStoreApi["getState"]
  setState: AgentSubChatStoreApi["setState"]
  subscribe: AgentSubChatStoreApi["subscribe"]
}

export const useAgentSubChatStore = Object.assign(
  function useAgentSubChatStoreSelector<T = AgentSubChatStore>(
    selector?: (state: AgentSubChatStore) => T,
  ): T {
    return useStore(
      useAgentSubChatStoreApi(),
      selector ?? ((state: AgentSubChatStore) => state as T),
    )
  },
  {
    getState: globalAgentSubChatStore.getState,
    setState: globalAgentSubChatStore.setState,
    subscribe: globalAgentSubChatStore.subscribe,
  },
) as AgentSubChatStoreHook
