import { withFullContinuationHistory } from "../../chat-handoff"
import { REASONING_EFFORTS, type ReasoningEffort } from "../../../../shared/model-catalog"
import {
  spawnCodexProtocolClient,
  type CodexProtocolClient,
} from "../../agent-runtime/codex/protocol-client"
import { openProviderSignInBrowser } from "../../provider-sign-in-browser"
import {
  providerSignInBrowsers,
  type ProviderSignInBrowser,
} from "../../../../shared/provider-sign-in-browser"
import { requireRuntimeLaunchAuthority } from "../../agent-runtime/launch-access"
import { changeCodexMcpWithUndo } from "../../codex-mcp-actions"
import { applyMcpAction } from "../../mcp-action-history"
import { buildRecordTaskRunContext } from "../../project-records/run-context"
import { createACPProvider, type ACPProvider } from "@mcpc-tech/acp-ai-provider"
import type { RequestPermissionRequest, RequestPermissionResponse } from "@agentclientprotocol/sdk"
import { TRPCError } from "@trpc/server"
import { observable } from "@trpc/server/observable"
import { streamText } from "ai"
import { and, eq } from "drizzle-orm"
import { app } from "electron"
import { spawn } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync } from "node:fs"
import { readdir, readFile } from "node:fs/promises"
import { basename, dirname, join, sep } from "node:path"
import { z } from "zod"
import { sleep } from "../../../../shared/sleep"
import {
  normalizeCodexAssistantMessage,
  normalizeCodexStreamChunk,
} from "../../../../shared/codex-tool-normalizer"
import {
  DEFAULT_CHATGPT_CODEX_MODEL_WITH_REASONING,
  DEFAULT_CODEX_MODEL_WITH_REASONING,
  formatCodexModelForAcp,
  resolveCodexAcpModel,
} from "../../../../shared/model-catalog"
import {
  applyChatModeInstruction,
  CHAT_MODES,
  resolveChatModePermission,
} from "../../../../shared/chat-mode"
import { legacyRunTimer, recordSubmittedAt } from "../../run-timings"
import { captureCheckpoint } from "../../checkpoints"
import { cancelStaleRunningRuns, completeAgentRun } from "../../agent-run-lifecycle"
import { assertSubChatNotRewinding } from "../../sub-chat-rewind-guard"
import { getClaudeShellEnvironment } from "../../claude/env"
import { resolveProjectPathFromWorktree } from "../../claude-config"
import {
  appendUniqueReasoningOutputParts,
  codexReasoningEventsToParts,
  extractLatestCodexReasoningEvents,
} from "../../codex/reasoning"
import { resolveCodexStdioLaunch } from "../../codex/mcp-stdio"
import {
  allowCodexPermissionRequest,
  createCodexPermissionDecision,
  rejectCodexPermissionRequest,
  registerPendingCodexPermissionRequest,
  removePendingCodexPermissionRequest,
  replyPendingCodexPermissionRequest,
  rejectPendingCodexPermissionRequests,
} from "../../codex/permission-bridge"
import {
  agentRuns,
  chats,
  getDatabase,
  getDatabasePath,
  getSqliteDatabase,
  projects as projectsTable,
  subChats,
} from "../../db"
import { bindVisualCaptureImagesToRun } from "../../visual-capture/run-provenance"
import { CODEX_TRANSPORT_DECISION } from "../../harness/codex-transport-decision"
import {
  buildHarnessContextBundle,
  getLastHarnessContextFingerprint,
  prependStartupContext,
} from "../../harness/launch-context"
import { getChatMcpExposure, registerActiveProductMcpSession } from "../../mcp-control/exposure"
import { prependFlapstackMcpGuidance } from "../../mcp-control/guidance"
import {
  buildMcpStdioRegistration,
  FLAPSTACK_MCP_SERVER_NAME,
  renameProductMcpServerCollisions,
} from "../../mcp-control/registration"
import { homedir } from "node:os"
import type { LiveCodexModel } from "../../../../shared/model-catalog"
import { ProviderProbeCache, providerProbeKey } from "../../agent-runtime/probe-cache"
import {
  PINNED_CODEX_APP_SERVER_VERSION,
  resolveCodexRuntimeCommand,
} from "../../agent-runtime/codex/binary"
import { NamedCodexApiKeyEnrollment } from "../../provider-accounts/codex-api-key"
import { childHarnessEnvironment, isOwnerRegistration } from "../../mcp-control/child-registration"
import { isProtectedChildCredentialName } from "../../mcp-control/codex-mcp-policy.mjs"
import { resolveProviderMcpPermission } from "../../mcp-control/provider-permissions"
import { fetchMcpTools, fetchMcpToolsStdio, type McpToolInfo } from "../../mcp-auth"
import { mergeMessagesPreservingSpokenText } from "../../speech/history"
import { findPromptById } from "../../harness/message-order"
import {
  buildCodexPermissionApplication,
  getGlobalDefault,
  isCustomToolAllowed,
  mapCodexAcpModeId,
  parseCustomPermissionToggles,
  parsePermissionMode,
  type PermissionMode,
} from "../../permissions"
import { publicProcedure, router } from "../index"
import type { NamedLoginDocument } from "../../named-login-document"
import { getCredentialService } from "../../credential-service"
import {
  applyCodexExtensionPolicyConfig,
  buildExtensionRunContext,
  filterCodexExtensionMcpServers,
  type ExtensionLaunchPolicy,
} from "../../extension-management"
import { projectVaultSectionIds } from "../../project-vaults/registry"
import { constructRuntimeSnapshot, runtimePermissionSnapshot } from "../../agent-runtime/snapshot"
import { assertFlapstackNativeProviderRouter } from "../../agent-runtime/provider-router-guard"
import {
  buildProjectVaultRunContext,
  emptyProjectVaultRunContext,
  persistProjectVaultContextManifest,
  ProjectVaultContextRejectedError,
} from "../../project-vaults/run-context"
import { isBetaFeatureEnabled } from "../../beta-features/settings"
import {
  isFrozenAgentProfileToolAllowed,
  readDurableAgentProfileRuntimeAuthority,
} from "../../agent-profiles/runtime-authority"
import { AgentProfileChatBindingService } from "../../agent-profiles/chat-binding"

const imageAttachmentSchema = z.object({
  base64Data: z.string(),
  mediaType: z.string(),
  filename: z.string().optional(),
})

const vaultContextGraphSelectionSchema = z.object({
  nodeIds: z.array(z.string().trim().min(1).max(200)).max(24),
  expectedGenerationId: z.string().trim().min(1).max(200),
  expansion: z
    .object({
      depth: z.number().int().min(0).max(2),
      direction: z.enum(["outgoing", "incoming", "both"]),
      maxNodes: z.number().int().min(1).max(24),
    })
    .optional(),
})

function parseCustomPermissionTogglesJson(value: string | null) {
  if (!value) return null
  try {
    return parseCustomPermissionToggles(JSON.parse(value))
  } catch {
    return null
  }
}

type CodexProviderSession = {
  provider: ACPProvider
  cwd: string
  authFingerprint: string | null
  mcpFingerprint: string
  extensionPolicyFingerprint: string
  reasoningEnabled: boolean
  reasoningEffort: ReasoningEffort | null
  serviceTier: "fast" | null
}

import {
  captureNamedCodexEnvironment,
  isNamedCodexAccount,
  NamedCodexAccounts,
  selectedNamedCodexAccount,
} from "../../provider-accounts/codex"

function namedCodexAccounts() {
  return new NamedCodexAccounts(getSqliteDatabase(), app.getPath("userData"))
}

type CodexLoginSessionState = "running" | "success" | "error" | "cancelled"

type CodexLoginSession = {
  id: string
  namedRevision?: string
  client?: CodexProtocolClient
  namedOwnerId?: symbol
  namedDocument?: NamedLoginDocument
  reserveIntent?: z.infer<typeof namedLoginIntent>
  preparation?: Promise<() => void>
  browser: ProviderSignInBrowser
  state: CodexLoginSessionState
  loginId: string | null
  url: string | null
  error: string | null
  opening: boolean
  expiry: ReturnType<typeof setTimeout> | null
  cleanup: Promise<void> | null
  detachOwner?: () => void
  namedAbort?: AbortController
  namedAdmission?: Promise<boolean>
}

type CodexIntegrationState = "connected_chatgpt" | "connected_api_key" | "not_logged_in" | "unknown"

type CodexMcpServerForSession =
  | {
      name: string
      type: "stdio"
      command: string
      args: string[]
      env: Array<{ name: string; value: string }>
    }
  | {
      name: string
      type: "http"
      url: string
      headers: Array<{ name: string; value: string }>
    }

type CodexMcpServerForSettings = {
  name: string
  status: "connected" | "failed" | "pending" | "needs-auth"
  tools: McpToolInfo[]
  needsAuth: boolean
  config: Record<string, unknown>
  serverInfo?: { name: string; version: string; icons?: Array<{ src: string }> }
  error?: string
}

const codexMcpServerIdentities = new WeakMap<CodexMcpServerForSettings, string>()

type CodexMcpSnapshot = {
  mcpServersForSession: CodexMcpServerForSession[]
  groups: Array<{
    groupName: string
    projectPath: string | null
    mcpServers: CodexMcpServerForSettings[]
  }>
  fingerprint: string
  fetchedAt: number
  toolsResolved: boolean
}

const providerSessions = new Map<string, CodexProviderSession>()
type ActiveCodexStream = {
  runId: string
  controller: AbortController
  cancelRequested: boolean
}

const activeStreams = new Map<string, ActiveCodexStream>()
type CodexPermissionHandler = (
  request: RequestPermissionRequest,
) => Promise<RequestPermissionResponse>
const codexPermissionHandlers = new Map<
  string,
  { controller: AbortController; handle: CodexPermissionHandler }
>()

export function hasActiveCodexStreams(): boolean {
  return activeStreams.size > 0
}

export function abortAllCodexStreams(): void {
  for (const [subChatId, stream] of activeStreams) {
    console.log(`[codex] Aborting stream ${subChatId} before reload`)
    stream.controller.abort()
  }
}

export function cancelActiveCodexRun(input: { subChatId: string; runId: string }): {
  cancelled: boolean
  ignoredStale: boolean
} {
  const activeStream = activeStreams.get(input.subChatId)
  if (!activeStream) return { cancelled: false, ignoredStale: false }
  if (activeStream.runId !== input.runId) return { cancelled: false, ignoredStale: true }
  activeStream.cancelRequested = true
  activeStream.controller.abort()
  rejectPendingCodexPermissionRequests(input.subChatId, input.runId)
  return { cancelled: true, ignoredStale: false }
}

let loginSession: CodexLoginSession | null = null
const loginSessions = new Map<string, CodexLoginSession>()
const codexMcpCache = new Map<string, CodexMcpSnapshot>()

const ANSI_ESCAPE_REGEX = /\u001B\[[0-?]*[ -/]*[@-~]/g
const ANSI_OSC_REGEX = /\u001B\][^\u0007]*(?:\u0007|\u001B\\)/g

const AUTH_HINTS = [
  "not logged in",
  "authentication required",
  "auth required",
  "login required",
  "missing credentials",
  "no credentials",
  "unauthorized",
  "forbidden",
  "codex login",
  "401",
  "403",
]
const DEFAULT_CODEX_MODEL = DEFAULT_CODEX_MODEL_WITH_REASONING
const CODEX_MCP_TOOLS_FETCH_TIMEOUT_MS = 40_000
const CODEX_USAGE_POLL_ATTEMPTS = 3
const CODEX_USAGE_POLL_INTERVAL_MS = 200

type CodexTokenUsage = {
  input_tokens?: number
  cached_input_tokens?: number
  output_tokens?: number
  reasoning_output_tokens?: number
  total_tokens?: number
}

type CodexTokenCountInfo = {
  last_token_usage?: CodexTokenUsage
  model_context_window?: number
}

type CodexUsageMetadata = {
  inputTokens?: number
  outputTokens?: number
  reasoningTokens?: number
  totalTokens?: number
  modelContextWindow?: number
}

type CodexRunStatus = "success" | "failure" | "cancelled"

const codexMcpListEntrySchema = z
  .object({
    name: z.string(),
    enabled: z.boolean(),
    disabled_reason: z.string().nullable().optional(),
    transport: z
      .object({
        type: z.string(),
        command: z.string().nullable().optional(),
        args: z.array(z.string()).nullable().optional(),
        env: z.record(z.string(), z.string()).nullable().optional(),
        env_vars: z.array(z.string()).nullable().optional(),
        cwd: z.string().nullable().optional(),
        url: z.string().nullable().optional(),
        bearer_token_env_var: z.string().nullable().optional(),
        http_headers: z.record(z.string(), z.string()).nullable().optional(),
        env_http_headers: z.record(z.string(), z.string()).nullable().optional(),
      })
      .passthrough(),
    auth_status: z.string().nullable().optional(),
  })
  .passthrough()

type CodexMcpListEntry = z.infer<typeof codexMcpListEntrySchema>

function toUnpackedAsarPath(filePath: string): string {
  const unpackedPath = filePath.replace(`${sep}app.asar${sep}`, `${sep}app.asar.unpacked${sep}`)

  if (unpackedPath !== filePath && existsSync(unpackedPath)) {
    return unpackedPath
  }

  return filePath
}

function resolveCodexAcpBinaryPath(): string {
  const codexPackageRoot = dirname(require.resolve("@agentclientprotocol/codex-acp/package.json"))
  const resolvedPath = require.resolve("@agentclientprotocol/codex-acp/dist/index.js", {
    paths: [codexPackageRoot],
  })

  return toUnpackedAsarPath(resolvedPath)
}

function stripAnsi(input: string): string {
  return input.replace(ANSI_OSC_REGEX, "").replace(ANSI_ESCAPE_REGEX, "")
}

function validateCodexLoginUrl(value: string): string {
  const url = new URL(value)
  const callback = new URL(url.searchParams.get("redirect_uri") ?? "")
  if (
    url.origin !== "https://auth.openai.com" ||
    url.pathname !== "/oauth/authorize" ||
    url.username ||
    url.password ||
    url.hash ||
    callback.protocol !== "http:" ||
    !["127.0.0.1", "localhost"].includes(callback.hostname) ||
    !callback.port ||
    callback.pathname !== "/auth/callback" ||
    callback.username ||
    callback.password ||
    callback.search ||
    callback.hash
  ) {
    throw new Error("Codex returned an unexpected sign-in address.")
  }
  return url.href
}

function toLoginSessionResponse(session: CodexLoginSession) {
  return {
    sessionId: session.id,
    state: session.state,
    browser: session.browser,
    canOpenBrowser: session.state === "running" && Boolean(session.url),
    error: session.error,
  }
}

function finishCodexLogin(
  session: CodexLoginSession,
  state: Exclude<CodexLoginSessionState, "running">,
  error: string | null,
  cancelProvider = false,
): Promise<void> {
  if (session.cleanup) return session.cleanup
  if (session.expiry) clearTimeout(session.expiry)
  session.state = state
  session.error = error
  session.url = null
  session.detachOwner?.()
  session.detachOwner = undefined
  session.namedDocument = undefined
  session.reserveIntent = undefined
  if (state !== "success") session.namedAbort?.abort()
  session.cleanup = (async () => {
    try {
      if (session.namedRevision && state !== "success") {
        try {
          namedCodexAccounts().abandon(session.namedRevision)
        } catch {
          console.warn("Could not record unfinished named Codex account")
        }
      }
      if (cancelProvider && session.loginId && session.client?.isAlive()) {
        await session.client.request("account/login/cancel", { loginId: session.loginId }, 2_000)
      }
    } catch {
      // Why: The owned process still needs to close if protocol cancellation fails.
    } finally {
      try {
        await session.client?.close()
      } finally {
        await session.preparation?.catch(() => {})
        session.preparation = undefined
        await session.namedAdmission?.catch(() => {})
        session.namedAdmission = undefined
      }
    }
  })()
  return session.cleanup
}

async function followCodexLogin(
  session: CodexLoginSession,
  client: CodexProtocolClient,
): Promise<void> {
  try {
    for await (const notification of client.notifications()) {
      if (session.state !== "running") return
      if (
        notification.method !== "account/login/completed" ||
        notification.params.loginId !== session.loginId
      )
        continue
      let success = notification.params.success === true
      let error: string | null = success
        ? null
        : "Codex could not complete sign-in. Start a new attempt."
      if (success && session.namedRevision && session.namedAbort) {
        try {
          const result = await client.request("account/read", { refreshToken: false })
          const isCurrent = () => canContinueCodexLogin(session)
          if (!isCurrent()) return
          session.namedAdmission = namedCodexAccounts().admitChatGpt(
            session.namedRevision,
            result,
            session.namedAbort.signal,
            isCurrent,
            () => {
              void finishCodexLogin(session, "success", null).catch(() =>
                console.warn("Could not close completed Codex sign-in"),
              )
            },
          )
          if (!(await session.namedAdmission)) return
        } catch (reason) {
          success = false
          error =
            reason instanceof Error && reason.message.startsWith("Sign in with the same ChatGPT")
              ? reason.message
              : "Could not verify the named Codex account. Start a new attempt."
        }
      }
      await finishCodexLogin(session, success ? "success" : "error", error)
      return
    }
  } finally {
    if (session.state === "running") {
      await finishCodexLogin(session, "error", "Codex sign-in ended unexpectedly. Try again.")
    }
  }
}

const namedLoginIntent = z.union([
  z.object({ label: z.string().trim().min(1).max(80) }).strict(),
  z.object({ accountId: z.string().max(80) }).strict(),
])

function createCodexLoginSession(browser: ProviderSignInBrowser): CodexLoginSession {
  return {
    id: crypto.randomUUID(),
    browser,
    state: "running",
    loginId: null,
    url: null,
    error: null,
    opening: false,
    expiry: null,
    cleanup: null,
  }
}

function recordCodexLoginSession(session: CodexLoginSession) {
  loginSession = session
  loginSessions.set(session.id, session)
  if (loginSessions.size > 16) {
    const oldest = loginSessions.keys().next().value
    if (oldest) loginSessions.delete(oldest)
  }
}

function canContinueCodexLogin(session: CodexLoginSession) {
  return (
    loginSession === session &&
    session.state === "running" &&
    (!session.namedOwnerId || session.namedDocument?.isCurrent() === true)
  )
}

function canReadCodexLogin(session: CodexLoginSession, document?: NamedLoginDocument) {
  return !session.namedOwnerId || (document?.id === session.namedOwnerId && document.isCurrent())
}

async function activateCodexLogin(
  session: CodexLoginSession,
  client: CodexProtocolClient,
  assertNamedHome?: () => void,
) {
  try {
    await client.request("initialize", {
      clientInfo: { name: "flapstack", title: "Flapstack", version: app.getVersion() },
    })
    if (session.namedOwnerId && !canContinueCodexLogin(session)) {
      await finishCodexLogin(session, "cancelled", null, true)
      return toLoginSessionResponse(session)
    }
    assertNamedHome?.()
    const result = z
      .object({ type: z.literal("chatgpt"), loginId: z.string().min(1), authUrl: z.string() })
      .parse(await client.request("account/login/start", { type: "chatgpt" }))
    if (session.namedOwnerId && !canContinueCodexLogin(session)) {
      await finishCodexLogin(session, "cancelled", null, true)
      return toLoginSessionResponse(session)
    }
    session.loginId = result.loginId
    session.url = validateCodexLoginUrl(result.authUrl)
    session.expiry = setTimeout(() => {
      void finishCodexLogin(
        session,
        "error",
        "Codex sign-in expired. Start a new attempt.",
        true,
      ).catch(() => console.warn("Could not close expired Codex sign-in"))
    }, 10 * 60_000)
    void followCodexLogin(session, client).catch(() =>
      console.warn("Codex sign-in process did not close cleanly"),
    )
  } catch {
    await finishCodexLogin(
      session,
      "error",
      "Could not start Codex sign-in. Try again.",
      true,
    ).catch(() => console.warn("Could not close failed Codex sign-in"))
  }
  return toLoginSessionResponse(session)
}

function extractCodexError(error: unknown): { message: string; code?: string } {
  const anyError = error as any
  const message =
    anyError?.data?.message ||
    anyError?.errorText ||
    anyError?.message ||
    anyError?.error ||
    String(error)
  const code = anyError?.data?.code || anyError?.code

  return {
    message: typeof message === "string" ? message : String(message),
    code: typeof code === "string" ? code : undefined,
  }
}

function isCodexAuthError(params: { message?: string | null; code?: string | null }): boolean {
  const searchableText = `${params.code || ""} ${params.message || ""}`.toLowerCase()
  return AUTH_HINTS.some((hint) => searchableText.includes(hint))
}

function createMcpConfigClient(home: string) {
  const env: NodeJS.ProcessEnv = { ...process.env, CODEX_HOME: home }
  delete env.OPENAI_API_KEY
  delete env.CODEX_API_KEY
  return spawnCodexProtocolClient({ command: resolveCodexRuntimeCommand(), cwd: home, env })
}

type RunCodexCliOptions = {
  signal?: AbortSignal
  cwd?: string
  env?: NodeJS.ProcessEnv
  command?: string
}

async function runCodexCli(
  args: string[],
  options?: RunCodexCliOptions,
): Promise<{
  stdout: string
  stderr: string
  exitCode: number | null
}> {
  const codexCliPath = options?.command ?? resolveCodexRuntimeCommand()
  const cwd = options?.cwd?.trim()
  const isMcpAuth = args[0] === "mcp" && (args[1] === "login" || args[1] === "logout")

  return await new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(codexCliPath, args, {
      stdio: ["ignore", "pipe", "pipe"],
      cwd: cwd && cwd.length > 0 ? cwd : undefined,
      env: options?.env ?? process.env,
      windowsHide: true,
      signal: options?.signal,
    })

    let stdout = ""
    let stderr = ""
    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString("utf8")
    })

    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString("utf8")
    })

    child.once("error", (error) => {
      rejectPromise(
        new Error(`[codex] Failed to execute \`codex ${args.join(" ")}\`: ${error.message}`),
      )
    })

    child.once(isMcpAuth ? "exit" : "close", (exitCode) => {
      // Why: Auth can exit while another process still holds the pipes.
      if (isMcpAuth) {
        child.stdout.destroy()
        child.stderr.destroy()
      }
      resolvePromise({
        stdout: stripAnsi(stdout),
        stderr: stripAnsi(stderr),
        exitCode,
      })
    })
  })
}

async function runCodexCliChecked(
  args: string[],
  options?: RunCodexCliOptions,
): Promise<{
  stdout: string
  stderr: string
}> {
  const result = await runCodexCli(args, options)
  if (result.exitCode === 0) {
    return {
      stdout: result.stdout,
      stderr: result.stderr,
    }
  }

  const message =
    result.stderr.trim() ||
    result.stdout.trim() ||
    `Codex command failed with exit code ${result.exitCode ?? "unknown"}`
  throw new Error(message)
}

function toNonNegativeInt(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    return undefined
  }
  return Math.trunc(value)
}

function toTimestampMs(value: unknown): number | undefined {
  if (typeof value !== "string") {
    return undefined
  }
  const parsed = Date.parse(value)
  if (!Number.isFinite(parsed)) {
    return undefined
  }
  return parsed
}

function resolveSessionsRoot(): string {
  const shellCodexHome = getClaudeShellEnvironment().CODEX_HOME?.trim()
  if (shellCodexHome) {
    return join(shellCodexHome, "sessions")
  }

  const processCodexHome = process.env.CODEX_HOME?.trim()
  if (processCodexHome) {
    return join(processCodexHome, "sessions")
  }

  return join(homedir(), ".codex", "sessions")
}

async function findSessionFileById(sessionId: string): Promise<string | null> {
  const sessionsRoot = resolveSessionsRoot()
  const fileSuffix = `-${sessionId}.jsonl`
  const sortDesc = (values: string[]) =>
    values.sort((left, right) => right.localeCompare(left, undefined, { numeric: true }))
  const listNames = async (dirPath: string): Promise<string[]> => {
    try {
      return await readdir(dirPath, { encoding: "utf8" })
    } catch {
      return []
    }
  }
  const years = sortDesc((await listNames(sessionsRoot)).filter((name) => /^\d{4}$/.test(name)))

  for (const year of years) {
    const yearPath = join(sessionsRoot, year)
    const months = sortDesc((await listNames(yearPath)).filter((name) => /^\d{2}$/.test(name)))
    for (const month of months) {
      const monthPath = join(yearPath, month)
      const days = sortDesc((await listNames(monthPath)).filter((name) => /^\d{2}$/.test(name)))
      for (const day of days) {
        const dayPath = join(monthPath, day)
        const fileName = (await listNames(dayPath)).find((name) => name.endsWith(fileSuffix))
        if (fileName) {
          return join(dayPath, fileName)
        }
      }
    }
  }

  return null
}

async function readLatestTokenCountInfo(
  filePath: string,
  options?: { notBeforeTimestampMs?: number },
): Promise<CodexTokenCountInfo | null> {
  let rawContent = ""
  try {
    rawContent = await readFile(filePath, "utf8")
  } catch {
    return null
  }

  const lines = rawContent.split("\n")
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const rawLine = lines[index]?.trim()
    if (!rawLine) continue

    let parsedLine: any
    try {
      parsedLine = JSON.parse(rawLine)
    } catch {
      continue
    }

    if (parsedLine?.type !== "event_msg" || parsedLine?.payload?.type !== "token_count") {
      continue
    }

    const eventTimestampMs = toTimestampMs(parsedLine?.timestamp)
    const notBeforeTimestampMs = options?.notBeforeTimestampMs
    if (
      notBeforeTimestampMs !== undefined &&
      (eventTimestampMs === undefined || eventTimestampMs < notBeforeTimestampMs)
    ) {
      continue
    }

    const rawInfo = parsedLine.payload?.info
    if (!rawInfo || typeof rawInfo !== "object") continue

    const rawTokenUsage = (rawInfo as any).last_token_usage
    let lastTokenUsage: CodexTokenUsage | undefined
    if (rawTokenUsage && typeof rawTokenUsage === "object") {
      const tokenUsage = rawTokenUsage as any
      const parsedTokenUsage: CodexTokenUsage = {
        input_tokens: toNonNegativeInt(tokenUsage.input_tokens),
        cached_input_tokens: toNonNegativeInt(tokenUsage.cached_input_tokens),
        output_tokens: toNonNegativeInt(tokenUsage.output_tokens),
        reasoning_output_tokens: toNonNegativeInt(tokenUsage.reasoning_output_tokens),
        total_tokens: toNonNegativeInt(tokenUsage.total_tokens),
      }
      if (Object.values(parsedTokenUsage).some((tokenCount) => tokenCount !== undefined)) {
        lastTokenUsage = parsedTokenUsage
      }
    }

    const modelContextWindow = toNonNegativeInt((rawInfo as any).model_context_window)

    const info: CodexTokenCountInfo = {
      last_token_usage: lastTokenUsage,
      model_context_window: modelContextWindow,
    }
    if (!info.last_token_usage && info.model_context_window === undefined) continue

    return info
  }

  return null
}

function mapToUsageMetadata(info: CodexTokenCountInfo): CodexUsageMetadata | null {
  const perMessageUsage = info.last_token_usage

  if (!perMessageUsage && info.model_context_window === undefined) {
    return null
  }

  const inputTokens =
    perMessageUsage?.input_tokens !== undefined
      ? Math.max(0, perMessageUsage.input_tokens - (perMessageUsage.cached_input_tokens ?? 0))
      : undefined
  const outputTokens = perMessageUsage?.output_tokens
  const reasoningTokens = perMessageUsage?.reasoning_output_tokens
  const totalTokens =
    perMessageUsage?.total_tokens ??
    (perMessageUsage?.input_tokens !== undefined || perMessageUsage?.output_tokens !== undefined
      ? (perMessageUsage?.input_tokens ?? 0) + (perMessageUsage?.output_tokens ?? 0)
      : undefined)

  const usageMetadata: CodexUsageMetadata = {}
  if (inputTokens !== undefined) usageMetadata.inputTokens = inputTokens
  if (outputTokens !== undefined) usageMetadata.outputTokens = outputTokens
  if (reasoningTokens !== undefined) usageMetadata.reasoningTokens = reasoningTokens
  if (totalTokens !== undefined) usageMetadata.totalTokens = totalTokens
  if (info.model_context_window !== undefined) {
    usageMetadata.modelContextWindow = info.model_context_window
  }

  return Object.keys(usageMetadata).length > 0 ? usageMetadata : null
}

async function pollUsage(
  sessionId: string,
  options?: { notBeforeTimestampMs?: number },
): Promise<CodexUsageMetadata | null> {
  let sessionFilePath: string | null = null

  for (let attempt = 0; attempt < CODEX_USAGE_POLL_ATTEMPTS; attempt += 1) {
    if (!sessionFilePath) {
      sessionFilePath = await findSessionFileById(sessionId)
    }

    if (sessionFilePath) {
      const latestInfo = await readLatestTokenCountInfo(sessionFilePath, options)
      if (latestInfo) {
        const usageMetadata = mapToUsageMetadata(latestInfo)
        if (usageMetadata) {
          return usageMetadata
        }
      }
    }

    if (attempt < CODEX_USAGE_POLL_ATTEMPTS - 1) {
      await sleep(CODEX_USAGE_POLL_INTERVAL_MS)
    }
  }

  return null
}

async function pollCodexReasoning(sessionId: string, options?: { notBeforeTimestampMs?: number }) {
  let sessionFilePath: string | null = null

  for (let attempt = 0; attempt < CODEX_USAGE_POLL_ATTEMPTS; attempt += 1) {
    if (!sessionFilePath) {
      sessionFilePath = await findSessionFileById(sessionId)
    }

    if (sessionFilePath) {
      try {
        const rawContent = await readFile(sessionFilePath, "utf8")
        const parts = codexReasoningEventsToParts(
          extractLatestCodexReasoningEvents(rawContent, options),
        )
        if (parts.length > 0) return parts
      } catch {}
    }

    if (attempt < CODEX_USAGE_POLL_ATTEMPTS - 1) {
      await sleep(CODEX_USAGE_POLL_INTERVAL_MS)
    }
  }

  return []
}

function getCodexMcpAuthState(authStatus: string | null | undefined): {
  supportsAuth: boolean
  authenticated: boolean
  needsAuth: boolean
} {
  const normalized = (authStatus || "").trim().toLowerCase()

  switch (normalized) {
    case "":
    case "none":
    case "unsupported":
      return { supportsAuth: false, authenticated: false, needsAuth: false }
    case "not_logged_in":
      return { supportsAuth: true, authenticated: false, needsAuth: true }
    case "bearer_token":
    case "o_auth":
      return { supportsAuth: true, authenticated: true, needsAuth: false }
    default:
      return { supportsAuth: true, authenticated: false, needsAuth: false }
  }
}

function objectToPairs(
  value: Record<string, string> | null | undefined,
): Array<{ name: string; value: string }> | undefined {
  if (!value) return undefined
  const pairs = Object.entries(value)
    .filter(([name, val]) => typeof name === "string" && typeof val === "string")
    .map(([name, val]) => ({ name, value: val }))

  return pairs.length > 0 ? pairs : undefined
}

function codexMcpEnvironmentValue(name: string): string | undefined {
  return isProtectedChildCredentialName(name) ? undefined : process.env[name]
}

function resolveCodexStdioEnv(
  transport: CodexMcpListEntry["transport"],
): Record<string, string> | undefined {
  const merged: Record<string, string> = {}

  if (transport.env) {
    for (const [name, value] of Object.entries(transport.env)) {
      if (typeof value === "string" && !isProtectedChildCredentialName(name)) {
        merged[name] = value
      }
    }
  }

  if (Array.isArray(transport.env_vars)) {
    for (const envName of transport.env_vars) {
      const value = codexMcpEnvironmentValue(envName)
      if (typeof value === "string" && value.length > 0 && !merged[envName]) {
        merged[envName] = value
      }
    }
  }

  return Object.keys(merged).length > 0 ? merged : undefined
}

function resolveCodexHttpHeaders(
  transport: CodexMcpListEntry["transport"],
): Record<string, string> | undefined {
  const merged: Record<string, string> = {}

  if (transport.http_headers) {
    for (const [name, value] of Object.entries(transport.http_headers)) {
      if (typeof name === "string" && typeof value === "string") {
        merged[name] = value
      }
    }
  }

  if (transport.env_http_headers) {
    for (const [headerName, envName] of Object.entries(transport.env_http_headers)) {
      if (typeof headerName !== "string" || typeof envName !== "string") continue
      const value = codexMcpEnvironmentValue(envName)
      if (typeof value === "string" && value.length > 0) {
        merged[headerName] = value
      }
    }
  }

  const bearerEnvVar = transport.bearer_token_env_var?.trim()
  if (bearerEnvVar && !merged.Authorization) {
    const token = codexMcpEnvironmentValue(bearerEnvVar)?.trim()
    if (token) {
      merged.Authorization = `Bearer ${token}`
    }
  }

  return Object.keys(merged).length > 0 ? merged : undefined
}

function normalizeCodexTools(tools: McpToolInfo[]): McpToolInfo[] {
  const unique = new Map<string, McpToolInfo>()
  for (const tool of tools) {
    if (typeof tool?.name === "string" && tool.name.trim()) {
      const name = tool.name.trim()
      unique.set(name, {
        name,
        ...(tool.description ? { description: tool.description } : {}),
      })
    }
  }
  return [...unique.values()]
}

async function fetchCodexMcpTools(entry: CodexMcpListEntry): Promise<McpToolInfo[]> {
  const transportType = entry.transport.type.trim().toLowerCase()
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), CODEX_MCP_TOOLS_FETCH_TIMEOUT_MS)

  const fetchPromise = (async (): Promise<McpToolInfo[]> => {
    if (transportType === "stdio") {
      const launch = resolveCodexStdioLaunch(entry.transport)
      const command = launch.command
      if (!command) return []
      return await fetchMcpToolsStdio(
        {
          command,
          args: launch.args,
          env: resolveCodexStdioEnv(entry.transport),
          cwd: launch.cwd,
        },
        controller.signal,
      )
    }

    if (
      transportType === "streamable_http" ||
      transportType === "http" ||
      transportType === "sse"
    ) {
      const url = entry.transport.url?.trim()
      if (!url) return []
      return await fetchMcpTools(url, resolveCodexHttpHeaders(entry.transport), controller.signal)
    }

    return []
  })()

  try {
    const tools = await fetchPromise
    return normalizeCodexTools(tools)
  } catch {
    return []
  } finally {
    clearTimeout(timer)
  }
}

function resolveCodexLookupPath(pathCandidate: string | null | undefined): string {
  return pathCandidate && pathCandidate.trim() ? pathCandidate.trim() : "__global__"
}

function getCodexMcpFingerprint(servers: CodexMcpServerForSession[]): string {
  return createHash("sha256").update(JSON.stringify(servers)).digest("hex")
}

async function resolveCodexMcpSnapshot(params: {
  lookupPath?: string | null
  forceRefresh?: boolean
  includeTools?: boolean
}): Promise<CodexMcpSnapshot> {
  const lookupPath = resolveCodexLookupPath(params.lookupPath)
  const cached = codexMcpCache.get(lookupPath)
  const shouldIncludeTools = Boolean(params.includeTools)
  if (cached && !params.forceRefresh && (!shouldIncludeTools || cached.toolsResolved)) {
    return cached
  }

  const result = await runCodexCliChecked(["mcp", "list", "--json"], {
    cwd: lookupPath === "__global__" ? undefined : lookupPath,
  })

  let parsed: unknown
  try {
    parsed = JSON.parse(result.stdout)
  } catch {
    throw new Error("Failed to parse Codex MCP list JSON output.")
  }

  const entries = z
    .array(codexMcpListEntrySchema)
    .parse(parsed)
    .filter((entry) => !isOwnerRegistration(entry.name, entry.transport))
  const mcpServersForSession: CodexMcpServerForSession[] = []
  const mcpServersForSettings: CodexMcpServerForSettings[] = []

  const convertedEntries = await Promise.all(
    entries.map(async (entry) => {
      const transportType = entry.transport.type.trim().toLowerCase()
      const authState = getCodexMcpAuthState(entry.auth_status)
      const includeInSession = entry.enabled
      const resolvedStdioEnv = resolveCodexStdioEnv(entry.transport)
      const resolvedHttpHeaders = resolveCodexHttpHeaders(entry.transport)
      let status: CodexMcpServerForSettings["status"] = !entry.enabled
        ? "failed"
        : authState.needsAuth
          ? "needs-auth"
          : "connected"

      const settingsConfig: Record<string, unknown> = {
        transportType: entry.transport.type,
        authStatus: entry.auth_status ?? "unknown",
        enabled: entry.enabled,
        disabledReason: entry.disabled_reason ?? undefined,
      }

      let sessionServer: CodexMcpServerForSession | null = null
      if (transportType === "stdio") {
        const launch = resolveCodexStdioLaunch(entry.transport)
        const command = launch.command
        const args = launch.args
        if (includeInSession && command) {
          const envPairs = objectToPairs(resolvedStdioEnv) || []
          sessionServer = {
            name: entry.name,
            type: "stdio",
            command,
            args,
            env: envPairs,
          }
        }

        settingsConfig.command = command
        settingsConfig.args = args
        settingsConfig.env = entry.transport.env
          ? Object.fromEntries(Object.keys(entry.transport.env).map((key) => [key, "[configured]"]))
          : undefined
        settingsConfig.envVars = entry.transport.env_vars || undefined
        settingsConfig.cwd = launch.cwd
      } else if (
        transportType === "streamable_http" ||
        transportType === "http" ||
        transportType === "sse"
      ) {
        const url = entry.transport.url || undefined
        const headers = objectToPairs(resolvedHttpHeaders)
        if (includeInSession && url) {
          sessionServer = {
            name: entry.name,
            type: "http",
            url,
            headers: headers || [],
          }
        }

        settingsConfig.url = url
        settingsConfig.headers = entry.transport.http_headers
          ? Object.fromEntries(
              Object.keys(entry.transport.http_headers).map((key) => [key, "[configured]"]),
            )
          : undefined
        settingsConfig.envHttpHeaders = entry.transport.env_http_headers || undefined
        settingsConfig.bearerTokenEnvVar = entry.transport.bearer_token_env_var || undefined
      }

      const shouldProbeTools =
        shouldIncludeTools &&
        includeInSession &&
        !authState.needsAuth &&
        (!authState.supportsAuth ||
          transportType === "stdio" ||
          Boolean(resolvedHttpHeaders?.Authorization))
      const tools = shouldProbeTools ? await fetchCodexMcpTools(entry) : []
      if (shouldProbeTools && tools.length === 0) {
        status = "failed"
      }

      const settingsServer = {
        name: entry.name,
        status,
        tools,
        needsAuth: authState.needsAuth,
        config: settingsConfig,
      } satisfies CodexMcpServerForSettings
      codexMcpServerIdentities.set(
        settingsServer,
        createHash("sha256")
          .update(
            JSON.stringify({
              enabled: entry.enabled,
              disabledReason: entry.disabled_reason ?? null,
              authStatus: entry.auth_status ?? null,
              transport: entry.transport,
            }),
          )
          .digest("hex"),
      )

      return {
        sessionServer,
        settingsServer,
      }
    }),
  )

  for (const converted of convertedEntries) {
    if (converted.sessionServer) {
      mcpServersForSession.push(converted.sessionServer)
    }
    mcpServersForSettings.push(converted.settingsServer)
  }

  const snapshot: CodexMcpSnapshot = {
    mcpServersForSession,
    groups: [
      {
        groupName: "Global",
        projectPath: null,
        mcpServers: mcpServersForSettings,
      },
    ],
    fingerprint: getCodexMcpFingerprint(mcpServersForSession),
    fetchedAt: Date.now(),
    toolsResolved: shouldIncludeTools,
  }

  codexMcpCache.set(lookupPath, snapshot)
  return snapshot
}

function clearCodexMcpCache(): void {
  codexMcpCache.clear()
}

function getCodexServerIdentity(server: CodexMcpServerForSettings): string {
  const internalIdentity = codexMcpServerIdentities.get(server)
  if (internalIdentity) return internalIdentity

  const config = server.config as Record<string, unknown>
  return JSON.stringify({
    enabled: config.enabled ?? null,
    disabledReason: config.disabledReason ?? null,
    transportType: config.transportType ?? null,
    command: config.command ?? null,
    args: config.args ?? null,
    env: config.env ?? null,
    envVars: config.envVars ?? null,
    url: config.url ?? null,
    headers: config.headers ?? null,
    envHttpHeaders: config.envHttpHeaders ?? null,
    bearerTokenEnvVar: config.bearerTokenEnvVar ?? null,
    authStatus: config.authStatus ?? null,
  })
}

export async function getAllCodexMcpConfigHandler() {
  const globalSnapshot = await resolveCodexMcpSnapshot({ includeTools: true })
  const globalServers = globalSnapshot.groups[0]?.mcpServers || []
  const globalByName = new Map(
    globalServers.map((server) => [server.name, getCodexServerIdentity(server)]),
  )

  const groups: CodexMcpSnapshot["groups"] = [...globalSnapshot.groups]

  const projectPathSet = new Set<string>()

  try {
    const db = getDatabase()
    const dbProjects = db.select({ path: projectsTable.path }).from(projectsTable).all()
    for (const project of dbProjects) {
      if (typeof project.path === "string" && project.path.trim().length > 0) {
        projectPathSet.add(project.path)
      }
    }
  } catch (error) {
    console.error("[codex.getAllMcpConfig] Failed to read projects from DB:", error)
  }

  const projectPaths = [...projectPathSet].sort((a, b) => a.localeCompare(b))
  const projectResults = await Promise.allSettled(
    projectPaths.map(async (projectPath) => {
      const projectSnapshot = await resolveCodexMcpSnapshot({
        lookupPath: projectPath,
        includeTools: true,
      })
      const effectiveServers = projectSnapshot.groups[0]?.mcpServers || []
      const projectOnlyServers = effectiveServers.filter((server) => {
        const globalIdentity = globalByName.get(server.name)
        if (!globalIdentity) return true
        return globalIdentity !== getCodexServerIdentity(server)
      })

      if (projectOnlyServers.length === 0) {
        return null
      }

      return {
        groupName: basename(projectPath) || projectPath,
        projectPath,
        mcpServers: projectOnlyServers,
      }
    }),
  )

  for (const result of projectResults) {
    if (result.status === "fulfilled" && result.value) {
      groups.push(result.value)
      continue
    }
    if (result.status === "rejected") {
      console.error(
        "[codex.getAllMcpConfig] Failed to resolve project MCP snapshot:",
        result.reason,
      )
    }
  }

  return { groups }
}

function normalizeCodexIntegrationState(rawOutput: string): CodexIntegrationState {
  const normalizedOutput = rawOutput.toLowerCase()

  if (normalizedOutput.includes("logged in using chatgpt")) {
    return "connected_chatgpt"
  }

  if (
    normalizedOutput.includes("logged in using an api key") ||
    normalizedOutput.includes("logged in using api key")
  ) {
    return "connected_api_key"
  }

  if (normalizedOutput.includes("not logged in")) {
    return "not_logged_in"
  }

  return "unknown"
}

function parseStoredMessages(raw: string | null | undefined): any[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

function resolveCodexPermissionMode(params: {
  subChatPermissionMode?: string | null
  chatPermissionMode?: string | null
}): PermissionMode {
  return (
    parsePermissionMode(params.subChatPermissionMode) ||
    parsePermissionMode(params.chatPermissionMode) ||
    getGlobalDefault()
  )
}

async function createCodexRun(params: {
  runId: string
  chatId: string
  subChatId: string
  model: string
  permissionMode: PermissionMode
  customPermissions: string | null
  worktreePath: string | null
  promptMessageId?: string
  images?: Array<{ base64Data: string; mediaType: string; filename?: string }>
  reasoningEffort?: ReasoningEffort
  serviceTier?: "fast" | null
}) {
  assertSubChatNotRewinding(params.subChatId)
  const db = getDatabase()
  const bindVisualContext = async (runId: string) => {
    try {
      await bindVisualCaptureImagesToRun({
        database: getSqliteDatabase(),
        artifactRoot: join(app.getPath("userData"), "visual-artifacts"),
        chatId: params.chatId,
        runId,
        images: params.images,
      })
    } catch (error) {
      db.update(agentRuns)
        .set({ status: "failure", completedAt: new Date() })
        .where(and(eq(agentRuns.id, runId), eq(agentRuns.status, "running")))
        .run()
      throw error
    }
  }
  const existingRun = db.select().from(agentRuns).where(eq(agentRuns.id, params.runId)).get()

  if (existingRun) {
    if (existingRun.status === "running") await bindVisualContext(existingRun.id)
    return existingRun
  }

  const runtimeSnapshot = constructRuntimeSnapshot(db, {
    chatId: params.chatId,
    harness: "codex",
    model: params.model,
    permission: runtimePermissionSnapshot(params.permissionMode, params.customPermissions),
    controls: {
      modelEffort: params.reasoningEffort ?? null,
      serviceTier: params.serviceTier ?? null,
    },
  })
  assertFlapstackNativeProviderRouter({ harness: "codex", snapshot: runtimeSnapshot })

  cancelStaleRunningRuns(db, params)

  const run = db
    .insert(agentRuns)
    .values({
      ...runtimeSnapshot,
      id: params.runId,
      chatId: params.chatId,
      subChatId: params.subChatId,
      harness: "codex",
      model: params.model,
      reasoningEffort: params.reasoningEffort ?? null,
      permissionMode: params.permissionMode,
      customPermissions: params.customPermissions,
      worktreePath: params.worktreePath,
      promptMessageId: params.promptMessageId,
      status: "running",
    })
    .returning()
    .get()

  db.update(subChats)
    .set({
      harness: "codex",
      model: params.model,
      reasoningEffort: params.reasoningEffort ?? null,
      permissionMode: params.permissionMode,
      worktreePath: params.worktreePath,
      runStatus: "running",
      updatedAt: new Date(),
    })
    .where(eq(subChats.id, params.subChatId))
    .run()

  db.update(chats)
    .set({ harness: "codex", model: params.model, reasoningEffort: params.reasoningEffort ?? null })
    .where(eq(chats.id, params.chatId))
    .run()

  await bindVisualContext(run.id)

  const before = await captureCheckpoint(run.id, params.worktreePath, "before")
  return db
    .update(agentRuns)
    .set({ beforeCheckpointId: before.id })
    .where(eq(agentRuns.id, run.id))
    .returning()
    .get()
}

async function completeCodexRun(params: {
  runId: string
  subChatId: string
  status: CodexRunStatus
}) {
  return completeAgentRun(getDatabase(), { ...params, logLabel: "codex" })
}

function extractPromptFromStoredMessage(message: any): string {
  if (!message || !Array.isArray(message.parts)) return ""

  const textParts: string[] = []
  const fileContents: string[] = []

  for (const part of message.parts) {
    if (part?.type === "text" && typeof part.text === "string") {
      textParts.push(part.text)
    } else if (part?.type === "file-content") {
      const filePath = typeof part.filePath === "string" ? part.filePath : undefined
      const fileName = filePath?.split("/").pop() || filePath || "file"
      const content = typeof part.content === "string" ? part.content : ""
      fileContents.push(`\n--- ${fileName} ---\n${content}`)
    }
  }

  return textParts.join("\n") + fileContents.join("")
}

function getLastSessionId(messages: any[]): string | undefined {
  const lastAssistant = [...messages].reverse().find((message) => message?.role === "assistant")
  const sessionId = lastAssistant?.metadata?.sessionId
  return typeof sessionId === "string" ? sessionId : undefined
}

function extractCodexModelId(rawModel: unknown): string | undefined {
  if (typeof rawModel !== "string" || rawModel.length === 0) {
    return undefined
  }

  const normalizedModel = rawModel.trim()

  if (!normalizedModel || normalizedModel === "codex") {
    return undefined
  }

  return normalizedModel
}

function preprocessCodexModelName(params: {
  modelId: string
  authConfig?: { apiKey: string }
}): string {
  const hasAppManagedApiKey = Boolean(params.authConfig?.apiKey?.trim())
  if (!hasAppManagedApiKey) {
    return params.modelId
  }

  return params.modelId
}

function getAuthFingerprint(authConfig?: { apiKey: string }): string | null {
  const apiKey = authConfig?.apiKey?.trim()
  if (!apiKey) return null
  return createHash("sha256").update(apiKey).digest("hex")
}

function buildCodexProviderEnv(
  authConfig?: { apiKey: string },
  reasoningEnabled = true,
  reasoningEffort?: ReasoningEffort,
  extensionLaunchPolicy?: ExtensionLaunchPolicy,
  serviceTier?: "fast" | null,
): Record<string, string> {
  const env: Record<string, string> = {}

  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === "string") {
      env[key] = value
    }
  }

  const shellEnv = getClaudeShellEnvironment()
  for (const [key, value] of Object.entries(shellEnv)) {
    if (typeof value === "string") {
      env[key] = value
    }
  }

  const childEnv = childHarnessEnvironment(env)
  let existingConfig: Record<string, unknown> = {}
  try {
    if (env.CODEX_CONFIG) existingConfig = JSON.parse(env.CODEX_CONFIG)
  } catch {
    existingConfig = {}
  }
  const inheritedServers = existingConfig?.mcp_servers
  const runConfig = {
    ...existingConfig,
    ...(inheritedServers && typeof inheritedServers === "object" && !Array.isArray(inheritedServers)
      ? {
          mcp_servers: Object.fromEntries(
            Object.entries(inheritedServers).map(([name, server]) => [
              name,
              isOwnerRegistration(name, server) ? { enabled: false } : server,
            ]),
          ),
        }
      : {}),
    model_reasoning_summary: reasoningEnabled ? "detailed" : "none",
    model_supports_reasoning_summaries: reasoningEnabled,
    show_raw_agent_reasoning: false,
    hide_agent_reasoning: !reasoningEnabled,
    ...(reasoningEffort && !["none", "minimal", "max", "ultra"].includes(reasoningEffort)
      ? { model_reasoning_effort: reasoningEffort }
      : {}),
    ...(serviceTier ? { service_tier: serviceTier } : {}),
  }
  childEnv.CODEX_CONFIG = JSON.stringify(
    extensionLaunchPolicy
      ? applyCodexExtensionPolicyConfig(runConfig, extensionLaunchPolicy)
      : runConfig,
  )

  childEnv.CODEX_PATH = resolveCodexRuntimeCommand()
  const apiKey = authConfig?.apiKey?.trim()
  if (!apiKey) {
    return childEnv
  }

  return {
    ...childEnv,
    CODEX_API_KEY: apiKey,
  }
}

function getCodexAuthMethodId(authConfig?: { apiKey: string }): "codex-api-key" | undefined {
  const apiKey = authConfig?.apiKey?.trim()
  if (!apiKey) {
    return undefined
  }

  return "codex-api-key"
}

function buildUserParts(
  prompt: string,
  images:
    | Array<{
        base64Data?: string
        mediaType?: string
        filename?: string
      }>
    | undefined,
): any[] {
  const parts: any[] = [{ type: "text", text: prompt }]

  if (images && images.length > 0) {
    for (const image of images) {
      if (!image.base64Data || !image.mediaType) continue
      parts.push({
        type: "data-image",
        data: {
          base64Data: image.base64Data,
          mediaType: image.mediaType,
          filename: image.filename,
        },
      })
    }
  }

  return parts
}

function buildModelMessageContent(
  prompt: string,
  images:
    | Array<{
        base64Data?: string
        mediaType?: string
        filename?: string
      }>
    | undefined,
): any[] {
  const content: any[] = [{ type: "text", text: prompt }]

  if (images && images.length > 0) {
    for (const image of images) {
      if (!image.base64Data || !image.mediaType) continue
      content.push({
        type: "file",
        mediaType: image.mediaType,
        data: image.base64Data,
        ...(image.filename ? { filename: image.filename } : {}),
      })
    }
  }

  return content
}

function getOrCreateProvider(params: {
  subChatId: string
  cwd: string
  mcpServers: CodexMcpServerForSession[]
  mcpFingerprint: string
  extensionLaunchPolicy: ExtensionLaunchPolicy
  existingSessionId?: string
  authConfig?: {
    apiKey: string
  }
  reasoningEnabled: boolean
  reasoningEffort?: ReasoningEffort
  serviceTier?: "fast" | null
}): ACPProvider {
  const authFingerprint = getAuthFingerprint(params.authConfig)
  const existing = providerSessions.get(params.subChatId)

  if (
    existing &&
    existing.cwd === params.cwd &&
    existing.authFingerprint === authFingerprint &&
    existing.mcpFingerprint === params.mcpFingerprint &&
    existing.extensionPolicyFingerprint === params.extensionLaunchPolicy.fingerprint &&
    existing.reasoningEnabled === params.reasoningEnabled &&
    existing.reasoningEffort === (params.reasoningEffort ?? null) &&
    existing.serviceTier === (params.serviceTier ?? null)
  ) {
    return existing.provider
  }

  if (existing) {
    existing.provider.cleanup()
    providerSessions.delete(params.subChatId)
  }

  const hasAppManagedApiKey = Boolean(params.authConfig?.apiKey?.trim())
  const existingSessionIdForProvider = hasAppManagedApiKey ? undefined : params.existingSessionId

  const provider = createACPProvider({
    command: resolveCodexAcpBinaryPath(),
    inheritEnvironment: false,
    env: buildCodexProviderEnv(
      params.authConfig,
      params.reasoningEnabled,
      params.reasoningEffort,
      params.extensionLaunchPolicy,
      params.serviceTier,
    ),
    authMethodId: getCodexAuthMethodId(params.authConfig),
    permissionRequestHandler: async (request) => {
      const active = codexPermissionHandlers.get(params.subChatId)
      return active ? active.handle(request) : rejectCodexPermissionRequest(request)
    },
    session: {
      cwd: params.cwd,
      mcpServers: params.mcpServers,
    },
    ...(existingSessionIdForProvider ? { existingSessionId: existingSessionIdForProvider } : {}),
    persistSession: true,
  })

  providerSessions.set(params.subChatId, {
    provider,
    cwd: params.cwd,
    authFingerprint,
    mcpFingerprint: params.mcpFingerprint,
    extensionPolicyFingerprint: params.extensionLaunchPolicy.fingerprint,
    reasoningEnabled: params.reasoningEnabled,
    reasoningEffort: params.reasoningEffort ?? null,
    serviceTier: params.serviceTier ?? null,
  })

  return provider
}

function cleanupProvider(subChatId: string): void {
  const existing = providerSessions.get(subChatId)
  if (!existing) return

  existing.provider.cleanup()
  providerSessions.delete(subChatId)
}

function cleanupAllCodexProviders(): void {
  for (const subChatId of [...providerSessions.keys()]) cleanupProvider(subChatId)
}

const codexCatalog = new ProviderProbeCache<LiveCodexModel[]>(0)
const namedApiKeyEnrollment = new NamedCodexApiKeyEnrollment()

export const codexRouter = router({
  listModels: publicProcedure.query(async () => {
    const named = selectedNamedCodexAccount(getSqliteDatabase())
    if (named) {
      const probe = await requireRuntimeLaunchAuthority(getDatabasePath()).probe(
        "codex",
        "codex",
        named,
      )
      if (!probe.available || !probe.codexModels?.length)
        throw new Error(probe.reason?.message ?? "Codex models unavailable.")
      return probe.codexModels
    }
    const key = providerProbeKey(
      resolveCodexRuntimeCommand(),
      process.env,
      process.env.CODEX_HOME?.trim() || join(homedir(), ".codex"),
    )
    return codexCatalog.get(key, async () => {
      const probe = await requireRuntimeLaunchAuthority(getDatabasePath()).probe("codex", "codex")
      if (!probe.available || !probe.codexModels?.length)
        throw new Error(probe.reason?.message ?? "Codex models unavailable.")
      return probe.codexModels
    })
  }),
  getIntegration: publicProcedure.query(async () => {
    const result = await runCodexCli(["login", "status"], { signal: AbortSignal.timeout(12_000) })
    const combinedOutput = [result.stdout, result.stderr]
      .filter((chunk) => chunk.trim().length > 0)
      .join("\n")
      .trim()

    const storedApiKey = getCredentialService().status("codex.api-key").configured
    const state = storedApiKey
      ? ("connected_api_key" as const)
      : normalizeCodexIntegrationState(combinedOutput)

    return {
      state,
      isConnected: state === "connected_chatgpt" || state === "connected_api_key",
      rawOutput: combinedOutput,
      exitCode: result.exitCode,
    }
  }),

  removeApiKey: publicProcedure.mutation(() => {
    const service = getCredentialService()
    if (service.status("codex.api-key").configured) {
      service.remove("codex.api-key")
      cleanupAllCodexProviders()
    }
    return service.status("codex.api-key")
  }),

  logout: publicProcedure.mutation(async () => {
    const hadStoredApiKey = getCredentialService().status("codex.api-key").configured
    if (hadStoredApiKey) {
      getCredentialService().remove("codex.api-key")
      cleanupAllCodexProviders()
    }
    const logoutResult = await runCodexCli(["logout"])
    const statusResult = await runCodexCli(["login", "status"])

    const statusOutput = [statusResult.stdout, statusResult.stderr]
      .filter((chunk) => chunk.trim().length > 0)
      .join("\n")
      .trim()

    const state = normalizeCodexIntegrationState(statusOutput)
    const isConnected = state === "connected_chatgpt" || state === "connected_api_key"

    if (isConnected) {
      throw new Error("Failed to log out from Codex. Please try again.")
    }

    const logoutOutput = [logoutResult.stdout, logoutResult.stderr]
      .filter((chunk) => chunk.trim().length > 0)
      .join("\n")
      .trim()

    return {
      success: true,
      state,
      isConnected: false,
      logoutExitCode: logoutResult.exitCode,
      logoutOutput,
      statusOutput,
    }
  }),

  listNamedAccounts: publicProcedure.query(() => namedCodexAccounts().list()),

  selectNamedAccount: publicProcedure
    .input(z.object({ accountId: z.string().max(80).nullable() }).strict())
    .mutation(({ input }) => namedCodexAccounts().select(input.accountId)),

  renameNamedAccount: publicProcedure
    .input(
      z.object({ accountId: z.string().max(80), label: z.string().trim().min(1).max(80) }).strict(),
    )
    .mutation(({ input }) => namedCodexAccounts().rename(input.accountId, input.label)),

  setNamedAccountRemoved: publicProcedure
    .input(z.object({ accountId: z.string().max(80), removed: z.boolean() }).strict())
    .mutation(({ input }) => namedCodexAccounts().setRemoved(input.accountId, input.removed)),

  addNamedApiKey: publicProcedure
    .input(
      z
        .object({
          attemptId: z.string().uuid(),
          label: z.string().trim().min(1).max(80),
          key: z.string().trim().min(1).max(2048),
        })
        .strict(),
    )
    .mutation(async ({ ctx, input }) => {
      const window = ctx.getWindow()
      if (!window || window.isDestroyed())
        throw new Error("Open Models Settings to add a Codex API key.")
      const owner = window.id
      const cancel = () => namedApiKeyEnrollment.cancel(owner, input.attemptId)
      window.once("closed", cancel)
      try {
        return await namedApiKeyEnrollment.add(
          owner,
          input,
          namedCodexAccounts(),
          async (home, env, signal) => {
            const command = resolveCodexRuntimeCommand()
            const version = await runCodexCli(["--version"], {
              command,
              cwd: home,
              env,
              signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
            })
            const reported = `${version.stdout} ${version.stderr}`.match(
              /\bcodex(?:-cli)?\s+(\S+)/i,
            )?.[1]
            if (version.exitCode !== 0 || reported !== PINNED_CODEX_APP_SERVER_VERSION) {
              throw new Error("Codex App Server version does not match.")
            }
            signal.throwIfAborted()
            return spawnCodexProtocolClient({
              command,
              cwd: home,
              env,
              disableInheritedMcp: true,
              requestTimeoutMs: 10_000,
            })
          },
          app.getVersion(),
        )
      } finally {
        window.off("closed", cancel)
      }
    }),

  cancelNamedApiKey: publicProcedure
    .input(z.object({ attemptId: z.string().uuid() }).strict())
    .mutation(({ ctx, input }) => {
      const owner = ctx.getWindow()?.id
      return owner === undefined ? false : namedApiKeyEnrollment.cancel(owner, input.attemptId)
    }),

  startLogin: publicProcedure
    .input(z.object({ browser: z.enum(providerSignInBrowsers) }).strict())
    .mutation(async ({ input }) => {
      const previous = loginSession
      if (previous?.state === "running") {
        if (previous.namedOwnerId)
          throw new Error("Finish or cancel the current Codex sign-in first.")
        return toLoginSessionResponse(previous)
      }
      if (previous?.cleanup) await previous.cleanup
      if (loginSession && loginSession !== previous) {
        if (loginSession.namedOwnerId)
          throw new Error("Finish or cancel the current Codex sign-in first.")
        return toLoginSessionResponse(loginSession)
      }
      let client: CodexProtocolClient
      try {
        client = spawnCodexProtocolClient({
          command: resolveCodexRuntimeCommand(),
          disableInheritedMcp: true,
          requestTimeoutMs: 10_000,
        })
      } catch {
        throw new Error("Could not start Codex sign-in. Try again.")
      }
      const session = createCodexLoginSession(input.browser)
      session.client = client
      recordCodexLoginSession(session)
      return activateCodexLogin(session, client)
    }),

  reserveNamedLogin: publicProcedure
    .input(z.object({ browser: z.enum(providerSignInBrowsers), named: namedLoginIntent }).strict())
    .mutation(async ({ ctx, input }) => {
      const document = ctx.namedLoginDocument
      if (!document?.isCurrent())
        throw new Error("Open Models Settings to start a named Codex sign-in.")
      const previous = loginSession
      if (previous?.state === "running")
        throw new Error("Finish or cancel the current Codex sign-in first.")
      if (previous?.cleanup) await previous.cleanup
      if (loginSession !== previous)
        throw new Error("Finish or cancel the current Codex sign-in first.")
      if (!document.isCurrent())
        throw new Error("This window disconnected before Codex sign-in started.")

      const session = createCodexLoginSession(input.browser)
      session.namedOwnerId = document.id
      session.namedDocument = document
      session.reserveIntent = input.named
      session.namedAbort = new AbortController()
      recordCodexLoginSession(session)
      session.expiry = setTimeout(() => {
        void finishCodexLogin(
          session,
          "error",
          "Codex sign-in expired. Start a new attempt.",
        ).catch(() => console.warn("Could not release expired Codex sign-in reservation"))
      }, 30_000)
      session.detachOwner = document.onLost(() => {
        if (session.state === "running") {
          void finishCodexLogin(session, "cancelled", null, true).catch(() =>
            console.warn("Could not close Codex sign-in after its document disconnected"),
          )
        }
      })
      return { sessionId: session.id }
    }),

  beginNamedLogin: publicProcedure
    .input(z.object({ sessionId: z.string().uuid() }).strict())
    .mutation(async ({ ctx, input }) => {
      const session = loginSessions.get(input.sessionId)
      if (!session?.namedOwnerId || !canReadCodexLogin(session, ctx.namedLoginDocument)) return null
      if (!canContinueCodexLogin(session) || !session.reserveIntent || !session.namedAbort) {
        return toLoginSessionResponse(session)
      }
      const intent = session.reserveIntent
      session.reserveIntent = undefined
      if (session.expiry) clearTimeout(session.expiry)
      session.expiry = null
      try {
        const accounts = namedCodexAccounts()
        const named = accounts.begin(intent)
        session.namedRevision = named.id
        session.preparation = accounts.prepareChatGpt(named.id, session.namedAbort.signal)
        const assertNamedHome = await session.preparation
        session.preparation = undefined
        if (!canContinueCodexLogin(session)) {
          await finishCodexLogin(session, "cancelled", null, true)
          return toLoginSessionResponse(session)
        }
        assertNamedHome()
        const client = spawnCodexProtocolClient({
          command: resolveCodexRuntimeCommand(),
          cwd: named.home,
          env: captureNamedCodexEnvironment(named.home),
          disableInheritedMcp: true,
          requestTimeoutMs: 10_000,
        })
        session.client = client
        return activateCodexLogin(session, client, assertNamedHome)
      } catch {
        await finishCodexLogin(
          session,
          "error",
          "Could not start Codex sign-in. Try again.",
          true,
        ).catch(() => console.warn("Could not close failed Codex sign-in"))
        return toLoginSessionResponse(session)
      }
    }),

  getLoginSession: publicProcedure
    .input(z.object({ sessionId: z.string() }).strict())
    .query(({ ctx, input }) => {
      const session = loginSessions.get(input.sessionId)
      if (!session || !canReadCodexLogin(session, ctx.namedLoginDocument))
        throw new TRPCError({ code: "NOT_FOUND", message: "Codex login session not found" })
      return toLoginSessionResponse(session)
    }),

  openLoginBrowser: publicProcedure
    .input(z.object({ sessionId: z.string() }).strict())
    .mutation(async ({ ctx, input }) => {
      const session = loginSession
      if (
        session?.id !== input.sessionId ||
        !canReadCodexLogin(session, ctx.namedLoginDocument) ||
        !canContinueCodexLogin(session) ||
        !session.url
      ) {
        throw new Error("Codex sign-in has ended. Start a new attempt.")
      }
      if (session.opening) return
      session.opening = true
      try {
        await openProviderSignInBrowser(session.url, session.browser, () =>
          canContinueCodexLogin(session),
        )
      } finally {
        session.opening = false
      }
    }),

  cancelLogin: publicProcedure
    .input(z.object({ sessionId: z.string() }).strict())
    .mutation(async ({ ctx, input }) => {
      const recorded = loginSessions.get(input.sessionId)
      const session = recorded?.namedOwnerId ? recorded : loginSession
      if (session?.id !== input.sessionId || !canReadCodexLogin(session, ctx.namedLoginDocument))
        return { success: true, found: false }
      if (session.state === "running") await finishCodexLogin(session, "cancelled", null, true)
      else if (session.namedOwnerId) await session.cleanup
      return { success: true, found: true, session: toLoginSessionResponse(session) }
    }),

  getAllMcpConfig: publicProcedure.query(async () => {
    try {
      return await getAllCodexMcpConfigHandler()
    } catch (error) {
      console.error("[codex.getAllMcpConfig] Error:", error)
      return {
        groups: [],
        error: extractCodexError(error).message,
      }
    }
  }),

  refreshMcpConfig: publicProcedure.mutation(() => {
    clearCodexMcpCache()
    return { success: true }
  }),

  addMcpServer: publicProcedure
    .input(
      z.object({
        name: z
          .string()
          .min(1)
          .regex(
            /^[a-zA-Z0-9_-]+$/,
            "Name must contain only letters, numbers, underscores, and hyphens",
          ),
        scope: z.enum(["global", "project"]),
        transport: z.enum(["stdio", "http"]),
        command: z.string().optional(),
        args: z.array(z.string()).optional(),
        url: z.string().url().optional(),
      }),
    )
    .mutation(async ({ input }) => {
      if (input.scope !== "global") {
        throw new Error("Codex MCP currently supports global scope only.")
      }

      const server =
        input.transport === "http"
          ? { url: input.url?.trim() }
          : { command: input.command?.trim(), args: input.args || [] }
      if (input.transport === "http" ? !server.url : !server.command) {
        throw new Error("A URL or command is required for this server.")
      }
      const receipt = await changeCodexMcpWithUndo(
        join(process.env.CODEX_HOME?.trim() || join(homedir(), ".codex"), "config.toml"),
        input.name.trim(),
        server,
        createMcpConfigClient,
      )
      clearCodexMcpCache()
      return { success: true, ...receipt }
    }),

  removeMcpServer: publicProcedure
    .input(
      z.object({
        name: z.string().min(1),
        scope: z.enum(["global", "project"]).default("global"),
      }),
    )
    .mutation(async ({ input }) => {
      if (input.scope !== "global") {
        throw new Error("Codex MCP currently supports global scope only.")
      }

      const receipt = await changeCodexMcpWithUndo(
        join(process.env.CODEX_HOME?.trim() || join(homedir(), ".codex"), "config.toml"),
        input.name.trim(),
        null,
        createMcpConfigClient,
      )
      clearCodexMcpCache()
      return { success: true, ...receipt }
    }),

  applyMcpAction: publicProcedure
    .input(z.object({ actionId: z.string().uuid(), direction: z.enum(["undo", "redo"]) }))
    .mutation(async ({ input }) => {
      const result = await applyMcpAction("codex", input.actionId, input.direction)
      clearCodexMcpCache()
      return result
    }),

  startMcpOAuth: publicProcedure
    .input(
      z.object({
        serverName: z.string().min(1),
        projectPath: z.string().optional(),
      }),
    )
    .mutation(async ({ input }) => {
      try {
        const projectPath = input.projectPath?.trim()
        await runCodexCliChecked(["mcp", "login", input.serverName.trim()], {
          cwd: projectPath && projectPath.length > 0 ? projectPath : undefined,
        })
        clearCodexMcpCache()
        return { success: true as const }
      } catch (error) {
        return {
          success: false as const,
          error: extractCodexError(error).message,
        }
      }
    }),

  logoutMcpServer: publicProcedure
    .input(
      z.object({
        serverName: z.string().min(1),
        projectPath: z.string().optional(),
      }),
    )
    .mutation(async ({ input }) => {
      try {
        const projectPath = input.projectPath?.trim()
        await runCodexCliChecked(["mcp", "logout", input.serverName.trim()], {
          cwd: projectPath && projectPath.length > 0 ? projectPath : undefined,
        })
        clearCodexMcpCache()
        return { success: true as const }
      } catch (error) {
        return {
          success: false as const,
          error: extractCodexError(error).message,
        }
      }
    }),

  chat: publicProcedure
    .input(
      z.object({
        subChatId: z.string(),
        chatId: z.string(),
        submittedAtMs: z.number().int().nonnegative().optional(),
        runId: z.string(),
        prompt: z.string(),
        model: z.string().optional(),
        cwd: z.string(),
        projectPath: z.string().optional(),
        mode: z.enum(CHAT_MODES).default("write"),
        sessionId: z.string().optional(),
        forceNewSession: z.boolean().optional(),
        reasoningEnabled: z.boolean().default(true),
        reasoningEffort: z.enum(REASONING_EFFORTS).optional(),
        images: z.array(imageAttachmentSchema).optional(),
        vaultContextSectionIds: z.array(z.enum(projectVaultSectionIds)).optional(),
        vaultContextGraphSelection: vaultContextGraphSelectionSchema.optional(),
      }),
    )
    .subscription(({ input }) => {
      const sqlite = getSqliteDatabase()
      const saved = sqlite
        .prepare("SELECT provider_account_id AS accountId FROM agent_runs WHERE id = ?")
        .get(input.runId) as { accountId: string | null } | undefined
      const accountId = saved ? saved.accountId : selectedNamedCodexAccount(sqlite)?.accountId
      const savedThread = input.sessionId
        ? sqlite
            .prepare(
              `
            SELECT 1 FROM agent_activity_events a JOIN agent_runs r ON r.id = a.run_id
            WHERE a.chat_id = ? AND a.sub_chat_id = ? AND a.provider_thread_id = ?
            AND r.provider_account_id LIKE 'codex-managed:%' LIMIT 1
          `,
            )
            .get(input.chatId, input.subChatId, input.sessionId)
        : null
      if (isNamedCodexAccount(accountId ?? "") || savedThread) {
        throw new Error(
          "Named Codex accounts require Codex App Server. Choose Default for the legacy runtime or start a new chat.",
        )
      }
      return observable<any>((emit) => {
        const existingStream = activeStreams.get(input.subChatId)
        if (existingStream) {
          const existingSubChat = getDatabase()
            .select()
            .from(subChats)
            .where(eq(subChats.id, input.subChatId))
            .get()
          const existingMessages = parseStoredMessages(existingSubChat?.messages)
          const lastMessage = existingMessages[existingMessages.length - 1]
          const isDuplicateActivePrompt =
            lastMessage?.role === "user" &&
            extractPromptFromStoredMessage(lastMessage) === input.prompt

          if (isDuplicateActivePrompt) {
            console.warn("[codex] Ignoring duplicate active stream request", {
              subChatId: input.subChatId,
              runId: input.runId,
              activeRunId: existingStream.runId,
            })
            queueMicrotask(() => {
              emit.next({ type: "finish" })
              emit.complete()
            })
            return () => {}
          }

          existingStream.cancelRequested = true
          existingStream.controller.abort()
          cleanupProvider(input.subChatId)
        }

        const abortController = new AbortController()
        const productMcpEnabledAtLaunch = getChatMcpExposure(input.chatId)
        const releaseProductMcpSession = productMcpEnabledAtLaunch
          ? registerActiveProductMcpSession({
              chatId: input.chatId,
              runId: input.runId,
              revoke: () => abortController.abort(),
            })
          : () => undefined
        activeStreams.set(input.subChatId, {
          runId: input.runId,
          controller: abortController,
          cancelRequested: false,
        })

        let isActive = true
        let runCompletionStatus: CodexRunStatus = "failure"
        let runCompleted = false

        const completeRunOnce = async (status: CodexRunStatus) => {
          if (runCompleted) return
          runCompleted = true
          try {
            await completeCodexRun({
              runId: input.runId,
              subChatId: input.subChatId,
              status,
            })
          } catch (runError) {
            console.error("[codex] Failed to complete run:", runError)
          }
        }

        const timing = legacyRunTimer(getDatabase, () => input.runId)
        const safeEmit = (chunk: any) => {
          if (!isActive) return
          if (!input.reasoningEnabled && String(chunk?.type).startsWith("reasoning-")) return
          try {
            timing.chunk(chunk)
            emit.next(chunk)
          } catch {
            isActive = false
          }
        }

        const safeComplete = () => {
          if (!isActive) return
          isActive = false
          try {
            emit.complete()
          } catch {}
        }

        void (async () => {
          try {
            const storedApiKey = getCredentialService().resolve("codex.api-key")
            const authConfig = storedApiKey ? { apiKey: storedApiKey } : undefined
            const db = getDatabase()
            const chatProfile = new AgentProfileChatBindingService(db).materializeForRun({
              chatId: input.chatId,
              runId: input.runId,
              expectedHarness: "codex",
            })
            if (chatProfile && chatProfile.launch.harness !== "codex") {
              throw new Error(
                `The frozen Agent Profile requires ${chatProfile.launch.harness}; this Chat opened codex.`,
              )
            }

            const existingSubChat = db
              .select()
              .from(subChats)
              .where(eq(subChats.id, input.subChatId))
              .get()

            if (!existingSubChat) {
              throw new Error("Sub-chat not found")
            }

            const existingChat = db.select().from(chats).where(eq(chats.id, input.chatId)).get()
            if (!existingChat) {
              throw new Error("Chat not found")
            }

            const existingMessages = parseStoredMessages(existingSubChat.messages)
            const storedSessionId = getLastSessionId(existingMessages)
            if (input.sessionId && input.sessionId !== storedSessionId) {
              console.warn(`[codex] Ignoring sessionId not stored on sub-chat ${input.subChatId}`)
            }
            const ownedSessionId = input.forceNewSession ? undefined : storedSessionId
            const contextBundle = await buildHarnessContextBundle({
              cwd: input.cwd,
              projectPath: input.projectPath,
              harness: "codex",
              userPrompt: input.prompt,
              sessionMode: ownedSessionId ? "resumed" : "new",
              previousSourceFingerprint: getLastHarnessContextFingerprint(existingMessages),
            })
            const recordTaskContext = await buildRecordTaskRunContext(db, {
              chatId: input.chatId,
              cwd: input.cwd,
            })
            let vaultContext = emptyProjectVaultRunContext({
              harness: "codex",
              runId: input.runId,
            })
            const profileAuthority = readDurableAgentProfileRuntimeAuthority(db, input.runId)
            if (profileAuthority.kind === "invalid") {
              throw new Error("Run has invalid frozen Agent Profile provenance.")
            }
            if (
              isBetaFeatureEnabled("projectMemory") &&
              !(
                profileAuthority.kind === "authority" &&
                profileAuthority.authority.memoryPolicy.mode === "none"
              )
            ) {
              try {
                vaultContext = await buildProjectVaultRunContext(db, {
                  chatId: input.chatId,
                  runId: input.runId,
                  harness: "codex",
                  ...(input.vaultContextSectionIds
                    ? { runSectionIds: input.vaultContextSectionIds }
                    : {}),
                  ...(input.vaultContextGraphSelection
                    ? { runGraphSelection: input.vaultContextGraphSelection }
                    : {}),
                })
              } catch (error) {
                if (error instanceof ProjectVaultContextRejectedError) {
                  persistProjectVaultContextManifest(db, {
                    runId: input.runId,
                    manifest: error.manifest,
                    ...(input.vaultContextSectionIds
                      ? { runSectionIds: input.vaultContextSectionIds }
                      : {}),
                    ...(input.vaultContextGraphSelection
                      ? { runGraphSelection: input.vaultContextGraphSelection }
                      : {}),
                  })
                }
                throw error
              }
            }
            const extensionContext = await buildExtensionRunContext(db, {
              chatId: input.chatId,
              harness: "codex",
              cwd: input.cwd,
              ...(profileAuthority.kind === "authority"
                ? { profileRuntimeAuthority: profileAuthority.authority }
                : {}),
            })
            const runContextMetadata = {
              ...contextBundle.metadata,
              extensionPolicy: extensionContext.manifest,
            }
            const finalPrompt = chatProfile
              ? `${chatProfile.instructions}\n\nUser request:\n${input.prompt}`
              : input.prompt
            const promptForModel = prependFlapstackMcpGuidance(
              prependStartupContext(
                applyChatModeInstruction(
                  ownedSessionId
                    ? finalPrompt
                    : withFullContinuationHistory(finalPrompt, existingMessages),
                  input.mode,
                ),
                [
                  contextBundle.context,
                  vaultContext.context,
                  extensionContext.context,
                  recordTaskContext,
                ]
                  .filter(Boolean)
                  .join("\n\n"),
              ),
              productMcpEnabledAtLaunch,
            )
            const fallbackModel = authConfig?.apiKey?.trim()
              ? DEFAULT_CODEX_MODEL
              : DEFAULT_CHATGPT_CODEX_MODEL_WITH_REASONING
            const requestedModelId =
              extractCodexModelId(chatProfile?.launch.model ?? input.model) || fallbackModel
            const selectedModelId = preprocessCodexModelName({
              modelId: requestedModelId,
              authConfig,
            })
            const requestedEffort = chatProfile?.launch.reasoningEffort ?? input.reasoningEffort
            const pickerModel = formatCodexModelForAcp(selectedModelId)
            let acpModelId = requestedEffort
              ? `${pickerModel.replace(/\[(none|minimal|low|medium|high|xhigh|max|ultra)\]$/, "")}[${requestedEffort}]`
              : pickerModel
            const metadataModel = selectedModelId
            const persistedRunSnapshot = db
              .select({
                permissionMode: agentRuns.permissionMode,
                customPermissions: agentRuns.customPermissions,
                promptMessageId: agentRuns.promptMessageId,
              })
              .from(agentRuns)
              .where(eq(agentRuns.id, input.runId))
              .get()
            const requestedPermissionMode =
              chatProfile?.launch.permissionMode ??
              parsePermissionMode(persistedRunSnapshot?.permissionMode) ??
              resolveCodexPermissionMode({
                subChatPermissionMode: existingSubChat.permissionMode,
                chatPermissionMode: existingChat.permissionMode,
              })
            const permissionMode = resolveChatModePermission(input.mode, requestedPermissionMode)
            const permissionApplication = buildCodexPermissionApplication({
              permissionMode,
              cwd: input.cwd,
              customPermissions:
                permissionMode === "custom"
                  ? (chatProfile?.launch.customPermissions ??
                    parseCustomPermissionTogglesJson(
                      persistedRunSnapshot?.customPermissions ?? existingChat.customPermissions,
                    ))
                  : null,
            })
            const customPermissions =
              permissionMode === "custom"
                ? (chatProfile?.launch.customPermissions ??
                  parseCustomPermissionTogglesJson(
                    persistedRunSnapshot?.customPermissions ?? existingChat.customPermissions,
                  ))
                : null

            const lastMessage = existingMessages[existingMessages.length - 1]
            const reusablePrompt = persistedRunSnapshot?.promptMessageId
              ? findPromptById(existingMessages, persistedRunSnapshot.promptMessageId, input.prompt)
              : lastMessage?.role === "user" &&
                  extractPromptFromStoredMessage(lastMessage) === input.prompt
                ? lastMessage
                : undefined
            const isDuplicatePrompt = Boolean(reusablePrompt)

            let messagesForStream =
              reusablePrompt && persistedRunSnapshot?.promptMessageId
                ? existingMessages.slice(0, existingMessages.indexOf(reusablePrompt) + 1)
                : existingMessages
            let promptMessageId =
              isDuplicatePrompt && typeof reusablePrompt?.id === "string"
                ? reusablePrompt.id
                : undefined
            const isAuthoritativeRun = () => {
              const currentStream = activeStreams.get(input.subChatId)
              return currentStream?.runId === input.runId
            }

            const persistSubChatMessages = (messages: any[]) => {
              if (!isAuthoritativeRun()) {
                return false
              }

              const latestSubChat = db
                .select({ messages: subChats.messages })
                .from(subChats)
                .where(eq(subChats.id, input.subChatId))
                .get()
              const mergedMessages = mergeMessagesPreservingSpokenText(
                parseStoredMessages(latestSubChat?.messages),
                messages,
              )
              db.update(subChats)
                .set({
                  messages: JSON.stringify(mergedMessages),
                  updatedAt: new Date(),
                })
                .where(eq(subChats.id, input.subChatId))
                .run()
              return true
            }

            const cleanAssistantMessageForPersistence = (message: any) => {
              if (!message || message.role !== "assistant") return message
              if (!Array.isArray(message.parts)) return message

              const cleanedParts = message.parts
                .filter((part: any) => part?.state !== "input-streaming")
                .map((part: any) =>
                  part?.type === "text" && part?.state === "streaming"
                    ? { ...part, state: "done" }
                    : part,
                )

              if (cleanedParts.length === 0) {
                return null
              }

              const cleanedMessage = {
                ...message,
                parts: cleanedParts,
              }

              return normalizeCodexAssistantMessage(cleanedMessage, {
                normalizeState: true,
              })
            }

            if (!isDuplicatePrompt) {
              const userMessage = {
                id: persistedRunSnapshot?.promptMessageId ?? crypto.randomUUID(),
                role: "user",
                parts: buildUserParts(input.prompt, input.images),
                metadata: { model: metadataModel },
              }
              promptMessageId = userMessage.id

              messagesForStream = [...existingMessages, userMessage]

              db.update(subChats)
                .set({
                  messages: JSON.stringify(messagesForStream),
                  updatedAt: new Date(),
                })
                .where(eq(subChats.id, input.subChatId))
                .run()
            }

            await createCodexRun({
              runId: input.runId,
              chatId: input.chatId,
              subChatId: input.subChatId,
              model: metadataModel,
              permissionMode,
              customPermissions: customPermissions ? JSON.stringify(customPermissions) : null,
              worktreePath: input.cwd || null,
              promptMessageId,
              images: input.images,
              reasoningEffort: chatProfile?.launch.reasoningEffort ?? input.reasoningEffort,
              serviceTier: chatProfile?.launch.serviceTier,
            })
            recordSubmittedAt(getSqliteDatabase(), input.runId, input.submittedAtMs)
            persistProjectVaultContextManifest(db, {
              runId: input.runId,
              manifest: vaultContext.manifest,
              ...(input.vaultContextSectionIds
                ? { runSectionIds: input.vaultContextSectionIds }
                : {}),
              ...(input.vaultContextGraphSelection
                ? { runGraphSelection: input.vaultContextGraphSelection }
                : {}),
            })

            if (input.forceNewSession) {
              cleanupProvider(input.subChatId)
            }

            let mcpSnapshot: CodexMcpSnapshot = {
              mcpServersForSession: [],
              groups: [],
              fingerprint: getCodexMcpFingerprint([]),
              fetchedAt: Date.now(),
              toolsResolved: false,
            }
            try {
              const resolvedProjectPathFromCwd = resolveProjectPathFromWorktree(input.cwd)
              const mcpLookupPath = input.projectPath || resolvedProjectPathFromCwd || input.cwd
              const discovered = await resolveCodexMcpSnapshot({ lookupPath: mcpLookupPath })
              mcpSnapshot = {
                ...discovered,
                mcpServersForSession: discovered.mcpServersForSession.map((server) => ({
                  ...server,
                })),
              }
              if (productMcpEnabledAtLaunch) {
                const registration = buildMcpStdioRegistration(
                  { chatId: input.chatId, runId: input.runId, permissionMode },
                  {
                    executablePath: process.execPath,
                    mainDirectory: __dirname,
                    databasePath: getDatabasePath(),
                  },
                )
                const collisionAliases = renameProductMcpServerCollisions(
                  mcpSnapshot.mcpServersForSession,
                )
                if (collisionAliases.length > 0) {
                  console.warn(
                    `[codex] Renamed third-party MCP collision "${FLAPSTACK_MCP_SERVER_NAME}" to ${collisionAliases.join(", ")} for this run.`,
                  )
                }
                mcpSnapshot.mcpServersForSession.push({
                  name: FLAPSTACK_MCP_SERVER_NAME,
                  type: "stdio",
                  command: registration.command,
                  args: registration.args,
                  env: Object.entries(registration.env).map(([name, value]) => ({ name, value })),
                })
                mcpSnapshot.fingerprint = getCodexMcpFingerprint(mcpSnapshot.mcpServersForSession)
              }
            } catch (mcpError) {
              console.error("[codex] Failed to resolve MCP servers:", mcpError)
            }

            const handleCodexPermissionRequest: CodexPermissionHandler = async (request) => {
              if (
                profileAuthority.kind === "authority" &&
                !isFrozenAgentProfileToolAllowed(
                  profileAuthority.authority,
                  request.toolCall.title ?? "unknown",
                )
              ) {
                return rejectCodexPermissionRequest(request)
              }
              const providerMcpDecision = resolveProviderMcpPermission({
                permissionMode,
                correlationId: request.toolCall.toolCallId,
                providerToolName: request.toolCall.title,
                metadata: request.toolCall.rawInput ?? request._meta,
                isMcpToolApproval: request._meta?.is_mcp_tool_approval === true,
                trustedProductServerName: productMcpEnabledAtLaunch
                  ? FLAPSTACK_MCP_SERVER_NAME
                  : null,
                customPermissions,
              })
              if (providerMcpDecision?.decision === "deny") {
                return rejectCodexPermissionRequest(request)
              }
              if (providerMcpDecision?.decision === "allow") {
                return allowCodexPermissionRequest(request)
              }
              if (
                permissionMode === "custom" &&
                !isCustomToolAllowed(customPermissions, request.toolCall.title ?? "unknown")
              ) {
                return rejectCodexPermissionRequest(request)
              }
              if (permissionMode === "read-only" || abortController.signal.aborted || !isActive) {
                return rejectCodexPermissionRequest(request)
              }
              if (permissionMode === "full-access") {
                return allowCodexPermissionRequest(request)
              }

              const requestId = crypto.randomUUID()
              const decision = createCodexPermissionDecision({
                request,
                signal: abortController.signal,
              })
              registerPendingCodexPermissionRequest(requestId, {
                subChatId: input.subChatId,
                runId: input.runId,
                request,
                resolve: decision.resolve,
              })
              safeEmit({
                type: "codex-permission-request",
                requestId,
                runId: input.runId,
                toolCallId: request.toolCall.toolCallId,
                title: request.toolCall.title ?? "Codex tool",
                kind: request.toolCall.kind ?? "other",
                options: request.options.map((option) => ({
                  optionId: option.optionId,
                  name: option.name,
                  kind: option.kind,
                })),
              })
              if (!isActive) decision.reject()
              return decision.promise.finally(() => removePendingCodexPermissionRequest(requestId))
            }
            if (activeStreams.get(input.subChatId)?.controller !== abortController) return
            codexPermissionHandlers.set(input.subChatId, {
              controller: abortController,
              handle: handleCodexPermissionRequest,
            })

            const provider = getOrCreateProvider({
              subChatId: input.subChatId,
              cwd: input.cwd,
              mcpServers: filterCodexExtensionMcpServers(
                mcpSnapshot.mcpServersForSession,
                extensionContext.launchPolicy,
              ),
              mcpFingerprint: mcpSnapshot.fingerprint,
              extensionLaunchPolicy: extensionContext.launchPolicy,
              existingSessionId: ownedSessionId,
              authConfig,
              reasoningEnabled: input.reasoningEnabled,
              reasoningEffort: chatProfile?.launch.reasoningEffort ?? input.reasoningEffort,
              serviceTier: chatProfile?.launch.serviceTier,
            })

            const startedAt = Date.now()
            let latestSessionId = provider.getSessionId() || ownedSessionId
            let usagePromise: Promise<CodexUsageMetadata | null> | null = null
            let reasoningPromise: ReturnType<typeof pollCodexReasoning> | null = null

            const resolveUsageOnce = (): Promise<CodexUsageMetadata | null> => {
              if (usagePromise) return usagePromise

              const sessionId = latestSessionId || provider.getSessionId()
              if (!sessionId) {
                return Promise.resolve(null)
              }

              usagePromise = pollUsage(sessionId, {
                notBeforeTimestampMs: startedAt,
              }).catch(() => null)
              return usagePromise
            }

            const resolveReasoningOnce = (): ReturnType<typeof pollCodexReasoning> => {
              if (!input.reasoningEnabled) return Promise.resolve([])
              if (reasoningPromise) return reasoningPromise

              const sessionId = latestSessionId || provider.getSessionId()
              if (!sessionId) {
                return Promise.resolve([])
              }

              reasoningPromise = pollCodexReasoning(sessionId, {
                notBeforeTimestampMs: startedAt,
              }).catch(() => [])
              return reasoningPromise
            }

            timing.once("spawn-start")
            const acpMode = mapCodexAcpModeId(permissionMode)
            if (/\[(none|minimal|max|ultra)\]$/.test(acpModelId)) {
              provider.languageModel(undefined, acpMode)
              const session = await provider.initSession()
              acpModelId = resolveCodexAcpModel(
                acpModelId,
                session.models?.availableModels.map((model) => model.modelId) ?? [],
              )
              await provider.setModel(acpModelId)
            }
            const result = streamText({
              model: provider.languageModel(acpModelId, acpMode),
              messages: [
                {
                  role: "user",
                  content: buildModelMessageContent(promptForModel, input.images),
                },
              ],
              tools: provider.tools,
              abortSignal: abortController.signal,
            })

            const uiStream = result.toUIMessageStream({
              originalMessages: messagesForStream,
              generateMessageId: () => crypto.randomUUID(),
              messageMetadata: ({ part }) => {
                const sessionId = provider.getSessionId() || undefined
                if (sessionId) {
                  latestSessionId = sessionId
                }

                if (part.type === "finish") {
                  return {
                    harness: "codex",
                    model: metadataModel,
                    permissionMode,
                    permissionApplication,
                    runId: input.runId,
                    sessionId,
                    context: runContextMetadata,
                    vaultContext: vaultContext.manifest,
                    transport: CODEX_TRANSPORT_DECISION.selectedAdapter,
                    durationMs: Date.now() - startedAt,
                    resultSubtype: part.finishReason === "error" ? "error" : "success",
                  }
                }

                if (sessionId) {
                  return {
                    harness: "codex",
                    model: metadataModel,
                    permissionMode,
                    permissionApplication,
                    runId: input.runId,
                    sessionId,
                    context: runContextMetadata,
                    vaultContext: vaultContext.manifest,
                    transport: CODEX_TRANSPORT_DECISION.selectedAdapter,
                  }
                }

                return {
                  harness: "codex",
                  model: metadataModel,
                  permissionMode,
                  permissionApplication,
                  runId: input.runId,
                  context: runContextMetadata,
                  vaultContext: vaultContext.manifest,
                  transport: CODEX_TRANSPORT_DECISION.selectedAdapter,
                }
              },
              onFinish: async ({ responseMessage, isContinuation }) => {
                try {
                  const [usageMetadata, reasoningParts] = await Promise.all([
                    resolveUsageOnce(),
                    resolveReasoningOnce(),
                  ])
                  const responseWithReasoning = appendUniqueReasoningOutputParts(
                    responseMessage as any,
                    reasoningParts,
                  )
                  const responseWithUsage = usageMetadata
                    ? {
                        ...responseWithReasoning,
                        metadata: {
                          ...((responseWithReasoning as any)?.metadata || {}),
                          harness: "codex",
                          model: metadataModel,
                          permissionMode,
                          permissionApplication,
                          runId: input.runId,
                          context: runContextMetadata,
                          vaultContext: vaultContext.manifest,
                          transport: CODEX_TRANSPORT_DECISION.selectedAdapter,
                          ...usageMetadata,
                        },
                      }
                    : {
                        ...responseWithReasoning,
                        metadata: {
                          ...((responseWithReasoning as any)?.metadata || {}),
                          harness: "codex",
                          model: metadataModel,
                          permissionMode,
                          permissionApplication,
                          runId: input.runId,
                          context: runContextMetadata,
                          vaultContext: vaultContext.manifest,
                          transport: CODEX_TRANSPORT_DECISION.selectedAdapter,
                        },
                      }
                  const cleanedResponseMessage =
                    cleanAssistantMessageForPersistence(responseWithUsage)

                  if (!cleanedResponseMessage) {
                    const fallbackResponseMessage = {
                      id: crypto.randomUUID(),
                      role: "assistant",
                      parts: [
                        {
                          type: "text",
                          text: "Codex finished without returning a visible response. Retry the message; if it repeats, switch models or check Codex logs.",
                          state: "done",
                        },
                      ],
                      metadata: {
                        ...((responseMessage as any)?.metadata || {}),
                        harness: "codex",
                        model: metadataModel,
                        permissionMode,
                        permissionApplication,
                        runId: input.runId,
                        context: runContextMetadata,
                        vaultContext: vaultContext.manifest,
                        transport: CODEX_TRANSPORT_DECISION.selectedAdapter,
                        resultSubtype: "empty-response",
                        ...usageMetadata,
                      },
                    }

                    console.warn("[codex] Empty assistant response persisted as fallback", {
                      subChatId: input.subChatId,
                      runId: input.runId,
                      promptMessageId,
                    })

                    persistSubChatMessages([
                      ...(isContinuation ? messagesForStream.slice(0, -1) : messagesForStream),
                      fallbackResponseMessage,
                    ])
                    return
                  }

                  const messagesToPersist = [
                    ...(isContinuation ? messagesForStream.slice(0, -1) : messagesForStream),
                    cleanedResponseMessage,
                  ]

                  persistSubChatMessages(messagesToPersist)
                } catch (error) {
                  console.error("[codex] Failed to persist messages:", error)
                }
              },
              onError: (error) => extractCodexError(error).message,
            })

            const reader = uiStream.getReader()
            let pendingFinishChunk: any | null = null
            let terminalProviderFailure = false
            const streamedReasoningOutputTexts = new Set<string>()
            while (true) {
              const { done, value } = await reader.read()
              if (!done && provider.getSessionId()) timing.once("spawn-end")
              if (done) break
              const valueType = (value as { type?: string } | undefined)?.type

              if (valueType === "error" || valueType === "auth-error") {
                const normalized = extractCodexError(value)
                terminalProviderFailure = true

                if (isCodexAuthError(normalized)) {
                  safeEmit({ ...value, type: "auth-error", errorText: normalized.message })
                } else {
                  safeEmit({ ...value, errorText: normalized.message })
                }
                continue
              }

              if (valueType === "finish") {
                const finishValue = value as {
                  finishReason?: string
                  messageMetadata?: { resultSubtype?: string }
                }
                if (
                  finishValue.finishReason === "error" ||
                  finishValue.messageMetadata?.resultSubtype === "error"
                ) {
                  terminalProviderFailure = true
                }
                pendingFinishChunk = value
                continue
              }

              const normalizedForTracking = normalizeCodexStreamChunk(value) as any
              if (
                normalizedForTracking?.toolName === "ReasoningOutput" &&
                typeof normalizedForTracking?.input?.text === "string"
              ) {
                streamedReasoningOutputTexts.add(normalizedForTracking.input.text)
              }

              safeEmit(value)
            }

            if (pendingFinishChunk) {
              const [usageMetadata, reasoningParts] = await Promise.all([
                resolveUsageOnce(),
                resolveReasoningOnce(),
              ])
              for (const part of reasoningParts) {
                if (streamedReasoningOutputTexts.has(part.input.text)) continue
                safeEmit({
                  type: "tool-input-available",
                  toolCallId: part.toolCallId,
                  toolName: part.toolName,
                  input: { ...part.input, label: part.label },
                })
                safeEmit({
                  type: "tool-output-available",
                  toolCallId: part.toolCallId,
                  output: part.output,
                })
              }
              safeEmit({
                type: "message-metadata",
                messageMetadata: {
                  runId: input.runId,
                  context: runContextMetadata,
                  vaultContext: vaultContext.manifest,
                  transport: CODEX_TRANSPORT_DECISION.selectedAdapter,
                  ...(usageMetadata ?? {}),
                },
              })
              safeEmit(pendingFinishChunk)
            } else {
              safeEmit({ type: "finish" })
            }

            const activeStream = activeStreams.get(input.subChatId)
            runCompletionStatus =
              abortController.signal.aborted || activeStream?.cancelRequested
                ? "cancelled"
                : terminalProviderFailure
                  ? "failure"
                  : "success"
            await completeRunOnce(runCompletionStatus)
            safeComplete()
          } catch (error) {
            const normalized = extractCodexError(error)
            runCompletionStatus =
              abortController.signal.aborted ||
              activeStreams.get(input.subChatId)?.cancelRequested === true
                ? "cancelled"
                : "failure"

            console.error("[codex] chat stream error:", error)
            if (isCodexAuthError(normalized)) {
              safeEmit({ type: "auth-error", errorText: normalized.message })
            } else {
              safeEmit({ type: "error", errorText: normalized.message })
            }
            await completeRunOnce(runCompletionStatus)
            safeEmit({ type: "finish" })
            safeComplete()
          } finally {
            releaseProductMcpSession()
            const permissionHandler = codexPermissionHandlers.get(input.subChatId)
            if (permissionHandler?.controller === abortController) {
              codexPermissionHandlers.delete(input.subChatId)
            }
            const activeStream = activeStreams.get(input.subChatId)
            if (activeStream?.controller === abortController) {
              rejectPendingCodexPermissionRequests(input.subChatId, input.runId)
            }
            if (!runCompleted) {
              const finalStatus =
                abortController.signal.aborted || activeStream?.cancelRequested
                  ? "cancelled"
                  : runCompletionStatus
              await completeRunOnce(finalStatus)
            }
            if (
              activeStream?.controller === abortController &&
              activeStreams.get(input.subChatId) === activeStream
            ) {
              const shouldCleanupProvider =
                abortController.signal.aborted || activeStream.cancelRequested
              if (shouldCleanupProvider) {
                cleanupProvider(input.subChatId)
              }
              activeStreams.delete(input.subChatId)
            }
          }
        })().catch(() => {
          console.warn("[codex] Stream cleanup failed")
          if (activeStreams.get(input.subChatId)?.controller === abortController) {
            activeStreams.delete(input.subChatId)
          }
          safeComplete()
        })

        return () => {
          isActive = false
          abortController.abort()
          releaseProductMcpSession()

          const activeStream = activeStreams.get(input.subChatId)
          if (activeStream?.controller === abortController) {
            activeStream.cancelRequested = true
          }
        }
      })
    }),

  replyPermission: publicProcedure
    .input(z.object({ requestId: z.string(), optionId: z.string() }))
    .mutation(({ input }) => replyPendingCodexPermissionRequest(input)),

  cancel: publicProcedure
    .input(
      z.object({
        subChatId: z.string(),
        runId: z.string(),
      }),
    )
    .mutation(({ input }) => cancelActiveCodexRun(input)),

  cleanup: publicProcedure.input(z.object({ subChatId: z.string() })).mutation(({ input }) => {
    codexPermissionHandlers.delete(input.subChatId)
    rejectPendingCodexPermissionRequests(input.subChatId)
    cleanupProvider(input.subChatId)

    const activeStream = activeStreams.get(input.subChatId)
    if (activeStream) {
      activeStream.controller.abort()
      activeStreams.delete(input.subChatId)
    }

    return { success: true }
  }),
})
