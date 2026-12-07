export const AGENT_HARNESSES = [
  "codex",
  "antigravity",
  "claude-code",
  "cursor-agent",
  "openrouter",
  "nanogpt",
  "local",
] as const

export type AgentHarness = (typeof AGENT_HARNESSES)[number]

export function isAgentHarness(value: string): value is AgentHarness {
  return (AGENT_HARNESSES as readonly string[]).includes(value)
}

export const OPENCODE_HARNESSES = ["openrouter", "nanogpt"] as const
export type OpencodeHarness = (typeof OPENCODE_HARNESSES)[number]

type FutureHarnessProvider = "custom"
export type HarnessProvider = AgentHarness | FutureHarnessProvider
export type HarnessChipKind = HarnessProvider | "unknown"

export type RunPermissionMode =
  "read-only" | "ask-before-edits" | "auto-edit-project-only" | "full-access" | "custom"

type HarnessPermissionControl =
  | "process-cwd"
  | "acp-session-cwd"
  | "codex-sandbox"
  | "codex-approval-policy"
  | "cursor-mode"
  | "cursor-sandbox"
  | "cursor-approval"
  | "filesystem-write-scope"
  | "shell"
  | "network"
  | "git"
  | "browser"
  | "mcp"
  | "secrets"
  | "subagents"
  | "third-party-mcp"
  | "product-mcp"

type HarnessPermissionEnforcement = {
  control: HarnessPermissionControl
  applied: boolean
  value?: string
  reason?: string
}

export type HarnessPermissionLimitation = {
  control: HarnessPermissionControl
  requested: string
  reason: string
}

export type HarnessPermissionApplication = {
  requested: RunPermissionMode
  applied: boolean
  degraded: boolean
  enforced: HarnessPermissionEnforcement[]
  limitations: HarnessPermissionLimitation[]
  warnings: string[]
  reason: string
}

export const CODEX_PERMISSION_TIMEOUT_MS = 60_000
