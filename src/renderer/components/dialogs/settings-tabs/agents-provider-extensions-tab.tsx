import { useAtomValue } from "jotai"
import { Copy, Pencil, Plus, RefreshCw, RotateCcw, Search, ShieldOff, Trash2 } from "lucide-react"
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react"
import { toast } from "sonner"
import type {
  CrossHarnessCopyPreview,
  ExtensionCapability,
  ExtensionHarness,
  ExtensionKind,
  HookDraft,
  HookRecord,
  HookValidationResult,
  NativeExtensionBackupReference,
  NativeExtensionMutationPreview,
  NativeExtensionTarget,
  ResolvedExtensionEnablement,
} from "../../../../main/lib/extension-management"
import type { ProviderExtensionManifest } from "../../../../main/lib/provider-extensions"
import { selectedChatScopeAtom, selectedProjectAtom } from "../../../features/agents/atoms"
import { useBetaFeatures } from "../../../features/settings/use-beta-features"
import {
  createExtensionManagerState,
  createExtensionCopyFields,
  clearPolicyDiff,
  exactPolicyDiff,
  extensionManagerHarnesses,
  extensionManagerKinds,
  extensionManagerInventoryStatus,
  extensionManagerPolicyMutationCwd,
  extensionManagerReducer,
  extensionManagerScopes,
  extensionManagerSources,
  extensionEditorBlockingReason,
  filterExtensionManagerRows,
  nextExtensionSelection,
  reverseUnifiedDiff,
  verifiedExtensionManagerProject,
  type ExtensionManagerKind,
  type ExtensionManagerRow,
} from "../../../features/settings/extension-manager-state"
import { trpc, trpcClient } from "../../../lib/trpc"
import { cn } from "../../../lib/utils"
import { Button } from "../../ui/button"
import { Input } from "../../ui/input"
import { Label } from "../../ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../ui/select"
import { Textarea } from "../../ui/textarea"

const harnessLabels: Record<string, string> = {
  all: "All harnesses",
  "claude-code": "Claude Code",
  codex: "Codex",
  "cursor-agent": "Cursor Agent",
  opencode: "OpenCode",
}

const kindLabels: Record<string, string> = {
  all: "All kinds",
  skill: "Skill",
  command: "Command",
  plugin: "Plugin",
  "custom-agent": "Custom agent",
  mcp: "MCP",
  hook: "Hook",
}

const sourceLabels: Record<string, string> = {
  all: "All sources",
  native: "Native files",
  plugin: "Plugin inventory",
  managed: "Managed hooks",
}

const scopeLabels: Record<string, string> = {
  all: "All native scopes",
  user: "User",
  project: "Project",
  plugin: "Plugin",
}

type NativeInventoryState = {
  extension: ProviderExtensionManifest
  resolved: ResolvedExtensionEnablement
}

type ManagerItem = ExtensionManagerRow & {
  capability: ExtensionCapability
  native?: NativeInventoryState
  hook?: HookRecord
}

type PolicyLocation =
  | { type: "user" }
  | { type: "project"; projectId: string }
  | { type: "task"; projectId: string; taskId: string }

type NativeChanges = {
  content?: string
  metadata?: Record<string, unknown>
}

type ActionPreview =
  | {
      type: "native"
      title: string
      path: string
      support: string
      diff: string
      warnings: string[]
      preview: NativeExtensionMutationPreview
      operation: "create" | "update" | "delete"
      target: NativeExtensionTarget
      changes?: NativeChanges
    }
  | {
      type: "copy"
      title: string
      path: string
      support: string
      diff: string
      warnings: string[]
      preview: CrossHarnessCopyPreview
      source: NativeExtensionTarget
      target: NativeExtensionTarget
      collisionPolicy: "reject" | "overwrite"
    }
  | {
      type: "policy"
      title: string
      path: string
      support: string
      diff: string
      warnings: string[]
      extensionId: string
      location: PolicyLocation
      enabled: boolean
      operation: "set" | "clear"
    }
  | {
      type: "hook-import"
      title: string
      path: string
      support: string
      diff: string
      warnings: string[]
      validation: HookValidationResult
      draft: HookDraft
    }
  | {
      type: "hook-lifecycle"
      title: string
      path: string
      support: string
      diff: string
      warnings: string[]
      hookId: string
      action: "validate" | "dry-run" | "enable" | "disable"
    }
  | {
      type: "restore"
      title: string
      path: string
      support: string
      diff: string
      warnings: string[]
      target: NativeExtensionTarget
      backupId: string
    }

type RecentBackup = {
  target: NativeExtensionTarget
  path: string
  backup: NativeExtensionBackupReference
  restoreDiff: string
}

type Draft = {
  harness: ExtensionHarness
  kind: ExtensionKind
  scope: "user" | "project"
  name: string
  description: string
  content: string
  collisionPolicy: "reject" | "overwrite"
  event: string
  command: string
  timeoutMs: number
}

const emptyDraft: Draft = {
  harness: "claude-code",
  kind: "skill",
  scope: "user",
  name: "",
  description: "",
  content: "",
  collisionPolicy: "reject",
  event: "PostToolUse",
  command: "",
  timeoutMs: 5_000,
}

export function AgentsProviderExtensionsTab({
  initialKind = "all",
  embedded = false,
}: {
  initialKind?: ExtensionManagerKind
  embedded?: boolean
}) {
  const betaFeatures = useBetaFeatures()
  const selectedProject = useAtomValue(selectedProjectAtom)
  const selectedChatScope = useAtomValue(selectedChatScopeAtom)
  const [state, dispatch] = useReducer(
    extensionManagerReducer,
    initialKind,
    createExtensionManagerState,
  )
  const [draft, setDraft] = useState<Draft>({ ...emptyDraft, kind: draftKind(initialKind) })
  const [preview, setPreview] = useState<ActionPreview | null>(null)
  const [previewPending, setPreviewPending] = useState(false)
  const [previewError, setPreviewError] = useState<string | null>(null)
  const [applyError, setApplyError] = useState<string | null>(null)
  const previewRequest = useRef(0)
  const previewStatusRef = useRef<HTMLDivElement>(null)
  const [mobileDetail, setMobileDetail] = useState(false)
  const detailRef = useRef<HTMLElement>(null)
  const [recentBackup, setRecentBackup] = useState<RecentBackup | null>(null)
  const [policyScope, setPolicyScope] = useState<"user" | "project" | "task">(
    selectedProject ? "project" : "user",
  )
  const [taskId, setTaskId] = useState(
    selectedChatScope?.type === "task" ? selectedChatScope.id : "",
  )
  const [policyOperation, setPolicyOperation] = useState<"set" | "clear">("set")
  const listRefs = useRef(new Map<string, HTMLButtonElement>())
  const searchRef = useRef<HTMLInputElement>(null)
  const restoreInventoryFocus = useCallback(() => {
    if (
      document.activeElement !== document.body &&
      !detailRef.current?.contains(document.activeElement)
    )
      return
    setMobileDetail(false)
    requestAnimationFrame(() => {
      const selectedButton = state.selectedId ? listRefs.current.get(state.selectedId) : null
      ;(selectedButton ?? searchRef.current)?.focus()
    })
  }, [state.selectedId])

  useEffect(() => {
    if ((previewPending || previewError) && document.activeElement === document.body) {
      previewStatusRef.current?.focus()
    }
  }, [previewPending, previewError])

  useEffect(() => {
    previewRequest.current += 1
    setPreview(null)
    setPreviewError(null)
    setPreviewPending(false)
    setApplyError(null)
    return () => {
      previewRequest.current += 1
    }
  }, [
    state.selectedId,
    state.flow,
    state.filters,
    initialKind,
    selectedProject?.id,
    policyScope,
    taskId,
    policyOperation,
    draft,
  ])

  const tasks = trpc.tasks.list.useQuery(
    { projectId: selectedProject?.id, includeArchived: false },
    { enabled: Boolean(selectedProject) },
  )
  const userResolvedState = trpc.providerExtensions.getResolvedState.useQuery({})
  const scopedResolvedState = trpc.providerExtensions.getResolvedState.useQuery(
    {
      cwd: selectedProject?.path,
      projectId: policyScope === "user" ? undefined : selectedProject?.id,
      taskId: policyScope === "task" && selectedProject?.id && taskId ? taskId : undefined,
    },
    { enabled: Boolean(selectedProject) },
  )
  const resolvedState = selectedProject ? scopedResolvedState : userResolvedState
  const verifiedProject = verifiedExtensionManagerProject(
    selectedProject,
    scopedResolvedState.isSuccess,
  )
  const resolvedInventory = verifiedProject
    ? (scopedResolvedState.data ?? [])
    : (userResolvedState.data ?? [])
  const capabilities = trpc.providerExtensions.getCapabilities.useQuery()
  const hooks = trpc.hooksManagement.listInventory.useQuery(undefined)
  const applyNative = trpc.providerExtensions.applyNativeMutation.useMutation()
  const applyCopy = trpc.providerExtensions.applyCrossHarnessCopy.useMutation()
  const restoreNative = trpc.providerExtensions.restoreNativeBackup.useMutation()
  const setPolicy = trpc.providerExtensions.setEnablementPolicy.useMutation()
  const clearPolicy = trpc.providerExtensions.clearEnablementPolicy.useMutation()
  const importHook = trpc.hooksManagement.importHook.useMutation()
  const validateHook = trpc.hooksManagement.validateHook.useMutation()
  const dryRunHook = trpc.hooksManagement.dryRunHook.useMutation()
  const setHookEnabled = trpc.hooksManagement.setEnabled.useMutation()

  const refresh = useCallback(async () => {
    const focused = document.activeElement
    await Promise.all([
      userResolvedState.refetch(),
      ...(selectedProject ? [scopedResolvedState.refetch()] : []),
      capabilities.refetch(),
      hooks.refetch(),
      ...(selectedProject ? [tasks.refetch()] : []),
    ])
    if (focused && !focused.isConnected && document.activeElement === document.body) {
      requestAnimationFrame(() => searchRef.current?.focus())
    }
  }, [capabilities, hooks, scopedResolvedState, selectedProject, tasks, userResolvedState])

  const refreshInventory = () => {
    void refresh().catch(() => toast.error("Extension inventory refresh failed"))
  }

  useEffect(() => {
    dispatch({ type: "filter", key: "kind", value: initialKind })
    setDraft((current) => ({ ...current, kind: draftKind(initialKind) }))
  }, [initialKind])

  useEffect(() => {
    setPolicyScope(selectedProject ? "project" : "user")
    setTaskId("")
    setPreview(null)
    dispatch({ type: "cancel" })
  }, [selectedProject?.id])

  useEffect(() => {
    if (
      selectedChatScope?.type === "task" &&
      tasks.data?.some((task) => task.id === selectedChatScope.id)
    ) {
      setTaskId(selectedChatScope.id)
    } else if (tasks.data) {
      setTaskId("")
    }
  }, [selectedChatScope?.id, selectedChatScope?.type, tasks.data])

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey) return
      const tag = (event.target as HTMLElement | null)?.tagName
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return
      event.preventDefault()
      searchRef.current?.focus()
    }
    document.addEventListener("keydown", handler)
    return () => document.removeEventListener("keydown", handler)
  }, [])

  const items = useMemo<ManagerItem[]>(() => {
    const registry = capabilities.data?.capabilities ?? []
    const byId = new Map(registry.map((capability) => [capability.id, capability]))
    const nativeRows = resolvedInventory.flatMap((entry) => {
      const capability = byId.get(
        `${entry.resolved.target.harness}:${entry.resolved.target.kind}:${entry.resolved.target.nativeScope}`,
      )
      if (!capability) return []
      const extension = entry.extension
      return [
        {
          id: extension.id,
          harness: capability.harness,
          kind: capability.kind,
          source: extension.source === "plugin" ? "plugin" : "native",
          scope: extension.source,
          name: extension.name,
          description: extension.description,
          path: extension.path,
          support: capability.inventory,
          runtime: capability.runtimeConsumption,
          capability,
          native: entry,
        } satisfies ManagerItem,
      ]
    })
    const hookRows = (hooks.data ?? []).flatMap((record) => {
      const capability = byId.get(`${record.definition.harness}:hook:${record.definition.scope}`)
      if (!capability) return []
      return [
        {
          id: `hook:${record.id}`,
          harness: record.definition.harness,
          kind: "hook",
          source: "managed",
          scope: record.definition.scope,
          name: record.definition.name,
          description: `${record.definition.event} · ${record.state}`,
          path:
            record.definition.scope === "project"
              ? `${record.definition.cwd} · managed hook registry`
              : "Flapstack managed user hook registry",
          support: capability.inventory,
          runtime: capability.runtimeConsumption,
          capability,
          hook: record,
        } satisfies ManagerItem,
      ]
    })
    return [...nativeRows, ...hookRows]
  }, [capabilities.data, hooks.data, resolvedInventory])

  const visibleItems = useMemo(
    () => filterExtensionManagerRows(items, state.filters) as ManagerItem[],
    [items, state.filters],
  )
  const visibleIds = useMemo(() => visibleItems.map((item) => item.id), [visibleItems])
  const includesHooks = state.filters.kind === "all" || state.filters.kind === "hook"
  const inventoryError =
    resolvedState.error ?? capabilities.error ?? (includesHooks ? hooks.error : null)
  const inventoryStatus = extensionManagerInventoryStatus({
    count: visibleItems.length,
    loading:
      resolvedState.isLoading || capabilities.isLoading || (includesHooks && hooks.isLoading),
    fetching:
      resolvedState.isFetching || capabilities.isFetching || (includesHooks && hooks.isFetching),
    hasError: Boolean(inventoryError),
  })
  useEffect(() => {
    dispatch({ type: "reconcile", visibleIds })
  }, [visibleIds])

  const selected = items.find((item) => item.id === state.selectedId) ?? null
  const selectedTarget =
    selected?.native &&
    (selected.native.extension.capabilities.create ||
      selected.native.extension.capabilities.update ||
      selected.native.extension.capabilities.delete)
      ? targetFor(selected.native, verifiedProject?.path)
      : null
  const policyLocation = buildPolicyLocation(policyScope, verifiedProject?.id, taskId)
  const scopedPolicyAvailable =
    policyScope === "user" || !selectedProject || Boolean(verifiedProject)
  const policySupported = Boolean(
    selected?.native &&
    policyLocation &&
    scopedPolicyAvailable &&
    !(policyScope === "task" && tasks.error) &&
    selected.native.resolved.support === "supported" &&
    selected.native.resolved.supportedScopes.includes(policyScope),
  )
  const pending =
    applyNative.isPending ||
    applyCopy.isPending ||
    restoreNative.isPending ||
    setPolicy.isPending ||
    clearPolicy.isPending ||
    importHook.isPending ||
    validateHook.isPending ||
    dryRunHook.isPending ||
    setHookEnabled.isPending

  const beginCreate = () => {
    setMobileDetail(true)
    setPreview(null)
    setDraft({ ...emptyDraft, kind: draftKind(state.filters.kind) })
    dispatch({ type: "begin", flow: "create" })
  }

  const beginEdit = () => {
    if (!selected?.native) return
    setPreview(null)
    setDraft({
      ...emptyDraft,
      harness: selected.harness,
      kind: selected.kind,
      scope: selected.scope === "project" ? "project" : "user",
      name: selected.name,
      description: selected.native.extension.description,
      content: selected.native.extension.content ?? "",
    })
    dispatch({ type: "begin", flow: "edit" })
  }

  const beginCopy = () => {
    if (!selected?.native) return
    const targetHarness = extensionManagerHarnesses.find(
      (harness): harness is ExtensionHarness => harness !== "all" && harness !== selected.harness,
    )!
    setPreview(null)
    setDraft({
      ...emptyDraft,
      harness: targetHarness,
      kind: selected.kind,
      scope: selected.scope === "project" ? "project" : "user",
      ...createExtensionCopyFields(selected.native.extension),
    })
    dispatch({ type: "begin", flow: "copy" })
  }

  const beginDelete = () => {
    if (!selectedTarget) return
    setPreview(null)
    dispatch({ type: "begin", flow: "delete" })
  }

  const beginRestore = () => {
    if (!recentBackup) return
    setPreview({
      type: "restore",
      title: "Restore native extension backup",
      path: recentBackup.path,
      support: "supported · stale-safe",
      diff: recentBackup.restoreDiff,
      warnings: [
        `Backup ${recentBackup.backup.backupId} restores the exact previous native content.`,
        "Restore is refused if provider-native content changed after this backup.",
      ],
      target: recentBackup.target,
      backupId: recentBackup.backup.backupId,
    })
    dispatch({ type: "preview-ready" })
  }

  const preparePreview = useCallback(async () => {
    const request = ++previewRequest.current
    setPreviewPending(true)
    setPreviewError(null)
    try {
      let next: ActionPreview
      if (state.flow === "create" && draft.kind === "hook") {
        const hookDraft: HookDraft = {
          name: draft.name,
          harness: hookHarness(draft.harness),
          scope: draft.scope,
          ...(draft.scope === "project" ? { cwd: verifiedProject?.path } : {}),
          event: draft.event,
          command: draft.command,
          timeoutMs: draft.timeoutMs,
        }
        const validation = await trpcClient.hooksManagement.previewCommand.query(hookDraft)
        next = {
          type: "hook-import",
          title: "Import hook disabled",
          path:
            draft.scope === "project"
              ? `${verifiedProject?.path} · managed hook registry`
              : "Flapstack managed user hook registry",
          support: validation.valid ? "validated preview" : "unsupported until fixed",
          diff: `+ ${JSON.stringify({ ...hookDraft, enabled: false }, null, 2)}`,
          warnings: validation.issues.map((issue) => `${issue.path}: ${issue.message}`),
          validation,
          draft: hookDraft,
        }
      } else if (state.flow === "create") {
        const target = draftTarget(draft, verifiedProject?.path)
        const changes = nativeChanges(draft)
        const result = await trpcClient.providerExtensions.previewNativeMutation.query({
          operation: "create",
          target,
          changes,
        })
        next = nativePreview("Create native extension", "create", target, changes, result)
      } else if (state.flow === "edit" && selectedTarget) {
        const changes = nativeChanges(draft)
        const result = await trpcClient.providerExtensions.previewNativeMutation.query({
          operation: "update",
          target: selectedTarget,
          changes,
        })
        next = nativePreview("Edit native extension", "update", selectedTarget, changes, result)
      } else if (state.flow === "copy" && selectedTarget) {
        const target = draftTarget({ ...draft, kind: selectedTarget.kind }, verifiedProject?.path)
        const result = await trpcClient.providerExtensions.previewCrossHarnessCopy.query({
          source: selectedTarget,
          target,
          collisionPolicy: draft.collisionPolicy,
        })
        next = {
          type: "copy",
          title: "Copy extension between harnesses",
          path:
            result.targetPath ??
            (result.targetCapability.nativePaths.join(", ") || "No target path"),
          support: `${result.status} · ${result.targetCapability.inventory}`,
          diff:
            result.targetDiff || "No target diff is available because this mapping is unsupported.",
          warnings: [
            ...result.reasons,
            ...result.unsupportedFields.map((field) => `Unsupported: ${field}`),
          ],
          preview: result,
          source: selectedTarget,
          target,
          collisionPolicy: draft.collisionPolicy,
        }
      } else if (state.flow === "delete" && selectedTarget) {
        const result = await trpcClient.providerExtensions.previewNativeMutation.query({
          operation: "delete",
          target: selectedTarget,
        })
        next = nativePreview("Delete native extension", "delete", selectedTarget, undefined, result)
      } else if (state.flow === "policy" && selected?.native && policyLocation) {
        const enabled = !selected.native.resolved.enabled
        const clearing = policyOperation === "clear"
        const inherited = clearing
          ? await trpcClient.providerExtensions.previewClearEnablementPolicy.query({
              extensionId: selected.native.extension.id,
              cwd: extensionManagerPolicyMutationCwd(policyLocation.type, verifiedProject?.path),
              location: policyLocation,
            })
          : null
        next = {
          type: "policy",
          title: clearing
            ? "Clear extension policy override"
            : enabled
              ? "Enable extension policy"
              : "Disable extension policy",
          path: `${policyScope} policy record · ${selected.path}`,
          support: policySupported ? "supported" : "unsupported",
          diff: clearing
            ? clearPolicyDiff({
                scope: policyScope,
                currentEnabled: selected.native.resolved.enabled,
                currentSource: selected.native.resolved.source,
                inheritedEnabled: inherited!.enabled,
                inheritedSource: inherited!.source,
              })
            : exactPolicyDiff({
                scope: policyScope,
                enabled,
                currentEnabled: selected.native.resolved.enabled,
                currentSource: selected.native.resolved.source,
              }),
          warnings: policySupported
            ? []
            : [
                selected.native.resolved.reason ??
                  `The ${policyScope} policy scope is unsupported.`,
              ],
          extensionId: selected.native.extension.id,
          location: policyLocation,
          enabled,
          operation: policyOperation,
        }
      } else if (state.flow?.startsWith("hook-") && selected?.hook) {
        const action = state.flow.slice("hook-".length) as
          "validate" | "dry-run" | "enable" | "disable"
        const validation =
          action === "disable"
            ? null
            : await trpcClient.hooksManagement.previewCommand.query({
                id: selected.hook.id,
                ...selected.hook.definition,
              })
        const validationCurrent =
          Boolean(validation?.valid) &&
          selected.hook.validation?.revision === selected.hook.revision
        const dryRunCurrent =
          selected.hook.dryRun?.success && selected.hook.dryRun.revision === selected.hook.revision
        const supported =
          (action === "validate" && !selected.hook.enabled && Boolean(validation?.valid)) ||
          (action === "dry-run" && !selected.hook.enabled && validationCurrent) ||
          (action === "enable" && validationCurrent && dryRunCurrent && !selected.hook.enabled) ||
          (action === "disable" && selected.hook.enabled)
        const after =
          action === "validate"
            ? {
                state: validation?.valid ? "validated" : "discovered",
                enabled: false,
                validation: validation?.valid ? "passed-current-revision" : "failed",
                dryRun: null,
              }
            : action === "dry-run"
              ? {
                  state: "dry-run-passed-on-success",
                  enabled: false,
                  approval: "tier-3-required",
                  command: validation?.preview?.exactCommand,
                }
              : action === "enable"
                ? { state: "enabled", enabled: true, approval: "tier-3-required" }
                : { state: "disabled", enabled: false, approval: "not-required" }
        next = {
          type: "hook-lifecycle",
          title:
            action === "validate"
              ? "Validate managed hook"
              : action === "dry-run"
                ? "Run bounded hook dry-run"
                : action === "enable"
                  ? "Enable managed hook"
                  : "Disable managed hook",
          path: selected.path,
          support: supported ? "supported" : "unsupported",
          diff: `- ${JSON.stringify({ id: selected.hook.id, path: selected.path, enabled: selected.hook.enabled, state: selected.hook.state })}\n+ ${JSON.stringify(after)}`,
          warnings: [
            ...(validation?.issues ?? []).map((issue) => `${issue.path}: ${issue.message}`),
            ...(action === "dry-run"
              ? [
                  `Exact shell-free command: ${validation?.preview?.exactCommand ?? "unavailable"}`,
                  `Tier 3 approval is required before a bounded ${selected.hook.definition.timeoutMs} ms dry-run.`,
                ]
              : action === "enable"
                ? ["Tier 3 approval is required before enablement."]
                : []),
            ...(!supported && validation?.valid
              ? [
                  selected.hook.enabled && (action === "validate" || action === "dry-run")
                    ? "Disable this hook before validation or dry-run."
                    : `The ${action} lifecycle preconditions are not complete for this revision.`,
                ]
              : []),
          ],
          hookId: selected.hook.id,
          action,
        }
      } else {
        throw new Error("This action has no supported preview contract")
      }
      if (request !== previewRequest.current) return
      setPreview(next)
      dispatch({ type: "preview-ready" })
    } catch (error) {
      if (request !== previewRequest.current) return
      setPreviewError(errorMessage(error))
      toast.error("Preview failed", { description: errorMessage(error) })
    } finally {
      if (request === previewRequest.current) setPreviewPending(false)
    }
  }, [
    draft,
    policyLocation,
    policyOperation,
    policyScope,
    policySupported,
    selected,
    selectedTarget,
    state.flow,
    verifiedProject?.path,
  ])

  const requestPreview = useCallback(() => {
    const pendingPreview = preparePreview()
    const request = previewRequest.current
    void pendingPreview.catch(() => {
      if (request !== previewRequest.current) return
      setPreviewError("Could not prepare the extension preview")
      setPreviewPending(false)
    })
  }, [preparePreview])

  useEffect(() => {
    if (
      (state.flow === "policy" || state.flow === "delete" || state.flow?.startsWith("hook-")) &&
      !preview &&
      !previewPending &&
      !previewError
    ) {
      requestPreview()
    }
  }, [requestPreview, preview, previewPending, previewError, state.flow])

  const confirmPreview = useCallback(async () => {
    if (!preview || !state.previewConfirmed || pending) return
    const request = previewRequest.current
    setApplyError(null)
    try {
      if (preview.type === "native") {
        const result = await applyNative.mutateAsync({
          operation: preview.operation,
          target: preview.target,
          ...(preview.changes ? { changes: preview.changes } : {}),
          expectedHash: preview.preview.beforeHash,
          confirmationHash: preview.preview.confirmationHash,
        })
        if (result.backup) {
          setRecentBackup({
            target: preview.target,
            path: preview.path,
            backup: result.backup,
            restoreDiff: reverseUnifiedDiff(preview.diff),
          })
        }
      } else if (preview.type === "copy") {
        if (
          !preview.preview.canApply ||
          !preview.preview.sourceHash ||
          !preview.preview.confirmationHash
        ) {
          throw new Error("Unsupported copy previews cannot be applied")
        }
        const result = await applyCopy.mutateAsync({
          source: preview.source,
          target: preview.target,
          collisionPolicy: preview.collisionPolicy,
          expectedSourceHash: preview.preview.sourceHash,
          expectedTargetHash: preview.preview.targetBeforeHash,
          confirmationHash: preview.preview.confirmationHash,
        })
        if (result.mutation.backup) {
          setRecentBackup({
            target: preview.target,
            path: preview.path,
            backup: result.mutation.backup,
            restoreDiff: reverseUnifiedDiff(preview.diff),
          })
        }
      } else if (preview.type === "policy") {
        if (preview.support !== "supported") throw new Error("Unsupported policy cannot be applied")
        const input = {
          extensionId: preview.extensionId,
          cwd: extensionManagerPolicyMutationCwd(preview.location.type, verifiedProject?.path),
          location: preview.location,
        }
        if (preview.operation === "clear") await clearPolicy.mutateAsync(input)
        else await setPolicy.mutateAsync({ ...input, enabled: preview.enabled })
      } else if (preview.type === "hook-import") {
        if (!preview.validation.valid) throw new Error("Invalid hooks cannot be imported")
        await importHook.mutateAsync(preview.draft)
      } else if (preview.type === "hook-lifecycle") {
        if (preview.support !== "supported") {
          throw new Error("Unsupported hook lifecycle action cannot be applied")
        }
        if (preview.action === "validate") {
          const result = await validateHook.mutateAsync({ id: preview.hookId })
          if (!result.validation?.valid) throw new Error("Hook validation failed")
        } else if (preview.action === "dry-run") {
          const result = await dryRunHook.mutateAsync({ id: preview.hookId })
          if (!result.dryRun?.success) throw new Error("Hook dry-run did not pass")
        } else {
          await setHookEnabled.mutateAsync({
            id: preview.hookId,
            enabled: preview.action === "enable",
          })
        }
      } else {
        await restoreNative.mutateAsync({
          target: preview.target,
          backupId: preview.backupId,
        })
        setRecentBackup(null)
      }
      toast.success("Extension change applied", { description: preview.path })
      if (request !== previewRequest.current) {
        await refresh().catch((error) => {
          toast.error("Extension inventory refresh failed", { description: errorMessage(error) })
        })
        return
      }
      setPreview(null)
      dispatch({ type: "cancel" })
      try {
        await refresh()
      } catch (error) {
        toast.error("Extension inventory refresh failed", { description: errorMessage(error) })
      } finally {
        restoreInventoryFocus()
      }
    } catch (error) {
      if (request === previewRequest.current) setApplyError(errorMessage(error))
      toast.error("Extension change failed", { description: errorMessage(error) })
    }
  }, [
    applyCopy,
    applyNative,
    clearPolicy,
    dryRunHook,
    importHook,
    preview,
    pending,
    refresh,
    restoreInventoryFocus,
    restoreNative,
    setHookEnabled,
    setPolicy,
    state.previewConfirmed,
    validateHook,
    verifiedProject?.path,
  ])

  const applyPreview = () => {
    const request = previewRequest.current
    void confirmPreview().catch(() => {
      if (request === previewRequest.current) setApplyError("Could not finish the extension change")
    })
  }

  const retryTasks = () => {
    const refetchTasks = async () => {
      const focused = document.activeElement
      await tasks.refetch()
      if (focused && !focused.isConnected && document.activeElement === document.body) {
        requestAnimationFrame(() =>
          detailRef.current
            ?.querySelector<HTMLButtonElement>('[aria-label="Task filter"]')
            ?.focus(),
        )
      }
    }
    void refetchTasks().catch(() => toast.error("Could not refresh tasks"))
  }

  const onListKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return
    event.preventDefault()
    const id = nextExtensionSelection(
      visibleIds,
      state.selectedId,
      event.key as "ArrowDown" | "ArrowUp" | "Home" | "End",
    )
    dispatch({ type: "select", id })
    if (id) requestAnimationFrame(() => listRefs.current.get(id)?.focus())
  }

  return (
    <div
      className="flex h-full min-h-0 min-w-0 max-md:[&_button]:min-h-11 max-md:[&_input]:min-h-11"
      data-settings-id="provider-extensions"
    >
      <aside
        inert={pending}
        className={cn(
          "min-h-0 w-full min-w-0 shrink-0 flex-col border-r border-border/70 md:flex md:w-80 xl:w-96",
          mobileDetail ? "hidden" : "flex",
        )}
      >
        <div className="space-y-2 border-b border-border/70 p-3">
          <div className="flex items-center justify-between gap-2">
            {!embedded && (
              <div>
                <h2 className="text-sm font-semibold">
                  {initialKind === "custom-agent" ? "Custom agents" : "Extensions"}
                </h2>
              </div>
            )}
            {embedded && (
              <p className="text-xs font-medium text-muted-foreground">
                {kindLabels[initialKind] ?? "Extensions"}
              </p>
            )}
            <Button
              variant="ghost"
              size="icon"
              onClick={refreshInventory}
              disabled={inventoryStatus === "loading" || inventoryStatus === "refreshing"}
              aria-label="Refresh provider extensions"
            >
              <RefreshCw
                className={cn(
                  "h-4 w-4",
                  (inventoryStatus === "loading" || inventoryStatus === "refreshing") &&
                    "animate-spin",
                )}
              />
            </Button>
          </div>
          <div className="relative">
            <Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
            <Input
              ref={searchRef}
              value={state.filters.query}
              onChange={(event) =>
                dispatch({ type: "filter", key: "query", value: event.target.value })
              }
              aria-label="Search extensions"
              placeholder="Search extensions (/)"
              className="h-8 pl-8"
            />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <Filter
              aria-label="Provider filter"
              label="Harness"
              value={state.filters.harness}
              values={extensionManagerHarnesses}
              labels={harnessLabels}
              onChange={(value) => dispatch({ type: "filter", key: "harness", value })}
            />
            <Filter
              aria-label="Extension kind"
              label="Kind"
              value={state.filters.kind}
              values={extensionManagerKinds}
              labels={kindLabels}
              onChange={(value) => dispatch({ type: "filter", key: "kind", value })}
            />
            <Filter
              label="Source"
              value={state.filters.source}
              values={extensionManagerSources}
              labels={sourceLabels}
              onChange={(value) => dispatch({ type: "filter", key: "source", value })}
            />
            <Filter
              label="Scope"
              value={state.filters.scope}
              values={extensionManagerScopes}
              labels={scopeLabels}
              onChange={(value) => dispatch({ type: "filter", key: "scope", value })}
            />
          </div>
          <p className="sr-only" aria-live="polite">
            {visibleItems.length} extensions match
          </p>
        </div>

        <div
          className="flex-1 overflow-y-auto p-2 outline-none"
          role="listbox"
          aria-label="Extension inventory"
          aria-busy={inventoryStatus === "loading" || inventoryStatus === "refreshing"}
          onKeyDown={onListKeyDown}
        >
          {inventoryStatus === "loading" ? (
            <p role="status" aria-live="polite" className="p-3 text-xs text-muted-foreground">
              Discovering extensions…
            </p>
          ) : inventoryStatus === "error" ? (
            <div role="alert" className="space-y-2 p-3 text-xs text-red-700 dark:text-red-400">
              <p>Extension inventory could not be loaded: {errorMessage(inventoryError)}</p>
              <Button variant="outline" size="sm" onClick={refreshInventory}>
                Retry inventory
              </Button>
            </div>
          ) : (
            <>
              {inventoryStatus === "stale-error" && (
                <p
                  role="alert"
                  className="mb-2 rounded bg-red-500/10 p-2 text-xs text-red-700 dark:text-red-400"
                >
                  Refresh failed. Showing last known extension inventory:{" "}
                  {errorMessage(inventoryError)}
                </p>
              )}
              {inventoryStatus === "refreshing" && (
                <p
                  role="status"
                  aria-live="polite"
                  className="mb-2 p-2 text-xs text-muted-foreground"
                >
                  Refreshing extension truth. Existing results may be stale until discovery
                  finishes.
                </p>
              )}
              {inventoryStatus === "empty" ? (
                <div role="status" className="space-y-2 p-3 text-sm text-muted-foreground">
                  <p>No matching extensions.</p>
                  <p>
                    {state.filters.query ||
                    state.filters.harness !== "all" ||
                    state.filters.source !== "all" ||
                    state.filters.scope !== "all"
                      ? "Clear the search or change the filters to see more results."
                      : state.filters.kind === "plugin"
                        ? "Install plugins with your provider's tools, then refresh this inventory. Plugin installation is not available here."
                        : "Create a skill or custom agent with New extension, or refresh after adding one with your provider's tools."}
                  </p>
                </div>
              ) : (
                visibleItems.map((item) => (
                  <button
                    key={item.id}
                    ref={(element) => {
                      if (element) listRefs.current.set(item.id, element)
                      else listRefs.current.delete(item.id)
                    }}
                    type="button"
                    role="option"
                    aria-selected={state.selectedId === item.id}
                    tabIndex={state.selectedId === item.id ? 0 : -1}
                    onClick={() => {
                      dispatch({ type: "select", id: item.id })
                      setMobileDetail(true)
                      if (window.matchMedia("(max-width: 767px)").matches) {
                        requestAnimationFrame(() => detailRef.current?.focus())
                      }
                    }}
                    className={cn(
                      "mb-1 w-full rounded-md px-3 py-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
                      state.selectedId === item.id ? "bg-foreground/8" : "hover:bg-foreground/5",
                    )}
                  >
                    <span className="flex items-center gap-2">
                      <HarnessBadge harness={item.harness} />
                      <span className="min-w-0 flex-1 truncate text-xs font-medium">
                        {item.name}
                      </span>
                      <SupportBadge support={item.support} />
                    </span>
                    <span className="mt-1 block truncate text-[10px] text-muted-foreground">
                      {kindLabels[item.kind]} · {sourceLabels[item.source]} · {item.scope}
                    </span>
                  </button>
                ))
              )}
            </>
          )}
        </div>
        <div className="border-t border-border/70 p-2">
          {state.filters.kind !== "plugin" && (
            <Button variant="ghost" className="h-8 w-full justify-start" onClick={beginCreate}>
              <Plus className="mr-2 h-3.5 w-3.5" /> New extension
            </Button>
          )}
        </div>
      </aside>

      <main
        ref={detailRef}
        tabIndex={-1}
        aria-label="Extension details"
        className={cn(
          "min-w-0 flex-1 overflow-y-auto outline-none md:block",
          mobileDetail ? "block" : "hidden",
        )}
      >
        {!state.flow && !preview && (
          <Button variant="ghost" className="m-3 md:hidden" onClick={restoreInventoryFocus}>
            Back to extensions
          </Button>
        )}
        {recentBackup && !preview && !state.flow && (
          <div
            role="status"
            aria-live="polite"
            className="flex items-center justify-between gap-3 border-b border-border/70 bg-emerald-500/10 px-4 py-2 text-xs"
          >
            <span className="min-w-0 truncate">
              This manager session can restore the latest backup for{" "}
              <code>{recentBackup.path}</code>. Backup discovery is not persisted in the UI.
            </span>
            <Button variant="outline" size="sm" onClick={beginRestore}>
              <RotateCcw className="mr-1.5 h-3.5 w-3.5" /> Preview restore
            </Button>
          </div>
        )}
        {preview ? (
          <PreviewPanel
            preview={preview}
            confirmed={state.previewConfirmed}
            pending={pending}
            error={applyError}
            onConfirmed={(confirmed) => dispatch({ type: "confirm-preview", confirmed })}
            onBack={() => {
              setPreview(null)
              if (
                state.flow === "policy" ||
                state.flow === "delete" ||
                state.flow?.startsWith("hook-")
              ) {
                dispatch({ type: "cancel" })
                restoreInventoryFocus()
              } else if (state.flow === null) {
                restoreInventoryFocus()
              }
            }}
            onCancel={() => {
              setPreview(null)
              dispatch({ type: "cancel" })
              restoreInventoryFocus()
            }}
            onApply={applyPreview}
          />
        ) : state.flow === "create" || state.flow === "edit" || state.flow === "copy" ? (
          <EditorPanel
            mode={state.flow}
            draft={draft}
            capabilities={capabilities.data?.capabilities ?? []}
            hasProject={Boolean(verifiedProject)}
            onDraft={setDraft}
            onCancel={() => {
              dispatch({ type: "cancel" })
              restoreInventoryFocus()
            }}
            onPreview={requestPreview}
            previewPending={previewPending}
            previewError={previewError}
          />
        ) : state.flow ? (
          <div
            ref={previewStatusRef}
            tabIndex={-1}
            aria-label="Extension preview status"
            className="space-y-3 p-4 outline-none"
          >
            {previewError ? (
              <p role="alert" className="text-sm text-red-700 dark:text-red-400">
                Preview failed: {previewError}
              </p>
            ) : (
              <p role="status" className="text-sm">
                Preparing preview…
              </p>
            )}
            {previewError && (
              <Button variant="outline" onClick={requestPreview}>
                Retry preview
              </Button>
            )}
            <Button
              variant="ghost"
              onClick={() => {
                dispatch({ type: "cancel" })
                restoreInventoryFocus()
              }}
            >
              Cancel
            </Button>
          </div>
        ) : selected ? (
          <DetailPanel
            item={selected}
            policyScope={policyScope}
            taskId={taskId}
            tasks={tasks.data ?? []}
            tasksError={tasks.error}
            onRetryTasks={retryTasks}
            hasProject={Boolean(verifiedProject)}
            policySupported={policySupported}
            onPolicyScope={setPolicyScope}
            onTask={setTaskId}
            onEdit={beginEdit}
            onCopy={beginCopy}
            onDelete={beginDelete}
            onPolicy={(operation) => {
              setPreview(null)
              setPolicyOperation(operation)
              dispatch({ type: "begin", flow: "policy" })
            }}
            onHookAction={(action) => {
              setPreview(null)
              dispatch({ type: "begin", flow: `hook-${action}` })
            }}
          />
        ) : (
          <div className="flex h-full items-center justify-center p-8 text-sm text-muted-foreground">
            Select an extension to inspect its native support and resolved policy.
          </div>
        )}
      </main>
    </div>
  )
}

function DetailPanel({
  item,
  policyScope,
  taskId,
  tasks,
  tasksError,
  onRetryTasks,
  hasProject,
  policySupported,
  onPolicyScope,
  onTask,
  onEdit,
  onCopy,
  onDelete,
  onPolicy,
  onHookAction,
}: {
  item: ManagerItem
  policyScope: "user" | "project" | "task"
  taskId: string
  tasks: Array<{ id: string; name: string }>
  tasksError: unknown
  onRetryTasks: () => void
  hasProject: boolean
  policySupported: boolean
  onPolicyScope: (scope: "user" | "project" | "task") => void
  onTask: (taskId: string) => void
  onEdit: () => void
  onCopy: () => void
  onDelete: () => void
  onPolicy: (operation: "set" | "clear") => void
  onHookAction: (action: "validate" | "dry-run" | "enable" | "disable") => void
}) {
  const nativeAdapter = hasNativeAdapter(item.kind)
  const editable = Boolean(
    nativeAdapter &&
    item.native?.extension.capabilities.update &&
    item.capability.mutations.includes("update"),
  )
  const copyable = Boolean(
    nativeAdapter &&
    item.native?.extension.capabilities.update &&
    ["skill", "command", "custom-agent"].includes(item.kind),
  )
  const deletable = Boolean(
    nativeAdapter &&
    item.native?.extension.capabilities.delete &&
    item.capability.mutations.includes("delete"),
  )
  const canDisable = item.hook ? item.hook.enabled : policySupported
  return (
    <div className="mx-auto max-w-3xl space-y-5 p-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="break-words text-sm font-semibold">{item.name}</h3>
            <HarnessBadge harness={item.harness} />
            <SupportBadge support={item.support} />
            <span className="rounded bg-foreground/8 px-1.5 py-0.5 text-[10px]">
              {item.runtime}
            </span>
          </div>
          <p className="mt-2 break-all font-mono text-[11px] text-muted-foreground">{item.path}</p>
        </div>
        <div className="flex gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={!editable}
            onClick={onEdit}
            title={editable ? undefined : "No native edit adapter"}
            aria-describedby={!editable ? "extension-action-limitations" : undefined}
          >
            <Pencil className="mr-1.5 h-3.5 w-3.5" /> Edit
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={!copyable}
            onClick={onCopy}
            title={copyable ? undefined : "No cross-harness copy adapter"}
            aria-describedby={!copyable ? "extension-action-limitations" : undefined}
          >
            <Copy className="mr-1.5 h-3.5 w-3.5" /> Copy
          </Button>
          <Button
            variant="ghost"
            size="icon"
            disabled={!deletable}
            onClick={onDelete}
            title={deletable ? undefined : "No native delete adapter"}
            aria-label="Delete extension"
            aria-describedby={!deletable ? "extension-action-limitations" : undefined}
          >
            <Trash2 className="h-4 w-4" />
          </Button>
        </div>
      </div>
      <div className="grid grid-cols-2 gap-2 text-xs lg:grid-cols-4">
        <Fact label="Harness" value={harnessLabels[item.harness]} />
        <Fact label="Kind" value={kindLabels[item.kind]} />
        <Fact label="Source" value={sourceLabels[item.source]} />
        <Fact label="Native scope" value={item.scope} />
      </div>
      <div className="rounded-md border border-border p-4">
        <h4 className="text-xs font-semibold">Support contract</h4>
        <p className="mt-2 text-xs text-muted-foreground">
          Inventory: {item.capability.inventory}. Runtime consumption:{" "}
          {item.capability.runtimeConsumption}. Mutations:{" "}
          {item.capability.mutations.join(", ") || "none"}.
        </p>
        {item.capability.limitations.map((limitation) => (
          <p key={limitation} className="mt-2 text-xs text-amber-700 dark:text-amber-400">
            {limitation}
          </p>
        ))}
      </div>
      {(!editable || !copyable || !deletable) && (
        <p id="extension-action-limitations" role="note" className="text-xs text-muted-foreground">
          {!nativeAdapter
            ? `${kindLabels[item.kind]} entries have no approved native preview/apply/restore adapter; provider-native content stays unchanged.`
            : "Unavailable actions are disabled by the native capability contract shown above."}
        </p>
      )}
      {item.native && (
        <div className="space-y-3 rounded-md border border-border p-4">
          <h4 className="text-xs font-semibold">Resolved enablement policy</h4>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <Filter
              label="Policy scope"
              value={policyScope}
              values={["user", "project", "task"]}
              labels={{ user: "User", project: "Project", task: "Task" }}
              onChange={(value) => onPolicyScope(value as "user" | "project" | "task")}
              disabledValues={hasProject ? [] : ["project", "task"]}
            />
            {policyScope === "task" && (
              <div className="space-y-1">
                <Filter
                  label="Task"
                  value={taskId || "none"}
                  values={["none", ...tasks.map((task) => task.id)]}
                  labels={Object.fromEntries([
                    ["none", "Choose task"],
                    ...tasks.map((task) => [task.id, task.name]),
                  ])}
                  onChange={(value) => onTask(value === "none" ? "" : value)}
                  disabled={Boolean(tasksError)}
                />
                {Boolean(tasksError) && (
                  <p role="alert" className="text-xs text-red-700 dark:text-red-400">
                    Tasks could not be loaded: {errorMessage(tasksError)}
                    <Button variant="outline" className="mt-2 block" onClick={onRetryTasks}>
                      Retry tasks
                    </Button>
                  </p>
                )}
              </div>
            )}
          </div>
          <p className="text-xs text-muted-foreground">
            Resolved <strong>{item.native.resolved.enabled ? "enabled" : "disabled"}</strong> from{" "}
            {item.native.resolved.source}. Runtime enforcement:{" "}
            {item.native.resolved.runtimeEnforcement.support}.
          </p>
          <p className="text-xs text-muted-foreground">
            Precedence: task override → project override → user default → fixed enabled default.
          </p>
          {!policySupported && (
            <p className="text-xs text-amber-700 dark:text-amber-400">
              {item.native.resolved.reason ??
                `The ${policyScope} scope is unsupported or incomplete.`}
            </p>
          )}
          <Button
            variant="outline"
            size="sm"
            disabled={!canDisable}
            onClick={() => onPolicy("set")}
          >
            <ShieldOff className="mr-1.5 h-3.5 w-3.5" />
            {item.native.resolved.enabled ? "Preview disable" : "Preview enable"}
          </Button>
          {item.native.resolved.source === policyScope && (
            <Button
              variant="ghost"
              size="sm"
              disabled={!policySupported}
              onClick={() => onPolicy("clear")}
            >
              Preview inherit
            </Button>
          )}
        </div>
      )}
      {item.hook && (
        <div
          className="space-y-3 rounded-md border border-border p-4"
          aria-labelledby="managed-hook-lifecycle-title"
        >
          <h4 id="managed-hook-lifecycle-title" className="text-xs font-semibold">
            Managed hook lifecycle
          </h4>
          <p className="text-xs text-muted-foreground">
            State: {item.hook.state}. Exact command: <code>{item.hook.definition.command}</code>.
          </p>
          <dl className="grid grid-cols-2 gap-2 text-xs">
            <Fact
              label="Validation"
              value={
                item.hook.validation?.valid && item.hook.validation.revision === item.hook.revision
                  ? "Passed for current revision"
                  : "Required"
              }
            />
            <Fact
              label="Dry-run"
              value={
                item.hook.dryRun?.success && item.hook.dryRun.revision === item.hook.revision
                  ? "Passed for current revision"
                  : "Required"
              }
            />
          </dl>
          <p className="text-xs text-amber-700 dark:text-amber-400">
            Dry-run and enable require separate Tier 3 approvals. Native harness consumption remains{" "}
            {item.capability.runtimeConsumption}.
          </p>
          <div className="flex flex-wrap gap-2" aria-label="Managed hook lifecycle actions">
            <Button
              variant="outline"
              size="sm"
              disabled={item.hook.enabled}
              onClick={() => onHookAction("validate")}
            >
              Preview validation
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={
                item.hook.enabled ||
                !item.hook.validation?.valid ||
                item.hook.validation.revision !== item.hook.revision
              }
              onClick={() => onHookAction("dry-run")}
            >
              Preview dry-run
            </Button>
            {item.hook.enabled ? (
              <Button variant="outline" size="sm" onClick={() => onHookAction("disable")}>
                <ShieldOff className="mr-1.5 h-3.5 w-3.5" /> Preview disable
              </Button>
            ) : (
              <Button
                variant="outline"
                size="sm"
                disabled={
                  !item.hook.dryRun?.success || item.hook.dryRun.revision !== item.hook.revision
                }
                onClick={() => onHookAction("enable")}
              >
                Preview enable
              </Button>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

function EditorPanel({
  mode,
  draft,
  capabilities,
  hasProject,
  onDraft,
  onCancel,
  onPreview,
  previewPending,
  previewError,
}: {
  mode: "create" | "edit" | "copy"
  draft: Draft
  capabilities: ExtensionCapability[]
  hasProject: boolean
  onDraft: (draft: Draft) => void
  onCancel: () => void
  onPreview: () => void
  previewPending: boolean
  previewError: string | null
}) {
  const headingRef = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    if (document.activeElement === document.body) headingRef.current?.focus()
  }, [])
  const isHook = draft.kind === "hook"
  const capability = capabilities.find(
    (entry) =>
      entry.harness === draft.harness && entry.kind === draft.kind && entry.scope === draft.scope,
  )
  const supported = isHook
    ? ["claude-code", "codex"].includes(draft.harness)
    : hasNativeAdapter(draft.kind) &&
      (mode === "copy"
        ? capability?.mutations.includes("create")
        : capability?.mutations.includes(mode === "edit" ? "update" : "create"))
  const blockingReason = extensionEditorBlockingReason({
    mode,
    kind: draft.kind,
    name: draft.name,
    description: draft.description,
    scope: draft.scope,
    supported: Boolean(supported),
    hasProject,
    command: draft.command,
  })
  return (
    <div
      className="mx-auto max-w-2xl space-y-5 p-6"
      role="region"
      aria-labelledby="extension-editor-title"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3
          ref={headingRef}
          id="extension-editor-title"
          tabIndex={-1}
          className="text-sm font-semibold outline-none"
        >
          {mode === "create"
            ? "New extension"
            : mode === "edit"
              ? "Edit extension"
              : "Copy extension"}
        </h3>
        <div className="flex gap-2">
          <Button variant="ghost" size="sm" onClick={onCancel}>
            Cancel
          </Button>
          <Button
            size="sm"
            disabled={Boolean(blockingReason) || previewPending}
            aria-describedby={blockingReason ? "extension-editor-blocking-reason" : undefined}
            onClick={onPreview}
          >
            {previewPending ? "Preparing preview…" : "Preview exact change"}
          </Button>
        </div>
      </div>
      {previewError && (
        <p role="alert" className="text-sm text-red-700 dark:text-red-400">
          Preview failed: {previewError}. Your draft is still here. Try Preview exact change again.
        </p>
      )}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Filter
          label={mode === "copy" ? "Target harness" : "Harness"}
          value={draft.harness}
          values={extensionManagerHarnesses.slice(1)}
          labels={harnessLabels}
          onChange={(value) => onDraft({ ...draft, harness: value as ExtensionHarness })}
          disabled={mode === "edit"}
        />
        <Filter
          label="Kind"
          value={draft.kind}
          values={mode === "create" ? extensionManagerKinds.slice(1) : [draft.kind]}
          labels={kindLabels}
          onChange={(value) => onDraft({ ...draft, kind: value as ExtensionKind })}
          disabled={mode !== "create"}
        />
        <Filter
          label={mode === "copy" ? "Target scope" : "Scope"}
          value={draft.scope}
          values={["user", "project"]}
          labels={scopeLabels}
          onChange={(value) => onDraft({ ...draft, scope: value as "user" | "project" })}
          disabled={mode === "edit"}
          disabledValues={hasProject ? [] : ["project"]}
        />
      </div>
      <p
        className={cn(
          "rounded-md p-3 text-xs",
          supported
            ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400"
            : "bg-amber-500/10 text-amber-700 dark:text-amber-400",
        )}
      >
        {supported
          ? `${capability?.inventory ?? "managed"} · target path and diff will be resolved before confirmation.`
          : `${kindLabels[draft.kind]} on ${harnessLabels[draft.harness]} has no approved native preview/apply/restore adapter. No provider-native write will be offered.`}
      </p>
      {blockingReason && (
        <p
          id="extension-editor-blocking-reason"
          role="alert"
          className="text-xs text-amber-700 dark:text-amber-400"
        >
          {blockingReason}
        </p>
      )}
      <Field label="Name">
        <Input
          aria-label="Extension name"
          value={draft.name}
          onChange={(event) => onDraft({ ...draft, name: event.target.value })}
          disabled={mode === "edit"}
        />
      </Field>
      {isHook ? (
        <>
          <Field label="Event">
            <Input
              aria-label="Hook event"
              value={draft.event}
              onChange={(event) => onDraft({ ...draft, event: event.target.value })}
            />
          </Field>
          <Field label="Exact command">
            <Input
              aria-label="Exact hook command"
              value={draft.command}
              onChange={(event) => onDraft({ ...draft, command: event.target.value })}
              className="font-mono"
            />
          </Field>
          <Field label="Dry-run timeout (ms)">
            <Input
              aria-label="Hook dry-run timeout in milliseconds"
              type="number"
              min={100}
              max={10000}
              value={draft.timeoutMs}
              onChange={(event) => onDraft({ ...draft, timeoutMs: Number(event.target.value) })}
            />
          </Field>
        </>
      ) : mode === "copy" ? (
        <>
          <Field label="Source description">
            <Input
              aria-label="Source extension description"
              value={draft.description}
              readOnly
              placeholder="Missing from source"
              aria-describedby={
                !draft.description.trim() ? "copy-source-description-note" : undefined
              }
            />
          </Field>
          {!draft.description.trim() && (
            <p
              id="copy-source-description-note"
              role="status"
              className="text-xs text-amber-700 dark:text-amber-400"
            >
              Source description is missing. Preview remains available; the target adapter will
              report whether this metadata can be converted.
            </p>
          )}
          <Filter
            label="Collision handling"
            value={draft.collisionPolicy}
            values={["reject", "overwrite"]}
            labels={{ reject: "Reject existing target", overwrite: "Overwrite after preview" }}
            onChange={(value) =>
              onDraft({ ...draft, collisionPolicy: value as "reject" | "overwrite" })
            }
          />
        </>
      ) : (
        <>
          <Field label="Description">
            <Input
              aria-label="Extension description"
              value={draft.description}
              onChange={(event) => onDraft({ ...draft, description: event.target.value })}
            />
          </Field>
          <Field label="Instructions">
            <Textarea
              aria-label="Extension instructions"
              value={draft.content}
              onChange={(event) => onDraft({ ...draft, content: event.target.value })}
              rows={18}
              className="font-mono"
            />
          </Field>
        </>
      )}
    </div>
  )
}

function PreviewPanel({
  preview,
  confirmed,
  pending,
  error,
  onConfirmed,
  onBack,
  onCancel,
  onApply,
}: {
  preview: ActionPreview
  confirmed: boolean
  pending: boolean
  error: string | null
  onConfirmed: (confirmed: boolean) => void
  onBack: () => void
  onCancel: () => void
  onApply: () => void
}) {
  const headingRef = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    if (document.activeElement === document.body) headingRef.current?.focus()
  }, [])
  const applicable =
    preview.support !== "unsupported" &&
    preview.support !== "unsupported until fixed" &&
    !(preview.type === "copy" && !preview.preview.canApply)
  return (
    <div className="mx-auto max-w-3xl space-y-5 p-6" aria-labelledby="extension-preview-title">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3
          ref={headingRef}
          id="extension-preview-title"
          tabIndex={-1}
          className="text-sm font-semibold outline-none"
        >
          {preview.title}
        </h3>
        <SupportBadge support={applicable ? "supported" : "unsupported"} />
      </div>
      <Fact label="Exact target path" value={preview.path} wrap />
      <Fact label="Support result" value={preview.support} wrap />
      {preview.warnings.length > 0 && (
        <div className="rounded-md border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-700 dark:text-amber-400">
          {preview.warnings.map((warning) => (
            <p key={warning}>{warning}</p>
          ))}
        </div>
      )}
      <div className="space-y-1.5">
        <Label>Exact resulting diff</Label>
        <pre className="max-h-96 overflow-auto whitespace-pre-wrap break-words rounded-md border border-border bg-muted/30 p-3 font-mono text-[11px]">
          {preview.diff || "No changes."}
        </pre>
      </div>
      <label
        className={cn(
          "flex items-start gap-2 rounded-md border border-border p-3 text-xs",
          !applicable && "opacity-50",
        )}
      >
        <input
          type="checkbox"
          checked={confirmed}
          disabled={!applicable || pending}
          onChange={(event) => onConfirmed(event.target.checked)}
        />
        <span>I reviewed the exact harness, scope, path, support state, and resulting diff.</span>
      </label>
      {error && (
        <p role="alert" className="text-sm text-red-700 dark:text-red-400">
          Change failed: {error}. Review the preview and retry, or go back to edit.
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="ghost" disabled={pending} onClick={onCancel}>
          Cancel
        </Button>
        <Button variant="outline" disabled={pending} onClick={onBack}>
          Back
        </Button>
        <Button disabled={!applicable || !confirmed || pending} onClick={onApply}>
          Confirm and apply
        </Button>
      </div>
    </div>
  )
}

function Filter({
  "aria-label": ariaLabel,
  label,
  value,
  values,
  labels,
  onChange,
  disabled = false,
  disabledValues = [],
}: {
  "aria-label"?: string
  label: string
  value: string
  values: readonly string[]
  labels: Record<string, string>
  onChange: (value: string) => void
  disabled?: boolean
  disabledValues?: string[]
}) {
  return (
    <div className="space-y-1">
      <Label className="text-[10px]">{label}</Label>
      <Select value={value} onValueChange={onChange} disabled={disabled}>
        <SelectTrigger aria-label={ariaLabel ?? `${label} filter`} className="h-8">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {values.map((item) => (
            <SelectItem key={item} value={item} disabled={disabledValues.includes(item)}>
              {labels[item] ?? item}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  )
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1.5">
      <Label>{label}</Label>
      {children}
    </div>
  )
}

function Fact({ label, value, wrap = false }: { label: string; value: string; wrap?: boolean }) {
  return (
    <div className="rounded-md border border-border p-2">
      <p className="text-[10px] uppercase text-muted-foreground">{label}</p>
      <p className={cn("mt-1 text-xs font-medium", wrap ? "break-all" : "truncate")}>{value}</p>
    </div>
  )
}

function SupportBadge({ support }: { support: string }) {
  const positive = support === "supported"
  return (
    <span
      className={cn(
        "shrink-0 rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase",
        positive
          ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400"
          : support === "unsupported" || support === "disabled"
            ? "bg-red-500/10 text-red-700 dark:text-red-400"
            : "bg-amber-500/10 text-amber-700 dark:text-amber-400",
      )}
    >
      {support}
    </span>
  )
}

function HarnessBadge({ harness }: { harness: ExtensionHarness }) {
  const tone =
    harness === "claude-code"
      ? "bg-orange-500/10 text-orange-700 dark:text-orange-400"
      : harness === "codex"
        ? "bg-blue-500/10 text-blue-700 dark:text-blue-400"
        : harness === "cursor-agent"
          ? "bg-violet-500/10 text-violet-700 dark:text-violet-400"
          : "bg-foreground/8 text-muted-foreground"
  return (
    <span
      aria-label={`${harnessLabels[harness]} harness`}
      className={cn("shrink-0 rounded px-1.5 py-0.5 text-[10px] font-semibold", tone)}
    >
      {harnessLabels[harness]}
    </span>
  )
}

function draftKind(kind: ExtensionManagerKind): ExtensionKind {
  return kind === "all" ? "skill" : kind
}

function hasNativeAdapter(kind: ExtensionKind): boolean {
  return kind === "skill" || kind === "command" || kind === "custom-agent"
}

function hookHarness(harness: ExtensionHarness): "claude-code" | "codex" {
  if (harness !== "claude-code" && harness !== "codex")
    throw new Error("Managed hooks support Claude Code and Codex only")
  return harness
}

function targetFor(entry: NativeInventoryState, cwd?: string): NativeExtensionTarget | null {
  const scope = entry.resolved.target.nativeScope
  if (scope !== "user" && scope !== "project") return null
  return {
    harness: entry.resolved.target.harness,
    kind: entry.resolved.target.kind,
    scope,
    name: entry.extension.name,
    ...(scope === "project" ? { cwd } : {}),
  }
}

function draftTarget(draft: Draft, cwd?: string): NativeExtensionTarget {
  return {
    harness: draft.harness,
    kind: draft.kind,
    scope: draft.scope,
    name: draft.name,
    ...(draft.scope === "project" ? { cwd } : {}),
  }
}

function nativeChanges(draft: Draft): NativeChanges {
  const metadata =
    draft.kind === "skill" || draft.kind === "custom-agent"
      ? { name: draft.name, description: draft.description }
      : { description: draft.description }
  return { content: draft.content, metadata }
}

function nativePreview(
  title: string,
  operation: "create" | "update" | "delete",
  target: NativeExtensionTarget,
  changes: NativeChanges | undefined,
  preview: NativeExtensionMutationPreview,
): ActionPreview {
  return {
    type: "native",
    title,
    path: preview.path,
    support: preview.changed ? "supported" : "supported · no change",
    diff: preview.diff || "No changes.",
    warnings: preview.unknownFields.map((field) => `Preserved unknown field: ${field}`),
    preview,
    operation,
    target,
    changes,
  }
}

function buildPolicyLocation(
  scope: "user" | "project" | "task",
  projectId?: string,
  taskId?: string,
): PolicyLocation | null {
  if (scope === "user") return { type: "user" }
  if (!projectId) return null
  if (scope === "project") return { type: "project", projectId }
  return taskId ? { type: "task", projectId, taskId } : null
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
