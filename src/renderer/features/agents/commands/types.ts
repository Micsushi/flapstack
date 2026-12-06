export type SlashCommandCategory = "builtin" | "repository"

export interface SlashCommand {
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

export interface SlashTriggerPayload {
  searchText: string
  rect: DOMRect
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

export type SlashCommandSelection =
  | { category: "builtin"; action: BuiltinCommandAction }
  | { category: "repository"; prompt: string; name: string }
