export { filesProvider, type FileData } from "./files-provider"
export { skillsProvider, type SkillData } from "./skills-provider"
export { agentsProvider, type AgentData, type AgentModel } from "./agents-provider"
export { toolsProvider, type ToolData, type ToolsSearchContext } from "./tools-provider"

export type { MentionProvider } from "../types"

import { filesProvider } from "./files-provider"
import { skillsProvider } from "./skills-provider"
import { agentsProvider } from "./agents-provider"
import { toolsProvider } from "./tools-provider"
import { mentionRegistry } from "../registry"
import type { MentionProvider } from "../types"

export const builtInProviders: MentionProvider[] = [
  filesProvider,
  skillsProvider,
  agentsProvider,
  toolsProvider,
]

export function registerBuiltInProviders(): () => void {
  return mentionRegistry.registerAll(builtInProviders)
}

export function registerProvider(provider: MentionProvider): () => void {
  return mentionRegistry.register(provider)
}
