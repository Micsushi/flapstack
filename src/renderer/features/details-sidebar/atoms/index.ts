import { atom } from "jotai"
import { atomFamily, atomWithStorage } from "jotai/utils"
import { atomWithWindowStorage } from "../../../lib/window-storage"
import type { LucideIcon } from "lucide-react"
import { Box, FileText, Terminal, FileDiff, ListTodo, History, GitFork } from "lucide-react"
import { OriginalMCPIcon } from "../../../components/ui/icons"

export type WidgetId =
  "info" | "orchestration" | "todo" | "runs" | "plan" | "terminal" | "diff" | "mcp"

export interface WidgetConfig {
  id: WidgetId
  label: string
  icon: LucideIcon
  canExpand: boolean
  defaultVisible: boolean
}

export const WIDGET_REGISTRY: WidgetConfig[] = [
  { id: "info", label: "Chat details", icon: Box, canExpand: false, defaultVisible: true },
  {
    id: "orchestration",
    label: "Agent workflows",
    icon: GitFork,
    canExpand: false,
    defaultVisible: true,
  },
  { id: "todo", label: "To-dos", icon: ListTodo, canExpand: false, defaultVisible: true },
  { id: "runs", label: "Runs", icon: History, canExpand: false, defaultVisible: true },
  { id: "plan", label: "Plan", icon: FileText, canExpand: true, defaultVisible: true },
  { id: "terminal", label: "Terminal", icon: Terminal, canExpand: true, defaultVisible: false },
  { id: "diff", label: "Changes", icon: FileDiff, canExpand: true, defaultVisible: true },
  {
    id: "mcp",
    label: "MCP Servers",
    icon: OriginalMCPIcon as unknown as LucideIcon,
    canExpand: false,
    defaultVisible: true,
  },
]

const DEFAULT_VISIBLE_WIDGETS: WidgetId[] = WIDGET_REGISTRY.filter((w) => w.defaultVisible).map(
  (w) => w.id,
)

const DEFAULT_WIDGET_ORDER: WidgetId[] = WIDGET_REGISTRY.map((w) => w.id)

function normalizeVisibleWidgets(widgets: WidgetId[] | undefined): WidgetId[] {
  if (!widgets) return DEFAULT_VISIBLE_WIDGETS
  return widgets.filter((widget): widget is WidgetId =>
    WIDGET_REGISTRY.some((registered) => registered.id === widget),
  )
}

function normalizeWidgetOrder(widgets: WidgetId[] | undefined): WidgetId[] {
  if (!widgets) return DEFAULT_WIDGET_ORDER
  const known = widgets.filter((widget): widget is WidgetId =>
    WIDGET_REGISTRY.some((registered) => registered.id === widget),
  )
  const missing = DEFAULT_WIDGET_ORDER.filter((widget) => !known.includes(widget))
  return [...known, ...missing]
}

const widgetVisibilityStorageAtom = atomWithStorage<Record<string, WidgetId[]>>(
  "overview:widgetVisibility",
  {},
  undefined,
  { getOnInit: true },
)

export const widgetVisibilityAtomFamily = atomFamily((workspaceId: string) =>
  atom(
    (get) => normalizeVisibleWidgets(get(widgetVisibilityStorageAtom)[workspaceId]),
    (get, set, visibleWidgets: WidgetId[]) => {
      const current = get(widgetVisibilityStorageAtom)
      set(widgetVisibilityStorageAtom, {
        ...current,
        [workspaceId]: visibleWidgets,
      })
    },
  ),
)

const widgetOrderStorageAtom = atomWithStorage<Record<string, WidgetId[]>>(
  "overview:widgetOrder",
  {},
  undefined,
  { getOnInit: true },
)

export const widgetOrderAtomFamily = atomFamily((workspaceId: string) =>
  atom(
    (get) => normalizeWidgetOrder(get(widgetOrderStorageAtom)[workspaceId]),
    (get, set, widgetOrder: WidgetId[]) => {
      const current = get(widgetOrderStorageAtom)
      set(widgetOrderStorageAtom, {
        ...current,
        [workspaceId]: widgetOrder,
      })
    },
  ),
)

const expandedWidgetStorageAtom = atom<Record<string, WidgetId | null>>({})

export const expandedWidgetAtomFamily = atomFamily((workspaceId: string) =>
  atom(
    (get) => get(expandedWidgetStorageAtom)[workspaceId] ?? null,
    (get, set, expandedWidget: WidgetId | null) => {
      const current = get(expandedWidgetStorageAtom)
      set(expandedWidgetStorageAtom, {
        ...current,
        [workspaceId]: expandedWidget,
      })
    },
  ),
)

export const expandedWidgetSidebarWidthAtom = atomWithStorage<number>(
  "overview:expandedWidgetWidth",
  500,
  undefined,
  { getOnInit: true },
)

export const unifiedSidebarEnabledAtom = atomWithStorage<boolean>(
  "overview:unifiedEnabled",
  true,
  undefined,
  { getOnInit: true },
)

export const detailsSidebarOpenAtom = atomWithWindowStorage<boolean>(
  "overview:sidebarOpen",
  false,
  { getOnInit: true },
)

const detailsSidebarOpenByChatAtom = atomWithWindowStorage<Record<string, boolean>>(
  "overview:sidebarOpenByChat",
  {},
  { getOnInit: true },
)

export const detailsSidebarOpenAtomFamily = atomFamily((chatId: string) =>
  atom(
    (get) => get(detailsSidebarOpenByChatAtom)[chatId] ?? false,
    (get, set, isOpen: boolean) => {
      const current = get(detailsSidebarOpenByChatAtom)
      set(detailsSidebarOpenByChatAtom, { ...current, [chatId]: isOpen })
    },
  ),
)

export type DetailsSidebarTab = "details" | "files"

export const detailsSidebarTabAtom = atomWithWindowStorage<DetailsSidebarTab>(
  "overview:sidebarTab",
  "details",
  { getOnInit: true },
)

export const productMcpAuditOpenChatIdsAtom = atom<Set<string>>(new Set<string>())

export type OverviewSection = "info" | "plan" | "terminal" | "diff"

const DEFAULT_EXPANDED_SECTIONS: OverviewSection[] = ["info", "plan", "terminal"]

const sectionExpandStorageAtom = atomWithStorage<Record<string, OverviewSection[]>>(
  "overview:expandedSections",
  {},
  undefined,
  { getOnInit: true },
)

export const expandedSectionsAtomFamily = atomFamily((workspaceId: string) =>
  atom(
    (get) => get(sectionExpandStorageAtom)[workspaceId] ?? DEFAULT_EXPANDED_SECTIONS,
    (get, set, expandedSections: OverviewSection[]) => {
      const current = get(sectionExpandStorageAtom)
      set(sectionExpandStorageAtom, {
        ...current,
        [workspaceId]: expandedSections,
      })
    },
  ),
)

export const detailsSidebarWidthAtom = atomWithStorage<number>(
  "overview:sidebarWidth",
  500,
  undefined,
  { getOnInit: true },
)

export const focusedSectionAtom = atom<OverviewSection | null>(null)

export interface PlanContentCache {
  content: string
  planPath: string
  isReady: boolean
}

const planContentCacheStorageAtom = atom<Record<string, PlanContentCache | null>>({})

export const planContentCacheAtomFamily = atomFamily((chatId: string) =>
  atom(
    (get) => get(planContentCacheStorageAtom)[chatId] ?? null,
    (get, set, cache: PlanContentCache | null) => {
      const current = get(planContentCacheStorageAtom)
      set(planContentCacheStorageAtom, {
        ...current,
        [chatId]: cache,
      })
    },
  ),
)

const fileTreeExpandedStorageAtom = atomWithStorage<Record<string, string[]>>(
  "overview:fileTreeExpanded",
  {},
  undefined,
  { getOnInit: true },
)

export const fileTreeExpandedAtomFamily = atomFamily((worktreePath: string) =>
  atom(
    (get): string[] | null => {
      const stored = get(fileTreeExpandedStorageAtom)[worktreePath]
      return stored ?? null
    },
    (get, set, paths: string[]) => {
      const current = get(fileTreeExpandedStorageAtom)
      set(fileTreeExpandedStorageAtom, {
        ...current,
        [worktreePath]: paths,
      })
    },
  ),
)
