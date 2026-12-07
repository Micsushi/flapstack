import type * as pty from "node-pty"
import type { TerminalReplay } from "./replay"

export interface TerminalSession {
  pty: pty.IPty
  paneId: string
  workspaceId: string
  scopeKey: string
  cwd: string
  cols: number
  rows: number
  lastActive: number
  serializedState?: string
  replay?: TerminalReplay
  isAlive: boolean
  shell: string
  startTime: number
  usedFallback: boolean
  performanceOwnershipToken?: string
}

interface TerminalDataEvent {
  type: "data"
  data: string
}

interface TerminalExitEvent {
  type: "exit"
  exitCode: number
  signal?: number
}

export type TerminalEvent = TerminalDataEvent | TerminalExitEvent

export interface SessionResult {
  unavailable?: true
  recoveredOutput?: { cols: number; rows: number }
  replayEnabled?: boolean
  isNew: boolean
  serializedState: string
}

export interface CreateSessionParams {
  attachOnly?: boolean
  restart?: boolean
  paneId: string
  tabId?: string
  workspaceId?: string
  scopeKey?: string
  workspaceName?: string
  workspacePath?: string
  rootPath?: string
  cwd?: string
  cols?: number
  rows?: number
  initialCommands?: string[]
}

export interface InternalCreateSessionParams extends CreateSessionParams {
  enableReplay?: boolean
  useFallbackShell?: boolean
  performanceOwnershipToken?: string
}

export interface DetectedPort {
  port: number
  pid: number
  processName: string
  paneId: string
  workspaceId: string
  detectedAt: number
  address: string
}
