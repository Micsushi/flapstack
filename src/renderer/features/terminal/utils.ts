export function getTerminalScopeKey(chat: {
  branch: string | null
  worktreePath: string | null
  id: string
}): string {
  return `ws:${chat.id}`
}

export function isSharedTerminalScope(scopeKey: string): boolean {
  return scopeKey.startsWith("path:")
}

export function shellEscapePaths(paths: string[]): string {
  return paths
    .map((p) => {
      if (!p || /[\s'"\\$`!]/.test(p)) {
        return `"${p.replace(/"/g, '\\"')}"`
      }
      return p
    })
    .join(" ")
}
