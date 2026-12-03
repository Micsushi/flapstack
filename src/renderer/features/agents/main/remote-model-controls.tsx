import { useState } from "react"
import { AgentModelSelector, type AgentProviderId } from "../components/agent-model-selector"
import type { RemoteComposerCatalog } from "../../../../shared/mobile-control"
import type { ClaudeEffortLevel, ReasoningEffort } from "../../../../shared/model-catalog"
import { getHarnessChipMeta } from "../constants"

export type RemoteModelChoice = {
  harness: AgentProviderId
  model?: string
  reasoningEffort?: ReasoningEffort
}

export function RemoteModelControls({
  catalog,
  selection,
  onChange,
}: {
  catalog: RemoteComposerCatalog
  selection: RemoteModelChoice
  onChange: (choice: RemoteModelChoice) => void
}) {
  const [open, setOpen] = useState(false)
  const models = (harness: AgentProviderId) =>
    catalog.find((group) => group.harness === harness)?.models ?? []
  const { harness, model, reasoningEffort } = selection
  const current = models(harness).find((entry) => entry.id === model)
  const chooseModel = (harness: AgentProviderId, id: string) => {
    const next = models(harness).find((entry) => entry.id === id)
    onChange({
      harness,
      model: id,
      reasoningEffort:
        reasoningEffort && next?.efforts.includes(reasoningEffort)
          ? reasoningEffort
          : next?.efforts.includes("high")
            ? "high"
            : next?.efforts[0],
    })
  }
  const selectEffort = (next: ReasoningEffort) => onChange({ ...selection, reasoningEffort: next })
  const codex = models("codex").map(({ efforts, ...entry }) => ({
    ...entry,
    reasoningLevels: efforts,
  }))
  const opencode = (provider: "openrouter" | "nanogpt") => ({
    label: getHarnessChipMeta(provider).name,
    models: models(provider),
    selectedModelId: harness === provider ? (model ?? "") : "",
    onSelectModel: (id: string) => chooseModel(provider, id),
  })
  const noAction = () => {}
  return (
    <AgentModelSelector
      open={open}
      onOpenChange={setOpen}
      visibleProviders={catalog.map(({ harness }) => harness)}
      selectedAgentId={harness}
      onSelectedAgentIdChange={(harness) => onChange({ harness })}
      selectedModelLabel={current?.name ?? getHarnessChipMeta(harness).name}
      triggerClassName="max-w-[50vw] min-w-0"
      reasoningEnabled={false}
      claude={{
        models: models("claude-code").map((entry) => ({
          ...entry,
          version: "",
          efforts: entry.efforts as ClaudeEffortLevel[],
        })),
        selectedModelId: harness === "claude-code" ? model : undefined,
        selectedEffort: (reasoningEffort ?? "high") as ClaudeEffortLevel,
        onSelectEffort: selectEffort,
        onSelectModel: (id) => chooseModel("claude-code", id),
        hasCustomModelConfig: false,
        isOffline: false,
        ollamaModels: [],
        onSelectOllamaModel: noAction,
        isConnected: true,
      }}
      codex={{
        models: codex,
        selectedModel: codex.find((entry) => entry.id === model),
        selectedModelId: harness === "codex" ? (model ?? "") : "",
        selectedReasoning: reasoningEffort ?? "high",
        onSelectModel: (id) => chooseModel("codex", id),
        onSelectReasoning: selectEffort,
        fastModeEnabled: false,
        onFastModeChange: noAction,
        isConnected: true,
      }}
      cursor={{
        models: models("cursor-agent"),
        selectedModelId: harness === "cursor-agent" ? (model ?? "") : "",
        onSelectModel: (id) => chooseModel("cursor-agent", id),
        isConnected: true,
        isLoginPending: false,
        onLogin: noAction,
      }}
      antigravity={{
        models: models("antigravity"),
        selectedModelId: harness === "antigravity" ? model : undefined,
        onSelectModel: (id) => chooseModel("antigravity", id),
        status: null,
        canRetry: false,
        retry: noAction,
        efforts: (current?.efforts ?? []).map((effort) => ({
          id: effort,
          label: effort,
          selected: effort === reasoningEffort,
          onSelect: () => selectEffort(effort),
        })),
        selectedEffort: reasoningEffort,
      }}
      opencode={{ openrouter: opencode("openrouter"), nanogpt: opencode("nanogpt") }}
      local={
        models("local").length
          ? {
              catalogState: "ready",
              models: models("local").map((entry) => ({
                ...entry,
                chat: "supported",
                tools: "unknown",
                selectable: true,
                limitations: [],
              })),
              selectedModelId: harness === "local" ? (model ?? null) : null,
              canLaunch: true,
              onSelectModel: (id) => {
                if (id) chooseModel("local", id)
              },
              onOpenSettings: noAction,
            }
          : undefined
      }
    />
  )
}
