type McpApprovalRisk = 1 | 2 | 3
type McpApprovalState = "pending" | "approved" | "denied" | "timed-out" | "cancelled"

export type McpPendingApprovalView = {
  id: string
  chatId: string
  chatName: string
  callerLabel: string
  toolName: string
  risk: McpApprovalRisk
  targetLabel: string
  inputSummary: string
  contextHash?: string
  requestedAt: string
  expiresAt: string
  state: McpApprovalState
  sessionGrantOptions: readonly string[]
}

export function approvalPresentation(
  approval: McpPendingApprovalView,
  activeChatId: string | null,
): "dialog" | "badge" | "hidden" {
  if (approval.state !== "pending") return "hidden"
  return approval.chatId === activeChatId ? "dialog" : "badge"
}

export function canOfferSessionGrant(approval: McpPendingApprovalView): boolean {
  return (
    approval.state === "pending" && approval.risk < 3 && approval.sessionGrantOptions.length > 0
  )
}
