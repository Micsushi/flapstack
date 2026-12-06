import * as fs from "fs/promises"
import * as path from "path"
import * as os from "os"
import { createHash } from "node:crypto"
import { Mutex } from "async-mutex"
import { z } from "zod"
import { router, publicProcedure } from "../index"
import { readProjectMcpJson, type McpServerConfig } from "../../claude-config"
import { writeJsonRecoveryAtomic } from "../../portability/io"

const CLAUDE_SETTINGS_PATH = path.join(os.homedir(), ".claude", "settings.json")

let enabledPluginsCache: { plugins: string[]; timestamp: number } | null = null
const ENABLED_PLUGINS_CACHE_TTL_MS = 5000

let approvedMcpCache: { servers: string[]; timestamp: number } | null = null
let approvedProjectMcpCache: { configs: string[]; timestamp: number } | null = null
const APPROVED_MCP_CACHE_TTL_MS = 5000
const settingsMutex = new Mutex()

export function invalidateEnabledPluginsCache(): void {
  enabledPluginsCache = null
}

export function invalidateApprovedMcpCache(): void {
  approvedMcpCache = null
  approvedProjectMcpCache = null
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`
  if (value && typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`)
      .join(",")}}`
  }
  return JSON.stringify(value)
}

export function getProjectMcpConfigApprovalId(
  projectPath: string,
  servers: Record<string, McpServerConfig>,
): string {
  return createHash("sha256")
    .update(`${path.resolve(projectPath)}\0${canonicalJson(servers)}`)
    .digest("hex")
}

export function isProjectMcpConfigApproved(
  projectPath: string,
  servers: Record<string, McpServerConfig>,
  approvedIds: ReadonlySet<string>,
): boolean {
  return (
    Object.keys(servers).length === 0 ||
    approvedIds.has(getProjectMcpConfigApprovalId(projectPath, servers))
  )
}

export async function getApprovedProjectMcpConfigs(): Promise<string[]> {
  if (
    approvedProjectMcpCache &&
    Date.now() - approvedProjectMcpCache.timestamp < APPROVED_MCP_CACHE_TTL_MS
  ) {
    return approvedProjectMcpCache.configs
  }
  const settings = await readClaudeSettings()
  const configs = Array.isArray(settings.approvedProjectMcpConfigs)
    ? (settings.approvedProjectMcpConfigs as string[]).filter((value) =>
        /^[a-f0-9]{64}$/.test(value),
      )
    : []
  approvedProjectMcpCache = { configs, timestamp: Date.now() }
  return configs
}

async function readClaudeSettings(): Promise<Record<string, unknown>> {
  try {
    const content = await fs.readFile(CLAUDE_SETTINGS_PATH, "utf-8")
    return JSON.parse(content)
  } catch (error) {
    return {}
  }
}

export async function getEnabledPlugins(): Promise<string[]> {
  if (
    enabledPluginsCache &&
    Date.now() - enabledPluginsCache.timestamp < ENABLED_PLUGINS_CACHE_TTL_MS
  ) {
    return enabledPluginsCache.plugins
  }

  const settings = await readClaudeSettings()
  const plugins = Array.isArray(settings.enabledPlugins)
    ? (settings.enabledPlugins as string[])
    : []

  enabledPluginsCache = { plugins, timestamp: Date.now() }
  return plugins
}

export async function getApprovedPluginMcpServers(): Promise<string[]> {
  if (approvedMcpCache && Date.now() - approvedMcpCache.timestamp < APPROVED_MCP_CACHE_TTL_MS) {
    return approvedMcpCache.servers
  }

  const settings = await readClaudeSettings()
  const servers = Array.isArray(settings.approvedPluginMcpServers)
    ? (settings.approvedPluginMcpServers as string[])
    : []

  approvedMcpCache = { servers, timestamp: Date.now() }
  return servers
}

export async function isPluginMcpApproved(
  pluginSource: string,
  serverName: string,
): Promise<boolean> {
  const approved = await getApprovedPluginMcpServers()
  const identifier = `${pluginSource}:${serverName}`
  return approved.includes(identifier)
}

async function writeClaudeSettings(settings: Record<string, unknown>): Promise<void> {
  await writeJsonRecoveryAtomic(CLAUDE_SETTINGS_PATH, settings)
}

async function updateClaudeSettings(
  updater: (settings: Record<string, unknown>) => void,
): Promise<void> {
  await settingsMutex.runExclusive(async () => {
    const settings = await readClaudeSettings()
    updater(settings)
    await writeClaudeSettings(settings)
  })
}

export const claudeSettingsRouter = router({
  getApprovedProjectMcpConfigs: publicProcedure.query(getApprovedProjectMcpConfigs),

  approveProjectMcpConfig: publicProcedure
    .input(z.object({ projectPath: z.string().min(1) }))
    .mutation(async ({ input }) => {
      const servers = await readProjectMcpJson(input.projectPath)
      if (Object.keys(servers).length === 0) throw new Error("Project .mcp.json is empty")
      const approvalId = getProjectMcpConfigApprovalId(input.projectPath, servers)
      await updateClaudeSettings((settings) => {
        const approved = Array.isArray(settings.approvedProjectMcpConfigs)
          ? (settings.approvedProjectMcpConfigs as string[])
          : []
        settings.approvedProjectMcpConfigs = [...new Set([...approved, approvalId])]
      })
      invalidateApprovedMcpCache()
      return { success: true, approvalId }
    }),

  getIncludeCoAuthoredBy: publicProcedure.query(async () => {
    const settings = await readClaudeSettings()
    return settings.includeCoAuthoredBy === true
  }),

  setIncludeCoAuthoredBy: publicProcedure
    .input(z.object({ enabled: z.boolean() }))
    .mutation(async ({ input }) => {
      const settings = await readClaudeSettings()

      if (input.enabled) {
        settings.includeCoAuthoredBy = true
      } else {
        settings.includeCoAuthoredBy = false
      }

      await writeClaudeSettings(settings)
      return { success: true }
    }),

  getEnabledPlugins: publicProcedure.query(async () => {
    return await getEnabledPlugins()
  }),

  setPluginEnabled: publicProcedure
    .input(
      z.object({
        pluginSource: z.string(),
        enabled: z.boolean(),
      }),
    )
    .mutation(async ({ input }) => {
      const settings = await readClaudeSettings()
      const enabledPlugins = Array.isArray(settings.enabledPlugins)
        ? (settings.enabledPlugins as string[])
        : []

      if (input.enabled && !enabledPlugins.includes(input.pluginSource)) {
        enabledPlugins.push(input.pluginSource)
      } else if (!input.enabled) {
        const index = enabledPlugins.indexOf(input.pluginSource)
        if (index > -1) enabledPlugins.splice(index, 1)
      }

      settings.enabledPlugins = enabledPlugins
      await writeClaudeSettings(settings)
      invalidateEnabledPluginsCache()
      return { success: true }
    }),

  getApprovedPluginMcpServers: publicProcedure.query(async () => {
    return await getApprovedPluginMcpServers()
  }),

  approvePluginMcpServer: publicProcedure
    .input(z.object({ identifier: z.string() }))
    .mutation(async ({ input }) => {
      const settings = await readClaudeSettings()
      const approved = Array.isArray(settings.approvedPluginMcpServers)
        ? (settings.approvedPluginMcpServers as string[])
        : []

      if (!approved.includes(input.identifier)) {
        approved.push(input.identifier)
      }

      settings.approvedPluginMcpServers = approved
      await writeClaudeSettings(settings)
      invalidateApprovedMcpCache()
      return { success: true }
    }),

  revokePluginMcpServer: publicProcedure
    .input(z.object({ identifier: z.string() }))
    .mutation(async ({ input }) => {
      const settings = await readClaudeSettings()
      const approved = Array.isArray(settings.approvedPluginMcpServers)
        ? (settings.approvedPluginMcpServers as string[])
        : []

      const index = approved.indexOf(input.identifier)
      if (index > -1) {
        approved.splice(index, 1)
      }

      settings.approvedPluginMcpServers = approved
      await writeClaudeSettings(settings)
      invalidateApprovedMcpCache()
      return { success: true }
    }),

  approveAllPluginMcpServers: publicProcedure
    .input(
      z.object({
        pluginSource: z.string(),
        serverNames: z.array(z.string()),
      }),
    )
    .mutation(async ({ input }) => {
      const settings = await readClaudeSettings()
      const approved = Array.isArray(settings.approvedPluginMcpServers)
        ? (settings.approvedPluginMcpServers as string[])
        : []

      for (const serverName of input.serverNames) {
        const identifier = `${input.pluginSource}:${serverName}`
        if (!approved.includes(identifier)) {
          approved.push(identifier)
        }
      }

      settings.approvedPluginMcpServers = approved
      await writeClaudeSettings(settings)
      invalidateApprovedMcpCache()
      return { success: true }
    }),

  revokeAllPluginMcpServers: publicProcedure
    .input(
      z.object({
        pluginSource: z.string(),
      }),
    )
    .mutation(async ({ input }) => {
      const settings = await readClaudeSettings()
      const approved = Array.isArray(settings.approvedPluginMcpServers)
        ? (settings.approvedPluginMcpServers as string[])
        : []

      const prefix = `${input.pluginSource}:`
      settings.approvedPluginMcpServers = approved.filter((id) => !id.startsWith(prefix))
      await writeClaudeSettings(settings)
      invalidateApprovedMcpCache()
      return { success: true }
    }),
})
