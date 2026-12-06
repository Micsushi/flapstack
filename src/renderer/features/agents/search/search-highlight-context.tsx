import { useAtomValue } from "jotai"
import * as React from "react"
import { createContext, useContext, useMemo, useCallback } from "react"

import {
  chatSearchOpenAtom,
  chatSearchQueryAtom,
  chatSearchMatchesAtom,
  chatSearchCurrentMatchAtom,
  type SearchMatch,
  type HighlightRange,
} from "./chat-search-atoms"

interface SearchHighlightContextValue {
  query: string
  isSearchActive: boolean
  getHighlightRanges: (messageId: string, partIndex: number, partType: string) => HighlightRange[]
}

const SearchHighlightContext = createContext<SearchHighlightContextValue | null>(null)

interface SearchHighlightProviderProps {
  children: React.ReactNode
}

const EMPTY_HIGHLIGHT_RANGES: HighlightRange[] = []
const emptyGetHighlightRanges = () => EMPTY_HIGHLIGHT_RANGES
const CLOSED_SEARCH_VALUE: SearchHighlightContextValue = {
  query: "",
  isSearchActive: false,
  getHighlightRanges: emptyGetHighlightRanges,
}

export function SearchHighlightProvider({ children }: SearchHighlightProviderProps) {
  const isOpen = useAtomValue(chatSearchOpenAtom)

  if (!isOpen) {
    return (
      <SearchHighlightContext.Provider value={CLOSED_SEARCH_VALUE}>
        {children}
      </SearchHighlightContext.Provider>
    )
  }

  return <SearchHighlightProviderActive>{children}</SearchHighlightProviderActive>
}

function SearchHighlightProviderActive({ children }: SearchHighlightProviderProps) {
  const query = useAtomValue(chatSearchQueryAtom)
  const matches = useAtomValue(chatSearchMatchesAtom)
  const currentMatch = useAtomValue(chatSearchCurrentMatchAtom)

  const matchesByKey = useMemo(() => {
    const map = new Map<string, SearchMatch[]>()
    for (const match of matches) {
      const key = `${match.messageId}:${match.partIndex}:${match.partType}`
      const existing = map.get(key) || []
      existing.push(match)
      map.set(key, existing)
    }
    return map
  }, [matches])

  const getHighlightRanges = useCallback(
    (messageId: string, partIndex: number, partType: string): HighlightRange[] => {
      const key = `${messageId}:${partIndex}:${partType}`
      const relevantMatches = matchesByKey.get(key)

      if (!relevantMatches || relevantMatches.length === 0) {
        return EMPTY_HIGHLIGHT_RANGES
      }

      return relevantMatches.map((m, idx) => ({
        offset: m.offset,
        length: m.length,
        isCurrent: currentMatch?.id === m.id,
        indexInPart: idx,
      }))
    },
    [matchesByKey, currentMatch],
  )

  const value = useMemo(
    () => ({
      query,
      isSearchActive: query.trim().length > 0,
      getHighlightRanges,
    }),
    [query, getHighlightRanges],
  )

  return <SearchHighlightContext.Provider value={value}>{children}</SearchHighlightContext.Provider>
}

export function useSearchHighlightContext() {
  return useContext(SearchHighlightContext)
}

export function useSearchHighlight(
  messageId: string,
  partIndex: number,
  partType: string,
): HighlightRange[] {
  const context = useContext(SearchHighlightContext)

  if (!context || !context.isSearchActive) {
    return []
  }

  return context.getHighlightRanges(messageId, partIndex, partType)
}

export function useIsSearchActive(): boolean {
  const context = useContext(SearchHighlightContext)
  return context?.isSearchActive ?? false
}

export function useSearchQuery(): string {
  const context = useContext(SearchHighlightContext)
  return context?.query ?? ""
}
