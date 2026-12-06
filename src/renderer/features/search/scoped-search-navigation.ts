export type ScopedSearchNavigationResult = {
  chatId?: string | null
}

export function isNavigableScopedSearchResult(result: ScopedSearchNavigationResult): boolean {
  return Boolean(result.chatId)
}
