import type {
  HarnessPermissionApplication,
  OpencodeHarness,
} from "../../../../shared/harness-types"
import type { PermissionMode } from "../../permissions"
import type { CustomPermissionToggles } from "../../permissions"
import type { McpStdioRegistration } from "../../mcp-control/registration"

export type OpencodeProviderId = OpencodeHarness

export type OpencodeModelSpec = {
  providerId: string
  modelId: string
}

export type SidecarAttachment = {
  mime: string
  url: string
  filename?: string
}

export type SidecarLaunchInput = {
  provider: OpencodeProviderId
  model: string
  prompt: string
  attachments?: SidecarAttachment[]
  cwd: string
  permissionMode: PermissionMode
  customPermissions?: CustomPermissionToggles | null
  reasoningEnabled: boolean
  reasoningEffort: "minimal" | "low" | "medium" | "high" | "xhigh"
  reasoningSupported: boolean | null
  resumeSessionId?: string
  env?: Record<string, string>
  signal?: AbortSignal
  productMcp?: McpStdioRegistration
}

export type SidecarLimitationCode =
  | "opencode-missing"
  | "node-or-npx-missing"
  | "provider-key-missing"
  | "provider-auth-failed"
  | "model-missing"
  | "config-write-failed"
  | "server-startup-timeout"
  | "permission-bridge-unavailable"

export type SidecarLimitation = {
  code: SidecarLimitationCode
  message: string
  remedy: string
}

export type SidecarPhase =
  | "resolving-binary"
  | "writing-config"
  | "starting-server"
  | "awaiting-health"
  | "creating-session"
  | "streaming"
  | "cancelling"
  | "done"
  | "failed"

export type NormalizedSidecarEvent =
  | { kind: "session-start"; sessionId: string }
  | { kind: "phase"; phase: SidecarPhase }
  | { kind: "text-delta"; partId: string; delta: string }
  | { kind: "reasoning-delta"; partId: string; delta: string }
  | { kind: "reasoning-summary"; partId: string; text: string }
  | { kind: "reasoning-metadata"; partId: string; metadata: unknown }
  | { kind: "tool-input-start"; toolCallId: string; toolName: string }
  | { kind: "tool-input-delta"; toolCallId: string; delta: string }
  | { kind: "tool-input-available"; toolCallId: string; toolName: string; input: unknown }
  | { kind: "tool-output"; toolCallId: string; output: unknown }
  | { kind: "tool-error"; toolCallId: string; errorText: string }
  | {
      kind: "permission-asked"
      requestId: string
      toolCallId: string
      permission: string
      patterns: string[]
      command?: string
    }
  | {
      kind: "permission-decision"
      requestId: string
      toolCallId: string
      permission: string
      patterns: string[]
      reply: SidecarApprovalDecision["reply"]
      message?: string
      source: "policy" | "user" | "fallback"
      replyStatus: "applied" | "no-longer-pending"
    }
  | { kind: "permission-application"; application: HarnessPermissionApplication }
  | { kind: "usage"; usage: SidecarUsage }
  | { kind: "error"; errorText: string; auth?: boolean }
  | { kind: "idle" }
  | { kind: "done" }

export type SidecarCostQuality = "provider-reported" | "estimated" | "unknown"

export type SidecarUsage = {
  inputTokens?: number
  outputTokens?: number
  reasoningTokens?: number
  totalTokens?: number
  costUsd?: number
  costQuality: SidecarCostQuality
  generationId?: string
  observationId?: string
}

export type SidecarRunResult = {
  status: "succeeded" | "failed" | "cancelled"
  sessionId?: string
  usage?: SidecarUsage
  limitations: SidecarLimitation[]
  serverVersion?: string
  error?: string
}

export type SidecarApprovalDecision =
  { reply: "once" } | { reply: "always" } | { reply: "reject"; message: string }

export type SidecarApprovalCallback = (request: {
  requestId: string
  toolCallId: string
  permission: string
  patterns: string[]
  command?: string
}) => Promise<SidecarApprovalDecision>

export type SidecarPermissionResolution = {
  decision: SidecarApprovalDecision
  source: "policy" | "user" | "fallback"
  replyStatus: "applied" | "no-longer-pending"
}

export function limitation(
  code: SidecarLimitationCode,
  message: string,
  remedy: string,
): SidecarLimitation {
  return { code, message, remedy }
}
