import { fullContinuationHistory, withFullContinuationHistory } from "../../chat-handoff"
import { resolveInteractiveRuntime } from "../../agent-runtime/interactive-chat"
import { changeClaudeMcpWithUndo } from "../../claude-mcp-actions"
import { applyMcpAction } from "../../mcp-action-history"
import { buildRecordTaskRunContext } from "../../project-records/run-context"
import { fetchToolsForServer } from "../../claude/mcp-discovery"
import { observable } from "@trpc/server/observable"
import { and, eq } from "drizzle-orm"
import { app, BrowserWindow, safeStorage } from "electron"
import * as fs from "fs/promises"
import * as os from "os"
import path from "path"
import { z } from "zod"
import { setConnectionMethod } from "../../analytics"
import { agentInputLifecycle } from "../../agent-input/service"
import { sleep } from "../../../../shared/sleep"
import { classifyProviderLimitError } from "../../../../shared/provider-limit-error"
import {
  formatClaudeInputAnswers,
  normalizeClaudeInputQuestions,
} from "../../agent-input/claude-adapter"
import {
  buildClaudeEnv,
  checkOfflineFallback,
  createTransformer,
  getBundledClaudeBinaryPath,
  logClaudeEnv,
  logRawClaudeMessage,
  type UIMessageChunk,
} from "../../claude"
import { getExistingClaudeToken } from "../../claude-token"
import { decryptClaudeCredential } from "../../claude-credential-storage"
import { resolveClaudeAccountToken } from "../../provider-accounts/claude-token"
import {
  clearClaudeStreamIfOwned,
  persistClaudeMessagesForStream,
} from "../../claude/message-persistence"
import {
  getMergedGlobalMcpServers,
  getMergedLocalProjectMcpServers,
  GLOBAL_MCP_PATH,
  readClaudeConfig,
  readClaudeDirConfig,
  readProjectMcpJson,
  removeMcpServerConfig,
  resolveProjectPathFromWorktree,
  updateClaudeConfigAtomic,
  updateMcpServerConfig,
  type ClaudeConfig,
  type McpServerConfig,
} from "../../claude-config"
import {
  agentRuns,
  chats,
  getDatabase,
  getDatabasePath,
  getSqliteDatabase,
  projects as projectsTable,
  subChats,
  tasks as tasksTable,
} from "../../db"
import { bindVisualCaptureImagesToRun } from "../../visual-capture/run-provenance"
import {
  buildMcpStdioRegistration,
  FLAPSTACK_MCP_SERVER_NAME,
  renameProductMcpRecordCollisions,
} from "../../mcp-control/registration"
import { childHarnessEnvironment, isOwnerRegistration } from "../../mcp-control/child-registration"
import { resolveProviderMcpPermission } from "../../mcp-control/provider-permissions"
import { getChatMcpExposure, registerActiveProductMcpSession } from "../../mcp-control/exposure"
import { FLAPSTACK_MCP_INSTRUCTIONS } from "../../mcp-control/guidance"
import { captureCheckpoint } from "../../checkpoints"
import { cancelStaleRunningRuns, completeAgentRun } from "../../agent-run-lifecycle"
import { assertSubChatNotRewinding } from "../../sub-chat-rewind-guard"
import { constructRuntimeSnapshot, runtimePermissionSnapshot } from "../../agent-runtime/snapshot"
import { assertFlapstackNativeProviderRouter } from "../../agent-runtime/provider-router-guard"
import { legacyRunTimer, recordSubmittedAt } from "../../run-timings"
import {
  buildHarnessContextBundle,
  getLastHarnessContextFingerprint,
  prependStartupContext,
} from "../../harness/launch-context"
import { getAgentInputCapability } from "../../harness/input-capabilities"
import type { AgentInputRequest } from "../../../../shared/agent-input"
import {
  applyChatModeInstruction,
  CHAT_MODES,
  resolveChatModePermission,
} from "../../../../shared/chat-mode"
import {
  ensureMcpTokensFresh,
  getMcpAuthStatus,
  startMcpOAuth,
  type McpToolInfo,
} from "../../mcp-auth"
import {
  clearMcpServerSecrets,
  hydrateMcpServerSecrets,
  protectMcpServerSecrets,
  sanitizeMcpServerConfig,
} from "../../mcp-secrets"
import { strictClaudeMcpSdkOptions } from "../../claude-mcp-sdk-options"
import { fetchOAuthMetadata, getMcpBaseUrl } from "../../oauth"
import { discoverPluginMcpServers } from "../../plugins"
import { publicProcedure, router } from "../index"
import { getCredentialService } from "../../credential-service"
import {
  buildExtensionRunContext,
  filterClaudeExtensionMcpServers,
  getClaudeExtensionSdkOptions,
} from "../../extension-management"
import { buildAgentsOption } from "./agent-utils"
import {
  getApprovedPluginMcpServers,
  getApprovedProjectMcpConfigs,
  getEnabledPlugins,
  getProjectMcpConfigApprovalId,
  isProjectMcpConfigApproved,
} from "./claude-settings"
import {
  buildClaudePermissionApplication,
  claudeReadOnlyToolOptions,
  getGlobalDefault,
  mapClaudeSdkPermissionMode,
  parsePermissionMode,
  resolveForRun,
  resolveClaudeRuntimeToolPermission,
  resolveClaudeRuntimeToolPermissionWithBridge,
  type PermissionMode,
} from "../../permissions"
import { parseStoredCustomPermissionCapabilities } from "../../../../shared/permission-capabilities"
import { normalizeClaudeRuntimeEffort } from "../../agent-runtime/claude-code/controls"
import {
  findMissingClaudeSessionMessage,
  isMissingClaudeSessionError,
} from "../../claude/session-recovery"
import {
  buildClaudeSessionResumeOptions,
  getOwnedClaudeSessionId,
  resetClaudeSessionOptionsForFreshRun,
} from "../../claude/session-options"
import { projectVaultSectionIds } from "../../project-vaults/registry"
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

type RunCompletionStatus = "success" | "failure" | "cancelled"
const HARNESS = "claude-code" as const

function parseMentions(prompt: string): {
  cleanedPrompt: string
  agentMentions: string[]
  skillMentions: string[]
  fileMentions: string[]
  folderMentions: string[]
  toolMentions: string[]
} {
  const agentMentions: string[] = []
  const skillMentions: string[] = []
  const fileMentions: string[] = []
  const folderMentions: string[] = []
  const toolMentions: string[] = []

  const mentionRegex = /@\[(file|folder|skill|agent|tool):([^\]]+)\]/g
  let match

  while ((match = mentionRegex.exec(prompt)) !== null) {
    const [, type, name] = match
    switch (type) {
      case "agent":
        agentMentions.push(name)
        break
      case "skill":
        skillMentions.push(name)
        break
      case "file":
        fileMentions.push(name)
        break
      case "folder":
        folderMentions.push(name)
        break
      case "tool":
        if (/^[a-zA-Z0-9_-]+$/.test(name) || /^mcp__[a-zA-Z0-9_-]+__[a-zA-Z0-9_-]+$/.test(name)) {
          toolMentions.push(name)
        }
        break
    }
  }

  let cleanedPrompt = prompt
    .replace(/@\[agent:[^\]]+\]/g, "")
    .replace(/@\[skill:[^\]]+\]/g, "")
    .replace(/@\[tool:[^\]]+\]/g, "")
    .trim()

  cleanedPrompt = cleanedPrompt
    .replace(/@\[file:local:([^\]]+)\]/g, "$1")
    .replace(/@\[file:external:([^\]]+)\]/g, "$1")
    .replace(/@\[folder:local:([^\]]+)\]/g, "$1")
    .replace(/@\[folder:external:([^\]]+)\]/g, "$1")

  if (toolMentions.length > 0) {
    const toolHints = toolMentions
      .map((t) => {
        if (t.startsWith("mcp__")) {
          return `Use the ${t} tool for this request.`
        }
        return `Use tools from the ${t} MCP server for this request.`
      })
      .join(" ")
    cleanedPrompt = `${toolHints}\n\n${cleanedPrompt}`
  }

  return {
    cleanedPrompt,
    agentMentions,
    skillMentions,
    fileMentions,
    folderMentions,
    toolMentions,
  }
}

function decryptToken(encrypted: string, migrateLegacy: (encrypted: string) => void): string {
  return decryptClaudeCredential(encrypted, safeStorage, migrateLegacy)
}

function resolveClaudeRunPermission(chatId: string): PermissionMode {
  const db = getDatabase()
  const chat = db.select().from(chats).where(eq(chats.id, chatId)).get()
  if (!chat) return getGlobalDefault()

  const task = chat.taskId
    ? db.select().from(tasksTable).where(eq(tasksTable.id, chat.taskId)).get()
    : null
  const project = chat.projectId
    ? db.select().from(projectsTable).where(eq(projectsTable.id, chat.projectId)).get()
    : null

  return resolveForRun({
    chatMode: parsePermissionMode(chat.permissionMode),
    taskMode: parsePermissionMode(task?.defaultPermissionMode),
    projectMode: parsePermissionMode(project?.defaultPermissionMode),
    globalMode: getGlobalDefault(),
  }).mode
}

async function createClaudeAgentRun(input: {
  runId?: string
  chatId: string
  subChatId: string
  model?: string | null
  permissionMode: PermissionMode
  customPermissions?: string | null
  worktreePath?: string | null
  promptMessageId?: string
  images?: ImageAttachment[]
  reasoningEffort?: "low" | "medium" | "high" | "xhigh" | "max" | "ultra"
  serviceTier?: string | null
}) {
  assertSubChatNotRewinding(input.subChatId)
  const db = getDatabase()
  const requestedRunId = input.runId ?? crypto.randomUUID()
  const bindVisualContext = async (runId: string) => {
    try {
      await bindVisualCaptureImagesToRun({
        database: getSqliteDatabase(),
        artifactRoot: path.join(app.getPath("userData"), "visual-artifacts"),
        chatId: input.chatId,
        runId,
        images: input.images,
      })
    } catch (error) {
      db.update(agentRuns)
        .set({ status: "failure", completedAt: new Date() })
        .where(and(eq(agentRuns.id, runId), eq(agentRuns.status, "running")))
        .run()
      throw error
    }
  }
  if (input.runId) {
    const existing = db.select().from(agentRuns).where(eq(agentRuns.id, input.runId)).get()
    if (existing) {
      if (existing.status === "running") await bindVisualContext(existing.id)
      return existing
    }
  }
  const runtimeSnapshot = constructRuntimeSnapshot(db, {
    chatId: input.chatId,
    harness: HARNESS,
    model: input.model,
    permission: runtimePermissionSnapshot(input.permissionMode, input.customPermissions ?? null),
    controls: {
      modelEffort: input.reasoningEffort ?? null,
      serviceTier: input.serviceTier ?? null,
    },
  })
  assertFlapstackNativeProviderRouter({ harness: HARNESS, snapshot: runtimeSnapshot })
  cancelStaleRunningRuns(db, { runId: requestedRunId, subChatId: input.subChatId })
  const run = db
    .insert(agentRuns)
    .values({
      ...runtimeSnapshot,
      id: requestedRunId,
      chatId: input.chatId,
      subChatId: input.subChatId,
      harness: HARNESS,
      model: input.model ?? undefined,
      reasoningEffort: input.reasoningEffort ?? null,
      permissionMode: input.permissionMode,
      customPermissions: input.customPermissions ?? null,
      worktreePath: input.worktreePath ?? null,
      promptMessageId: input.promptMessageId,
      status: "running",
    })
    .returning()
    .get()

  db.update(subChats)
    .set({
      harness: HARNESS,
      model: input.model ?? null,
      reasoningEffort: input.reasoningEffort ?? null,
      permissionMode: input.permissionMode,
      worktreePath: input.worktreePath ?? null,
      runStatus: "running",
    })
    .where(eq(subChats.id, input.subChatId))
    .run()

  db.update(chats)
    .set({
      harness: HARNESS,
      model: input.model ?? null,
      reasoningEffort: input.reasoningEffort ?? null,
    })
    .where(eq(chats.id, input.chatId))
    .run()

  await bindVisualContext(run.id)

  try {
    const before = await captureCheckpoint(run.id, input.worktreePath ?? null, "before")
    return db
      .update(agentRuns)
      .set({ beforeCheckpointId: before.id })
      .where(eq(agentRuns.id, run.id))
      .returning()
      .get()
  } catch (error) {
    console.warn("[claude] Failed to capture before checkpoint:", error)
    return run
  }
}

async function completeClaudeAgentRun(
  runId: string | null,
  subChatId: string,
  resolveStatus: () => RunCompletionStatus,
  sdkMessageUuid: string | null,
) {
  if (!runId) return

  const status = resolveStatus()
  await completeAgentRun(getDatabase(), {
    runId,
    subChatId,
    status,
    logLabel: "claude",
    sdkMessageUuid,
  })
}

function getClaudeCodeToken(): string | null {
  return resolveClaudeAccountToken(getDatabase(), decryptToken, getExistingClaudeToken)
}

let cachedClaudeQuery: typeof import("@anthropic-ai/claude-agent-sdk").query | null = null
const getClaudeQuery = async () => {
  if (cachedClaudeQuery) {
    return cachedClaudeQuery
  }
  const sdk = await import("@anthropic-ai/claude-agent-sdk")
  cachedClaudeQuery = sdk.query
  return cachedClaudeQuery
}

type ActiveClaudeSession = {
  runId: string
  controller: AbortController
  cancelRequested: boolean
  cancelRequestedByUser: boolean
}

const activeSessions = new Map<string, ActiveClaudeSession>()

export function hasActiveClaudeSessions(): boolean {
  return activeSessions.size > 0
}

export function abortAllClaudeSessions(): void {
  for (const [subChatId, session] of activeSessions) {
    console.log(`[claude] Aborting session ${subChatId} before reload`)
    session.cancelRequested = true
    session.cancelRequestedByUser = false
    session.controller.abort()
    agentInputLifecycle.cancelByChat(
      subChatId,
      "Application reload cancelled the pending question.",
    )
  }
}

export function cancelActiveClaudeSession(input: { subChatId: string; runId?: string }): {
  cancelled: boolean
  ignoredStale: boolean
} {
  const session = activeSessions.get(input.subChatId)
  if (input.runId && session?.runId !== input.runId) {
    return { cancelled: false, ignoredStale: Boolean(session) }
  }
  if (session) {
    session.cancelRequested = true
    session.cancelRequestedByUser = true
    session.controller.abort()
  }
  const cancelledQuestions = agentInputLifecycle.cancelByChat(input.subChatId, "Session cancelled.")
  return {
    cancelled: Boolean(session || cancelledQuestions),
    ignoredStale: false,
  }
}

export const workingMcpServers = new Map<string, boolean>()

const GLOBAL_SCOPE = "__global__"
function mcpCacheKey(scope: string | null, serverName: string): string {
  return `${scope ?? GLOBAL_SCOPE}::${serverName}`
}

const symlinksCreated = new Set<string>()

const mcpConfigCache = new Map<
  string,
  {
    config: Record<string, any> | undefined
    mtime: number
  }
>()

const projectMcpJsonCache = new Map<
  string,
  {
    servers: Record<string, McpServerConfig>
    mtime: number
  }
>()

async function readProjectMcpJsonCached(
  projectPath: string,
): Promise<Record<string, McpServerConfig>> {
  try {
    const mcpJsonPath = path.join(projectPath, ".mcp.json")
    const stats = await fs.stat(mcpJsonPath).catch(() => null)
    if (!stats) return {}

    const cached = projectMcpJsonCache.get(mcpJsonPath)
    if (cached && cached.mtime === stats.mtimeMs) {
      return cached.servers
    }

    const servers = await readProjectMcpJson(projectPath)
    projectMcpJsonCache.set(mcpJsonPath, {
      servers,
      mtime: stats.mtimeMs,
    })
    return servers
  } catch {
    return {}
  }
}

const PLAN_MODE_BLOCKED_TOOLS = new Set(["Bash", "NotebookEdit"])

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

export type ImageAttachment = z.infer<typeof imageAttachmentSchema>

export function clearClaudeCaches() {
  cachedClaudeQuery = null
  symlinksCreated.clear()
  mcpConfigCache.clear()
  projectMcpJsonCache.clear()
  console.log("[claude] All caches cleared")
}

function getServerStatusFromConfig(serverConfig: McpServerConfig): string {
  const headers = serverConfig.headers as Record<string, string> | undefined
  const { _oauth: oauth, authType } = serverConfig

  if (authType === "none") {
    return "connected"
  }

  if (headers?.Authorization) {
    return "connected"
  }

  if (oauth?.accessToken && !headers?.Authorization) {
    return "needs-auth"
  }

  if (serverConfig.url && ["oauth", "bearer"].includes(authType ?? "")) {
    return "needs-auth"
  }

  return "connected"
}

export async function getAllMcpConfigHandler() {
  try {
    const totalStart = Date.now()

    workingMcpServers.clear()

    const config = await readClaudeConfig()
    const approvedProjectMcpConfigs = new Set(await getApprovedProjectMcpConfigs())

    const convertServers = async (
      servers: Record<string, McpServerConfig> | undefined,
      scope: string | null,
    ) => {
      if (!servers) return []

      const results = await Promise.all(
        Object.entries(servers).map(async ([name, serverConfig]) => {
          const resolvedConfig = hydrateMcpServerSecrets(serverConfig)
          const configObj = sanitizeMcpServerConfig(serverConfig)
          if (serverConfig.disabled === true) {
            return { name, status: "disabled", tools: [], needsAuth: false, config: configObj }
          }
          let status = getServerStatusFromConfig(resolvedConfig)
          const headers = resolvedConfig.headers as Record<string, string> | undefined

          let tools: McpToolInfo[] = []
          let needsAuth = false

          try {
            tools = await fetchToolsForServer(resolvedConfig)
          } catch (error) {
            console.error(`[MCP] Failed to fetch tools for ${name}:`, error)
          }

          const cacheKey = mcpCacheKey(scope, name)
          if (tools.length > 0) {
            status = "connected"
            workingMcpServers.set(cacheKey, true)
          } else {
            workingMcpServers.set(cacheKey, false)
            if (resolvedConfig.url) {
              try {
                const baseUrl = getMcpBaseUrl(resolvedConfig.url)
                const metadata = await fetchOAuthMetadata(baseUrl)
                needsAuth = !!metadata && !!metadata.authorization_endpoint
              } catch {}
            } else if (
              resolvedConfig.authType === "oauth" ||
              resolvedConfig.authType === "bearer"
            ) {
              needsAuth = true
            }

            if (needsAuth && !headers?.Authorization) {
              status = "needs-auth"
            } else {
              status = "failed"
            }
          }

          return { name, status, tools, needsAuth, config: configObj }
        }),
      )

      return results
    }

    const groupTasks: Array<{
      groupName: string
      projectPath: string | null
      promise: Promise<{
        mcpServers: Array<{
          name: string
          status: string
          tools: McpToolInfo[]
          needsAuth: boolean
          config: Record<string, unknown>
        }>
        duration: number
      }>
    }> = []

    let claudeDirConfig: ClaudeConfig = {}
    try {
      claudeDirConfig = await readClaudeDirConfig()
    } catch {}

    const mergedGlobalServers = await getMergedGlobalMcpServers(config, claudeDirConfig)
    if (Object.keys(mergedGlobalServers).length > 0) {
      groupTasks.push({
        groupName: "Global",
        projectPath: null,
        promise: (async () => {
          const start = Date.now()
          const freshServers = await ensureMcpTokensFresh(mergedGlobalServers, GLOBAL_MCP_PATH)
          const mcpServers = await convertServers(freshServers, null)
          return { mcpServers, duration: Date.now() - start }
        })(),
      })
    } else {
      groupTasks.push({
        groupName: "Global",
        projectPath: null,
        promise: Promise.resolve({ mcpServers: [], duration: 0 }),
      })
    }

    const allProjectPaths = new Set<string>()
    if (config.projects) {
      for (const p of Object.keys(config.projects)) allProjectPaths.add(p)
    }
    if (claudeDirConfig.projects) {
      for (const p of Object.keys(claudeDirConfig.projects)) allProjectPaths.add(p)
    }

    for (const projectPath of allProjectPaths) {
      const mergedProjectServers = await getMergedLocalProjectMcpServers(
        projectPath,
        config,
        claudeDirConfig,
      )

      const projectMcpJsonServers = await readProjectMcpJsonCached(projectPath)
      const projectMcpApproved = isProjectMcpConfigApproved(
        projectPath,
        projectMcpJsonServers,
        approvedProjectMcpConfigs,
      )

      const allProjectServers = {
        ...(projectMcpApproved ? projectMcpJsonServers : {}),
        ...mergedProjectServers,
      }
      const pendingProjectServers = projectMcpApproved
        ? {}
        : Object.fromEntries(
            Object.entries(projectMcpJsonServers).filter(([name]) => !mergedProjectServers[name]),
          )

      if (
        Object.keys(allProjectServers).length > 0 ||
        Object.keys(pendingProjectServers).length > 0
      ) {
        const groupName = path.basename(projectPath) || projectPath
        groupTasks.push({
          groupName,
          projectPath,
          promise: (async () => {
            const start = Date.now()
            const freshServers = await ensureMcpTokensFresh(allProjectServers, projectPath)
            const mcpServers = await convertServers(freshServers, projectPath)
            mcpServers.push(
              ...Object.entries(pendingProjectServers).map(([name, serverConfig]) => ({
                name,
                status: "pending-approval",
                tools: [] as McpToolInfo[],
                needsAuth: false,
                config: sanitizeMcpServerConfig(serverConfig),
              })),
            )
            return { mcpServers, duration: Date.now() - start }
          })(),
        })
      }
    }

    try {
      const db = getDatabase()
      const dbProjects = db.select({ path: projectsTable.path }).from(projectsTable).all()
      for (const proj of dbProjects) {
        if (!proj.path || allProjectPaths.has(proj.path)) continue
        const mcpJsonServers = await readProjectMcpJsonCached(proj.path)
        if (Object.keys(mcpJsonServers).length > 0) {
          const groupName = path.basename(proj.path) || proj.path
          groupTasks.push({
            groupName,
            projectPath: proj.path,
            promise: (async () => {
              const start = Date.now()
              const approved = approvedProjectMcpConfigs.has(
                getProjectMcpConfigApprovalId(proj.path, mcpJsonServers),
              )
              const mcpServers = approved
                ? await convertServers(mcpJsonServers, proj.path)
                : Object.entries(mcpJsonServers).map(([name, serverConfig]) => ({
                    name,
                    status: "pending-approval",
                    tools: [] as McpToolInfo[],
                    needsAuth: false,
                    config: sanitizeMcpServerConfig(serverConfig),
                  }))
              return { mcpServers, duration: Date.now() - start }
            })(),
          })
        }
      }
    } catch (dbErr) {
      console.error("[MCP] DB project discovery error:", dbErr)
    }

    const results = await Promise.all(groupTasks.map((t) => t.promise))

    const groupsWithTiming = groupTasks.map((task, i) => ({
      groupName: task.groupName,
      projectPath: task.projectPath,
      mcpServers: results[i].mcpServers.map((server) => ({
        ...server,
        managedConfig: Boolean(
          task.projectPath
            ? config.projects?.[task.projectPath]?.mcpServers?.[server.name]
            : config.mcpServers?.[server.name],
        ),
      })),
      duration: results[i].duration,
    }))

    const totalDuration = Date.now() - totalStart
    const workingCount = [...workingMcpServers.values()].filter((v) => v).length
    const sortedByDuration = [...groupsWithTiming].sort((a, b) => b.duration - a.duration)

    console.log(
      `[MCP] Cache updated in ${totalDuration}ms. Working: ${workingCount}/${workingMcpServers.size}`,
    )
    for (const g of sortedByDuration) {
      if (g.mcpServers.length > 0) {
        console.log(`[MCP]   ${g.groupName}: ${g.duration}ms (${g.mcpServers.length} servers)`)
      }
    }

    const groups = groupsWithTiming.map(({ groupName, projectPath, mcpServers }) => ({
      groupName,
      projectPath,
      mcpServers,
    }))

    const [enabledPluginSources, pluginMcpConfigs, approvedServers] = await Promise.all([
      getEnabledPlugins(),
      discoverPluginMcpServers(),
      getApprovedPluginMcpServers(),
    ])

    for (const pluginConfig of pluginMcpConfigs) {
      if (!enabledPluginSources.includes(pluginConfig.pluginSource)) continue

      const globalServerNames = Object.keys(mergedGlobalServers)
      if (Object.keys(pluginConfig.mcpServers).length > 0) {
        const pluginMcpServers = (
          await Promise.all(
            Object.entries(pluginConfig.mcpServers).map(async ([name, serverConfig]) => {
              if (globalServerNames.includes(name)) return null

              const configObj = sanitizeMcpServerConfig(serverConfig)
              const identifier = `${pluginConfig.pluginSource}:${name}`
              const isApproved = approvedServers.includes(identifier)

              if (!isApproved) {
                return {
                  name,
                  status: "pending-approval",
                  tools: [] as McpToolInfo[],
                  needsAuth: false,
                  config: configObj,
                  isApproved,
                  managedConfig: false,
                }
              }

              let status = getServerStatusFromConfig(serverConfig)
              const headers = serverConfig.headers as Record<string, string> | undefined
              let tools: McpToolInfo[] = []
              let needsAuth = false

              try {
                tools = await fetchToolsForServer(serverConfig)
              } catch (error) {
                console.error(`[MCP] Failed to fetch tools for plugin ${name}:`, error)
              }

              if (tools.length > 0) {
                status = "connected"
              } else {
                if (serverConfig.url) {
                  try {
                    const baseUrl = getMcpBaseUrl(serverConfig.url)
                    const metadata = await fetchOAuthMetadata(baseUrl)
                    needsAuth = !!metadata && !!metadata.authorization_endpoint
                  } catch {}
                } else if (
                  serverConfig.authType === "oauth" ||
                  serverConfig.authType === "bearer"
                ) {
                  needsAuth = true
                }

                if (needsAuth && !headers?.Authorization) {
                  status = "needs-auth"
                } else {
                  status = "failed"
                }
              }

              return {
                name,
                status,
                tools,
                needsAuth,
                config: configObj,
                isApproved,
                managedConfig: false,
              }
            }),
          )
        ).filter((s): s is NonNullable<typeof s> => s !== null)

        groups.push({
          groupName: `Plugin: ${pluginConfig.pluginSource}`,
          projectPath: null,
          mcpServers: pluginMcpServers,
        })
      }
    }

    return { groups }
  } catch (error) {
    console.error("[getAllMcpConfig] Error:", error)
    return { groups: [], error: String(error) }
  }
}

export const claudeRouter = router({
  compatibilityChat: publicProcedure
    .input(
      z.object({
        submittedAtMs: z.number().int().nonnegative().optional(),
        runId: z.string().optional(),
        promptMessageId: z.string().optional(),
        subChatId: z.string(),
        chatId: z.string(),
        prompt: z.string(),
        cwd: z.string(),
        projectPath: z.string().optional(),
        mode: z.enum(CHAT_MODES).default("write"),
        sessionId: z.string().optional(),
        model: z.string().optional(),
        effort: z.enum(["low", "medium", "high", "xhigh", "max"]).optional(),
        reasoningEnabled: z.boolean().default(true),
        outputSchema: z.record(z.string(), z.unknown()).nullable().optional(),
        images: z.array(imageAttachmentSchema).optional(),
        historyEnabled: z.boolean().optional(),
        offlineModeEnabled: z.boolean().optional(),
        enableTasks: z.boolean().optional(),
        vaultContextSectionIds: z.array(z.enum(projectVaultSectionIds)).optional(),
        vaultContextGraphSelection: vaultContextGraphSelectionSchema.optional(),
      }),
    )
    .subscription(({ input }) => {
      const database = getSqliteDatabase()
      if (input.runId) {
        const frozen = database
          .prepare(
            "SELECT resolved_runtime FROM agent_runs WHERE id = ? AND chat_id = ? AND sub_chat_id = ? AND harness = 'claude-code'",
          )
          .get(input.runId, input.chatId, input.subChatId) as
          { resolved_runtime: string | null } | undefined
        if (!frozen || (frozen.resolved_runtime && frozen.resolved_runtime !== "flapstack-native"))
          throw new Error("This Claude run does not use the compatibility runtime.")
      } else {
        const selected = resolveInteractiveRuntime(database, {
          ...input,
          model: input.model ?? null,
          harness: "claude-code",
        })
        if (selected.direct)
          throw new Error("The selected Claude runtime requires a direct session. Send again.")
      }
      return observable<UIMessageChunk>((emit) => {
        const existingSession = activeSessions.get(input.subChatId)
        if (existingSession) {
          existingSession.cancelRequested = true
          existingSession.cancelRequestedByUser = false
          existingSession.controller.abort()
        }

        const abortController = new AbortController()
        const streamId = crypto.randomUUID()
        const launchRunId = input.runId ?? crypto.randomUUID()
        const productMcpEnabledAtLaunch = getChatMcpExposure(input.chatId)
        const releaseProductMcpSession = productMcpEnabledAtLaunch
          ? registerActiveProductMcpSession({
              chatId: input.chatId,
              runId: launchRunId,
              revoke: () => abortController.abort(),
            })
          : () => undefined
        activeSessions.set(input.subChatId, {
          runId: launchRunId,
          controller: abortController,
          cancelRequested: false,
          cancelRequestedByUser: false,
        })

        const subId = input.subChatId.slice(-8)
        const streamStart = Date.now()
        let chunkCount = 0
        let lastChunkType = ""
        let currentSessionId: string | null = null
        let agentRunId: string | null = launchRunId
        let rollbackMessageUuid: string | null = null
        const timing = legacyRunTimer(getDatabase, () => agentRunId)
        let runCompletionStatus: RunCompletionStatus = "failure"
        let runCompletionPromise: Promise<void> | null = null
        console.log(`[SD] M:START sub=${subId} stream=${streamId.slice(-8)} mode=${input.mode}`)

        let isObservableActive = true

        const safeEmit = (chunk: UIMessageChunk) => {
          if (!isObservableActive) return false
          try {
            timing.chunk(chunk)
            emit.next(chunk)
            return true
          } catch {
            isObservableActive = false
            return false
          }
        }

        let observableCompleted = false
        const safeComplete = () => {
          if (observableCompleted) return
          observableCompleted = true
          try {
            emit.complete()
          } catch {}
        }

        const emitError = (error: unknown, context: string) => {
          const errorMessage = error instanceof Error ? error.message : String(error)
          const errorStack = error instanceof Error ? error.stack : undefined

          console.error(`[claude] ${context}:`, errorMessage)
          if (errorStack) console.error("[claude] Stack:", errorStack)

          safeEmit({
            type: "error",
            errorText: `${context}: ${errorMessage}`,
            ...(process.env.NODE_ENV !== "production" && {
              debugInfo: {
                context,
                cwd: input.cwd,
                mode: input.mode,
                PATH: process.env.PATH?.slice(0, 200),
              },
            }),
          } as UIMessageChunk)
        }

        const completeRun = (status: RunCompletionStatus): Promise<void> => {
          runCompletionStatus = status
          if (!agentRunId) return Promise.resolve()
          if (!runCompletionPromise) {
            runCompletionPromise = completeClaudeAgentRun(
              agentRunId,
              input.subChatId,
              () => {
                const activeSession = activeSessions.get(input.subChatId)
                const isCurrentSession = activeSession?.controller === abortController
                return abortController.signal.aborted ||
                  activeSession?.cancelRequested ||
                  !isCurrentSession
                  ? "cancelled"
                  : runCompletionStatus
              },
              rollbackMessageUuid,
            ).catch((runError) => {
              console.error("[claude] Failed to complete run:", runError)
            })
          }
          return runCompletionPromise
        }

        void (async () => {
          try {
            const db = getDatabase()
            const chatProfile = new AgentProfileChatBindingService(db).materializeForRun({
              chatId: input.chatId,
              runId: launchRunId,
              expectedHarness: HARNESS,
            })
            if (chatProfile && chatProfile.launch.harness !== HARNESS) {
              throw new Error(
                `The frozen Agent Profile requires ${chatProfile.launch.harness}; this Chat opened ${HARNESS}.`,
              )
            }
            const runtimeEffort = normalizeClaudeRuntimeEffort(
              chatProfile?.launch.reasoningEffort ?? input.effort,
            )

            const existing = db
              .select()
              .from(subChats)
              .where(eq(subChats.id, input.subChatId))
              .get()
            const existingMessages = JSON.parse(existing?.messages || "[]")
            const existingSessionId = existing?.sessionId || null
            const queuedPromptMessageId = input.runId
              ? db
                  .select({ promptMessageId: agentRuns.promptMessageId })
                  .from(agentRuns)
                  .where(eq(agentRuns.id, input.runId))
                  .get()?.promptMessageId
              : null
            const isAuthoritativeRun = () =>
              activeSessions.get(input.subChatId)?.controller === abortController
            const persistMessagesForRun = (
              incomingMessages: any[],
              sessionId: string | null | undefined,
            ) => {
              if (!isAuthoritativeRun()) return false
              return persistClaudeMessagesForStream(db, {
                subChatId: input.subChatId,
                streamId,
                incomingMessages,
                sessionId,
              })
            }
            const clearStreamForRun = (sessionId: string | null | undefined) => {
              if (!isAuthoritativeRun()) return false
              return clearClaudeStreamIfOwned(db, {
                subChatId: input.subChatId,
                streamId,
                sessionId,
              })
            }

            const lastAssistantMsg = [...existingMessages]
              .reverse()
              .find((m: any) => m.role === "assistant")
            const resumeAtUuid = lastAssistantMsg?.metadata?.shouldResume
              ? lastAssistantMsg?.metadata?.sdkMessageUuid || null
              : null
            const shouldForkResume = lastAssistantMsg?.metadata?.shouldForkResume === true
            const forkResumeAtUuid = shouldForkResume
              ? lastAssistantMsg?.metadata?.sdkMessageUuid || null
              : null
            const historyEnabled = input.historyEnabled === true

            if (shouldForkResume) {
              for (const m of existingMessages) {
                if (m.metadata?.shouldForkResume) {
                  delete m.metadata.shouldForkResume
                }
              }
              db.update(subChats)
                .set({ messages: JSON.stringify(existingMessages) })
                .where(eq(subChats.id, input.subChatId))
                .run()
            }

            const lastMsg = existingMessages[existingMessages.length - 1]
            const lastMsgText = lastMsg?.parts?.find((p: any) => p.type === "text")?.text
            const promptMessageId = input.promptMessageId ?? queuedPromptMessageId
            const persistedPrompt = promptMessageId
              ? existingMessages.find((message: any) => message.id === promptMessageId)
              : lastMsg?.role === "user" && lastMsgText === input.prompt
                ? lastMsg
                : undefined
            if (
              persistedPrompt &&
              (persistedPrompt.role !== "user" ||
                persistedPrompt.parts?.find((part: any) => part.type === "text")?.text !==
                  input.prompt)
            ) {
              throw new Error("Prompt message identity was reused with different content.")
            }

            let userMessage: any
            let messagesToSave: any[]

            if (persistedPrompt) {
              userMessage = persistedPrompt
              messagesToSave = promptMessageId
                ? existingMessages.slice(0, existingMessages.indexOf(persistedPrompt) + 1)
                : existingMessages
              db.update(subChats)
                .set({ streamId, updatedAt: new Date() })
                .where(eq(subChats.id, input.subChatId))
                .run()
            } else {
              const parts: any[] = [{ type: "text", text: input.prompt }]
              if (input.images && input.images.length > 0) {
                for (const img of input.images) {
                  parts.push({
                    type: "data-image",
                    data: {
                      base64Data: img.base64Data,
                      mediaType: img.mediaType,
                      filename: img.filename,
                    },
                  })
                }
              }
              userMessage = {
                id: input.promptMessageId ?? queuedPromptMessageId ?? crypto.randomUUID(),
                role: "user",
                parts,
              }
              messagesToSave = [...existingMessages, userMessage]

              db.update(subChats)
                .set({
                  messages: JSON.stringify(messagesToSave),
                  streamId,
                  updatedAt: new Date(),
                })
                .where(eq(subChats.id, input.subChatId))
                .run()
            }

            const customCredentialStatus = getCredentialService().status("claude.custom-api-token")
            const customToken = getCredentialService().resolve("claude.custom-api-token")
            const secureCustomConfig =
              customToken &&
              customCredentialStatus.metadata?.model &&
              customCredentialStatus.metadata.baseUrl
                ? {
                    model: customCredentialStatus.metadata.model,
                    token: customToken,
                    baseUrl: customCredentialStatus.metadata.baseUrl,
                  }
                : undefined
            const claudeCodeToken = secureCustomConfig ? null : getClaudeCodeToken()
            const offlineResult = await checkOfflineFallback(
              secureCustomConfig,
              claudeCodeToken,
              undefined,
              input.offlineModeEnabled ?? false,
            )

            if (offlineResult.error) {
              emitError(new Error(offlineResult.error), "Offline mode unavailable")
              safeEmit({ type: "finish" } as UIMessageChunk)
              return
            }

            const finalCustomConfig = offlineResult.config || secureCustomConfig
            const isUsingOllama = offlineResult.isUsingOllama

            let connectionMethod = "claude-subscription"
            if (isUsingOllama) {
              connectionMethod = "offline-ollama"
            } else if (finalCustomConfig) {
              const isDefaultAnthropicUrl =
                !finalCustomConfig.baseUrl || finalCustomConfig.baseUrl.includes("anthropic.com")
              connectionMethod = isDefaultAnthropicUrl ? "api-key" : "custom-model"
            }
            setConnectionMethod(connectionMethod)

            let claudeQuery
            try {
              claudeQuery = await getClaudeQuery()
            } catch (sdkError) {
              emitError(sdkError, "Failed to load Claude SDK")
              console.log(`[SD] M:END sub=${subId} reason=sdk_load_error n=${chunkCount}`)
              safeEmit({ type: "finish" } as UIMessageChunk)
              return
            }

            const transform = createTransformer({
              emitSdkMessageUuid: historyEnabled,
              isUsingOllama,
            })

            const parts: any[] = []
            let currentText = ""
            let metadata: any = { startedAt: streamStart }

            const stderrLines: string[] = []

            const { cleanedPrompt, agentMentions, skillMentions } = parseMentions(input.prompt)

            const agentsOption = await buildAgentsOption(agentMentions, input.cwd)

            if (agentMentions.length > 0) {
              console.log(`[claude] Registering agents via SDK:`, Object.keys(agentsOption))
            }

            if (skillMentions.length > 0) {
              console.log(`[claude] Skills mentioned:`, skillMentions)
            }

            let finalPrompt = chatProfile
              ? `${chatProfile.instructions}\n\nUser request:\n${cleanedPrompt}`
              : cleanedPrompt

            if (!finalPrompt.trim()) {
              if (agentMentions.length > 0 && skillMentions.length > 0) {
                finalPrompt = `Use the ${agentMentions.join(", ")} agent(s) and invoke the "${skillMentions.join('", "')}" skill(s) using the Skill tool for this task.`
              } else if (agentMentions.length > 0) {
                finalPrompt = `Use the ${agentMentions.join(", ")} agent(s) for this task.`
              } else if (skillMentions.length > 0) {
                finalPrompt = `Invoke the "${skillMentions.join('", "')}" skill(s) using the Skill tool for this task.`
              }
            } else if (skillMentions.length > 0) {
              finalPrompt = `${finalPrompt}\n\nUse the "${skillMentions.join('", "')}" skill(s) for this task.`
            }

            let contextBundle = await buildHarnessContextBundle({
              cwd: input.cwd,
              projectPath: input.projectPath,
              harness: HARNESS,
              userPrompt: finalPrompt,
              sessionMode: existingSessionId ? "resumed" : "new",
              providerNativeInstructions: !isUsingOllama,
              previousSourceFingerprint: getLastHarnessContextFingerprint(existingMessages),
            })
            const recordTaskContext = isUsingOllama
              ? ""
              : await buildRecordTaskRunContext(db, { chatId: input.chatId, cwd: input.cwd })
            let vaultContext = emptyProjectVaultRunContext({
              harness: HARNESS,
              runId: launchRunId,
            })
            const profileAuthority = readDurableAgentProfileRuntimeAuthority(db, launchRunId)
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
                  runId: launchRunId,
                  harness: HARNESS,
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
                    runId: launchRunId,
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
              harness: HARNESS,
              cwd: input.cwd,
              ...(profileAuthority.kind === "authority"
                ? { profileRuntimeAuthority: profileAuthority.authority }
                : {}),
            })
            metadata.context = contextBundle.metadata
            metadata.vaultContext = vaultContext.manifest
            metadata.extensionPolicy = extensionContext.manifest
            const contextualPrompt = prependStartupContext(
              applyChatModeInstruction(
                existingSessionId || isUsingOllama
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
            )

            const buildPrompt = (contextualText: string): string | AsyncIterable<any> => {
              if (!input.images || input.images.length === 0) return contextualText

              const messageContent: any[] = [
                ...input.images.map((img) => ({
                  type: "image" as const,
                  source: {
                    type: "base64" as const,
                    media_type: img.mediaType,
                    data: img.base64Data,
                  },
                })),
              ]

              if (contextualText.trim()) {
                messageContent.push({
                  type: "text" as const,
                  text: contextualText,
                })
              }

              async function* createPromptWithImages() {
                yield {
                  type: "user" as const,
                  message: {
                    role: "user" as const,
                    content: messageContent,
                  },
                  parent_tool_use_id: null,
                }
              }

              return createPromptWithImages()
            }
            let prompt: string | AsyncIterable<any> = buildPrompt(contextualPrompt)

            const claudeEnv = buildClaudeEnv({
              ...(finalCustomConfig && {
                customEnv: {
                  ANTHROPIC_AUTH_TOKEN: finalCustomConfig.token,
                  ANTHROPIC_BASE_URL: finalCustomConfig.baseUrl,
                },
              }),
              enableTasks: input.enableTasks ?? true,
            })

            if (process.env.NODE_ENV !== "production") {
              logClaudeEnv(claudeEnv, `[${input.subChatId}] `)
            }

            const isolatedConfigDir = path.join(
              app.getPath("userData"),
              "claude-sessions",
              isUsingOllama ? input.chatId : input.subChatId,
            )

            let mcpServersForSdk: Record<string, any> | undefined

            try {
              await fs.mkdir(isolatedConfigDir, { recursive: true })

              const cacheKey = isUsingOllama ? input.chatId : input.subChatId
              if (!symlinksCreated.has(cacheKey)) {
                const homeClaudeDir = path.join(os.homedir(), ".claude")
                const symlinkType = process.platform === "win32" ? "junction" : "dir"

                const skillsSource = path.join(homeClaudeDir, "skills")
                const skillsTarget = path.join(isolatedConfigDir, "skills")
                const commandsSource = path.join(homeClaudeDir, "commands")
                const commandsTarget = path.join(isolatedConfigDir, "commands")
                const agentsSource = path.join(homeClaudeDir, "agents")
                const agentsTarget = path.join(isolatedConfigDir, "agents")
                const pluginsSource = path.join(homeClaudeDir, "plugins")
                const pluginsTarget = path.join(isolatedConfigDir, "plugins")
                const settingsSource = path.join(homeClaudeDir, "settings.json")
                const settingsTarget = path.join(isolatedConfigDir, "settings.json")

                let symlinkSetupComplete = true
                let symlinkSetupHadErrors = false

                const ensureSymlink = async (
                  sourcePath: string,
                  targetPath: string,
                  label: string,
                  targetKind: "dir" | "file",
                ) => {
                  try {
                    const sourceExists = await fs
                      .stat(sourcePath)
                      .then(() => true)
                      .catch(() => false)
                    const targetExists = await fs
                      .lstat(targetPath)
                      .then(() => true)
                      .catch(() => false)

                    if (sourceExists && !targetExists) {
                      if (targetKind === "dir") {
                        await fs.symlink(sourcePath, targetPath, symlinkType)
                      } else {
                        await fs.symlink(sourcePath, targetPath)
                      }
                    }

                    if (!sourceExists && !targetExists) {
                      symlinkSetupComplete = false
                    }
                  } catch (symlinkErr) {
                    symlinkSetupComplete = false
                    symlinkSetupHadErrors = true
                    console.warn(
                      `[claude] Failed to symlink ${label}:`,
                      (symlinkErr as Error).message,
                    )
                  }
                }

                await ensureSymlink(skillsSource, skillsTarget, "skills directory", "dir")
                await ensureSymlink(commandsSource, commandsTarget, "commands directory", "dir")
                await ensureSymlink(agentsSource, agentsTarget, "agents directory", "dir")
                await ensureSymlink(pluginsSource, pluginsTarget, "plugins directory", "dir")
                await ensureSymlink(settingsSource, settingsTarget, "settings.json", "file")

                if (symlinkSetupComplete) {
                  symlinksCreated.add(cacheKey)
                } else if (symlinkSetupHadErrors) {
                  console.warn("[claude] Symlink setup incomplete, will retry on next request")
                }
              }

              const claudeJsonSource = path.join(os.homedir(), ".claude.json")
              try {
                const stats = await fs.stat(claudeJsonSource).catch(() => null)
                const currentMtime = stats?.mtimeMs ?? 0
                const cached = mcpConfigCache.get(claudeJsonSource)
                const lookupPath = input.projectPath || input.cwd

                let claudeConfig: any
                if (cached && cached.mtime === currentMtime && currentMtime > 0) {
                  claudeConfig = cached.config
                } else if (stats) {
                  claudeConfig = JSON.parse(await fs.readFile(claudeJsonSource, "utf-8"))
                  mcpConfigCache.set(claudeJsonSource, {
                    config: claudeConfig,
                    mtime: currentMtime,
                  })
                } else {
                  claudeConfig = {}
                }

                let chatClaudeDirConfig: ClaudeConfig = {}
                try {
                  chatClaudeDirConfig = await readClaudeDirConfig()
                } catch {}

                const globalServers = await getMergedGlobalMcpServers(
                  claudeConfig,
                  chatClaudeDirConfig,
                )

                const projectConfigServers = await getMergedLocalProjectMcpServers(
                  lookupPath,
                  claudeConfig,
                  chatClaudeDirConfig,
                )

                const discoveredProjectMcpJsonServers = await readProjectMcpJsonCached(lookupPath)
                const approvedProjectMcpConfigs = new Set(await getApprovedProjectMcpConfigs())
                const projectMcpJsonServers = approvedProjectMcpConfigs.has(
                  getProjectMcpConfigApprovalId(lookupPath, discoveredProjectMcpJsonServers),
                )
                  ? discoveredProjectMcpJsonServers
                  : {}

                const projectServers = { ...projectMcpJsonServers, ...projectConfigServers }

                const [enabledPluginSources, pluginMcpConfigs, approvedServers] = await Promise.all(
                  [getEnabledPlugins(), discoverPluginMcpServers(), getApprovedPluginMcpServers()],
                )

                const pluginServers: Record<string, McpServerConfig> = {}
                for (const pConfig of pluginMcpConfigs) {
                  if (enabledPluginSources.includes(pConfig.pluginSource)) {
                    for (const [name, serverConfig] of Object.entries(pConfig.mcpServers)) {
                      if (!globalServers[name] && !projectServers[name]) {
                        const identifier = `${pConfig.pluginSource}:${name}`
                        if (approvedServers.includes(identifier)) {
                          pluginServers[name] = serverConfig
                        }
                      }
                    }
                  }
                }

                const allServers = {
                  ...pluginServers,
                  ...globalServers,
                  ...projectServers,
                }

                for (const [name, server] of Object.entries(allServers)) {
                  if (isOwnerRegistration(name, server)) delete allServers[name]
                }
                if (productMcpEnabledAtLaunch) {
                  const permissionMode = resolveClaudeRunPermission(input.chatId)
                  const registration = buildMcpStdioRegistration(
                    { chatId: input.chatId, runId: launchRunId, permissionMode },
                    {
                      executablePath: process.execPath,
                      mainDirectory: __dirname,
                      databasePath: getDatabasePath(),
                    },
                  )
                  const collisionAliases = renameProductMcpRecordCollisions(allServers)
                  if (collisionAliases.length > 0) {
                    console.warn(
                      `[claude] Renamed ${collisionAliases.length} third-party MCP collision(s) for reserved name "${FLAPSTACK_MCP_SERVER_NAME}" to ${collisionAliases.join(", ")} for this run.`,
                    )
                  }
                  allServers[FLAPSTACK_MCP_SERVER_NAME] = registration
                }

                if (workingMcpServers.size > 0) {
                  const filtered: Record<string, any> = {}
                  const resolvedProjectPath =
                    resolveProjectPathFromWorktree(lookupPath) || lookupPath
                  for (const [name, srvConfig] of Object.entries(allServers)) {
                    const scope = name in projectServers ? resolvedProjectPath : null
                    const cacheKey = mcpCacheKey(scope, name)
                    if (
                      workingMcpServers.get(cacheKey) === true ||
                      !workingMcpServers.has(cacheKey)
                    ) {
                      filtered[name] = srvConfig
                    }
                  }
                  mcpServersForSdk = filtered
                  const skipped = Object.keys(allServers).length - Object.keys(filtered).length
                  if (skipped > 0) {
                    console.log(`[claude] Filtered out ${skipped} non-working MCP(s)`)
                  }
                } else {
                  mcpServersForSdk = allServers
                }
              } catch (configErr) {
                console.error(`[claude] Failed to read MCP config:`, configErr)
              }
            } catch (mkdirErr) {
              console.error(`[claude] Failed to setup isolated config dir:`, mkdirErr)
            }

            const hasExistingApiConfig = !!(
              claudeEnv.ANTHROPIC_API_KEY ||
              claudeEnv.ANTHROPIC_AUTH_TOKEN ||
              (claudeEnv.ANTHROPIC_BASE_URL &&
                claudeEnv.ANTHROPIC_BASE_URL !== "https://api.anthropic.com")
            )

            if (hasExistingApiConfig) {
              console.log(
                `[claude] Using existing CLI config - API_KEY: ${claudeEnv.ANTHROPIC_API_KEY ? "set" : "not set"}, BASE_URL: ${claudeEnv.ANTHROPIC_BASE_URL || "default"}`,
              )
            }

            const finalEnv: Record<string, string | undefined> = {
              ...claudeEnv,
              ...(claudeCodeToken &&
                !hasExistingApiConfig && {
                  CLAUDE_CODE_OAUTH_TOKEN: claudeCodeToken,
                }),
              CLAUDE_CONFIG_DIR: isolatedConfigDir,
            }

            console.log("[claude-auth] ========== AUTH METHOD USED ==========")
            console.log("[claude-auth] hasExistingApiConfig:", hasExistingApiConfig)
            console.log("[claude-auth] claudeCodeToken available:", !!claudeCodeToken)
            console.log(
              "[claude-auth] Using CLAUDE_CODE_OAUTH_TOKEN:",
              !!finalEnv.CLAUDE_CODE_OAUTH_TOKEN,
            )
            console.log("[claude-auth] Using ANTHROPIC_API_KEY:", !!finalEnv.ANTHROPIC_API_KEY)
            console.log(
              "[claude-auth] Using ANTHROPIC_BASE_URL:",
              finalEnv.ANTHROPIC_BASE_URL || "(default)",
            )
            console.log(
              "[claude-auth] Using ANTHROPIC_AUTH_TOKEN:",
              !!finalEnv.ANTHROPIC_AUTH_TOKEN,
            )
            console.log("[claude-auth] ============================================")

            const claudeBinaryPath = getBundledClaudeBinaryPath()

            if (input.sessionId && input.sessionId !== existingSessionId) {
              console.warn(`[claude] Ignoring sessionId not stored on sub-chat ${input.subChatId}`)
            }
            let resumeSessionId = getOwnedClaudeSessionId({
              storedSessionId: existingSessionId,
              requestedSessionId: input.sessionId,
            })

            const clearMissingSessionAndRetry = async (reason: string) => {
              if (!resumeSessionId) return false
              if (!isAuthoritativeRun()) return false

              console.log(
                `[claude] ${reason} - clearing missing sessionId ${resumeSessionId} and retrying once without resume`,
              )
              db.update(subChats)
                .set({ sessionId: null })
                .where(and(eq(subChats.id, input.subChatId), eq(subChats.streamId, streamId)))
                .run()

              resumeSessionId = undefined
              currentSessionId = null
              delete metadata.sessionId
              stderrLines.length = 0

              resetClaudeSessionOptionsForFreshRun(queryOptions.options as any)

              const previousPrompt = prompt
              contextBundle = await buildHarnessContextBundle({
                cwd: input.cwd,
                projectPath: input.projectPath,
                harness: HARNESS,
                userPrompt: finalPrompt,
                sessionMode: "new",
                providerNativeInstructions: !isUsingOllama,
              })
              metadata.context = contextBundle.metadata
              const freshPrompt = buildPrompt(
                prependStartupContext(
                  applyChatModeInstruction(
                    isUsingOllama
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
              )
              if (
                isUsingOllama &&
                typeof finalQueryPrompt === "string" &&
                typeof previousPrompt === "string" &&
                typeof freshPrompt === "string"
              ) {
                finalQueryPrompt = finalQueryPrompt.replace(previousPrompt, freshPrompt)
              } else {
                finalQueryPrompt = freshPrompt
              }
              prompt = freshPrompt
              queryOptions.prompt = finalQueryPrompt

              return true
            }

            const expectedSanitizedCwd = input.cwd.replace(/[/.]/g, "-")
            const expectedSessionPath = path.join(
              isolatedConfigDir,
              "projects",
              expectedSanitizedCwd,
              `${resumeSessionId}.jsonl`,
            )
            console.log(`[claude] ========== SESSION DEBUG ==========`)
            console.log(`[claude] subChatId: ${input.subChatId}`)
            console.log(`[claude] cwd: ${input.cwd}`)
            console.log(`[claude] sanitized cwd (expected): ${expectedSanitizedCwd}`)
            console.log(`[claude] CLAUDE_CONFIG_DIR: ${isolatedConfigDir}`)
            console.log(`[claude] Expected session path: ${expectedSessionPath}`)
            console.log(`[claude] Session ID to resume: ${resumeSessionId}`)
            console.log(`[claude] Existing sessionId from DB: ${existingSessionId}`)
            console.log(`[claude] Resume at UUID: ${resumeAtUuid}`)
            console.log(`[claude] Fork resume: ${shouldForkResume}, fork UUID: ${forkResumeAtUuid}`)
            console.log(`[claude] ========== END SESSION DEBUG ==========`)

            console.log(
              `[SD] Query options - cwd: ${input.cwd}, projectPath: ${input.projectPath || "(not set)"}, mcpServers: ${mcpServersForSdk ? Object.keys(mcpServersForSdk).join(", ") : "(none)"}`,
            )
            if (finalCustomConfig) {
              if (isUsingOllama) {
                console.log(`[Ollama] Using offline mode - Model: ${finalCustomConfig.model}`)
              } else {
                console.log("[claude] Custom config enabled", {
                  model: finalCustomConfig.model,
                  hasToken: Boolean(finalCustomConfig.token),
                })
              }
            }

            const resolvedModel =
              chatProfile?.launch.model ?? finalCustomConfig?.model ?? input.model
            const persistedRunSnapshot = input.runId
              ? db
                  .select({
                    permissionMode: agentRuns.permissionMode,
                    customPermissions: agentRuns.customPermissions,
                  })
                  .from(agentRuns)
                  .where(eq(agentRuns.id, input.runId))
                  .get()
              : null
            const requestedPermissionMode =
              chatProfile?.launch.permissionMode ??
              parsePermissionMode(persistedRunSnapshot?.permissionMode) ??
              resolveClaudeRunPermission(input.chatId)
            const resolvedPermissionMode = resolveChatModePermission(
              input.mode,
              requestedPermissionMode,
            )
            const storedCustomPermissions = db
              .select({ customPermissions: chats.customPermissions })
              .from(chats)
              .where(eq(chats.id, input.chatId))
              .get()?.customPermissions
            const customPermissions =
              resolvedPermissionMode === "custom"
                ? (chatProfile?.launch.customPermissions ??
                  parseStoredCustomPermissionCapabilities(
                    persistedRunSnapshot?.customPermissions ?? storedCustomPermissions,
                  ))
                : null
            const sdkPermission = mapClaudeSdkPermissionMode(resolvedPermissionMode, input.mode)
            const permissionApplication = buildClaudePermissionApplication({
              permissionMode: resolvedPermissionMode,
              cwd: input.cwd,
              sdkPermissionMode: sdkPermission.sdkPermissionMode,
              canUseToolReadOnlyGuard: resolvedPermissionMode === "read-only",
              customPermissions,
            })
            if (!isAuthoritativeRun()) return
            const run = await createClaudeAgentRun({
              runId: launchRunId,
              chatId: input.chatId,
              subChatId: input.subChatId,
              model: resolvedModel,
              permissionMode: resolvedPermissionMode,
              worktreePath: input.cwd,
              promptMessageId: userMessage.id,
              customPermissions: customPermissions ? JSON.stringify(customPermissions) : null,
              images: input.images,
              reasoningEffort:
                chatProfile?.launch.reasoningEffort == null ||
                chatProfile.launch.reasoningEffort === "minimal"
                  ? undefined
                  : chatProfile.launch.reasoningEffort,
              serviceTier: chatProfile?.launch.serviceTier,
            })
            agentRunId = run.id
            recordSubmittedAt(getSqliteDatabase(), run.id, input.submittedAtMs)
            persistProjectVaultContextManifest(db, {
              runId: run.id,
              manifest: vaultContext.manifest,
              ...(input.vaultContextSectionIds
                ? { runSectionIds: input.vaultContextSectionIds }
                : {}),
              ...(input.vaultContextGraphSelection
                ? { runGraphSelection: input.vaultContextGraphSelection }
                : {}),
            })
            metadata = {
              ...metadata,
              harness: HARNESS,
              model: resolvedModel,
              permissionMode: resolvedPermissionMode,
              permissionApplication,
              runId: agentRunId,
            }

            if (isUsingOllama && finalCustomConfig) {
              console.log("[Ollama Debug] Testing Ollama connectivity...")
              try {
                const testResponse = await fetch(`${finalCustomConfig.baseUrl}/api/tags`, {
                  signal: AbortSignal.timeout(2000),
                })
                if (testResponse.ok) {
                  const data = await testResponse.json()
                  const models = data.models?.map((m: any) => m.name) || []
                  console.log("[Ollama Debug] Ollama is responding. Available models:", models)

                  if (!models.includes(finalCustomConfig.model)) {
                    console.error(
                      `[Ollama Debug] WARNING: Model "${finalCustomConfig.model}" not found in Ollama!`,
                    )
                    console.error(`[Ollama Debug] Available models:`, models)
                    console.error(
                      `[Ollama Debug] This will likely cause the stream to hang or fail silently.`,
                    )
                  } else {
                    console.log(`[Ollama Debug] ✓ Model "${finalCustomConfig.model}" is available`)
                  }
                } else {
                  console.error("[Ollama Debug] Ollama returned error:", testResponse.status)
                }
              } catch (err) {
                console.error("[Ollama Debug] Failed to connect to Ollama:", err)
              }
            }

            let mcpServersFiltered: Record<string, any> | undefined

            if (isUsingOllama) {
              console.log("[Ollama] Skipping MCP servers to speed up initialization")
              mcpServersFiltered = undefined
            } else {
              if (mcpServersForSdk && Object.keys(mcpServersForSdk).length > 0) {
                const lookupPath = input.projectPath || input.cwd
                mcpServersFiltered = await ensureMcpTokensFresh(mcpServersForSdk, lookupPath)
              } else {
                mcpServersFiltered = mcpServersForSdk
              }
            }
            mcpServersFiltered = filterClaudeExtensionMcpServers(
              mcpServersFiltered,
              extensionContext.launchPolicy,
            )

            if (isUsingOllama) {
              console.log("[Ollama Debug] SDK Configuration:", {
                model: resolvedModel,
                cwd: input.cwd,
                configDir: isolatedConfigDir,
                hasAuthToken: !!finalEnv.ANTHROPIC_AUTH_TOKEN,
              })
              console.log("[Ollama Debug] Session settings:", {
                resumeSessionId: resumeSessionId || "none (first message)",
                mode: resumeSessionId ? "resume" : "new",
                note: resumeSessionId
                  ? "Resuming existing session to maintain chat history"
                  : "Starting an isolated new session",
              })
            }

            let finalQueryPrompt: string | AsyncIterable<any> = prompt
            if (isUsingOllama && typeof prompt === "string") {
              const importedHistory = fullContinuationHistory(existingMessages)
              let historyText = ""
              if (existingMessages.length > 0) {
                const historyParts: string[] = []
                for (const msg of existingMessages.slice(importedHistory ? 1 : 0)) {
                  if (msg.role === "user") {
                    const textParts =
                      msg.parts?.filter((p: any) => p.type === "text").map((p: any) => p.text) || []
                    if (textParts.length > 0) {
                      historyParts.push(`User: ${textParts.join("\n")}`)
                    }
                  } else if (msg.role === "assistant") {
                    const parts = msg.parts || []
                    const textParts: string[] = []
                    const toolSummaries: string[] = []

                    for (const p of parts) {
                      if (p.type === "text" && p.text) {
                        textParts.push(p.text)
                      } else if (p.type === "tool_use" || p.type === "tool-use") {
                        const toolName = p.name || p.tool || "unknown"
                        const toolInput = p.input || {}
                        let toolInfo = `[Used ${toolName}`
                        if (toolName === "Read" && (toolInput.file_path || toolInput.file)) {
                          toolInfo += `: ${toolInput.file_path || toolInput.file}`
                        } else if (toolName === "Edit" && toolInput.file_path) {
                          toolInfo += `: ${toolInput.file_path}`
                        } else if (toolName === "Write" && toolInput.file_path) {
                          toolInfo += `: ${toolInput.file_path}`
                        } else if (toolName === "Glob" && toolInput.pattern) {
                          toolInfo += `: ${toolInput.pattern}`
                        } else if (toolName === "Grep" && toolInput.pattern) {
                          toolInfo += `: "${toolInput.pattern}"`
                        } else if (toolName === "Bash" && toolInput.command) {
                          const cmd = String(toolInput.command).slice(0, 50)
                          toolInfo += `: ${cmd}${toolInput.command.length > 50 ? "..." : ""}`
                        }
                        toolInfo += "]"
                        toolSummaries.push(toolInfo)
                      }
                    }

                    let assistantContent = ""
                    if (textParts.length > 0) {
                      assistantContent = textParts.join("\n")
                    }
                    if (toolSummaries.length > 0) {
                      if (assistantContent) {
                        assistantContent += "\n" + toolSummaries.join(" ")
                      } else {
                        assistantContent = toolSummaries.join(" ")
                      }
                    }
                    if (assistantContent) {
                      historyParts.push(`Assistant: ${assistantContent}`)
                    }
                  }
                }
                if (historyParts.length > 0) {
                  let history = historyParts.join("\n\n")
                  if (history.length > 10000) {
                    history = "...(earlier messages truncated)...\n\n" + history.slice(-10000)
                  }
                  historyText = `[CONVERSATION HISTORY]
${history}
[/CONVERSATION HISTORY]

`
                  console.log(
                    `[Ollama] Added ${historyParts.length} messages to history (${history.length} chars)`,
                  )
                }
              }

              const ollamaContext = `[CONTEXT]
You are a coding assistant in OFFLINE mode (Ollama model: ${resolvedModel || "unknown"}).
Project: ${input.projectPath || input.cwd}
Working directory: ${input.cwd}

IMPORTANT: When using tools, use these EXACT parameter names:
- Read: use "file_path" (not "file")
- Write: use "file_path" and "content"
- Edit: use "file_path", "old_string", "new_string"
- Glob: use "pattern" (e.g. "**/*.ts") and optionally "path"
- Grep: use "pattern" and optionally "path"
- Bash: use "command"

When asked about the project, use Glob to find files and Read to examine them.
Be concise and helpful.
[/CONTEXT]

${importedHistory ? importedHistory + "\n" : ""}${historyText}[CURRENT REQUEST]
${prompt}
[/CURRENT REQUEST]`
              finalQueryPrompt = ollamaContext
              console.log("[Ollama] Context prefix added to prompt")
            }

            const systemPromptConfig = {
              type: "preset" as const,
              preset: "claude_code" as const,
              ...(productMcpEnabledAtLaunch && { append: FLAPSTACK_MCP_INSTRUCTIONS }),
            }

            const queryOptions = {
              prompt: finalQueryPrompt,
              options: {
                abortController,
                cwd: input.cwd,
                systemPrompt: systemPromptConfig,
                ...(!isUsingOllama &&
                  Object.keys(agentsOption).length > 0 && {
                    agents: agentsOption,
                  }),
                ...strictClaudeMcpSdkOptions(mcpServersFiltered),
                env: childHarnessEnvironment(finalEnv),
                permissionMode: sdkPermission.sdkPermissionMode,
                ...(sdkPermission.allowDangerouslySkipPermissions && {
                  allowDangerouslySkipPermissions: sdkPermission.allowDangerouslySkipPermissions,
                }),
                includePartialMessages: true,
                ...(input.outputSchema
                  ? { outputFormat: { type: "json_schema" as const, schema: input.outputSchema } }
                  : {}),
                ...(!isUsingOllama && {
                  settingSources: ["project" as const, "user" as const],
                }),
                ...getClaudeExtensionSdkOptions(extensionContext.launchPolicy),
                canUseTool: async (
                  toolName: string,
                  toolInput: Record<string, unknown>,
                  options: { toolUseID: string },
                ) => {
                  if (
                    profileAuthority.kind === "authority" &&
                    !isFrozenAgentProfileToolAllowed(profileAuthority.authority, toolName)
                  ) {
                    return {
                      behavior: "deny",
                      message: `Tool ${toolName} is outside the frozen Agent Profile allowlist.`,
                    }
                  }
                  if (isUsingOllama) {
                    if (toolName === "Read" && toolInput.file && !toolInput.file_path) {
                      toolInput.file_path = toolInput.file
                      delete toolInput.file
                      console.log("[Ollama] Fixed Read tool: file -> file_path")
                    }
                    if (toolName === "Write" && toolInput.file && !toolInput.file_path) {
                      toolInput.file_path = toolInput.file
                      delete toolInput.file
                      console.log("[Ollama] Fixed Write tool: file -> file_path")
                    }
                    if (toolName === "Edit" && toolInput.file && !toolInput.file_path) {
                      toolInput.file_path = toolInput.file
                      delete toolInput.file
                      console.log("[Ollama] Fixed Edit tool: file -> file_path")
                    }
                    if (toolName === "Glob") {
                      if (toolInput.directory && !toolInput.path) {
                        toolInput.path = toolInput.directory
                        delete toolInput.directory
                        console.log("[Ollama] Fixed Glob tool: directory -> path")
                      }
                      if (toolInput.dir && !toolInput.path) {
                        toolInput.path = toolInput.dir
                        delete toolInput.dir
                        console.log("[Ollama] Fixed Glob tool: dir -> path")
                      }
                    }
                    if (toolName === "Grep") {
                      if (toolInput.query && !toolInput.pattern) {
                        toolInput.pattern = toolInput.query
                        delete toolInput.query
                        console.log("[Ollama] Fixed Grep tool: query -> pattern")
                      }
                      if (toolInput.directory && !toolInput.path) {
                        toolInput.path = toolInput.directory
                        delete toolInput.directory
                        console.log("[Ollama] Fixed Grep tool: directory -> path")
                      }
                    }
                    if (toolName === "Bash" && toolInput.cmd && !toolInput.command) {
                      toolInput.command = toolInput.cmd
                      delete toolInput.cmd
                      console.log("[Ollama] Fixed Bash tool: cmd -> command")
                    }
                  }

                  const providerMcpDecision = resolveProviderMcpPermission({
                    permissionMode: resolvedPermissionMode,
                    correlationId: options.toolUseID,
                    providerToolName: toolName,
                    trustedProductServerName: productMcpEnabledAtLaunch
                      ? FLAPSTACK_MCP_SERVER_NAME
                      : null,
                    customPermissions,
                  })
                  if (providerMcpDecision?.decision === "deny") {
                    return { behavior: "deny", message: providerMcpDecision.reason }
                  }
                  if (providerMcpDecision?.decision === "allow") {
                    return { behavior: "allow", updatedInput: toolInput }
                  }
                  const providerApprovalRequired =
                    providerMcpDecision?.decision === "provider-approval"
                  const permissionInput = {
                    mode: resolvedPermissionMode,
                    customPermissions,
                    cwd: input.cwd,
                    toolName,
                    toolInput,
                  }
                  const toolPermission = providerApprovalRequired
                    ? null
                    : await resolveClaudeRuntimeToolPermission(permissionInput)
                  if (toolPermission?.behavior === "deny") return toolPermission

                  if (input.mode === "plan") {
                    if (toolName === "Edit" || toolName === "Write") {
                      const filePath =
                        typeof toolInput.file_path === "string" ? toolInput.file_path : ""
                      if (!/\.md$/i.test(filePath)) {
                        return {
                          behavior: "deny",
                          message: 'Only ".md" files can be modified in plan mode.',
                        }
                      }
                    } else if (toolName == "ExitPlanMode") {
                      return {
                        behavior: "deny",
                        message: `IMPORTANT: DONT IMPLEMENT THE PLAN UNTIL THE EXPLIT COMMAND. THE PLAN WAS **ONLY** PRESENTED TO USER, FINISH CURRENT MESSAGE AS SOON AS POSSIBLE`,
                      }
                    } else if (PLAN_MODE_BLOCKED_TOOLS.has(toolName)) {
                      return {
                        behavior: "deny",
                        message: `Tool "${toolName}" blocked in plan mode.`,
                      }
                    }
                  }
                  if (toolName === "AskUserQuestion") {
                    const { toolUseID } = options
                    const createdAt = Date.now()
                    const questions = normalizeClaudeInputQuestions((toolInput as any).questions)
                    const request: AgentInputRequest = {
                      requestId: toolUseID,
                      chatId: input.subChatId,
                      runId: agentRunId ?? input.runId ?? streamId,
                      origin: {
                        harness: HARNESS,
                        provider: "anthropic",
                        ...(resolvedModel ? { model: resolvedModel } : {}),
                        toolName,
                      },
                      capability: getAgentInputCapability(HARNESS),
                      questions,
                      status: "pending",
                      createdAt,
                      expiresAt: createdAt + 15 * 60_000,
                    }

                    const resolution = await agentInputLifecycle.create(request, {
                      timeoutMs: 15 * 60_000,
                      signal: abortController.signal,
                      onChunk: safeEmit,
                    })

                    const askToolPart = parts.find(
                      (p) => p.toolCallId === toolUseID && p.type === "tool-AskUserQuestion",
                    )

                    if (resolution.status !== "answered") {
                      const errorMessage = resolution.message
                      if (askToolPart) {
                        askToolPart.result = errorMessage
                        askToolPart.state = "result"
                      }
                      return {
                        behavior: "deny",
                        message: errorMessage,
                      }
                    }

                    const answers = formatClaudeInputAnswers(questions, resolution.response.answers)
                    const answerResult = { answers }
                    if (askToolPart) {
                      askToolPart.result = answerResult
                      askToolPart.state = "result"
                    }
                    return {
                      behavior: "allow",
                      updatedInput: { questions: (toolInput as any).questions, answers },
                    }
                  }
                  if (toolPermission) return toolPermission

                  return resolveClaudeRuntimeToolPermissionWithBridge(
                    permissionInput,
                    async () => {
                      const createdAt = Date.now()
                      const request: AgentInputRequest = {
                        kind: "permission",
                        requestId: options.toolUseID,
                        chatId: input.subChatId,
                        runId: agentRunId ?? input.runId ?? streamId,
                        origin: {
                          harness: HARNESS,
                          provider: "anthropic",
                          ...(resolvedModel ? { model: resolvedModel } : {}),
                          toolName,
                        },
                        capability: getAgentInputCapability(HARNESS),
                        questions: [
                          {
                            id: "permission",
                            header: "Permission",
                            question: `Allow Claude to use ${toolName} once?`,
                            options: [
                              { id: "allow-once", label: "Allow once" },
                              { id: "deny", label: "Deny" },
                            ],
                            multiSelect: false,
                            allowCustom: false,
                          },
                        ],
                        status: "pending",
                        createdAt,
                        expiresAt: createdAt + 15 * 60_000,
                      }
                      if (!isObservableActive) return false
                      const resolution = await agentInputLifecycle.create(request, {
                        timeoutMs: 15 * 60_000,
                        signal: abortController.signal,
                        onChunk: (chunk) => {
                          if (!safeEmit(chunk) && chunk.type === "agent-input-request") {
                            agentInputLifecycle.interrupt(
                              request.requestId,
                              "Tool approval bridge was unavailable.",
                            )
                          }
                        },
                      })
                      return (
                        resolution.status === "answered" &&
                        resolution.response.answers.permission?.[0] === "Allow once"
                      )
                    },
                    { requireApproval: providerApprovalRequired },
                  )
                },
                stderr: (data: string) => {
                  stderrLines.push(data)
                  if (isUsingOllama) {
                    console.error("[Ollama stderr]", data)
                  } else {
                    console.error("[claude stderr]", data)
                  }
                },
                pathToClaudeCodeExecutable: claudeBinaryPath,
                ...buildClaudeSessionResumeOptions({
                  resumeSessionId,
                  shouldForkResume,
                  forkResumeAtUuid,
                  resumeAtUuid,
                  isUsingOllama,
                }),
                ...(resolvedModel && { model: resolvedModel }),
                ...(runtimeEffort ? { effort: runtimeEffort } : {}),
                ...(!isUsingOllama && {
                  thinking: input.reasoningEnabled
                    ? { type: "adaptive" as const, display: "summarized" as const }
                    : { type: "disabled" as const },
                  forwardSubagentText: input.reasoningEnabled,
                  includeHookEvents: input.reasoningEnabled,
                }),
                ...claudeReadOnlyToolOptions(resolvedPermissionMode),
              },
            }

            const MAX_POLICY_RETRIES = 2
            let policyRetryCount = 0
            let policyRetryNeeded = false
            let sessionRecoveryRetryUsed = false
            let sessionRecoveryRetryNeeded = false
            let messageCount = 0
            let pendingFinishChunk: UIMessageChunk | null = null

            while (true) {
              policyRetryNeeded = false
              sessionRecoveryRetryNeeded = false
              messageCount = 0
              pendingFinishChunk = null

              let stream
              try {
                timing.once("spawn-start")
                stream = claudeQuery(queryOptions as Parameters<typeof claudeQuery>[0])
              } catch (queryError) {
                console.error("[CLAUDE] ✗ Failed to create SDK query:", queryError)
                emitError(queryError, "Failed to start Claude query")
                console.log(`[SD] M:END sub=${subId} reason=query_error n=${chunkCount}`)
                safeEmit({ type: "finish" } as UIMessageChunk)
                return
              }

              let lastError: Error | null = null
              let firstMessageReceived = false
              let lastAssistantUuid: string | null = null
              const streamIterationStart = Date.now()

              let exitPlanModeToolCallId: string | null = null

              if (isUsingOllama) {
                console.log(`[Ollama] ===== STARTING STREAM ITERATION =====`)
                console.log(`[Ollama] Model: ${finalCustomConfig?.model}`)
                console.log(`[Ollama] CWD: ${input.cwd}`)
              }

              try {
                for await (const msg of stream) {
                  timing.once("spawn-end")
                  if (abortController.signal.aborted) {
                    if (isUsingOllama) console.log(`[Ollama] Stream aborted by user`)
                    break
                  }

                  messageCount++

                  if (isUsingOllama) {
                    const msgAnyPreview = msg as any
                    console.log(`[Ollama] ===== MESSAGE #${messageCount} =====`)
                    console.log(`[Ollama] Type: ${msgAnyPreview.type}`)
                    console.log(`[Ollama] Subtype: ${msgAnyPreview.subtype || "none"}`)
                    if (msgAnyPreview.event) {
                      console.log(`[Ollama] Event: ${msgAnyPreview.event.type}`, {
                        delta_type: msgAnyPreview.event.delta?.type,
                        content_block_type: msgAnyPreview.event.content_block?.type,
                      })
                    }
                    if (msgAnyPreview.message?.content) {
                      console.log(
                        `[Ollama] Message content blocks:`,
                        msgAnyPreview.message.content.length,
                      )
                      msgAnyPreview.message.content.forEach((block: any, idx: number) => {
                        console.log(
                          `[Ollama]   Block ${idx}: type=${block.type}, text_length=${block.text?.length || 0}`,
                        )
                      })
                    }
                  }

                  if (!firstMessageReceived) {
                    firstMessageReceived = true
                    const timeToFirstMessage = Date.now() - streamIterationStart
                    if (isUsingOllama) {
                      console.log(`[Ollama] Time to first message: ${timeToFirstMessage}ms`)
                    }
                    if (timeToFirstMessage > 5000) {
                      console.warn(
                        `[claude] SDK initialization took ${(timeToFirstMessage / 1000).toFixed(1)}s (MCP servers loading?)`,
                      )
                    }
                  }

                  void logRawClaudeMessage(input.chatId, msg).catch(() => {
                    console.warn("[claude] Could not write a raw diagnostic message")
                  })

                  const msgAny = msg as any
                  const missingSessionMessage = findMissingClaudeSessionMessage(
                    msgAny.errors,
                    msgAny,
                  )
                  if (
                    missingSessionMessage &&
                    !sessionRecoveryRetryUsed &&
                    (await clearMissingSessionAndRetry("Claude session missing"))
                  ) {
                    sessionRecoveryRetryUsed = true
                    sessionRecoveryRetryNeeded = true
                    break
                  }

                  if (missingSessionMessage) {
                    const errorContext =
                      "Previous Claude session expired. Starting a new run should work."
                    safeEmit({
                      type: "error",
                      errorText: `${errorContext}\n\n${missingSessionMessage}`,
                      debugInfo: {
                        category: "SESSION_EXPIRED",
                        sessionId: resumeSessionId,
                        messageId: msgAny.message?.id,
                      },
                    } as UIMessageChunk)
                    console.log(`[SD] M:END sub=${subId} reason=session_missing n=${chunkCount}`)
                    safeEmit({ type: "finish" } as UIMessageChunk)
                    return
                  }

                  if (msgAny.type === "error" || msgAny.error) {
                    const messageText = msgAny.message?.content?.[0]?.text
                    const sdkError =
                      messageText || msgAny.error || msgAny.message || "Unknown SDK error"
                    lastError = new Error(sdkError)

                    console.error(`[CLAUDE SDK ERROR] ========================================`)
                    console.error(`[CLAUDE SDK ERROR] Raw error: ${sdkError}`)
                    console.error(`[CLAUDE SDK ERROR] Message type: ${msgAny.type}`)
                    console.error(`[CLAUDE SDK ERROR] SubChat ID: ${input.subChatId}`)
                    console.error(`[CLAUDE SDK ERROR] Chat ID: ${input.chatId}`)
                    console.error(`[CLAUDE SDK ERROR] CWD: ${input.cwd}`)
                    console.error(`[CLAUDE SDK ERROR] Mode: ${input.mode}`)
                    console.error(`[CLAUDE SDK ERROR] Session ID: ${msgAny.session_id || "none"}`)
                    console.error(`[CLAUDE SDK ERROR] Has custom config: ${!!finalCustomConfig}`)
                    console.error(`[CLAUDE SDK ERROR] Is using Ollama: ${isUsingOllama}`)
                    console.error(`[CLAUDE SDK ERROR] Model: ${resolvedModel || "default"}`)
                    console.error(`[CLAUDE SDK ERROR] Has OAuth token: ${!!claudeCodeToken}`)
                    console.error(
                      `[CLAUDE SDK ERROR] MCP servers: ${mcpServersFiltered ? Object.keys(mcpServersFiltered).join(", ") : "none"}`,
                    )
                    console.error(
                      `[CLAUDE SDK ERROR] Full message:`,
                      JSON.stringify(msgAny, null, 2),
                    )
                    console.error(`[CLAUDE SDK ERROR] ========================================`)

                    const rawErrorCode = msgAny.error || ""
                    const limitKind = classifyProviderLimitError(String(sdkError), rawErrorCode)
                    let errorCategory = "SDK_ERROR"
                    let errorContext = sdkError

                    if (
                      rawErrorCode === "authentication_failed" ||
                      sdkError.includes("authentication")
                    ) {
                      const isApiKeyAuthMode = Boolean(finalCustomConfig || hasExistingApiConfig)
                      if (isApiKeyAuthMode) {
                        errorCategory = "AUTH_FAILURE"
                        errorContext = "Authentication failed - check your API key"
                      } else {
                        errorCategory = "AUTH_FAILED_SDK"
                        errorContext = "Authentication failed - not logged into Claude Code CLI"
                      }
                    } else if (
                      String(sdkError).includes("invalid_token") ||
                      String(sdkError).includes("Invalid access token")
                    ) {
                      errorCategory = "MCP_INVALID_TOKEN"
                      errorContext = "Invalid access token. Update MCP settings"
                    } else if (rawErrorCode === "invalid_api_key" || sdkError.includes("api_key")) {
                      errorCategory = "INVALID_API_KEY_SDK"
                      errorContext = sdkError
                    } else if (limitKind) {
                      errorCategory = limitKind === "quota" ? "USAGE_LIMIT" : "RATE_LIMIT_SDK"
                    } else if (rawErrorCode === "overloaded" || sdkError.includes("overload")) {
                      errorCategory = "OVERLOADED_SDK"
                      errorContext = "Claude is overloaded, try again later"
                    } else if (
                      rawErrorCode === "invalid_request" ||
                      sdkError.includes("Usage Policy") ||
                      sdkError.includes("violate")
                    ) {
                      errorCategory = "USAGE_POLICY_VIOLATION"
                    }

                    if (
                      errorCategory === "USAGE_POLICY_VIOLATION" &&
                      policyRetryCount < MAX_POLICY_RETRIES &&
                      !abortController.signal.aborted
                    ) {
                      policyRetryCount++
                      policyRetryNeeded = true
                      console.log(
                        `[claude] USAGE_POLICY_VIOLATION - silent retry (attempt ${policyRetryCount}/${MAX_POLICY_RETRIES})`,
                      )
                      break
                    }

                    if (errorCategory === "AUTH_FAILED_SDK") {
                      safeEmit({
                        type: "auth-error",
                        errorText: errorContext,
                      } as UIMessageChunk)
                    } else {
                      safeEmit({
                        type: "error",
                        errorText: errorContext,
                        debugInfo: {
                          category: errorCategory,
                          rawErrorCode,
                          sessionId: msgAny.session_id,
                          messageId: msgAny.message?.id,
                        },
                      } as UIMessageChunk)
                    }

                    console.log(
                      `[SD] M:END sub=${subId} reason=sdk_error cat=${errorCategory} n=${chunkCount}`,
                    )
                    console.error(`[SD] SDK Error details:`, {
                      errorCategory,
                      errorContext: errorContext.slice(0, 200),
                      rawErrorCode,
                      sessionId: msgAny.session_id,
                      messageId: msgAny.message?.id,
                      fullMessage: JSON.stringify(msgAny, null, 2),
                    })
                    safeEmit({ type: "finish" } as UIMessageChunk)
                    return
                  }

                  if (msgAny.session_id) {
                    metadata.sessionId = msgAny.session_id
                    currentSessionId = msgAny.session_id
                  }

                  if (msgAny.type === "assistant" && msgAny.uuid) {
                    lastAssistantUuid = msgAny.uuid
                  }

                  {
                    const observedModel =
                      msgAny.type === "system" && msgAny.subtype === "init"
                        ? msgAny.model
                        : msgAny.type === "assistant"
                          ? msgAny.message?.model
                          : undefined
                    if (
                      typeof observedModel === "string" &&
                      observedModel.trim() &&
                      !observedModel.startsWith("<") &&
                      observedModel !== metadata.model &&
                      isAuthoritativeRun()
                    ) {
                      metadata.model = observedModel
                      db.update(subChats)
                        .set({ model: observedModel })
                        .where(
                          and(eq(subChats.id, input.subChatId), eq(subChats.streamId, streamId)),
                        )
                        .run()
                      db.update(chats)
                        .set({ model: observedModel })
                        .where(eq(chats.id, input.chatId))
                        .run()
                    }
                  }

                  if (
                    msgAny.type === "result" &&
                    historyEnabled &&
                    lastAssistantUuid &&
                    !abortController.signal.aborted
                  ) {
                    metadata.sdkMessageUuid = lastAssistantUuid
                  }

                  if (msgAny.type === "system") {
                    console.log(
                      `[SD] SYSTEM message: subtype=${msgAny.subtype}`,
                      JSON.stringify(
                        {
                          cwd: msgAny.cwd,
                          mcp_servers: msgAny.mcp_servers,
                          tools: msgAny.tools,
                          plugins: msgAny.plugins,
                          permissionMode: msgAny.permissionMode,
                        },
                        null,
                        2,
                      ),
                    )
                  }

                  for (const chunk of transform(msg)) {
                    chunkCount++
                    lastChunkType = chunk.type

                    if (chunk.type === "message-metadata" && metadata.sdkMessageUuid) {
                      chunk.messageMetadata = {
                        ...chunk.messageMetadata,
                        sdkMessageUuid: metadata.sdkMessageUuid,
                      }
                    }

                    if (chunk.type === "finish") {
                      pendingFinishChunk = chunk
                      continue
                    }

                    if (!safeEmit(chunk)) {
                      console.log(
                        `[SD] M:EMIT_CLOSED sub=${subId} type=${chunk.type} n=${chunkCount}`,
                      )
                      break
                    }

                    switch (chunk.type) {
                      case "text-delta":
                        currentText += chunk.delta
                        break
                      case "text-end":
                        if (currentText.trim()) {
                          parts.push({ type: "text", text: currentText })
                          currentText = ""
                        }
                        break
                      case "tool-input-available":
                        console.log(
                          `[SD] M:TOOL_CALL sub=${subId} toolName="${chunk.toolName}" mode=${input.mode} callId=${chunk.toolCallId}`,
                        )

                        if (input.mode === "plan" && chunk.toolName === "ExitPlanMode") {
                          console.log(
                            `[SD] M:PLAN_TOOL_DETECTED sub=${subId} callId=${chunk.toolCallId}`,
                          )
                          exitPlanModeToolCallId = chunk.toolCallId
                        }

                        parts.push({
                          type: `tool-${chunk.toolName}`,
                          toolCallId: chunk.toolCallId,
                          toolName: chunk.toolName,
                          input: chunk.input,
                          state: "call",
                          startedAt: Date.now(),
                        })
                        break
                      case "tool-output-available":
                        const toolPart = parts.find(
                          (p) => p.type?.startsWith("tool-") && p.toolCallId === chunk.toolCallId,
                        )
                        if (toolPart) {
                          toolPart.result = chunk.output
                          toolPart.output = chunk.output
                          toolPart.state = "result"

                          if (toolPart.type === "tool-Write" || toolPart.type === "tool-Edit") {
                            const filePath = toolPart.input?.file_path
                            if (filePath) {
                              const windows = BrowserWindow.getAllWindows()
                              for (const win of windows) {
                                win.webContents.send("file-changed", {
                                  filePath,
                                  type: toolPart.type,
                                  subChatId: input.subChatId,
                                })
                              }
                            }
                          }
                        }
                        break
                      case "message-metadata":
                        metadata = { ...metadata, ...chunk.messageMetadata }
                        break
                    }
                  }
                  if (!isObservableActive) {
                    console.log(`[SD] M:OBSERVER_CLOSED_STREAM sub=${subId}`)
                    break
                  }
                }

                const streamDuration = Date.now() - streamIterationStart
                if (isUsingOllama) {
                  console.log(`[Ollama] ===== STREAM COMPLETED =====`)
                  console.log(`[Ollama] Total messages: ${messageCount}`)
                  console.log(`[Ollama] Duration: ${streamDuration}ms`)
                  console.log(`[Ollama] Chunks emitted: ${chunkCount}`)
                }

                if (messageCount === 0) {
                  console.error(`[claude] Stream yielded no messages - model not responding`)
                  if (isUsingOllama) {
                    console.error(`[Ollama] ===== DIAGNOSIS =====`)
                    console.error(
                      `[Ollama] Problem: Stream completed but NO messages received from SDK`,
                    )
                    console.error(`[Ollama] This usually means:`)
                    console.error(
                      `[Ollama]   1. Ollama doesn't support Anthropic Messages API format (/v1/messages)`,
                    )
                    console.error(
                      `[Ollama]   2. Model failed to start generating (check Ollama logs: ollama logs)`,
                    )
                    console.error(`[Ollama]   3. Network issue between Claude SDK and Ollama`)
                    console.error(`[Ollama] ===== NEXT STEPS =====`)
                    console.error(
                      `[Ollama]   1. Check if model works: curl http://localhost:11434/api/generate -d '{"model":"${finalCustomConfig?.model}","prompt":"test"}'`,
                    )
                    console.error(`[Ollama]   2. Check Ollama version supports Messages API`)
                    console.error(
                      `[Ollama]   3. Try using a proxy that converts Anthropic API → Ollama format`,
                    )
                  }
                } else if (messageCount === 1 && isUsingOllama) {
                  console.warn(
                    `[Ollama] Only received 1 message (likely just init). No actual content generated.`,
                  )
                }
              } catch (streamError) {
                const err = streamError as Error
                const stderrOutput = stderrLines.join("\n")

                if (isUsingOllama) {
                  console.error(`[Ollama] ===== STREAM ERROR =====`)
                  console.error(`[Ollama] Error message: ${err.message}`)
                  console.error(`[Ollama] Error stack:`, err.stack)
                  console.error(`[Ollama] Messages received before error: ${messageCount}`)
                  if (stderrOutput) {
                    console.error(`[Ollama] Claude binary stderr:`, stderrOutput)
                  }
                }

                let errorContext = "Claude streaming error"
                let errorCategory = "UNKNOWN"
                const limitKind = classifyProviderLimitError(err.message ?? "")

                const isSessionNotFound = isMissingClaudeSessionError(
                  stderrOutput,
                  err.message,
                  lastError?.message,
                )

                if (isSessionNotFound) {
                  if (
                    !sessionRecoveryRetryUsed &&
                    (await clearMissingSessionAndRetry("Claude session missing after process exit"))
                  ) {
                    sessionRecoveryRetryUsed = true
                    continue
                  }

                  errorContext = "Previous Claude session expired. Starting a new run should work."
                  errorCategory = "SESSION_EXPIRED"
                } else if (err.message?.includes("exited with code")) {
                  errorContext = "Claude Code process crashed"
                  errorCategory = "PROCESS_CRASH"
                } else if (err.message?.includes("ENOENT")) {
                  errorContext = "Required executable not found in PATH"
                  errorCategory = "EXECUTABLE_NOT_FOUND"
                } else if (
                  err.message?.includes("authentication") ||
                  err.message?.includes("401")
                ) {
                  errorContext = "Authentication failed - check your API key"
                  errorCategory = "AUTH_FAILURE"
                } else if (
                  err.message?.includes("invalid_api_key") ||
                  err.message?.includes("Invalid API Key") ||
                  stderrOutput?.includes("invalid_api_key")
                ) {
                  errorContext = "Invalid API key"
                  errorCategory = "INVALID_API_KEY"
                } else if (limitKind) {
                  errorContext =
                    limitKind === "quota" ? "Usage limit reached" : "Provider rate limit"
                  errorCategory = limitKind === "quota" ? "USAGE_LIMIT" : "RATE_LIMIT"
                } else if (
                  err.message?.includes("network") ||
                  err.message?.includes("ECONNREFUSED") ||
                  err.message?.includes("fetch failed")
                ) {
                  errorContext = "Network error - check your connection"
                  errorCategory = "NETWORK_ERROR"
                }

                if (!abortController.signal.aborted) {
                  safeEmit({
                    type: "error",
                    errorText: stderrOutput
                      ? `${errorContext}: ${err.message}\n\nProcess output:\n${stderrOutput}`
                      : `${errorContext}: ${err.message}`,
                    debugInfo: {
                      context: errorContext,
                      category: errorCategory,
                      cwd: input.cwd,
                      mode: input.mode,
                      stderr: stderrOutput || "(no stderr captured)",
                    },
                  } as UIMessageChunk)
                }

                console.log(
                  `[SD] M:CATCH_SAVE sub=${subId} aborted=${abortController.signal.aborted} parts=${parts.length}`,
                )
                if (currentText.trim()) {
                  parts.push({ type: "text", text: currentText })
                }
                metadata.durationMs = Date.now() - streamStart
                metadata.stoppedByUser =
                  activeSessions.get(input.subChatId)?.cancelRequestedByUser === true
                if (parts.length > 0) {
                  const assistantMessage = {
                    id: crypto.randomUUID(),
                    role: "assistant",
                    parts,
                    metadata,
                  }
                  const finalMessages = [...messagesToSave, assistantMessage]
                  if (persistMessagesForRun(finalMessages, metadata.sessionId)) {
                    db.update(chats)
                      .set({ updatedAt: new Date() })
                      .where(eq(chats.id, input.chatId))
                      .run()
                  }

                  if (historyEnabled && metadata.sdkMessageUuid && input.cwd) {
                    rollbackMessageUuid = metadata.sdkMessageUuid
                  }
                }

                console.log(
                  `[SD] M:END sub=${subId} reason=stream_error cat=${errorCategory} n=${chunkCount} last=${lastChunkType}`,
                )
                runCompletionStatus = abortController.signal.aborted ? "cancelled" : "failure"
                safeEmit({ type: "finish" } as UIMessageChunk)
                return
              }

              if (sessionRecoveryRetryNeeded) {
                console.log("[claude] Retrying Claude query after stale session recovery")
                continue
              }

              if (policyRetryNeeded) {
                const delayMs = policyRetryCount <= 1 ? 3000 : 6000
                console.log(
                  `[claude] Policy retry ${policyRetryCount}/${MAX_POLICY_RETRIES} - waiting ${delayMs / 1000}s`,
                )
                await sleep(delayMs)
                continue
              }
              break
            }

            if (messageCount === 0 && !abortController.signal.aborted) {
              emitError(new Error("No response received from Claude"), "Empty response")
              console.log(`[SD] M:END sub=${subId} reason=no_response n=${chunkCount}`)
              safeEmit({ type: "finish" } as UIMessageChunk)
              return
            }

            console.log(
              `[SD] M:SAVE sub=${subId} aborted=${abortController.signal.aborted} parts=${parts.length}`,
            )

            if (currentText.trim()) {
              parts.push({ type: "text", text: currentText })
            }

            const savedSessionId = metadata.sessionId
            metadata.durationMs = Date.now() - streamStart
            metadata.stoppedByUser =
              activeSessions.get(input.subChatId)?.cancelRequestedByUser === true

            if (parts.length > 0) {
              const assistantMessage = {
                id: crypto.randomUUID(),
                role: "assistant",
                parts,
                metadata,
              }

              persistMessagesForRun([...messagesToSave, assistantMessage], savedSessionId)
            } else {
              clearStreamForRun(savedSessionId)
            }

            if (isAuthoritativeRun()) {
              db.update(chats)
                .set({ updatedAt: new Date() })
                .where(eq(chats.id, input.chatId))
                .run()
            }

            if (historyEnabled && metadata.sdkMessageUuid && input.cwd) {
              rollbackMessageUuid = metadata.sdkMessageUuid
            }

            const duration = ((Date.now() - streamStart) / 1000).toFixed(1)
            console.log(
              `[SD] M:END sub=${subId} reason=ok n=${chunkCount} last=${lastChunkType} t=${duration}s`,
            )
            runCompletionStatus = abortController.signal.aborted ? "cancelled" : "success"
            if (pendingFinishChunk) {
              safeEmit({
                ...pendingFinishChunk,
                messageMetadata: {
                  ...pendingFinishChunk.messageMetadata,
                  ...metadata,
                },
              })
            } else {
              safeEmit({
                type: "finish",
                messageMetadata: {
                  ...metadata,
                },
              } as UIMessageChunk)
            }
          } catch (error) {
            const duration = ((Date.now() - streamStart) / 1000).toFixed(1)
            console.log(
              `[SD] M:END sub=${subId} reason=unexpected_error n=${chunkCount} t=${duration}s`,
            )
            emitError(error, "Unexpected error")
            runCompletionStatus = "failure"
            safeEmit({ type: "finish" } as UIMessageChunk)
          } finally {
            try {
              await completeRun(runCompletionStatus)
            } finally {
              releaseProductMcpSession()
              clearClaudeStreamIfOwned(getDatabase(), {
                subChatId: input.subChatId,
                streamId,
                sessionId: currentSessionId,
              })
              if (activeSessions.get(input.subChatId)?.controller === abortController) {
                activeSessions.delete(input.subChatId)
              }
              safeComplete()
            }
          }
        })().catch(() => {
          console.warn("[claude] Stream cleanup failed")
          if (activeSessions.get(input.subChatId)?.controller === abortController) {
            activeSessions.delete(input.subChatId)
          }
          safeComplete()
        })

        return () => {
          console.log(`[SD] M:CLEANUP sub=${subId} sessionId=${currentSessionId || "none"}`)
          isObservableActive = false
          abortController.abort()
          releaseProductMcpSession()
          const isCurrentSession =
            activeSessions.get(input.subChatId)?.controller === abortController
          if (isCurrentSession) {
            activeSessions.delete(input.subChatId)
          }
          if (isCurrentSession) {
            const db = getDatabase()
            clearClaudeStreamIfOwned(db, { subChatId: input.subChatId, streamId })
          }
        }
      })
    }),

  getMcpConfig: publicProcedure
    .input(z.object({ projectPath: z.string() }))
    .query(async ({ input }) => {
      try {
        const config = await readClaudeConfig()
        const dirConfig = await readClaudeDirConfig()

        const globalServers = await getMergedGlobalMcpServers(config, dirConfig)

        const projectConfigServers = await getMergedLocalProjectMcpServers(
          input.projectPath,
          config,
          dirConfig,
        )

        const projectMcpJsonServers = await readProjectMcpJsonCached(input.projectPath)
        const projectMcpApproved = new Set(await getApprovedProjectMcpConfigs()).has(
          getProjectMcpConfigApprovalId(input.projectPath, projectMcpJsonServers),
        )

        const merged = {
          ...globalServers,
          ...projectMcpJsonServers,
          ...projectConfigServers,
        }

        const [enabledPluginSources, pluginMcpConfigs, approvedServers] = await Promise.all([
          getEnabledPlugins(),
          discoverPluginMcpServers(),
          getApprovedPluginMcpServers(),
        ])

        for (const pluginConfig of pluginMcpConfigs) {
          if (!enabledPluginSources.includes(pluginConfig.pluginSource)) continue
          for (const [name, serverConfig] of Object.entries(pluginConfig.mcpServers)) {
            if (!merged[name]) {
              const identifier = `${pluginConfig.pluginSource}:${name}`
              if (approvedServers.includes(identifier)) {
                merged[name] = serverConfig
              }
            }
          }
        }

        const mcpServers = Object.entries(merged).map(([name, serverConfig]) => {
          const configObj = sanitizeMcpServerConfig(serverConfig)
          const requiresProjectApproval =
            !projectMcpApproved && name in projectMcpJsonServers && !(name in projectConfigServers)
          const status = requiresProjectApproval
            ? "pending-approval"
            : getServerStatusFromConfig(hydrateMcpServerSecrets(serverConfig))
          const hasUrl = !!configObj.url

          return {
            name,
            status,
            config: { ...configObj, _hasUrl: hasUrl },
          }
        })

        return { mcpServers, projectPath: input.projectPath }
      } catch (error) {
        console.error("[getMcpConfig] Error reading config:", error)
        return {
          mcpServers: [],
          projectPath: input.projectPath,
          error: String(error),
        }
      }
    }),

  getAllMcpConfig: publicProcedure.query(getAllMcpConfigHandler),

  refreshMcpConfig: publicProcedure.mutation(() => {
    workingMcpServers.clear()
    mcpConfigCache.clear()
    projectMcpJsonCache.clear()
    return { success: true }
  }),

  cancel: publicProcedure
    .input(z.object({ subChatId: z.string(), runId: z.string().optional() }))
    .mutation(({ input }) => cancelActiveClaudeSession(input)),

  isActive: publicProcedure
    .input(z.object({ subChatId: z.string() }))
    .query(({ input }) => activeSessions.has(input.subChatId)),
  respondToolApproval: publicProcedure
    .input(
      z.object({
        toolUseId: z.string(),
        approved: z.boolean(),
        message: z.string().optional(),
        updatedInput: z.unknown().optional(),
      }),
    )
    .mutation(({ input }) => {
      const request = agentInputLifecycle.get(input.toolUseId)
      if (!request) return { ok: false }
      if (!input.approved) {
        return {
          ok: agentInputLifecycle.skip(
            input.toolUseId,
            input.message || "User skipped questions - proceed with defaults",
          ),
        }
      }

      const legacyAnswers = (input.updatedInput as any)?.answers ?? {}
      const answers = Object.fromEntries(
        request.questions.map((question) => {
          const value = legacyAnswers[question.question] ?? legacyAnswers[question.id]
          return [
            question.id,
            Array.isArray(value)
              ? value.map(String).filter(Boolean)
              : typeof value === "string" && value.trim()
                ? [value.trim()]
                : [],
          ]
        }),
      )
      return {
        ok: agentInputLifecycle.answer({
          requestId: input.toolUseId,
          mode: (input.updatedInput as any)?.responseMode === "chat" ? "chat" : "structured",
          answers,
          submittedAt: Date.now(),
        }),
      }
    }),

  startMcpOAuth: publicProcedure
    .input(
      z.object({
        serverName: z.string(),
        projectPath: z.string(),
      }),
    )
    .mutation(async ({ input }) => {
      return startMcpOAuth(input.serverName, input.projectPath)
    }),

  getMcpAuthStatus: publicProcedure
    .input(
      z.object({
        serverName: z.string(),
        projectPath: z.string(),
      }),
    )
    .query(async ({ input }) => {
      return getMcpAuthStatus(input.serverName, input.projectPath)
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
        projectPath: z.string().optional(),
        transport: z.enum(["stdio", "http"]),
        command: z.string().optional(),
        args: z.array(z.string()).optional(),
        env: z.record(z.string(), z.string()).optional(),
        url: z.string().url().optional(),
        authType: z.enum(["none", "oauth", "bearer"]).optional(),
        bearerToken: z.string().optional(),
      }),
    )
    .mutation(async ({ input }) => {
      const serverName = input.name.trim()

      if (input.transport === "stdio" && !input.command?.trim()) {
        throw new Error("Command is required for stdio servers")
      }
      if (input.transport === "http" && !input.url?.trim()) {
        throw new Error("URL is required for HTTP servers")
      }
      if (
        input.scope === "project" &&
        (!input.projectPath?.trim() || input.projectPath === GLOBAL_MCP_PATH)
      ) {
        throw new Error("Project path required for project-scoped servers")
      }

      const serverConfig: McpServerConfig = {}
      if (input.transport === "stdio") {
        serverConfig.command = input.command!.trim()
        if (input.args && input.args.length > 0) {
          serverConfig.args = input.args
        }
        if (input.env && Object.keys(input.env).length > 0) {
          serverConfig.env = input.env
        }
      } else {
        serverConfig.url = input.url!.trim()
        if (input.authType) {
          serverConfig.authType = input.authType
        }
        if (input.bearerToken) {
          serverConfig.headers = {
            Authorization: `Bearer ${input.bearerToken}`,
          }
        }
      }

      const projectPath =
        input.scope === "project"
          ? resolveProjectPathFromWorktree(input.projectPath!) || input.projectPath!
          : undefined
      const receipt = await changeClaudeMcpWithUndo(projectPath ?? null, [serverName], (config) => {
        if (input.scope === "project" && projectPath) {
          if (config.projects?.[projectPath]?.mcpServers?.[serverName]) {
            throw new Error(`Server "${serverName}" already exists in this project`)
          }
        } else if (config.mcpServers?.[serverName]) {
          throw new Error(`Server "${serverName}" already exists`)
        }
        return updateMcpServerConfig(
          config,
          input.scope === "project" ? (projectPath ?? null) : null,
          serverName,
          protectMcpServerSecrets(
            input.scope === "project" ? (projectPath ?? null) : null,
            serverName,
            serverConfig,
          ),
        )
      })

      return { success: true, name: serverName, ...receipt }
    }),

  updateMcpServer: publicProcedure
    .input(
      z.object({
        name: z.string(),
        scope: z.enum(["global", "project"]),
        projectPath: z.string().optional(),
        newName: z
          .string()
          .regex(/^[a-zA-Z0-9_-]+$/)
          .optional(),
        command: z.string().optional(),
        args: z.array(z.string()).optional(),
        env: z.record(z.string(), z.string()).optional(),
        url: z.string().url().optional(),
        authType: z.enum(["none", "oauth", "bearer"]).optional(),
        bearerToken: z.string().optional(),
        disabled: z.boolean().optional(),
      }),
    )
    .mutation(async ({ input }) => {
      if (
        input.scope === "project" &&
        (!input.projectPath?.trim() || input.projectPath === GLOBAL_MCP_PATH)
      ) {
        throw new Error("Project path required for project-scoped servers")
      }
      const projectPath =
        input.scope === "project"
          ? resolveProjectPathFromWorktree(input.projectPath!) || input.projectPath!
          : undefined
      const finalName = input.newName && input.newName !== input.name ? input.newName : input.name
      const receipt = await changeClaudeMcpWithUndo(
        projectPath ?? null,
        [input.name, finalName],
        (config) => {
          const servers = projectPath
            ? config.projects?.[projectPath]?.mcpServers
            : config.mcpServers
          if (!servers?.[input.name]) {
            throw new Error(`Server "${input.name}" not found`)
          }
          const existing = hydrateMcpServerSecrets(servers[input.name], false)
          if (finalName !== input.name) {
            if (servers[finalName]) throw new Error(`Server "${finalName}" already exists`)
            clearMcpServerSecrets(servers[input.name])
            return updateMcpServerConfig(
              removeMcpServerConfig(config, projectPath ?? null, input.name),
              projectPath ?? null,
              finalName,
              protectMcpServerSecrets(projectPath ?? null, finalName, existing),
            )
          }
          const update: Partial<McpServerConfig> = {}
          if (input.command !== undefined) update.command = input.command
          if (input.args !== undefined) update.args = input.args
          if (input.env !== undefined) update.env = input.env
          if (input.url !== undefined) update.url = input.url
          if (input.disabled !== undefined) update.disabled = input.disabled
          if (input.bearerToken) {
            update.authType = "bearer"
            update.headers = { Authorization: `Bearer ${input.bearerToken}` }
          }
          if (input.authType) {
            update.authType = input.authType
            if (input.authType === "none") {
              update.headers = undefined
              update._oauth = undefined
            }
          }
          let merged: McpServerConfig = {
            ...existing,
            ...update,
          }
          if (input.authType === "none") merged = clearMcpServerSecrets(merged)
          servers[input.name] = protectMcpServerSecrets(projectPath ?? null, input.name, merged)
          return config
        },
      )
      return { success: true, name: finalName, ...receipt }
    }),

  removeMcpServer: publicProcedure
    .input(
      z.object({
        name: z.string(),
        scope: z.enum(["global", "project"]),
        projectPath: z.string().optional(),
      }),
    )
    .mutation(async ({ input }) => {
      if (
        input.scope === "project" &&
        (!input.projectPath?.trim() || input.projectPath === GLOBAL_MCP_PATH)
      ) {
        throw new Error("Project path required for project-scoped servers")
      }
      const projectPath =
        input.scope === "project"
          ? resolveProjectPathFromWorktree(input.projectPath!) || input.projectPath!
          : undefined
      const receipt = await changeClaudeMcpWithUndo(projectPath ?? null, [input.name], (config) => {
        const servers = projectPath ? config.projects?.[projectPath]?.mcpServers : config.mcpServers
        if (!servers?.[input.name]) throw new Error(`Server "${input.name}" not found`)
        clearMcpServerSecrets(servers[input.name])
        return removeMcpServerConfig(config, projectPath ?? null, input.name)
      })

      return { success: true, ...receipt }
    }),

  applyMcpAction: publicProcedure
    .input(z.object({ actionId: z.string().uuid(), direction: z.enum(["undo", "redo"]) }))
    .mutation(({ input }) => applyMcpAction("claude-code", input.actionId, input.direction)),

  setMcpBearerToken: publicProcedure
    .input(
      z.object({
        name: z.string(),
        scope: z.enum(["global", "project"]),
        projectPath: z.string().optional(),
        token: z.string(),
      }),
    )
    .mutation(async ({ input }) => {
      if (
        input.scope === "project" &&
        (!input.projectPath?.trim() || input.projectPath === GLOBAL_MCP_PATH)
      ) {
        throw new Error("Project path required for project-scoped servers")
      }
      const projectPath = input.scope === "project" ? input.projectPath : undefined
      await updateClaudeConfigAtomic((config) => {
        const servers = projectPath ? config.projects?.[projectPath]?.mcpServers : config.mcpServers
        if (!servers?.[input.name]) throw new Error(`Server "${input.name}" not found`)
        return updateMcpServerConfig(
          config,
          projectPath ?? null,
          input.name,
          protectMcpServerSecrets(projectPath ?? null, input.name, {
            ...hydrateMcpServerSecrets(servers[input.name]),
            authType: "bearer",
            headers: { Authorization: `Bearer ${input.token}` },
          }),
        )
      })

      return { success: true }
    }),

  getPendingPluginMcpApprovals: publicProcedure
    .input(z.object({ projectPath: z.string().optional() }))
    .query(async ({ input }) => {
      const [enabledPluginSources, pluginMcpConfigs, approvedServers] = await Promise.all([
        getEnabledPlugins(),
        discoverPluginMcpServers(),
        getApprovedPluginMcpServers(),
      ])

      const config = await readClaudeConfig()
      const dirConfig = await readClaudeDirConfig()
      const globalServers = await getMergedGlobalMcpServers(config, dirConfig)
      let projectServers: Record<string, McpServerConfig> = {}
      if (input.projectPath) {
        const projectConfigServers = await getMergedLocalProjectMcpServers(
          input.projectPath,
          config,
          dirConfig,
        )
        const projectMcpJsonServers = await readProjectMcpJsonCached(input.projectPath)
        projectServers = { ...projectMcpJsonServers, ...projectConfigServers }
      }

      const pending: Array<{
        pluginSource: string
        serverName: string
        identifier: string
        config: Record<string, unknown>
      }> = []

      for (const pluginConfig of pluginMcpConfigs) {
        if (!enabledPluginSources.includes(pluginConfig.pluginSource)) continue

        for (const [name, serverConfig] of Object.entries(pluginConfig.mcpServers)) {
          const identifier = `${pluginConfig.pluginSource}:${name}`
          if (
            !approvedServers.includes(identifier) &&
            !globalServers[name] &&
            !projectServers[name]
          ) {
            pending.push({
              pluginSource: pluginConfig.pluginSource,
              serverName: name,
              identifier,
              config: sanitizeMcpServerConfig(serverConfig),
            })
          }
        }
      }

      return { pending }
    }),
})
