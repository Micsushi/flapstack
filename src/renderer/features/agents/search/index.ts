export {
  chatSearchOpenAtom,
  chatSearchInputAtom,
  chatSearchQueryAtom,
  chatSearchMatchesAtom,
  chatSearchCurrentIndexAtom,
  chatSearchCurrentMatchAtom,
  chatSearchCountInfoAtom,
  highlightRangesAtomFamily,
  goToNextMatchAtom,
  goToPrevMatchAtom,
  closeSearchAtom,
  openSearchAtom,
  toggleSearchAtom,
  type SearchMatch,
  type HighlightRange,
} from "./chat-search-atoms"

export { ChatSearchBar } from "./chat-search-bar"

export {
  SearchHighlightProvider,
  useSearchHighlightContext,
  useSearchHighlight,
  useIsSearchActive,
  useSearchQuery,
} from "./search-highlight-context"
