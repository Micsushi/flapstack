import type {
  HarnessPermissionApplication,
  HarnessPermissionLimitation,
} from "../../../../shared/harness-types"
import type { CustomPermissionToggles, PermissionMode } from "../../permissions"
import { resolveProviderMcpPermission } from "../../mcp-control/provider-permissions"
import { FLAPSTACK_MCP_SERVER_NAME } from "../../mcp-control/registration"
import type { SidecarApprovalDecision } from "./contract"

export type OpencodePermissionRule = "allow" | "ask" | "deny"

export type OpencodePermissionConfig = {
  edit: OpencodePermissionRule
  bash: OpencodePermissionRule
  webfetch: OpencodePermissionRule
}

export type OpencodeSessionPermission = {
  permission: string
  pattern: "*"
  action: OpencodePermissionRule
}

export function buildOpencodePermissionConfig(
  mode: PermissionMode,
  customPermissions?: CustomPermissionToggles | null,
): OpencodePermissionConfig {
  switch (mode) {
    case "read-only":
      return { edit: "deny", bash: "deny", webfetch: "deny" }
    case "ask-before-edits":
      return { edit: "ask", bash: "ask", webfetch: "ask" }
    case "auto-edit-project-only":
      return { edit: "allow", bash: "ask", webfetch: "ask" }
    case "full-access":
      return { edit: "allow", bash: "allow", webfetch: "allow" }
    case "custom":
      if (customPermissions) {
        return {
          edit: customPermissions.projectWrite ? "allow" : "deny",
          bash: customPermissions.shell && customPermissions.git ? "allow" : "deny",
          webfetch: customPermissions.network ? "allow" : "deny",
        }
      }
      return { edit: "deny", bash: "deny", webfetch: "deny" }
    default:
      return { edit: "ask", bash: "ask", webfetch: "ask" }
  }
}

export function buildOpencodeSessionPermissions(
  mode: PermissionMode,
  customPermissions?: CustomPermissionToggles | null,
): OpencodeSessionPermission[] {
  const rules = buildOpencodePermissionConfig(mode, customPermissions)
  const externalDirectory: OpencodePermissionRule =
    mode === "read-only" ? "deny" : mode === "full-access" ? "allow" : "ask"
  const catchAll: OpencodePermissionRule =
    mode === "read-only" || mode === "custom" ? "deny" : mode === "full-access" ? "allow" : "ask"
  return [
    { permission: "*", pattern: "*", action: catchAll },
    { permission: "read", pattern: "*", action: "allow" },
    { permission: "glob", pattern: "*", action: "allow" },
    { permission: "grep", pattern: "*", action: "allow" },
    { permission: "list", pattern: "*", action: "allow" },
    { permission: "lsp", pattern: "*", action: "allow" },
    { permission: "question", pattern: "*", action: "allow" },
    { permission: "edit", pattern: "*", action: rules.edit },
    { permission: "write", pattern: "*", action: rules.edit },
    { permission: "apply_patch", pattern: "*", action: rules.edit },
    { permission: "bash", pattern: "*", action: rules.bash },
    { permission: "webfetch", pattern: "*", action: rules.webfetch },
    { permission: "websearch", pattern: "*", action: rules.webfetch },
    {
      permission: "external_directory",
      pattern: "*",
      action:
        mode === "custom" ? (customPermissions?.projectWrite ? "ask" : "deny") : externalDirectory,
    },
    {
      permission: "task",
      pattern: "*",
      action:
        mode === "custom" ? (customPermissions?.subagents ? "allow" : "deny") : externalDirectory,
    },
  ]
}

export function classifyPermission(
  permission: string,
): "read" | "edit" | "bash" | "webfetch" | "other" {
  const p = permission.toLowerCase()
  if (p.includes("edit") || p.includes("write") || p.includes("patch")) return "edit"
  if (p.includes("bash") || p.includes("shell") || p.includes("run")) return "bash"
  if (p.includes("webfetch") || p.includes("websearch") || p.includes("network")) return "webfetch"
  if (
    p.includes("read") ||
    p.includes("glob") ||
    p.includes("grep") ||
    p.includes("list") ||
    p.includes("lsp")
  )
    return "read"
  return "other"
}

export function decideAutoApproval(
  mode: PermissionMode,
  permission: string,
  patterns: readonly string[] = [],
  correlationId = permission,
  customPermissions?: CustomPermissionToggles | null,
  productMcpRegistered = false,
): SidecarApprovalDecision | null {
  const productPrefix = `${FLAPSTACK_MCP_SERVER_NAME}_`
  if (productMcpRegistered && permission.startsWith(productPrefix)) {
    const toolName = permission.slice(productPrefix.length)
    if (!toolName) {
      return { reply: "reject", message: "Product MCP permission omitted its tool identity." }
    }
    const productDecision = resolveProviderMcpPermission({
      permissionMode: mode,
      correlationId,
      serverName: FLAPSTACK_MCP_SERVER_NAME,
      toolName,
      trustedProductServerName: FLAPSTACK_MCP_SERVER_NAME,
      customPermissions,
    })
    if (productDecision?.decision === "deny") {
      return { reply: "reject", message: productDecision.reason }
    }
    if (productDecision?.decision === "allow") return { reply: "once" }
    if (productDecision?.decision === "provider-approval") return null
  }

  for (const providerToolName of [permission, ...patterns]) {
    const mcpDecision = resolveProviderMcpPermission({
      permissionMode: mode,
      correlationId,
      providerToolName,
      customPermissions,
    })
    if (mcpDecision?.decision === "deny") {
      return { reply: "reject", message: mcpDecision.reason }
    }
    if (mcpDecision?.decision === "allow") return { reply: "once" }
    if (mcpDecision?.decision === "provider-approval") return null
  }

  const bucket = classifyPermission(permission)
  if (bucket === "read") return { reply: "once" }
  const key: keyof OpencodePermissionConfig = bucket === "other" ? "bash" : bucket
  const rule = buildOpencodePermissionConfig(mode, customPermissions)[key]
  if (rule === "allow") return { reply: "once" }
  if (rule === "deny") {
    return { reply: "reject", message: `Blocked by Flapstack "${mode}" permission mode.` }
  }
  return null
}

function limitation(
  control: HarnessPermissionLimitation["control"],
  requested: string,
  reason: string,
): HarnessPermissionLimitation {
  return { control, requested, reason }
}

function getLimitations(mode: PermissionMode): HarnessPermissionLimitation[] {
  switch (mode) {
    case "read-only":
      return []
    case "auto-edit-project-only":
      return [
        limitation(
          "filesystem-write-scope",
          "writes limited to the selected project/worktree",
          "Provider edits are allowed but not filesystem-sandboxed to the project directory by Flapstack.",
        ),
      ]
    case "custom":
      return [
        limitation(
          "filesystem-write-scope",
          "versioned custom capabilities",
          "OpenCode maps edit, shell/git, network, subagent, external-directory, and MCP buckets conservatively; browser, secrets, and independent shell-versus-git parity are not claimed.",
        ),
      ]
    default:
      return []
  }
}

export function buildOpencodePermissionApplication(params: {
  permissionMode: PermissionMode
  cwd?: string | null
  customPermissions?: CustomPermissionToggles | null
}): HarnessPermissionApplication {
  const cwd = params.cwd?.trim() || null
  const rules = buildOpencodePermissionConfig(params.permissionMode, params.customPermissions)
  const catchAll =
    params.permissionMode === "read-only" || params.permissionMode === "custom"
      ? "deny"
      : params.permissionMode === "full-access"
        ? "allow"
        : "ask"
  const limitations = getLimitations(params.permissionMode)
  const enforced = [
    {
      control: "process-cwd" as const,
      applied: Boolean(cwd),
      ...(cwd ? { value: cwd } : {}),
      reason: cwd
        ? "The provider runtime operates in this directory."
        : "No cwd was provided for this launch.",
    },
    {
      control: "filesystem-write-scope" as const,
      applied: rules.edit !== "allow" || params.permissionMode === "auto-edit-project-only",
      value: `unknown=${catchAll}, edit=${rules.edit}, bash=${rules.bash}, webfetch=${rules.webfetch}`,
      reason: "Flapstack sends these provider per-tool permission rules with the session request.",
    },
  ]

  return {
    requested: params.permissionMode,
    applied: limitations.length === 0,
    degraded: limitations.length > 0,
    enforced,
    limitations,
    warnings: Array.from(
      new Set([
        `Provider permission rules: unknown=${catchAll}, edit=${rules.edit}, bash=${rules.bash}, webfetch=${rules.webfetch}.`,
        ...limitations.map((l) => l.reason),
      ]),
    ),
    reason:
      limitations.length > 0
        ? "Flapstack maps the permission mode into provider session rules and bridges approvals, but some controls (MCP side effects, filesystem sandboxing) are delegated to the provider runtime."
        : "Flapstack maps the permission mode into provider session rules and bridges approvals for this run.",
  }
}
