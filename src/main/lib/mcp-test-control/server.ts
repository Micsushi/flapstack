import { randomBytes, timingSafeEqual } from "node:crypto"
import { chmodSync, rmSync, writeFileSync } from "node:fs"
import type { Server as HttpServer } from "node:http"
import { join } from "node:path"
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { createMcpExpressApp } from "@modelcontextprotocol/sdk/server/express.js"
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js"
import { app } from "electron"
import * as z from "zod/v4"
import { CREDENTIAL_IDS } from "../../../shared/credential-types"
import { CHAT_MODES } from "../../../shared/chat-mode"
import { CUSTOM_PERMISSION_SCHEMA_VERSION } from "../../../shared/permission-capabilities"
import { permissionModes } from "../permissions"
import {
  archiveTestChat,
  archiveTestTask,
  archiveTestProject,
  cancelRun,
  cleanupProductMcpCaller,
  cancelProductMcpChildRun,
  controlProductMcpRenderer,
  controlElectronPerformanceMeasurement,
  controlSettings,
  controlPermissionUi,
  createTestChat,
  ensureTestProject,
  createTestOrchestration,
  createTestOrchestrationFixture,
  getChatState,
  getHarnessStatusForRepo,
  getOpencodeLogs,
  getProductMcpState,
  getProductMcpRendererState,
  getProductMcpTestCall,
  getProviderStatus,
  getSettingsState,
  getLiveSettingsState,
  getLiveSettingsLegacyState,
  mutateLiveSettingsLegacyState,
  getPermissionUiState,
  getVisibleCopySearchState,
  requestDevRendererControl,
  stage6PerformanceRendererSelectionTimeoutMs,
  getRendererAgentInputState,
  getRendererAgentInputNavigationState,
  getRendererUsageUiState,
  getRendererVoiceUiState,
  navigateAgentInputNotification,
  controlRendererUsageUi,
  controlRendererVoiceUi,
  captureTestRenderer,
  cleanupAllTestRendererCaptures,
  cleanupOwnedStage4RuntimeProfiles,
  cleanupTestRendererCapture,
  listProviderExtensions,
  getReasoningTimerState,
  getRunState,
  getTestEnvironment,
  getTestOrchestration,
  getStage4OperationalState,
  getStage4ProfileState,
  getStage4RuntimeState,
  STAGE4_OPERATIONAL_ACTIONS,
  launchTestRun,
  launchHarnessTestRun,
  injectAgentInputRequest,
  listAgentInputRequests,
  listPendingApprovals,
  listCodexPermissionRequests,
  listTestTargets,
  mutateProjectProviderExtension,
  manageProductMcpRecovery,
  prepareProductMcpCaller,
  redactStage4ErrorMessage,
  mutateTestOrchestration,
  mutateStage4OperationalState,
  mutateStage4Profile,
  mutateStage4Runtime,
  replyApproval,
  replyCodexPermissionRequest,
  replyProductMcpApproval,
  sendTestPrompt,
  setProductMcpTestExposure,
  startProductMcpTestCall,
  openTestChat,
  provisionStage6PerformanceFixture,
  replyAgentInputRequest,
  waitForRunState,
} from "./service"
import {
  STAGE6_ELECTRON_MEASUREMENT_OPERATIONS,
  getStage6ElectronMeasurementContract,
} from "../../../shared/stage6-electron-performance-control"
import {
  getCredentialStatus,
  getPermissionState,
  listRegisteredProviderExtensions,
  migrateLegacyCredential,
  mutateRegisteredProjectProviderExtension,
  previewPermission,
  resolveTestChatSelection,
  removeCredential,
  setChatPermission,
  setOrReplaceCredential,
  setPermissionDefault,
  setPermissionChangeBehavior,
} from "./settings-release-controls"
import {
  cleanupCarryoverRunFixture,
  cleanupUsageUiFixture,
  cleanupVoiceUiFixture,
  controlVoiceSettings,
  createCarryoverRunFixture,
  createUsageUiFixture,
  createVoiceUiFixture,
  getCarryoverRunFixtureFiles,
  getRunChangeState,
  getUsageState,
  getVoiceState,
  refreshUsageState,
  undoRunChange,
} from "./carryover-controls"
import { sanitizeStage4ControlError } from "./stage4-boundary"
import { configureStage4OwnershipJournal } from "./stage4-ownership"
import { isStage6PerformanceProfile } from "./lifecycle"
import {
  STAGE4_PROFILE_MUTATION_ACTIONS,
  STAGE4_PROFILE_READ_ACTIONS,
  STAGE4_RUNTIME_MUTATION_ACTIONS,
} from "./stage4-runtime-profiles"

export const DEV_MCP_DESCRIPTOR_FILENAME = "dev-test-control-mcp.json"

export type DevMcpDescriptor = {
  url: string
  token: string
  pid: number
  checkout: string
  profile: string
  userDataPath: string
  rendererUrl?: string
  startedAt: string
}

export type DevMcpServerHandle = {
  descriptor: DevMcpDescriptor
  descriptorPath: string
  stop(): Promise<void>
}

type DevMcpHttpRequest = {
  headers: { authorization?: string | string[] }
  body?: unknown
}

type DevMcpHttpResponse = {
  headersSent: boolean
  status(code: number): DevMcpHttpResponse
  json(value: unknown): unknown
  on(event: "close", listener: () => void): void
}

export function hasValidBearerToken(header: string | string[] | undefined, token: string): boolean {
  const value = Array.isArray(header) ? header[0] : header
  const supplied = value?.match(/^Bearer\s+(.+)$/i)?.[1]
  if (!supplied) return false
  const actual = Buffer.from(supplied)
  const expected = Buffer.from(token)
  return actual.length === expected.length && timingSafeEqual(actual, expected)
}

const productMcpAuditDecisionSchema = z.enum([
  "allowed",
  "dispatch-started",
  "denied",
  "approval-required",
  "timed-out",
  "stale",
  "failed",
  "completed",
  "recovery-retryable",
  "recovery-unknown",
  "retry-authorized",
  "retry-consumed",
  "reconciled-completed",
  "reconciled-failed",
  "recovery-exhausted",
])

function result(data: unknown) {
  const text = JSON.stringify(data, null, 2)
  return { content: [{ type: "text" as const, text }], structuredContent: { result: data } }
}

function failure(error: unknown) {
  return {
    isError: true,
    content: [
      {
        type: "text" as const,
        text: JSON.stringify({ error: error instanceof Error ? error.message : String(error) }),
      },
    ],
  }
}

export function stage4Failure(error: unknown) {
  return failure(sanitizeStage4ControlError(error))
}

export function stage4OperationalFailure(error: unknown) {
  return failure(new Error(redactStage4ErrorMessage(error)))
}

const credentialIdSchema = z.enum(CREDENTIAL_IDS)
const credentialMetadataSchema = z
  .object({
    model: z.string().trim().min(1).max(200).optional(),
    baseUrl: z.string().trim().url().max(2_000).optional(),
  })
  .strict()
  .optional()
const customPermissionsSchema = z
  .object({
    schemaVersion: z.literal(CUSTOM_PERMISSION_SCHEMA_VERSION),
    projectWrite: z.boolean(),
    shell: z.boolean(),
    network: z.boolean(),
    git: z.boolean(),
    browser: z.boolean(),
    secrets: z.boolean(),
    subagents: z.boolean(),
    thirdPartyMcp: z.boolean(),
    productMcpRead: z.boolean(),
    productMcpWrite: z.boolean(),
    productMcpTier3: z.boolean(),
  })
  .strict()
const permissionModeSchema = z.enum(permissionModes)
const settingsTabSchema = z.enum([
  "profile",
  "appearance",
  "preferences",
  "permissions",
  "models",
  "api-providers",
  "voice",
  "skills",
  "agents",
  "mcp",
  "plugins",
  "worktrees",
  "projects",
  "usage",
  "debug",
  "beta",
  "future",
  "keyboard",
])
const customPermissionCapabilitySchema = z.enum([
  "projectWrite",
  "shell",
  "network",
  "git",
  "browser",
  "secrets",
  "subagents",
  "thirdPartyMcp",
  "productMcpRead",
  "productMcpWrite",
  "productMcpTier3",
])

function registerTools(server: McpServer): void {
  server.registerTool(
    "get_test_environment",
    {
      description: "Verify the live Flapstack Dev checkout, profile, database, and tool catalog.",
      inputSchema: {},
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => result(getTestEnvironment()),
  )
  server.registerTool(
    "get_harness_status",
    {
      description: "Inspect Codex and Claude readiness without returning credentials.",
      inputSchema: { probeCli: z.boolean().optional() },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ probeCli }) => result(await getHarnessStatusForRepo({ probeCli })),
  )
  server.registerTool(
    "get_provider_status",
    {
      description: "Inspect OpenRouter and NanoGPT readiness and cached model counts.",
      inputSchema: {},
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => result(await getProviderStatus()),
  )
  server.registerTool(
    "get_credential_status",
    {
      description: "Inspect managed credential status without returning plaintext.",
      inputSchema: { id: credentialIdSchema.optional() },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (input) => result(await getCredentialStatus(input)),
  )
  server.registerTool(
    "set_or_replace_credential",
    {
      description: "Write one managed credential. Plaintext is accepted but never returned.",
      inputSchema: {
        id: credentialIdSchema,
        secret: z
          .string()
          .min(1)
          .max(64 * 1024),
        metadata: credentialMetadataSchema,
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async (input) => {
      try {
        return result(await setOrReplaceCredential(input))
      } catch (error) {
        return failure(error)
      }
    },
  )
  server.registerTool(
    "migrate_legacy_credential",
    {
      description:
        "Attempt an acknowledged legacy credential migration. Plaintext is never returned.",
      inputSchema: {
        id: credentialIdSchema,
        legacyKey: z.enum([
          "onboarding:codex-api-key",
          "agents:openai-api-key",
          "agents:claude-custom-config",
        ]),
        secret: z
          .string()
          .min(1)
          .max(64 * 1024),
        expectedFingerprint: z.string().regex(/^[a-f0-9]{12}$/),
        metadata: credentialMetadataSchema,
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async (input) => {
      try {
        return result(await migrateLegacyCredential(input))
      } catch (error) {
        return failure(error)
      }
    },
  )
  server.registerTool(
    "remove_credential",
    {
      description: "Remove one managed credential and return status only.",
      inputSchema: { id: credentialIdSchema },
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    },
    async (input) => {
      try {
        return result(await removeCredential(input))
      } catch (error) {
        return failure(error)
      }
    },
  )
  server.registerTool(
    "get_settings_state",
    {
      description:
        "Inspect the Settings release registry, search results, provider scope, and stable targets.",
      inputSchema: {
        query: z.string().max(200).optional(),
        showDevelopment: z.boolean().optional(),
        availableProviders: z
          .array(
            z.enum([
              "claude",
              "codex",
              "cursor",
              "opencode",
              "openrouter",
              "nanogpt",
              "openai-voice",
            ]),
          )
          .optional(),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (input) => {
      const registry = getSettingsState(input)
      try {
        return result({
          ...registry,
          renderer: await getLiveSettingsState(),
          rendererWarning: null,
        })
      } catch (error) {
        return result({
          ...registry,
          renderer: null,
          rendererWarning: error instanceof Error ? error.message : "Live renderer unavailable",
        })
      }
    },
  )
  server.registerTool(
    "control_settings",
    {
      description: "Control the production Settings renderer and return its resulting live state.",
      inputSchema: {
        operation: z.enum(["open", "close", "navigate", "search", "select-project"]),
        tab: z.string().max(100).optional(),
        query: z.string().max(200).optional(),
        targetId: z.string().max(200).optional(),
        projectId: z.string().max(200).nullable().optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async (input) => {
      try {
        if (input.operation === "navigate" && !input.tab) {
          throw new Error("tab is required for navigate")
        }
        if (input.operation === "select-project" && input.projectId === undefined) {
          throw new Error("projectId is required for select-project; use null to clear")
        }
        return result(await controlSettings(input))
      } catch (error) {
        return failure(error)
      }
    },
  )
  server.registerTool(
    "get_settings_legacy_state",
    {
      description: "Inspect raw and release-effective legacy Settings state.",
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => {
      try {
        return result(await getLiveSettingsLegacyState())
      } catch (error) {
        return failure(error)
      }
    },
  )
  server.registerTool(
    "mutate_settings_legacy_state",
    {
      description: "Seed bounded legacy tab and quick-switch values in the live renderer.",
      inputSchema: {
        activeTab: settingsTabSchema.optional(),
        ctrlTabTarget: z.enum(["workspaces", "agents"]).optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async (input) => {
      try {
        if (input.activeTab === undefined && input.ctrlTabTarget === undefined) {
          throw new Error("At least one legacy Settings value is required")
        }
        return result(await mutateLiveSettingsLegacyState(input))
      } catch (error) {
        return failure(error)
      }
    },
  )
  server.registerTool(
    "get_visible_copy_search_state",
    {
      description:
        "Inspect bounded visible chat copy/search text without private tool or attachment payloads.",
      inputSchema: {
        subChatId: z.string().min(1),
        query: z.string().max(200).optional(),
        messageLimit: z.number().int().min(1).max(100).optional(),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (input) => {
      try {
        return result(getVisibleCopySearchState(input))
      } catch (error) {
        return failure(error)
      }
    },
  )
  server.registerTool(
    "select_test_chat",
    {
      description: "Select one active persisted test chat in the live renderer by exact IDs.",
      inputSchema: {
        chatId: z.string().min(1).max(200),
        subChatId: z.string().min(1).max(200),
        showOrchestration: z.boolean().optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async (input) => {
      try {
        const selection = resolveTestChatSelection(input)
        return result(
          await requestDevRendererControl(
            {
              command: "chat.select",
              ...selection,
              prepareStage6PerformanceProfile:
                !app.isPackaged && isStage6PerformanceProfile() ? true : undefined,
              showOrchestration: input.showOrchestration,
            },
            {
              timeoutMs: stage6PerformanceRendererSelectionTimeoutMs(),
            },
          ),
        )
      } catch (error) {
        return failure(error)
      }
    },
  )
  server.registerTool(
    "copy_test_chat_history",
    {
      description:
        "Exercise active-header or sidebar-menu full-history copy for one persisted test chat.",
      inputSchema: {
        chatId: z.string().min(1).max(200),
        subChatId: z.string().min(1).max(200),
        source: z.enum(["active-header", "sidebar-menu"]),
        expectedText: z.string().min(1).max(200),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async (input) => {
      try {
        const selection = resolveTestChatSelection(input)
        return result(
          await requestDevRendererControl({
            command: "chat.copy",
            chatId: selection.chatId,
            source: input.source,
            expectedText: input.expectedText,
          }),
        )
      } catch (error) {
        return failure(error)
      }
    },
  )
  server.registerTool(
    "get_renderer_orchestration_state",
    {
      description:
        "Inspect bounded visible task-card, lineage-control, and selection state in the live renderer.",
      inputSchema: { taskId: z.string().min(1).max(200) },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (input) => {
      try {
        return result(await requestDevRendererControl({ command: "orchestration.get", ...input }))
      } catch (error) {
        return failure(error)
      }
    },
  )
  server.registerTool(
    "control_electron_performance_measurement",
    {
      description:
        "Control fixed renderer-owned Stage 6 Electron measurement markers. This returns an observer interval and internally captured build identity, not a budget verdict.",
      inputSchema: {
        budgetId: z
          .string()
          .min(1)
          .max(160)
          .refine((value) => {
            try {
              getStage6ElectronMeasurementContract(value)
              return true
            } catch {
              return false
            }
          }, "Unknown Stage 6 Electron performance budget"),
        action: z.enum([
          "observe-cold-shell-ready",
          "observe-warm-shell-ready",
          "open-first-use",
          "open-warm-first-use",
          "dispatch-input-probe",
          "observe-animation-frames",
          "observe-long-tasks",
          "render-long-chat-fixture",
          "search-large-fixture",
          "dispatch-grid-input-probe",
        ]),
        operation: z.enum(STAGE6_ELECTRON_MEASUREMENT_OPERATIONS),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async (input) => {
      try {
        return result(await controlElectronPerformanceMeasurement(input))
      } catch (error) {
        return failure(error)
      }
    },
  )
  server.registerTool(
    "provision_stage6_performance_fixture",
    {
      description:
        "Provision and select an isolated Stage 6 product transcript fixture at a fixed cardinality.",
      inputSchema: {
        messageCount: z.union([z.literal(1), z.literal(200)]),
        paneCount: z.union([z.literal(1), z.literal(4)]),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async (input) => {
      try {
        return result(provisionStage6PerformanceFixture(input))
      } catch (error) {
        return failure(error)
      }
    },
  )
  server.registerTool(
    "get_shortcut_state",
    {
      description:
        "Inspect the live renderer shortcut inventory, resolved bindings, and diagnostics.",
      inputSchema: { platform: z.enum(["darwin", "win32", "linux"]).optional() },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (input) =>
      result(await requestDevRendererControl({ command: "shortcuts.get", ...input })),
  )
  server.registerTool(
    "mutate_shortcut_binding",
    {
      description: "Set or reset live shortcut preferences through the production renderer store.",
      inputSchema: {
        operation: z.enum(["set", "reset", "reset-all"]),
        actionId: z.string().min(1).max(100).optional(),
        hotkey: z.string().min(1).max(100).optional(),
        platform: z.enum(["darwin", "win32", "linux"]).optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async (input) => {
      try {
        return result(await requestDevRendererControl({ command: "shortcuts.mutate", ...input }))
      } catch (error) {
        return failure(error)
      }
    },
  )
  server.registerTool(
    "list_provider_extensions",
    {
      description:
        "List provider-scoped extension identities and capabilities without returning extension content.",
      inputSchema: { projectId: z.string().min(1).optional() },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (input) => {
      try {
        return result(await listRegisteredProviderExtensions(input))
      } catch (error) {
        return failure(error)
      }
    },
  )
  server.registerTool(
    "list_test_targets",
    {
      description: "List projects, chats, provider configuration, and recent message counts.",
      inputSchema: {},
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => result(listTestTargets()),
  )
  server.registerTool(
    "get_chat_state",
    {
      description: "Inspect one compact transcript, its recent runs, tools, and approvals.",
      inputSchema: {
        subChatId: z.string().min(1),
        messageLimit: z.number().int().min(1).max(100).optional(),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (input) => result(getChatState(input)),
  )
  server.registerTool(
    "get_run_state",
    {
      description: "Inspect one persisted run. Request status or timings to omit transcript data.",
      inputSchema: {
        runId: z.string().min(1),
        detail: z.enum(["status", "timings"]).optional(),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (input) => result(getRunState(input)),
  )
  server.registerTool(
    "get_reasoning_timer_state",
    {
      description: "Inspect the authoritative start, elapsed duration, and label for one run.",
      inputSchema: {
        runId: z.string().min(1),
        nowMs: z.number().int().nonnegative().optional(),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (input) => result(getReasoningTimerState(input)),
  )
  server.registerTool(
    "get_voice_state",
    {
      description:
        "Inspect bounded production Voice settings, adapter readiness, models, and history counts.",
      inputSchema: {},
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => result(await getVoiceState()),
  )
  server.registerTool(
    "control_voice_settings",
    {
      description: "Update bounded production Voice preferences without synthetic UI input.",
      inputSchema: {
        sttAdapterId: z.enum(["local-parakeet", "local-whisper"]).optional(),
        retainDictationAudio: z.boolean().optional(),
        sttModelUnloadMinutes: z.number().int().min(1).max(60).optional(),
        whisperModelId: z.enum(["tiny", "base", "small"]).optional(),
        ttsAdapterId: z.enum(["kokoro", "native-os"]).optional(),
        voiceId: z.string().max(500).nullable().optional(),
        voiceByTtsAdapterId: z
          .record(z.string().max(100), z.string().max(500).nullable())
          .optional(),
        rate: z.number().min(0.5).max(2).optional(),
        preferOffline: z.boolean().optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async (input) => result(controlVoiceSettings(input)),
  )
  server.registerTool(
    "create_voice_ui_fixture",
    {
      description: "Create one sanitized local Voice History row with a silent WAV.",
      inputSchema: {},
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async () => result(await createVoiceUiFixture()),
  )
  server.registerTool(
    "cleanup_voice_ui_fixture",
    {
      description: "Delete one exact sanitized Stage 3 Voice History fixture.",
      inputSchema: { id: z.string().min(1).max(200) },
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    },
    async (input) => {
      try {
        return result(await cleanupVoiceUiFixture(input))
      } catch (error) {
        return failure(error)
      }
    },
  )
  server.registerTool(
    "get_renderer_voice_ui_state",
    {
      description: "Inspect bounded Voice settings and one exact sanitized fixture row.",
      inputSchema: { historyId: z.string().min(1).max(200) },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (input) => {
      try {
        return result(await getRendererVoiceUiState(input))
      } catch (error) {
        return failure(error)
      }
    },
  )
  server.registerTool(
    "control_renderer_voice_ui",
    {
      description: "Exercise bounded Voice settings, history, preview, and stop controls.",
      inputSchema: {
        operation: z.enum([
          "open",
          "search",
          "copy-history",
          "play-history",
          "insert-history",
          "delete-history",
          "preview",
          "stop",
          "set-stt",
          "set-tts",
          "set-rate",
        ]),
        value: z.string().max(500).optional(),
        historyId: z.string().min(1).max(200).optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    },
    async (input) => {
      try {
        return result(await controlRendererVoiceUi(input))
      } catch (error) {
        return failure(error)
      }
    },
  )
  server.registerTool(
    "get_usage_state",
    {
      description:
        "Inspect redacted Usage settings, provider states, current samples, and daemon health.",
      inputSchema: {},
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => result(await getUsageState()),
  )
  server.registerTool(
    "refresh_usage_state",
    {
      description: "Run the production Usage refresh with saved credentials only.",
      inputSchema: {
        providerId: z.enum(["codex", "anthropic", "cursor", "openrouter", "nanogpt"]).optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    },
    async (input) => result(await refreshUsageState(input)),
  )
  server.registerTool(
    "create_usage_ui_fixture",
    {
      description: "Create sanitized Usage cards, history, paging, alert, and limitation rows.",
      inputSchema: {},
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async () => result(await createUsageUiFixture()),
  )
  server.registerTool(
    "cleanup_usage_ui_fixture",
    {
      description: "Delete only the sanitized Stage 3 Usage UI fixture rows.",
      inputSchema: {},
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    },
    async () => result(cleanupUsageUiFixture()),
  )
  server.registerTool(
    "get_renderer_usage_ui_state",
    {
      description: "Inspect bounded provider filters, history controls, paging, and row counts.",
      inputSchema: {},
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => result(await getRendererUsageUiState()),
  )
  server.registerTool(
    "control_renderer_usage_ui",
    {
      description: "Exercise enumerated provider, history, monitoring, and paging controls.",
      inputSchema: {
        operation: z.enum([
          "open",
          "select-provider",
          "set-scope",
          "set-history-mode",
          "set-history-range",
          "open-monitoring",
          "show-all",
          "scroll-to",
        ]),
        value: z.string().min(1).max(100).optional(),
        target: z.enum(["provider-states", "alerts", "samples", "cycles"]).optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async (input) => {
      try {
        return result(await controlRendererUsageUi(input))
      } catch (error) {
        return failure(error)
      }
    },
  )
  server.registerTool(
    "get_run_change_state",
    {
      description: "Inspect one stored run change set and optional historical review diff.",
      inputSchema: {
        runId: z.string().min(1),
        includeReview: z.boolean().optional(),
        filePath: z.string().min(1).max(4_096).optional(),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (input) => {
      try {
        return result(await getRunChangeState(input))
      } catch (error) {
        return failure(error)
      }
    },
  )
  server.registerTool(
    "undo_run_change",
    {
      description: "Undo one stored run change set through the conflict-safe production service.",
      inputSchema: { runId: z.string().min(1) },
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    },
    async (input) => {
      try {
        return result(await undoRunChange(input))
      } catch (error) {
        return failure(error)
      }
    },
  )
  server.registerTool(
    "create_carryover_run_fixture",
    {
      description:
        "Create an isolated temp Git repository with a two-file run, visible reasoning fixture, and optional later edit.",
      inputSchema: { laterEdit: z.enum(["none", "non-overlap", "overlap"]).optional() },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async (input) => {
      try {
        return result(await createCarryoverRunFixture(input))
      } catch (error) {
        return failure(error)
      }
    },
  )
  server.registerTool(
    "get_carryover_run_fixture_files",
    {
      description: "Read only alpha.txt and beta.txt from an isolated carryover fixture.",
      inputSchema: { projectId: z.string().min(1) },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (input) => {
      try {
        return result(await getCarryoverRunFixtureFiles(input))
      } catch (error) {
        return failure(error)
      }
    },
  )
  server.registerTool(
    "cleanup_carryover_run_fixture",
    {
      description: "Delete one isolated carryover fixture and its temp Git repository.",
      inputSchema: { projectId: z.string().min(1) },
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    },
    async (input) => {
      try {
        return result(await cleanupCarryoverRunFixture(input))
      } catch (error) {
        return failure(error)
      }
    },
  )
  server.registerTool(
    "get_renderer_carryover_state",
    {
      description: "Inspect bounded live Voice, Usage, reasoning, or run-change renderer state.",
      inputSchema: {
        surface: z.enum(["voice", "usage", "reasoning", "run-change"]),
        runId: z.string().min(1).max(200).optional(),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (input) => {
      try {
        return result(await requestDevRendererControl({ command: "carryover.get", ...input }))
      } catch (error) {
        return failure(error)
      }
    },
  )
  server.registerTool(
    "control_renderer_carryover",
    {
      description: "Control an enumerated live reasoning or run-change disclosure action.",
      inputSchema: {
        surface: z.enum(["reasoning", "run-change"]),
        operation: z.enum(["toggle", "open-review", "show-all", "undo"]),
        runId: z.string().min(1).max(200).optional(),
        index: z.number().int().min(0).max(100).optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async (input) => {
      try {
        return result(await requestDevRendererControl({ command: "carryover.control", ...input }))
      } catch (error) {
        return failure(error)
      }
    },
  )
  server.registerTool(
    "list_pending_approvals",
    {
      description: "List pending OpenRouter or NanoGPT permission requests.",
      inputSchema: { runId: z.string().min(1).optional() },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (input) => result(listPendingApprovals(input)),
  )
  server.registerTool(
    "get_opencode_logs",
    {
      description: "Read bounded redacted provider-runtime logs for diagnosis.",
      inputSchema: {
        sessionId: z.string().min(1).optional(),
        maxLines: z.number().int().min(1).max(500).optional(),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (input) => result(getOpencodeLogs(input)),
  )
  server.registerTool(
    "prepare_product_mcp_caller",
    {
      description: "Create an isolated global Codex or Claude caller fixture with exposure off.",
      inputSchema: {
        harness: z.enum(["codex", "claude"]),
        name: z.string().trim().min(1).max(200).optional(),
        repoPath: z.string().min(1).optional(),
        permissionMode: z
          .enum(["read-only", "ask-before-edits", "auto-edit-project-only", "full-access"])
          .optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async (input) => {
      try {
        return result(prepareProductMcpCaller(input))
      } catch (error) {
        return failure(error)
      }
    },
  )
  server.registerTool(
    "set_product_mcp_exposure",
    {
      description: "Enable or disable product MCP for one isolated test caller chat.",
      inputSchema: { chatId: z.string().min(1), enabled: z.boolean() },
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    },
    async (input) => {
      try {
        return result(setProductMcpTestExposure(input))
      } catch (error) {
        return failure(error)
      }
    },
  )
  server.registerTool(
    "start_product_mcp_call",
    {
      description: "Start one real product stdio call and return immediately with a pollable ID.",
      inputSchema: {
        chatId: z.string().min(1),
        runId: z.string().min(1),
        toolName: z.string().min(1).max(200),
        arguments: z.record(z.string(), z.unknown()).optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
    },
    async (input) => {
      try {
        return result(startProductMcpTestCall(input))
      } catch (error) {
        return failure(error)
      }
    },
  )
  server.registerTool(
    "get_product_mcp_call",
    {
      description: "Read one bounded product stdio test-call result.",
      inputSchema: { callId: z.string().min(1) },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (input) => {
      try {
        return result(getProductMcpTestCall(input))
      } catch (error) {
        return failure(error)
      }
    },
  )
  server.registerTool(
    "reply_product_mcp_approval",
    {
      description: "Resolve one pending product MCP test approval exactly once.",
      inputSchema: {
        approvalId: z.string().min(1),
        decision: z.enum(["approve", "deny"]),
        grantSession: z.boolean().optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    },
    async (input) => result(replyProductMcpApproval(input)),
  )
  server.registerTool(
    "get_product_mcp_state",
    {
      description: "Read exposure, approvals, audit, lineage, and run state for one caller.",
      inputSchema: {
        chatId: z.string().min(1),
        toolName: z.string().trim().min(1).max(200).optional(),
        decision: productMcpAuditDecisionSchema.optional(),
        from: z.string().datetime().optional(),
        to: z.string().datetime().optional(),
        cursor: z.string().min(1).max(512).optional(),
        limit: z.number().int().min(1).max(100).optional(),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (input) => {
      try {
        return result(getProductMcpState(input))
      } catch (error) {
        return failure(error)
      }
    },
  )
  server.registerTool(
    "get_product_mcp_renderer_state",
    {
      description: "Read bounded live renderer state for one isolated product-MCP caller.",
      inputSchema: { chatId: z.string().min(1).max(200) },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (input) => {
      try {
        return result(await getProductMcpRendererState(input))
      } catch (error) {
        return failure(error)
      }
    },
  )
  server.registerTool(
    "control_product_mcp_renderer",
    {
      description: "Open or close audit history for one isolated product-MCP caller renderer.",
      inputSchema: {
        chatId: z.string().min(1).max(200),
        operation: z.enum(["open-audit", "close-audit"]),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async (input) => {
      try {
        return result(await controlProductMcpRenderer(input))
      } catch (error) {
        return failure(error)
      }
    },
  )
  server.registerTool(
    "manage_product_mcp_recovery",
    {
      description: "List or explicitly resolve terminal-audit recovery claims.",
      inputSchema: {
        chatId: z.string().min(1),
        action: z.enum(["list", "authorize-retry", "reconcile-completed", "reconcile-failed"]),
        invocationId: z.string().min(1).max(256).optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    },
    async (input) => {
      try {
        return result(manageProductMcpRecovery(input))
      } catch (error) {
        return failure(error)
      }
    },
  )
  server.registerTool(
    "cleanup_product_mcp_caller",
    {
      description: "Cancel and archive one isolated product-MCP caller fixture after testing.",
      inputSchema: { chatId: z.string().min(1) },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async (input) => {
      try {
        return result(cleanupProductMcpCaller(input))
      } catch (error) {
        return failure(error)
      }
    },
  )
  server.registerTool(
    "cancel_product_mcp_child_run",
    {
      description: "Cancel one pending or active spawned child owned by an isolated MCP caller.",
      inputSchema: {
        chatId: z.string().min(1).max(200),
        childChatId: z.string().min(1).max(200),
        runId: z.string().min(1).max(200),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    },
    async (input) => {
      try {
        return result(await cancelProductMcpChildRun(input))
      } catch (error) {
        return failure(error)
      }
    },
  )
  server.registerTool(
    "list_agent_input_requests",
    {
      description: "List live provider-neutral input requests without hidden provider data.",
      inputSchema: { chatId: z.string().min(1).optional() },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (input) => result(listAgentInputRequests(input)),
  )
  server.registerTool(
    "get_renderer_agent_input_state",
    {
      description: "Inspect active renderer question ownership and dialog visibility.",
      inputSchema: { subChatId: z.string().min(1).optional() },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (input) => result(getRendererAgentInputState(input)),
  )
  server.registerTool(
    "get_renderer_agent_input_navigation_state",
    {
      description: "Inspect selected chat and bounded background-input badge counts.",
      inputSchema: {},
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => result(await getRendererAgentInputNavigationState()),
  )
  server.registerTool(
    "navigate_agent_input_notification",
    {
      description: "Navigate through the exact notification-click event for one pending request.",
      inputSchema: { requestId: z.string().min(1).max(200) },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async (input) => {
      try {
        return result(navigateAgentInputNotification(input))
      } catch (error) {
        return failure(error)
      }
    },
  )
  server.registerTool(
    "capture_test_renderer",
    {
      description: "Capture the current bounded Stage 3 test renderer to a mode-0600 local PNG.",
      inputSchema: { chatId: z.string().min(1).max(200) },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async (input) => {
      try {
        return result(await captureTestRenderer(input))
      } catch (error) {
        return failure(error)
      }
    },
  )
  server.registerTool(
    "cleanup_test_renderer_capture",
    {
      description: "Delete one exact temporary renderer capture created by this process.",
      inputSchema: { captureId: z.string().uuid() },
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    },
    async (input) => result(cleanupTestRendererCapture(input)),
  )
  server.registerTool(
    "ensure_test_project",
    {
      description: "Register or restore this development checkout as a local test project.",
      inputSchema: { name: z.string().min(1).max(200).optional() },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async (input) => {
      try {
        return result(ensureTestProject(input))
      } catch (error) {
        return failure(error)
      }
    },
  )
  server.registerTool(
    "archive_test_project",
    {
      description: "Reversibly archive an idle test project for this development checkout.",
      inputSchema: { projectId: z.string().min(1) },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async (input) => {
      try {
        return result(archiveTestProject(input))
      } catch (error) {
        return failure(error)
      }
    },
  )
  server.registerTool(
    "create_test_chat",
    {
      description: "Create one local Cursor, OpenRouter, or NanoGPT project test chat.",
      inputSchema: {
        projectId: z.string().min(1),
        name: z.string().min(1).max(200),
        provider: z.enum(["cursor-agent", "openrouter", "nanogpt"]),
        model: z.string().min(1),
        permissionMode: z
          .enum([
            "read-only",
            "ask-before-edits",
            "auto-edit-project-only",
            "full-access",
            "custom",
          ])
          .optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async (input) => {
      try {
        return result(createTestChat(input))
      } catch (error) {
        return failure(error)
      }
    },
  )
  server.registerTool(
    "open_test_chat",
    {
      description: "Select one existing test chat in the live renderer.",
      inputSchema: { chatId: z.string().min(1) },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async (input) => {
      try {
        return result(openTestChat(input))
      } catch (error) {
        return failure(error)
      }
    },
  )
  server.registerTool(
    "create_test_orchestration_fixture",
    {
      description:
        "Create a read-only Codex or Claude project-chat fixture for orchestration testing.",
      inputSchema: {
        projectPath: z.never().optional(),
        projectId: z.never().optional(),
        projectName: z.never().optional(),
        chatName: z.string().min(1).max(200).optional(),
        harness: z.enum(["codex", "claude-code"]).optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async (input) => {
      try {
        return result(createTestOrchestrationFixture(input))
      } catch (error) {
        return failure(error)
      }
    },
  )
  server.registerTool(
    "create_test_orchestration",
    {
      description: "Create or attach a durable test orchestration through production services.",
      inputSchema: {
        request: z.record(z.string(), z.unknown()),
        deferScheduling: z.boolean().optional(),
        stage4FixtureHandle: z.string().min(1).optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async ({ request, deferScheduling, stage4FixtureHandle }) => {
      try {
        return result(createTestOrchestration(request, { deferScheduling, stage4FixtureHandle }))
      } catch (error) {
        return failure(error)
      }
    },
  )
  server.registerTool(
    "get_test_orchestration",
    {
      description: "Read one durable test orchestration overview and lineage.",
      inputSchema: { taskId: z.string().min(1) },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (input) => {
      try {
        return result(getTestOrchestration(input))
      } catch (error) {
        return failure(error)
      }
    },
  )
  server.registerTool(
    "mutate_test_orchestration",
    {
      description: "Tick, control, progress, retry, replace, or add a test orchestration worker.",
      inputSchema: {
        taskId: z.string().min(1),
        action: z.enum([
          "tick",
          "pause",
          "resume",
          "stop",
          "retry",
          "replace",
          "add",
          "progress",
          "archive",
        ]),
        agentId: z.string().min(1).optional(),
        payload: z.record(z.string(), z.unknown()).optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async (input) => {
      try {
        return result(mutateTestOrchestration(input))
      } catch (error) {
        return failure(error)
      }
    },
  )
  server.registerTool(
    "get_stage4_operational_state",
    {
      description: "Inspect redacted production state for one Stage 4 operational feature family.",
      inputSchema: {
        domain: z.enum([
          "skills-hooks",
          "project-vaults",
          "saved-workspaces",
          "automations",
          "local-models",
          "usage-limits",
          "portability",
          "planning",
        ]),
        projectId: z.string().min(1).max(200).optional(),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (input) => {
      try {
        return result(await getStage4OperationalState(input))
      } catch (error) {
        return stage4OperationalFailure(error)
      }
    },
  )
  server.registerTool(
    "mutate_stage4_operational_state",
    {
      description:
        "Exercise one bounded Stage 4 production mutation through a strict action allowlist.",
      inputSchema: {
        action: z.enum(STAGE4_OPERATIONAL_ACTIONS),
        payload: z.record(z.string(), z.unknown()).optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    },
    async (input) => {
      try {
        return result(await mutateStage4OperationalState(input))
      } catch (error) {
        return stage4OperationalFailure(error)
      }
    },
  )
  server.registerTool(
    "cleanup_stage4_owned_runtime_profiles",
    {
      description:
        "Recover and clean every persisted Runtime/Profile test fixture owned by this Dev profile without accepting raw IDs.",
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    },
    async () => {
      try {
        return result(await cleanupOwnedStage4RuntimeProfiles())
      } catch (error) {
        return stage4Failure(error)
      }
    },
  )
  server.registerTool(
    "get_stage4_runtime_state",
    {
      description:
        "Inspect production Runtime defaults, chat resolution diagnostics, and durable activity.",
      inputSchema: {
        fixtureHandle: z.string().trim().min(1).max(200),
        activityRunHandle: z.string().trim().min(1).max(200).optional(),
        activityLimit: z.number().int().min(1).max(500).optional(),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (input) => {
      try {
        return result(getStage4RuntimeState(input))
      } catch (error) {
        return stage4Failure(error)
      }
    },
  )
  server.registerTool(
    "mutate_stage4_runtime",
    {
      description:
        "Exercise production Runtime defaults, chat lifecycle, and deterministic activity fixtures.",
      inputSchema: {
        action: z.enum(STAGE4_RUNTIME_MUTATION_ACTIONS),
        payload: z.record(z.string(), z.unknown()),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    },
    async (input) => {
      try {
        return result(mutateStage4Runtime(input))
      } catch (error) {
        return stage4Failure(error)
      }
    },
  )
  server.registerTool(
    "get_stage4_profile_state",
    {
      description:
        "Inspect production Agent Profiles, resolution, workflow bindings, and standalone previews.",
      inputSchema: {
        action: z.enum(STAGE4_PROFILE_READ_ACTIONS),
        payload: z.record(z.string(), z.unknown()),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (input) => {
      try {
        return result(getStage4ProfileState(input))
      } catch (error) {
        return stage4Failure(error)
      }
    },
  )
  server.registerTool(
    "mutate_stage4_profile",
    {
      description:
        "Exercise bounded production Agent Profile lifecycle, portability, binding, and launch paths.",
      inputSchema: {
        action: z.enum(STAGE4_PROFILE_MUTATION_ACTIONS),
        payload: z.record(z.string(), z.unknown()),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    },
    async (input) => {
      try {
        return result(await mutateStage4Profile(input))
      } catch (error) {
        return stage4Failure(error)
      }
    },
  )
  server.registerTool(
    "archive_test_task",
    {
      description: "Reversibly archive one test task and every idle linked chat.",
      inputSchema: { taskId: z.string().min(1) },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async (input) => {
      try {
        return result(archiveTestTask(input))
      } catch (error) {
        return failure(error)
      }
    },
  )
  server.registerTool(
    "archive_test_chat",
    {
      description: "Reversibly archive one idle test chat without deleting history.",
      inputSchema: { chatId: z.string().min(1) },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async (input) => {
      try {
        return result(archiveTestChat(input))
      } catch (error) {
        return failure(error)
      }
    },
  )
  server.registerTool(
    "send_test_prompt",
    {
      description:
        "Append one bounded database-only visible test prompt without launching a provider run.",
      inputSchema: {
        subChatId: z.string().min(1),
        prompt: z.string().trim().min(1).max(20_000),
        noEdit: z.boolean().optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async (input) => {
      try {
        return result(sendTestPrompt(input))
      } catch (error) {
        return failure(error)
      }
    },
  )
  server.registerTool(
    "mutate_project_provider_extension",
    {
      description:
        "Create, update, or delete one project-scoped provider extension through the production adapter.",
      inputSchema: {
        operation: z.enum(["create", "update", "delete"]),
        provider: z.enum(["claude", "codex", "cursor", "opencode"]),
        kind: z.enum(["skill", "command", "plugin", "custom-agent", "mcp"]),
        projectId: z.string().min(1),
        sourceId: z.string().min(1).optional(),
        name: z.string().min(1).max(64),
        description: z.string().max(1_024).optional(),
        content: z.string().max(1_000_000).optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async (input) => {
      try {
        return result(await mutateRegisteredProjectProviderExtension(input))
      } catch (error) {
        return failure(error)
      }
    },
  )
  server.registerTool(
    "get_permission_state",
    {
      description: "Inspect permission defaults and optional exact chat custom capabilities.",
      inputSchema: { chatId: z.string().min(1).optional() },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (input) => {
      try {
        return result(await getPermissionState(input))
      } catch (error) {
        return failure(error)
      }
    },
  )
  server.registerTool(
    "set_permission_default",
    {
      description: "Set the global permission default with explicit custom capabilities.",
      inputSchema: {
        mode: permissionModeSchema,
        customPermissions: customPermissionsSchema.optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async (input) => {
      try {
        return result(await setPermissionDefault(input))
      } catch (error) {
        return failure(error)
      }
    },
  )
  server.registerTool(
    "set_permission_change_behavior",
    {
      description: "Set the persisted permission-change behavior.",
      inputSchema: { behavior: z.enum(["ask", "current-chat", "all-chats"]) },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async (input) => {
      try {
        return result(await setPermissionChangeBehavior(input))
      } catch (error) {
        return failure(error)
      }
    },
  )
  server.registerTool(
    "set_chat_permission",
    {
      description: "Set one chat or all chats permission state through production persistence.",
      inputSchema: {
        chatId: z.string().min(1),
        mode: permissionModeSchema,
        scope: z.enum(["all-chats", "current-chat"]).optional(),
        rememberBehavior: z.enum(["ask", "current-chat", "all-chats"]).optional(),
        customPermissions: customPermissionsSchema.optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async (input) => {
      try {
        return result(await setChatPermission(input))
      } catch (error) {
        return failure(error)
      }
    },
  )
  server.registerTool(
    "preview_permission",
    {
      description:
        "Preview an exact harness mapping; cwd derives only from an optional persisted chat.",
      inputSchema: {
        harness: z.enum(["claude-code", "codex", "cursor-agent", "openrouter", "nanogpt"]),
        mode: permissionModeSchema,
        chatMode: z.enum(CHAT_MODES).optional(),
        chatId: z.string().min(1).optional(),
        customPermissions: customPermissionsSchema.optional(),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (input) => {
      try {
        return result(await previewPermission(input))
      } catch (error) {
        return failure(error)
      }
    },
  )
  server.registerTool(
    "get_permission_ui_state",
    {
      description: "Inspect the active chat permission selector and confirmation state.",
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => {
      try {
        return result(await getPermissionUiState())
      } catch (error) {
        return failure(error)
      }
    },
  )
  server.registerTool(
    "control_permission_ui",
    {
      description: "Drive the active permission selector and confirmation through typed actions.",
      inputSchema: {
        operation: z.enum([
          "select-mode",
          "set-scope",
          "set-remember",
          "set-custom-capability",
          "set-custom-reviewed",
          "apply",
          "cancel",
        ]),
        mode: permissionModeSchema.optional(),
        scope: z.enum(["all-chats", "current-chat"]).optional(),
        enabled: z.boolean().optional(),
        capability: customPermissionCapabilitySchema.optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async (input) => {
      try {
        if (input.operation === "select-mode" && input.mode === undefined) {
          throw new Error("select-mode requires mode")
        }
        if (input.operation === "set-scope" && input.scope === undefined) {
          throw new Error("set-scope requires scope")
        }
        if (
          (input.operation === "set-remember" || input.operation === "set-custom-reviewed") &&
          input.enabled === undefined
        ) {
          throw new Error(`${input.operation} requires enabled`)
        }
        if (
          input.operation === "set-custom-capability" &&
          (input.capability === undefined || input.enabled === undefined)
        ) {
          throw new Error("set-custom-capability requires capability and enabled")
        }
        return result(await controlPermissionUi(input))
      } catch (error) {
        return failure(error)
      }
    },
  )
  server.registerTool(
    "launch_test_run",
    {
      description:
        "Launch a real Cursor, OpenRouter, or NanoGPT run through Flapstack persistence.",
      inputSchema: {
        subChatId: z.string().min(1),
        prompt: z.string().min(1).max(20_000),
        provider: z.enum(["cursor-agent", "openrouter", "nanogpt"]).optional(),
        model: z.string().min(1).optional(),
        cwd: z.string().min(1).optional(),
        reasoningEnabled: z.boolean().optional(),
        reasoningEffort: z.enum(["minimal", "low", "medium", "high", "xhigh"]).optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    },
    async (input) => {
      try {
        return result(await launchTestRun(input))
      } catch (error) {
        return failure(error)
      }
    },
  )
  server.registerTool(
    "launch_harness_test_run",
    {
      description: "Launch a real Codex or Claude run rooted to its persisted test project.",
      inputSchema: {
        subChatId: z.string().min(1),
        prompt: z.string().min(1).max(20_000),
        harness: z.enum(["codex", "claude-code"]).optional(),
        model: z.string().min(1).max(500).optional(),
        reasoningEffort: z.enum(["minimal", "low", "medium", "high", "xhigh"]).optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    },
    async (input) => {
      try {
        return result(await launchHarnessTestRun(input))
      } catch (error) {
        return failure(error)
      }
    },
  )
  server.registerTool(
    "list_codex_permission_requests",
    {
      description: "List redacted pending Codex ACP permission requests.",
      inputSchema: { runId: z.string().min(1).optional() },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (input) => result(listCodexPermissionRequests(input)),
  )
  server.registerTool(
    "reply_codex_permission_request",
    {
      description: "Resolve one Codex ACP permission request with an exact advertised option.",
      inputSchema: { requestId: z.string().min(1), optionId: z.string().min(1).max(500) },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async (input) => result(replyCodexPermissionRequest(input)),
  )
  server.registerTool(
    "inject_agent_input_request",
    {
      description: "Inject a bounded provider-neutral input request into one live test chat.",
      inputSchema: {
        subChatId: z.string().min(1),
        harness: z.enum([
          "claude-code",
          "codex",
          "cursor-agent",
          "openrouter",
          "nanogpt",
          "local",
          "custom",
        ]),
        model: z.string().min(1).optional(),
        timeoutMs: z.number().int().min(1_000).max(300_000).optional(),
        questions: z
          .array(
            z.object({
              question: z.string().min(1).max(2_000),
              header: z.string().min(1).max(120).optional(),
              options: z
                .array(
                  z.object({
                    label: z.string().min(1).max(200),
                    description: z.string().min(1).max(500).optional(),
                  }),
                )
                .max(12)
                .optional(),
              multiSelect: z.boolean().optional(),
              allowCustom: z.boolean().optional(),
            }),
          )
          .min(1)
          .max(8),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async (input) => {
      try {
        return result(injectAgentInputRequest(input))
      } catch (error) {
        return failure(error)
      }
    },
  )
  server.registerTool(
    "reply_agent_input_request",
    {
      description: "Answer, skip, or cancel one injected provider-neutral input request.",
      inputSchema: {
        requestId: z.string().min(1),
        action: z.enum(["answer", "skip", "cancel"]),
        mode: z.enum(["structured", "chat"]).optional(),
        answers: z.record(z.string(), z.array(z.string().min(1).max(4_000)).min(1)).optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async (input) => {
      try {
        return result(replyAgentInputRequest(input))
      } catch (error) {
        return failure(error)
      }
    },
  )
  server.registerTool(
    "reply_approval",
    {
      description: "Reply once to a pending provider permission request.",
      inputSchema: {
        requestId: z.string().min(1),
        reply: z.enum(["once", "always", "reject"]),
        message: z.string().max(2_000).optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async (input) => result(replyApproval(input)),
  )
  server.registerTool(
    "cancel_run",
    {
      description: "Cancel a matching active OpenRouter or NanoGPT run.",
      inputSchema: { subChatId: z.string().min(1), runId: z.string().min(1) },
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    },
    async (input) => result(cancelRun(input)),
  )
  server.registerTool(
    "wait_for_run",
    {
      description: "Wait for one run to finish, bounded to five minutes.",
      inputSchema: {
        runId: z.string().min(1),
        timeoutMs: z.number().int().min(100).max(300_000).optional(),
        pollMs: z.number().int().min(100).max(10_000).optional(),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (input) => result(await waitForRunState(input)),
  )
}

function createServer(): McpServer {
  const server = new McpServer({ name: "flapstack-dev-test-control", version: "1.0.0" })
  registerTools(server)
  return server
}

export async function startDevMcpServer(input: {
  enabled: boolean
  userDataPath: string
  checkout: string
  profile: string
  rendererUrl?: string
  pid?: number
}): Promise<DevMcpServerHandle | null> {
  if (!input.enabled) return null

  configureStage4OwnershipJournal(input.userDataPath)
  cleanupAllTestRendererCaptures()

  const token = randomBytes(32).toString("base64url")
  const expressApp = createMcpExpressApp({
    host: "127.0.0.1",
    allowedHosts: ["127.0.0.1", "localhost"],
  })
  expressApp.use((request: DevMcpHttpRequest, response: DevMcpHttpResponse, next: () => void) => {
    if (!hasValidBearerToken(request.headers.authorization, token)) {
      response.status(401).json({ error: "Unauthorized" })
      return
    }
    next()
  })
  expressApp.post("/mcp", async (request: DevMcpHttpRequest, response: DevMcpHttpResponse) => {
    const server = createServer()
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined })
    try {
      await server.connect(transport)
      await transport.handleRequest(
        request as Parameters<typeof transport.handleRequest>[0],
        response as unknown as Parameters<typeof transport.handleRequest>[1],
        request.body,
      )
      response.on("close", () => {
        transport.close().catch(() => {
          console.warn("[dev-mcp] Could not close the request transport.")
        })
        server.close().catch(() => {
          console.warn("[dev-mcp] Could not close the request server.")
        })
      })
    } catch (error) {
      console.error("[dev-mcp] Request failed", error)
      if (!response.headersSent) response.status(500).json({ error: "Internal MCP error" })
    }
  })
  expressApp.get("/mcp", (_request: DevMcpHttpRequest, response: DevMcpHttpResponse) =>
    response.status(405).json({ error: "POST only" }),
  )
  expressApp.delete("/mcp", (_request: DevMcpHttpRequest, response: DevMcpHttpResponse) =>
    response.status(405).json({ error: "POST only" }),
  )

  const httpServer = await new Promise<HttpServer>((resolve, reject) => {
    const listening = expressApp.listen(0, "127.0.0.1", (error?: Error) => {
      if (error) reject(error)
      else resolve(listening)
    })
  })
  const address = httpServer.address()
  if (!address || typeof address === "string") {
    httpServer.close()
    throw new Error("Dev MCP did not bind a TCP port")
  }
  const descriptor: DevMcpDescriptor = {
    url: `http://127.0.0.1:${address.port}/mcp`,
    token,
    pid: input.pid ?? process.pid,
    checkout: input.checkout,
    profile: input.profile,
    userDataPath: input.userDataPath,
    ...(input.rendererUrl ? { rendererUrl: input.rendererUrl } : {}),
    startedAt: new Date().toISOString(),
  }
  const descriptorPath = join(input.userDataPath, DEV_MCP_DESCRIPTOR_FILENAME)
  writeFileSync(descriptorPath, `${JSON.stringify(descriptor, null, 2)}\n`, { mode: 0o600 })
  chmodSync(descriptorPath, 0o600)
  console.log(`[dev-mcp] Listening at ${descriptor.url}`)

  return {
    descriptor,
    descriptorPath,
    stop: async () => {
      rmSync(descriptorPath, { force: true })
      await new Promise<void>((resolve) => httpServer.close(() => resolve()))
      cleanupAllTestRendererCaptures()
    },
  }
}
