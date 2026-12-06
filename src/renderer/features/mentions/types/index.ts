export type { MentionProviderId, MentionTrigger, MentionCategory, MentionItem } from "./core"
export { createProviderId, MENTION_PREFIXES, getMentionPrefix, isMentionType } from "./core"
export type { MentionPrefix } from "./core"

export type { MentionProvider, TypedMentionProvider, MentionProviderOptions } from "./provider"
export { createMentionProvider } from "./provider"

export type {
  MentionSearchContext,
  MentionSearchResult,
  AggregatedSearchResult,
  MentionSearchOptions,
  RelevanceScore,
} from "./search"
export { calculateRelevance, sortByRelevance } from "./search"
