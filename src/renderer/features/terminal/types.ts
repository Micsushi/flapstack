export interface TerminalProps {
  paneId: string
  cwd: string
  workspaceId?: string
  scopeKey?: string
  tabId?: string
  initialCommands?: string[]
  initialCwd?: string
  requireLaunchIntent?: boolean
}

export interface TerminalStreamEvent {
  type: "data" | "exit"
  data?: string
  exitCode?: number
  signal?: number
}

export interface TerminalInstance {
  id: string
  paneId: string
  name: string
  createdAt: number
}
