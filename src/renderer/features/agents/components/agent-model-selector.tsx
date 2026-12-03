"use client"

import { Brain, ChevronRight, GripVertical, Zap } from "lucide-react"
import { useAtom, useSetAtom } from "jotai"
import { atomWithStorage } from "jotai/utils"
import {
  lazy,
  Suspense,
  useCallback,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type DragEvent,
  type RefObject,
} from "react"
import {
  codexSummaryPreferencesAtom,
  showLegacyModelsAtom,
  agentsLoginModalOpenAtom,
  codexLoginModalOpenAtom,
} from "../../../lib/atoms"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "../../../components/ui/dialog"
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from "../../../components/ui/command"
import { CheckIcon, IconChevronDown } from "../../../components/ui/icons"
import { Switch } from "../../../components/ui/switch"
import { Button } from "../../../components/ui/button"
import { Popover, PopoverContent, PopoverTrigger } from "../../../components/ui/popover"
import { cn } from "../../../lib/utils"
import type { ClaudeEffortLevel, CodexReasoningLevel } from "../lib/models"
import { formatClaudeEffortLabel, formatCodexReasoningLevelLabel } from "../lib/models"
import { isLegacyPickerModel } from "../../../../shared/model-catalog"
import type { ContinueWithProvider, HandoffSource } from "./compact-handoff-action"
import { getHarnessChipMeta } from "../constants"
import { ProviderChipIcon } from "./provider-chip-icon"
import { useRemainingQuota } from "../lib/remaining-quota"
import { AntigravityQuotaNote, QuotaMeter, QuotaWindowList } from "./agent-quota-pill"

const CompactHandoffAction = lazy(() => import("./compact-handoff-action"))

export type AgentProviderId =
  "claude-code" | "codex" | "antigravity" | "cursor-agent" | "openrouter" | "nanogpt" | "local"

type ClaudeModelOption = {
  id: string
  name: string
  version: string
  efforts?: readonly ClaudeEffortLevel[]
}

type CodexModelOption = {
  id: string
  name: string
  reasoningLevels: readonly CodexReasoningLevel[]
  supportsFastMode?: boolean
}

type CursorModelOption = {
  id: string
  name: string
}

type OpencodeModelOption = { id: string; name: string }
type LocalModelOption = {
  id: string
  name: string
  chat: "supported" | "unsupported" | "unknown"
  tools: "supported" | "unsupported" | "unknown"
  selectable: boolean
  limitations: string[]
}

interface AgentModelSelectorProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  selectedAgentId: AgentProviderId
  onSelectedAgentIdChange: (provider: AgentProviderId) => void
  visibleProviders?: readonly AgentProviderId[]
  selectedModelLabel: string
  reasoningEnabled: boolean
  onReasoningEnabledChange?: (enabled: boolean) => void
  allowProviderSwitch?: boolean
  triggerClassName?: string
  contentClassName?: string
  onOpenModelsSettings?: () => void
  continuationSource?: HandoffSource
  onContinueWithProvider?: ContinueWithProvider
  onDelegateWithProvider?: (provider: AgentProviderId, targetModel: string) => void
  claude: {
    models: ClaudeModelOption[]
    selectedModelId?: string
    onSelectModel: (modelId: string) => void
    hasCustomModelConfig: boolean
    isOffline: boolean
    ollamaModels: string[]
    selectedOllamaModel?: string
    recommendedOllamaModel?: string
    onSelectOllamaModel: (modelId: string) => void
    isConnected: boolean
    selectedEffort: ClaudeEffortLevel
    onSelectEffort: (effort: ClaudeEffortLevel) => void
  }
  codex: {
    models: CodexModelOption[]
    selectedModel: CodexModelOption | undefined
    selectedModelId: string
    onSelectModel: (modelId: string) => void
    selectedReasoning: CodexReasoningLevel
    onSelectReasoning: (reasoning: CodexReasoningLevel) => void
    fastModeEnabled: boolean
    onFastModeChange: (enabled: boolean) => void
    isConnected: boolean
  }
  cursor: {
    models: CursorModelOption[]
    selectedModelId: string
    onSelectModel: (modelId: string) => void
    isConnected: boolean
    isLoginPending: boolean
    onLogin: () => void
  }
  antigravity: {
    models: { id: string; name: string }[]
    selectedModelId?: string | null
    onSelectModel: (id: string) => void
    status: string | null
    canRetry: boolean
    retry: () => void
    efforts: { id: string; label: string; selected: boolean; onSelect: () => void }[]
    selectedEffort?: string
  }
  opencode?: Record<
    "openrouter" | "nanogpt",
    {
      label: string
      models: OpencodeModelOption[]
      selectedModelId: string
      onSelectModel: (modelId: string) => void
    }
  >
  local?: {
    catalogState:
      "not-checked" | "invalid-endpoint" | "ready" | "empty" | "stale" | "unavailable" | "error"
    models: LocalModelOption[]
    selectedModelId: string | null
    canLaunch: boolean
    onSelectModel: (modelId: string | null) => void
    onOpenSettings: () => void
  }
}

const EMPTY_OPENCODE_PROVIDERS: NonNullable<AgentModelSelectorProps["opencode"]> = {
  openrouter: { label: "OpenRouter", models: [], selectedModelId: "", onSelectModel: () => {} },
  nanogpt: { label: "NanoGPT", models: [], selectedModelId: "", onSelectModel: () => {} },
}

type FlatModelItem =
  | { type: "claude"; model: ClaudeModelOption }
  | { type: "codex"; model: CodexModelOption }
  | { type: "cursor"; model: CursorModelOption }
  | { type: "antigravity"; model: { id: string; name: string } }
  | { type: "opencode"; provider: "openrouter" | "nanogpt"; model: OpencodeModelOption }
  | { type: "local"; model: LocalModelOption }
  | { type: "ollama"; modelName: string; isRecommended: boolean }
  | { type: "custom" }

type ModelGroup = {
  id: AgentProviderId
  label: string
  items: FlatModelItem[]
}

const modelPickerOrderAtom = atomWithStorage<Partial<Record<AgentProviderId, string[]>>>(
  "preferences:model-picker-order",
  {},
  undefined,
  { getOnInit: true },
)

function getItemKey(item: FlatModelItem): string {
  switch (item.type) {
    case "opencode":
      return `${item.provider}-${item.model.id}`
    case "ollama":
      return `ollama-${item.modelName}`
    case "custom":
      return "custom"
    default:
      return `${item.type}-${item.model.id}`
  }
}

function dropPosition(event: DragEvent<HTMLDivElement>): "before" | "after" {
  const row = event.currentTarget.getBoundingClientRect()
  return event.clientY < row.top + row.height / 2 ? "before" : "after"
}

function ModelTuningPopover({
  open,
  onOpenChange,
  selectedAgentId,
  reasoningEnabled,
  onReasoningEnabledChange,
  claude,
  codex,
  antigravity,
}: Pick<
  AgentModelSelectorProps,
  | "open"
  | "onOpenChange"
  | "selectedAgentId"
  | "reasoningEnabled"
  | "onReasoningEnabledChange"
  | "claude"
  | "codex"
  | "antigravity"
>) {
  const selectedClaudeModel = claude.models.find((model) => model.id === claude.selectedModelId)
  const claudeEfforts =
    selectedAgentId === "claude-code" && !claude.isOffline && !claude.hasCustomModelConfig
      ? selectedClaudeModel?.efforts
      : undefined
  const selectedClaudeEffort = claudeEfforts?.includes(claude.selectedEffort)
    ? claude.selectedEffort
    : claudeEfforts?.includes("high")
      ? "high"
      : claudeEfforts?.[0]

  const [summaryPreferences, setSummaryPreferences] = useAtom(codexSummaryPreferencesAtom)
  const summaryKey = JSON.stringify([
    codex.selectedModelId,
    codex.selectedModel?.reasoningLevels.length ? codex.selectedReasoning : null,
  ])
  const selectedCodexModel = codex.selectedModel
  const codexReasoningLevels =
    selectedAgentId === "codex" ? selectedCodexModel?.reasoningLevels : undefined
  const selectedCodexReasoning =
    selectedAgentId === "codex" && (!selectedCodexModel || codexReasoningLevels?.length)
      ? codex.selectedReasoning
      : undefined
  const fastModeAvailable =
    selectedAgentId === "codex" && selectedCodexModel?.supportsFastMode === true
  const fastModeEnabled = fastModeAvailable && codex.fastModeEnabled

  const selectedValue =
    selectedAgentId === "claude-code" && selectedClaudeEffort
      ? formatClaudeEffortLabel(selectedClaudeEffort)
      : selectedAgentId === "codex" && selectedCodexReasoning
        ? formatCodexReasoningLevelLabel(selectedCodexReasoning)
        : selectedAgentId === "antigravity"
          ? antigravity?.selectedEffort
          : null

  const options =
    selectedAgentId === "claude-code" && selectedClaudeEffort
      ? claudeEfforts?.map((value) => ({
          value,
          label: formatClaudeEffortLabel(value),
          selected: value === selectedClaudeEffort,
          onSelect: () => claude.onSelectEffort(value),
        }))
      : selectedAgentId === "codex" && selectedCodexReasoning
        ? codexReasoningLevels?.map((value) => ({
            value,
            label: formatCodexReasoningLevelLabel(value),
            selected: value === selectedCodexReasoning,
            onSelect: () => codex.onSelectReasoning(value),
          }))
        : selectedAgentId === "antigravity"
          ? antigravity?.efforts.map((effort) => ({
              value: effort.id,
              label: effort.label,
              selected: effort.selected,
              onSelect: effort.onSelect,
            }))
          : []

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={`Effort and reasoning${selectedValue ? `, ${selectedValue}` : ""}, reasoning ${reasoningEnabled ? "on" : "off"}${fastModeEnabled ? ", Fast mode on" : ""}`}
          className="flex max-w-28 shrink-0 items-center gap-1 rounded-md border border-border bg-background px-1.5 py-0.5 text-xs text-foreground transition-colors hover:bg-accent outline-offset-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring/70"
        >
          <Brain className="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
          <span className="truncate">
            {selectedValue || (reasoningEnabled ? "Reasoning" : "Reasoning off")}
          </span>
          {fastModeEnabled && <Zap className="size-3 shrink-0 text-amber-500" aria-hidden="true" />}
          <IconChevronDown className="size-2.5 shrink-0 opacity-50" aria-hidden="true" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        aria-label="Effort and reasoning"
        className="w-48 max-h-[var(--radix-popover-content-available-height)] p-1"
        align="start"
        side="top"
        collisionPadding={8}
        forceDark={false}
      >
        {options?.length ? (
          <div className="mb-1 border-b pb-1" role="group" aria-label="Effort">
            <div className="px-2 py-1 text-xs font-medium text-muted-foreground">Effort</div>
            {options.map((option) => (
              <button
                key={option.value}
                type="button"
                aria-pressed={option.selected}
                onClick={option.onSelect}
                className={cn(
                  "flex min-h-8 w-full items-center justify-between rounded-md px-2 py-1 text-left text-sm hover:bg-accent focus-visible:outline focus-visible:outline-ring",
                  option.selected && "bg-muted font-medium",
                )}
              >
                <span>{option.label}</span>
                {option.selected && <CheckIcon className="size-3.5 shrink-0" aria-hidden="true" />}
              </button>
            ))}
          </div>
        ) : null}
        {onReasoningEnabledChange && (
          <label className="flex min-h-8 items-center justify-between px-2 text-sm">
            Show reasoning
            <Switch
              checked={reasoningEnabled}
              onCheckedChange={onReasoningEnabledChange}
              className="scale-75"
            />
          </label>
        )}
        {onReasoningEnabledChange &&
          selectedAgentId === "codex" &&
          reasoningEnabled &&
          selectedCodexModel && (
            <label className="block px-2 py-1 text-sm">
              Summary for this model and effort
              <select
                className="w-full rounded border bg-background px-1 py-1"
                value={summaryPreferences[summaryKey] ?? ""}
                onChange={(event) => {
                  const choice = event.target.value
                  setSummaryPreferences((previous) => {
                    const next = { ...previous }
                    if (choice === "concise" || choice === "detailed") next[summaryKey] = choice
                    else delete next[summaryKey]
                    return next
                  })
                }}
              >
                <option value="">Provider default</option>
                <option value="concise">Concise</option>
                <option value="detailed">Detailed</option>
              </select>
            </label>
          )}
        {fastModeAvailable && (
          <label className="flex min-h-8 items-center justify-between px-2 text-sm">
            Fast mode
            <Switch
              checked={fastModeEnabled}
              onCheckedChange={codex.onFastModeChange}
              className="scale-75"
            />
          </label>
        )}
      </PopoverContent>
    </Popover>
  )
}

function CrossProviderConfirmDialog({
  isOpen,
  providerName,
  continueAction,
  onDelegate,
  onClose,
  returnFocusRef,
}: {
  isOpen: boolean
  providerName: string
  continueAction: React.ReactNode
  onDelegate?: () => void
  onClose: () => void
  returnFocusRef: RefObject<HTMLButtonElement | null>
}) {
  const cancelRef = useRef<HTMLButtonElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)

  return (
    <Dialog
      open={isOpen}
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <DialogContent
        ref={contentRef}
        aria-modal="true"
        showCloseButton={false}
        className="w-[90vw] max-w-[400px] gap-0 p-0 rounded-2xl shadow-2xl overflow-hidden"
        onClick={(event) => event.stopPropagation()}
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          cancelRef.current?.focus()
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          if (
            document.activeElement === document.body ||
            contentRef.current?.contains(document.activeElement)
          ) {
            returnFocusRef.current?.focus()
          }
        }}
      >
        <div className="p-6">
          <DialogTitle className="text-xl font-semibold mb-2 leading-normal tracking-normal">
            Switch to {providerName}
          </DialogTitle>
          <DialogDescription>
            Continue in a new chat with the full conversation history from this chat.
          </DialogDescription>
        </div>
        {continueAction}
        <div className="bg-muted p-4 flex items-center justify-end border-t border-border rounded-b-xl">
          <div className="flex items-center gap-2">
            <Button ref={cancelRef} onClick={onClose} variant="ghost" className="rounded-md">
              Cancel
            </Button>
            {onDelegate ? (
              <Button onClick={onDelegate} variant="outline" className="rounded-md">
                Delegate task
              </Button>
            ) : null}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}

export function AgentPickerButton({
  provider,
  label,
  icon,
  className,
  ...props
}: ComponentProps<"button"> & {
  provider: AgentProviderId
  label: string
  icon?: React.ReactNode
}) {
  return (
    <button
      type="button"
      {...props}
      className={cn(
        "flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-xs transition-[background-color,color,border-color] duration-150 ease-out outline-offset-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring/70",
        getHarnessChipMeta(provider).className,
        className,
      )}
    >
      {icon ?? <ProviderChipIcon provider={provider} className="size-3 shrink-0" />}
      <span className="truncate">{label}</span>
      <IconChevronDown className="size-2.5 shrink-0 opacity-50" aria-hidden="true" />
    </button>
  )
}

export function AgentModelSelector({
  open,
  onOpenChange,
  selectedAgentId,
  onSelectedAgentIdChange,
  visibleProviders,
  selectedModelLabel,
  reasoningEnabled,
  onReasoningEnabledChange,
  allowProviderSwitch = true,
  triggerClassName,
  contentClassName,
  onOpenModelsSettings,
  continuationSource,
  onContinueWithProvider,
  onDelegateWithProvider,
  claude,
  codex,
  cursor,
  antigravity,
  opencode = EMPTY_OPENCODE_PROVIDERS,
  local,
}: AgentModelSelectorProps) {
  const [tuningOpen, setTuningOpen] = useState(false)
  const [showLegacyModels, setShowLegacyModels] = useAtom(showLegacyModelsAtom)
  const [modelOrder, setModelOrder] = useAtom(modelPickerOrderAtom)
  const [search, setSearch] = useState("")
  const [draggedModel, setDraggedModel] = useState<{ group: AgentProviderId; key: string } | null>(
    null,
  )
  const [dropTarget, setDropTarget] = useState<{
    key: string
    position: "before" | "after"
  } | null>(null)
  const [reorderStatus, setReorderStatus] = useState("")
  const setClaudeLoginOpen = useSetAtom(agentsLoginModalOpenAtom)
  const setCodexLoginOpen = useSetAtom(codexLoginModalOpenAtom)
  const [confirmDialogOpen, setConfirmDialogOpen] = useState(false)
  const modelTriggerRef = useRef<HTMLButtonElement>(null)
  const [pendingContinuation, setPendingContinuation] = useState<{
    provider: AgentProviderId
    targetModelId: string
    targetModelLabel: string
  } | null>(null)
  const [providerFilter, setProviderFilter] = useState<AgentProviderId | "all" | null>(null)
  const { selectQuota, quotaMessage } = useRemainingQuota(open && !visibleProviders)
  const currentFilter = providerFilter ?? selectedAgentId
  const showTuning = selectedAgentId !== "local"
  if (tuningOpen && (open || !showTuning)) setTuningOpen(false)

  const canSelectProvider = (provider: AgentProviderId) =>
    allowProviderSwitch || selectedAgentId === provider

  const modelGroups = useMemo<ModelGroup[]>(() => {
    const claudeItems: FlatModelItem[] = []

    if (claude.isOffline && claude.ollamaModels.length > 0) {
      for (const m of claude.ollamaModels) {
        claudeItems.push({
          type: "ollama",
          modelName: m,
          isRecommended: m === claude.recommendedOllamaModel,
        })
      }
    } else if (claude.hasCustomModelConfig) {
      claudeItems.push({ type: "custom" })
    } else {
      for (const m of claude.models) {
        if (
          !showLegacyModels &&
          isLegacyPickerModel(m.id) &&
          !(selectedAgentId === "claude-code" && m.id === claude.selectedModelId)
        )
          continue
        claudeItems.push({ type: "claude", model: m })
      }
    }

    const codexItems: FlatModelItem[] = []
    for (const m of codex.models) {
      if (
        !showLegacyModels &&
        isLegacyPickerModel(m.id) &&
        !(selectedAgentId === "codex" && m.id === codex.selectedModelId)
      )
        continue
      codexItems.push({ type: "codex", model: m })
    }

    const cursorItems: FlatModelItem[] = cursor.models.map((model) => ({
      type: "cursor",
      model,
    }))

    const groups: ModelGroup[] = [
      { id: "codex", label: "Codex", items: codexItems },
      { id: "claude-code", label: "Claude", items: claudeItems },
      {
        id: "antigravity",
        label: "Gemini",
        items: antigravity.models.map((model) => ({ type: "antigravity", model })),
      },
      { id: "cursor-agent", label: "Cursor", items: cursorItems },
    ]
    for (const provider of ["openrouter", "nanogpt"] as const) {
      if (!opencode[provider].models.length && selectedAgentId !== provider) continue
      groups.push({
        id: provider,
        label: opencode[provider].label,
        items: opencode[provider].models.map((model) => ({ type: "opencode", provider, model })),
      })
    }
    if (local)
      groups.push({
        id: "local",
        label: "Local",
        items: (local?.models ?? []).map((model) => ({ type: "local", model })),
      })
    return visibleProviders ? groups.filter(({ id }) => visibleProviders.includes(id)) : groups
  }, [
    claude,
    codex,
    cursor,
    antigravity.models,
    opencode,
    local,
    showLegacyModels,
    selectedAgentId,
    visibleProviders,
  ])

  const filteredGroups = useMemo(() => {
    const groups = modelGroups
      .filter((group) => currentFilter === "all" || group.id === currentFilter)
      .map((group) => {
        const saved = modelOrder?.[group.id]
        if (!Array.isArray(saved) || !saved.length) return group
        const rank = new Map(saved.map((key, index) => [key, index]))
        const position = (item: FlatModelItem) => rank.get(getItemKey(item)) ?? saved.length
        return { ...group, items: group.items.slice().sort((a, b) => position(a) - position(b)) }
      })
    const q = search.toLowerCase().trim()
    if (!q) return groups
    return groups
      .map((group) => ({
        ...group,
        items: group.items.filter((item) => {
          if (group.label.toLowerCase().includes(q)) return true
          switch (item.type) {
            case "claude":
              return (
                item.model.name.toLowerCase().includes(q) ||
                item.model.version.toLowerCase().includes(q) ||
                item.model.id.toLowerCase().includes(q) ||
                `${item.model.name} ${item.model.version}`.toLowerCase().includes(q)
              )
            case "codex":
              return item.model.name.toLowerCase().includes(q) || item.model.id.includes(q)
            case "antigravity":
            case "cursor":
              return item.model.name.toLowerCase().includes(q) || item.model.id.includes(q)
            case "opencode":
              return item.model.name.toLowerCase().includes(q) || item.model.id.includes(q)
            case "local":
              return item.model.name.toLowerCase().includes(q) || item.model.id.includes(q)
            case "ollama":
              return item.modelName.toLowerCase().includes(q)
            case "custom":
              return "custom model".includes(q)
          }
        }),
      }))
      .filter((group) => group.items.length > 0)
  }, [modelGroups, modelOrder, search, currentFilter])

  function clearModelDrag() {
    setDraggedModel(null)
    setDropTarget(null)
  }

  const handleOpenChange = useCallback(
    (nextOpen: boolean) => {
      onOpenChange(nextOpen)
      if (!nextOpen) {
        setSearch("")
        setProviderFilter(null)
        setDraggedModel(null)
        setDropTarget(null)
        setReorderStatus("")
      }
    },
    [onOpenChange],
  )

  const triggerIcon =
    selectedAgentId === "claude-code" && claude.isOffline && claude.ollamaModels.length > 0 ? (
      <Zap className="h-3 w-3" />
    ) : (
      <ProviderChipIcon provider={selectedAgentId} className="h-3 w-3 shrink-0" />
    )

  const isItemSelected = (item: FlatModelItem): boolean => {
    switch (item.type) {
      case "claude":
        return selectedAgentId === "claude-code" && claude.selectedModelId === item.model.id
      case "codex":
        return selectedAgentId === "codex" && codex.selectedModelId === item.model.id
      case "antigravity":
        return selectedAgentId === "antigravity" && antigravity.selectedModelId === item.model.id
      case "cursor":
        return selectedAgentId === "cursor-agent" && cursor.selectedModelId === item.model.id
      case "opencode":
        return (
          selectedAgentId === item.provider &&
          opencode[item.provider].selectedModelId === item.model.id
        )
      case "local":
        return selectedAgentId === "local" && local?.selectedModelId === item.model.id
      case "ollama":
        return selectedAgentId === "claude-code" && claude.selectedOllamaModel === item.modelName
      case "custom":
        return selectedAgentId === "claude-code"
    }
  }

  const getItemProvider = (item: FlatModelItem): AgentProviderId | null => {
    if (item.type === "codex") return "codex"
    if (item.type === "antigravity") return "antigravity"
    if (item.type === "cursor") return "cursor-agent"
    if (item.type === "opencode") return item.provider
    if (item.type === "local") return "local"
    return "claude-code"
  }

  const isItemDisabled = (item: FlatModelItem): boolean => {
    if (item.type === "local" && !item.model.selectable) return true
    const provider = getItemProvider(item)
    if (!provider) return false
    if (canSelectProvider(provider)) return false
    // When onContinueWithProvider is available, cross-provider items are clickable (not disabled)
    if (onContinueWithProvider || onDelegateWithProvider) return false
    return true
  }

  const isItemCrossProvider = (item: FlatModelItem): boolean => {
    const provider = getItemProvider(item)
    return Boolean(
      provider &&
      !canSelectProvider(provider) &&
      (onContinueWithProvider || onDelegateWithProvider),
    )
  }

  const handleCloseConfirmDialog = useCallback(() => {
    setConfirmDialogOpen(false)
    setPendingContinuation(null)
  }, [])

  const handleDelegateCrossProvider = useCallback(() => {
    setConfirmDialogOpen(false)
    if (pendingContinuation && onDelegateWithProvider) {
      onDelegateWithProvider(pendingContinuation.provider, pendingContinuation.targetModelId)
    }
    setPendingContinuation(null)
  }, [pendingContinuation, onDelegateWithProvider])

  const handleItemClick = (item: FlatModelItem) => {
    const provider = getItemProvider(item)

    if (!provider) return

    // Cross-provider click → show confirmation or continue directly
    if (!canSelectProvider(provider) && (onContinueWithProvider || onDelegateWithProvider)) {
      const targetModelId = getItemModelId(item)
      if (!targetModelId) return
      handleOpenChange(false)
      setPendingContinuation({
        provider,
        targetModelId,
        targetModelLabel: getItemLabel(item),
      })
      setConfirmDialogOpen(true)
      return
    }

    switch (item.type) {
      case "claude":
        if (!canSelectProvider("claude-code")) return
        onSelectedAgentIdChange("claude-code")
        claude.onSelectModel(item.model.id)
        break
      case "codex":
        if (!canSelectProvider("codex")) return
        onSelectedAgentIdChange("codex")
        codex.onSelectModel(item.model.id)
        break
      case "cursor":
        if (!canSelectProvider("cursor-agent")) return
        onSelectedAgentIdChange("cursor-agent")
        cursor.onSelectModel(item.model.id)
        break
      case "antigravity":
        if (!canSelectProvider("antigravity")) return
        onSelectedAgentIdChange("antigravity")
        antigravity.onSelectModel(item.model.id)
        break
      case "opencode":
        if (!canSelectProvider(item.provider)) return
        onSelectedAgentIdChange(item.provider)
        opencode[item.provider].onSelectModel(item.model.id)
        break
      case "local":
        if (!canSelectProvider("local") || !item.model.selectable) return
        local?.onSelectModel(item.model.id)
        onSelectedAgentIdChange("local")
        break
      case "ollama":
        if (!canSelectProvider("claude-code")) return
        onSelectedAgentIdChange("claude-code")
        claude.onSelectOllamaModel(item.modelName)
        break
      case "custom":
        if (!canSelectProvider("claude-code")) return
        onSelectedAgentIdChange("claude-code")
        break
    }
    handleOpenChange(false)
  }

  const getItemLabel = (item: FlatModelItem): string => {
    switch (item.type) {
      case "claude":
        return `${item.model.name} ${item.model.version}`
      case "codex":
        return item.model.name
      case "antigravity":
      case "cursor":
        return item.model.name
      case "opencode":
        return item.model.name
      case "local":
        return item.model.name
      case "ollama":
        return item.modelName + (item.isRecommended ? " (recommended)" : "")
      case "custom":
        return "Custom Model"
    }
  }

  const getItemModelId = (item: FlatModelItem): string | null => {
    if (item.type === "ollama") return item.modelName
    if (item.type === "custom") return claude.selectedModelId?.trim() || null
    return item.model.id
  }

  function moveModel(
    group: ModelGroup,
    source: string,
    target: string,
    position: "before" | "after",
  ) {
    const visible = group.items.map(getItemKey)
    const from = visible.indexOf(source)
    const to = visible.indexOf(target)
    if (from === -1 || to === -1 || from === to) return
    const destination = to + Number(position === "after") - Number(from < to)
    if (destination === from) return
    visible.splice(from, 1)
    visible.splice(destination, 0, source)
    const catalog = modelGroups.find(({ id }) => id === group.id)?.items ?? []
    setModelOrder((previous) => {
      const saved = previous?.[group.id]
      const all = [...new Set([...(Array.isArray(saved) ? saved : []), ...catalog.map(getItemKey)])]
      const visibleKeys = new Set(visible)
      // Replace only visible positions so search and hidden models keep their order.
      let next = 0
      return {
        ...previous,
        [group.id]: all.map((key) => (visibleKeys.has(key) ? visible[next++]! : key)),
      }
    })
    setReorderStatus(
      `${getItemLabel(group.items[from]!)} moved to position ${destination + 1} in the ${group.label} list.`,
    )
  }

  function renderHandoffAction(
    target: { provider: AgentProviderId; targetModelId: string; targetModelLabel: string },
    onCreated: () => void,
  ) {
    if (!continuationSource || !onContinueWithProvider) return null
    return (
      <Suspense
        fallback={
          <span role="status" className="px-2 text-xs">
            Preparing handoff…
          </span>
        }
      >
        <CompactHandoffAction
          key={target.provider + target.targetModelId}
          source={continuationSource}
          provider={target.provider}
          model={target.targetModelId}
          modelLabel={target.targetModelLabel}
          onContinue={onContinueWithProvider}
          onCreated={onCreated}
        />
      </Suspense>
    )
  }

  const usesAccountQuota = (provider: AgentProviderId) =>
    !visibleProviders &&
    (provider !== "claude-code" || (!claude.isOffline && !claude.hasCustomModelConfig))
  const sharedQuota = (provider: AgentProviderId) =>
    usesAccountQuota(provider) ? selectQuota(provider) : null
  const filterQuota = currentFilter === "all" ? null : sharedQuota(currentFilter)
  const filterQuotaNote =
    currentFilter === "antigravity" && !visibleProviders ? (
      <AntigravityQuotaNote />
    ) : currentFilter !== "all" && usesAccountQuota(currentFilter) ? (
      quotaMessage(currentFilter)
    ) : null
  const showSwitchNotice =
    currentFilter !== "all" && !canSelectProvider(currentFilter) && Boolean(onContinueWithProvider)
  const modelPicker = (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <AgentPickerButton
          ref={modelTriggerRef}
          data-tour="model"
          provider={selectedAgentId}
          label={selectedModelLabel}
          icon={triggerIcon}
          aria-label={"Model: " + selectedModelLabel}
          className={triggerClassName}
        />
      </PopoverTrigger>
      <PopoverContent
        align="start"
        side="top"
        collisionPadding={8}
        forceDark={false}
        className={cn(
          "flex w-80 min-w-0 max-w-[calc(100vw-1rem)] flex-col overflow-hidden p-0",
          contentClassName,
        )}
      >
        <Command shouldFilter={false} className="min-h-0">
          <span role="status" className="sr-only">
            {reorderStatus}
          </span>
          <CommandList className="min-h-0 max-h-[min(360px,50vh)] overflow-y-auto">
            {filteredGroups.length > 0 ? (
              filteredGroups.map((group) => {
                const groupMeta = getHarnessChipMeta(group.id)
                const shared = currentFilter === "all" ? sharedQuota(group.id)?.windows : undefined
                return (
                  <CommandGroup key={group.id} aria-label={group.label}>
                    {currentFilter === "all" && (
                      <div className="flex items-center gap-1.5 px-2.5 py-1.5 text-xs">
                        <ProviderChipIcon
                          provider={group.id}
                          className={cn("size-3 shrink-0 rounded-sm", groupMeta.className)}
                        />
                        <span className="min-w-0 flex-1 truncate font-medium">{group.label}</span>
                        {shared && (
                          <span className="flex flex-wrap justify-end gap-x-2.5 gap-y-1">
                            {shared.map((window) => (
                              <QuotaMeter key={window.key} window={window} />
                            ))}
                          </span>
                        )}
                      </div>
                    )}
                    {group.items.map((item, index) => {
                      const itemKey = getItemKey(item)
                      const canReorder = group.items.length > 1
                      const canDrop =
                        draggedModel?.group === group.id && draggedModel.key !== itemKey
                      const selected = isItemSelected(item)
                      const disabled = isItemDisabled(item)
                      const crossProvider =
                        isItemCrossProvider(item) && Boolean(onContinueWithProvider)
                      const quota =
                        item.type === "ollama" || item.type === "custom"
                          ? null
                          : visibleProviders
                            ? undefined
                            : selectQuota(group.id, getItemModelId(item))?.effective
                      const modelQuota = quota?.scope === "model-specific" ? quota : null
                      return (
                        <CommandItem
                          key={itemKey}
                          value={itemKey}
                          onSelect={() => handleItemClick(item)}
                          disabled={disabled}
                          onDragOver={(event) => {
                            if (!canDrop) return
                            event.preventDefault()
                            event.stopPropagation()
                            event.dataTransfer.dropEffect = "move"
                            const position = dropPosition(event)
                            setDropTarget((current) =>
                              current?.key === itemKey && current.position === position
                                ? current
                                : { key: itemKey, position },
                            )
                          }}
                          onDragLeave={(event) => {
                            if (
                              event.relatedTarget instanceof Node &&
                              event.currentTarget.contains(event.relatedTarget)
                            )
                              return
                            setDropTarget((current) => (current?.key === itemKey ? null : current))
                          }}
                          onDrop={(event) => {
                            if (!canDrop || !draggedModel) return
                            event.preventDefault()
                            event.stopPropagation()
                            moveModel(group, draggedModel.key, itemKey, dropPosition(event))
                            clearModelDrag()
                          }}
                          className={cn(
                            "relative gap-2 border border-transparent",
                            selected && groupMeta.className,
                            canReorder && disabled && "pointer-events-auto",
                          )}
                        >
                          {dropTarget?.key === itemKey && (
                            <span
                              aria-hidden="true"
                              className={cn(
                                "pointer-events-none absolute inset-x-1 h-0.5 rounded bg-primary",
                                dropTarget.position === "before" ? "top-0" : "bottom-0",
                              )}
                            />
                          )}
                          {canReorder && (
                            <button
                              type="button"
                              draggable
                              title="Drag to reorder, or use arrow keys"
                              aria-label={`Reorder ${getItemLabel(item)}`}
                              aria-keyshortcuts="ArrowUp ArrowDown"
                              onClick={(event) => event.stopPropagation()}
                              onKeyDown={(event) => {
                                if (["Enter", " ", "ArrowUp", "ArrowDown"].includes(event.key))
                                  event.stopPropagation()
                                if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return
                                event.preventDefault()
                                const up = event.key === "ArrowUp"
                                const neighbor = group.items[index + (up ? -1 : 1)]
                                if (neighbor)
                                  moveModel(
                                    group,
                                    itemKey,
                                    getItemKey(neighbor),
                                    up ? "before" : "after",
                                  )
                              }}
                              onDragStart={(event) => {
                                event.dataTransfer.effectAllowed = "move"
                                event.dataTransfer.setData("application/x-flapstack-model", itemKey)
                                setDraggedModel({ group: group.id, key: itemKey })
                              }}
                              onDragEnd={clearModelDrag}
                              className="-ml-1 flex size-5 shrink-0 cursor-grab items-center justify-center rounded text-muted-foreground hover:bg-foreground/10 hover:text-foreground focus-visible:outline focus-visible:outline-ring active:cursor-grabbing"
                            >
                              <GripVertical aria-hidden="true" className="size-3.5" />
                            </button>
                          )}
                          <ProviderChipIcon provider={group.id} className="size-3.5 shrink-0" />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate" title={getItemLabel(item)}>
                              {getItemLabel(item)}
                            </span>
                            {crossProvider && (
                              <span className="block text-[11px] text-muted-foreground">
                                Continue in new chat
                              </span>
                            )}
                            {item.type === "local" &&
                              (!item.model.selectable || item.model.tools !== "supported") && (
                                <span className="block truncate text-[11px] text-muted-foreground">
                                  {item.model.limitations[0] ?? "Tool support unavailable"}
                                </span>
                              )}
                          </span>
                          {modelQuota && <QuotaMeter window={modelQuota} />}
                          {selected && <CheckIcon className="h-4 w-4 shrink-0" />}
                        </CommandItem>
                      )
                    })}

                    {group.id === "antigravity" && antigravity.status && (
                      <div className="flex items-center gap-2 px-2 py-2 text-xs text-muted-foreground">
                        <span role="status">{antigravity.status}</span>
                        {antigravity.canRetry && (
                          <Button size="sm" variant="secondary" onClick={antigravity.retry}>
                            Retry
                          </Button>
                        )}
                      </div>
                    )}
                    {group.id === "local" && local && (
                      <div className="mx-1 my-1 rounded-md border border-green-500/20 bg-green-500/5 px-2 py-2 text-xs">
                        <p className="text-muted-foreground">
                          {local.catalogState === "not-checked"
                            ? "Refresh the Ollama catalog in Local Models settings."
                            : local.catalogState === "invalid-endpoint"
                              ? "Fix the loopback endpoint in Local Models settings."
                              : local.catalogState === "ready"
                                ? "Inspect capability and permission limits before local launch."
                                : `Local catalog: ${local.catalogState}.`}
                        </p>
                        <p className="mt-1 text-muted-foreground">
                          Local failures never fall back to a cloud provider. Reasoning output is
                          unavailable for local models.
                        </p>
                        <button
                          type="button"
                          onClick={() => {
                            local.onOpenSettings()
                            handleOpenChange(false)
                          }}
                          className="mt-2 inline-flex items-center gap-1 font-medium text-green-700 hover:underline dark:text-green-300"
                        >
                          Open Local Models settings
                          <ChevronRight className="h-3 w-3" />
                        </button>
                      </div>
                    )}

                    {((group.id === "claude-code" && !claude.isConnected) ||
                      (group.id === "codex" && !codex.isConnected) ||
                      (group.id === "cursor-agent" && !cursor.isConnected)) && (
                      <>
                        <div className="flex items-center justify-between gap-3 px-2 py-2 text-xs text-muted-foreground">
                          <span>{group.label} CLI is not connected.</span>
                          <Button
                            size="sm"
                            variant="secondary"
                            disabled={group.id === "cursor-agent" && cursor.isLoginPending}
                            onClick={() => {
                              if (group.id === "claude-code") setClaudeLoginOpen(true)
                              else if (group.id === "codex") setCodexLoginOpen(true)
                              else cursor.onLogin()
                            }}
                          >
                            {group.id === "cursor-agent" && cursor.isLoginPending
                              ? "Opening…"
                              : "Connect"}
                          </Button>
                        </div>
                        <CommandSeparator />
                      </>
                    )}
                  </CommandGroup>
                )
              })
            ) : (
              <CommandEmpty>No models found.</CommandEmpty>
            )}
          </CommandList>

          <div className="shrink-0">
            {filterQuota ? (
              <QuotaWindowList
                windows={filterQuota.windows}
                showBars
                className="max-h-[min(8rem,25vh)] border-t px-2.5 py-2 text-xs"
              />
            ) : (
              filterQuotaNote && (
                <p className="border-t px-2.5 py-2 text-xs text-muted-foreground">
                  {filterQuotaNote}
                </p>
              )
            )}
            {showSwitchNotice && (
              <p className="border-t bg-amber-500/10 px-2.5 py-2 text-xs text-amber-800 dark:text-amber-200">
                This chat uses {getHarnessChipMeta(selectedAgentId).name}. Pick a{" "}
                {getHarnessChipMeta(currentFilter).name} model to continue in a new chat with this
                conversation’s history.
              </p>
            )}
            <div
              className="flex items-center justify-between gap-2 border-t px-2.5 py-1"
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") event.stopPropagation()
              }}
            >
              {onOpenModelsSettings && (
                <button
                  type="button"
                  onClick={() => {
                    onOpenModelsSettings()
                    handleOpenChange(false)
                  }}
                  className="flex min-h-7 items-center gap-1 rounded-sm text-xs font-medium hover:underline focus-visible:outline focus-visible:outline-ring"
                >
                  Add Models <ChevronRight className="size-3 shrink-0 text-muted-foreground" />
                </button>
              )}
              <label className="ml-auto flex items-center gap-1 text-xs text-muted-foreground">
                Show legacy models
                <Switch
                  checked={showLegacyModels}
                  onCheckedChange={setShowLegacyModels}
                  className="scale-75"
                />
              </label>
            </div>
            <CommandInput
              aria-label="Search models"
              placeholder="Search models..."
              value={search}
              onValueChange={setSearch}
              wrapperClassName="mx-2.5 mb-2 mt-1"
              className="min-w-0"
            />
            <div
              role="group"
              aria-label="Filter by provider"
              className="flex gap-1 overflow-x-auto border-t p-1.5"
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") event.stopPropagation()
              }}
            >
              {[{ id: "all" as const, label: "All" }, ...modelGroups].map(({ id, label }) => {
                const meta = id === "all" ? null : getHarnessChipMeta(id)
                return (
                  <button
                    type="button"
                    key={id}
                    aria-pressed={currentFilter === id}
                    className={cn(
                      "flex shrink-0 items-center gap-1 rounded border border-transparent px-1.5 py-1 text-xs hover:bg-accent focus-visible:outline focus-visible:outline-ring",
                      currentFilter === id && (meta?.className ?? "bg-muted text-foreground"),
                    )}
                    onClick={() => setProviderFilter(id)}
                  >
                    {id !== "all" && (
                      <ProviderChipIcon
                        provider={id}
                        className={cn("size-3 rounded-sm", meta?.className)}
                      />
                    )}
                    {label}
                  </button>
                )
              })}
            </div>
          </div>
        </Command>
      </PopoverContent>

      <CrossProviderConfirmDialog
        returnFocusRef={modelTriggerRef}
        isOpen={confirmDialogOpen}
        providerName={getHarnessChipMeta(pendingContinuation?.provider).name}
        continueAction={
          pendingContinuation && renderHandoffAction(pendingContinuation, handleCloseConfirmDialog)
        }
        onDelegate={onDelegateWithProvider ? handleDelegateCrossProvider : undefined}
        onClose={handleCloseConfirmDialog}
      />
    </Popover>
  )

  return (
    <>
      {modelPicker}
      {showTuning && (
        <ModelTuningPopover
          open={tuningOpen}
          onOpenChange={(nextOpen) => {
            if (nextOpen && open) handleOpenChange(false)
            setTuningOpen(nextOpen)
          }}
          selectedAgentId={selectedAgentId}
          reasoningEnabled={reasoningEnabled}
          onReasoningEnabledChange={onReasoningEnabledChange}
          claude={claude}
          codex={codex}
          antigravity={antigravity}
        />
      )}
    </>
  )
}
