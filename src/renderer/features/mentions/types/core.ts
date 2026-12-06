import type { ComponentType } from "react"

export type MentionProviderId = string & { readonly __brand: "MentionProviderId" }

export function createProviderId(id: string): MentionProviderId {
  return id as MentionProviderId
}

export interface MentionTrigger {
  char: string

  pattern?: RegExp

  position: "start-of-line" | "standalone" | "any"

  allowSpaces: boolean

  maxLength?: number
}

export interface MentionCategory {
  id: string

  label: string

  icon?: ComponentType<{ className?: string }>

  priority: number
}

export interface MentionItem<TData = unknown> {
  id: string

  label: string

  description?: string

  icon?: string | ComponentType<{ className?: string }>

  data: TData

  keywords?: string[]

  priority?: number

  hasChildren?: boolean

  parentId?: string

  disabled?: { reason: string } | false

  metadata?: {
    diffStats?: { additions: number; deletions: number }

    truncatedPath?: string

    type?: "file" | "folder" | "skill" | "agent" | "tool" | "category" | "symbol"

    repository?: string
  }
}

export const MENTION_PREFIXES = {
  FILE: "file:",
  FOLDER: "folder:",
  SKILL: "skill:",
  AGENT: "agent:",
  TOOL: "tool:",
  QUOTE: "quote:",
  DIFF: "diff:",
  PASTED: "pasted:",
  SYMBOL: "symbol:",
  GITHUB_ISSUE: "github:issue:",
  GITHUB_PR: "github:pr:",
} as const

export type MentionPrefix = (typeof MENTION_PREFIXES)[keyof typeof MENTION_PREFIXES]

export function getMentionPrefix(id: string): MentionPrefix | null {
  for (const prefix of Object.values(MENTION_PREFIXES)) {
    if (id.startsWith(prefix)) {
      return prefix
    }
  }
  return null
}

export function isMentionType(id: string, type: keyof typeof MENTION_PREFIXES): boolean {
  return id.startsWith(MENTION_PREFIXES[type])
}
