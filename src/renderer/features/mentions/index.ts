export type {
  MentionProviderId,
  MentionTrigger,
  MentionCategory,
  MentionItem,
  MentionPrefix,
  MentionProvider,
  TypedMentionProvider,
  MentionProviderOptions,
  MentionSearchContext,
  MentionSearchResult,
  AggregatedSearchResult,
  MentionSearchOptions,
  RelevanceScore,
} from "./types"

export {
  createProviderId,
  MENTION_PREFIXES,
  getMentionPrefix,
  isMentionType,
  createMentionProvider,
  calculateRelevance,
  sortByRelevance,
} from "./types"

export {
  mentionRegistry,
  mentionProvidersAtom,
  syncedMentionProvidersAtom,
  useMentionProviders,
  useMentionProvidersByTrigger,
  useAvailableMentionProviders,
  useMentionCategories,
  useMentionProvider,
} from "./registry"

export {
  filesProvider,
  skillsProvider,
  agentsProvider,
  toolsProvider,
  builtInProviders,
  registerBuiltInProviders,
  registerProvider,
} from "./providers"

export type { FileData, SkillData, AgentData, ToolData, ToolsSearchContext } from "./providers"

export {
  MentionCache,
  GitAwareCache,
  mentionCache,
  gitAwareCache,
  MentionSearchEngine,
  mentionSearchEngine,
} from "./search"

export {
  useMentionSearch,
  type UseMentionSearchOptions,
  type UseMentionSearchResult,
} from "./hooks"
