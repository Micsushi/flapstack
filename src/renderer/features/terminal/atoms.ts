import { atom } from "jotai"
import { atomFamily, atomWithStorage } from "jotai/utils"
import { atomWithWindowStorage } from "../../lib/window-storage"
import type { TerminalInstance } from "./types"
import { incrementPerformanceCounter } from "../../lib/performance-counters"
export type { TerminalInstance } from "./types"

const terminalSidebarOpenStorageAtom = atomWithWindowStorage<Record<string, boolean>>(
  "terminal-sidebar-open-by-chat",
  {},
  { getOnInit: true },
)

export const terminalSidebarOpenAtomFamily = atomFamily((chatId: string) =>
  atom(
    (get) => get(terminalSidebarOpenStorageAtom)[chatId] ?? false,
    (get, set, isOpen: boolean) => {
      const current = get(terminalSidebarOpenStorageAtom)
      set(terminalSidebarOpenStorageAtom, { ...current, [chatId]: isOpen })
    },
  ),
)

export const terminalSidebarOpenAtom = atom(false)

export const terminalSidebarWidthAtom = atomWithStorage<number>(
  "terminal-sidebar-width",
  500,
  undefined,
  { getOnInit: true },
)

export const terminalCwdAtom = atomWithWindowStorage<Record<string, string>>(
  "terminal-cwds",
  {},
  { getOnInit: true },
)

export type TerminalDisplayMode = "side-peek" | "bottom"

export const terminalDisplayModeAtom = atomWithStorage<TerminalDisplayMode>(
  "terminal-display-mode",
  "side-peek",
  undefined,
  { getOnInit: true },
)

export const terminalBottomHeightAtom = atomWithStorage<number>(
  "terminal-bottom-height",
  300,
  undefined,
  { getOnInit: true },
)

export const terminalSearchOpenAtom = atom<Record<string, boolean>>({})

export const terminalsAtom = atomWithWindowStorage<Record<string, TerminalInstance[]>>(
  "terminals-by-scope",
  {},
  { getOnInit: true },
)

export const activeTerminalIdAtom = atomWithWindowStorage<Record<string, string | null>>(
  "active-terminal-by-scope",
  {},
  { getOnInit: true },
)

const EMPTY_TERMINALS: TerminalInstance[] = []

export const terminalsForScopeAtomFamily = atomFamily((scopeKey: string) =>
  atom(
    (get) => get(terminalsAtom)[scopeKey] ?? EMPTY_TERMINALS,
    (
      get,
      set,
      update: TerminalInstance[] | ((current: TerminalInstance[]) => TerminalInstance[]),
    ) => {
      const current = get(terminalsAtom)
      const scoped = current[scopeKey] ?? EMPTY_TERMINALS
      const next = typeof update === "function" ? update(scoped) : update
      if (Object.is(scoped, next)) return
      set(terminalsAtom, { ...current, [scopeKey]: next })
    },
  ),
)

export const activeTerminalForScopeAtomFamily = atomFamily((scopeKey: string) =>
  atom(
    (get) => get(activeTerminalIdAtom)[scopeKey] ?? null,
    (get, set, terminalId: string | null) => {
      const current = get(activeTerminalIdAtom)
      if ((current[scopeKey] ?? null) === terminalId) return
      incrementPerformanceCounter("terminal-activate")
      set(activeTerminalIdAtom, { ...current, [scopeKey]: terminalId })
    },
  ),
)
