import type { RunPermissionMode } from "./harness-types"

export const CHAT_ROLES = ["write", "planner", "reviewer", "coordinator"] as const
// Legacy planning and review modes keep their original permission ceiling.
export const CHAT_MODES = [...CHAT_ROLES, "plan", "review"] as const

export type ChatMode = (typeof CHAT_MODES)[number]
export type ProviderChatMode = "agent" | "plan"

export const CHAT_MODE_META: Record<
  ChatMode,
  { label: string; description: string; readOnly: boolean }
> = {
  write: {
    label: "Default",
    description: "Answer questions and implement requested changes",
    readOnly: false,
  },
  planner: {
    label: "Planner",
    description: "Develop plans and explain tradeoffs",
    readOnly: false,
  },
  reviewer: {
    label: "Reviewer",
    description: "Find bugs, regressions, and risks",
    readOnly: false,
  },
  coordinator: {
    label: "Coordinator",
    description: "Organize work across chats and agents",
    readOnly: false,
  },
  plan: {
    label: "Legacy Plan",
    description: "Create a plan before making changes",
    readOnly: true,
  },
  review: {
    label: "Legacy Review",
    description: "Review the requested work and report findings",
    readOnly: true,
  },
}

export function normalizeChatMode(value: unknown): ChatMode {
  if (value === "agent") return "write"
  if (value === "read") return "review"
  return CHAT_MODES.includes(value as ChatMode) ? (value as ChatMode) : "write"
}

export function isReadOnlyChatMode(mode: ChatMode): boolean {
  return CHAT_MODE_META[mode].readOnly
}

export function resolveChatModePermission(
  mode: ChatMode,
  requestedPermission: RunPermissionMode,
): RunPermissionMode {
  return isReadOnlyChatMode(mode) ? "read-only" : requestedPermission
}

export function toProviderChatMode(mode: ChatMode): ProviderChatMode {
  return mode === "plan" ? "plan" : "agent"
}

export function applyChatModeInstruction(prompt: string, mode: ChatMode): string {
  const instruction = CHAT_MODE_INSTRUCTIONS[mode]
  return instruction
    ? `<flapstack-mode>
${instruction}
</flapstack-mode>

${prompt}`
    : prompt
}

const CHAT_MODE_INSTRUCTIONS: Partial<Record<ChatMode, string>> = {
  planner:
    "Planner role: inspect the relevant context, work through tradeoffs, and propose a concrete plan. Implement changes when the user explicitly requests them and the chat's Permissions allow them.",
  reviewer:
    "Reviewer role: find concrete bugs, regressions, risks, and missing tests. Lead with findings ordered by severity. Make fixes when the user explicitly requests them and the chat's Permissions allow them.",
  coordinator:
    "Coordinator role: organize the requested work into clear scopes, create chats, and delegate independent tasks through available tools when authorized. Track dependencies and reconcile results. Follow the chat's Permissions.",
  plan: "Plan mode: inspect the relevant context and produce a plan. Do not implement the plan or modify files.",
  review:
    "Review mode: review the work requested by the user. Do not modify files or external state. Lead with concrete bugs, regressions, risks, and missing tests ordered by severity. Then list necessary questions and a short summary. If there are no findings, say so explicitly.",
}
