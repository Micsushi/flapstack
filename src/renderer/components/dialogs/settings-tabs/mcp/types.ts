interface McpToolInfo {
  name: string
  description?: string
}

export interface McpServer {
  managedConfig?: boolean
  name: string
  status: string
  tools: (McpToolInfo | string)[]
  needsAuth: boolean
  config: Record<string, unknown>
  serverInfo?: { name: string; version: string }
  error?: string
}

export type ScopeType = "global" | "project"
