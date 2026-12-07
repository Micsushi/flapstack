type SlashCommandCategory = "builtin" | "repository"

interface SlashCommand {
  id: string
  name: string
  description: string
  category: SlashCommandCategory
  prompt?: string
  path?: string
  repository?: string
  argumentHint?: string
}

export interface SlashCommandOption extends SlashCommand {
  command: string
}

export type BuiltinCommandAction =
  | { type: "clear" }
  | { type: "plan" }
  | { type: "write" }
  | { type: "read" }
  | { type: "review" }
  | { type: "compact" }
  | { type: "caveman" }
  | { type: "pr-comments" }
  | { type: "release-notes" }
  | { type: "security-review" }
  | { type: "commit" }
  | { type: "worktree-setup" }
