export interface TerminalDataEvent {
  type: "data"
  data: string
}

export interface TerminalExitEvent {
  type: "exit"
  exitCode: number
  signal?: number
}

export type TerminalEvent = TerminalDataEvent | TerminalExitEvent

export interface TerminalProps {
  paneId: string
  cwd: string
  workspaceId?: string
  scopeKey?: string
  tabId?: string
  initialCommands?: string[]
  initialCwd?: string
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
