import { atom } from "jotai"
import { recordAppAction } from "../app-action-history"
import { atomWithStorage } from "jotai/utils"
import { desktopViewAtom as _desktopViewAtom } from "../../features/agents/atoms"
import type { ChatTitleStyle } from "../../../shared/chat-metadata"
import type { CodexThreadVisibility } from "../../../shared/codex-thread-visibility"

export {
  selectedAgentChatIdAtom,
  subChatModeAtomFamily,
  lastSelectedModelIdAtom,
  lastSelectedAgentIdAtom,
  lastSelectedRepoAtom,
  selectedProjectAtom,
  agentsUnseenChangesAtom,
  agentsSubChatUnseenChangesAtom,
  loadingSubChatsAtom,
  setLoading,
  clearLoading,
  MODEL_ID_MAP,
  lastChatModesAtom,
  agentsSidebarOpenAtom,
  agentsSidebarWidthAtom,
  agentsSubChatsSidebarModeAtom,
  agentsSubChatsSidebarWidthAtom,
  previewPathAtomFamily,
  viewportModeAtomFamily,
  previewScaleAtomFamily,
  mobileDeviceAtomFamily,
  agentsPreviewSidebarWidthAtom,
  agentsPreviewSidebarOpenAtom,
  agentsDiffSidebarWidthAtom,
  agentsChangesPanelWidthAtom,
  agentsDiffSidebarOpenAtom,
  agentsFocusedDiffFileAtom,
  filteredDiffFilesAtom,
  subChatFilesAtom,
  archivePopoverOpenAtom,
  archiveSearchQueryAtom,
  archiveRepositoryFilterAtom,
  agentsMobileViewModeAtom,
  agentsDebugModeAtom,
  currentTodosAtomFamily,
  pendingUserQuestionsAtom,
  type SavedRepo,
  type SelectedProject,
  type AgentsMobileViewMode,
  type AgentsDebugMode,
  type SubChatFileChange,
  type AgentMode,
  AGENT_MODES,
  getNextMode,
  desktopViewAtom,
  automationDetailIdAtom,
  automationTemplateParamsAtom,
  inboxSelectedChatIdAtom,
  agentsInboxSidebarWidthAtom,
  inboxMobileViewModeAtom,
  type DesktopView,
  type AutomationTemplateParams,
  type InboxMobileViewMode,
} from "../../features/agents/atoms"

export const selectedTeamIdAtom = atomWithStorage<string | null>(
  "agents:selectedTeamId",
  null,
  undefined,
  { getOnInit: true },
)

export const createTeamDialogOpenAtom = atom<boolean>(false)

export const selectedAgentChatIdsAtom = atom<Set<string>>(new Set<string>())

export const isAgentMultiSelectModeAtom = atom((get) => {
  return get(selectedAgentChatIdsAtom).size > 0
})

export const selectedAgentChatsCountAtom = atom((get) => {
  return get(selectedAgentChatIdsAtom).size
})

export const toggleAgentChatSelectionAtom = atom(null, (get, set, chatId: string) => {
  const currentSet = get(selectedAgentChatIdsAtom)
  const newSet = new Set(currentSet)
  if (newSet.has(chatId)) {
    newSet.delete(chatId)
  } else {
    newSet.add(chatId)
  }
  set(selectedAgentChatIdsAtom, newSet)
})

export const selectAllAgentChatsAtom = atom(null, (_get, set, chatIds: string[]) => {
  set(selectedAgentChatIdsAtom, new Set(chatIds))
})

export const clearAgentChatSelectionAtom = atom(null, (_get, set) => {
  set(selectedAgentChatIdsAtom, new Set())
})

export const selectedSubChatIdsAtom = atom<Set<string>>(new Set<string>())

export const isSubChatMultiSelectModeAtom = atom((get) => {
  return get(selectedSubChatIdsAtom).size > 0
})

export const selectedSubChatsCountAtom = atom((get) => {
  return get(selectedSubChatIdsAtom).size
})

export const toggleSubChatSelectionAtom = atom(null, (get, set, subChatId: string) => {
  const currentSet = get(selectedSubChatIdsAtom)
  const newSet = new Set(currentSet)
  if (newSet.has(subChatId)) {
    newSet.delete(subChatId)
  } else {
    newSet.add(subChatId)
  }
  set(selectedSubChatIdsAtom, newSet)
})

export const selectAllSubChatsAtom = atom(null, (_get, set, subChatIds: string[]) => {
  set(selectedSubChatIdsAtom, new Set(subChatIds))
})

export const clearSubChatSelectionAtom = atom(null, (_get, set) => {
  set(selectedSubChatIdsAtom, new Set())
})

export type SettingsTab =
  | "profile"
  | "appearance"
  | "feature-visibility"
  | "preferences"
  | "permissions"
  | "models"
  | "runtimes"
  | "local-models"
  | "mobile-companion"
  | "coordination"
  | "agent-profiles"
  | "api-providers"
  | "voice"
  | "skills"
  | "agents"
  | "mcp"
  | "plugins"
  | "worktrees"
  | "projects"
  | "usage"
  | "portability"
  | "debug"
  | "beta"
  | "future"
  | "keyboard"
export const agentsSettingsDialogActiveTabAtom = atom<SettingsTab>("preferences")
export const settingsSearchQueryAtom = atom("")
export const settingsSearchTargetAtom = atom<string | null>(null)
export const featureVisibilityGuideRerunAtom = atom(false)
export const agentsSettingsDialogOpenAtom = atom(
  (get) => get(_desktopViewAtom) === "settings",
  (_get, set, open: boolean) => {
    set(_desktopViewAtom, open ? "settings" : null)
  },
)

export type CustomClaudeConfig = {
  model: string
  token: string
  baseUrl: string
}

export type ModelProfile = {
  id: string
  name: string
  config: CustomClaudeConfig
  isOffline?: boolean
}

export const selectedOllamaModelAtom = atomWithStorage<string | null>(
  "agents:selected-ollama-model",
  null,
  undefined,
  { getOnInit: true },
)

export const localModelEndpointAtom = atomWithStorage<string>(
  "agents:local-model-endpoint",
  "http://127.0.0.1:11434",
  undefined,
  { getOnInit: true },
)

export const selectedLocalModelIdAtom = atomWithStorage<string | null>(
  "agents:selected-local-model",
  null,
  undefined,
  { getOnInit: true },
)

export const getOfflineProfile = (modelName?: string | null): ModelProfile => ({
  id: "offline-ollama",
  name: "Offline (Ollama)",
  isOffline: true,
  config: {
    model: modelName || "qwen2.5-coder:7b",
    token: "ollama",
    baseUrl: "http://localhost:11434",
  },
})

export const OFFLINE_PROFILE: ModelProfile = {
  id: "offline-ollama",
  name: "Offline (Ollama)",
  isOffline: true,
  config: {
    model: "qwen2.5-coder:7b",
    token: "ollama",
    baseUrl: "http://localhost:11434",
  },
}

export const modelProfilesAtom = atomWithStorage<ModelProfile[]>(
  "agents:model-profiles",
  [OFFLINE_PROFILE],
  undefined,
  { getOnInit: true },
)

export const activeProfileIdAtom = atomWithStorage<string | null>(
  "agents:active-profile-id",
  null,
  undefined,
  { getOnInit: true },
)

export const autoOfflineModeAtom = atomWithStorage<boolean>(
  "agents:auto-offline-mode",
  true,
  undefined,
  { getOnInit: true },
)

export const simulateOfflineAtom = atomWithStorage<boolean>(
  "agents:simulate-offline",
  false,
  undefined,
  { getOnInit: true },
)

export const showOfflineModeFeaturesAtom = atomWithStorage<boolean>(
  "agents:show-offline-mode-features",
  false,
  undefined,
  { getOnInit: true },
)

export const networkOnlineAtom = atom<boolean>(true)

export const activeConfigAtom = atom((get) => {
  const activeProfileId = get(activeProfileIdAtom)
  const profiles = get(modelProfilesAtom)
  const networkOnline = get(networkOnlineAtom)
  const autoOffline = get(autoOfflineModeAtom)

  if (!networkOnline && autoOffline) {
    const offlineProfile = profiles.find((p) => p.isOffline)
    if (offlineProfile) {
      return offlineProfile.config
    }
  }

  if (activeProfileId) {
    const profile = profiles.find((p) => p.id === activeProfileId)
    if (profile) {
      return profile.config
    }
  }

  return undefined
})

export const reasoningOutputEnabledAtom = atomWithStorage<boolean>(
  "preferences:extended-thinking-enabled",
  true,
  undefined,
  { getOnInit: true },
)

export const codexSummaryPreferencesAtom = atomWithStorage<Record<string, "concise" | "detailed">>(
  "agents:codex-summary-by-model-effort",
  {},
  undefined,
  { getOnInit: true },
)

export const codexThreadVisibilityAtom = atomWithStorage<CodexThreadVisibility>(
  "agents:codex-thread-visibility",
  "hidden",
  undefined,
  { getOnInit: true },
)

export const chatTitleGenerationEnabledAtom = atomWithStorage<boolean>(
  "preferences:chat-title-generation-enabled",
  true,
  undefined,
  { getOnInit: true },
)

export const chatTitleStyleAtom = atomWithStorage<ChatTitleStyle>(
  "preferences:chat-title-style",
  "concise",
  undefined,
  { getOnInit: true },
)

export const chatAutoTaggingEnabledAtom = atomWithStorage<boolean>(
  "preferences:chat-auto-tagging-enabled",
  true,
  undefined,
  { getOnInit: true },
)

export const chatAutoTaggingConfidenceAtom = atomWithStorage<number>(
  "preferences:chat-auto-tagging-confidence",
  95,
  undefined,
  { getOnInit: true },
)

export const historyEnabledAtom = atomWithStorage<boolean>(
  "preferences:history-enabled",
  false,
  undefined,
  { getOnInit: true },
)

export const soundNotificationsEnabledAtom = atomWithStorage<boolean>(
  "preferences:sound-notifications-enabled",
  true,
  undefined,
  { getOnInit: true },
)

export const desktopNotificationsEnabledAtom = atomWithStorage<boolean>(
  "preferences:desktop-notifications-enabled",
  true,
  undefined,
  { getOnInit: true },
)

export const useNativeFrameAtom = atomWithStorage<boolean>(
  "preferences:windows-use-native-frame",
  false,
  undefined,
  { getOnInit: true },
)

export const analyticsOptOutAtom = atom<boolean>(true)

export const betaGitFeaturesEnabledAtom = atomWithStorage<boolean>(
  "preferences:beta-git-features-enabled",
  false,
  undefined,
  { getOnInit: true },
)

export const betaKanbanEnabledAtom = atomWithStorage<boolean>(
  "preferences:beta-kanban-enabled",
  false,
  undefined,
  { getOnInit: true },
)

export const betaAutomationsEnabledAtom = atomWithStorage<boolean>(
  "preferences:beta-automations-enabled",
  false,
  undefined,
  { getOnInit: true },
)

export const enableTasksAtom = atomWithStorage<boolean>(
  "preferences:enable-tasks",
  true,
  undefined,
  { getOnInit: true },
)

export const betaUpdatesEnabledAtom = atomWithStorage<boolean>(
  "preferences:beta-updates-enabled",
  false,
  undefined,
  { getOnInit: true },
)

export type CtrlTabTarget = "workspaces" | "agents"
export function getReleasedCtrlTabTarget(): CtrlTabTarget {
  return "workspaces"
}
export const ctrlTabTargetAtom = atomWithStorage<CtrlTabTarget>(
  "preferences:ctrl-tab-target",
  "workspaces",
  undefined,
  { getOnInit: true },
)

export type AutoAdvanceTarget = "next" | "previous" | "close"
export const autoAdvanceTargetAtom = atomWithStorage<AutoAdvanceTarget>(
  "preferences:auto-advance-target",
  "next",
  undefined,
  { getOnInit: true },
)

const crossScopeMoveStorageKey = "flapstack-sidebar-cross-scope-move"
if (typeof window !== "undefined") {
  const storedCrossScopeMove = localStorage.getItem(crossScopeMoveStorageKey)
  if (storedCrossScopeMove === "1" || storedCrossScopeMove === "0") {
    localStorage.setItem(crossScopeMoveStorageKey, JSON.stringify(storedCrossScopeMove === "1"))
  }
}

export const crossScopeMoveEnabledAtom = atomWithStorage<boolean>(
  crossScopeMoveStorageKey,
  false,
  undefined,
  { getOnInit: true },
)

export const newChatDraftReminderEnabledAtom = atomWithStorage<boolean>(
  "preferences:new-chat-draft-reminder-enabled",
  true,
  undefined,
  { getOnInit: true },
)

export type GroupCloseBehavior = "ask" | "keep-chats" | "close-chats"
export const groupCloseBehaviorAtom = atomWithStorage<GroupCloseBehavior>(
  "preferences:group-close-behavior",
  "ask",
  undefined,
  { getOnInit: true },
)

import { normalizeChatMode, type ChatMode } from "../../../shared/chat-mode"

if (typeof window !== "undefined") {
  const oldKey = "agents:isPlanMode"
  const newKey = "preferences:default-agent-mode"
  const oldValue = localStorage.getItem(oldKey)
  if (oldValue !== null && localStorage.getItem(newKey) === null) {
    const wasInPlanMode = oldValue === "true"
    localStorage.setItem(newKey, JSON.stringify(wasInPlanMode ? "plan" : "write"))
    localStorage.removeItem(oldKey)
    console.log(
      "[atoms] Migrated isPlanMode to defaultAgentMode:",
      wasInPlanMode ? "plan" : "write",
    )
  }

  const storedDefault = localStorage.getItem(newKey)
  if (storedDefault !== null) {
    try {
      localStorage.setItem(newKey, JSON.stringify(normalizeChatMode(JSON.parse(storedDefault))))
    } catch {
      localStorage.setItem(newKey, JSON.stringify("write"))
    }
  }

  const storedSubChatModes = localStorage.getItem("agents:subChatModes")
  if (storedSubChatModes !== null) {
    try {
      const parsed = JSON.parse(storedSubChatModes) as Record<string, unknown>
      localStorage.setItem(
        "agents:subChatModes",
        JSON.stringify(
          Object.fromEntries(
            Object.entries(parsed).map(([subChatId, mode]) => [subChatId, normalizeChatMode(mode)]),
          ),
        ),
      )
    } catch {
      localStorage.removeItem("agents:subChatModes")
    }
  }
}

export const defaultAgentModeAtom = atomWithStorage<ChatMode>(
  "preferences:default-agent-mode",
  "write",
  undefined,
  { getOnInit: true },
)

export const vscodeCodeThemeLightAtom = atomWithStorage<string>(
  "preferences:vscode-code-theme-light",
  "github-light",
  undefined,
  { getOnInit: true },
)

export const vscodeCodeThemeDarkAtom = atomWithStorage<string>(
  "preferences:vscode-code-theme-dark",
  "github-dark",
  undefined,
  { getOnInit: true },
)

export type VSCodeFullTheme = {
  id: string
  name: string
  type: "light" | "dark"
  colors: Record<string, string>
  tokenColors?: any[]
  semanticHighlighting?: boolean
  semanticTokenColors?: Record<string, any>
  source: "builtin" | "imported" | "discovered"
  path?: string
}

export const selectedFullThemeIdAtom = atomWithStorage<string | null>(
  "preferences:selected-full-theme-id",
  null,
  undefined,
  { getOnInit: true },
)

export const systemLightThemeIdAtom = atomWithStorage<string>(
  "preferences:system-light-theme-id",
  "flapstack-light",
  undefined,
  { getOnInit: true },
)

export const systemDarkThemeIdAtom = atomWithStorage<string>(
  "preferences:system-dark-theme-id",
  "flapstack-dark",
  undefined,
  { getOnInit: true },
)

export const showWorkspaceIconAtom = atomWithStorage<boolean>(
  "preferences:show-workspace-icon",
  false,
  undefined,
  { getOnInit: true },
)

export const alwaysExpandTodoListAtom = atomWithStorage<boolean>(
  "preferences:always-expand-todo-list",
  false,
  undefined,
  { getOnInit: true },
)

const storedAlwaysShowMessageControls = atomWithStorage(
  "preferences:always-show-message-controls",
  false,
  undefined,
  { getOnInit: true },
)
export const alwaysShowMessageControlsAtom = atom(
  (get) => get(storedAlwaysShowMessageControls),
  (get, set, enabled: boolean) => {
    const previous = get(storedAlwaysShowMessageControls)
    if (enabled === previous) return
    set(storedAlwaysShowMessageControls, enabled)
    recordAppAction({
      label: "Change message controls visibility",
      undo: () => set(storedAlwaysShowMessageControls, previous),
      redo: () => set(storedAlwaysShowMessageControls, enabled),
    })
  },
)
export const fullThemeDataAtom = atom<VSCodeFullTheme | null>(null)

export const importedThemesAtom = atomWithStorage<VSCodeFullTheme[]>(
  "preferences:imported-themes",
  [],
  undefined,
  { getOnInit: true },
)

export const allFullThemesAtom = atom<VSCodeFullTheme[]>((get) => {
  return []
})

import type { CustomHotkeysConfig } from "../hotkeys/types"
export type { CustomHotkeysConfig }

export const customHotkeysAtom = atomWithStorage<CustomHotkeysConfig>(
  "preferences:custom-hotkeys",
  { version: 2, bindings: {} },
  undefined,
  { getOnInit: true },
)

export const recordingHotkeyForActionAtom = atom<string | null>(null)

export const agentsLoginModalOpenAtom = atom<boolean>(false)
export const codexLoginModalOpenAtom = atom<boolean>(false)
export const codexLoginModalMethodAtom = atom<"chatgpt" | "api_key" | null>(null)

export type ClaudeLoginModalConfig = {
  hideCustomModelSettingsLink: boolean
  autoStartAuth: boolean
}

export const claudeLoginModalConfigAtom = atom<ClaudeLoginModalConfig>({
  hideCustomModelSettingsLink: false,
  autoStartAuth: false,
})

export const agentsHelpPopoverOpenAtom = atom<boolean>(false)

export const agentsQuickSwitchOpenAtom = atom<boolean>(false)
export const agentsQuickSwitchSelectedIndexAtom = atom<number>(0)

export const subChatsQuickSwitchOpenAtom = atom<boolean>(false)
export const subChatsQuickSwitchSelectedIndexAtom = atom<number>(0)

export type UpdateStatus = "idle" | "checking" | "available" | "downloading" | "ready" | "error"

export type UpdateState = {
  status: UpdateStatus
  version?: string
  progress?: number
  bytesPerSecond?: number
  transferred?: number
  total?: number
  error?: string
}

export const updateStateAtom = atom<UpdateState>({ status: "idle" })

export const justUpdatedAtom = atom<boolean>(false)

export const justUpdatedVersionAtom = atom<string | null>(null)

export type UpdateInfo = {
  version: string
  downloadUrl: string
  releaseNotes?: string
}

export const updateInfoAtom = atom<UpdateInfo | null>(null)

export const isDesktopAtom = atom<boolean>(false)

export const isFullscreenAtom = atom<boolean | null>(null)

export type BillingMethod =
  | "claude-subscription"
  | "api-key"
  | "custom-model"
  | "codex-subscription"
  | "codex-api-key"
  | "configured-providers"
  | "local-only"
  | null

export const billingMethodAtom = atomWithStorage<BillingMethod>(
  "onboarding:billing-method",
  null,
  undefined,
  { getOnInit: true },
)

export const anthropicOnboardingCompletedAtom = atomWithStorage<boolean>(
  "onboarding:anthropic-completed",
  false,
  undefined,
  { getOnInit: true },
)

export const apiKeyOnboardingCompletedAtom = atomWithStorage<boolean>(
  "onboarding:api-key-completed",
  false,
  undefined,
  { getOnInit: true },
)

export const codexOnboardingCompletedAtom = atomWithStorage<boolean>(
  "onboarding:codex-completed",
  false,
  undefined,
  { getOnInit: true },
)

export type CodexOnboardingAuthMethod = "chatgpt" | "api_key"

export const codexOnboardingAuthMethodAtom = atomWithStorage<CodexOnboardingAuthMethod>(
  "onboarding:codex-auth-method",
  "chatgpt",
  undefined,
  { getOnInit: true },
)

export function normalizeCodexApiKey(apiKey: string): string | null {
  const trimmed = apiKey.trim()
  if (!trimmed) return null
  if (!trimmed.startsWith("sk-")) return null
  return trimmed
}

const storedShowLegacyModels = atomWithStorage("preferences:show-legacy-models", false, undefined, {
  getOnInit: true,
})
export const showLegacyModelsAtom = atom(
  (get) => get(storedShowLegacyModels),
  (get, set, enabled: boolean) => {
    const previous = get(storedShowLegacyModels)
    if (enabled === previous) return
    set(storedShowLegacyModels, enabled)
    recordAppAction({
      label: enabled ? "Show legacy models" : "Hide legacy models",
      undo: () => set(storedShowLegacyModels, previous),
      redo: () => set(storedShowLegacyModels, enabled),
    })
  },
)

export const hiddenModelsAtom = atomWithStorage<string[]>(
  "preferences:hidden-models-v4",
  [],
  undefined,
  { getOnInit: true },
)

export type MCPServerStatus = "connected" | "failed" | "pending" | "needs-auth"

export type MCPServerIcon = {
  src: string
  mimeType?: string
  sizes?: string[]
  theme?: "light" | "dark"
}

export type MCPServer = {
  name: string
  status: MCPServerStatus
  serverInfo?: {
    name: string
    version: string
    icons?: MCPServerIcon[]
  }
  error?: string
}

export type SessionInfo = {
  tools: string[]
  mcpServers: MCPServer[]
  plugins: { name: string; path: string }[]
  skills: string[]
}

export const sessionInfoAtom = atomWithStorage<SessionInfo | null>(
  "flapstack-session-info",
  null,
  undefined,
  { getOnInit: true },
)

export type ChatSourceMode = "local" | "sandbox"

export const chatSourceModeAtom = atomWithStorage<ChatSourceMode>(
  "agents:chat-source-mode",
  "local",
  undefined,
  { getOnInit: true },
)

export const devToolsUnlockedAtom = atom<boolean>(false)

import type { ExternalApp } from "../../../shared/external-apps"

if (typeof window !== "undefined") {
  const key = "preferences:preferred-editor"
  const migratedKey = "preferences:preferred-editor-default-vscode-migrated"
  const current = localStorage.getItem(key)

  if (current === JSON.stringify("cursor") && localStorage.getItem(migratedKey) === null) {
    localStorage.setItem(key, JSON.stringify("vscode"))
    localStorage.setItem(migratedKey, "true")
  }
}

export const preferredEditorAtom = atomWithStorage<ExternalApp>(
  "preferences:preferred-editor",
  "vscode",
  undefined,
  { getOnInit: true },
)

export type PendingMcpApproval = {
  pluginSource: string
  serverName: string
  identifier: string
  config: Record<string, unknown>
}

export const mcpApprovalDialogOpenAtom = atom<boolean>(false)

export const pendingMcpApprovalsAtom = atom<PendingMcpApproval[]>([])
