import { trpcClient } from "../../../lib/trpc"
import {
  createMentionProvider,
  type MentionItem,
  type MentionSearchContext,
  type MentionSearchResult,
  MENTION_PREFIXES,
  sortByRelevance,
} from "../types"

export type AgentModel = "sonnet" | "opus" | "haiku" | "inherit"

export interface AgentData {
  name: string
  description: string
  prompt: string
  tools?: string[]
  disallowedTools?: string[]
  model?: AgentModel
  source: "user" | "project" | "plugin"
  path: string
}

export const agentsProvider = createMentionProvider<AgentData>({
  id: "agents",
  name: "Agents",
  category: {
    label: "Agents",
    priority: 70,
  },
  trigger: {
    char: "@",
    position: "standalone",
    allowSpaces: true,
  },
  priority: 70,

  async search(context: MentionSearchContext): Promise<MentionSearchResult<AgentData>> {
    const startTime = performance.now()

    if (context.signal.aborted) {
      return { items: [], hasMore: false, timing: 0 }
    }

    try {
      const agents = await trpcClient.agents.listEnabled.query({
        cwd: context.projectPath,
      })

      let items: MentionItem<AgentData>[] = agents.map((agent) => ({
        id: `${MENTION_PREFIXES.AGENT}${agent.name}`,
        label: agent.name,
        description: agent.description || "",
        icon: "agent",
        data: {
          name: agent.name,
          description: agent.description,
          prompt: agent.prompt,
          tools: agent.tools,
          disallowedTools: agent.disallowedTools,
          model: agent.model as AgentModel | undefined,
          source: agent.source,
          path: agent.path,
        },
        priority: agent.source === "project" ? 10 : 0,
        keywords: agent.tools,
        metadata: {
          type: "agent" as const,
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
        totalCount: agents.length,
        timing,
      }
    } catch (error) {
      console.error("[AgentsProvider] Search error:", error)
      return {
        items: [],
        hasMore: false,
        warning: "Failed to load agents",
        timing: performance.now() - startTime,
      }
    }
  },

  serialize(item: MentionItem<AgentData>): string {
    return `@[${item.id}]`
  },

  deserialize(token: string): MentionItem<AgentData> | null {
    try {
      if (!token.startsWith(MENTION_PREFIXES.AGENT)) {
        return null
      }

      const name = token.slice(MENTION_PREFIXES.AGENT.length)

      if (!name) {
        return null
      }

      return {
        id: token,
        label: name,
        description: "",
        icon: "agent",
        data: {
          name,
          description: "",
          prompt: "",
          source: "user",
          path: "",
        },
        metadata: {
          type: "agent",
        },
      }
    } catch (error) {
      console.warn(`[AgentsProvider] Failed to deserialize token: ${token}`, error)
      return null
    }
  },

  isAvailable() {
    return true
  },
})

export default agentsProvider
