import { linkPastedText } from "./attachments/pasted-reference"
import { buildVisibleContextManifest } from "./agent-runtime/context-manifest"
import { fullContinuationHistory, type HandoffMessage } from "./chat-handoff"
import { readLocalRecordTaskRunLink, readRecordTaskRunContext } from "./project-records/run-context"
import { recordRunTimingInterval } from "./run-timings"
import { createAntigravityAdapter } from "./agent-runtime/antigravity/adapter"
import { codexFileChangeQuestion } from "./agent-runtime/codex/file-change-approval"
import type { AgentActivityInvalidation } from "../../shared/agent-activity"
import { broadcastAgentActivityInvalidation } from "./agent-runtime/activity-service"
import Database from "better-sqlite3"
import { drizzle } from "drizzle-orm/better-sqlite3"
import { execFile } from "node:child_process"
import { existsSync } from "node:fs"
import { randomUUID } from "node:crypto"
import { promisify } from "node:util"
import { setImmediate as nextEventLoop } from "node:timers/promises"
import { createAppRouter } from "./trpc/routers"
import {
  buildMcpStdioRegistration,
  FLAPSTACK_MCP_SERVER_NAME,
  renameProductMcpRecordCollisions,
  type McpStdioRegistration,
} from "./mcp-control/registration"
import { registerActiveProductMcpSession } from "./mcp-control/exposure"
import { resolveProviderMcpPermission } from "./mcp-control/provider-permissions"
import { isOwnerRegistration, childHarnessEnvironment } from "./mcp-control/child-registration"
import { publishLocalProductInvalidation } from "./mcp-control/invalidation-bridge"
import {
  loadAgentRunReconciliationState,
  loadRunningAgentRun,
  type AgentRunReconciliationState,
  type AgentRunLauncher,
  type QueuedAgentRun,
} from "./run-launch-service"
import {
  MAX_AGENT_ACTIVITY_METADATA_DEPTH,
  MAX_AGENT_ACTIVITY_METADATA_ENTRIES,
  MAX_AGENT_ACTIVITY_METADATA_STRING,
  MAX_AGENT_ACTIVITY_PAYLOAD_BYTES,
  type AgentActivityAppend,
} from "../../shared/agent-activity"
import type {
  HarnessAdapterFactory,
  ResolvedAgentRuntime,
  ResolvedRuntimeLaunch,
  RuntimeAdapterProbe,
  RuntimeAdapterContext,
  RuntimeAdapterSession,
  RuntimeAdapterTurn,
  RuntimeGoalControl,
} from "../../shared/agent-runtime"
import {
  usesFlapstackRuntimeEnhancements,
  RuntimeStructuredOutputError,
} from "../../shared/agent-runtime"
import { isAgentHarness } from "../../shared/harness-types"
import {
  LEGACY_RUNTIME_CAPABILITIES,
  resolvedLaunchFromSnapshotRow,
} from "./agent-runtime/snapshot"
import {
  RuntimeLaunchCancelledError,
  RuntimeLaunchCoordinator,
} from "./agent-runtime/launch-coordinator"
import { AgentRuntimeRegistry, createAgentRuntimeRegistry } from "./agent-runtime/registry"
import { providerProbeKey } from "./agent-runtime/probe-cache"
import { createAgentActivityStore } from "./agent-runtime/activity-store"
import { isNamedCodexAccount, NamedCodexAccounts } from "./provider-accounts/codex"
import { createCodexRuntimeAdapterFactory, parseCodexGoalAction } from "./agent-runtime/codex"
import { resolveCodexThreadName } from "./agent-runtime/codex/thread-name"
import { resolveCodexRuntimeCommand } from "./agent-runtime/codex/binary"
import {
  CLAUDE_AGENT_SDK_VERSION,
  CLAUDE_CODE_VERSION,
  createClaudeCodeRuntimeAdapter,
  type ClaudeRuntimeDependencies,
  type ClaudeRuntimeProbeInput,
  type ClaudeRuntimeQueryInput,
} from "./agent-runtime/claude-code"
import { RUNTIME_RELEASE_POLICY } from "./agent-runtime/release-policy"
import { isHiddenPreviewVerification } from "./mcp-test-control/lifecycle"
import { sanitizeRuntimeText } from "./agent-runtime/sanitizer"
import { getDatabasePath } from "./db"
import * as schema from "./db/schema"
import { nowEpochSeconds } from "./db/timestamps"
import { captureAgentRunBefore } from "./agent-run-lifecycle"
import { captureCheckpoint, captureRunManifest } from "./checkpoints"
import {
  acquireCheckpointCheckout,
  checkpointGitPaths,
  observePostimage,
  trackCheckpointFinalization,
  type CheckpointGitPaths,
} from "./run-checkpoint-boundary"
import {
  createFlapstackNativeAdapterFactory,
  type FlapstackNativeDelegationProbe,
  type FlapstackNativeProviderDelegation,
} from "./agent-runtime/flapstack-native"
import {
  applyCodexExtensionPolicyConfig,
  buildExtensionRunContext,
  buildManagedClaudeHookOptions,
  buildManagedCodexHookConfig,
  FileHookStateStore,
  filterClaudeExtensionMcpServers,
  getClaudeExtensionSdkOptions,
  NodeManagedHookRuntimeExecutor,
  resolveEnabledManagedHooks,
  type ExtensionLaunchPolicy,
  type HookRecord,
  type HookStateStore,
  type ManagedHookRuntimeExecutor,
} from "./extension-management"
import { probeCursorCapabilities, probeOpencodeCapabilities } from "./harness/provider-capabilities"
import { probeLocalModelCatalog } from "./harness/local-model-catalog"
import { PINNED_OPENCODE_VERSION } from "./harness/opencode-sidecar/binary"
import {
  assertRegisteredFilesystemRoot,
  bindFilesystemRootIdentity,
} from "./git/security/path-validation"
import { ensureGlobalChatRuntimePath } from "./global-chat-runtime"
import {
  getMergedGlobalMcpServers,
  getMergedLocalProjectMcpServers,
  readClaudeConfig,
  readClaudeDirConfig,
  readProjectMcpJson,
  type McpServerConfig,
} from "./claude-config"
import { discoverPluginMcpServers } from "./plugins"
import {
  getApprovedPluginMcpServers,
  getApprovedProjectMcpConfigs,
  getEnabledPlugins,
  isProjectMcpConfigApproved,
} from "./trpc/routers/claude-settings"
import { hydrateMcpServerSecrets } from "./mcp-secrets"
import { strictClaudeMcpSdkOptions } from "./claude-mcp-sdk-options"
import {
  DEFAULT_OLLAMA_BASE_URL,
  findUnavailableLocalModelTier,
  resolveLocalModelSelection,
  resolveLocalModelToolTiers,
} from "../../shared/local-model-contract"
import { parseCustomPermissionCapabilities } from "../../shared/permission-capabilities"
import {
  AGENT_INPUT_TIMEOUT_MS,
  type AgentInputRequest,
  type AgentInputOption,
} from "../../shared/agent-input"
import { agentInputLifecycle } from "./agent-input/service"
import {
  formatClaudeInputAnswers,
  normalizeClaudeInputQuestions,
} from "./agent-input/claude-adapter"
import { claudeReadOnlyToolOptions, resolveClaudeRuntimeToolPermission } from "./permissions"
import {
  buildProjectVaultRunContext,
  emptyProjectVaultRunContext,
  persistProjectVaultContextManifest,
  ProjectVaultContextRejectedError,
} from "./project-vaults/run-context"
import { isBetaFeatureEnabled } from "./beta-features/settings"
import { applyChatModeInstruction, normalizeChatMode } from "../../shared/chat-mode"
import { buildHarnessContextBundle, buildStartupInstructions } from "./harness/launch-context"
import {
  registerRuntimeLaunchAuthority,
  resetRuntimeLaunchAuthoritiesForTests,
} from "./agent-runtime/launch-access"
import { isFrozenAgentProfileToolAllowed } from "./agent-profiles/runtime-authority"
import {
  loadInteractiveRuntimeAssistantParts,
  persistInteractiveRuntimeAssistantFallback,
} from "./agent-runtime/interactive-chat"
import {
  CLAUDE_PROVIDER_TO_CODEX_CONTRACT,
  CODEX_PROVIDER_TO_CLAUDE_CONTRACT,
  LOCAL_PROVIDER_TO_CODEX_CONTRACT,
  createTranslatedRuntimeAdapterPackFactory,
  translatedRuntimeCompositionIdentity,
} from "./agent-runtime/translated-adapter-pack"

const execFileAsync = promisify(execFile)

export type MainRunLauncherOptions = {
  databasePath?: string
  registry?: AgentRuntimeRegistry<unknown>
  codexFactory?: HarnessAdapterFactory<unknown>
  claudeCodeFactory?: HarnessAdapterFactory<unknown>
  enableCodex?: boolean
  enableClaudeCode?: boolean
  enableClaudeProviderCodexContract?: boolean
  enableCodexProviderClaudeContract?: boolean
  enableLocalProviderCodexContract?: boolean
  permissionHandler?: (runId: string, request: unknown) => Promise<unknown>
  inputHandler?: (runId: string, request: unknown) => Promise<unknown>
  hookStore?: HookStateStore
  hookRuntimeExecutor?: ManagedHookRuntimeExecutor
  flapstackNativeProbe?: (
    harness: string,
  ) => Promise<FlapstackNativeDelegationProbe> | FlapstackNativeDelegationProbe
}

export type RuntimeStructuredOutput = Readonly<{
  value: unknown
  activityReference: Readonly<{ runId: string; eventId: string; sequence: number }>
}>

const services = new Map<string, MainRuntimeLaunchService>()
type RunCheckpointCheckout = {
  path: string
  git: CheckpointGitPaths
  release(): void
  providerCleanup: Promise<void>
  providerStopped(): void
  finalization?: Promise<void>
}

export function hasActiveMainRuntimeRuns(): boolean {
  return [...services.values()].some((service) => service.activeRunIds().length > 0)
}
export async function cancelMainRuntimeRunsForShutdown() {
  for (const service of services.values()) service.registry.closeIdleSessions()
  await Promise.all(
    [...services.values()].flatMap((service) =>
      service.activeRunIds().map((id) => service.cancel(id, "app-quit")),
    ),
  )
}
const TRANSLATED_RUNTIME_RELEASE_REASON =
  "Translated Runtime pack credentialed provider and package evidence is open."

export class MainRuntimeLaunchService {
  readonly registry: AgentRuntimeRegistry<unknown>
  readonly coordinator: RuntimeLaunchCoordinator<unknown>
  private readonly caller = createAppRouter(() => null).createCaller({ getWindow: () => null })
  private readonly runs = new Map<string, QueuedAgentRun>()
  private readonly productRegistrations = new Map<string, McpStdioRegistration>()
  private readonly streams = new Map<string, unknown>()
  private readonly states = new Map<string, "running" | "completed" | "uncertain">()
  private readonly prelaunchCancellations = new Set<string>()
  private readonly persistedCancellations = new Map<string, Promise<boolean>>()
  private readonly persistedOperations = new Map<string, Promise<void>>()
  private readonly checkpointCheckouts = new Map<string, RunCheckpointCheckout>()
  private readonly databasePath: string
  private readonly usesBuiltInCodexAdapter: boolean
  private readonly hookStore: HookStateStore
  private readonly hookRuntimeExecutor: ManagedHookRuntimeExecutor
  private permissionHandler?: MainRunLauncherOptions["permissionHandler"]
  private inputHandler?: MainRunLauncherOptions["inputHandler"]

  constructor(options: MainRunLauncherOptions) {
    this.databasePath = options.databasePath ?? getDatabasePath()
    this.usesBuiltInCodexAdapter = !options.registry && !options.codexFactory
    this.hookStore = options.hookStore ?? new FileHookStateStore()
    this.hookRuntimeExecutor = options.hookRuntimeExecutor ?? new NodeManagedHookRuntimeExecutor()
    this.permissionHandler =
      options.permissionHandler ??
      ((runId, request) => this.requestDefaultPermission(runId, request))
    this.inputHandler =
      options.inputHandler ?? ((runId, request) => this.requestDefaultInput(runId, request))
    const nativeFactory = createFlapstackNativeAdapterFactory({
      resolveDelegation: (harness) =>
        createLegacyDelegation(
          harness,
          this.caller,
          this.runs,
          this.streams,
          this.states,
          options.flapstackNativeProbe ?? probeLegacyProviderPath,
        ),
      appendActivity: (runId, events) => this.appendActivity(runId, events),
      onProjectionError: (context, diagnostic) =>
        this.reportDiagnostic(context.runId, diagnostic.code, diagnostic.message),
    }) as HarnessAdapterFactory<unknown>
    const codexFactory =
      options.codexFactory ??
      (createCodexRuntimeAdapterFactory({
        appendActivity: (runId, events) => this.appendActivity(runId, events),
        resolveTurnInput: (context, prompt) => {
          const images = this.runs.get(context.runId)?.images ?? []
          return [
            { type: "text", text: prompt, text_elements: [] },
            ...images.map((image) => ({
              type: "image",
              url: `data:${image.mediaType};base64,${image.base64Data}`,
            })),
          ]
        },
        resolveThreadParams: async (context, operation) => {
          const authority = await this.resolveExtensionAuthority(context, "codex")
          const run = this.runs.get(context.runId)
          const enhanced = usesFlapstackRuntimeEnhancements(context.launch.requestedPreference)
          const config = isHiddenPreviewVerification()
            ? {}
            : applyCodexExtensionPolicyConfig(
                enhanced ? buildManagedCodexHookConfig(authority.hooks) : {},
                authority.policy,
              )
          const product = this.productRegistrations.get(context.runId)
          return {
            cwd: authority.cwd,
            ...(enhanced && operation === "start" && context.instructions
              ? { developerInstructions: context.instructions }
              : {}),
            ...codexPermissionOptions(context.launch.permission.mode),
            config: {
              ...config,
              ...(run?.codexSummaryStyle ? { model_reasoning_summary: run.codexSummaryStyle } : {}),
              ...(product
                ? {
                    mcp_servers: {
                      ...(isPlainRecord(config.mcp_servers) ? config.mcp_servers : {}),
                      [FLAPSTACK_MCP_SERVER_NAME]: { ...product, enabled: true },
                    },
                  }
                : {}),
              ...(run?.interactiveChat && run.harness === "codex" && this.inputHandler
                ? {
                    features: {
                      ...(isPlainRecord(config.features) ? config.features : {}),
                      default_mode_request_user_input: true,
                    },
                  }
                : {}),
              ...(context.launch.permission.mode === "auto-edit-project-only"
                ? {
                    sandbox_workspace_write: {
                      writable_roots: [],
                      exclude_slash_tmp: true,
                      exclude_tmpdir_env_var: true,
                    },
                  }
                : {}),
            },
          }
        },
        resolveThreadName: (context, threadId, existingName) => {
          const db = this.open()
          try {
            return resolveCodexThreadName(db, context, threadId, existingName)
          } finally {
            db.close()
          }
        },
        resolveThreadVisibility: (context) =>
          this.runs.get(context.runId)?.codexThreadVisibility ?? "hidden",
        resolveNamedHome: async (snapshot) => {
          const { app } = await import("electron")
          const db = this.open()
          try {
            return new NamedCodexAccounts(db, app.getPath("userData")).resolve(snapshot)
          } finally {
            db.close()
          }
        },
        verifyNamedIdentity: async (snapshot, response) => {
          const { app } = await import("electron")
          const db = this.open()
          try {
            new NamedCodexAccounts(db, app.getPath("userData")).verifyIdentity(snapshot, response)
          } finally {
            db.close()
          }
        },
        verifyThreadAccount: (context, threadId) => {
          const expected = context.providerAccount
          const db = this.open()
          try {
            const row = db
              .prepare(
                `
              SELECT r.provider_account_id AS accountId, r.provider_credential_revision AS revision
              FROM agent_runs r
              JOIN agent_activity_events a ON a.run_id = r.id
              WHERE r.id <> ? AND r.chat_id = ? AND r.sub_chat_id = ? AND a.provider_thread_id = ?
              ORDER BY a.storage_id DESC LIMIT 1
            `,
              )
              .get(context.runId, context.chatId, context.subChatId, threadId) as
              { accountId: string | null; revision: string | null } | undefined
            const savedNamed = isNamedCodexAccount(row?.accountId ?? "")
            const expectedNamed = isNamedCodexAccount(expected?.accountId ?? "")
            if (
              (savedNamed || expectedNamed) &&
              (row?.accountId !== expected?.accountId ||
                row?.revision !== expected?.credentialRevision)
            ) {
              throw new Error(
                "This Codex thread belongs to a different account. Start a new chat after switching accounts.",
              )
            }
          } finally {
            db.close()
          }
        },
        resolvePersistedSession: (context) => this.loadPersistedSession(context.runId),
        cancelledFirstThreadContext: (context, threadId) =>
          this.cancelledFirstCodexThreadContext(context.runId, threadId),
        resolvePersistedTurn: (context) => this.loadPersistedTurn(context.runId),
        requestPermission: (context, request) =>
          this.requestPermissionFromProvider(context.runId, request),
        requestInput: (context, request) => this.requestInputFromProvider(context.runId, request),
        onDiagnostic: (context, message) => {
          if (context) this.reportDiagnostic(context.runId, "codex-runtime", message)
        },
      }) as HarnessAdapterFactory<unknown>)
    const claudeCodeFactory =
      options.claudeCodeFactory ?? (() => createClaudeCodeRuntimeAdapter(this.claudeDependencies()))
    this.registry =
      options.registry ??
      createAgentRuntimeRegistry([
        {
          runtime: "codex",
          harness: "codex",
          factory: codexFactory,
          cacheProbeResult: !!options.codexFactory,
          enabled: options.enableCodex ?? RUNTIME_RELEASE_POLICY.codex.enabledForNewLaunches,
          disabledReason: RUNTIME_RELEASE_POLICY.codex.reason,
        },
        {
          runtime: "claude-code",
          harness: "claude-code",
          factory: claudeCodeFactory,
          enabled:
            options.enableClaudeCode ?? RUNTIME_RELEASE_POLICY["claude-code"].enabledForNewLaunches,
          disabledReason: RUNTIME_RELEASE_POLICY["claude-code"].reason,
        },
        {
          runtime: "codex",
          harness: "claude-code",
          factory: createTranslatedRuntimeAdapterPackFactory(
            CLAUDE_PROVIDER_TO_CODEX_CONTRACT,
            claudeCodeFactory,
          ),
          composition: translatedRuntimeCompositionIdentity(CLAUDE_PROVIDER_TO_CODEX_CONTRACT),
          enabled: options.enableClaudeProviderCodexContract ?? false,
          disabledReason: TRANSLATED_RUNTIME_RELEASE_REASON,
        },
        {
          runtime: "claude-code",
          harness: "codex",
          factory: createTranslatedRuntimeAdapterPackFactory(
            CODEX_PROVIDER_TO_CLAUDE_CONTRACT,
            codexFactory,
          ),
          composition: translatedRuntimeCompositionIdentity(CODEX_PROVIDER_TO_CLAUDE_CONTRACT),
          enabled: options.enableCodexProviderClaudeContract ?? false,
          disabledReason: TRANSLATED_RUNTIME_RELEASE_REASON,
        },
        {
          runtime: "codex",
          harness: "local",
          factory: createTranslatedRuntimeAdapterPackFactory(
            LOCAL_PROVIDER_TO_CODEX_CONTRACT,
            nativeFactory,
          ),
          composition: translatedRuntimeCompositionIdentity(LOCAL_PROVIDER_TO_CODEX_CONTRACT),
          enabled: options.enableLocalProviderCodexContract ?? false,
          disabledReason: TRANSLATED_RUNTIME_RELEASE_REASON,
        },
        {
          runtime: "flapstack-native",
          harness: "antigravity",
          factory: () =>
            createAntigravityAdapter({
              registration: (runId) => this.productRegistrations.get(runId),
              cwd: (context) => {
                const db = this.open()
                try {
                  return assertRegisteredFilesystemRoot(
                    this.resolveRunCwd(context.runId),
                    drizzle(db, { schema }),
                  ).canonicalPath
                } finally {
                  db.close()
                }
              },
              images: (runId) => this.runs.get(runId)?.images ?? [],
              append: (runId, events) => this.appendActivity(runId, events),
              permission: (runId, request) => this.requestPermissionFromProvider(runId, request),
              ask: (request, signal) =>
                agentInputLifecycle.create(request, { signal, timeoutMs: AGENT_INPUT_TIMEOUT_MS }),
            }),
        },
        { runtime: "flapstack-native", factory: nativeFactory },
      ])
    this.coordinator = new RuntimeLaunchCoordinator(this.registry, {
      persistIntent: (request) => this.persistIntent(request.runId, request.launch),
      persistSession: (request, session) => this.persistSession(request.runId, session),
      persistTurn: (request, session, turn) =>
        this.persistTurn(request.runId, session, turn, request.persistedSession?.providerThreadId),
      onLifecycle: (request, lifecycle, detail) =>
        this.persistLifecycle(request.runId, lifecycle, detail),
      onActivityReference: (request) => this.referenceActivity(request.runId),
    })
  }

  readonly launch: AgentRunLauncher = async (run) => {
    if (this.runs.has(run.runId) || this.coordinator.runState(run.runId)) {
      throw new Error(`Runtime run ${run.runId} is already active.`)
    }
    this.runs.set(run.runId, run)
    let releaseProductSession: (() => void) | undefined
    let workspace: Promise<void> | undefined
    try {
      if (run.harness === "antigravity" && !run.interactiveChat) {
        throw new Error(
          "Open an interactive Gemini chat. Flapstack uses Antigravity ACP with native sign-in for interactive development.",
        )
      }
      assertFrozenProfileToolPolicySupported(run)
      await Promise.resolve()
      if (this.prelaunchCancellations.has(run.runId))
        throw new RuntimeLaunchCancelledError(run.runId)
      if (!run.worktreePath && !run.projectPath) {
        await this.attachGlobalRunDirectory(run)
      }
      if (
        isNamedCodexAccount(run.providerAccount?.accountId ?? "") &&
        run.runtimeLaunch?.resolvedRuntime !== "codex"
      ) {
        throw new Error(
          "Named Codex accounts require Codex App Server. Choose Default to use this runtime.",
        )
      }
      const resolvedLaunch = run.runtimeLaunch ?? legacyLaunch(run)
      const goalAction = parseCodexGoalAction(run.prompt)
      if (
        goalAction &&
        (!run.interactiveChat ||
          run.harness !== "codex" ||
          resolvedLaunch.resolvedRuntime !== "codex" ||
          run.images?.length ||
          run.outputSchema)
      ) {
        throw new Error("Goal controls require a plain command in an interactive Codex task chat.")
      }
      if (resolvedLaunch.resolvedRuntime !== "flapstack-native" || run.harness === "antigravity") {
        workspace = this.serializePersistedOperation(run.runId, () =>
          this.captureBeforeCheckpoint(run.runId),
        )
        void workspace.catch(() => {})
      }
      // Invariant: Queued goal commands must own the workspace before task links are checked.
      if (goalAction) await workspace
      const persistedSession = await this.loadPersistedSession(run.runId)
      if (goalAction && !persistedSession?.providerThreadId) {
        throw new Error("Goal controls require an existing Codex thread in this task chat.")
      }
      const codexResume =
        this.usesBuiltInCodexAdapter &&
        resolvedLaunch.resolvedRuntime === "codex" &&
        Boolean(persistedSession)
      const workspaceInstructions = await this.resolveDirectRuntimeInstructions(run, !codexResume)
      const instructions =
        [
          resolvedLaunch.resolvedRuntime !== "flapstack-native" && run.profileInstructions,
          workspaceInstructions,
        ]
          .filter(Boolean)
          .join("\n\n") || null
      if (this.prelaunchCancellations.has(run.runId)) {
        throw new RuntimeLaunchCancelledError(run.runId)
      }
      let recordTaskContext = ""
      let goalControl: RuntimeGoalControl | undefined
      if (
        resolvedLaunch.resolvedRuntime === "codex" ||
        resolvedLaunch.resolvedRuntime === "claude-code" ||
        run.harness === "antigravity"
      ) {
        const sqlite = this.open()
        try {
          const taskLocation = {
            chatId: run.chatId,
            cwd: run.worktreePath || run.projectPath || "",
          }
          const recordTask = await readRecordTaskRunContext(
            drizzle(sqlite, { schema }),
            taskLocation,
          )
          recordTaskContext = recordTask?.prompt ?? ""
          if (goalAction) {
            if (!recordTask) throw new Error("This chat is not linked to a Project Records task.")
            const threadId = persistedSession?.providerThreadId
            if (!ownsCodexGoalThread(sqlite, run, threadId))
              throw new Error("This task chat does not exclusively own that Codex thread.")
            const pausedGoal =
              goalAction === "resume"
                ? (sqlite
                    .prepare(
                      `SELECT json_extract(a.payload_json, '$.metadata.goalIdentity') AS identity
               FROM agent_activity_events a JOIN agent_runs r ON r.id = a.run_id
               WHERE a.chat_id=? AND a.sub_chat_id=? AND a.provider_thread_id=?
                 AND a.provider='flapstack' AND a.kind='opaque-metadata' AND r.status='success'
                 AND json_valid(a.payload_json)
                 AND json_extract(a.payload_json, '$.eventType')='codex.goal-paused'
                 AND json_extract(a.payload_json, '$.metadata.taskIdentity')=?
               ORDER BY a.storage_id DESC LIMIT 1`,
                    )
                    .get(run.chatId, run.subChatId, threadId, recordTask.taskIdentity) as
                    { identity: string } | undefined)
                : undefined
            if (goalAction === "resume" && !pausedGoal?.identity) {
              throw new Error("Pause this goal in the same linked chat before resuming it.")
            }
            goalControl = {
              action: goalAction,
              taskIdentity: recordTask.taskIdentity,
              pausedGoalIdentity: pausedGoal?.identity ?? null,
              assertCurrent: () => {
                const current = this.open()
                try {
                  const linked = readLocalRecordTaskRunLink(
                    drizzle(current, { schema }),
                    taskLocation,
                  )
                  if (
                    linked?.taskIdentity !== recordTask.taskIdentity ||
                    !ownsCodexGoalThread(current, run, threadId)
                  ) {
                    throw new Error(
                      "The linked task or Codex thread changed before the goal command.",
                    )
                  }
                } finally {
                  current.close()
                }
              },
            }
          }
          const enabled = sqlite
            .prepare(
              "SELECT 1 FROM chats WHERE id = ? AND mcp_exposure_enabled = 1 AND archived_at IS NULL",
            )
            .get(run.chatId)
          if (enabled) {
            this.productRegistrations.set(
              run.runId,
              buildMcpStdioRegistration(
                {
                  chatId: run.chatId,
                  runId: run.runId,
                  permissionMode: resolvedLaunch.permission.mode,
                },
                {
                  executablePath: process.execPath,
                  mainDirectory: __dirname,
                  databasePath: this.databasePath,
                },
              ),
            )
            releaseProductSession = registerActiveProductMcpSession({
              chatId: run.chatId,
              runId: run.runId,
              revoke: () => {
                void this.cancel(run.runId, "product MCP disabled").catch(() => {})
              },
            })
          }
        } finally {
          sqlite.close()
        }
      }
      const handoff = persistedSession ? null : this.loadProviderHandoff(run)
      let prompt = resolveRuntimeTurnPrompt(
        {
          ...run,
          prompt: handoff
            ? handoff + "\n" + run.prompt
            : !persistedSession &&
                run.harness !== "local" &&
                (resolvedLaunch.resolvedRuntime !== "flapstack-native" ||
                  run.harness === "antigravity")
              ? prependPreSessionChatContext(
                  run.prompt,
                  this.loadPreSessionUserMessages(run.runId, Boolean(recordTaskContext)),
                )
              : run.prompt,
        },
        resolvedLaunch,
      )
      if (
        (resolvedLaunch.resolvedRuntime !== "flapstack-native" || run.harness === "antigravity") &&
        prompt.includes("@[pasted:")
      ) {
        const { app } = await import("electron")
        prompt = await linkPastedText(prompt, app.getPath("userData"), [run.chatId, run.subChatId])
      }
      if (this.prelaunchCancellations.has(run.runId)) {
        throw new RuntimeLaunchCancelledError(run.runId)
      }
      await this.coordinator.launch(
        {
          runId: run.runId,
          chatId: run.chatId,
          subChatId: run.subChatId,
          launch: resolvedLaunch,
          providerAccount: run.providerAccount,
          prompt: recordTaskContext ? `${recordTaskContext}\n\n${prompt}` : prompt,
          instructions,
          outputSchema: run.outputSchema,
          goalControl,
          persistedSession,
        },
        workspace,
      )
    } catch (error) {
      const cancelled =
        error instanceof RuntimeLaunchCancelledError ||
        loadAgentRunReconciliationState(this.databasePath, run.runId) === "cancelled"
      if (!cancelled) {
        const message = sanitizeRuntimeText(
          error instanceof Error ? error.message : String(error),
          { maxLength: 2_048, mode: "diagnostic" },
        )
        await this.persistLifecycle(run.runId, "failed", message)
        throw new Error(message)
      }
      throw error instanceof RuntimeLaunchCancelledError
        ? error
        : new RuntimeLaunchCancelledError(run.runId)
    } finally {
      releaseProductSession?.()
      this.productRegistrations.delete(run.runId)
      await workspace?.catch(() => {})
      const checkout = this.checkpointCheckouts.get(run.runId)
      checkout?.providerStopped()
      if (checkout?.finalization) {
        void checkout.finalization
          .finally(checkout.release)
          .catch((error) => console.warn("[checkpoints] Could not release checkout", error))
      } else checkout?.release()
      this.checkpointCheckouts.delete(run.runId)
      this.prelaunchCancellations.delete(run.runId)
      this.runs.delete(run.runId)
      this.streams.delete(run.runId)
    }
  }

  activeRunIds() {
    return [...new Set([...this.runs.keys(), ...this.coordinator.activeRunIds()])]
  }

  async cancel(runId: string, reason: string): Promise<boolean> {
    if (this.coordinator.runState(runId)) {
      return await this.coordinator.cancel(runId, reason)
    }
    if (this.runs.has(runId) && loadRunningAgentRun(this.databasePath, runId)) {
      this.prelaunchCancellations.add(runId)
      return await this.serializePersistedOperation(runId, async () => {
        if (this.coordinator.runState(runId)) {
          return await this.coordinator.cancel(runId, reason)
        }
        await this.persistLifecycle(runId, "cancelled", reason)
        return loadAgentRunReconciliationState(this.databasePath, runId) === "cancelled"
      })
    }
    const inFlight = this.persistedCancellations.get(runId)
    if (inFlight) return await inFlight
    const cancellation = this.serializePersistedOperation(runId, () =>
      this.cancelPersisted(runId, reason),
    )
    this.persistedCancellations.set(runId, cancellation)
    try {
      return await cancellation
    } finally {
      this.persistedCancellations.delete(runId)
    }
  }

  async probe(
    runtime: ResolvedAgentRuntime,
    harness: string,
    account?: RuntimeAdapterContext["providerAccount"],
  ): Promise<RuntimeAdapterProbe> {
    if (!account || !isNamedCodexAccount(account.accountId))
      return await this.registry.probe(runtime, harness)
    if (runtime !== "codex" || harness !== "codex") {
      throw new Error(
        "Named Codex accounts require Codex App Server. Choose Default to use this runtime.",
      )
    }
    const adapter = this.registry.forNewLaunch(runtime, harness)
    const probeId = randomUUID()
    const release = adapter.prepareConnection?.(probeId, account)
    try {
      if (!release || !adapter.probePreparedConnection)
        throw new Error("This Codex adapter cannot use named accounts.")
      return await adapter.probePreparedConnection(harness, probeId)
    } finally {
      await release?.()
    }
  }

  async pause(runId: string): Promise<boolean> {
    return await this.coordinator.pause(runId)
  }

  async resume(runId: string): Promise<boolean> {
    return await this.coordinator.resume(runId)
  }

  async readStructuredOutput(runId: string): Promise<RuntimeStructuredOutput | null> {
    if (!runId.trim()) throw new Error("Runtime structured output requires a run ID.")
    const db = this.open()
    try {
      return db.transaction(() => readStructuredOutput(db, runId)).deferred()
    } finally {
      db.close()
    }
  }

  async reconcileRun(runId: string): Promise<AgentRunReconciliationState> {
    const active = this.activeReconciliationState(runId)
    if (active) return active
    const durableState = loadAgentRunReconciliationState(this.databasePath, runId)
    if (durableState !== "running") return durableState
    const run = loadRunningAgentRun(this.databasePath, runId)
    if (!run) return "uncertain"
    return await this.reconcile(run)
  }

  async reconcile(run: QueuedAgentRun): Promise<AgentRunReconciliationState> {
    const active = this.activeReconciliationState(run.runId)
    if (active) return active
    return await this.serializePersistedOperation(run.runId, async () => {
      const currentActive = this.activeReconciliationState(run.runId)
      if (currentActive) return currentActive
      const durableState = loadAgentRunReconciliationState(this.databasePath, run.runId)
      if (durableState !== "running") return durableState
      const durableRun = loadRunningAgentRun(this.databasePath, run.runId)
      if (!durableRun) return "uncertain"
      let goalRecovery: RuntimeAdapterContext["goalRecovery"]
      try {
        goalRecovery = await this.loadGoalRecovery(durableRun)
      } catch (error) {
        const detail = sanitizeRuntimeText(error instanceof Error ? error.message : String(error), {
          maxLength: 500,
          mode: "diagnostic",
        })
        await this.persistLifecycle(run.runId, "uncertain", detail)
        return "uncertain"
      }
      const persistedSession = await this.loadPersistedSession(run.runId, false)
      if (!persistedSession?.providerSessionId && !persistedSession?.providerThreadId) {
        await this.persistLifecycle(run.runId, "uncertain", "Provider identity is missing.")
        return loadAgentRunReconciliationState(this.databasePath, run.runId)
      }
      const state = await this.coordinator.reconcile({
        runId: durableRun.runId,
        chatId: durableRun.chatId,
        subChatId: durableRun.subChatId,
        launch: durableRun.runtimeLaunch ?? legacyLaunch(durableRun),
        providerAccount: durableRun.providerAccount,
        prompt: durableRun.prompt,
        persistedSession,
        goalRecovery,
      })
      const racedActive = this.activeReconciliationState(run.runId)
      if (racedActive) return racedActive
      const stateBeforeProjection = loadAgentRunReconciliationState(this.databasePath, run.runId)
      if (stateBeforeProjection !== "running") return stateBeforeProjection
      await this.persistLifecycle(run.runId, state === "completed" ? "completed" : state)
      return loadAgentRunReconciliationState(this.databasePath, run.runId)
    })
  }

  private async loadGoalRecovery(
    run: QueuedAgentRun,
  ): Promise<RuntimeAdapterContext["goalRecovery"]> {
    if (run.harness !== "codex" || run.runtimeLaunch?.resolvedRuntime !== "codex") return
    const sqlite = this.open()
    try {
      const receipt = sqlite
        .prepare(
          `SELECT provider_thread_id AS threadId, provider_turn_id AS turnId,
                json_extract(payload_json, '$.metadata.goalIdentity') AS goalIdentity,
                json_extract(payload_json, '$.metadata.taskIdentity') AS taskIdentity
         FROM agent_activity_events WHERE run_id=? AND chat_id=? AND sub_chat_id=?
           AND runtime='codex' AND provider='flapstack' AND kind='opaque-metadata' AND phase='snapshot'
           AND json_valid(payload_json) AND json_extract(payload_json, '$.eventType')='codex.goal-owned-turn'
         LIMIT 2`,
        )
        .all(run.runId, run.chatId, run.subChatId) as Array<{
        threadId: string | null
        turnId: string | null
        goalIdentity: unknown
        taskIdentity: unknown
      }>
      if (receipt.length === 0) return
      const { threadId, turnId, goalIdentity, taskIdentity } = receipt[0]
      if (
        receipt.length !== 1 ||
        !threadId ||
        !turnId ||
        typeof goalIdentity !== "string" ||
        !/^[a-f0-9]{64}$/.test(goalIdentity) ||
        !ownsCodexGoalThread(sqlite, run, threadId)
      ) {
        throw new Error("The interrupted goal has no unique, owned Codex turn receipt.")
      }
      const task = await readRecordTaskRunContext(drizzle(sqlite, { schema }), {
        chatId: run.chatId,
        cwd: run.worktreePath || run.projectPath || "",
      })
      if (
        !task ||
        task.taskIdentity !== taskIdentity ||
        !ownsCodexGoalThread(sqlite, run, threadId)
      ) {
        throw new Error("The interrupted Codex goal no longer belongs to its linked task chat.")
      }
      return { threadId, turnId, goalIdentity }
    } finally {
      sqlite.close()
    }
  }

  async steer(runId: string, subChatId: string, text: string): Promise<void> {
    await this.coordinator.steer(runId, subChatId, text)
    await this.appendActivity(runId, [
      {
        provider: "flapstack",
        kind: "status",
        phase: "completed",
        displayClass: "status",
        privacyClass: "public",
        payload: { code: "user-steer", message: text },
      },
    ])
  }

  async requestPermission(runId: string, request: unknown): Promise<unknown> {
    return await this.coordinator.requestPermission(runId, request)
  }

  async requestInput(runId: string, request: unknown): Promise<unknown> {
    return await this.coordinator.requestInput(runId, request)
  }

  setInteractionHandlers(handlers: {
    permission?: MainRunLauncherOptions["permissionHandler"]
    input?: MainRunLauncherOptions["inputHandler"]
  }): void {
    this.permissionHandler = handlers.permission
    this.inputHandler =
      handlers.input ?? ((runId, request) => this.requestDefaultInput(runId, request))
  }

  diagnostics() {
    return {
      databasePath: this.databasePath,
      activeRunIds: this.coordinator.activeRunIds(),
      registry: this.registry.diagnostics(),
    }
  }

  private async requestPermissionFromProvider(runId: string, request: unknown): Promise<unknown> {
    if (!this.permissionHandler) throw new Error("Runtime permission bridge is unavailable.")
    return await this.permissionHandler(runId, request)
  }

  private async requestDefaultPermission(runId: string, request: unknown): Promise<unknown> {
    const run = this.runs.get(runId) ?? loadRunningAgentRun(this.databasePath, runId)
    if (!run) throw new Error(`Runtime permission request references unknown run ${runId}.`)
    const record = isPlainRecord(request) ? request : {}
    const provider = typeof record.provider === "string" ? record.provider : null
    const method = typeof record.method === "string" ? record.method : null
    const toolName =
      typeof record.toolName === "string"
        ? record.toolName
        : method === "item/fileChange/requestApproval"
          ? "File change"
          : method === "item/commandExecution/requestApproval"
            ? "Command execution"
            : method === "item/permissions/requestApproval"
              ? "additional Codex permissions"
              : "Runtime tool"
    const requestId =
      typeof record.requestId === "string" && record.requestId.trim()
        ? record.requestId
        : typeof record.id === "string" || typeof record.id === "number"
          ? String(record.id)
          : `${runId}:permission:${randomUUID()}`
    const createdAt = Date.now()
    const params = isPlainRecord(record.params) ? record.params : record
    const options: AgentInputOption[] = [{ id: "allow-once", label: "Allow once" }]
    const codexApproval =
      method === "item/commandExecution/requestApproval" ||
      method === "item/fileChange/requestApproval"
    if (
      codexApproval ||
      method === "item/permissions/requestApproval" ||
      method === "projectMcp/connect"
    ) {
      options.push({
        id: "allow-session",
        label: "Allow for this session",
        description:
          method === "projectMcp/connect"
            ? "Use this project configuration in this chat until Flapstack closes."
            : "Remember this approval in the current Codex session.",
      })
    }
    const amendment = params.proposedExecpolicyAmendment
    const canRemember =
      method === "item/commandExecution/requestApproval" &&
      Array.isArray(amendment) &&
      amendment.length > 0 &&
      amendment.every((value) => typeof value === "string")
    if (canRemember)
      options.push({
        id: "allow-always",
        label: "Always allow matching commands",
        description: `Save a Codex rule for: ${(amendment as string[]).join(" ").slice(0, 450)}`,
      })
    options.push({
      id: "deny",
      label: "Deny",
      description: "Do not run this action; let the agent continue.",
    })
    const inputRequest: AgentInputRequest = {
      kind: "permission",
      requestId,
      chatId: run.subChatId,
      runId,
      origin: {
        harness: run.harness,
        provider: provider ?? run.runtimeLaunch?.resolvedRuntime ?? run.harness,
        ...(run.model ? { model: run.model } : {}),
        toolName,
      },
      capability: { mode: "native", sameRun: true },
      questions: [
        {
          id: "permission",
          header: "Permission",
          question: permissionRequestQuestion(toolName, record),
          options,
          multiSelect: false,
          allowCustom: false,
        },
      ],
      status: "pending",
      createdAt,
      expiresAt: createdAt + AGENT_INPUT_TIMEOUT_MS,
    }
    const resolution = await agentInputLifecycle.create(inputRequest, {
      timeoutMs: AGENT_INPUT_TIMEOUT_MS,
    })
    const answer =
      resolution.status === "answered" ? resolution.response.answers.permission?.[0] : undefined
    const allowed =
      answer === "Allow once" ||
      answer === "Allow for this session" ||
      (canRemember && answer === "Always allow matching commands")

    if (provider === "claude-code") {
      return allowed
        ? {
            behavior: "allow",
            updatedInput: isPlainRecord(record.toolInput) ? record.toolInput : {},
          }
        : {
            behavior: "deny",
            message:
              answer === "Deny"
                ? "User denied the tool request."
                : "Tool approval was not granted.",
          }
    }
    if (method === "item/permissions/requestApproval") {
      return {
        ...codexPermissionProfileApproval(record, allowed),
        scope: answer === "Allow for this session" ? "session" : "turn",
      }
    }
    if (canRemember && answer === "Always allow matching commands")
      return { decision: { acceptWithExecpolicyAmendment: { execpolicy_amendment: amendment } } }
    return {
      decision:
        answer === "Allow for this session" ? "acceptForSession" : allowed ? "accept" : "decline",
      ...(provider === "antigravity" && answer === "Deny" ? { userDeclined: true } : {}),
    }
  }

  private async requestDefaultInput(runId: string, request: unknown): Promise<unknown> {
    const run = this.runs.get(runId) ?? loadRunningAgentRun(this.databasePath, runId)
    const record = isPlainRecord(request) ? request : {}
    if (!run || record.method !== "item/tool/requestUserInput" || !isPlainRecord(record.params)) {
      throw new Error("This provider input request is not supported.")
    }
    const raw = Array.isArray(record.params.questions) ? record.params.questions : []
    if (raw.some((question) => isPlainRecord(question) && question.isSecret === true)) {
      throw new Error("Secret input is not supported by the question dialog.")
    }
    const questions = normalizeClaudeInputQuestions(raw).map((question, index) => ({
      ...question,
      id:
        isPlainRecord(raw[index]) && typeof raw[index].id === "string"
          ? (raw[index].id as string)
          : question.id,
    }))
    const resolution = await agentInputLifecycle.create(
      {
        kind: "question",
        requestId: `${runId}:input:${String(record.id)}`,
        chatId: run.subChatId,
        runId,
        origin: { harness: run.harness, provider: "codex", toolName: "request_user_input" },
        capability: { mode: "native", sameRun: true },
        questions,
        status: "pending",
        createdAt: Date.now(),
      },
      { timeoutMs: AGENT_INPUT_TIMEOUT_MS },
    )
    return {
      answers:
        resolution.status === "answered"
          ? Object.fromEntries(
              Object.entries(resolution.response.answers).map(([id, answers]) => [id, { answers }]),
            )
          : {},
    }
  }

  private async requestInputFromProvider(runId: string, request: unknown): Promise<unknown> {
    if (!this.inputHandler) throw new Error("Runtime input bridge is unavailable.")
    return await this.inputHandler(runId, request)
  }

  private async cancelPersisted(runId: string, reason: string): Promise<boolean> {
    if (this.coordinator.runState(runId)) {
      return await this.coordinator.cancel(runId, reason)
    }
    const prelaunchCancellation = await this.cancelPrelaunchIfOwned(runId, reason)
    if (prelaunchCancellation !== null) return prelaunchCancellation
    if (this.persistPendingCancellation(runId, reason)) return true
    if (this.coordinator.runState(runId)) {
      return await this.coordinator.cancel(runId, reason)
    }
    const racedPrelaunchCancellation = await this.cancelPrelaunchIfOwned(runId, reason)
    if (racedPrelaunchCancellation !== null) return racedPrelaunchCancellation

    const run = loadRunningAgentRun(this.databasePath, runId)
    if (!run) return false
    const persistedSession = await this.loadPersistedSession(runId, false)
    if (!persistedSession?.providerSessionId && !persistedSession?.providerThreadId) {
      this.prelaunchCancellations.add(runId)
      if (this.coordinator.runState(runId)) {
        return await this.coordinator.cancel(runId, reason)
      }
      const latePrelaunchCancellation = await this.cancelPrelaunchIfOwned(runId, reason)
      if (latePrelaunchCancellation !== null) return latePrelaunchCancellation
      try {
        await this.persistLifecycle(
          runId,
          "uncertain",
          "Persisted Runtime cancellation has no provider identity.",
        )
      } finally {
        this.prelaunchCancellations.delete(runId)
      }
      return false
    }
    if (this.coordinator.runState(runId)) {
      return await this.coordinator.cancel(runId, reason)
    }
    return await this.coordinator.cancelPersisted(
      {
        runId,
        chatId: run.chatId,
        subChatId: run.subChatId,
        launch: run.runtimeLaunch ?? legacyLaunch(run),
        providerAccount: run.providerAccount,
        prompt: run.prompt,
        persistedSession,
      },
      reason,
    )
  }

  private async cancelPrelaunchIfOwned(runId: string, reason: string): Promise<boolean | null> {
    if (!this.runs.has(runId)) return null
    if (!loadRunningAgentRun(this.databasePath, runId)) return false
    this.prelaunchCancellations.add(runId)
    if (this.coordinator.runState(runId)) {
      return await this.coordinator.cancel(runId, reason)
    }
    await this.persistLifecycle(runId, "cancelled", reason)
    return loadAgentRunReconciliationState(this.databasePath, runId) === "cancelled"
  }

  private persistPendingCancellation(runId: string, reason: string): boolean {
    const db = this.open()
    let activityInvalidation: AgentActivityInvalidation | undefined
    try {
      const cancelled = db
        .transaction(() => {
          const run = db.prepare("SELECT sub_chat_id FROM agent_runs WHERE id = ?").get(runId) as
            { sub_chat_id: string | null } | undefined
          if (!run) return false
          const now = nowEpochSeconds()
          const transition = db
            .prepare(
              `UPDATE agent_runs SET status = 'cancelled', completed_at = ?
               WHERE id = ? AND status = 'pending' AND completed_at IS NULL`,
            )
            .run(now, runId)
          if (transition.changes === 0) return false
          if (run.sub_chat_id) {
            db.prepare(
              `UPDATE sub_chats SET run_status = COALESCE((
                 SELECT status FROM agent_runs
                 WHERE sub_chat_id = ? AND id <> ? AND status IN ('pending','running')
                 ORDER BY CASE WHEN status = 'running' THEN 0 ELSE 1 END, started_at, id
                 LIMIT 1
               ), 'cancelled'), updated_at = ? WHERE id = ?`,
            ).run(run.sub_chat_id, runId, now, run.sub_chat_id)
          }
          activityInvalidation = this.appendActivityWithDatabase(db, runId, [
            lifecycleActivity("cancelled", "lifecycle:cancelled", undefined, undefined, reason),
          ])
          return true
        })
        .immediate()
      if (activityInvalidation) broadcastAgentActivityInvalidation(activityInvalidation)
      return cancelled
    } finally {
      db.close()
    }
  }

  private activeReconciliationState(runId: string): AgentRunReconciliationState | null {
    const state = this.coordinator.runState(runId)
    if (!state) return null
    if (state === "starting" || state === "running" || state === "paused") return "running"
    if (state === "completed") return "completed"
    if (state === "cancelled") return "cancelled"
    if (state === "failed") return "failed"
    return "uncertain"
  }

  private async serializePersistedOperation<T>(
    runId: string,
    operation: () => Promise<T>,
  ): Promise<T> {
    const previous = this.persistedOperations.get(runId) ?? Promise.resolve()
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const tail = previous.catch(() => undefined).then(() => gate)
    this.persistedOperations.set(runId, tail)
    await previous.catch(() => undefined)
    try {
      return await operation()
    } finally {
      release()
      if (this.persistedOperations.get(runId) === tail) this.persistedOperations.delete(runId)
    }
  }

  private claudeDependencies(): ClaudeRuntimeDependencies {
    return {
      streamingInput: true,
      query: (input) => claudeQuery(input),
      probe: () => probeClaudeRuntimeReadiness(),
      buildQueryOptions: async (context, _prompt, abortController) => {
        const authority = await this.resolveExtensionAuthority(context, "claude-code")
        const enhanced = usesFlapstackRuntimeEnhancements(context.launch.requestedPreference)
        const hiddenPreviewVerification = isHiddenPreviewVerification()
        const readOnly = context.launch.permission.mode === "read-only"
        const sdkOptions = hiddenPreviewVerification
          ? {}
          : getClaudeExtensionSdkOptions(authority.policy)
        const hooks =
          !hiddenPreviewVerification && !readOnly && enhanced
            ? buildManagedClaudeHookOptions(authority.hooks, (record, input, signal) =>
                this.hookRuntimeExecutor.execute(record, input, signal, authority.cwd),
              )
            : {}
        const loadedMcpServers =
          hiddenPreviewVerification || readOnly
            ? {}
            : Object.fromEntries(
                Object.entries(await loadClaudeMcpServers(authority.cwd)).map(([name, server]) => [
                  name,
                  hydrateMcpServerSecrets(server),
                ]),
              )
        const mcpServers = filterClaudeExtensionMcpServers(loadedMcpServers, authority.policy) ?? {}
        const product = this.productRegistrations.get(context.runId)
        if (product) {
          renameProductMcpRecordCollisions(mcpServers)
          mcpServers[FLAPSTACK_MCP_SERVER_NAME] = product
        }
        return {
          cwd: authority.cwd,
          env: childHarnessEnvironment(process.env),
          pathToClaudeCodeExecutable: await resolveBundledClaudePath(),
          includePartialMessages: true,
          settingSources: hiddenPreviewVerification ? [] : ["user", "project", "local"],
          canUseTool: async (
            toolName: string,
            toolInput: Record<string, unknown>,
            options: { toolUseID: string },
          ) => {
            const profileAuthority = this.runs.get(context.runId)?.profileRuntimeAuthority
            if (profileAuthority && !isFrozenAgentProfileToolAllowed(profileAuthority, toolName)) {
              return {
                behavior: "deny",
                message: `Tool ${toolName} is outside the frozen Agent Profile allowlist.`,
              }
            }
            if (toolName === "AskUserQuestion") {
              const questions = normalizeClaudeInputQuestions(toolInput.questions)
              if (questions.length === 0) {
                return { behavior: "deny", message: "Claude supplied no structured questions." }
              }
              const createdAt = Date.now()
              const resolution = await agentInputLifecycle.create(
                {
                  requestId: options.toolUseID,
                  chatId: context.subChatId ?? context.chatId,
                  runId: context.runId,
                  origin: {
                    harness: "claude-code",
                    provider: "anthropic",
                    ...(context.launch.model ? { model: context.launch.model } : {}),
                    toolName,
                  },
                  capability: { mode: "native", sameRun: true },
                  questions,
                  status: "pending",
                  createdAt,
                  expiresAt: createdAt + 15 * 60_000,
                },
                { timeoutMs: 15 * 60_000, signal: abortController.signal },
              )
              if (resolution.status !== "answered") {
                return { behavior: "deny", message: resolution.message }
              }
              return {
                behavior: "allow",
                updatedInput: {
                  questions: toolInput.questions,
                  answers: formatClaudeInputAnswers(questions, resolution.response.answers),
                },
              }
            }
            const mcp = resolveProviderMcpPermission({
              permissionMode: context.launch.permission.mode,
              correlationId: options.toolUseID,
              providerToolName: toolName,
              trustedProductServerName: product ? FLAPSTACK_MCP_SERVER_NAME : null,
              customPermissions: parseRuntimeCustomPermissions(
                this.runs.get(context.runId)?.customPermissions ?? null,
              ),
            })
            if (mcp?.source === "product" || mcp?.source === "unknown-product") {
              if (mcp.decision === "allow") return { behavior: "allow", updatedInput: toolInput }
              if (mcp.decision === "deny") return { behavior: "deny", message: mcp.reason }
            }
            const decision = await resolveClaudeRuntimeToolPermission({
              mode: context.launch.permission.mode,
              customPermissions: parseRuntimeCustomPermissions(
                this.runs.get(context.runId)?.customPermissions ?? null,
              ),
              cwd: authority.cwd,
              toolName,
              toolInput,
            })
            if (decision) return decision
            return await this.requestPermissionFromProvider(context.runId, {
              provider: "claude-code",
              requestId: options.toolUseID,
              toolName,
              toolInput,
              toolUseID: options.toolUseID,
            })
          },
          systemPrompt: {
            type: "preset" as const,
            preset: "claude_code" as const,
            ...(enhanced && context.instructions ? { append: context.instructions } : {}),
          },
          ...claudePermissionOptions(context.launch.permission.mode),
          ...(context.launch.model ? { model: context.launch.model } : {}),
          ...sdkOptions,
          ...(Object.keys(hooks).length > 0 ? { hooks, includeHookEvents: true } : {}),
          ...claudeReadOnlyToolOptions(context.launch.permission.mode),
          ...strictClaudeMcpSdkOptions(mcpServers),
        }
      },
      resolvePrompt: (context, prompt) =>
        buildClaudeRuntimePrompt(prompt, this.runs.get(context.runId)?.images ?? []),
      loadSession: async (context) => {
        const session = await this.loadPersistedSession(context.runId)
        return session?.providerSessionId ? { sessionId: session.providerSessionId } : null
      },
      persistSession: (context, sessionId) =>
        this.persistSession(context.runId, {
          providerSessionId: sessionId,
          providerThreadId: null,
        }),
      clearStaleSession: (context, sessionId) =>
        this.clearPersistedSession(context.runId, sessionId),
      persistMessageUuid: async (context, messageUuid) =>
        this.persistTurn(
          context.runId,
          (await this.loadPersistedSession(context.runId)) ?? {
            providerSessionId: null,
            providerThreadId: null,
          },
          { providerTurnId: messageUuid },
        ),
      appendActivity: (context, events) => this.appendActivity(context.runId, events),
      requestPermission: (context, request) =>
        this.requestPermissionFromProvider(context.runId, request),
      requestInput: (context, request) => this.requestInputFromProvider(context.runId, request),
      reconcile: async () => "uncertain",
    }
  }

  private persistIntent(runId: string, launch: ResolvedRuntimeLaunch): void {
    const db = this.open()
    let activityInvalidation: AgentActivityInvalidation | undefined
    try {
      db.transaction(() => {
        const row = db.prepare("SELECT * FROM agent_runs WHERE id = ?").get(runId) as
          Record<string, unknown> | undefined
        if (!row || row.status !== "running") {
          throw new Error("Runtime launch intent has no claimed durable running row.")
        }
        if (launch.preferenceSource !== "legacy") {
          const identity = JSON.stringify({
            schemaVersion: 1,
            runtime: launch.resolvedRuntime,
            harness: launch.harness,
            versions: launch.versions,
          })
          resolvedLaunchFromSnapshotRow({ ...row, runtime_launch_identity: identity })
          if (row.runtime_launch_identity != null && row.runtime_launch_identity !== identity) {
            throw new Error("Runtime launch identity changed after provider intent.")
          }
          if (row.runtime_launch_identity == null) {
            db.prepare(
              "UPDATE agent_runs SET runtime_launch_identity=? WHERE id=? AND runtime_launch_identity IS NULL",
            ).run(identity, runId)
          }
        }
        activityInvalidation = this.appendActivityWithDatabase(db, runId, [
          lifecycleActivity("intent-persisted", "intent-persisted"),
        ])
      }).immediate()
      if (activityInvalidation) broadcastAgentActivityInvalidation(activityInvalidation)
    } finally {
      db.close()
    }
  }

  private async persistSession(runId: string, session: RuntimeAdapterSession): Promise<void> {
    const db = this.open()
    let activityInvalidation: AgentActivityInvalidation | undefined
    try {
      db.transaction(() => {
        const run = this.requireRunRow(db, runId)
        const identity =
          run.resolved_runtime === "codex"
            ? session.providerThreadId
            : (session.providerSessionId ?? session.providerThreadId)
        if (
          (run.resolved_runtime !== "codex" || run.harness !== "codex") &&
          run.sub_chat_id &&
          identity
        ) {
          db.prepare("UPDATE sub_chats SET session_id = ?, updated_at = ? WHERE id = ?").run(
            identity,
            nowEpochSeconds(),
            run.sub_chat_id,
          )
        }
        activityInvalidation = this.appendActivityWithDatabase(db, runId, [
          lifecycleActivity("session-started", "session-started", session),
        ])
      }).immediate()
      if (activityInvalidation) broadcastAgentActivityInvalidation(activityInvalidation)
    } finally {
      db.close()
    }
  }

  private async persistTurn(
    runId: string,
    session: RuntimeAdapterSession,
    turn: RuntimeAdapterTurn,
    previousThreadId?: string | null,
  ): Promise<void> {
    const db = this.open()
    let activityInvalidation: AgentActivityInvalidation | undefined
    try {
      db.transaction(() => {
        const run = this.requireRunRow(db, runId)
        if (
          run.resolved_runtime === "codex" &&
          run.harness === "codex" &&
          run.sub_chat_id &&
          session.providerThreadId
        ) {
          db.prepare(
            "UPDATE sub_chats SET session_id = ?, updated_at = ? WHERE id = ? AND (session_id IS ? OR session_id = ?)",
          ).run(
            session.providerThreadId,
            nowEpochSeconds(),
            run.sub_chat_id,
            previousThreadId ?? null,
            session.providerThreadId,
          )
        }
        activityInvalidation = this.appendActivityWithDatabase(db, runId, [
          lifecycleActivity("turn-started", "turn-started", session, turn),
        ])
      }).immediate()
      if (activityInvalidation) broadcastAgentActivityInvalidation(activityInvalidation)
    } finally {
      db.close()
    }
  }

  private async persistLifecycle(
    runId: string,
    lifecycle: string,
    detail?: string | null,
  ): Promise<void> {
    const terminal = terminalStatus(lifecycle)
    const checkout = terminal && this.checkpointCheckouts.get(runId)
    let postimage: ReturnType<typeof observePostimage> | undefined
    if (checkout && !checkout.finalization && lifecycle !== "uncertain") {
      try {
        postimage = observePostimage(checkout.path, checkout.git)
      } catch (error) {
        console.warn("[runtime] Could not monitor final checkout state:", error)
      }
    }
    if (terminal) agentInputLifecycle.cancelByRun(runId, "This run has ended.")
    const db = this.open()
    let activityInvalidation: AgentActivityInvalidation | undefined
    let chatId: string | undefined
    let saveUndo = false
    try {
      db.transaction(() => {
        const run = this.requireRunRow(db, runId)
        chatId = run.chat_id
        const now = nowEpochSeconds()
        if (terminal) {
          const transition = db
            .prepare(
              `UPDATE agent_runs SET status = ?, completed_at = ?
               WHERE id = ? AND status IN ('pending','running') AND completed_at IS NULL`,
            )
            .run(terminal, now, runId)
          if (transition.changes === 0) return
          if (run.resolved_runtime !== "flapstack-native" || run.harness === "antigravity") {
            saveUndo =
              db
                .prepare(
                  `INSERT OR IGNORE INTO agent_run_timing_marks (run_id,phase,at_ms)
               SELECT id,'undo-requested',? FROM agent_runs
               WHERE id=? AND before_checkpoint_id IS NOT NULL AND after_checkpoint_id IS NULL`,
                )
                .run(Date.now(), runId).changes > 0
          }
          if (
            terminal === "success" &&
            (run.resolved_runtime !== "flapstack-native" || run.harness === "antigravity") &&
            (run.turn_overrides != null ||
              run.prompt_message_id?.startsWith("mcp-mobile-") ||
              run.prompt_message_id?.startsWith("mcp-worker-retry-") ||
              (run.prompt_message_id?.startsWith("mcp-diff-feedback-") &&
                db
                  .prepare("SELECT id FROM diff_feedback_batches WHERE id = ? AND run_id = ?")
                  .get(run.prompt_message_id.slice("mcp-diff-feedback-".length), runId)) ||
              db
                .prepare(
                  `SELECT e.id FROM automation_executions e
                   JOIN automation_occurrences o ON o.id = e.occurrence_id
                   JOIN agent_runs r ON r.id = e.run_id
                   JOIN sub_chats s ON s.id = r.sub_chat_id AND s.chat_id = r.chat_id
                   WHERE e.run_id = ? AND e.state = 'running'
                     AND json_valid(e.authority_snapshot)
                     AND json_type(e.authority_snapshot, '$.target') = 'object'
                     AND (json_extract(e.authority_snapshot, '$.target.chatId') IS NULL
                       OR json_extract(e.authority_snapshot, '$.target.chatId') = r.chat_id)
                     AND (r.prompt_message_id = 'automation-' || o.id || '-' || e.attempt
                       OR EXISTS (
                         SELECT 1 FROM orchestration_agents oa
                         WHERE oa.id = 'automation-' || o.id
                           AND oa.run_id = r.id AND oa.chat_id = r.chat_id))`,
                )
                .get(runId))
          ) {
            persistInteractiveRuntimeAssistantFallback(
              db,
              runId,
              loadInteractiveRuntimeAssistantParts(db, runId),
            )
          }
          if (terminal === "success" && run.sub_chat_id) {
            db.prepare(
              "UPDATE sub_chats SET needs_provider_handoff=0 WHERE id=? AND harness=? AND needs_provider_handoff=1",
            ).run(run.sub_chat_id, run.harness)
          }
          if (run.sub_chat_id) {
            db.prepare(
              `UPDATE sub_chats SET run_status = COALESCE((
                 SELECT status FROM agent_runs
                 WHERE sub_chat_id = ? AND id <> ? AND status IN ('pending','running')
                 ORDER BY CASE WHEN status = 'running' THEN 0 ELSE 1 END, started_at, id
                 LIMIT 1
               ), ?), updated_at = ? WHERE id = ?`,
            ).run(run.sub_chat_id, runId, terminal, now, run.sub_chat_id)
          }
        }
        const dedupKey = ["paused", "resumed"].includes(lifecycle) ? null : `lifecycle:${lifecycle}`
        activityInvalidation = this.appendActivityWithDatabase(db, runId, [
          lifecycleActivity(lifecycle, dedupKey, undefined, undefined, detail),
        ])
      }).immediate()
      if (activityInvalidation) broadcastAgentActivityInvalidation(activityInvalidation)
    } catch (error) {
      postimage?.close()
      throw error
    } finally {
      db.close()
    }
    if (saveUndo && chatId && checkout && postimage) {
      checkout.finalization = this.finishCheckpoint(runId, chatId, checkout, postimage)
      trackCheckpointFinalization(this.databasePath, runId, checkout.finalization)
    } else postimage?.close()
    if (chatId && terminalStatus(lifecycle)) {
      publishLocalProductInvalidation({
        version: 1,
        source: "product-mcp",
        domains: ["runs", "chats"],
        chatIds: [chatId],
        runIds: [runId],
      })
    }
  }

  private async captureBeforeCheckpoint(runId: string): Promise<void> {
    const sqlite = this.open()
    try {
      const run = sqlite
        .prepare("SELECT permission_mode,worktree_path,completed_at FROM agent_runs WHERE id=?")
        .get(runId) as {
        permission_mode: string
        worktree_path: string | null
        completed_at: number | null
      }
      if (run.completed_at != null || run.permission_mode === "read-only") return
      if (run.worktree_path && existsSync(run.worktree_path)) {
        const git = await checkpointGitPaths(run.worktree_path)
        const release = await acquireCheckpointCheckout(git?.root ?? run.worktree_path)
        let providerStopped!: () => void
        const providerCleanup = new Promise<void>((resolve) => {
          providerStopped = resolve
        })
        this.checkpointCheckouts.set(runId, {
          path: run.worktree_path,
          git,
          release,
          providerCleanup,
          providerStopped,
        })
      }
      await captureAgentRunBefore(
        drizzle(sqlite, { schema }),
        runId,
        this.checkpointCheckouts.get(runId)?.git?.index,
      )
    } finally {
      sqlite.close()
    }
  }

  private async finishCheckpoint(
    runId: string,
    chatId: string,
    checkout: RunCheckpointCheckout,
    guard: ReturnType<typeof observePostimage>,
  ) {
    let sqlite: Database.Database | undefined
    try {
      await nextEventLoop()
      sqlite = this.open()
      const db = drizzle(sqlite, { schema })
      await captureCheckpoint(runId, checkout.path, "after", db, checkout.git?.index)
      await captureRunManifest(runId, db, async (paths) => {
        await checkout.providerCleanup
        await guard.validate(paths)
      })
    } catch (error) {
      console.warn("[runtime] Could not establish this run's Undo:", error)
      await this.appendDiagnostic(
        runId,
        "undo-unavailable",
        "Flapstack could not verify this run's final file changes. Undo is unavailable.",
      )
    } finally {
      guard.close()
      sqlite?.close()
      publishLocalProductInvalidation({
        version: 1,
        source: "product-mcp",
        domains: ["runs", "chats"],
        chatIds: [chatId],
        runIds: [runId],
      })
    }
  }

  private reportDiagnostic(runId: string, code: string, message: string): void {
    this.appendDiagnostic(runId, code, message).catch(() => {
      console.warn("[main-run-launcher] Could not record a runtime diagnostic.")
    })
  }

  private async appendDiagnostic(runId: string, code: string, message: string): Promise<void> {
    await this.appendActivity(runId, [
      {
        provider: "runtime",
        kind: "warning",
        phase: "failed",
        displayClass: "status",
        privacyClass: "sensitive",
        payload: {
          message: sanitizeRuntimeText(message, { maxLength: 2_048, mode: "diagnostic" }),
          code,
        },
        dedupKey: `diagnostic:${code}:${message}`,
      },
    ])
  }

  private async appendActivity(
    runId: string,
    events: readonly AgentActivityAppend[],
  ): Promise<void> {
    const db = this.open()
    let activityInvalidation: AgentActivityInvalidation | undefined
    try {
      activityInvalidation = this.appendActivityWithDatabase(db, runId, events)
      if (activityInvalidation) broadcastAgentActivityInvalidation(activityInvalidation)
    } finally {
      db.close()
    }
  }

  private appendActivityWithDatabase(
    db: Database.Database,
    runId: string,
    events: readonly AgentActivityAppend[],
  ): AgentActivityInvalidation | undefined {
    let invalidation: AgentActivityInvalidation | undefined
    const agent = db
      .prepare("SELECT id FROM orchestration_agents WHERE run_id = ? LIMIT 1")
      .get(runId) as { id: string } | undefined
    createAgentActivityStore(db, {
      onInvalidated: (value) => {
        invalidation = value
      },
    }).appendBatch(
      runId,
      events.map((event) => ({
        ...event,
        orchestrationAgentId: event.orchestrationAgentId ?? agent?.id ?? null,
      })),
    )
    return invalidation
  }

  private referenceActivity(runId: string): void {
    const db = this.open()
    try {
      db.prepare("UPDATE orchestration_agents SET updated_at = ? WHERE run_id = ?").run(
        nowEpochSeconds(),
        runId,
      )
    } finally {
      db.close()
    }
  }

  private loadProviderHandoff(run: QueuedAgentRun): string | null {
    const db = this.open()
    try {
      const row = db
        .prepare(
          `SELECT s.messages, s.needs_provider_handoff, r.prompt_message_id
        FROM sub_chats s JOIN agent_runs r ON r.sub_chat_id=s.id
        WHERE r.id=? AND s.harness=r.harness`,
        )
        .get(run.runId) as
        | { messages: string; needs_provider_handoff: number; prompt_message_id: string | null }
        | undefined
      if (!row) return null
      const stored = parseStoredChatMessages(row.messages)
      const history = fullContinuationHistory(stored)
      if (history) return history + "\n# Current request\n"
      if (!row.needs_provider_handoff) return null
      const messages = stored.filter(
        (message) =>
          message.id !== row.prompt_message_id &&
          (message.role === "user" || message.role === "assistant"),
      )
      if (!messages.length) return null
      return buildVisibleContextManifest({
        sourceChatId: run.chatId,
        sourceRunId: null,
        compact: true,
        conversations: [
          { subChatId: run.subChatId, subChatName: null, messages: messages as HandoffMessage[] },
        ],
      }).contextText
    } finally {
      db.close()
    }
  }

  private loadPreSessionUserMessages(
    runId: string,
    replaceRecordSnapshot = false,
  ): BoundedPreSessionContext {
    const db = this.open()
    try {
      const row = db
        .prepare(
          `SELECT r.prompt_message_id, s.messages
           FROM agent_runs r
           JOIN sub_chats s ON s.id = r.sub_chat_id
           WHERE r.id = ?`,
        )
        .get(runId) as { prompt_message_id: string | null; messages: string } | undefined
      if (!row?.prompt_message_id) return { messages: [], omitted: false }
      const messages = parseStoredChatMessages(row.messages)
      const promptIndex = messages.findIndex((message) => message.id === row.prompt_message_id)
      if (promptIndex <= 0) return { messages: [], omitted: false }
      const earlierUserMessages = messages.slice(0, promptIndex).flatMap((message) => {
        if (message.role !== "user" || !Array.isArray(message.parts)) return []
        if (
          replaceRecordSnapshot &&
          typeof message.id === "string" &&
          message.id.startsWith("record-context-")
        )
          return []
        const text = message.parts
          .flatMap((part) =>
            part &&
            typeof part === "object" &&
            (part as { type?: unknown }).type === "text" &&
            typeof (part as { text?: unknown }).text === "string"
              ? [(part as { text: string }).text.trim()]
              : [],
          )
          .filter(Boolean)
          .join("\n\n")
        return text ? [text] : []
      })
      return boundPreSessionUserMessages(earlierUserMessages)
    } finally {
      db.close()
    }
  }

  private cancelledFirstCodexThreadContext(runId: string, threadId: string): string | null {
    const db = this.open()
    try {
      const row = db
        .prepare(
          `
        SELECT s.messages FROM agent_runs current
        JOIN sub_chats s ON s.id = current.sub_chat_id AND s.session_id = ?
        JOIN agent_runs first ON first.rowid = (
          SELECT MIN(rowid) FROM agent_runs WHERE sub_chat_id = s.id
        )
        JOIN agent_activity_events stop ON stop.run_id = first.id
          AND stop.dedup_key = 'runtime:runtime:lifecycle:cancelled'
        JOIN agent_activity_events session ON session.run_id = first.id
          AND session.dedup_key = 'runtime:runtime:session-started'
          AND session.provider_thread_id = s.session_id AND session.sequence > stop.sequence
        WHERE current.id = ? AND current.status = 'running' AND current.resolved_runtime = 'codex' AND current.harness = 'codex'
          AND first.status = 'cancelled' AND first.resolved_runtime = 'codex' AND first.harness = 'codex'
          AND NOT EXISTS (
            SELECT 1 FROM agent_activity_events a JOIN agent_runs r ON r.id = a.run_id
            WHERE r.sub_chat_id = s.id AND (
              a.provider_turn_id IS NOT NULL OR a.provider_item_id IS NOT NULL
              OR ((a.provider_thread_id IS NOT NULL OR a.provider_session_id IS NOT NULL)
                AND a.storage_id <> session.storage_id)
            )
          )
      `,
        )
        .get(threadId, runId) as { messages: string } | undefined
      if (!row) return null
      const messages = parseStoredChatMessages(row.messages)
      if (!messages.length || messages.some((message) => message?.role !== "user")) return null
      return prependPreSessionChatContext("", this.loadPreSessionUserMessages(runId))
    } finally {
      db.close()
    }
  }

  private async loadPersistedSession(
    runId: string,
    allowSubChatFallback = true,
  ): Promise<RuntimeAdapterSession | null> {
    const db = this.open()
    try {
      const row = db
        .prepare(
          `SELECT r.resolved_runtime, s.session_id, a.provider_session_id, a.provider_thread_id
           FROM agent_runs r
           LEFT JOIN sub_chats s ON s.id = r.sub_chat_id
           LEFT JOIN agent_activity_events a ON a.storage_id = (
             SELECT MAX(storage_id) FROM agent_activity_events
             WHERE run_id = r.id AND (provider_session_id IS NOT NULL OR provider_thread_id IS NOT NULL)
           )
           WHERE r.id = ?`,
        )
        .get(runId) as
        | {
            session_id: string | null
            resolved_runtime: string
            provider_session_id: string | null
            provider_thread_id: string | null
          }
        | undefined
      if (!row) return null
      const fallbackIdentity = allowSubChatFallback ? row.session_id : null
      const providerSessionId =
        row.provider_session_id ??
        (row.resolved_runtime === "codex" ? null : fallbackIdentity) ??
        null
      const providerThreadId =
        row.provider_thread_id ??
        (row.resolved_runtime === "codex" ? fallbackIdentity : null) ??
        null
      return providerSessionId || providerThreadId ? { providerSessionId, providerThreadId } : null
    } finally {
      db.close()
    }
  }

  private async loadPersistedTurn(runId: string): Promise<RuntimeAdapterTurn | null> {
    const db = this.open()
    try {
      const row = db
        .prepare(
          `SELECT provider_turn_id FROM agent_activity_events
           WHERE run_id = ? AND provider_turn_id IS NOT NULL
           ORDER BY storage_id DESC LIMIT 1`,
        )
        .get(runId) as { provider_turn_id: string | null } | undefined
      return row?.provider_turn_id ? { providerTurnId: row.provider_turn_id } : null
    } finally {
      db.close()
    }
  }

  private async clearPersistedSession(runId: string, sessionId: string): Promise<void> {
    const db = this.open()
    try {
      const run = this.requireRunRow(db, runId)
      if (run.sub_chat_id) {
        db.prepare("UPDATE sub_chats SET session_id = NULL WHERE id = ? AND session_id = ?").run(
          run.sub_chat_id,
          sessionId,
        )
      }
    } finally {
      db.close()
    }
  }

  private async attachGlobalRunDirectory(run: QueuedAgentRun): Promise<void> {
    const sqlite = this.open()
    try {
      const globalChat = sqlite
        .prepare(
          `SELECT c.id FROM chats c JOIN agent_runs r ON r.chat_id = c.id
           WHERE r.id = ? AND c.id = ? AND c.scope = 'global' AND c.project_id IS NULL`,
        )
        .get(run.runId, run.chatId)
      if (!globalChat) return
      const { app } = await import("electron")
      const directory = await ensureGlobalChatRuntimePath(app.getPath("userData"), run.chatId)
      const root = bindFilesystemRootIdentity(directory, drizzle(sqlite, { schema }))
      const stored = sqlite
        .prepare(
          "UPDATE agent_runs SET worktree_path = ? WHERE id = ? AND worktree_path IS NULL AND completed_at IS NULL",
        )
        .run(root.path, run.runId)
      if (!stored.changes)
        throw new Error("The run changed before its global chat folder was attached.")
      run.worktreePath = root.path
    } finally {
      sqlite.close()
    }
  }

  private resolveRunCwd(runId: string): string {
    const active = this.runs.get(runId)
    if (active) {
      const cwd = active.worktreePath ?? active.projectPath
      if (cwd) return cwd
    }
    const db = this.open()
    try {
      const row = db
        .prepare(
          `SELECT COALESCE(r.worktree_path, c.worktree_path, p.path) cwd
           FROM agent_runs r JOIN chats c ON c.id = r.chat_id
           LEFT JOIN projects p ON p.id = c.project_id WHERE r.id = ?`,
        )
        .get(runId) as { cwd: string | null } | undefined
      if (!row?.cwd) throw new Error("Runtime run has no durable working directory.")
      return row.cwd
    } finally {
      db.close()
    }
  }

  private async resolveExtensionAuthority(
    context: RuntimeAdapterContext,
    harness: "codex" | "claude-code",
  ): Promise<{ cwd: string; policy: ExtensionLaunchPolicy; hooks: HookRecord[] }> {
    const sqlite = this.open()
    try {
      const database = drizzle(sqlite, { schema })
      const requestedCwd = this.resolveRunCwd(context.runId)
      const resolveRoot = (path: string): string => {
        try {
          return assertRegisteredFilesystemRoot(path, database).canonicalPath
        } catch (error) {
          const alias = database
            .select({ path: schema.filesystemRootRegistrations.path })
            .from(schema.filesystemRootRegistrations)
            .all()
            .find((entry) => {
              try {
                return assertRegisteredFilesystemRoot(entry.path, database).canonicalPath === path
              } catch {
                return false
              }
            })
          if (!alias) throw error
          return assertRegisteredFilesystemRoot(alias.path, database).canonicalPath
        }
      }
      const cwd = resolveRoot(requestedCwd)
      const policyStart = Date.now()
      const extension = await buildExtensionRunContext(database, {
        chatId: context.chatId,
        harness,
        cwd,
        ...(this.runs.get(context.runId)?.profileRuntimeAuthority
          ? {
              profileRuntimeAuthority: this.runs.get(context.runId)!.profileRuntimeAuthority!,
            }
          : {}),
      })
      recordRunTimingInterval(database, context.runId, "extension-policy", policyStart, Date.now())
      const hooks = resolveEnabledManagedHooks({
        store: this.hookStore,
        harness,
        cwd,
        resolveProjectCwd: resolveRoot,
      })
      return { cwd, policy: extension.launchPolicy, hooks }
    } finally {
      sqlite.close()
    }
  }

  private async resolveDirectRuntimeInstructions(
    run: QueuedAgentRun,
    includeWorkspaceStartupContext: boolean,
  ): Promise<string | null> {
    const runtime = run.runtimeLaunch?.resolvedRuntime
    if (runtime !== "codex" && runtime !== "claude-code") return null
    if (!usesFlapstackRuntimeEnhancements(run.runtimeLaunch!.requestedPreference)) return null

    const sqlite = this.open()
    try {
      const database = drizzle(sqlite, { schema })
      const cwd = run.worktreePath || run.projectPath
      const contextBundle =
        includeWorkspaceStartupContext && cwd && existsSync(cwd)
          ? await buildHarnessContextBundle({
              cwd,
              ...(run.projectPath ? { projectPath: run.projectPath } : {}),
              harness: runtime,
              userPrompt: run.prompt,
              providerNativeInstructions: true,
            })
          : null
      let vaultContext = emptyProjectVaultRunContext({ harness: runtime, runId: run.runId })
      if (
        isBetaFeatureEnabled("projectMemory") &&
        run.profileRuntimeAuthority?.memoryPolicy.mode !== "none"
      ) {
        try {
          vaultContext = await buildProjectVaultRunContext(database, {
            chatId: run.chatId,
            runId: run.runId,
            harness: runtime,
          })
        } catch (error) {
          if (error instanceof ProjectVaultContextRejectedError) {
            persistProjectVaultContextManifest(database, {
              runId: run.runId,
              manifest: error.manifest,
            })
          }
          throw error
        }
      }
      persistProjectVaultContextManifest(database, {
        runId: run.runId,
        manifest: vaultContext.manifest,
      })
      return (
        buildStartupInstructions(
          [contextBundle?.context, vaultContext.context].filter(Boolean).join("\n\n"),
          run.prompt,
          { hotlineEnabled: run.hotlineEnabled },
        ) || null
      )
    } finally {
      sqlite.close()
    }
  }

  private requireRunRow(db: Database.Database, runId: string) {
    const row = db
      .prepare(
        "SELECT id, chat_id, sub_chat_id, harness, resolved_runtime, prompt_message_id, turn_overrides FROM agent_runs WHERE id = ?",
      )
      .get(runId) as
      | {
          id: string
          chat_id: string
          sub_chat_id: string | null
          harness: string
          resolved_runtime: string
          prompt_message_id: string | null
          turn_overrides: string | null
        }
      | undefined
    if (!row) throw new Error(`Runtime run ${runId} is missing.`)
    return row
  }

  private open(): Database.Database {
    const db = new Database(this.databasePath)
    db.pragma("foreign_keys = ON")
    db.pragma("busy_timeout = 5000")
    return db
  }
}

type ClaudeRuntimeReadinessDependencies = {
  resolveBinaryPath(): Promise<string>
  binaryExists(path: string): boolean
  probeAuthentication(path: string): Promise<ClaudeAuthenticationProbe>
}

type ClaudeAuthenticationProbe =
  { status: "authenticated" } | { status: "logged-out" } | { status: "error"; reason: string }

async function probeClaudeRuntimeReadiness(
  overrides: Partial<ClaudeRuntimeReadinessDependencies> = {},
): Promise<ClaudeRuntimeProbeInput> {
  const dependencies: ClaudeRuntimeReadinessDependencies = {
    resolveBinaryPath: resolveBundledClaudePath,
    binaryExists: existsSync,
    probeAuthentication: probeBundledClaudeAuthentication,
    ...overrides,
  }
  const binary = await dependencies.resolveBinaryPath()
  const binaryAvailable = dependencies.binaryExists(binary)
  let authentication: ClaudeAuthenticationProbe | null = null
  if (binaryAvailable) {
    const env = overrides.probeAuthentication
      ? process.env
      : { ...process.env, ...(await import("./claude")).getClaudeShellEnvironment() }
    const key = providerProbeKey(binary, env, env.CLAUDE_CONFIG_DIR)
    authentication = await cachedClaudeAuthenticationProbe(
      key,
      binary,
      dependencies.probeAuthentication,
    )
  }
  return {
    available: binaryAvailable && authentication?.status === "authenticated",
    sdkVersion: CLAUDE_AGENT_SDK_VERSION,
    claudeCodeVersion: CLAUDE_CODE_VERSION,
    features: {
      partialMessages: true,
      thinking: true,
      hooks: true,
      subagentForwarding: true,
      resume: true,
      resumeAt: true,
      fork: true,
      cancellation: true,
    },
    unavailableReason: !binaryAvailable
      ? "Bundled Claude Code binary is missing."
      : authentication?.status === "authenticated"
        ? null
        : authentication?.status === "logged-out"
          ? "Claude Code authentication required. Connect Claude Code, then retry."
          : (authentication?.reason ?? "Claude Code readiness check failed. Retry the launch."),
  }
}

function assertFrozenProfileToolPolicySupported(run: QueuedAgentRun): void {
  const resolvedRuntime = run.runtimeLaunch?.resolvedRuntime
  if (run.harness === "antigravity" && run.profileRuntimeAuthority) {
    throw new Error("Antigravity cannot enforce a frozen Agent Profile tool allowlist.")
  }
  if (
    run.profileRuntimeAuthority &&
    (resolvedRuntime === "codex" || (!resolvedRuntime && run.harness === "codex"))
  ) {
    throw new Error(
      "Codex Agent Profile launch blocked: the Codex Runtime cannot prove enforcement of the frozen tool allowlist for no-approval tools.",
    )
  }
}

function resolveRuntimeTurnPrompt(
  run: Pick<QueuedAgentRun, "prompt" | "chatMode">,
  launch: Pick<ResolvedRuntimeLaunch, "resolvedRuntime">,
): string {
  return launch.resolvedRuntime === "flapstack-native"
    ? run.prompt
    : applyChatModeInstruction(run.prompt, normalizeChatMode(run.chatMode))
}

const MAX_PRE_SESSION_USER_MESSAGES = 20
const MAX_PRE_SESSION_CONTEXT_CHARACTERS = 24_000
const PRE_SESSION_CONTEXT_SEPARATOR = "\n\n---\n\n"

type BoundedPreSessionContext = { messages: string[]; omitted: boolean }

function boundPreSessionUserMessages(messages: readonly string[]): BoundedPreSessionContext {
  if (messages.length === 0) return { messages: [], omitted: false }
  const first = messages[0].slice(0, MAX_PRE_SESSION_CONTEXT_CHARACTERS)
  const bounded = first ? [first] : []
  let remaining = MAX_PRE_SESSION_CONTEXT_CHARACTERS - first.length
  let omitted = first.length < messages[0].length
  const recent: string[] = []
  for (const message of messages.slice(1).reverse()) {
    if (bounded.length + recent.length >= MAX_PRE_SESSION_USER_MESSAGES) {
      omitted = true
      break
    }
    if (remaining <= PRE_SESSION_CONTEXT_SEPARATOR.length) {
      omitted = true
      break
    }
    const available = remaining - PRE_SESSION_CONTEXT_SEPARATOR.length
    const text = message.slice(0, available)
    if (!text) {
      omitted = true
      break
    }
    recent.push(text)
    remaining -= PRE_SESSION_CONTEXT_SEPARATOR.length + text.length
    if (text.length < message.length) {
      omitted = true
      break
    }
  }
  if (bounded.length + recent.length < messages.length) omitted = true
  bounded.push(...recent.reverse())
  return { messages: bounded, omitted }
}

function prependPreSessionChatContext(prompt: string, context: BoundedPreSessionContext): string {
  if (context.messages.length === 0) return prompt
  return [
    "# Earlier Chat context",
    "",
    "The following user context was stored in this Chat before its provider session started.",
    "",
    context.messages.join(PRE_SESSION_CONTEXT_SEPARATOR),
    ...(context.omitted
      ? ["", "Some earlier user messages were omitted to keep this context bounded."]
      : []),
    "",
    "# Current request",
    "",
    prompt,
  ].join("\n")
}

function parseStoredChatMessages(
  value: string,
): Array<{ id?: unknown; role?: unknown; parts?: unknown }> {
  try {
    const parsed = JSON.parse(value) as unknown
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

function buildClaudeRuntimePrompt(
  prompt: string,
  images: Array<{ base64Data: string; mediaType: string; filename?: string }>,
): string | AsyncIterable<unknown> {
  if (images.length === 0) return prompt
  const content = [
    ...images.map((image) => ({
      type: "image" as const,
      source: {
        type: "base64" as const,
        media_type: image.mediaType,
        data: image.base64Data,
      },
    })),
    ...(prompt.trim() ? [{ type: "text" as const, text: prompt }] : []),
  ]
  return (async function* () {
    yield {
      type: "user" as const,
      message: { role: "user" as const, content },
      parent_tool_use_id: null,
    }
  })()
}

async function loadClaudeMcpServers(cwd: string): Promise<Record<string, McpServerConfig>> {
  const [
    config,
    dirConfig,
    projectJson,
    enabledPlugins,
    pluginConfigs,
    approvedPlugins,
    approvedProjectMcpConfigs,
  ] = await Promise.all([
    readClaudeConfig(),
    readClaudeDirConfig(),
    readProjectMcpJson(cwd),
    getEnabledPlugins(),
    discoverPluginMcpServers(),
    getApprovedPluginMcpServers(),
    getApprovedProjectMcpConfigs(),
  ])
  const [globalServers, projectConfigServers] = await Promise.all([
    getMergedGlobalMcpServers(config, dirConfig),
    getMergedLocalProjectMcpServers(cwd, config, dirConfig),
  ])
  const approvedProjectJson = isProjectMcpConfigApproved(
    cwd,
    projectJson,
    new Set(approvedProjectMcpConfigs),
  )
    ? projectJson
    : {}
  const projectServers = { ...approvedProjectJson, ...projectConfigServers }
  const pluginServers: Record<string, McpServerConfig> = {}
  for (const plugin of pluginConfigs) {
    if (!enabledPlugins.includes(plugin.pluginSource)) continue
    for (const [name, server] of Object.entries(plugin.mcpServers)) {
      const identifier = `${plugin.pluginSource}:${name}`
      if (
        approvedPlugins.includes(identifier) &&
        !(name in globalServers) &&
        !(name in projectServers)
      ) {
        pluginServers[name] = server
      }
    }
  }
  return Object.fromEntries(
    Object.entries({ ...pluginServers, ...globalServers, ...projectServers }).filter(
      ([name, server]) => !isOwnerRegistration(name, server),
    ),
  )
}

export function getMainRuntimeLaunchService(
  databasePath = getDatabasePath(),
  options: Omit<MainRunLauncherOptions, "databasePath"> = {},
): MainRuntimeLaunchService {
  let service = services.get(databasePath)
  if (!service) {
    service = new MainRuntimeLaunchService({ ...options, databasePath })
    services.set(databasePath, service)
  }
  registerRuntimeLaunchAuthority(databasePath, service)
  return service
}

export function resetMainRuntimeLaunchServicesForTests(): void {
  services.clear()
  claudeAuthenticationCache = null
  claudeAuthenticationInFlight = null
  resetRuntimeLaunchAuthoritiesForTests()
}

export function createMainRunLauncher(options: MainRunLauncherOptions = {}): AgentRunLauncher {
  return getMainRuntimeLaunchService(options.databasePath, options).launch
}

function createLegacyDelegation(
  harness: string,
  caller: ReturnType<ReturnType<typeof createAppRouter>["createCaller"]>,
  runs: Map<string, QueuedAgentRun>,
  streams: Map<string, unknown>,
  states: Map<string, "running" | "completed" | "uncertain">,
  probeProvider: (
    harness: string,
  ) => Promise<FlapstackNativeDelegationProbe> | FlapstackNativeDelegationProbe,
): FlapstackNativeProviderDelegation<unknown> | null {
  if (!isAgentHarness(harness)) return null
  return {
    probe: () => probeProvider(harness),
    async startSession() {
      return { providerSessionId: null, providerThreadId: null }
    },
    async resumeSession(_context: RuntimeAdapterContext, session: RuntimeAdapterSession) {
      return session
    },
    async startTurn(
      context: RuntimeAdapterContext,
      _session: RuntimeAdapterSession,
      prompt: string,
    ) {
      const run = runs.get(context.runId)
      if (!run) throw new Error("Queued Runtime launch disappeared before provider dispatch.")
      streams.set(context.runId, await launchLegacyStream(caller, { ...run, prompt }))
      states.set(context.runId, "running")
      return { providerTurnId: null }
    },
    async *streamActivity(context: RuntimeAdapterContext) {
      const stream = streams.get(context.runId)
      if (!stream) throw new Error("Harness launch did not return a stream.")
      try {
        for await (const chunk of iterateStream(stream)) {
          assertNoProviderError(chunk, runs.get(context.runId)!)
          yield chunk
        }
        states.set(context.runId, "completed")
      } catch (error) {
        states.set(context.runId, "uncertain")
        throw error
      }
    },
    async requestPermission() {
      throw new Error("Flapstack Native provider router owns permission requests.")
    },
    async requestInput() {
      throw new Error("Flapstack Native provider router owns input requests.")
    },
    async cancel(context: RuntimeAdapterContext) {
      const run = runs.get(context.runId)
      if (!run) return
      switch (run.harness) {
        case "codex":
          await caller.codex.cancel({ subChatId: run.subChatId, runId: run.runId })
          break
        case "claude-code":
          await caller.claude.cancel({ subChatId: run.subChatId, runId: run.runId })
          break
        case "cursor-agent":
          await caller.cursor.cancel({ subChatId: run.subChatId, runId: run.runId })
          break
        case "openrouter":
        case "nanogpt":
          await caller.opencode.cancel({ subChatId: run.subChatId, runId: run.runId })
          break
        case "local":
          await caller.localModels.cancel({ runId: run.runId })
          break
      }
      states.set(context.runId, "completed")
    },
    async complete() {},
    async reconcile(context: RuntimeAdapterContext) {
      return states.get(context.runId) ?? "uncertain"
    },
    async cleanup(context: RuntimeAdapterContext) {
      streams.delete(context.runId)
      states.delete(context.runId)
    },
  }
}

async function probeLegacyProviderPath(
  harness: string,
): Promise<{ available: boolean; reason?: string | null }> {
  if (harness === "codex") {
    try {
      return { available: existsSync(resolveCodexRuntimeCommand()) }
    } catch (error) {
      return { available: false, reason: error instanceof Error ? error.message : String(error) }
    }
  }
  if (harness === "claude-code") {
    const binary = await resolveBundledClaudePath()
    return {
      available: existsSync(binary),
      ...(existsSync(binary) ? {} : { reason: "Bundled Claude Code binary is missing." }),
    }
  }
  if (harness === "cursor-agent") {
    const snapshot = await probeCursorCapabilities()
    const available = Boolean(snapshot.probes.version?.ok && snapshot.probes.status?.ok)
    return {
      available,
      ...(available
        ? {}
        : { reason: snapshot.limitations.join(" ") || "Cursor capability probe failed." }),
    }
  }
  if (harness === "openrouter" || harness === "nanogpt") {
    const snapshot = await probeOpencodeCapabilities()
    const available = Boolean(
      snapshot.probes.version?.ok && snapshot.version?.includes(PINNED_OPENCODE_VERSION),
    )
    return {
      available,
      ...(available
        ? {}
        : {
            reason:
              snapshot.limitations.join(" ") ||
              `Pinned OpenCode ${PINNED_OPENCODE_VERSION} is unavailable.`,
          }),
    }
  }
  if (harness === "local") {
    const catalog = await probeLocalModelCatalog()
    const available =
      catalog.state === "ready" &&
      catalog.models.some(
        (model) =>
          model.capabilities.chat.state === "supported" &&
          model.capabilities.streaming.state === "supported",
      )
    return {
      available,
      ...(available
        ? {}
        : {
            reason:
              catalog.limitations[0]?.message ??
              "Ollama has no installed model with declared chat and streaming support.",
          }),
    }
  }
  return {
    available: false,
    reason: `${harness} requires a model-scoped provider probe before Runtime composition.`,
  }
}

async function launchLegacyStream(
  caller: ReturnType<ReturnType<typeof createAppRouter>["createCaller"]>,
  run: QueuedAgentRun,
): Promise<unknown> {
  const cwd = run.worktreePath ?? run.projectPath
  if (!cwd) throw new Error("Run has no project or worktree path.")
  const model =
    run.harness === "codex" ? resolveCodexLaunchModel(run.model, run.reasoningEffort) : run.model
  const chatMode = normalizeChatMode(run.chatMode)
  const reasoningEnabled = run.reasoningEffort !== "minimal" && run.reasoningEffort !== "none"
  if (run.harness === "local") {
    return launchLocalModelStream(caller, run, cwd)
  }
  switch (run.harness) {
    case "codex":
      return caller.codex.chat({
        runId: run.runId,
        chatId: run.chatId,
        subChatId: run.subChatId,
        prompt: run.prompt,
        cwd,
        ...(run.projectPath ? { projectPath: run.projectPath } : {}),
        ...(model ? { model } : {}),
        mode: chatMode,
        reasoningEnabled,
        ...(run.reasoningEffort ? { reasoningEffort: run.reasoningEffort } : {}),
      })
    case "claude-code":
      return caller.claude.compatibilityChat({
        runId: run.runId,
        chatId: run.chatId,
        subChatId: run.subChatId,
        prompt: run.prompt,
        cwd,
        ...(run.projectPath ? { projectPath: run.projectPath } : {}),
        ...(model ? { model } : {}),
        mode: chatMode,
        reasoningEnabled,
        ...(run.outputSchema ? { outputSchema: run.outputSchema } : {}),
        ...(legacyClaudeEffort(run.reasoningEffort)
          ? { effort: legacyClaudeEffort(run.reasoningEffort)! }
          : {}),
      })
    case "cursor-agent":
      return caller.cursor.chat({
        runId: run.runId,
        chatId: run.chatId,
        subChatId: run.subChatId,
        prompt: run.prompt,
        mode: chatMode,
        cwd,
        ...(run.projectPath ? { projectPath: run.projectPath } : {}),
        ...(model ? { model } : {}),
        reasoningEnabled,
      })
    case "openrouter":
    case "nanogpt":
      return caller.opencode.chat({
        runId: run.runId,
        chatId: run.chatId,
        subChatId: run.subChatId,
        provider: run.harness,
        model: requireModel(run),
        prompt: run.prompt,
        mode: chatMode,
        cwd,
        ...(run.projectPath ? { projectPath: run.projectPath } : {}),
        reasoningEnabled,
        reasoningEffort: legacyCodexEffort(run.reasoningEffort) ?? "high",
      })
    default:
      return unsupportedHarness(run)
  }
}

async function launchLocalModelStream(
  caller: ReturnType<ReturnType<typeof createAppRouter>["createCaller"]>,
  run: QueuedAgentRun,
  cwd: string,
): Promise<unknown> {
  const model = requireModel(run)
  const endpoint = run.localEndpoint ?? DEFAULT_OLLAMA_BASE_URL
  const catalog = await caller.localModels.catalog({ endpoint })
  const selection = resolveLocalModelSelection(catalog, model)
  if (!selection.runnable || !selection.model) {
    throw new Error(
      `Local model preflight failed: ${selection.limitations[0]?.message ?? "the selected model is unavailable"} No cloud fallback was attempted.`,
    )
  }
  const customPermissions = parseRuntimeCustomPermissions(run.customPermissions)
  const tiers = resolveLocalModelToolTiers(
    selection.model.capabilities,
    run.permissionMode as Parameters<typeof resolveLocalModelToolTiers>[1],
    customPermissions,
  )
  const required = requiredLocalToolTiers(run)
  const mismatch = findUnavailableLocalModelTier(required, tiers)
  if (mismatch) {
    throw new Error(
      `Local model preflight failed for ${mismatch.requiredTier}: ${mismatch.state?.limitation?.message ?? "capability unavailable"} No cloud fallback was attempted.`,
    )
  }
  return caller.localModels.chat({
    runId: run.runId,
    chatId: run.chatId,
    subChatId: run.subChatId,
    prompt: run.prompt,
    mode: normalizeChatMode(run.chatMode),
    model,
    endpoint,
    cwd,
    ...(run.projectPath ? { projectPath: run.projectPath } : {}),
  })
}

function requiredLocalToolTiers(
  run: QueuedAgentRun,
): Array<"read" | "project-write" | "shell" | "git" | "network"> {
  const required = new Set(run.requiredLocalToolTiers ?? [])
  const composition = run.runtimeLaunch?.capabilities.composition
  if (
    run.harness === "local" &&
    run.runtimeLaunch?.resolvedRuntime === "codex" &&
    composition?.runtimeMode === "translated" &&
    composition.adapterChain.some(({ id }) => id === LOCAL_PROVIDER_TO_CODEX_CONTRACT.id)
  ) {
    required.add("read")
  }
  return [...required]
}

function parseRuntimeCustomPermissions(value: string | null) {
  if (!value) return null
  try {
    return parseCustomPermissionCapabilities(JSON.parse(value))
  } catch {
    return null
  }
}

function requireModel(run: QueuedAgentRun): string {
  const model = run.model?.trim()
  if (!model) throw new Error(`${run.harness} run requires an explicit model.`)
  return model
}

function unsupportedHarness(run: QueuedAgentRun): never {
  throw new Error(`Harness ${run.harness} has no main-process run launcher.`)
}

function resolveCodexLaunchModel(
  model: string | null,
  reasoningEffort: QueuedAgentRun["reasoningEffort"],
): string | null {
  const normalized = model?.trim()
  if (!normalized) return null
  const storedEffort = normalized.match(
    /(?:\/|\[)(none|minimal|low|medium|high|xhigh|max|ultra)\]?$/i,
  )?.[1]
  const effort = reasoningEffort === "minimal" ? "low" : (reasoningEffort ?? storedEffort ?? "low")
  const withoutEffort = normalized
    .replace(/\/(?:none|minimal|low|medium|high|xhigh|max|ultra)$/i, "")
    .replace(/\[(?:none|minimal|low|medium|high|xhigh|max|ultra)\]$/i, "")
  if (withoutEffort.includes("/")) return normalized
  return `${withoutEffort}/${effort}`
}

function legacyCodexEffort(
  effort: QueuedAgentRun["reasoningEffort"],
): "minimal" | "low" | "medium" | "high" | "xhigh" | null {
  if (effort === "none") return "minimal"
  if (effort === "max" || effort === "ultra") return "xhigh"
  return effort
}

function legacyClaudeEffort(
  effort: QueuedAgentRun["reasoningEffort"],
): "low" | "medium" | "high" | "xhigh" | "max" | null {
  if (!effort || effort === "none" || effort === "minimal") return null
  return effort === "ultra" ? "max" : effort
}

async function* iterateStream(stream: unknown): AsyncIterable<unknown> {
  if (isAsyncIterable(stream)) {
    yield* stream
    return
  }
  if (isSubscribable(stream)) {
    const queue: unknown[] = []
    let done = false
    let failure: unknown
    let wake: (() => void) | null = null
    stream.subscribe({
      next: (chunk) => {
        queue.push(chunk)
        wake?.()
      },
      error: (error) => {
        failure = error
        done = true
        wake?.()
      },
      complete: () => {
        done = true
        wake?.()
      },
    })
    while (!done || queue.length > 0) {
      if (queue.length > 0) {
        yield queue.shift()
        continue
      }
      await new Promise<void>((resolve) => {
        wake = resolve
      })
      wake = null
    }
    if (failure) throw failure
    return
  }
  throw new Error("Harness launch did not return a stream.")
}

function assertNoProviderError(chunk: unknown, run: QueuedAgentRun): void {
  if (!chunk || typeof chunk !== "object") return
  const value = chunk as { type?: unknown; errorText?: unknown }
  if (value.type === "error" || value.type === "auth-error")
    throw new Error(
      typeof value.errorText === "string" ? value.errorText : `${run.harness} run failed to start.`,
    )
}

function isAsyncIterable(value: unknown): value is AsyncIterable<unknown> {
  return Boolean(
    value && typeof (value as AsyncIterable<unknown>)[Symbol.asyncIterator] === "function",
  )
}

function isSubscribable(value: unknown): value is {
  subscribe(observer: {
    next(value: unknown): void
    error(error: unknown): void
    complete(): void
  }): unknown
} {
  return Boolean(value && typeof (value as { subscribe?: unknown }).subscribe === "function")
}

function legacyLaunch(run: QueuedAgentRun): ResolvedRuntimeLaunch {
  return {
    schemaVersion: 1,
    harness: run.harness,
    model: run.model,
    requestedPreference: "flapstack-native",
    preferenceSource: "legacy",
    resolvedRuntime: "flapstack-native",
    compatibility: {
      compatible: true,
      harness: run.harness,
      runtime: "flapstack-native",
      reason: null,
    },
    versions: { adapterVersion: "legacy-stage3", protocolVersion: "legacy-stage3" },
    capabilities: LEGACY_RUNTIME_CAPABILITIES,
    controls: {
      schemaVersion: 1,
      modelEffort: run.reasoningEffort,
      modelThinking: run.reasoningEffort !== "minimal",
      reasoningDisplay: run.reasoningEffort !== "minimal",
      subagentActivity: true,
      hookDiagnostics: false,
    },
    permission: {
      mode: run.permissionMode as ResolvedRuntimeLaunch["permission"]["mode"],
      customPermissions: null,
    },
  }
}

function lifecycleActivity(
  state: string,
  dedupKey: string | null,
  session?: RuntimeAdapterSession,
  turn?: RuntimeAdapterTurn,
  detail?: string | null,
): AgentActivityAppend {
  const phase =
    state === "completed"
      ? "completed"
      : state === "cancelled"
        ? "cancelled"
        : state === "failed" || state === "uncertain"
          ? "failed"
          : "started"
  return {
    provider: "runtime",
    kind: "lifecycle",
    phase,
    displayClass: "status",
    privacyClass: detail ? "sensitive" : "public",
    providerSessionId: session?.providerSessionId ?? null,
    providerThreadId: session?.providerThreadId ?? null,
    providerTurnId: turn?.providerTurnId ?? null,
    payload: {
      state,
      detail: detail ? sanitizeRuntimeText(detail, { maxLength: 2_048, mode: "diagnostic" }) : null,
    },
    dedupKey: dedupKey ? `runtime:${dedupKey}` : null,
  }
}

function ownsCodexGoalThread(
  sqlite: Database.Database,
  run: Pick<QueuedAgentRun, "chatId" | "subChatId">,
  threadId: string | null | undefined,
): boolean {
  return (
    !!threadId &&
    !!sqlite
      .prepare(
        `SELECT 1 FROM sub_chats s WHERE s.id=? AND s.chat_id=? AND s.harness='codex'
     AND s.session_id=? AND NOT EXISTS (
       SELECT 1 FROM sub_chats other WHERE other.session_id=s.session_id AND other.id<>s.id
     )`,
      )
      .get(run.subChatId, run.chatId, threadId)
  )
}

function terminalStatus(lifecycle: string): "success" | "failure" | "cancelled" | null {
  if (lifecycle === "completed") return "success"
  if (lifecycle === "failed" || lifecycle === "uncertain") return "failure"
  if (lifecycle === "cancelled") return "cancelled"
  return null
}

type StructuredOutputRunRow = {
  id: string
  chat_id: string
  sub_chat_id: string | null
  harness: string
  resolved_runtime: string
  status: string
  completed_at: number | null
}

type StructuredOutputEventRow = {
  event_id: string
  run_id: string
  chat_id: string
  sub_chat_id: string | null
  runtime: string
  harness: string
  provider: string
  sequence: number
  display_class: string
  privacy_class: string
  redaction_state: string
  dedup_key: string | null
  payload_json: string
}

function readStructuredOutput(
  db: Database.Database,
  runId: string,
): RuntimeStructuredOutput | null {
  const run = db
    .prepare(
      `SELECT id, chat_id, sub_chat_id, harness, resolved_runtime, status, completed_at
       FROM agent_runs WHERE id = ?`,
    )
    .get(runId) as StructuredOutputRunRow | undefined
  if (!run || run.status !== "success" || run.completed_at === null) return null

  const output = db
    .prepare(
      `SELECT event_id, run_id, chat_id, sub_chat_id, runtime, harness, provider, sequence,
              display_class, privacy_class, redaction_state, dedup_key, payload_json
       FROM agent_activity_events
       WHERE run_id = ? AND kind = 'agent-text' AND phase = 'completed'
       ORDER BY sequence DESC LIMIT 1`,
    )
    .get(runId) as StructuredOutputEventRow | undefined
  if (!output) return null
  assertStructuredOutputIdentity(run, output)
  if (
    output.display_class !== "provider-visible" ||
    output.privacy_class !== "public" ||
    output.redaction_state !== "none" ||
    output.provider === "runtime"
  ) {
    throw new RuntimeStructuredOutputError(
      "Completed Runtime output is not public provider-visible activity.",
    )
  }

  const terminal = db
    .prepare(
      `SELECT event_id, run_id, chat_id, sub_chat_id, runtime, harness, provider, sequence,
              display_class, privacy_class, redaction_state, dedup_key, payload_json
       FROM agent_activity_events
       WHERE run_id = ? AND kind = 'lifecycle' AND phase = 'completed' AND sequence > ?
       ORDER BY sequence ASC LIMIT 1`,
    )
    .get(runId, output.sequence) as StructuredOutputEventRow | undefined
  if (!terminal)
    throw new RuntimeStructuredOutputError(
      "Completed Runtime output has no authoritative terminal event.",
    )
  assertStructuredOutputIdentity(run, terminal)
  if (
    terminal.display_class !== "status" ||
    terminal.privacy_class !== "public" ||
    terminal.redaction_state !== "none" ||
    terminal.provider !== "runtime" ||
    terminal.dedup_key !== "runtime:runtime:lifecycle:completed"
  ) {
    throw new RuntimeStructuredOutputError("Runtime completion activity is not authoritative.")
  }
  const terminalPayload = parseActivityPayload(terminal.payload_json)
  if (
    terminalPayload.state !== "completed" ||
    terminalPayload.detail !== null ||
    Object.keys(terminalPayload).some((key) => key !== "state" && key !== "detail")
  ) {
    throw new RuntimeStructuredOutputError("Runtime completion activity is corrupt.")
  }

  const payload = parseActivityPayload(output.payload_json)
  if (typeof payload.text !== "string" || Object.keys(payload).some((key) => key !== "text")) {
    throw new RuntimeStructuredOutputError("Completed Runtime output activity is corrupt.")
  }
  const value = parseStructuredRuntimeText(payload.text)
  assertStructuredRuntimeValue(value)
  return Object.freeze({
    value: freezeStructuredRuntimeValue(value),
    activityReference: Object.freeze({
      runId: run.id,
      eventId: output.event_id,
      sequence: output.sequence,
    }),
  })
}

function assertStructuredOutputIdentity(
  run: StructuredOutputRunRow,
  event: StructuredOutputEventRow,
): void {
  if (
    event.run_id !== run.id ||
    event.chat_id !== run.chat_id ||
    event.sub_chat_id !== run.sub_chat_id ||
    event.runtime !== run.resolved_runtime ||
    event.harness !== run.harness ||
    !event.event_id ||
    !Number.isInteger(event.sequence) ||
    event.sequence < 1
  ) {
    throw new RuntimeStructuredOutputError("Runtime structured output identity is corrupt.")
  }
}

function parseActivityPayload(payloadJson: string): Record<string, unknown> {
  if (Buffer.byteLength(payloadJson, "utf8") > MAX_AGENT_ACTIVITY_PAYLOAD_BYTES) {
    throw new RuntimeStructuredOutputError(
      "Runtime structured output activity exceeds its size bound.",
    )
  }
  try {
    const value = JSON.parse(payloadJson) as unknown
    if (!isPlainRecord(value)) throw new RuntimeStructuredOutputError("not an object")
    return value
  } catch {
    throw new RuntimeStructuredOutputError("Runtime structured output activity is corrupt.")
  }
}

function parseStructuredRuntimeText(text: string): unknown {
  const trimmed = text.trim()
  const fenced = /^```json\s*([\s\S]*?)\s*```$/i.exec(trimmed)
  const candidate = fenced?.[1]?.trim() ?? trimmed
  if (!candidate || Buffer.byteLength(candidate, "utf8") > MAX_AGENT_ACTIVITY_PAYLOAD_BYTES) {
    throw new RuntimeStructuredOutputError("Completed Runtime output exceeds its size bound.")
  }
  try {
    return JSON.parse(candidate) as unknown
  } catch {
    throw new RuntimeStructuredOutputError("Completed Runtime output is not valid JSON.")
  }
}

function assertStructuredRuntimeValue(value: unknown): void {
  const budget = { entries: 0 }
  visitStructuredRuntimeValue(value, 0, budget)
}

function visitStructuredRuntimeValue(
  value: unknown,
  depth: number,
  budget: { entries: number },
): void {
  if (depth > MAX_AGENT_ACTIVITY_METADATA_DEPTH) {
    throw new RuntimeStructuredOutputError("Completed Runtime output exceeds its depth bound.")
  }
  if (value === null || typeof value === "boolean") return
  if (typeof value === "number") {
    if (!Number.isFinite(value))
      throw new RuntimeStructuredOutputError("Completed Runtime output contains an invalid number.")
    return
  }
  if (typeof value === "string") {
    if (Buffer.byteLength(value, "utf8") > MAX_AGENT_ACTIVITY_METADATA_STRING) {
      throw new RuntimeStructuredOutputError(
        "Completed Runtime output contains an oversized string.",
      )
    }
    return
  }
  if (Array.isArray(value)) {
    budget.entries += value.length
    assertStructuredRuntimeEntryBudget(budget)
    for (const item of value) visitStructuredRuntimeValue(item, depth + 1, budget)
    return
  }
  if (!isPlainRecord(value))
    throw new RuntimeStructuredOutputError("Completed Runtime output contains an invalid value.")
  const entries = Object.entries(value)
  budget.entries += entries.length
  assertStructuredRuntimeEntryBudget(budget)
  for (const [key, item] of entries) {
    if (["__proto__", "prototype", "constructor"].includes(key)) {
      throw new RuntimeStructuredOutputError(
        "Completed Runtime output contains an unsafe object key.",
      )
    }
    if (Buffer.byteLength(key, "utf8") > 512) {
      throw new RuntimeStructuredOutputError(
        "Completed Runtime output contains an oversized object key.",
      )
    }
    visitStructuredRuntimeValue(item, depth + 1, budget)
  }
}

function assertStructuredRuntimeEntryBudget(budget: { entries: number }): void {
  if (budget.entries > MAX_AGENT_ACTIVITY_METADATA_ENTRIES) {
    throw new RuntimeStructuredOutputError("Completed Runtime output exceeds its entry bound.")
  }
}

function freezeStructuredRuntimeValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    for (const item of value) freezeStructuredRuntimeValue(item)
    return Object.freeze(value)
  }
  if (isPlainRecord(value)) {
    for (const item of Object.values(value)) freezeStructuredRuntimeValue(item)
    return Object.freeze(value)
  }
  return value
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function codexPermissionProfileApproval(
  request: Record<string, unknown>,
  allowed: boolean,
): { permissions: Record<string, unknown>; scope: "turn"; strictAutoReview: true } {
  const params = isPlainRecord(request.params) ? request.params : request
  const requested = isPlainRecord(params.permissions) ? params.permissions : {}
  const permissions: Record<string, unknown> = {}
  if (allowed) {
    for (const key of ["network", "fileSystem"] as const) {
      if (requested[key] !== null && requested[key] !== undefined) {
        permissions[key] = requested[key]
      }
    }
  }
  return { permissions, scope: "turn", strictAutoReview: true }
}

function permissionRequestQuestion(toolName: string, request: Record<string, unknown>): string {
  const params = isPlainRecord(request.params) ? request.params : request
  const toolInput = isPlainRecord(request.toolInput) ? request.toolInput : {}
  if (request.method === "item/fileChange/requestApproval")
    return codexFileChangeQuestion(params, request.fileChangeScope)
  const detail = firstPermissionDetail(params, toolInput)
  return detail
    ? `Allow ${toolName}?\n\n${detail.slice(0, 1_000)}`
    : `Allow ${toolName} for this run?`
}

function firstPermissionDetail(
  params: Record<string, unknown>,
  toolInput: Record<string, unknown>,
): string {
  const command = typeof params.command === "string" ? params.command : toolInput.command
  if (typeof command === "string" && command.trim()) return `Command: ${command.trim()}`
  for (const [label, value] of [
    ["Path", toolInput.file_path],
    ["Path", toolInput.notebook_path],
    ["Write root", params.grantRoot],
    ["Working directory", params.cwd],
    ["Reason", params.reason],
  ] as const) {
    if (typeof value === "string" && value.trim()) return `${label}: ${value.trim()}`
  }
  if (isPlainRecord(params.permissions)) {
    const requestedPermissions = params.permissions
    const requested = ["network", "fileSystem"].filter((key) => requestedPermissions[key] != null)
    if (requested.length > 0) return `Requested: ${requested.join(", ")}`
  }
  return ""
}

function claudeQuery(input: ClaudeRuntimeQueryInput) {
  const stream = import("@anthropic-ai/claude-agent-sdk").then(({ query }) =>
    query({
      prompt: input.prompt as Parameters<typeof query>[0]["prompt"],
      options: input.options as Parameters<typeof query>[0]["options"],
    }),
  )
  return {
    async *[Symbol.asyncIterator]() {
      yield* await stream
    },
    async getContextUsage() {
      return (await stream).getContextUsage()
    },
  }
}

async function resolveBundledClaudePath(): Promise<string> {
  const { getBundledClaudeBinaryPath } = await import("./claude")
  return getBundledClaudeBinaryPath()
}

const CLAUDE_AUTH_CONFIRMATION_TTL_MS = 10_000
const CLAUDE_AUTH_FAILURE_TTL_MS = 1_000
const CLAUDE_AUTH_STATUS_TIMEOUT_MS = process.platform === "win32" ? 30_000 : 10_000
let claudeAuthenticationCache: {
  key: string
  probe: (path: string) => Promise<ClaudeAuthenticationProbe>
  result: ClaudeAuthenticationProbe
  checkedAt: number
} | null = null
let claudeAuthenticationInFlight: {
  key: string
  probe: (path: string) => Promise<ClaudeAuthenticationProbe>
  promise: Promise<ClaudeAuthenticationProbe>
} | null = null

async function cachedClaudeAuthenticationProbe(
  key: string,
  binary: string,
  probe: (path: string) => Promise<ClaudeAuthenticationProbe>,
): Promise<ClaudeAuthenticationProbe> {
  if (
    claudeAuthenticationCache &&
    claudeAuthenticationCache.key === key &&
    claudeAuthenticationCache.probe === probe &&
    Date.now() - claudeAuthenticationCache.checkedAt <
      (claudeAuthenticationCache.result.status === "authenticated"
        ? CLAUDE_AUTH_CONFIRMATION_TTL_MS
        : CLAUDE_AUTH_FAILURE_TTL_MS)
  )
    return claudeAuthenticationCache.result
  if (claudeAuthenticationInFlight?.key === key && claudeAuthenticationInFlight.probe === probe) {
    return await claudeAuthenticationInFlight.promise
  }
  const promise = probe(binary).then((result) => {
    claudeAuthenticationCache = { key, probe, result, checkedAt: Date.now() }
    return result
  })
  claudeAuthenticationInFlight = { key, probe, promise }
  try {
    return await promise
  } finally {
    if (claudeAuthenticationInFlight?.promise === promise) claudeAuthenticationInFlight = null
  }
}

async function probeBundledClaudeAuthentication(
  binary: string,
): Promise<ClaudeAuthenticationProbe> {
  try {
    const { getClaudeShellEnvironment } = await import("./claude")
    const { stdout } = await execFileAsync(binary, ["auth", "status"], {
      env: { ...process.env, ...getClaudeShellEnvironment() },
      windowsHide: true,
      timeout: CLAUDE_AUTH_STATUS_TIMEOUT_MS,
    })
    return (
      parseClaudeAuthenticationOutput(stdout) ?? {
        status: "error",
        reason: "Claude Code returned an unreadable authentication status. Retry the launch.",
      }
    )
  } catch (error) {
    const failed = error as { stdout?: string | Buffer; killed?: boolean; code?: unknown }
    const parsed = parseClaudeAuthenticationOutput(failed.stdout)
    if (parsed) return parsed
    return {
      status: "error",
      reason:
        failed.killed || failed.code === "ETIMEDOUT"
          ? "Claude Code authentication check timed out. Retry the launch."
          : "Claude Code authentication check failed. Retry the launch.",
    }
  }
}

function parseClaudeAuthenticationOutput(
  stdout: string | Buffer | undefined,
): ClaudeAuthenticationProbe | null {
  if (stdout === undefined) return null
  try {
    const loggedIn = (JSON.parse(String(stdout)) as { loggedIn?: unknown }).loggedIn
    if (loggedIn === true) return { status: "authenticated" }
    if (loggedIn === false) return { status: "logged-out" }
  } catch {}
  return null
}

function codexPermissionOptions(mode: ResolvedRuntimeLaunch["permission"]["mode"]): {
  approvalPolicy: "never" | "on-request"
  sandbox: "read-only" | "workspace-write" | "danger-full-access"
} {
  if (mode === "read-only") return { approvalPolicy: "never", sandbox: "read-only" }
  if (mode === "full-access") {
    return { approvalPolicy: "never", sandbox: "danger-full-access" }
  }
  if (mode === "auto-edit-project-only") {
    return { approvalPolicy: "never", sandbox: "workspace-write" }
  }
  return { approvalPolicy: "on-request", sandbox: "read-only" }
}

function claudePermissionOptions(mode: ResolvedRuntimeLaunch["permission"]["mode"]): {
  permissionMode: "plan" | "default" | "dontAsk" | "acceptEdits" | "bypassPermissions"
  allowDangerouslySkipPermissions?: true
} {
  if (mode === "read-only") return { permissionMode: "dontAsk" }
  if (mode === "full-access") {
    return { permissionMode: "bypassPermissions", allowDangerouslySkipPermissions: true }
  }
  if (mode === "auto-edit-project-only") return { permissionMode: "acceptEdits" }
  if (mode === "custom") return { permissionMode: "plan" }
  return { permissionMode: "default" }
}
