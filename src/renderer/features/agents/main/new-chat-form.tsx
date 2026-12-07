"use client"

import { formatModelDisplayName } from "../../../../shared/model-catalog"

import { useVirtualizer } from "@tanstack/react-virtual"
import { markNewChatPhase, startupTraceEnabled } from "../lib/new-chat-performance"
import { initialChatName } from "../../../../shared/chat-title"
import type { RunPermissionMode } from "../../../../shared/harness-types"
import { isReadOnlyChatMode, resolveChatModePermission } from "../../../../shared/chat-mode"
import { useAtom, useAtomValue, useSetAtom } from "jotai"
import { AlignJustify, Plus } from "lucide-react"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { Button } from "../../../components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../../../components/ui/dropdown-menu"
import {
  AttachIcon,
  BranchIcon,
  CheckIcon,
  IconChevronDown,
  SearchIcon,
} from "../../../components/ui/icons"
import { Popover, PopoverContent, PopoverTrigger } from "../../../components/ui/popover"
import { cn } from "../../../lib/utils"
import {
  agentsDebugModeAtom,
  enabledOpencodeModelsAtom,
  enabledCursorModelsAtom,
  justCreatedIdsAtom,
  pendingInitialGenerationIdsAtom,
  lastMessagedProjectIdAtom,
  lastSelectedAgentIdAtom,
  lastSelectedClaudeEffortAtom,
  lastSelectedCodexFastModeAtom,
  lastSelectedCodexModelIdAtom,
  lastSelectedCodexReasoningAtom,
  lastSelectedCursorModelIdAtom,
  lastSelectedOpencodeModelsAtom,
  lastSelectedBranchesAtom,
  lastSelectedModelIdAtom,
  lastSelectedReasoningEnabledAtom,
  lastSelectedRepoAtom,
  lastSelectedWorkModeAtom,
  selectedAgentChatIdAtom,
  selectedChatIsRemoteAtom,
  selectedDraftIdAtom,
  selectedProjectAtom,
  subChatReasoningEnabledAtomFamily,
  subChatClaudeEffortAtomFamily,
  getNextMode,
  type AgentMode,
  type SelectedProject,
} from "../atoms"
import { defaultAgentModeAtom } from "../../../lib/atoms"
import { ProjectSelector } from "../components/project-selector"
import { WorkModeSelector } from "../components/work-mode-selector"
import { atom } from "jotai"
const selectedTeamIdAtom = atom<string | null>(null)
import {
  agentsSettingsDialogOpenAtom,
  agentsSettingsDialogActiveTabAtom,
  hiddenModelsAtom,
  selectedOllamaModelAtom,
  chatSourceModeAtom,
  chatTitleGenerationEnabledAtom,
} from "../../../lib/atoms"
import { toast } from "sonner"
import { appStore } from "../../../lib/jotai-store"
import { trpc } from "../../../lib/trpc"
import { useCheckpointPreparation } from "../hooks/use-checkpoint-preparation"
import {
  AgentsSlashCommand,
  COMMAND_PROMPTS,
  BUILTIN_SLASH_COMMANDS,
  type SlashCommandOption,
} from "../commands"
import { useAgentsFileUpload } from "../hooks/use-agents-file-upload"
import {
  antigravityPermissionIssue,
  useAntigravityModelPicker,
} from "../hooks/use-antigravity-model-picker"
import { useAvailableModels } from "../hooks/use-available-models"
import { usePastedTextFiles } from "../hooks/use-pasted-text-files"
import { useFocusInputOnEnter } from "../hooks/use-focus-input-on-enter"
import { useToggleFocusOnCmdEsc } from "../hooks/use-toggle-focus-on-cmd-esc"
import { useLocalDictationSetup } from "../hooks/use-local-dictation-setup"
import { useVoiceInputHotkey } from "../hooks/use-voice-input-hotkey"
import { useLocalModelPickerSurface } from "../../local-models/use-local-model-picker-surface"
import { useBetaFeatures } from "../../settings/use-beta-features"
import { RuntimeSelector, productRuntime, resolvedRuntimeAdapter } from "../runtime-settings"
import {
  AgentsFileMention,
  AgentsMentionsEditor,
  MENTION_PREFIXES,
  type AgentsMentionsEditorHandle,
  type FileMentionOption,
} from "../mentions"
import { AgentFileItem } from "../ui/agent-file-item"
import { AgentImageItem } from "../ui/agent-image-item"
import { AgentPastedTextItem } from "../ui/agent-pasted-text-item"
import { AgentsHeaderControls } from "../ui/agents-header-controls"
import { VoiceWaveIndicator } from "../ui/voice-wave-indicator"
import {
  PromptInput,
  PromptInputActions,
  PromptInputContextItems,
} from "../../../components/ui/prompt-input"
import {
  agentsSidebarOpenAtom,
  agentsUnseenChangesAtom,
  antigravityEffortSelectionsAtom,
} from "../atoms"
import { AgentSendButton, AgentVoiceButton } from "../components/agent-send-button"
import { AgentModeSelector } from "../components/agent-mode-selector"
import { PermissionSelector } from "../components/permission-selector"
import { AgentModelSelector, type AgentProviderId } from "../components/agent-model-selector"
import { AgentQuotaPill } from "../components/agent-quota-pill"
import { CreateBranchDialog } from "../components/create-branch-dialog"
import { formatTimeAgo } from "../../../lib/utils/format-time-ago"
import { handlePasteEvent } from "../utils/paste-text"
import {
  loadGlobalDrafts,
  generateDraftId,
  deleteNewChatDraft,
  DRAFTS_CHANGE_EVENT,
  markDraftVisible,
  getNewChatDraftRestoreAction,
  resolveNewChatDraftDestination,
  updateNewChatDraftDestination,
  updateNewChatDraftText,
  type DraftProject,
  type NewChatDraft,
} from "../lib/drafts"
import { useDictationSession } from "../voice/dictation-session"
import { registerVoiceHistoryInsertTarget } from "../../../lib/voice-history-insert"
import {
  codexSelectionIssue,
  resolveNewCodexModel,
  selectableCodexModels,
  CURSOR_MODELS,
  DEFAULT_OPENCODE_MODELS,
  type ClaudeEffortLevel,
  type CodexReasoningLevel,
} from "../lib/models"
import { upsertChatInSidebarOrder } from "../lib/chat-cache-order"
import { getSelectableRunPermissionModes, RUN_PERMISSION_MODE_LABELS } from "../constants"
import {
  NewChatAgentProfileSelector,
  type NewChatAgentProfileSelectionState,
} from "../../agent-profiles/new-chat-agent-profile-selector"
import { useFeatureVisibility } from "../../settings/use-feature-visibility"
type PlanType = string
type ChatScope = "global" | "project" | "task"
type NewChatPermissionMode = Exclude<RunPermissionMode, "custom">
const DEFAULT_PROJECT_COLOR = "#38bdf8"

function parseRunPermissionMode(value: unknown): RunPermissionMode {
  return typeof value === "string" && value in RUN_PERMISSION_MODE_LABELS
    ? (value as RunPermissionMode)
    : "ask-before-edits"
}

const agents: Array<{
  id: AgentProviderId
  name: string
  hasModels?: boolean
  disabled?: boolean
}> = [
  { id: "claude-code", name: "Claude Code", hasModels: true },
  { id: "antigravity", name: "Gemini Â· Antigravity", hasModels: true },
  { id: "cursor-agent", name: "Cursor", hasModels: true },
  { id: "codex", name: "OpenAI Codex" },
  { id: "openrouter", name: "OpenRouter", hasModels: true },
  { id: "nanogpt", name: "NanoGPT", hasModels: true },
  { id: "local", name: "Local Ã‚Â· Ollama", hasModels: true },
]

interface NewChatFormProps {
  isMobileFullscreen?: boolean
  onBackToChats?: () => void
  onDraftIdChange?: (draftId: string | null) => void
}

export function NewChatForm({
  isMobileFullscreen = false,
  onBackToChats,
  onDraftIdChange,
}: NewChatFormProps = {}) {
  const betaFeatures = useBetaFeatures()
  const [hasContent, setHasContent] = useState(false)
  const [selectedTeamId] = useAtom(selectedTeamIdAtom)
  const [selectedChatId, setSelectedChatId] = useAtom(selectedAgentChatIdAtom)
  const setSelectedChatIsRemote = useSetAtom(selectedChatIsRemoteAtom)
  const setChatSourceMode = useSetAtom(chatSourceModeAtom)
  const [selectedDraftId, setSelectedDraftId] = useAtom(selectedDraftIdAtom)
  const [sidebarOpen, setSidebarOpen] = useAtom(agentsSidebarOpenAtom)

  const currentDraftIdRef = useRef<string | null>(null)
  const ensureCurrentDraftId = useCallback(() => {
    const draftId = currentDraftIdRef.current ?? generateDraftId()
    currentDraftIdRef.current = draftId
    onDraftIdChange?.(draftId)
    return draftId
  }, [onDraftIdChange])
  const unseenChanges = useAtomValue(agentsUnseenChangesAtom)

  const hasAnyUnseenChanges = unseenChanges.size > 0
  const [lastSelectedRepo, setLastSelectedRepo] = useAtom(lastSelectedRepoAtom)
  const [selectedProject, setSelectedProject] = useAtom(selectedProjectAtom)

  const { data: projectsList, isLoading: isLoadingProjects } = trpc.projects.list.useQuery()
  const [chatScope, setChatScope] = useState<ChatScope>(() => {
    const requestedScope = localStorage.getItem("flapstack:new-chat-scope")
    if (requestedScope === "task" || requestedScope === "project" || requestedScope === "global") {
      return requestedScope
    }
    return selectedProject ? "project" : "global"
  })
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(() =>
    localStorage.getItem("flapstack:new-chat-task-id"),
  )

  const validatedProject = useMemo(() => {
    if (!selectedProject) return null
    if (isLoadingProjects) return selectedProject
    if (!projectsList) return null
    const current = projectsList.find((p) => p.id === selectedProject.id)
    return current ? { ...selectedProject, name: current.name } : null
  }, [selectedProject, projectsList, isLoadingProjects])

  const selectedProjectColor = useMemo(() => {
    if (!validatedProject?.id) return DEFAULT_PROJECT_COLOR
    try {
      const colors = JSON.parse(
        localStorage.getItem("flapstack-sidebar-project-colors") ?? "{}",
      ) as Record<string, string>
      return colors[validatedProject.id] ?? DEFAULT_PROJECT_COLOR
    } catch {
      return DEFAULT_PROJECT_COLOR
    }
  }, [validatedProject?.id])

  useEffect(() => {
    if (selectedProject && projectsList && !validatedProject) {
      setSelectedProject(null)
    }
  }, [selectedProject, projectsList, validatedProject, setSelectedProject])
  const { data: projectTasks } = trpc.tasks.list.useQuery(
    { projectId: validatedProject?.id, includeArchived: false },
    { enabled: !!validatedProject?.id },
  )
  const selectedTask = useMemo(
    () => projectTasks?.find((task) => task.id === selectedTaskId) ?? null,
    [projectTasks, selectedTaskId],
  )
  const selectedProjectRecord = useMemo(
    () => projectsList?.find((project) => project.id === validatedProject?.id) ?? null,
    [projectsList, validatedProject?.id],
  )

  useEffect(() => {
    if (!validatedProject && chatScope !== "global") {
      setChatScope("global")
      setSelectedTaskId(null)
      return
    }
  }, [validatedProject, chatScope])

  useEffect(() => {
    if (chatScope !== "task") return
    if (!projectTasks?.length) {
      setSelectedTaskId(null)
      return
    }
    const requestedTaskId = localStorage.getItem("flapstack:new-chat-task-id")
    if (requestedTaskId && projectTasks.some((task) => task.id === requestedTaskId)) {
      setSelectedTaskId(requestedTaskId)
      localStorage.removeItem("flapstack:new-chat-task-id")
      localStorage.removeItem("flapstack:new-chat-scope")
      return
    }
    if (!selectedTaskId || !projectTasks.some((task) => task.id === selectedTaskId)) {
      setSelectedTaskId(projectTasks[0]?.id ?? null)
    }
  }, [chatScope, projectTasks, selectedTaskId])
  const [lastSelectedAgentId, setLastSelectedAgentId] = useAtom(lastSelectedAgentIdAtom)
  const [lastSelectedModelId, setLastSelectedModelId] = useAtom(lastSelectedModelIdAtom)
  const defaultAgentMode = useAtomValue(defaultAgentModeAtom)
  const chatTitleGenerationEnabled = useAtomValue(chatTitleGenerationEnabledAtom)
  const [agentMode, setAgentMode] = useState<AgentMode>(() => defaultAgentMode)
  const featureVisibility = useFeatureVisibility()
  const [permissionModeOverride, setPermissionModeOverride] =
    useState<NewChatPermissionMode | null>(null)
  const { data: runtimeReleases = [] } = trpc.agentRuntimeDefaults.capabilities.useQuery()
  const { data: permissionPreferences } = trpc.permissions.getPreferences.useQuery()
  const inheritedPermissionMode = parseRunPermissionMode(
    chatScope === "task"
      ? selectedTask?.defaultPermissionMode
      : chatScope === "project"
        ? selectedProjectRecord?.defaultPermissionMode
        : permissionPreferences?.globalDefault,
  )
  const selectedPermissionMode = permissionModeOverride ?? inheritedPermissionMode
  const effectivePermissionMode = resolveChatModePermission(agentMode, selectedPermissionMode)
  const [agentProfileSelection, setAgentProfileSelection] =
    useState<NewChatAgentProfileSelectionState>(null)
  const toggleMode = useCallback(() => {
    setAgentMode(getNextMode)
  }, [])
  const [workMode, setWorkMode] = useAtom(lastSelectedWorkModeAtom)
  const debugMode = useAtomValue(agentsDebugModeAtom)
  const { data: customClaudeCredentialStatus } = trpc.credentials.status.useQuery({
    id: "claude.custom-api-token",
  })
  const hasCustomClaudeConfig = customClaudeCredentialStatus?.configured === true
  const { data: claudeCodeIntegration } = trpc.claudeCode.getIntegration.useQuery()
  const { data: cursorIntegration } = trpc.cursor.getIntegration.useQuery(undefined, {
    refetchInterval: (query) => (query.state.data?.isConnected ? false : 2_000),
  })
  const { data: codexIntegration } = trpc.codex.getIntegration.useQuery()
  const { data: cursorModelData } = trpc.cursor.listModels.useQuery()
  const { data: openrouterCatalog } = trpc.opencode.listModels.useQuery({ provider: "openrouter" })
  const { data: nanogptCatalog } = trpc.opencode.listModels.useQuery({ provider: "nanogpt" })
  const cursorLoginMutation = trpc.cursor.startLogin.useMutation({
    onSuccess: () => toast.info("Complete Cursor login in the browser, then retry."),
    onError: (error) => toast.error(`Could not start Cursor login: ${error.message}`),
  })
  const isClaudeConnected = Boolean(claudeCodeIntegration?.isConnected) || hasCustomClaudeConfig
  const setSettingsDialogOpen = useSetAtom(agentsSettingsDialogOpenAtom)
  const setSettingsActiveTab = useSetAtom(agentsSettingsDialogActiveTabAtom)
  const localModelPicker = useLocalModelPickerSurface()
  const handleOpenVoiceSettings = useCallback(() => {
    setSettingsActiveTab("voice")
    setSettingsDialogOpen(true)
  }, [setSettingsActiveTab, setSettingsDialogOpen])
  const setJustCreatedIds = useSetAtom(justCreatedIdsAtom)
  const setPendingInitialGenerationIds = useSetAtom(pendingInitialGenerationIdsAtom)
  const [repoSearchQuery, setRepoSearchQuery] = useState("")
  const [createBranchDialogOpen, setCreateBranchDialogOpen] = useState(false)

  const [worktreeBannerDismissed, setWorktreeBannerDismissed] = useState(() => {
    try {
      return localStorage.getItem("worktree-banner-dismissed") === "true"
    } catch {
      return false
    }
  })

  const { data: worktreeConfigData } = trpc.worktreeConfig.get.useQuery(
    { projectId: validatedProject?.id ?? "" },
    { enabled: !!validatedProject?.id && workMode === "worktree" && !worktreeBannerDismissed },
  )

  const showWorktreeBanner =
    workMode === "worktree" &&
    validatedProject &&
    !worktreeBannerDismissed &&
    worktreeConfigData &&
    !worktreeConfigData.config

  const handleDismissWorktreeBanner = () => {
    setWorktreeBannerDismissed(true)
    try {
      localStorage.setItem("worktree-banner-dismissed", "true")
    } catch {}
  }

  const handleConfigureWorktree = () => {
    setSettingsActiveTab("projects")
    setSettingsDialogOpen(true)
  }
  const parseGitHubUrl = (url: string) => {
    const match = url.match(/(?:github\.com\/)?([^\/]+)\/([^\/\s#?]+)/)
    if (!match) return null
    return `${match[1]}/${match[2].replace(/\.git$/, "")}`
  }
  const enabledAgents = useMemo(() => agents.filter((agent) => !agent.disabled), [])
  const fallbackAgent = enabledAgents[0] ?? agents[0]!
  const preferredAgentId =
    lastSelectedAgentId === "claude-code" && !isClaudeConnected ? "codex" : lastSelectedAgentId
  const [selectedAgent, setSelectedAgent] = useState(
    () => enabledAgents.find((agent) => agent.id === preferredAgentId) || fallbackAgent,
  )

  useEffect(() => {
    const nextAgent = enabledAgents.find((agent) => agent.id === preferredAgentId) || fallbackAgent

    if (nextAgent && nextAgent.id !== selectedAgent.id) {
      setSelectedAgent(nextAgent)
    }
  }, [enabledAgents, fallbackAgent, preferredAgentId, selectedAgent.id])

  const selectableNewChatPermissionModes = useMemo(
    () => getSelectableRunPermissionModes(selectedAgent.id).filter((mode) => mode !== "custom"),
    [selectedAgent.id],
  )
  const [isModelDropdownOpen, setIsModelDropdownOpen] = useState(false)
  const profile =
    agentProfileSelection && !("invalid" in agentProfileSelection) ? agentProfileSelection : null
  const newChatHarness = profile?.harness ?? selectedAgent.id
  const runtimePreference = productRuntime(selectedAgent.id)
  const resolvedRuntime = resolvedRuntimeAdapter(
    profile?.runtimePreference ?? runtimePreference,
    newChatHarness,
  )
  const runtimeBlockedReason = runtimeReleases.find(
    (release) => release.runtime === resolvedRuntime && !release.enabledForNewLaunches,
  )?.reason
  const availableModels = useAvailableModels(
    isModelDropdownOpen || newChatHarness === "claude-code",
  )
  useCheckpointPreparation(
    chatScope === "task" ? "task" : "project",
    chatScope === "task" ? selectedTask?.id : selectedProjectRecord?.id,
    chatScope === "task"
      ? selectedTask?.primaryWorktreePath
      : chatScope === "project" && workMode === "local"
        ? selectedProjectRecord?.path
        : null,
    resolveChatModePermission(
      agentMode,
      agentProfileSelection && !profile
        ? "read-only"
        : parseRunPermissionMode(profile?.permissionMode ?? selectedPermissionMode),
    ),
  )
  const antigravity = useAntigravityModelPicker(
    isModelDropdownOpen || newChatHarness === "antigravity",
  )
  const newChatPermission = resolveChatModePermission(
    agentMode,
    profile ? parseRunPermissionMode(profile.permissionMode) : selectedPermissionMode,
  )
  const antigravityBlockedReason =
    newChatHarness === "antigravity"
      ? (antigravityPermissionIssue(newChatHarness, newChatPermission) ??
        antigravity.modelIssue(profile?.model ?? antigravity.selectedModelId))
      : null
  const [selectedOllamaModel, setSelectedOllamaModel] = useAtom(selectedOllamaModelAtom)
  const [lastSelectedCodexModelId, setLastSelectedCodexModelId] = useAtom(
    lastSelectedCodexModelIdAtom,
  )
  const [lastSelectedCodexReasoning, setLastSelectedCodexReasoning] = useAtom(
    lastSelectedCodexReasoningAtom,
  )
  const [lastSelectedClaudeEffort, setLastSelectedClaudeEffort] = useAtom(
    lastSelectedClaudeEffortAtom,
  )
  const [lastSelectedCodexFastMode, setLastSelectedCodexFastMode] = useAtom(
    lastSelectedCodexFastModeAtom,
  )
  const [lastSelectedCursorModelId, setLastSelectedCursorModelId] = useAtom(
    lastSelectedCursorModelIdAtom,
  )
  const [lastSelectedOpencodeModels, setLastSelectedOpencodeModels] = useAtom(
    lastSelectedOpencodeModelsAtom,
  )
  const enabledOpencodeModels = useAtomValue(enabledOpencodeModelsAtom)
  const enabledCursorModels = useAtomValue(enabledCursorModelsAtom)
  useEffect(() => {
    for (const providerId of ["openrouter", "nanogpt"] as const) {
      if (enabledOpencodeModels[providerId].includes(lastSelectedOpencodeModels[providerId]))
        continue
      setLastSelectedOpencodeModels((current) => ({
        ...current,
        [providerId]:
          enabledOpencodeModels[providerId][0] ?? DEFAULT_OPENCODE_MODELS[providerId][0].id,
      }))
    }
  }, [enabledOpencodeModels, lastSelectedOpencodeModels, setLastSelectedOpencodeModels])
  const [reasoningOutputEnabled, setReasoningOutputEnabled] = useAtom(
    lastSelectedReasoningEnabledAtom,
  )

  const selectedModel = availableModels.models.find((model) => model.id === lastSelectedModelId)
  const selectedModelEfforts =
    selectedModel && "efforts" in selectedModel ? selectedModel.efforts : undefined
  const selectedClaudeEffort = useMemo<ClaudeEffortLevel>(() => {
    const efforts = selectedModelEfforts
    if (!efforts || efforts.length === 0) return "high"
    if (efforts.includes(lastSelectedClaudeEffort as ClaudeEffortLevel)) {
      return lastSelectedClaudeEffort as ClaudeEffortLevel
    }
    if (efforts.includes("high")) return "high"
    return efforts[0]!
  }, [lastSelectedClaudeEffort, selectedModelEfforts])

  useEffect(() => {
    if (lastSelectedClaudeEffort === selectedClaudeEffort) return
    setLastSelectedClaudeEffort(selectedClaudeEffort)
  }, [lastSelectedClaudeEffort, selectedClaudeEffort, setLastSelectedClaudeEffort])

  const { data: codexCredentialStatus } = trpc.credentials.status.useQuery({
    id: "codex.api-key",
  })
  const hasAppCodexApiKey = codexCredentialStatus?.configured === true
  const hiddenModels = useAtomValue(hiddenModelsAtom)
  const codexCatalog = trpc.codex.listModels.useQuery(undefined, { staleTime: 60_000 })
  const liveCodexModels = codexCatalog.data
  const savedCodexModel =
    localStorage.getItem("agents:lastSelectedCodexModelId") === null
      ? undefined
      : lastSelectedCodexModelId
  const newCodexModelId = resolveNewCodexModel(
    liveCodexModels,
    savedCodexModel,
    lastSelectedCodexModelId,
  )
  useEffect(() => {
    if (
      newChatHarness === "claude-code" &&
      availableModels.defaultModelId &&
      localStorage.getItem("agents:lastSelectedModelId") === null
    )
      setLastSelectedModelId(availableModels.defaultModelId)
    if (
      newChatHarness === "codex" &&
      localStorage.getItem("agents:lastSelectedCodexModelId") === null
    ) {
      const providerDefault = liveCodexModels?.find((model) => model.isDefault)
      if (providerDefault) setLastSelectedCodexModelId(providerDefault.id)
    }
  }, [
    newChatHarness,
    availableModels.defaultModelId,
    liveCodexModels,
    setLastSelectedModelId,
    setLastSelectedCodexModelId,
  ])
  const codexModels = useMemo(
    () => selectableCodexModels(liveCodexModels, hasAppCodexApiKey ? "api-key" : "chatgpt"),
    [liveCodexModels, hasAppCodexApiKey],
  )
  const codexUiModels = useMemo(
    () => codexModels.filter((model) => !hiddenModels.includes(model.id)),
    [codexModels, hiddenModels],
  )
  const selectedCodexModel = codexModels.find((model) => model.id === newCodexModelId)
  const cursorUiModels = useMemo(() => {
    const liveIds = cursorModelData?.models?.length
      ? cursorModelData.models
      : CURSOR_MODELS.map((model) => model.id)
    const ids = enabledCursorModels.filter((id) => liveIds.includes(id))
    return ids.map((id) => ({
      id,
      name: CURSOR_MODELS.find((model) => model.id === id)?.name ?? id,
    }))
  }, [cursorModelData?.models, enabledCursorModels])
  const selectedCursorModel = useMemo(
    () =>
      cursorUiModels.find((model) => model.id === lastSelectedCursorModelId) ||
      cursorUiModels[0] || { id: "auto", name: "Auto" },
    [cursorUiModels, lastSelectedCursorModelId],
  )

  const selectedCodexReasoning = lastSelectedCodexReasoning
  const codexFastModeEnabled =
    selectedCodexModel?.supportsFastMode === true && lastSelectedCodexFastMode
  const codexSelection = profile?.model ?? newCodexModelId ?? ""
  const modelBlockedReason =
    antigravityBlockedReason ??
    (newChatHarness === "claude-code" && !hasCustomClaudeConfig && !availableModels.isOffline
      ? availableModels.modelIssue(profile?.model ?? lastSelectedModelId)
      : newChatHarness === "codex"
        ? codexCatalog.isError
          ? "Codex could not load its models. Refresh the list to try again."
          : !liveCodexModels
            ? null
            : codexSelectionIssue(liveCodexModels, codexSelection, selectedCodexReasoning)
        : null)

  const selectedChatModel = useMemo(() => {
    if (selectedAgent.id === "antigravity") return antigravity.selectedModelId ?? ""
    if (selectedAgent.id === "local") {
      return localModelPicker.selectedModelId ?? ""
    }
    if (selectedAgent.id === "codex") {
      return newCodexModelId ? `${newCodexModelId}/${selectedCodexReasoning}` : ""
    }
    if (selectedAgent.id === "cursor-agent") {
      return selectedCursorModel.id
    }
    if (selectedAgent.id === "openrouter" || selectedAgent.id === "nanogpt") {
      return lastSelectedOpencodeModels[selectedAgent.id]
    }
    return selectedModel?.id ?? lastSelectedModelId
  }, [
    selectedAgent.id,
    localModelPicker.selectedModelId,
    newCodexModelId,
    selectedCodexReasoning,
    selectedCursorModel.id,
    antigravity.selectedModelId,
    lastSelectedOpencodeModels,
    selectedModel?.id,
    lastSelectedModelId,
  ])

  const currentOllamaModel =
    selectedOllamaModel || availableModels.recommendedModel || availableModels.ollamaModels[0]
  const claudeAgent = enabledAgents.find((agent) => agent.id === "claude-code") || fallbackAgent
  const selectedModelLabel = useMemo(() => {
    if (selectedAgent.id === "antigravity") return antigravity.label
    if (selectedAgent.id === "local") {
      return localModelPicker.selectedModelId ?? "Choose local model"
    }
    if (selectedAgent.id === "codex") {
      return selectedCodexModel?.name ?? formatModelDisplayName(newCodexModelId) ?? "Codex default"
    }
    if (selectedAgent.id === "cursor-agent") {
      return selectedCursorModel.name
    }

    if (selectedAgent.id === "openrouter" || selectedAgent.id === "nanogpt") {
      const modelId = lastSelectedOpencodeModels[selectedAgent.id]
      const catalog = selectedAgent.id === "openrouter" ? openrouterCatalog : nanogptCatalog
      return (
        catalog?.models.find((model) => `${selectedAgent.id}/${model.id}` === modelId)?.label ||
        modelId
      )
    }

    if (availableModels.isOffline && availableModels.hasOllama) {
      return currentOllamaModel || "Ollama"
    }

    if (hasCustomClaudeConfig) {
      return "Custom Model"
    }

    if (!selectedModel) {
      return "Select model"
    }

    return selectedModel
      ? `${selectedModel.name} ${selectedModel.version}`.trim()
      : lastSelectedModelId
  }, [
    selectedAgent.id,
    localModelPicker.selectedModelId,
    selectedCodexModel?.name,
    newCodexModelId,
    selectedCursorModel.name,
    antigravity.label,
    lastSelectedOpencodeModels,
    openrouterCatalog,
    nanogptCatalog,
    availableModels.isOffline,
    availableModels.hasOllama,
    currentOllamaModel,
    hasCustomClaudeConfig,
    selectedModel,
  ])
  const [repoPopoverOpen, setRepoPopoverOpen] = useState(false)
  const [branchPopoverOpen, setBranchPopoverOpen] = useState(false)
  const [lastSelectedBranches, setLastSelectedBranches] = useAtom(lastSelectedBranchesAtom)
  const [branchSearch, setBranchSearch] = useState("")
  const [selectedBranchType, setSelectedBranchType] = useState<"local" | "remote" | undefined>(
    undefined,
  )

  const selectedBranch = validatedProject?.id
    ? lastSelectedBranches[validatedProject.id]?.name || ""
    : ""
  const setSelectedBranch = useCallback(
    (branch: string, type?: "local" | "remote") => {
      if (validatedProject?.id && type) {
        setLastSelectedBranches((prev) => ({
          ...prev,
          [validatedProject.id]: { name: branch, type },
        }))
        setSelectedBranchType(type)
      }
    },
    [validatedProject?.id, setLastSelectedBranches],
  )
  const branchListRef = useRef<HTMLDivElement>(null)
  const editorRef = useRef<AgentsMentionsEditorHandle>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (validatedProject?.id) {
      const stored = lastSelectedBranches[validatedProject.id]
      if (stored?.type) {
        setSelectedBranchType(stored.type)
      } else {
        setSelectedBranchType(undefined)
      }
    } else {
      setSelectedBranchType(undefined)
    }
  }, [validatedProject?.id, lastSelectedBranches])

  const {
    images,
    files,
    handleAddAttachments,
    removeImage,
    removeFile,
    clearImages,
    clearFiles,
    isUploading,
  } = useAgentsFileUpload()

  const attachDraftFiles = useCallback(
    (newFiles: File[]) => {
      handleAddAttachments(newFiles).catch(() => toast.error("Could not add the attachments."))
    },
    [handleAddAttachments],
  )

  const tempPastedIdRef = useRef(`new-chat-${Date.now()}`)
  const { pastedTexts, addPastedText, removePastedText, clearPastedTexts } = usePastedTextFiles(
    tempPastedIdRef.current,
  )

  const fileContentsRef = useRef<Map<string, string>>(new Map())

  const [showMentionDropdown, setShowMentionDropdown] = useState(false)
  const [mentionSearchText, setMentionSearchText] = useState("")
  const [mentionPosition, setMentionPosition] = useState({ top: 0, left: 0 })

  const [showingFilesList, setShowingFilesList] = useState(false)
  const [showingSkillsList, setShowingSkillsList] = useState(false)
  const [showingAgentsList, setShowingAgentsList] = useState(false)
  const [showingToolsList, setShowingToolsList] = useState(false)

  const [showSlashDropdown, setShowSlashDropdown] = useState(false)
  const [slashSearchText, setSlashSearchText] = useState("")
  const [slashPosition, setSlashPosition] = useState({ top: 0, left: 0 })

  const dictation = useDictationSession()
  const currentDictationKey = currentDraftIdRef.current
    ? `new-chat:${currentDraftIdRef.current}`
    : null
  const ownsDictation =
    currentDictationKey !== null && dictation.activeTargetKey === currentDictationKey
  const isVoiceRecording = ownsDictation && dictation.isRecording
  const isVoiceStarting = ownsDictation && dictation.isStarting
  const isTranscribing = ownsDictation && dictation.isTranscribing
  const voiceAudioLevel = ownsDictation ? dictation.audioLevel : 0
  const {
    isReady: isVoiceReady,
    statusLabel: voiceStatusLabel,
    showSetup: showVoiceSetup,
  } = useLocalDictationSetup(handleOpenVoiceSettings)

  useEffect(() => {
    if (!ownsDictation || !currentDraftIdRef.current) return
    const draftId = currentDraftIdRef.current
    const syncOriginDraft = () => {
      const text = loadGlobalDrafts()[draftId]?.text ?? ""
      editorRef.current?.setValue(text)
      setHasContent(Boolean(text))
    }
    window.addEventListener(DRAFTS_CHANGE_EVENT, syncOriginDraft)
    return () => window.removeEventListener(DRAFTS_CHANGE_EVENT, syncOriginDraft)
  }, [ownsDictation])

  useEffect(() => {
    return registerVoiceHistoryInsertTarget("new-chat:composer", (value) => {
      const text = value.trim()
      if (!text) return
      const draftId = ensureCurrentDraftId()
      setSelectedDraftId(draftId)
      const current = editorRef.current?.getValue() || ""
      const next = `${current}${current && !/\s$/.test(current) ? " " : ""}${text}`
      const project =
        chatScope !== "global" && validatedProject
          ? {
              id: validatedProject.id,
              name: validatedProject.name,
              path: validatedProject.path,
              gitOwner: validatedProject.gitOwner,
              gitRepo: validatedProject.gitRepo,
              gitProvider: validatedProject.gitProvider,
            }
          : undefined
      updateNewChatDraftText(draftId, next, project)
      editorRef.current?.setValue(next)
      setHasContent(true)
      editorRef.current?.focus()
    })
  }, [chatScope, ensureCurrentDraftId, setSelectedDraftId, validatedProject])

  const handleVoiceMouseDown = useCallback(async () => {
    if (isUploading || isTranscribing || isVoiceStarting || isVoiceRecording) return
    if (!isVoiceReady) {
      showVoiceSetup()
      return
    }
    const draftId = ensureCurrentDraftId()
    setSelectedDraftId(draftId)
    const project =
      chatScope !== "global" && validatedProject
        ? {
            id: validatedProject.id,
            name: validatedProject.name,
            path: validatedProject.path,
            gitOwner: validatedProject.gitOwner,
            gitRepo: validatedProject.gitRepo,
            gitProvider: validatedProject.gitProvider,
          }
        : undefined
    await dictation.start({
      key: `new-chat:${draftId}`,
      draftId,
      projectLabel: validatedProject?.name || "Global",
      chatLabel: "New chat draft",
      getText: () => editorRef.current?.getValue() || "",
      commitText: (text) => updateNewChatDraftText(draftId, text, project),
      showText: (text) => {
        editorRef.current?.setValue(text)
        setHasContent(Boolean(text))
      },
    })
  }, [
    dictation,
    isUploading,
    isTranscribing,
    isVoiceStarting,
    isVoiceRecording,
    isVoiceReady,
    showVoiceSetup,
    ensureCurrentDraftId,
    setSelectedDraftId,
    chatScope,
    validatedProject,
  ])

  const handleVoiceMouseUp = useCallback(
    () => (isTranscribing ? dictation.cancel() : dictation.stop()),
    [dictation, isTranscribing],
  )

  const finishVoiceBeforeSend = useCallback(async () => {
    if (ownsDictation) await dictation.stop()
  }, [dictation, ownsDictation])

  const startVoiceFromInput = useCallback(() => {
    handleVoiceMouseDown().catch(() => toast.error("Could not start dictation."))
  }, [handleVoiceMouseDown])

  const stopVoiceFromInput = useCallback(() => {
    handleVoiceMouseUp().catch(() => toast.error("Could not stop dictation."))
  }, [handleVoiceMouseUp])

  useVoiceInputHotkey({
    isRecording: isVoiceRecording,
    isStarting: isVoiceStarting,
    isTranscribing,
    ownsDictation,
    onStart: startVoiceFromInput,
    onStop: stopVoiceFromInput,
  })

  useFocusInputOnEnter(editorRef)

  useToggleFocusOnCmdEsc(editorRef)

  const reposData: {
    repositories: Array<{
      id: string
      name: string
      full_name: string
      sandbox_status: "not_setup" | "in_progress" | "ready" | "error"
      pushed_at?: string | null
    }>
  } = { repositories: [] }
  const isLoadingRepos = false

  const repos = useMemo(() => {
    if (debugMode.enabled && debugMode.simulateNoRepos) {
      return []
    }
    return reposData?.repositories || []
  }, [reposData?.repositories, debugMode.enabled, debugMode.simulateNoRepos])

  const readyRepos = useMemo(() => {
    if (debugMode.enabled && debugMode.simulateNoReadyRepos) {
      return []
    }
    return repos.filter((r) => r.sandbox_status === "ready")
  }, [repos, debugMode.enabled, debugMode.simulateNoReadyRepos])

  const notReadyRepos = useMemo(() => repos.filter((r) => r.sandbox_status !== "ready"), [repos])

  const [resolvedRepo, setResolvedRepo] = useState<(typeof repos)[0] | null>(null)

  useEffect(() => {
    if (lastSelectedRepo) {
      if (lastSelectedRepo.isPublicImport) {
        setResolvedRepo({
          id: lastSelectedRepo.id,
          name: lastSelectedRepo.name,
          full_name: lastSelectedRepo.full_name,
          sandbox_status: lastSelectedRepo.sandbox_status || "not_setup",
        } as (typeof repos)[0])
        return
      }

      const stillExists = repos.find(
        (r) =>
          (lastSelectedRepo.id && r.id === lastSelectedRepo.id) ||
          r.full_name === lastSelectedRepo.full_name,
      )
      if (stillExists) {
        setResolvedRepo(stillExists)
        return
      }
    }

    if (repos.length === 0) {
      setResolvedRepo(null)
      return
    }

    if (!lastSelectedRepo && repos.length > 0) {
      const firstRepo = readyRepos[0] || repos[0]
      setLastSelectedRepo({
        id: firstRepo.id,
        name: firstRepo.name,
        full_name: firstRepo.full_name,
        sandbox_status: firstRepo.sandbox_status,
      })
    }

    setResolvedRepo(readyRepos[0] || repos[0] || null)
  }, [lastSelectedRepo, repos, readyRepos, setLastSelectedRepo])

  const branchesQuery = trpc.changes.getBranches.useQuery(
    { worktreePath: validatedProject?.path || "" },
    {
      enabled: !!validatedProject?.path,
      staleTime: 30_000,
    },
  )

  const fetchRemoteMutation = trpc.changes.fetchRemote.useMutation()

  const handleRefreshBranches = useCallback(() => {
    if (validatedProject?.path) {
      fetchRemoteMutation.mutate(
        { worktreePath: validatedProject.path },
        {
          onSuccess: () => {
            branchesQuery
              .refetch({ throwOnError: true })
              .catch(() => toast.warning("Could not refresh branches."))
          },
          onError: (error) => {
            console.error("Failed to fetch remote branches:", error)
          },
        },
      )
    }
  }, [validatedProject?.path, fetchRemoteMutation, branchesQuery])

  const handleRefreshBranchesRef = useRef(handleRefreshBranches)
  handleRefreshBranchesRef.current = handleRefreshBranches

  const branches = useMemo(() => {
    if (!branchesQuery.data) return []

    const { local, remote, defaultBranch } = branchesQuery.data
    const result: Array<{
      name: string
      type: "local" | "remote"
      protected: boolean
      isDefault: boolean
      committedAt: string | null
      authorName: null
    }> = []

    for (const { branch, lastCommitDate } of local) {
      result.push({
        name: branch,
        type: "local",
        protected: false,
        isDefault: branch === defaultBranch,
        committedAt: lastCommitDate ? new Date(lastCommitDate).toISOString() : null,
        authorName: null,
      })
    }

    for (const name of remote) {
      result.push({
        name: name,
        type: "remote",
        protected: false,
        isDefault: name === defaultBranch,
        committedAt: null,
        authorName: null,
      })
    }

    return result.sort((a, b) => {
      if (a.isDefault && !b.isDefault) return -1
      if (!a.isDefault && b.isDefault) return 1
      if (a.type !== b.type) return a.type === "local" ? -1 : 1
      return a.name.localeCompare(b.name)
    })
  }, [branchesQuery.data])

  const filteredBranches = useMemo(() => {
    if (!branchSearch.trim()) return branches
    const search = branchSearch.toLowerCase()
    return branches.filter((b) => b.name.toLowerCase().includes(search))
  }, [branches, branchSearch])

  const branchVirtualizer = useVirtualizer({
    count: filteredBranches.length,
    getScrollElement: () => branchListRef.current,
    estimateSize: () => 28,
    overscan: 5,
    enabled: branchPopoverOpen,
  })

  useEffect(() => {
    if (branchPopoverOpen) {
      const timer = setTimeout(() => {
        branchVirtualizer.measure()
      }, 0)
      return () => clearTimeout(timer)
    }
  }, [branchPopoverOpen])

  const formatRelativeTime = (dateString: string | null): string => {
    if (!dateString) return ""
    return formatTimeAgo(dateString)
  }

  useEffect(() => {
    if (branchesQuery.data?.defaultBranch && validatedProject?.id && !selectedBranch) {
      const defaultBranchObj =
        branches.find(
          (b) => b.name === branchesQuery.data.defaultBranch && b.isDefault && b.type === "local",
        ) ||
        branches.find(
          (b) => b.name === branchesQuery.data.defaultBranch && b.isDefault && b.type === "remote",
        )
      const branchType = defaultBranchObj?.type || "local"
      setSelectedBranch(branchesQuery.data.defaultBranch, branchType)
    }
  }, [
    branchesQuery.data?.defaultBranch,
    validatedProject?.id,
    selectedBranch,
    setSelectedBranch,
    branches,
  ])

  const lastSavedTextRef = useRef<string>("")

  const prevSelectedDraftIdRef = useRef<string | null>(null)

  useEffect(() => {
    const restoreAction = getNewChatDraftRestoreAction(
      prevSelectedDraftIdRef.current,
      selectedDraftId,
    )
    if (restoreAction === "none") return

    prevSelectedDraftIdRef.current = selectedDraftId

    if (!selectedDraftId) {
      if (restoreAction === "clear") {
        currentDraftIdRef.current = null
        onDraftIdChange?.(null)
        lastSavedTextRef.current = ""
        if (editorRef.current) {
          editorRef.current.clear()
          setHasContent(false)
        }

        if (validatedProject?.path) {
          handleRefreshBranchesRef.current()
        }
      }
      return
    }

    const globalDrafts = loadGlobalDrafts()
    const draft = globalDrafts[selectedDraftId] as NewChatDraft | undefined
    if (draft?.text) {
      const destination = resolveNewChatDraftDestination(draft)
      setChatScope(destination.scope)
      setSelectedTaskId(null)

      if (destination.project) {
        const liveProject = projectsList?.find((project) => project.id === destination.project?.id)
        const project = liveProject ?? destination.project
        const gitProvider =
          project.gitProvider === "github" ||
          project.gitProvider === "gitlab" ||
          project.gitProvider === "bitbucket"
            ? project.gitProvider
            : null

        setSelectedProject({
          id: project.id,
          name: project.name,
          path: project.path,
          gitRemoteUrl: liveProject?.gitRemoteUrl,
          gitProvider,
          gitOwner: project.gitOwner,
          gitRepo: project.gitRepo,
        })
      }

      currentDraftIdRef.current = selectedDraftId
      onDraftIdChange?.(selectedDraftId)
      lastSavedTextRef.current = draft.text

      if (editorRef.current) {
        editorRef.current.setValue(draft.text)
        setHasContent(true)
      } else {
        const timeoutId = setTimeout(() => {
          editorRef.current?.setValue(draft.text)
          setHasContent(true)
        }, 50)
        return () => clearTimeout(timeoutId)
      }
    }
  }, [onDraftIdChange, projectsList, selectedDraftId, setSelectedProject, validatedProject?.path])

  useEffect(() => {
    const editor = editorRef.current
    const element = editor?.element
    if (!element?.isConnected || !element.isContentEditable) return

    if (!isMobileFullscreen) editor?.focus()
    if (startupTraceEnabled && element.checkVisibility({ visibilityProperty: true })) {
      markNewChatPhase("composer-editable", { focused: document.activeElement === element })
    }
  }, [isMobileFullscreen])

  useEffect(() => {
    onDraftIdChange?.(selectedDraftId)
  }, [onDraftIdChange, selectedDraftId])

  const persistDraftDestination = useCallback((scope: ChatScope, project: SelectedProject) => {
    if (!currentDraftIdRef.current) return
    updateNewChatDraftDestination(
      currentDraftIdRef.current,
      scope !== "global" && project
        ? {
            id: project.id,
            name: project.name,
            path: project.path,
            gitOwner: project.gitOwner,
            gitRepo: project.gitRepo,
            gitProvider: project.gitProvider,
          }
        : undefined,
    )
  }, [])

  useEffect(() => {
    return () => {
      if (currentDraftIdRef.current) {
        markDraftVisible(currentDraftIdRef.current)
      }
    }
  }, [])

  const filteredRepos = repos
    .filter(
      (repo) =>
        repo.name.toLowerCase().includes(repoSearchQuery.toLowerCase()) ||
        repo.full_name.toLowerCase().includes(repoSearchQuery.toLowerCase()),
    )
    .sort((a, b) => {
      const aHasPreview = a.sandbox_status === "ready"
      const bHasPreview = b.sandbox_status === "ready"
      if (aHasPreview && !bHasPreview) return -1
      if (!aHasPreview && bHasPreview) return 1

      const aDate = a.pushed_at ? new Date(a.pushed_at).getTime() : 0
      const bDate = b.pushed_at ? new Date(b.pushed_at).getTime() : 0
      return bDate - aDate
    })

  const utils = trpc.useUtils()
  const createChatMutation = trpc.chats.create.useMutation({
    onMutate: () => ({
      reasoningOutputEnabled,
      selectedClaudeEffort,
      antigravityEffort: antigravity.nativeEffort,
    }),
    onSuccess: (data, input, selection) => {
      if (startupTraceEnabled && "creationTiming" in data)
        markNewChatPhase("create-acknowledged", { chatId: data.id, ...data.creationTiming })
      appStore.set(
        lastMessagedProjectIdAtom,
        chatScope === "global" ? null : (validatedProject?.id ?? null),
      )
      editorRef.current?.clear()
      clearImages()
      clearFiles()
      clearPastedTexts()
      fileContentsRef.current.clear()
      clearCurrentDraft()
      const ids = [data.id]
      if (data.subChats?.[0]?.id) {
        const firstSubChatId = data.subChats[0].id
        ids.push(firstSubChatId)
        setPendingInitialGenerationIds((prev) => new Set([...prev, firstSubChatId]))
        if (selection) {
          if (input.harness === "antigravity" && input.model && selection.antigravityEffort) {
            const effort = selection.antigravityEffort
            appStore.set(antigravityEffortSelectionsAtom, (current) => ({
              ...current,
              [firstSubChatId + ":" + input.model]: effort,
            }))
          }
          appStore.set(
            subChatReasoningEnabledAtomFamily(firstSubChatId),
            selection.reasoningOutputEnabled,
          )
          if (input.harness === "claude-code") {
            appStore.set(
              subChatClaudeEffortAtomFamily(firstSubChatId),
              selection.selectedClaudeEffort,
            )
          }
        }
        utils.chats.getTranscript.setData(
          { chatId: data.id, subChatId: firstSubChatId },
          {
            id: firstSubChatId,
            chatId: data.id,
            messages: data.subChats[0].messages,
            updatedAt: data.subChats[0].updatedAt,
            workerReplyRepairs: [],
          },
        )
      }
      utils.chats.getMetadata.setData(
        { id: data.id },
        {
          ...data,
          hasProviderIntent: true,
          subChats: data.subChats.map(({ messages: _messages, ...subChat }) => subChat),
        },
      )
      utils.chats.list.setData({}, (current) => upsertChatInSidebarOrder(current, data))
      setJustCreatedIds((prev) => new Set([...prev, ...ids]))
      setSelectedChatId(data.id)
      setSelectedChatIsRemote(false)
      setChatSourceMode("local")
      utils.chats.list.invalidate(undefined, undefined, { throwOnError: true }).catch(() => {
        toast.warning("Could not refresh the chat list.")
      })
    },
    onError: (error) => {
      toast.error(error.message)
    },
  })

  const openFolder = trpc.projects.openFolder.useMutation({
    onSuccess: (project) => {
      if (project) {
        utils.projects.list.setData(undefined, (oldData) => {
          if (!oldData) return [project]
          const exists = oldData.some((p) => p.id === project.id)
          if (exists) {
            return oldData.map((p) =>
              p.id === project.id ? { ...p, updatedAt: project.updatedAt } : p,
            )
          }
          return [project, ...oldData]
        })

        setSelectedProject({
          id: project.id,
          name: project.name,
          path: project.path,
          gitRemoteUrl: project.gitRemoteUrl,
          gitProvider: project.gitProvider as "github" | "gitlab" | "bitbucket" | null,
          gitOwner: project.gitOwner,
          gitRepo: project.gitRepo,
        })
      }
    },
  })

  const handleOpenFolder = async () => {
    await openFolder.mutateAsync()
  }

  const trpcUtils = trpc.useUtils()

  const handleSend = useCallback(async () => {
    markNewChatPhase("send")
    await finishVoiceBeforeSend()

    if (agentProfileSelection && "invalid" in agentProfileSelection) {
      toast.error("Resolve the selected Agent Profile error before starting this Chat.")
      return
    }
    if (modelBlockedReason) {
      toast.error(modelBlockedReason)
      return
    }
    const originalEditor = editorRef.current?.element
    const original = editorRef.current?.getValue()
    if (newChatHarness === "claude-code" && !hasCustomClaudeConfig && !availableModels.isOffline) {
      const issue = await availableModels.verifyModel(profile?.model ?? lastSelectedModelId)
      if (issue) {
        toast.error(issue)
        return
      }
    }

    let submissionModel = agentProfileSelection?.model ?? selectedChatModel
    if (newChatHarness === "codex" && (!liveCodexModels || codexCatalog.isFetching)) {
      const live = await trpcUtils.codex.listModels.fetch().catch(() => undefined)
      const verifiedId = resolveNewCodexModel(live, savedCodexModel, lastSelectedCodexModelId)
      const issue = live
        ? codexSelectionIssue(live, profile?.model ?? verifiedId ?? "", selectedCodexReasoning)
        : "Codex could not load its models. Refresh the list to try again."
      if (issue) {
        toast.error(issue)
        return
      }
      if (!agentProfileSelection?.model && verifiedId)
        submissionModel = `${verifiedId}/${selectedCodexReasoning}`
    }
    if (editorRef.current?.element !== originalEditor || editorRef.current?.getValue() !== original)
      return
    if (!agentProfileSelection && selectedAgent.id === "local" && !localModelPicker.canLaunch) {
      toast.error("Choose a refreshed, chat-capable local model before launch.")
      setSettingsActiveTab("local-models")
      setSettingsDialogOpen(true)
      return
    }
    let message = editorRef.current?.getValue() || ""

    const hasText = message.trim().length > 0
    const hasImages = images.filter((img) => !img.isLoading && img.url).length > 0
    const hasFiles = files.filter((f) => !f.isLoading).length > 0
    const hasPastedTexts = pastedTexts.length > 0

    const requiresProject = chatScope === "project" || chatScope === "task"
    const requiresTask = chatScope === "task"

    if (
      (!hasText && !hasImages && !hasFiles && !hasPastedTexts) ||
      (requiresProject && !validatedProject) ||
      (requiresTask && !selectedTask)
    ) {
      return
    }

    const slashMatch = message.match(/^\/(\S+)\s*(.*)$/s)
    if (slashMatch) {
      const [, commandName, args] = slashMatch

      const builtinNames = new Set(BUILTIN_SLASH_COMMANDS.map((cmd) => cmd.name))
      if (!builtinNames.has(commandName)) {
        try {
          const commands = await trpcUtils.commands.list.fetch({
            projectPath: validatedProject?.path,
          })
          const cmd = commands.find((c) => c.name.toLowerCase() === commandName.toLowerCase())

          if (cmd) {
            const { content } = await trpcUtils.commands.getContent.fetch({
              path: cmd.path,
            })
            message = content.replace(/\$ARGUMENTS/g, args.trim())
          }
        } catch (error) {
          console.error("Failed to process custom command:", error)
        }
      }
    }

    type MessagePart =
      | { type: "text"; text: string }
      | {
          type: "data-image"
          data: {
            url: string
            mediaType?: string
            filename?: string
            base64Data?: string
          }
        }
      | {
          type: "file-content"
          filePath: string
          content: string
        }

    const parts: MessagePart[] = images
      .filter((img) => !img.isLoading && img.url)
      .map((img) => ({
        type: "data-image" as const,
        data: {
          url: img.url!,
          mediaType: img.mediaType,
          filename: img.filename,
          base64Data: img.base64Data,
        },
      }))

    let finalMessage = message.trim()
    if (pastedTexts.length > 0) {
      const pastedMentions = pastedTexts
        .map((pt) => {
          const sanitizedPreview = pt.preview.replace(/[:\[\]|]/g, "")
          const prefix =
            pt.kind === "chatHistory" ? MENTION_PREFIXES.CHAT_HISTORY : MENTION_PREFIXES.PASTED
          return `@[${prefix}${pt.size}:${sanitizedPreview}|${pt.filePath}]`
        })
        .join(" ")
      finalMessage = pastedMentions + (finalMessage ? " " + finalMessage : "")
    }

    if (finalMessage) {
      parts.push({ type: "text" as const, text: finalMessage })
    }

    if (fileContentsRef.current.size > 0) {
      for (const [mentionId, content] of fileContentsRef.current.entries()) {
        const filePath = mentionId.replace(/^file:(local|external):/, "")
        parts.push({
          type: "file-content" as const,
          filePath,
          content,
        })
      }
    }

    markNewChatPhase("create-requested")
    createChatMutation.mutate({
      projectId: chatScope === "global" ? undefined : validatedProject?.id,
      taskId: chatScope === "task" ? selectedTask?.id : undefined,
      scope: chatScope,
      name: initialChatName(message, chatTitleGenerationEnabled),
      harness: agentProfileSelection?.harness ?? selectedAgent.id,
      model: submissionModel,
      runtimePreference: agentProfileSelection ? "auto" : runtimePreference,
      permissionMode:
        (agentProfileSelection?.permissionMode as NewChatPermissionMode | undefined) ??
        permissionModeOverride ??
        undefined,
      agentProfile: agentProfileSelection?.profile,
      confirmedAgentProfileDigest: agentProfileSelection?.digest,
      initialMessageParts: parts.length > 0 ? parts : undefined,
      baseBranch:
        chatScope === "project" && workMode === "worktree"
          ? selectedBranch || undefined
          : undefined,
      branchType:
        chatScope === "project" && workMode === "worktree" ? selectedBranchType : undefined,
      useWorktree: chatScope === "task" || (chatScope === "project" && workMode === "worktree"),
      mode: agentMode,
    })
  }, [
    chatScope,
    validatedProject?.id,
    validatedProject?.path,
    selectedTask,
    createChatMutation,
    hasContent,
    chatTitleGenerationEnabled,
    selectedBranch,
    selectedBranchType,
    workMode,
    images,
    files,
    pastedTexts,
    selectedChatModel,
    selectedAgent.id,
    runtimePreference,
    permissionModeOverride,
    agentMode,
    reasoningOutputEnabled,
    trpcUtils,
    finishVoiceBeforeSend,
    localModelPicker.canLaunch,
    modelBlockedReason,
    availableModels,
    hasCustomClaudeConfig,
    lastSelectedModelId,
    newChatHarness,
    liveCodexModels,
    codexCatalog.isFetching,
    savedCodexModel,
    lastSelectedCodexModelId,
    profile?.model,
    selectedCodexReasoning,
    agentProfileSelection,
    setSettingsActiveTab,
    setSettingsDialogOpen,
  ])

  const submitNewChat = useCallback(() => {
    handleSend().catch(() => toast.error("Could not start this chat. Try again."))
  }, [handleSend])

  const handleMentionSelect = useCallback((mention: FileMentionOption) => {
    if (mention.type === "category") {
      if (mention.id === "files") {
        setShowingFilesList(true)
        return
      }
      if (mention.id === "skills") {
        setShowingSkillsList(true)
        return
      }
      if (mention.id === "agents") {
        setShowingAgentsList(true)
        return
      }
      if (mention.id === "tools") {
        setShowingToolsList(true)
        return
      }
    }

    editorRef.current?.insertMention(mention)
    setShowMentionDropdown(false)
    setShowingFilesList(false)
    setShowingSkillsList(false)
    setShowingAgentsList(false)
    setShowingToolsList(false)
  }, [])

  const handleContentChange = useCallback(
    (hasContent: boolean) => {
      setHasContent(hasContent)
      const text = editorRef.current?.getValue() || ""

      if (text === lastSavedTextRef.current) {
        return
      }
      lastSavedTextRef.current = text

      if (text.trim()) {
        const draftId = ensureCurrentDraftId()

        updateNewChatDraftText(
          draftId,
          text,
          chatScope !== "global" && validatedProject
            ? {
                id: validatedProject.id,
                name: validatedProject.name,
                path: validatedProject.path,
                gitOwner: validatedProject.gitOwner,
                gitRepo: validatedProject.gitRepo,
                gitProvider: validatedProject.gitProvider,
              }
            : undefined,
        )
      } else if (currentDraftIdRef.current) {
        deleteNewChatDraft(currentDraftIdRef.current)
        currentDraftIdRef.current = null
        onDraftIdChange?.(null)
      }
    },
    [chatScope, ensureCurrentDraftId, onDraftIdChange, validatedProject],
  )

  const clearCurrentDraft = useCallback(() => {
    if (!currentDraftIdRef.current) return

    deleteNewChatDraft(currentDraftIdRef.current)
    currentDraftIdRef.current = null
    onDraftIdChange?.(null)
    setSelectedDraftId(null)
  }, [onDraftIdChange, setSelectedDraftId])

  const handleMentionTrigger = useCallback(
    ({ searchText, rect }: { searchText: string; rect: DOMRect }) => {
      if (validatedProject) {
        setMentionSearchText(searchText)
        setMentionPosition({ top: rect.top, left: rect.left })
        setShowingFilesList(false)
        setShowingSkillsList(false)
        setShowingAgentsList(false)
        setShowingToolsList(false)
        setShowMentionDropdown(true)
      }
    },
    [validatedProject],
  )

  const handleCloseTrigger = useCallback(() => {
    setShowMentionDropdown(false)
    setShowingFilesList(false)
    setShowingSkillsList(false)
    setShowingAgentsList(false)
    setShowingToolsList(false)
  }, [])

  const handleSlashTrigger = useCallback(
    ({ searchText, rect }: { searchText: string; rect: DOMRect }) => {
      setSlashSearchText(searchText)
      setSlashPosition({ top: rect.top, left: rect.left })
      setShowSlashDropdown(true)
    },
    [],
  )

  const handleCloseSlashTrigger = useCallback(() => {
    setShowSlashDropdown(false)
  }, [])

  const handleSlashSelect = useCallback(
    (command: SlashCommandOption) => {
      editorRef.current?.clearSlashCommand()
      setShowSlashDropdown(false)

      if (command.category === "builtin") {
        switch (command.name) {
          case "clear":
            editorRef.current?.clear()
            return
          case "plan":
            if (agentMode !== "planner") {
              setAgentMode("planner")
            }
            return
          case "write":
            setAgentMode("write")
            return
          case "review":
            setAgentMode("reviewer")
            return
        }
      }

      editorRef.current?.setValue(`/${command.name} `)
    },
    [agentMode],
  )

  const handlePaste = useCallback(
    (e: React.ClipboardEvent) => handlePasteEvent(e, attachDraftFiles, addPastedText),
    [attachDraftFiles, addPastedText],
  )

  const [isDragOver, setIsDragOver] = useState(false)

  const [isFocused, setIsFocused] = useState(false)

  const handleDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault()
    setIsDragOver(true)
  }, [])

  const handleDragLeave = useCallback((e: React.DragEvent) => {
    e.preventDefault()
    setIsDragOver(false)
  }, [])

  const TEXT_FILE_EXTENSIONS = new Set([
    ".ts",
    ".tsx",
    ".js",
    ".jsx",
    ".mjs",
    ".cjs",
    ".py",
    ".rb",
    ".go",
    ".rs",
    ".java",
    ".kt",
    ".swift",
    ".c",
    ".cpp",
    ".h",
    ".hpp",
    ".cs",
    ".php",
    ".lua",
    ".r",
    ".m",
    ".mm",
    ".scala",
    ".clj",
    ".ex",
    ".exs",
    ".hs",
    ".elm",
    ".erl",
    ".fs",
    ".fsx",
    ".ml",
    ".v",
    ".vhdl",
    ".zig",
    ".json",
    ".yaml",
    ".yml",
    ".toml",
    ".xml",
    ".ini",
    ".env",
    ".conf",
    ".cfg",
    ".properties",
    ".plist",
    ".html",
    ".htm",
    ".css",
    ".scss",
    ".sass",
    ".less",
    ".vue",
    ".svelte",
    ".astro",
    ".md",
    ".mdx",
    ".rst",
    ".txt",
    ".text",
    ".svg",
    ".sh",
    ".bash",
    ".zsh",
    ".fish",
    ".ps1",
    ".bat",
    ".cmd",
    ".sql",
    ".graphql",
    ".gql",
    ".prisma",
    ".dockerfile",
    ".makefile",
    ".gitignore",
    ".gitattributes",
    ".editorconfig",
    ".eslintrc",
    ".prettierrc",
  ])

  const MAX_FILE_SIZE_FOR_CONTENT = 100 * 1024

  const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp"])

  const processDrop = useCallback(
    async (e: React.DragEvent) => {
      e.preventDefault()
      setIsDragOver(false)
      const droppedFiles = Array.from(e.dataTransfer.files)

      const imageFiles: File[] = []
      const otherFiles: File[] = []

      for (const file of droppedFiles) {
        const ext = file.name.includes(".") ? "." + file.name.split(".").pop()?.toLowerCase() : ""
        if (IMAGE_EXTENSIONS.has(ext)) {
          imageFiles.push(file)
        } else {
          otherFiles.push(file)
        }
      }

      if (imageFiles.length > 0) {
        attachDraftFiles(imageFiles)
      }

      for (const file of otherFiles) {
        const filePath: string | undefined =
          window.webUtils?.getPathForFile?.(file) || (file as File & { path?: string }).path

        let mentionId: string
        let mentionPath: string

        if (validatedProject?.path && filePath && filePath.startsWith(validatedProject.path)) {
          const relativePath = filePath.slice(validatedProject.path.length).replace(/^\//, "")
          mentionId = `file:local:${relativePath}`
          mentionPath = relativePath
        } else if (filePath) {
          mentionId = `file:external:${filePath}`
          mentionPath = filePath
        } else {
          mentionId = `file:external:${file.name}`
          mentionPath = file.name
        }

        const fileName = file.name
        const ext = fileName.includes(".") ? "." + fileName.split(".").pop()?.toLowerCase() : ""
        const hasExtension = ext !== ""
        const isTextFile = hasExtension && TEXT_FILE_EXTENSIONS.has(ext)
        const isSmallEnough = file.size <= MAX_FILE_SIZE_FOR_CONTENT

        if (isTextFile && isSmallEnough && filePath) {
          editorRef.current?.insertMention({
            id: mentionId,
            label: fileName,
            path: mentionPath,
            repository: "local",
            type: "file",
          })

          try {
            const content = await file.text()
            fileContentsRef.current.set(mentionId, content)
          } catch (err) {
            console.error(`[handleDrop] Failed to read file content ${filePath}:`, err)
          }
        } else {
          editorRef.current?.insertMention({
            id: mentionId,
            label: fileName,
            path: mentionPath,
            repository: "local",
            type: "file",
          })
        }
      }

      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          editorRef.current?.focus()
        })
      })
    },
    [validatedProject?.path, attachDraftFiles, trpcUtils],
  )

  const handleDrop = useCallback(
    (event: React.DragEvent) => {
      processDrop(event).catch(() => toast.error("Could not add the dropped files."))
    },
    [processDrop],
  )

  const contextItems =
    images.length > 0 || files.length > 0 || pastedTexts.length > 0 ? (
      <div className="flex flex-wrap items-center gap-[6px]">
        {(() => {
          const allImages = images
            .filter((img) => img.url && !img.isLoading)
            .map((img) => ({
              id: img.id,
              filename: img.filename,
              url: img.url,
            }))

          return images.map((img, idx) => (
            <AgentImageItem
              key={img.id}
              id={img.id}
              filename={img.filename}
              url={img.url}
              isLoading={img.isLoading}
              onRemove={() => removeImage(img.id)}
              onAttachMarked={(file) => attachDraftFiles([file])}
              allImages={allImages}
              imageIndex={idx}
            />
          ))
        })()}
        {files.map((f) => (
          <AgentFileItem
            key={f.id}
            id={f.id}
            filename={f.filename}
            url={f.url || ""}
            size={f.size}
            isLoading={f.isLoading}
            onRemove={() => removeFile(f.id)}
          />
        ))}
        {pastedTexts.map((pt) => (
          <AgentPastedTextItem
            key={pt.id}
            filePath={pt.filePath}
            filename={pt.filename}
            size={pt.size}
            preview={pt.preview}
            onRemove={() => removePastedText(pt.id)}
          />
        ))}
      </div>
    ) : null

  const handleContainerClick = useCallback((e: React.MouseEvent) => {
    if (
      e.target === e.currentTarget ||
      !(e.target as HTMLElement).closest("button, [contenteditable]")
    ) {
      editorRef.current?.focus()
    }
  }, [])

  return (
    <div className="flex h-full flex-col relative">
      <div className="flex-shrink-0 flex items-center justify-between bg-background p-1.5">
        <div className="flex-1 min-w-0 flex items-center gap-2">
          {isMobileFullscreen ? (
            <Button
              variant="ghost"
              size="icon"
              onClick={onBackToChats}
              className="h-7 w-7 p-0 hover:bg-foreground/10 transition-[background-color,transform] duration-150 ease-out active:scale-[0.97] flex-shrink-0 rounded-md"
              aria-label="All projects"
            >
              <AlignJustify className="h-4 w-4" />
            </Button>
          ) : (
            <AgentsHeaderControls
              isSidebarOpen={sidebarOpen}
              onToggleSidebar={() => setSidebarOpen((prev) => !prev)}
              hasUnseenChanges={hasAnyUnseenChanges}
            />
          )}
        </div>
      </div>

      <div className="flex flex-1 items-center justify-center overflow-y-auto relative">
        <div className="w-full max-w-2xl space-y-4 md:space-y-6 relative z-10 px-4">
          <div className="text-center">
            <h1 className="text-2xl md:text-4xl font-medium tracking-tight">
              {chatScope === "global"
                ? "Start a global chat"
                : chatScope === "task"
                  ? "Start a task chat"
                  : "Start a project chat"}
            </h1>
            {chatScope === "project" && validatedProject?.name ? (
              <p className="mt-2 text-sm text-muted-foreground">
                For
                <span
                  className="ml-2 text-base font-semibold md:text-lg"
                  style={{ color: selectedProjectColor }}
                >
                  {validatedProject.name}
                </span>
              </p>
            ) : (
              <p className="mt-2 text-sm text-muted-foreground">
                {chatScope === "global"
                  ? "No repo is attached until you choose one."
                  : chatScope === "task"
                    ? selectedTask
                      ? `${validatedProject?.name ?? "Project"} / ${selectedTask.name}`
                      : "Choose a task before sending."
                    : "Choose a repo before sending."}
              </p>
            )}
          </div>

          <div
            className="relative w-full"
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
          >
            <div
              className="relative w-full cursor-text"
              data-tour="prompt"
              onClick={handleContainerClick}
            >
              <div className="mb-2 ml-[5px] flex flex-wrap items-center gap-2" data-tour="scope">
                <div className="flex items-center gap-1 rounded-md bg-muted/40 p-0.5">
                  {(["global", "project", "task"] as const).map((scope) => {
                    const disabled =
                      (scope === "project" && !validatedProject) ||
                      (scope === "task" && (!validatedProject || !projectTasks?.length))
                    return (
                      <button
                        key={scope}
                        type="button"
                        disabled={disabled}
                        onClick={() => {
                          setChatScope(scope)
                          persistDraftDestination(scope, validatedProject)
                        }}
                        className={cn(
                          "rounded px-2 py-1 text-xs font-medium transition-colors",
                          chatScope === scope
                            ? "bg-background text-foreground shadow-sm"
                            : "text-muted-foreground hover:text-foreground",
                          disabled && "cursor-not-allowed opacity-50 hover:text-muted-foreground",
                        )}
                      >
                        {scope === "global" ? "Global" : scope === "project" ? "Project" : "Task"}
                      </button>
                    )
                  })}
                </div>

                <ProjectSelector
                  onProjectChange={(project) => persistDraftDestination(chatScope, project)}
                />

                {chatScope === "task" && validatedProject && (
                  <DropdownMenu>
                    <DropdownMenuTrigger
                      disabled={!projectTasks?.length}
                      className="flex items-center gap-1.5 px-2 py-1 text-xs text-muted-foreground hover:text-foreground transition-[background-color,color] duration-150 ease-out rounded-md hover:bg-muted/50 outline-offset-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring/70 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <span className="truncate max-w-[140px]">
                        {selectedTask?.name ?? "No tasks"}
                      </span>
                      <IconChevronDown className="h-3 w-3 shrink-0 opacity-50" />
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="start" sideOffset={6} className="min-w-[220px]">
                      {projectTasks?.map((task) => (
                        <DropdownMenuItem
                          key={task.id}
                          onClick={() => setSelectedTaskId(task.id)}
                          className="justify-between gap-2"
                        >
                          <span className="truncate">{task.name}</span>
                          {selectedTaskId === task.id && (
                            <CheckIcon className="h-3.5 w-3.5 shrink-0" />
                          )}
                        </DropdownMenuItem>
                      ))}
                    </DropdownMenuContent>
                  </DropdownMenu>
                )}

                {validatedProject && chatScope === "project" && (
                  <WorkModeSelector
                    value={workMode}
                    onChange={setWorkMode}
                    disabled={createChatMutation.isPending}
                  />
                )}

                {validatedProject && chatScope === "project" && workMode === "worktree" && (
                  <Popover
                    open={branchPopoverOpen}
                    onOpenChange={(open) => {
                      if (!open) {
                        setBranchSearch("")
                      }
                      setBranchPopoverOpen(open)
                    }}
                  >
                    <PopoverTrigger asChild>
                      <button
                        className="flex items-center gap-1.5 px-2 py-1 text-xs text-muted-foreground hover:text-foreground transition-[background-color,color] duration-150 ease-out rounded-md hover:bg-muted/50 outline-offset-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring/70"
                        disabled={branchesQuery.isLoading}
                      >
                        <BranchIcon className="w-4 h-4" />
                        <span className="truncate max-w-[100px]">
                          {selectedBranch || branchesQuery.data?.defaultBranch || "main"}
                        </span>
                        <IconChevronDown className="w-3 h-3 opacity-50" />
                      </button>
                    </PopoverTrigger>
                    <PopoverContent className="w-80 p-0" align="start">
                      <div className="flex items-center gap-1.5 h-7 px-1.5 mx-1 my-1 rounded-md bg-muted/50">
                        <SearchIcon className="h-4 w-4 shrink-0 text-muted-foreground" />
                        <input
                          type="text"
                          placeholder="Search branches..."
                          value={branchSearch}
                          onChange={(e) => setBranchSearch(e.target.value)}
                          className="flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
                          autoFocus
                        />
                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-6 px-1.5 flex items-center gap-1 text-xs shrink-0"
                          onClick={(e) => {
                            e.preventDefault()
                            e.stopPropagation()
                            setCreateBranchDialogOpen(true)
                            setBranchPopoverOpen(false)
                          }}
                        >
                          <Plus className="h-3 w-3" />
                          Create
                        </Button>
                      </div>

                      {filteredBranches.length === 0 ? (
                        <div className="py-6 text-center text-sm text-muted-foreground">
                          No branches found.
                        </div>
                      ) : (
                        <div
                          ref={branchListRef}
                          className="overflow-auto py-1 scrollbar-hide"
                          style={{
                            height: Math.min(filteredBranches.length * 32 + 8, 300),
                          }}
                        >
                          <div
                            style={{
                              height: `${branchVirtualizer.getTotalSize()}px`,
                              width: "100%",
                              position: "relative",
                            }}
                          >
                            {branchVirtualizer.getVirtualItems().map((virtualItem) => {
                              const branch = filteredBranches[virtualItem.index]
                              const isSelected =
                                (selectedBranch === branch.name &&
                                  selectedBranchType === branch.type) ||
                                (!selectedBranch && branch.isDefault && branch.type === "local")
                              return (
                                <button
                                  key={`${branch.type}-${branch.name}`}
                                  onClick={() => {
                                    setSelectedBranch(branch.name, branch.type)
                                    setBranchPopoverOpen(false)
                                    setBranchSearch("")
                                  }}
                                  className={cn(
                                    "flex items-center gap-1.5 w-[calc(100%-8px)] mx-1 px-1.5 text-sm text-left absolute left-0 top-0 rounded-md cursor-default select-none outline-none transition-colors",
                                    isSelected
                                      ? "dark:bg-neutral-800 text-foreground"
                                      : "dark:hover:bg-neutral-800 hover:text-foreground",
                                  )}
                                  style={{
                                    height: `${virtualItem.size}px`,
                                    transform: `translateY(${virtualItem.start}px)`,
                                  }}
                                >
                                  <BranchIcon className="h-4 w-4 text-muted-foreground shrink-0" />
                                  <span className="truncate flex-1">{branch.name}</span>
                                  <span
                                    className={cn(
                                      "text-[10px] px-1.5 py-0.5 rounded shrink-0",
                                      branch.type === "local"
                                        ? "bg-blue-500/10 text-blue-500"
                                        : "bg-orange-500/10 text-orange-500",
                                    )}
                                  >
                                    {branch.type}
                                  </span>
                                  {branch.committedAt && (
                                    <span className="text-xs text-muted-foreground/70 shrink-0">
                                      {formatRelativeTime(branch.committedAt)}
                                    </span>
                                  )}
                                  {branch.isDefault && (
                                    <span className="text-[10px] text-muted-foreground/70 bg-muted px-1.5 py-0.5 rounded shrink-0">
                                      default
                                    </span>
                                  )}
                                  {isSelected && <CheckIcon className="h-4 w-4 shrink-0 ml-auto" />}
                                </button>
                              )
                            })}
                          </div>
                        </div>
                      )}
                    </PopoverContent>
                  </Popover>
                )}

                {validatedProject && (
                  <CreateBranchDialog
                    open={createBranchDialogOpen}
                    onOpenChange={setCreateBranchDialogOpen}
                    projectPath={validatedProject.path}
                    branches={branches}
                    defaultBranch={branchesQuery.data?.defaultBranch || "main"}
                    onBranchCreated={(branchName) => {
                      setSelectedBranch(branchName, "local")
                    }}
                  />
                )}
              </div>
              {featureVisibility.isVisible("agent-profiles") && (
                <NewChatAgentProfileSelector
                  scope={chatScope}
                  projectId={chatScope === "global" ? undefined : validatedProject?.id}
                  taskId={chatScope === "task" ? selectedTask?.id : undefined}
                  permissionMode={effectivePermissionMode}
                  runtimePreference="auto"
                  onSelectionChange={setAgentProfileSelection}
                />
              )}
              <PromptInput
                className={cn(
                  "border bg-input-background relative z-10 p-2 rounded-xl transition-[border-color,box-shadow] duration-150",
                  isDragOver && "border-primary/60 shadow-[0_0_0_1px_hsl(var(--primary)/0.2)]",
                  isFocused &&
                    !isDragOver &&
                    "border-primary/60 shadow-[0_0_0_1px_hsl(var(--primary)/0.18)]",
                )}
                maxHeight={240}
                onSubmit={submitNewChat}
                contextItems={contextItems}
              >
                <PromptInputContextItems />
                <div className="relative">
                  <AgentsMentionsEditor
                    ref={editorRef}
                    onTrigger={handleMentionTrigger}
                    onCloseTrigger={handleCloseTrigger}
                    onSlashTrigger={handleSlashTrigger}
                    onCloseSlashTrigger={handleCloseSlashTrigger}
                    onContentChange={handleContentChange}
                    onSubmit={submitNewChat}
                    onShiftTab={toggleMode}
                    placeholder="Plan, @ for context, / for commands"
                    className={cn(
                      "bg-transparent max-h-[240px] overflow-y-auto p-1",
                      isMobileFullscreen ? "min-h-[56px]" : "min-h-[44px]",
                    )}
                    onPaste={handlePaste}
                    disabled={createChatMutation.isPending}
                    onFocus={() => setIsFocused(true)}
                    onBlur={() => setIsFocused(false)}
                  />
                </div>
                <PromptInputActions className="w-full">
                  <div className="flex items-center gap-0.5 flex-1 min-w-0">
                    <div className="group/model-controls flex min-w-0 items-center gap-1.5">
                      <AgentModelSelector
                        antigravity={antigravity}
                        open={isModelDropdownOpen}
                        onOpenChange={setIsModelDropdownOpen}
                        selectedAgentId={selectedAgent.id as AgentProviderId}
                        onSelectedAgentIdChange={(provider) => {
                          if (provider === "claude-code") {
                            setSelectedAgent(claudeAgent)
                          } else {
                            setSelectedAgent(
                              enabledAgents.find((agent) => agent.id === provider) || fallbackAgent,
                            )
                          }
                          setLastSelectedAgentId(provider)
                        }}
                        selectedModelLabel={selectedModelLabel}
                        reasoningEnabled={reasoningOutputEnabled}
                        onReasoningEnabledChange={setReasoningOutputEnabled}
                        triggerClassName="max-w-[250px] min-w-0"
                        onOpenModelsSettings={() => {
                          setSettingsActiveTab("models")
                          setSettingsDialogOpen(true)
                        }}
                        claude={{
                          models: availableModels.models.filter(
                            (m) => !hiddenModels.includes(m.id),
                          ),
                          selectedModelId: selectedModel?.id,
                          onSelectModel: (modelId) => {
                            setLastSelectedModelId(modelId)
                          },
                          hasCustomModelConfig: hasCustomClaudeConfig,
                          isOffline: availableModels.isOffline && availableModels.hasOllama,
                          ollamaModels: availableModels.ollamaModels,
                          selectedOllamaModel: currentOllamaModel,
                          recommendedOllamaModel: availableModels.recommendedModel,
                          onSelectOllamaModel: setSelectedOllamaModel,
                          isConnected: isClaudeConnected,
                          selectedEffort: selectedClaudeEffort,
                          onSelectEffort: setLastSelectedClaudeEffort,
                        }}
                        codex={{
                          models: codexUiModels,
                          selectedModel: selectedCodexModel,
                          selectedModelId: newCodexModelId ?? "",
                          onSelectModel: (modelId) => {
                            const model = codexUiModels.find((item) => item.id === modelId)
                            if (!model) return
                            const nextReasoning = model.reasoningLevels.includes(
                              lastSelectedCodexReasoning as CodexReasoningLevel,
                            )
                              ? (lastSelectedCodexReasoning as CodexReasoningLevel)
                              : model.reasoningLevels.includes("high")
                                ? "high"
                                : model.reasoningLevels[0]!

                            setLastSelectedCodexModelId(model.id)
                            setLastSelectedCodexReasoning(nextReasoning)
                            if (!model.supportsFastMode) {
                              setLastSelectedCodexFastMode(false)
                            }
                          },
                          selectedReasoning: selectedCodexReasoning,
                          onSelectReasoning: setLastSelectedCodexReasoning,
                          fastModeEnabled: codexFastModeEnabled,
                          onFastModeChange: (enabled) =>
                            setLastSelectedCodexFastMode(
                              selectedCodexModel?.supportsFastMode ? enabled : false,
                            ),
                          isConnected: codexIntegration?.isConnected === true,
                        }}
                        cursor={{
                          models: cursorUiModels,
                          selectedModelId: selectedCursorModel.id,
                          onSelectModel: (modelId) => {
                            const model = cursorUiModels.find((item) => item.id === modelId)
                            if (model) setLastSelectedCursorModelId(model.id)
                          },
                          isConnected: cursorIntegration?.isConnected === true,
                          isLoginPending: cursorLoginMutation.isPending,
                          onLogin: () => cursorLoginMutation.mutate(),
                        }}
                        opencode={{
                          openrouter: {
                            label: "OpenRouter",
                            models: (openrouterCatalog?.models || [])
                              .filter((model) =>
                                enabledOpencodeModels.openrouter.includes(`openrouter/${model.id}`),
                              )
                              .map((model) => ({
                                id: `openrouter/${model.id}`,
                                name: model.label,
                              })),
                            selectedModelId: lastSelectedOpencodeModels.openrouter,
                            onSelectModel: (modelId) =>
                              setLastSelectedOpencodeModels((current) => ({
                                ...current,
                                openrouter: modelId,
                              })),
                          },
                          nanogpt: {
                            label: "NanoGPT",
                            models: (nanogptCatalog?.models || [])
                              .filter((model) =>
                                enabledOpencodeModels.nanogpt.includes(`nanogpt/${model.id}`),
                              )
                              .map((model) => ({
                                id: `nanogpt/${model.id}`,
                                name: model.label,
                              })),
                            selectedModelId: lastSelectedOpencodeModels.nanogpt,
                            onSelectModel: (modelId) =>
                              setLastSelectedOpencodeModels((current) => ({
                                ...current,
                                nanogpt: modelId,
                              })),
                          },
                        }}
                        local={{
                          ...localModelPicker,
                          onOpenSettings: () => {
                            setSettingsActiveTab("local-models")
                            setSettingsDialogOpen(true)
                          },
                        }}
                      />
                      {!(
                        selectedAgent.id === "claude-code" &&
                        (availableModels.isOffline || hasCustomClaudeConfig)
                      ) && (
                        <AgentQuotaPill
                          provider={selectedAgent.id}
                          modelId={selectedChatModel}
                          onOpenUsage={() => {
                            setSettingsActiveTab("usage")
                            setSettingsDialogOpen(true)
                          }}
                        />
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-0.5 ml-auto flex-shrink-0">
                    <input
                      type="file"
                      ref={fileInputRef}
                      hidden
                      multiple
                      onChange={(e) => {
                        const inputFiles = Array.from(e.target.files || [])
                        attachDraftFiles(inputFiles)
                        e.target.value = ""
                      }}
                    />
                    {isVoiceRecording ? (
                      <VoiceWaveIndicator
                        isRecording={isVoiceRecording}
                        audioLevel={voiceAudioLevel}
                      />
                    ) : (
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-7 w-7 rounded-sm outline-offset-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring/70"
                        onClick={() => fileInputRef.current?.click()}
                        disabled={images.length >= 5 && files.length >= 10}
                      >
                        <AttachIcon className="h-4 w-4" />
                      </Button>
                    )}
                    {featureVisibility.isVisible("voice") && (
                      <AgentVoiceButton
                        isRecording={isVoiceRecording}
                        isStarting={isVoiceStarting}
                        isTranscribing={isTranscribing}
                        canCancelTranscription={dictation.canCancelTranscription}
                        voiceInputReady={isVoiceReady}
                        voiceStatusLabel={voiceStatusLabel}
                        onUnavailableClick={showVoiceSetup}
                        onStart={startVoiceFromInput}
                        onStop={stopVoiceFromInput}
                      />
                    )}
                    <div className="ml-0.5">
                      <AgentSendButton
                        isStreaming={false}
                        isSubmitting={createChatMutation.isPending || isUploading}
                        disabled={Boolean(
                          !hasContent ||
                          isUploading ||
                          ((chatScope === "project" || chatScope === "task") &&
                            !validatedProject) ||
                          (chatScope === "task" && !selectedTask) ||
                          modelBlockedReason ||
                          runtimeBlockedReason,
                        )}
                        onClick={submitNewChat}
                        mode={agentMode}
                        hasContent={hasContent}
                      />
                    </div>
                  </div>
                </PromptInputActions>
              </PromptInput>

              {modelBlockedReason && (
                <p role="status" className="mt-2 px-2 text-xs text-muted-foreground">
                  {modelBlockedReason}{" "}
                  <button
                    type="button"
                    className="underline"
                    onClick={() => {
                      if (newChatHarness === "claude-code") availableModels.retry()
                      else if (newChatHarness === "codex") {
                        codexCatalog
                          .refetch({ throwOnError: true })
                          .catch(() => toast.warning("Could not refresh Codex models."))
                      } else antigravity.retry()
                    }}
                  >
                    Refresh models
                  </button>
                </p>
              )}
              {runtimeBlockedReason ? (
                <p role="alert" className="mt-2 px-2 text-xs text-amber-600 dark:text-amber-300">
                  {runtimeBlockedReason} Choose Flapstack Native to launch now.
                </p>
              ) : null}

              <div className="mt-1.5 ml-[5px] flex flex-wrap items-center gap-2 md:mt-2">
                <RuntimeSelector
                  harness={newChatHarness}
                  preference={profile?.runtimePreference ?? runtimePreference}
                  disabled={createChatMutation.isPending}
                />
                <PermissionSelector
                  harness={selectedAgent.id}
                  value={effectivePermissionMode}
                  options={selectableNewChatPermissionModes}
                  onChange={(mode) => {
                    if (mode !== "custom") setPermissionModeOverride(mode)
                  }}
                  disabled={createChatMutation.isPending || isReadOnlyChatMode(agentMode)}
                />
                <AgentModeSelector
                  value={agentMode}
                  onChange={setAgentMode}
                  disabled={createChatMutation.isPending}
                />
              </div>

              <AgentsFileMention
                isOpen={showMentionDropdown && !!validatedProject}
                onClose={() => {
                  setShowMentionDropdown(false)
                  setShowingFilesList(false)
                  setShowingSkillsList(false)
                  setShowingAgentsList(false)
                  setShowingToolsList(false)
                }}
                onSelect={handleMentionSelect}
                searchText={mentionSearchText}
                position={mentionPosition}
                projectPath={validatedProject?.path}
                skillScope={{
                  harness:
                    agentProfileSelection && !("invalid" in agentProfileSelection)
                      ? agentProfileSelection.harness
                      : selectedAgent.id,
                  projectId: chatScope === "global" ? undefined : validatedProject?.id,
                  taskId: chatScope === "task" ? (selectedTaskId ?? undefined) : undefined,
                }}
                showingFilesList={showingFilesList}
                showingSkillsList={showingSkillsList}
                showingAgentsList={showingAgentsList}
                showingToolsList={showingToolsList}
              />

              <AgentsSlashCommand
                isOpen={showSlashDropdown}
                onClose={handleCloseSlashTrigger}
                onSelect={handleSlashSelect}
                searchText={slashSearchText}
                position={slashPosition}
                projectPath={validatedProject?.path}
                mode={agentMode}
                disabledCommands={["clear"]}
              />
            </div>
          </div>
        </div>
      </div>

      {showWorktreeBanner && chatScope === "project" && (
        <div className="absolute bottom-4 right-4 max-w-sm p-3 pb-4 bg-muted/50 backdrop-blur-sm rounded-lg border border-border space-y-3 shadow-lg z-50">
          <p className="text-sm text-muted-foreground">
            Configure a worktree setup script to install dependencies or copy environment variables.
          </p>
          <div className="flex items-center justify-end gap-2">
            <Button variant="secondary" size="sm" onClick={handleConfigureWorktree}>
              Settings
            </Button>
            <Button
              size="sm"
              onClick={() => {
                const prompt = COMMAND_PROMPTS["worktree-setup"]
                if (prompt && validatedProject) {
                  createChatMutation.mutate({
                    projectId: validatedProject.id,
                    scope: "project",
                    name: "Worktree Setup",
                    harness: selectedAgent.id,
                    model: selectedChatModel,
                    initialMessageParts: [{ type: "text", text: prompt }],
                    useWorktree: false,
                    mode: "write",
                  })
                }
              }}
            >
              Fill with AI
            </Button>
          </div>
        </div>
      )}
    </div>
  )
}
