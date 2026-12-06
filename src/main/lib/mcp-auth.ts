import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import { BrowserWindow } from "electron"
import { openExternalSafe } from "./open-external"
import {
  getMcpServerConfig,
  GLOBAL_MCP_PATH,
  readClaudeConfig,
  updateClaudeConfigAtomic,
  updateMcpServerConfig,
} from "./claude-config"
import { getClaudeShellEnvironment } from "./claude/env"
import {
  CraftOAuth,
  fetchOAuthMetadata,
  getMcpBaseUrl,
  type OAuthMetadata,
  type OAuthTokens,
} from "./oauth"
import { discoverPluginMcpServers } from "./plugins"
import { bringToFront } from "./window"
import { sanitizeMcpAmbientEnvironment } from "./mcp-environment"
import { hydrateMcpServerSecrets, protectMcpServerSecrets } from "./mcp-secrets"

export { sanitizeMcpAmbientEnvironment } from "./mcp-environment"

/**
 * Fetch tools from an MCP server using the official MCP SDK
 * @param serverUrl The MCP server URL
 * @param accessToken Optional access token (not needed for public MCPs)
 */
export interface McpToolInfo {
  name: string
  description?: string
}

export async function fetchMcpTools(
  serverUrl: string,
  headers?: Record<string, string>,
  signal?: AbortSignal,
): Promise<McpToolInfo[]> {
  let client: Client | null = null
  let transport: StreamableHTTPClientTransport | null = null

  try {
    client = new Client({
      name: "flapstack-desktop",
      version: "1.0.0",
    })

    const requestInit: RequestInit = {}
    if (headers && Object.keys(headers).length > 0) {
      requestInit.headers = { ...headers }
    }
    if (signal) requestInit.signal = signal

    transport = new StreamableHTTPClientTransport(new URL(serverUrl), {
      requestInit,
    })

    const abort = () => void transport?.close().catch(() => undefined)
    signal?.addEventListener("abort", abort, { once: true })
    await raceAbort(client.connect(transport), signal)

    const result = await raceAbort(client.listTools(), signal)
    const tools = result.tools || []

    console.log(`[MCP] Fetched ${tools.length} tools via SDK`)
    return tools.map((t) => ({ name: t.name, description: t.description }))
  } catch (error) {
    console.error("[MCP] Failed to fetch tools:", safeMcpErrorKind(error))
    return []
  } finally {
    try {
      if (transport) {
        await transport.close()
      }
    } catch {}
  }
}

export async function fetchMcpToolsStdio(
  config: {
    command: string
    args?: string[]
    env?: Record<string, string>
    cwd?: string
  },
  signal?: AbortSignal,
): Promise<McpToolInfo[]> {
  let transport: StdioClientTransport | null = null

  try {
    const client = new Client({
      name: "flapstack-desktop",
      version: "1.0.0",
    })

    const shellEnv = getClaudeShellEnvironment()

    const safeEnv = sanitizeMcpAmbientEnvironment(shellEnv)

    transport = new StdioClientTransport({
      command: config.command,
      args: config.args,
      env: { ...safeEnv, ...config.env },
      cwd: config.cwd,
    })

    const abort = () => void transport?.close().catch(() => undefined)
    signal?.addEventListener("abort", abort, { once: true })
    await raceAbort(client.connect(transport), signal)
    const result = await raceAbort(client.listTools(), signal)
    const tools = result.tools || []

    console.log(`[MCP] Fetched ${tools.length} tools via stdio`)
    return tools.map((t) => ({ name: t.name, description: t.description }))
  } catch (error) {
    console.error("[MCP] Failed to fetch tools via stdio:", safeMcpErrorKind(error))
    return []
  } finally {
    try {
      if (transport) {
        await transport.close()
      }
    } catch {}
  }
}

function safeMcpErrorKind(error: unknown): string {
  return error instanceof Error && error.name ? error.name : "UnknownError"
}

async function raceAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise
  if (signal.aborted) throw new Error("MCP request aborted")
  return Promise.race([
    promise,
    new Promise<never>((_, reject) =>
      signal.addEventListener("abort", () => reject(new Error("MCP request aborted")), {
        once: true,
      }),
    ),
  ])
}

import { AUTH_SERVER_PORT, IS_DEV } from "../constants"

const OAUTH_TIMEOUT_MS = 5 * 60 * 1000

function getMcpOAuthRedirectUri(): string {
  return IS_DEV
    ? `http://localhost:${AUTH_SERVER_PORT}/callback`
    : `http://127.0.0.1:${AUTH_SERVER_PORT}/callback`
}

interface PendingOAuth {
  serverName: string
  projectPath: string
  codeVerifier: string
  tokenEndpoint: string
  clientId: string
  clientSecret?: string
  redirectUri: string
  resolve: (result: { success: boolean; error?: string }) => void
  timeoutId: NodeJS.Timeout
}

const pendingOAuthFlows = new Map<string, PendingOAuth>()

export async function startMcpOAuth(
  serverName: string,
  projectPath: string,
): Promise<{ success: boolean; error?: string }> {
  const config = await readClaudeConfig()
  let serverConfig = getMcpServerConfig(config, projectPath, serverName)
  if (serverConfig) serverConfig = hydrateMcpServerSecrets(serverConfig)

  if (!serverConfig?.url) {
    const pluginMcpConfigs = await discoverPluginMcpServers()
    for (const pluginConfig of pluginMcpConfigs) {
      if (pluginConfig.mcpServers[serverName]) {
        serverConfig = pluginConfig.mcpServers[serverName]
        await updateClaudeConfigAtomic((cfg) => {
          return updateMcpServerConfig(cfg, GLOBAL_MCP_PATH, serverName, {
            url: serverConfig!.url,
            type: serverConfig!.url?.endsWith("/sse") ? "sse" : "http",
            authType: "oauth",
          })
        })
        break
      }
    }
  }

  if (!serverConfig?.url) {
    return { success: false, error: `MCP server "${serverName}" URL not configured` }
  }

  const redirectUri = getMcpOAuthRedirectUri()
  const oauth = new CraftOAuth(
    { mcpBaseUrl: getMcpBaseUrl(serverConfig.url), redirectUri },
    {
      onStatus: (msg) => console.log(`[MCP OAuth] ${msg}`),
      onError: (err) => console.error(`[MCP OAuth] ${err}`),
    },
  )

  let authFlowResult
  try {
    authFlowResult = await oauth.startAuthFlow()
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error)
    console.error(`[MCP OAuth] Failed to start auth flow: ${msg}`)
    return { success: false, error: msg }
  }

  const { authUrl, state, codeVerifier, tokenEndpoint, clientId, clientSecret } = authFlowResult
  if (pendingOAuthFlows.has(state)) {
    return { success: false, error: "Could not start MCP sign-in. Try again." }
  }

  return new Promise((resolve) => {
    const failPending = (error: string) => {
      if (pendingOAuthFlows.get(state) !== pending) return
      clearTimeout(pending.timeoutId)
      pendingOAuthFlows.delete(state)
      resolve({ success: false, error })
    }

    const pending: PendingOAuth = {
      serverName,
      projectPath,
      codeVerifier,
      tokenEndpoint,
      clientId,
      clientSecret,
      redirectUri,
      resolve,
      timeoutId: setTimeout(() => failPending("OAuth timeout"), OAUTH_TIMEOUT_MS),
    }
    pendingOAuthFlows.set(state, pending)

    const failBrowser = () => failPending("Could not open the MCP sign-in browser. Try again.")
    openExternalSafe(authUrl)
      .then((opened) => {
        if (!opened) failBrowser()
      })
      .catch(failBrowser)
  })
}

export async function handleMcpOAuthCallback(code: string, state: string): Promise<void> {
  const pending = pendingOAuthFlows.get(state)
  if (!pending) {
    console.warn("[MCP OAuth] No pending flow for supplied state.")
    return
  }

  clearTimeout(pending.timeoutId)
  pendingOAuthFlows.delete(state)

  try {
    const config = await readClaudeConfig()
    const serverUrl = getMcpServerConfig(config, pending.projectPath, pending.serverName)?.url

    if (!serverUrl) {
      throw new Error(`Server URL not found for ${pending.serverName}`)
    }

    const oauth = new CraftOAuth(
      { mcpBaseUrl: getMcpBaseUrl(serverUrl), redirectUri: pending.redirectUri },
      { onStatus: () => {}, onError: () => {} },
    )

    const tokens = await oauth.completeAuthFlow(
      code,
      pending.codeVerifier,
      pending.tokenEndpoint,
      pending.clientId,
      pending.clientSecret,
    )

    await saveTokensToClaudeJson(pending.serverName, pending.projectPath, tokens, pending.clientId)

    BrowserWindow.getAllWindows().forEach((win) => {
      win.webContents.send("mcp-auth-completed", {
        serverName: pending.serverName,
        projectPath: pending.projectPath,
        success: true,
      })
    })

    bringToFront()

    pending.resolve({ success: true })
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error)
    pending.resolve({ success: false, error: msg })
  }
}

function needsRefresh(expiresAt: number | undefined): boolean {
  if (!expiresAt) return false
  const fiveMinutes = 5 * 60 * 1000
  return Date.now() > expiresAt - fiveMinutes
}

export async function refreshMcpToken(
  serverName: string,
  projectPath: string,
): Promise<string | null> {
  try {
    const config = await readClaudeConfig()
    let serverConfig = getMcpServerConfig(config, projectPath, serverName)
    if (serverConfig) serverConfig = hydrateMcpServerSecrets(serverConfig)
    let resolvedProjectPath = projectPath

    if (!serverConfig?.url) {
      const storedGlobalConfig = getMcpServerConfig(config, GLOBAL_MCP_PATH, serverName)
      const globalConfig = storedGlobalConfig
        ? hydrateMcpServerSecrets(storedGlobalConfig)
        : undefined
      if (globalConfig?.url) {
        serverConfig = globalConfig
        resolvedProjectPath = GLOBAL_MCP_PATH
      }
    }

    if (!serverConfig?.url) {
      console.log(`[MCP Refresh] No URL for server ${serverName}`)
      return null
    }

    const oauth = serverConfig._oauth as
      | {
          accessToken?: string
          refreshToken?: string
          clientId?: string
          expiresAt?: number
        }
      | undefined

    if (!oauth?.refreshToken || !oauth?.clientId) {
      console.log(`[MCP Refresh] No refresh token or clientId for ${serverName}`)
      return null
    }

    const craftOAuth = new CraftOAuth(
      { mcpBaseUrl: getMcpBaseUrl(serverConfig.url) },
      { onStatus: () => {}, onError: () => {} },
    )

    const tokens = await craftOAuth.refreshAccessToken(oauth.refreshToken, oauth.clientId)

    await saveTokensToClaudeJson(serverName, resolvedProjectPath, tokens, oauth.clientId)

    console.log(`[MCP Refresh] Successfully refreshed token for ${serverName}`)
    return tokens.accessToken
  } catch (error) {
    console.error(
      `[MCP Refresh] Failed to refresh token for ${serverName}:`,
      safeMcpErrorKind(error),
    )
    return null
  }
}

export async function ensureMcpTokensFresh(
  mcpServers: Record<string, any>,
  projectPath: string,
): Promise<Record<string, any>> {
  const updatedServers = Object.fromEntries(
    Object.entries(mcpServers).map(([name, config]) => [name, hydrateMcpServerSecrets(config)]),
  )

  for (const [serverName, serverConfig] of Object.entries(updatedServers)) {
    const oauth = serverConfig._oauth as
      | {
          accessToken?: string
          refreshToken?: string
          clientId?: string
          expiresAt?: number
        }
      | undefined

    if (!oauth?.accessToken) continue

    if (needsRefresh(oauth.expiresAt)) {
      console.log(`[MCP] Token for ${serverName} expires soon, refreshing...`)
      const newToken = await refreshMcpToken(serverName, projectPath)

      if (newToken) {
        updatedServers[serverName] = {
          ...serverConfig,
          headers: {
            ...(serverConfig.headers || {}),
            Authorization: `Bearer ${newToken}`,
          },
          _oauth: {
            ...oauth,
            accessToken: newToken,
          },
        }
      }
    }
  }

  return updatedServers
}

async function saveTokensToClaudeJson(
  serverName: string,
  projectPath: string,
  tokens: OAuthTokens,
  clientId?: string,
): Promise<void> {
  await updateClaudeConfigAtomic((config) => {
    const existingConfig = hydrateMcpServerSecrets(
      getMcpServerConfig(config, projectPath, serverName) || {},
    )
    const serverUrl = existingConfig.url as string | undefined

    const serverType = serverUrl?.endsWith("/sse") ? "sse" : "http"

    const existingHeaders = (existingConfig.headers as Record<string, string>) || {}
    const headers = {
      ...existingHeaders,
      Authorization: `Bearer ${tokens.accessToken}`,
    }

    const updated = {
      type: serverType,
      headers,
      _oauth: {
        accessToken: tokens.accessToken,
        refreshToken: tokens.refreshToken,
        clientId,
        expiresAt: tokens.expiresAt,
      },
    }
    return updateMcpServerConfig(
      config,
      projectPath,
      serverName,
      protectMcpServerSecrets(projectPath, serverName, { ...existingConfig, ...updated }),
    )
  })
}

export function cancelAllPendingOAuth(): void {
  for (const [state, pending] of pendingOAuthFlows) {
    clearTimeout(pending.timeoutId)
    pending.resolve({ success: false, error: "Cancelled" })
  }
  pendingOAuthFlows.clear()
}

export async function fetchMcpOAuthMetadata(
  serverName: string,
  projectPath: string,
): Promise<OAuthMetadata | undefined> {
  try {
    const config = await readClaudeConfig()
    const serverConfig = getMcpServerConfig(config, projectPath, serverName)

    if (!serverConfig?.url) {
      return undefined
    }

    const baseUrl = getMcpBaseUrl(serverConfig.url)
    const metadata = await fetchOAuthMetadata(baseUrl)
    return metadata ?? undefined
  } catch {
    return undefined
  }
}

export async function getMcpAuthStatus(
  serverName: string,
  projectPath: string,
): Promise<{ hasTokens: boolean; isExpired?: boolean }> {
  try {
    const config = await readClaudeConfig()
    const stored = getMcpServerConfig(config, projectPath, serverName)
    const oauth = stored ? hydrateMcpServerSecrets(stored)._oauth : undefined

    if (!oauth?.accessToken) return { hasTokens: false }

    const isExpired = oauth.expiresAt ? Date.now() > oauth.expiresAt : false
    return { hasTokens: true, isExpired }
  } catch {
    return { hasTokens: false }
  }
}
