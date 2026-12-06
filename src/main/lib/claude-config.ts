import { Mutex } from "async-mutex"
import { eq } from "drizzle-orm"
import { existsSync, readFileSync } from "fs"
import * as fs from "fs/promises"
import * as os from "os"
import * as path from "path"
import { getDatabase } from "./db"
import { chats, projects } from "./db/schema"
import { writeJsonRecoveryAtomic } from "./portability/io"

export const claudeConfigMutex = new Mutex()

export const CLAUDE_CONFIG_PATH = path.join(os.homedir(), ".claude.json")
export const CLAUDE_DIR_CONFIG_PATH = path.join(os.homedir(), ".claude", ".claude.json")
export const CLAUDE_DIR_MCP_PATH = path.join(os.homedir(), ".claude", "mcp.json")

export interface McpServerConfig {
  command?: string
  args?: string[]
  url?: string
  authType?: "oauth" | "bearer" | "none"
  _oauth?: {
    accessToken: string
    refreshToken?: string
    clientId?: string
    expiresAt?: number
  }
  [key: string]: unknown
}

export interface ProjectConfig {
  mcpServers?: Record<string, McpServerConfig>
  [key: string]: unknown
}

export interface ClaudeConfig {
  mcpServers?: Record<string, McpServerConfig>
  projects?: Record<string, ProjectConfig>
  [key: string]: unknown
}

export async function readClaudeConfig(): Promise<ClaudeConfig> {
  try {
    const content = await fs.readFile(CLAUDE_CONFIG_PATH, "utf-8")
    return JSON.parse(content)
  } catch {
    return {}
  }
}

export function readClaudeConfigSync(): ClaudeConfig {
  try {
    const content = readFileSync(CLAUDE_CONFIG_PATH, "utf-8")
    return JSON.parse(content)
  } catch {
    return {}
  }
}

export async function writeClaudeConfig(config: ClaudeConfig): Promise<void> {
  await writeJsonRecoveryAtomic(CLAUDE_CONFIG_PATH, config)
}

/**
 * Execute a read-modify-write operation on ~/.claude.json atomically.
 * This is the ONLY safe way to update the config when concurrent writes are possible.
 *
 * Uses a mutex to ensure that only one read-modify-write cycle happens at a time,
 * preventing race conditions where concurrent token refreshes could overwrite
 * each other's updates.
 *
 * @param updater Function that receives current config and returns updated config
 * @returns The updated config
 */
export async function updateClaudeConfigAtomic(
  updater: (config: ClaudeConfig) => ClaudeConfig | Promise<ClaudeConfig>,
): Promise<ClaudeConfig> {
  return claudeConfigMutex.runExclusive(async () => {
    const config = await readClaudeConfig()
    const updatedConfig = await updater(config)
    await writeClaudeConfig(updatedConfig)
    return updatedConfig
  })
}

export function claudeConfigExists(): boolean {
  return existsSync(CLAUDE_CONFIG_PATH)
}

export function getProjectMcpServers(
  config: ClaudeConfig,
  projectPath: string,
): Record<string, McpServerConfig> | undefined {
  const resolvedPath = resolveProjectPathFromWorktree(projectPath) || projectPath
  return config.projects?.[resolvedPath]?.mcpServers
}

export const GLOBAL_MCP_PATH = "__global__"

export function getMcpServerConfig(
  config: ClaudeConfig,
  projectPath: string | null,
  serverName: string,
): McpServerConfig | undefined {
  if (!projectPath || projectPath === GLOBAL_MCP_PATH) {
    return config.mcpServers?.[serverName]
  }
  const resolvedPath = resolveProjectPathFromWorktree(projectPath) || projectPath
  return config.projects?.[resolvedPath]?.mcpServers?.[serverName]
}

export function updateMcpServerConfig(
  config: ClaudeConfig,
  projectPath: string | null,
  serverName: string,
  update: Partial<McpServerConfig>,
): ClaudeConfig {
  if (!projectPath || projectPath === GLOBAL_MCP_PATH) {
    config.mcpServers = config.mcpServers || {}
    config.mcpServers[serverName] = {
      ...config.mcpServers[serverName],
      ...update,
    }
    return config
  }
  const resolvedPath = resolveProjectPathFromWorktree(projectPath) || projectPath
  config.projects = config.projects || {}
  config.projects[resolvedPath] = config.projects[resolvedPath] || {}
  config.projects[resolvedPath].mcpServers = config.projects[resolvedPath].mcpServers || {}
  config.projects[resolvedPath].mcpServers[serverName] = {
    ...config.projects[resolvedPath].mcpServers[serverName],
    ...update,
  }
  return config
}

export function removeMcpServerConfig(
  config: ClaudeConfig,
  projectPath: string | null,
  serverName: string,
): ClaudeConfig {
  if (!projectPath || projectPath === GLOBAL_MCP_PATH) {
    if (config.mcpServers?.[serverName]) {
      delete config.mcpServers[serverName]
    }
    return config
  }
  const resolvedPath = resolveProjectPathFromWorktree(projectPath) || projectPath
  if (config.projects?.[resolvedPath]?.mcpServers?.[serverName]) {
    delete config.projects[resolvedPath].mcpServers[serverName]
    if (Object.keys(config.projects[resolvedPath].mcpServers).length === 0) {
      delete config.projects[resolvedPath].mcpServers
    }
    if (Object.keys(config.projects[resolvedPath]).length === 0) {
      delete config.projects[resolvedPath]
    }
  }
  return config
}

/**
 * Resolve original project path from a worktree path.
 * Supports legacy (~/.flapstack/worktrees/{projectId}/{chatId}/) and
 * new format (~/.flapstack/worktrees/{projectName}/{worktreeFolder}/).
 *
 * @param pathToResolve - Either a worktree path or regular project path
 * @returns The original project path, or the input if not a worktree, or null if resolution fails
 */
export function resolveProjectPathFromWorktree(pathToResolve: string): string | null {
  const worktreeMarker = path.join(".flapstack", "worktrees")

  const normalizedPath = pathToResolve.replace(/\\/g, "/")
  const normalizedMarker = worktreeMarker.replace(/\\/g, "/")

  if (!normalizedPath.includes(normalizedMarker)) {
    return pathToResolve
  }

  try {
    const worktreeBase = path.join(os.homedir(), ".flapstack", "worktrees")
    const normalizedBase = worktreeBase.replace(/\\/g, "/")
    const relativePath = normalizedPath.replace(normalizedBase, "").replace(/^\//, "")

    const parts = relativePath.split("/")
    if (parts.length < 1 || !parts[0]) {
      return null
    }

    const db = getDatabase()

    const projectById = db
      .select({ path: projects.path })
      .from(projects)
      .where(eq(projects.id, parts[0]))
      .get()

    if (projectById) {
      return projectById.path
    }

    if (parts.length >= 2) {
      const expectedWorktreePath = path.join(worktreeBase, parts[0], parts[1])
      const chat = db
        .select({ projectId: chats.projectId })
        .from(chats)
        .where(eq(chats.worktreePath, expectedWorktreePath))
        .get()

      if (chat?.projectId) {
        const project = db
          .select({ path: projects.path })
          .from(projects)
          .where(eq(projects.id, chat.projectId))
          .get()

        if (project) {
          return project.path
        }
      }
    }

    return null
  } catch (error) {
    console.error("[worktree-utils] Failed to resolve project path:", error)
    return null
  }
}

function expandEnvVars(value: string): string {
  return value.replace(/\$\{([^}]+)\}/g, (_match, expr: string) => {
    const defaultSep = expr.indexOf(":-")
    if (defaultSep !== -1) {
      const varName = expr.slice(0, defaultSep)
      const defaultVal = expr.slice(defaultSep + 2)
      return process.env[varName] || defaultVal
    }
    return process.env[expr] || ""
  })
}

function expandMcpServerEnvVars(
  servers: Record<string, McpServerConfig>,
): Record<string, McpServerConfig> {
  const result: Record<string, McpServerConfig> = {}
  for (const [name, config] of Object.entries(servers)) {
    const expanded: McpServerConfig = { ...config }
    if (typeof expanded.command === "string") {
      expanded.command = expandEnvVars(expanded.command)
    }
    if (Array.isArray(expanded.args)) {
      expanded.args = expanded.args.map((a) => (typeof a === "string" ? expandEnvVars(a) : a))
    }
    if (typeof expanded.url === "string") {
      expanded.url = expandEnvVars(expanded.url)
    }
    if (expanded.env && typeof expanded.env === "object") {
      const envObj = expanded.env as Record<string, string>
      const expandedEnv: Record<string, string> = {}
      for (const [k, v] of Object.entries(envObj)) {
        expandedEnv[k] = typeof v === "string" ? expandEnvVars(v) : v
      }
      expanded.env = expandedEnv
    }
    if (expanded.headers && typeof expanded.headers === "object") {
      const headersObj = expanded.headers as Record<string, string>
      const expandedHeaders: Record<string, string> = {}
      for (const [k, v] of Object.entries(headersObj)) {
        expandedHeaders[k] = typeof v === "string" ? expandEnvVars(v) : v
      }
      expanded.headers = expandedHeaders
    }
    result[name] = expanded
  }
  return result
}

export async function readProjectMcpJson(
  projectPath: string,
): Promise<Record<string, McpServerConfig>> {
  try {
    const mcpJsonPath = path.join(projectPath, ".mcp.json")
    const content = await fs.readFile(mcpJsonPath, "utf-8")
    const parsed = JSON.parse(content)

    let servers: Record<string, McpServerConfig>
    if (parsed.mcpServers && typeof parsed.mcpServers === "object") {
      servers = parsed.mcpServers
    } else {
      servers = {}
      for (const [key, value] of Object.entries(parsed)) {
        if (value && typeof value === "object" && !Array.isArray(value) && key !== "mcpServers") {
          servers[key] = value as McpServerConfig
        }
      }
    }

    return expandMcpServerEnvVars(servers)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      console.error(`[claude-config] Failed to read .mcp.json from ${projectPath}:`, error)
    }
    return {}
  }
}

export async function readClaudeDirConfig(): Promise<ClaudeConfig> {
  try {
    const content = await fs.readFile(CLAUDE_DIR_CONFIG_PATH, "utf-8")
    return JSON.parse(content)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      console.error("[claude-config] Failed to read ~/.claude/.claude.json:", error)
    }
    return {}
  }
}

export async function readClaudeDirMcpJson(): Promise<Record<string, McpServerConfig>> {
  try {
    const content = await fs.readFile(CLAUDE_DIR_MCP_PATH, "utf-8")
    const parsed = JSON.parse(content)

    if (parsed.mcpServers && typeof parsed.mcpServers === "object") {
      return parsed.mcpServers
    }
    const servers: Record<string, McpServerConfig> = {}
    for (const [key, value] of Object.entries(parsed)) {
      if (value && typeof value === "object" && !Array.isArray(value) && key !== "mcpServers") {
        servers[key] = value as McpServerConfig
      }
    }
    return servers
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      console.error("[claude-config] Failed to read ~/.claude/mcp.json:", error)
    }
    return {}
  }
}

export async function getMergedGlobalMcpServers(
  claudeConfig?: ClaudeConfig,
  claudeDirConfig?: ClaudeConfig,
): Promise<Record<string, McpServerConfig>> {
  const config = claudeConfig ?? (await readClaudeConfig())
  const dirConfig = claudeDirConfig ?? (await readClaudeDirConfig())
  const claudeDirMcp = await readClaudeDirMcpJson()

  return {
    ...claudeDirMcp,
    ...(dirConfig.mcpServers || {}),
    ...(config.mcpServers || {}),
  }
}

export async function getMergedLocalProjectMcpServers(
  projectPath: string,
  claudeConfig?: ClaudeConfig,
  claudeDirConfig?: ClaudeConfig,
): Promise<Record<string, McpServerConfig>> {
  const config = claudeConfig ?? (await readClaudeConfig())
  const dirConfig = claudeDirConfig ?? (await readClaudeDirConfig())

  const resolvedPath = resolveProjectPathFromWorktree(projectPath) || projectPath

  const claudeDirProjectServers = dirConfig.projects?.[resolvedPath]?.mcpServers || {}
  const mainProjectServers = config.projects?.[resolvedPath]?.mcpServers || {}

  return {
    ...claudeDirProjectServers,
    ...mainProjectServers,
  }
}
