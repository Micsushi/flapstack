import { atom } from "jotai"
import { atomFamily, atomWithStorage } from "jotai/utils"
import type { AgentInputRequest } from "../../../../shared/agent-input"
import { atomWithWindowStorage } from "../../../lib/window-storage"
import {
  CLAUDE_MODEL_ID_MAP,
  CURSOR_MODELS,
  DEFAULT_CLAUDE_EFFORT,
  DEFAULT_CLAUDE_MODEL_ID,
  DEFAULT_CODEX_MODEL_ID,
  DEFAULT_CODEX_REASONING,
  DEFAULT_CURSOR_MODEL_ID,
  DEFAULT_OPENCODE_MODELS,
  type ClaudeEffortLevel,
  type CodexReasoningLevel,
  type ReasoningEffort,
} from "../../../../shared/model-catalog"
import type { FileMentionOption } from "../mentions/agents-mentions-editor"
import { CHAT_ROLES, normalizeChatMode, type ChatMode } from "../../../../shared/chat-mode"
import { DEFAULT_AGENTS_SIDEBAR_WIDTH } from "../lib/sidebar-width"

export type AgentMode = ChatMode

export const AGENT_MODES: AgentMode[] = [...CHAT_ROLES]

export function getNextMode(current: AgentMode): AgentMode {
  const idx = AGENT_MODES.indexOf(current)
  return AGENT_MODES[(idx + 1) % AGENT_MODES.length]
}

export const selectedAgentChatIdAtom = atomWithWindowStorage<string | null>(
  "agents:selectedChatId",
  null,
  { getOnInit: true },
)

export const openAgentChatIdsAtom = atomWithWindowStorage<string[]>("agents:openChatIds", [], {
  getOnInit: true,
})

export const selectedChatIsRemoteAtom = atomWithWindowStorage<boolean>(
  "agents:selectedChatIsRemote",
  false,
  { getOnInit: true },
)

export const previousAgentChatIdAtom = atom<string | null>(null)

export const selectedDraftIdAtom = atom<string | null>(null)
export const newChatFormSessionAtom = atom<number>(0)

export const selectedTargetWorktreePathAtomFamily = atomFamily((subChatId: string) =>
  atom<string | null>(null),
)

export const showNewChatFormAtom = atom<boolean>(true)

export const suppressInputFocusAtom = atom<boolean>(false)

export const pendingMentionAtom = atom<FileMentionOption | null>(null)

const previewPathsStorageAtom = atomWithStorage<Record<string, string>>(
  "agents:previewPaths",
  {},
  undefined,
  { getOnInit: true },
)

export const previewPathAtomFamily = atomFamily((chatId: string) =>
  atom(
    (get) => get(previewPathsStorageAtom)[chatId] ?? "/",
    (get, set, newPath: string) => {
      const current = get(previewPathsStorageAtom)
      set(previewPathsStorageAtom, { ...current, [chatId]: newPath })
    },
  ),
)

const viewportModesStorageAtom = atomWithStorage<Record<string, "desktop" | "mobile">>(
  "agents:viewportModes",
  {},
  undefined,
  { getOnInit: true },
)

export const viewportModeAtomFamily = atomFamily((chatId: string) =>
  atom(
    (get) => get(viewportModesStorageAtom)[chatId] ?? "desktop",
    (get, set, newMode: "desktop" | "mobile") => {
      const current = get(viewportModesStorageAtom)
      set(viewportModesStorageAtom, { ...current, [chatId]: newMode })
    },
  ),
)

const previewScalesStorageAtom = atomWithStorage<Record<string, number>>(
  "agents:previewScales",
  {},
  undefined,
  { getOnInit: true },
)

export const previewScaleAtomFamily = atomFamily((chatId: string) =>
  atom(
    (get) => get(previewScalesStorageAtom)[chatId] ?? 100,
    (get, set, newScale: number) => {
      const current = get(previewScalesStorageAtom)
      set(previewScalesStorageAtom, { ...current, [chatId]: newScale })
    },
  ),
)

type MobileDeviceSettings = {
  width: number
  height: number
  preset: string
}

const mobileDevicesStorageAtom = atomWithStorage<Record<string, MobileDeviceSettings>>(
  "agents:mobileDevices",
  {},
  undefined,
  { getOnInit: true },
)

export const mobileDeviceAtomFamily = atomFamily((chatId: string) =>
  atom(
    (get) =>
      get(mobileDevicesStorageAtom)[chatId] ?? {
        width: 393,
        height: 852,
        preset: "iPhone 16",
      },
    (get, set, newDevice: MobileDeviceSettings) => {
      const current = get(mobileDevicesStorageAtom)
      set(mobileDevicesStorageAtom, { ...current, [chatId]: newDevice })
    },
  ),
)

export const loadingSubChatsAtom = atom<Map<string, string>>(new Map())

export const setLoading = (
  setter: (fn: (prev: Map<string, string>) => Map<string, string>) => void,
  subChatId: string,
  parentChatId: string,
) => {
  setter((prev) => {
    if (prev.get(subChatId) === parentChatId) return prev
    const next = new Map(prev)
    next.set(subChatId, parentChatId)
    return next
  })
}

export const clearLoading = (
  setter: (fn: (prev: Map<string, string>) => Map<string, string>) => void,
  subChatId: string,
) => {
  setter((prev) => {
    if (!prev.has(subChatId)) return prev
    const next = new Map(prev)
    next.delete(subChatId)
    return next
  })
}

export type SavedRepo = {
  id: string
  name: string
  full_name: string
  sandbox_status?: "not_setup" | "in_progress" | "ready" | "error"
  installation_id?: string
  isPublicImport?: boolean
} | null

export const lastSelectedRepoAtom = atomWithStorage<SavedRepo>(
  "agents:lastSelectedRepo",
  null,
  undefined,
  { getOnInit: true },
)

export type SelectedProject = {
  id: string
  name: string
  path: string
  gitRemoteUrl?: string | null
  gitProvider?: "github" | "gitlab" | "bitbucket" | null
  gitOwner?: string | null
  gitRepo?: string | null
} | null

export const selectedProjectAtom = atomWithWindowStorage<SelectedProject>(
  "agents:selectedProject",
  null,
  { getOnInit: true },
)

export const lastMessagedProjectIdAtom = atomWithStorage<string | null>(
  "agents:lastMessagedProjectId",
  null,
  undefined,
  { getOnInit: true },
)

export type SelectedChatScope =
  | { type: "global"; id: "global"; name: string }
  | { type: "project"; id: string; name: string }
  | { type: "task"; id: string; name: string; projectId: string; projectName?: string | null }
  | null

export const selectedChatScopeAtom = atomWithWindowStorage<SelectedChatScope>(
  "agents:selectedChatScope",
  { type: "global", id: "global", name: "Global chats" },
  { getOnInit: true },
)

export const lastSelectedAgentIdAtom = atomWithStorage<string>(
  "agents:lastSelectedAgentId",
  "codex",
  undefined,
  { getOnInit: true },
)

export const lastSelectedModelIdAtom = atomWithStorage<string>(
  "agents:lastSelectedModelId",
  DEFAULT_CLAUDE_MODEL_ID,
  undefined,
  { getOnInit: true },
)

export type ClaudeEffortPreference = ClaudeEffortLevel

export const lastSelectedClaudeEffortAtom = atomWithStorage<ClaudeEffortPreference>(
  "agents:lastSelectedClaudeEffort",
  DEFAULT_CLAUDE_EFFORT,
  undefined,
  { getOnInit: true },
)

const storedCodexModelIdAtom = atomWithStorage<string>(
  "agents:lastSelectedCodexModelId",
  DEFAULT_CODEX_MODEL_ID,
  undefined,
  { getOnInit: true },
)

export const lastSelectedCodexModelIdAtom = atom(
  (get) => {
    const model = get(storedCodexModelIdAtom)
    return model === "gpt-5.5" ? DEFAULT_CODEX_MODEL_ID : model
  },
  (_get, set, model: string) => set(storedCodexModelIdAtom, model),
)

export type CodexReasoningPreference = CodexReasoningLevel

export const lastSelectedCodexReasoningAtom = atomWithStorage<CodexReasoningPreference>(
  "agents:lastSelectedCodexThinking",
  DEFAULT_CODEX_REASONING,
  undefined,
  { getOnInit: true },
)

export const lastSelectedCodexFastModeAtom = atomWithStorage<boolean>(
  "agents:lastSelectedCodexFastMode",
  false,
  undefined,
  { getOnInit: true },
)

export const lastSelectedReasoningEnabledAtom = atomWithStorage<boolean>(
  "agents:lastSelectedReasoningEnabled",
  true,
  undefined,
  { getOnInit: true },
)

const subChatReasoningEnabledStorageAtom = atomWithStorage<Record<string, boolean>>(
  "agents:subChatReasoningEnabled",
  {},
  undefined,
  { getOnInit: true },
)

export const subChatReasoningEnabledAtomFamily = atomFamily((subChatId: string) =>
  atom(
    (get) =>
      (subChatId ? get(subChatReasoningEnabledStorageAtom)[subChatId] : undefined) ??
      get(lastSelectedReasoningEnabledAtom),
    (get, set, enabled: boolean) => {
      if (!subChatId) {
        set(lastSelectedReasoningEnabledAtom, enabled)
        return
      }
      set(subChatReasoningEnabledStorageAtom, {
        ...get(subChatReasoningEnabledStorageAtom),
        [subChatId]: enabled,
      })
    },
  ),
)

export type OpencodeProviderPreference = "openrouter" | "nanogpt"

export const enabledOpencodeModelsAtom = atomWithStorage<
  Record<OpencodeProviderPreference, string[]>
>(
  "agents:enabledOpencodeModels",
  {
    openrouter: DEFAULT_OPENCODE_MODELS.openrouter.map((model) => model.id),
    nanogpt: DEFAULT_OPENCODE_MODELS.nanogpt.map((model) => model.id),
  },
  undefined,
  { getOnInit: true },
)

export const lastSelectedOpencodeModelsAtom = atomWithStorage<
  Record<OpencodeProviderPreference, string>
>(
  "agents:lastSelectedOpencodeModels",
  {
    openrouter: DEFAULT_OPENCODE_MODELS.openrouter[0].id,
    nanogpt: DEFAULT_OPENCODE_MODELS.nanogpt[0].id,
  },
  undefined,
  { getOnInit: true },
)

const subChatOpencodeModelsStorageAtom = atomWithStorage<
  Record<string, Partial<Record<OpencodeProviderPreference, string>>>
>("agents:subChatOpencodeModels", {}, undefined, { getOnInit: true })

export const subChatOpencodeModelsAtomFamily = atomFamily((subChatId: string) =>
  atom(
    (get) => ({
      ...get(lastSelectedOpencodeModelsAtom),
      ...(subChatId ? get(subChatOpencodeModelsStorageAtom)[subChatId] : {}),
    }),
    (get, set, models: Partial<Record<OpencodeProviderPreference, string>>) => {
      if (!subChatId) {
        set(lastSelectedOpencodeModelsAtom, { ...get(lastSelectedOpencodeModelsAtom), ...models })
        return
      }
      set(subChatOpencodeModelsStorageAtom, {
        ...get(subChatOpencodeModelsStorageAtom),
        [subChatId]: { ...get(subChatOpencodeModelsStorageAtom)[subChatId], ...models },
      })
    },
  ),
)

const subChatModelIdsStorageAtom = atomWithStorage<Record<string, string>>(
  "agents:subChatModelIds",
  {},
  undefined,
  { getOnInit: true },
)

const subChatClaudeEffortStorageAtom = atomWithStorage<Record<string, ClaudeEffortPreference>>(
  "agents:subChatClaudeEffort",
  {},
  undefined,
  { getOnInit: true },
)

export const subChatClaudeEffortAtomFamily = atomFamily((subChatId: string) =>
  atom(
    (get) => {
      if (!subChatId) return get(lastSelectedClaudeEffortAtom)
      return get(subChatClaudeEffortStorageAtom)[subChatId] ?? get(lastSelectedClaudeEffortAtom)
    },
    (get, set, newEffort: ClaudeEffortPreference) => {
      if (!subChatId) {
        set(lastSelectedClaudeEffortAtom, newEffort)
        return
      }
      const current = get(subChatClaudeEffortStorageAtom)
      set(subChatClaudeEffortStorageAtom, { ...current, [subChatId]: newEffort })
    },
  ),
)

export const subChatModelIdAtomFamily = atomFamily((subChatId: string) =>
  atom(
    (get) => {
      if (!subChatId) return get(lastSelectedModelIdAtom)
      return get(subChatModelIdsStorageAtom)[subChatId] ?? get(lastSelectedModelIdAtom)
    },
    (get, set, newModelId: string) => {
      if (!subChatId) {
        set(lastSelectedModelIdAtom, newModelId)
        return
      }
      const current = get(subChatModelIdsStorageAtom)
      if (current[subChatId] === newModelId) return
      set(subChatModelIdsStorageAtom, { ...current, [subChatId]: newModelId })
    },
  ),
)

const subChatCodexModelIdsStorageAtom = atomWithStorage<Record<string, string>>(
  "agents:subChatCodexModelIds",
  {},
  undefined,
  { getOnInit: true },
)

export const initializeSubChatModelAtom = atom(
  null,
  (
    get,
    set,
    input: {
      subChatId: string
      harness: "codex" | "claude-code"
      model: string | null | undefined
      parentHarness?: string
      parentModel?: string | null
      lastRunSelection?: {
        model: string | null
        effort: string | null
        reasoningDisplay: boolean | null
      }
    },
  ) => {
    if (!input.subChatId) return
    const saved = input.lastRunSelection
    const model =
      input.model ||
      (input.parentHarness === input.harness ? input.parentModel : null) ||
      saved?.model
    const display = get(subChatReasoningEnabledStorageAtom)
    if (typeof saved?.reasoningDisplay === "boolean" && display[input.subChatId] === undefined) {
      set(subChatReasoningEnabledAtomFamily(input.subChatId), saved.reasoningDisplay)
    }
    if (input.harness === "claude-code") {
      if (model && get(subChatModelIdsStorageAtom)[input.subChatId] === undefined) {
        const uiModel =
          Object.keys(CLAUDE_MODEL_ID_MAP).find((id) => CLAUDE_MODEL_ID_MAP[id] === model) ?? model
        set(subChatModelIdAtomFamily(input.subChatId), uiModel)
      }
      const effort = saved?.effort
      if (
        effort &&
        ["low", "medium", "high", "xhigh", "max"].includes(effort) &&
        get(subChatClaudeEffortStorageAtom)[input.subChatId] === undefined
      ) {
        set(subChatClaudeEffortAtomFamily(input.subChatId), effort as ClaudeEffortPreference)
      }
      return
    }
    if (!model) return
    const current = get(subChatCodexModelIdsStorageAtom)
    const [modelId, explicitEffort] = model.split("/")
    if (current[input.subChatId] === undefined || current[input.subChatId] === "gpt-5.5") {
      set(
        subChatCodexModelIdAtomFamily(input.subChatId),
        modelId === "gpt-5.5" ? DEFAULT_CODEX_MODEL_ID : modelId,
      )
    }
    const effort = explicitEffort || saved?.effort
    if (effort && ["none", "low", "medium", "high", "xhigh", "max", "ultra"].includes(effort)) {
      const reasoning = get(subChatCodexReasoningStorageAtom)
      if (reasoning[input.subChatId] === undefined) {
        set(subChatCodexReasoningStorageAtom, {
          ...reasoning,
          [input.subChatId]: effort as CodexReasoningPreference,
        })
      }
    }
  },
)

export const subChatCodexModelIdAtomFamily = atomFamily((subChatId: string) =>
  atom(
    (get) => {
      const stored =
        get(subChatCodexModelIdsStorageAtom)[subChatId] ?? get(lastSelectedCodexModelIdAtom)
      return stored === "gpt-5.5" ? DEFAULT_CODEX_MODEL_ID : stored
    },
    (get, set, newModelId: string) => {
      if (!subChatId) {
        set(lastSelectedCodexModelIdAtom, newModelId)
        return
      }
      const current = get(subChatCodexModelIdsStorageAtom)
      if (current[subChatId] === newModelId) return
      set(subChatCodexModelIdsStorageAtom, { ...current, [subChatId]: newModelId })
    },
  ),
)

export const antigravityModelSelectionsAtom = atomWithStorage<Record<string, string>>(
  "agents:antigravityModels",
  {},
  undefined,
  { getOnInit: true },
)
export const antigravityEffortSelectionsAtom = atomWithStorage<Record<string, ReasoningEffort>>(
  "agents:antigravityEfforts",
  {},
  undefined,
  { getOnInit: true },
)

export const lastSelectedCursorModelIdAtom = atomWithStorage<string>(
  "agents:lastSelectedCursorModelId",
  DEFAULT_CURSOR_MODEL_ID,
  undefined,
  { getOnInit: true },
)

export const enabledCursorModelsAtom = atomWithStorage<string[]>(
  "agents:enabledCursorModels",
  CURSOR_MODELS.map((model) => model.id),
  undefined,
  { getOnInit: true },
)

const subChatCursorModelIdsStorageAtom = atomWithStorage<Record<string, string>>(
  "agents:subChatCursorModelIds",
  {},
  undefined,
  { getOnInit: true },
)

export const subChatCursorModelIdAtomFamily = atomFamily((subChatId: string) =>
  atom(
    (get) => {
      if (!subChatId) return get(lastSelectedCursorModelIdAtom)
      return get(subChatCursorModelIdsStorageAtom)[subChatId] ?? get(lastSelectedCursorModelIdAtom)
    },
    (get, set, newModelId: string) => {
      if (!subChatId) {
        set(lastSelectedCursorModelIdAtom, newModelId)
        return
      }
      const current = get(subChatCursorModelIdsStorageAtom)
      if (current[subChatId] === newModelId) return
      set(subChatCursorModelIdsStorageAtom, { ...current, [subChatId]: newModelId })
    },
  ),
)

const subChatCodexReasoningStorageAtom = atomWithStorage<Record<string, CodexReasoningPreference>>(
  "agents:subChatCodexThinking",
  {},
  undefined,
  { getOnInit: true },
)

export const subChatCodexReasoningAtomFamily = atomFamily((subChatId: string) =>
  atom(
    (get) => {
      if (!subChatId) return get(lastSelectedCodexReasoningAtom)
      return get(subChatCodexReasoningStorageAtom)[subChatId] ?? get(lastSelectedCodexReasoningAtom)
    },
    (get, set, newReasoning: CodexReasoningPreference) => {
      if (!subChatId) {
        set(lastSelectedCodexReasoningAtom, newReasoning)
        return
      }
      const current = get(subChatCodexReasoningStorageAtom)
      if (current[subChatId] === newReasoning) return
      set(subChatCodexReasoningStorageAtom, { ...current, [subChatId]: newReasoning })
    },
  ),
)

const subChatCodexFastModeStorageAtom = atomWithStorage<Record<string, boolean>>(
  "agents:subChatCodexFastMode",
  {},
  undefined,
  { getOnInit: true },
)

export const subChatCodexFastModeAtomFamily = atomFamily((subChatId: string) =>
  atom(
    (get) => {
      if (!subChatId) return get(lastSelectedCodexFastModeAtom)
      return get(subChatCodexFastModeStorageAtom)[subChatId] ?? get(lastSelectedCodexFastModeAtom)
    },
    (get, set, enabled: boolean) => {
      if (!subChatId) {
        set(lastSelectedCodexFastModeAtom, enabled)
        return
      }
      const current = get(subChatCodexFastModeStorageAtom)
      if (current[subChatId] === enabled) return
      set(subChatCodexFastModeStorageAtom, { ...current, [subChatId]: enabled })
    },
  ),
)

const subChatModesStorageAtom = atomWithStorage<Record<string, AgentMode>>(
  "agents:subChatModes",
  {},
  undefined,
  { getOnInit: true },
)

export const subChatModeAtomFamily = atomFamily((subChatId: string) =>
  atom(
    (get) => normalizeChatMode(get(subChatModesStorageAtom)[subChatId]),
    (get, set, newMode: AgentMode) => {
      const current = get(subChatModesStorageAtom)
      set(subChatModesStorageAtom, { ...current, [subChatId]: newMode })
    },
  ),
)

export const MODEL_ID_MAP = CLAUDE_MODEL_ID_MAP

export function claudeModelForLaunch(modelId: string): string {
  return Object.hasOwn(MODEL_ID_MAP, modelId)
    ? MODEL_ID_MAP[modelId]!
    : modelId || DEFAULT_CLAUDE_MODEL_ID
}

export const agentsSidebarOpenAtom = atomWithWindowStorage<boolean>("agents-sidebar-open", true, {
  getOnInit: true,
})

export const agentsSidebarWidthAtom = atomWithStorage<number>(
  "agents-sidebar-width",
  DEFAULT_AGENTS_SIDEBAR_WIDTH,
  undefined,
  { getOnInit: true },
)

export const agentsPreviewSidebarWidthAtom = atomWithStorage<number>(
  "agents-preview-sidebar-width",
  500,
  undefined,
  { getOnInit: true },
)

export const agentsPreviewSidebarOpenAtom = atomWithWindowStorage<boolean>(
  "agents-preview-sidebar-open",
  true,
  { getOnInit: true },
)

const agentsPreviewSidebarOpenByChatAtom = atomWithWindowStorage<Record<string, boolean>>(
  "agents-preview-sidebar-open-by-chat",
  {},
  { getOnInit: true },
)

export const agentsPreviewSidebarOpenAtomFamily = atomFamily((chatId: string) =>
  atom(
    (get) => get(agentsPreviewSidebarOpenByChatAtom)[chatId] ?? false,
    (get, set, isOpen: boolean) => {
      const current = get(agentsPreviewSidebarOpenByChatAtom)
      set(agentsPreviewSidebarOpenByChatAtom, { ...current, [chatId]: isOpen })
    },
  ),
)

export const agentsDiffSidebarWidthAtom = atomWithStorage<number>(
  "agents-diff-sidebar-width",
  800,
  undefined,
  { getOnInit: true },
)

export const agentsChangesPanelWidthAtom = atomWithStorage<number>(
  "agents-changes-panel-width",
  280,
  undefined,
  { getOnInit: true },
)

export const agentsChangesPanelCollapsedAtom = atomWithStorage<boolean>(
  "agents-changes-panel-collapsed",
  true,
  undefined,
  { getOnInit: true },
)

export type DiffViewDisplayMode = "side-peek" | "center-peek" | "full-page"

export const diffViewDisplayModeAtom = atomWithStorage<DiffViewDisplayMode>(
  "agents:diffViewDisplayMode",
  "center-peek",
  undefined,
  { getOnInit: true },
)

const diffSidebarOpenStorageAtom = atomWithWindowStorage<Record<string, boolean>>(
  "agents:diffSidebarOpen",
  {},
  { getOnInit: true },
)

const diffSidebarOpenRuntimeAtom = atom<Record<string, boolean>>({})

export const diffSidebarOpenAtomFamily = atomFamily((chatId: string) =>
  atom(
    (get) => {
      const displayMode = get(diffViewDisplayModeAtom)
      const runtimeOpen = get(diffSidebarOpenRuntimeAtom)[chatId]

      if (runtimeOpen !== undefined) {
        return runtimeOpen
      }

      if (displayMode !== "side-peek") {
        return false
      }
      return get(diffSidebarOpenStorageAtom)[chatId] ?? false
    },
    (get, set, isOpen: boolean) => {
      const currentRuntime = get(diffSidebarOpenRuntimeAtom)
      set(diffSidebarOpenRuntimeAtom, { ...currentRuntime, [chatId]: isOpen })

      const current = get(diffSidebarOpenStorageAtom)
      set(diffSidebarOpenStorageAtom, { ...current, [chatId]: isOpen })
    },
  ),
)

export const agentsDiffSidebarOpenAtom = atomWithWindowStorage<boolean>(
  "agents-diff-sidebar-open",
  false,
  { getOnInit: true },
)

export const agentsFocusedDiffFileAtom = atom<string | null>(null)

const diffFilesCollapsedStorageAtom = atom<Record<string, Record<string, boolean>>>({})

export const diffFilesCollapsedAtomFamily = atomFamily((chatId: string) =>
  atom(
    (get) => get(diffFilesCollapsedStorageAtom)[chatId] ?? {},
    (get, set, collapsed: Record<string, boolean>) => {
      const current = get(diffFilesCollapsedStorageAtom)
      set(diffFilesCollapsedStorageAtom, { ...current, [chatId]: collapsed })
    },
  ),
)

export function getDefaultRatios(n: number): number[] {
  if (n <= 0) return []
  return Array(n).fill(1 / n) as number[]
}

export function addPaneRatio(ratios: number[]): number[] {
  const n = ratios.length + 1
  const scale = (n - 1) / n
  return [...ratios.map((r) => r * scale), 1 / n]
}

export function removePaneRatio(ratios: number[], removeIdx: number): number[] {
  if (removeIdx < 0 || removeIdx >= ratios.length) return getDefaultRatios(ratios.length)
  const removed = ratios[removeIdx]!
  const rest = ratios.filter((_, i) => i !== removeIdx)
  if (rest.length === 0) return []
  const sum = rest.reduce((a, b) => a + b, 0)
  if (sum === 0) return getDefaultRatios(rest.length)
  const result = rest.map((r) => r + (r / sum) * removed)
  const total = result.reduce((a, b) => a + b, 0)
  return total > 0 ? result.map((r) => r / total) : getDefaultRatios(rest.length)
}

export const SUBCHATS_SIDEBAR_PANEL_ENABLED = false

export const agentsSubChatsSidebarModeAtom = atomWithWindowStorage<"tabs" | "sidebar">(
  "agents-subchats-mode",
  "tabs",
  { getOnInit: true },
)

export const agentsSubChatsSidebarWidthAtom = atomWithStorage<number>(
  "agents-subchats-sidebar-width",
  200,
  undefined,
  { getOnInit: true },
)

export const agentsUnseenChangesAtom = atom<Set<string>>(new Set<string>())
export const seenChatAttentionAtom = atomWithStorage<string[]>(
  "agents:seen-chat-attention",
  [],
  undefined,
  { getOnInit: true },
)

interface TodoItem {
  content: string
  status: "pending" | "in_progress" | "completed"
  activeForm?: string
}

interface TodoState {
  todos: TodoItem[]
  creationToolCallId: string | null
}

const allTodosStorageAtom = atom<Record<string, TodoState>>({})

export const currentTodosAtomFamily = atomFamily((subChatId: string) =>
  atom(
    (get) => get(allTodosStorageAtom)[subChatId] ?? { todos: [], creationToolCallId: null },
    (get, set, newState: TodoState) => {
      const current = get(allTodosStorageAtom)
      set(allTodosStorageAtom, { ...current, [subChatId]: newState })
    },
  ),
)

export interface TaskToolItem {
  id: string
  subject: string
  description?: string
  activeForm?: string
  status: "pending" | "in_progress" | "completed"
}

interface TaskToolState {
  tasks: TaskToolItem[]
}

const allTaskToolsStorageAtom = atom<Record<string, TaskToolState>>({})

export const currentTaskToolsAtomFamily = atomFamily((subChatId: string) =>
  atom(
    (get) => get(allTaskToolsStorageAtom)[subChatId] ?? { tasks: [] },
    (get, set, newState: TaskToolState) => {
      const current = get(allTaskToolsStorageAtom)
      set(allTaskToolsStorageAtom, { ...current, [subChatId]: newState })
    },
  ),
)

export const agentsSubChatUnseenChangesAtom = atom<Set<string>>(new Set<string>())

export const archivePopoverOpenAtom = atom<boolean>(false)

export const archiveSearchQueryAtom = atom<string>("")

export const archiveRepositoryFilterAtom = atom<string | null>(null)

export const lastChatModesAtom = atom<Map<string, AgentMode>>(new Map<string, AgentMode>())

export type AgentsMobileViewMode = "chats" | "chat" | "preview" | "diff" | "terminal"
export const agentsMobileViewModeAtom = atom<AgentsMobileViewMode>("chat")

export interface AgentsDebugMode {
  enabled: boolean
  simulateNoTeams: boolean
  simulateNoRepos: boolean
  simulateNoReadyRepos: boolean
  resetOnboarding: boolean
  bypassConnections: boolean
  forceStep: "workspace" | "profile" | "claude-code" | "github" | "discord" | null
  simulateCompleted: boolean
}

export const agentsDebugModeAtom = atomWithStorage<AgentsDebugMode>(
  "agents:debugMode",
  {
    enabled: false,
    simulateNoTeams: false,
    simulateNoRepos: false,
    simulateNoReadyRepos: false,
    resetOnboarding: false,
    bypassConnections: false,
    forceStep: null,
    simulateCompleted: false,
  },
  undefined,
  { getOnInit: true },
)

export interface SubChatFileChange {
  filePath: string
  displayPath: string
  additions: number
  deletions: number
}

export const subChatFilesAtom = atom<Map<string, SubChatFileChange[]>>(new Map())

export const subChatToChatMapAtom = atom<Map<string, string>>(new Map())

export const filteredDiffFilesAtom = atom<string[] | null>(null)

export const selectedDiffFilePathAtom = atom<string | null>(null)

export const isCreatingPrAtom = atom<boolean>(false)

export const filteredSubChatIdAtom = atom<string | null>(null)

export type SelectedCommit = {
  hash: string
  shortHash: string
  message: string
  description?: string
  author?: string
  date?: Date
} | null
export const selectedCommitAtom = atom<SelectedCommit>(null)

export const diffActiveTabAtom = atom<"changes" | "history">("changes")

export const pendingPrMessageAtom = atom<{ message: string; subChatId: string } | null>(null)

export const pendingReviewMessageAtom = atom<{ message: string; subChatId: string } | null>(null)

export const pendingConflictResolutionMessageAtom = atom<{
  message: string
  subChatId: string
} | null>(null)

export type PendingAuthRetryMessage = {
  subChatId: string
  provider: "claude-code" | "codex" | "cursor-agent" | "openrouter" | "nanogpt"
  prompt: string
  images?: Array<{
    base64Data: string
    mediaType: string
    filename?: string
  }>
  readyToRetry: boolean
}
export const pendingAuthRetryMessageAtom = atom<PendingAuthRetryMessage | null>(null)

export interface PendingChatHistory {
  subChatId: string
  file: {
    id: string
    filePath: string
    filename: string
    size: number
    preview: string
    createdAt: Date
    kind: "chatHistory"
  }
}
export const pendingChatHistoryAtom = atom<PendingChatHistory | null>(null)

export type WorkMode = "local" | "worktree"
export const lastSelectedWorkModeAtom = atomWithStorage<WorkMode>(
  "agents:lastSelectedWorkMode:v2",
  "local",
  undefined,
  { getOnInit: true },
)

const lastSelectedBranchesStorage = {
  getItem: (
    key: string,
    initialValue: Record<string, { name: string; type: "local" | "remote" }>,
  ) => {
    const storedValue = localStorage.getItem(key)
    if (!storedValue) return initialValue

    try {
      const parsed = JSON.parse(storedValue)

      const migrated: Record<string, { name: string; type: "local" | "remote" }> = {}
      for (const [projectId, value] of Object.entries(parsed)) {
        if (typeof value === "string") {
          migrated[projectId] = { name: value, type: "local" }
        } else if (value && typeof value === "object" && "name" in value && "type" in value) {
          migrated[projectId] = value as { name: string; type: "local" | "remote" }
        }
      }

      if (Object.keys(migrated).length > 0) {
        localStorage.setItem(key, JSON.stringify(migrated))
      }

      return migrated
    } catch {
      return initialValue
    }
  },
  setItem: (key: string, value: Record<string, { name: string; type: "local" | "remote" }>) => {
    localStorage.setItem(key, JSON.stringify(value))
  },
  removeItem: (key: string) => {
    localStorage.removeItem(key)
  },
}

export const lastSelectedBranchesAtom = atomWithStorage<
  Record<string, { name: string; type: "local" | "remote" }>
>("agents:lastSelectedBranches", {}, lastSelectedBranchesStorage, { getOnInit: true })

export const compactingSubChatsAtom = atom<Set<string>>(new Set<string>())

export const justCreatedIdsAtom = atom<Set<string>>(new Set<string>())
export const pendingInitialGenerationIdsAtom = atom<Set<string>>(new Set<string>())

export const QUESTIONS_SKIPPED_MESSAGE = "User skipped questions - proceed with defaults"
export const QUESTIONS_TIMED_OUT_MESSAGE = "Timed out"

export type PendingUserQuestion = {
  subChatId: string
  parentChatId: string
  toolUseId: string
  request?: AgentInputRequest
  requestRevision?: number
  questions: Array<{
    id: string
    question: string
    header: string
    options: Array<{ id: string; label: string; description: string }>
    multiSelect: boolean
    allowCustom: boolean
  }>
}
export const pendingUserQuestionsAtom = atom<Map<string, PendingUserQuestion>>(new Map())

export type PendingUserQuestions = PendingUserQuestion

export const expiredUserQuestionsAtom = atom<Map<string, PendingUserQuestion>>(new Map())

export const pendingPlanApprovalsAtom = atom<Map<string, { parentChatId: string; planId: string }>>(
  new Map(),
)

export const pendingBuildPlanSubChatIdAtom = atom<string | null>(null)

export const askUserQuestionResultsAtom = atom<Map<string, unknown>>(new Map())

export type UndoItem =
  | {
      type: "workspace"
      chatId: string
      timeoutId: ReturnType<typeof setTimeout>
      isRemote?: boolean
    }
  | { type: "subchat"; subChatId: string; chatId: string; timeoutId: ReturnType<typeof setTimeout> }
  | { type: "project"; projectId: string; timeoutId: ReturnType<typeof setTimeout> }
  | { type: "task"; taskId: string; timeoutId: ReturnType<typeof setTimeout> }

export const undoStackAtom = atom<UndoItem[]>([])

export type ViewedFileState = {
  viewed: boolean
  contentHash: string
}

const viewedFilesStorageAtom = atomWithStorage<Record<string, Record<string, ViewedFileState>>>(
  "agents:viewedFiles",
  {},
  undefined,
  { getOnInit: true },
)

export const viewedFilesAtomFamily = atomFamily((chatId: string) =>
  atom(
    (get) => get(viewedFilesStorageAtom)[chatId] ?? {},
    (get, set, newState: Record<string, ViewedFileState>) => {
      const current = get(viewedFilesStorageAtom)
      set(viewedFilesStorageAtom, { ...current, [chatId]: newState })
    },
  ),
)

export const openLocallyChatIdAtom = atom<string | null>(null)

export const agentsPlanSidebarWidthAtom = atomWithStorage<number>(
  "agents-plan-sidebar-width",
  500,
  undefined,
  { getOnInit: true },
)

const planSidebarOpenStorageAtom = atomWithWindowStorage<Record<string, boolean>>(
  "agents:planSidebarOpen",
  {},
  { getOnInit: true },
)

export const planSidebarOpenAtomFamily = atomFamily((chatId: string) =>
  atom(
    (get) => get(planSidebarOpenStorageAtom)[chatId] ?? false,
    (get, set, isOpen: boolean) => {
      const current = get(planSidebarOpenStorageAtom)
      set(planSidebarOpenStorageAtom, { ...current, [chatId]: isOpen })
    },
  ),
)

const currentPlanPathStorageAtom = atom<Record<string, string | null>>({})

export const currentPlanPathAtomFamily = atomFamily((chatId: string) =>
  atom(
    (get) => get(currentPlanPathStorageAtom)[chatId] ?? null,
    (get, set, planPath: string | null) => {
      const current = get(currentPlanPathStorageAtom)
      set(currentPlanPathStorageAtom, { ...current, [chatId]: planPath })
    },
  ),
)

const planEditRefetchTriggerStorageAtom = atom<Record<string, number>>({})

export const planEditRefetchTriggerAtomFamily = atomFamily((chatId: string) =>
  atom(
    (get) => get(planEditRefetchTriggerStorageAtom)[chatId] ?? 0,
    (get, set) => {
      const current = get(planEditRefetchTriggerStorageAtom)
      const currentValue = current[chatId] ?? 0
      set(planEditRefetchTriggerStorageAtom, { ...current, [chatId]: currentValue + 1 })
    },
  ),
)

export interface CachedParsedDiffFile {
  key: string
  oldPath: string
  newPath: string
  diffText: string
  isBinary: boolean
  additions: number
  deletions: number
  isValid: boolean
  fileLang: string | null
  isNewFile: boolean
  isDeletedFile: boolean
}

export interface DiffStatsCache {
  fileCount: number
  additions: number
  deletions: number
  isLoading: boolean
  hasChanges: boolean
}

export interface WorkspaceDiffCache {
  parsedFileDiffs: CachedParsedDiffFile[] | null
  diffStats: DiffStatsCache
  prefetchedFileContents: Record<string, string>
  diffContent: string | null
}

const DEFAULT_DIFF_STATS: DiffStatsCache = {
  fileCount: 0,
  additions: 0,
  deletions: 0,
  isLoading: true,
  hasChanges: false,
}

const workspaceDiffCacheStorageAtom = atom<Record<string, WorkspaceDiffCache>>({})

const DEFAULT_DIFF_CACHE: WorkspaceDiffCache = {
  parsedFileDiffs: null,
  diffStats: DEFAULT_DIFF_STATS,
  prefetchedFileContents: {},
  diffContent: null,
}

const MAX_WORKSPACE_DIFF_CACHES = 4

export const workspaceDiffCacheAtomFamily = atomFamily((chatId: string) =>
  atom(
    (get) => get(workspaceDiffCacheStorageAtom)[chatId] ?? DEFAULT_DIFF_CACHE,
    (get, set, update: WorkspaceDiffCache | ((prev: WorkspaceDiffCache) => WorkspaceDiffCache)) => {
      const current = get(workspaceDiffCacheStorageAtom)
      const prevCache = current[chatId] ?? DEFAULT_DIFF_CACHE
      const newCache = typeof update === "function" ? update(prevCache) : update
      const next = { ...current }
      delete next[chatId]
      next[chatId] = newCache
      for (const cachedChatId of Object.keys(next).slice(0, -MAX_WORKSPACE_DIFF_CACHES)) {
        delete next[cachedChatId]
      }
      set(workspaceDiffCacheStorageAtom, next)
    },
  ),
)

export const showMessageJsonAtom = atomWithStorage<boolean>(
  "agents:showMessageJson",
  false,
  undefined,
  { getOnInit: true },
)

export const floatingUserMessagesAtom = atomWithStorage<boolean>(
  "agents:floatingUserMessages",
  true,
  undefined,
  { getOnInit: true },
)

export type DesktopView =
  | "orchestration-fleet"
  | "automations"
  | "automations-detail"
  | "inbox"
  | "settings"
  | "usage"
  | "tasks"
  | "records-yap"
  | "records-setups"
  | "plan"
  | "discussions"
  | "project-records"
  | "project-vault"
  | "saved-workspaces"
  | null
export const desktopViewAtom = atom<DesktopView>(null)

export const automationDetailIdAtom = atom<string | null>(null)

export type AutomationTemplateParams = {
  name: string
  platform: string
  trigger: string
  instructions: string
} | null
export const automationTemplateParamsAtom = atom<AutomationTemplateParams>(null)

export const inboxSelectedChatIdAtom = atom<string | null>(null)

export const agentsInboxSidebarWidthAtom = atomWithStorage<number>(
  "agents-inbox-sidebar-width",
  240,
  undefined,
  { getOnInit: true },
)

export type InboxMobileViewMode = "list" | "chat"
export const inboxMobileViewModeAtom = atom<InboxMobileViewMode>("list")

export const settingsMcpSidebarWidthAtom = atom(240)
export const settingsSkillsSidebarWidthAtom = atom(240)
export const settingsAgentsSidebarWidthAtom = atom(240)
export const settingsPluginsSidebarWidthAtom = atom(240)
export const settingsKeyboardSidebarWidthAtom = atom(240)
export const settingsProjectsSidebarWidthAtom = atom(240)

export type FileViewerDisplayMode = "side-peek" | "center-peek" | "full-page"

export const fileViewerDisplayModeAtom = atomWithStorage<FileViewerDisplayMode>(
  "agents:fileViewerDisplayMode",
  "side-peek",
  undefined,
  { getOnInit: true },
)

export const fileViewerSidebarWidthAtom = atomWithStorage<number>(
  "agents:fileViewerSidebarWidth",
  500,
  undefined,
  { getOnInit: true },
)

export const fileViewerWordWrapAtom = atomWithStorage<boolean>(
  "agents:fileViewerWordWrap",
  false,
  undefined,
  { getOnInit: true },
)

export const fileViewerMinimapAtom = atomWithStorage<boolean>(
  "agents:fileViewerMinimap",
  true,
  undefined,
  { getOnInit: true },
)

export const fileViewerLineNumbersAtom = atomWithStorage<boolean>(
  "agents:fileViewerLineNumbers",
  true,
  undefined,
  { getOnInit: true },
)

export const fileViewerStickyScrollAtom = atomWithStorage<boolean>(
  "agents:fileViewerStickyScroll",
  false,
  undefined,
  { getOnInit: true },
)

export type FileViewerWhitespace = "none" | "selection" | "all"
export const fileViewerWhitespaceAtom = atomWithStorage<FileViewerWhitespace>(
  "agents:fileViewerWhitespace",
  "selection",
  undefined,
  { getOnInit: true },
)

export const fileViewerBracketPairsAtom = atomWithStorage<boolean>(
  "agents:fileViewerBracketPairs",
  true,
  undefined,
  { getOnInit: true },
)

export const fileSearchDialogOpenAtom = atom<boolean>(false)

const fileViewerOpenStorageAtom = atom<Record<string, string | null>>({})

const MAX_RECENT_FILES = 50
export const recentlyOpenedFilesAtom = atom<string[]>([])

export const fileViewerOpenAtomFamily = atomFamily((chatId: string) =>
  atom(
    (get) => get(fileViewerOpenStorageAtom)[chatId] ?? null,
    (get, set, filePath: string | null) => {
      const current = get(fileViewerOpenStorageAtom)
      set(fileViewerOpenStorageAtom, { ...current, [chatId]: filePath })
      if (filePath) {
        const recent = get(recentlyOpenedFilesAtom)
        const filtered = recent.filter((p) => p !== filePath)
        set(recentlyOpenedFilesAtom, [filePath, ...filtered].slice(0, MAX_RECENT_FILES))
      }
    },
  ),
)
