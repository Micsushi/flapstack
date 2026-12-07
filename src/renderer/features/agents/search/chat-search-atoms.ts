import { atom } from "jotai"

export interface SearchMatch {
  id: string
  messageId: string
  partIndex: number
  partType: string
  offset: number
  length: number
}

export interface HighlightRange {
  offset: number
  length: number
  isCurrent: boolean
  indexInPart: number
}

export const chatSearchOpenAtom = atom<boolean>(false)

export const chatSearchInputAtom = atom<string>("")

export const chatSearchQueryAtom = atom<string>("")

export const chatSearchMatchesAtom = atom<SearchMatch[]>([])

export const chatSearchCurrentIndexAtom = atom<number>(0)

export const chatSearchTargetMessageIdAtom = atom<string | null>(null)

export const chatSearchCurrentMatchAtom = atom((get) => {
  const matches = get(chatSearchMatchesAtom)
  const index = get(chatSearchCurrentIndexAtom)
  return matches[index] ?? null
})

export const chatSearchCountInfoAtom = atom((get) => {
  const matches = get(chatSearchMatchesAtom)
  const index = get(chatSearchCurrentIndexAtom)
  return {
    current: matches.length > 0 ? index + 1 : 0,
    total: matches.length,
  }
})

const highlightRangesCache = new Map<string, HighlightRange[]>()

export const goToNextMatchAtom = atom(null, (get, set) => {
  const matches = get(chatSearchMatchesAtom)
  const currentIndex = get(chatSearchCurrentIndexAtom)
  if (matches.length === 0) return
  const newIndex = (currentIndex + 1) % matches.length
  set(chatSearchCurrentIndexAtom, newIndex)
})

export const goToPrevMatchAtom = atom(null, (get, set) => {
  const matches = get(chatSearchMatchesAtom)
  const currentIndex = get(chatSearchCurrentIndexAtom)
  if (matches.length === 0) return
  const newIndex = currentIndex === 0 ? matches.length - 1 : currentIndex - 1
  set(chatSearchCurrentIndexAtom, newIndex)
})

export const closeSearchAtom = atom(null, (_get, set) => {
  set(chatSearchOpenAtom, false)
  set(chatSearchInputAtom, "")
  set(chatSearchQueryAtom, "")
  set(chatSearchMatchesAtom, [])
  set(chatSearchCurrentIndexAtom, 0)
  set(chatSearchTargetMessageIdAtom, null)
  highlightRangesCache.clear()
})

const openSearchAtom = atom(null, (_get, set) => {
  set(chatSearchOpenAtom, true)
})

export const focusScopedSearchResultAtom = atom(
  null,
  (_get, set, input: { query: string; messageId?: string | null }) => {
    set(chatSearchOpenAtom, true)
    set(chatSearchInputAtom, input.query)
    set(chatSearchQueryAtom, input.query)
    set(chatSearchTargetMessageIdAtom, input.messageId ?? null)
  },
)

export const toggleSearchAtom = atom(null, (get, set) => {
  const isOpen = get(chatSearchOpenAtom)
  if (isOpen) {
    window.dispatchEvent(new CustomEvent("chat-search-select-all"))
  } else {
    set(openSearchAtom)
  }
})
