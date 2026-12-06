import { trpcClient } from "../../../lib/trpc"
import {
  createMentionProvider,
  type MentionItem,
  type MentionSearchContext,
  type MentionSearchResult,
  MENTION_PREFIXES,
  sortByRelevance,
} from "../types"

export interface SkillData {
  name: string
  description: string
  source: "user" | "project" | "plugin"
  path: string
}

export const skillsProvider = createMentionProvider<SkillData>({
  id: "skills",
  name: "Skills",
  category: {
    label: "Skills",
    priority: 80,
  },
  trigger: {
    char: "@",
    position: "standalone",
    allowSpaces: true,
  },
  priority: 80,

  async search(context: MentionSearchContext): Promise<MentionSearchResult<SkillData>> {
    const startTime = performance.now()

    if (context.signal.aborted) {
      return { items: [], hasMore: false, timing: 0 }
    }

    if (!context.subChatId) {
      return { items: [], hasMore: false, warning: "Select a chat to resolve available skills" }
    }

    try {
      const skills = await trpcClient.skills.listEnabled.query({
        subChatId: context.subChatId,
      })

      let items: MentionItem<SkillData>[] = skills.map((skill) => ({
        id: `${MENTION_PREFIXES.SKILL}${skill.name}`,
        label: skill.name,
        description: skill.description || skill.path,
        icon: "skill",
        data: {
          name: skill.name,
          description: skill.description,
          source: skill.source,
          path: skill.path,
        },
        priority: skill.source === "project" ? 10 : 0,
        metadata: {
          type: "skill" as const,
        },
      }))

      if (context.query) {
        items = sortByRelevance(items, context.query)
      }

      const limitedItems = items.slice(0, context.limit)

      const timing = performance.now() - startTime

      return {
        items: limitedItems,
        hasMore: items.length > context.limit,
        totalCount: skills.length,
        timing,
      }
    } catch (error) {
      console.error("[SkillsProvider] Search error:", error)
      return {
        items: [],
        hasMore: false,
        warning: "Failed to load skills",
        timing: performance.now() - startTime,
      }
    }
  },

  serialize(item: MentionItem<SkillData>): string {
    return `@[${item.id}]`
  },

  deserialize(token: string): MentionItem<SkillData> | null {
    try {
      if (!token.startsWith(MENTION_PREFIXES.SKILL)) {
        return null
      }

      const name = token.slice(MENTION_PREFIXES.SKILL.length)

      if (!name) {
        return null
      }

      return {
        id: token,
        label: name,
        description: "",
        icon: "skill",
        data: {
          name,
          description: "",
          source: "user",
          path: "",
        },
        metadata: {
          type: "skill",
        },
      }
    } catch (error) {
      console.warn(`[SkillsProvider] Failed to deserialize token: ${token}`, error)
      return null
    }
  },

  isAvailable() {
    return true
  },
})

export default skillsProvider
