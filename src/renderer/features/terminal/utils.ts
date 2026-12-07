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

/**
 * Escape file paths for shell usage.
 * Wraps paths containing spaces in quotes.
 *
 * @param paths - Array of file paths
 * @returns Space-separated string of escaped paths
 */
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
