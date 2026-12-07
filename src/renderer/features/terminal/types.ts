export interface TerminalProps {
  paneId: string
  cwd: string
  workspaceId?: string
  scopeKey?: string
  tabId?: string
  initialCommands?: string[]
  initialCwd?: string
  requireLaunchIntent?: boolean
  existingOnly?: boolean
  viewPlacement?: "terminal" | "workbench"
}

export interface TerminalInstance {
  id: string
  paneId: string
  name: string
  createdAt: number
}
