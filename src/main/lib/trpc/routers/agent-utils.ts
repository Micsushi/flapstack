import * as fs from "fs/promises"
import * as path from "path"
import * as os from "os"
import { parseFrontmatter } from "../../frontmatter"
import { discoverInstalledPlugins, getPluginComponentPaths } from "../../plugins"
import { resolveDirentType } from "../../fs/dirent"
import { getEnabledPlugins } from "./claude-settings"

export const VALID_AGENT_MODELS = ["sonnet", "opus", "haiku", "inherit"] as const
export type AgentModel = (typeof VALID_AGENT_MODELS)[number]

export interface ParsedAgent {
  name: string
  description: string
  prompt: string
  tools?: string[]
  disallowedTools?: string[]
  model?: AgentModel
}

export interface FileAgent extends ParsedAgent {
  source: "user" | "project" | "plugin"
  pluginName?: string
  path: string
}

export function parseAgentMd(content: string, filename: string): Partial<ParsedAgent> {
  try {
    const { data, content: body } = parseFrontmatter(content)

    let tools: string[] | undefined
    if (typeof data.tools === "string") {
      tools = data.tools
        .split(",")
        .map((t: string) => t.trim())
        .filter(Boolean)
    } else if (Array.isArray(data.tools)) {
      tools = data.tools
    }

    let disallowedTools: string[] | undefined
    if (typeof data.disallowedTools === "string") {
      disallowedTools = data.disallowedTools
        .split(",")
        .map((t: string) => t.trim())
        .filter(Boolean)
    } else if (Array.isArray(data.disallowedTools)) {
      disallowedTools = data.disallowedTools
    }

    const model =
      typeof data.model === "string" && VALID_AGENT_MODELS.includes(data.model as AgentModel)
        ? (data.model as AgentModel)
        : undefined

    return {
      name: typeof data.name === "string" ? data.name : filename.replace(".md", ""),
      description: typeof data.description === "string" ? data.description : "",
      prompt: body.trim(),
      tools,
      disallowedTools,
      model,
    }
  } catch (err) {
    console.error("[agents] Failed to parse markdown:", err)
    return {}
  }
}

export function generateAgentMd(agent: {
  name: string
  description: string
  prompt: string
  tools?: string[]
  disallowedTools?: string[]
  model?: AgentModel
}): string {
  const frontmatter: string[] = []
  frontmatter.push(`name: ${agent.name}`)
  frontmatter.push(`description: ${agent.description}`)
  if (agent.tools && agent.tools.length > 0) {
    frontmatter.push(`tools: ${agent.tools.join(", ")}`)
  }
  if (agent.disallowedTools && agent.disallowedTools.length > 0) {
    frontmatter.push(`disallowedTools: ${agent.disallowedTools.join(", ")}`)
  }
  if (agent.model && agent.model !== "inherit") {
    frontmatter.push(`model: ${agent.model}`)
  }

  return `---\n${frontmatter.join("\n")}\n---\n\n${agent.prompt}`
}

export async function loadAgent(name: string, cwd?: string): Promise<ParsedAgent | null> {
  const locations = [
    path.join(os.homedir(), ".claude", "agents"),
    ...(cwd ? [path.join(cwd, ".claude", "agents")] : []),
  ]

  for (const dir of locations) {
    const agentPath = path.join(dir, `${name}.md`)
    try {
      const content = await fs.readFile(agentPath, "utf-8")
      const parsed = parseAgentMd(content, `${name}.md`)

      if (parsed.description && parsed.prompt) {
        return {
          name: parsed.name || name,
          description: parsed.description,
          prompt: parsed.prompt,
          tools: parsed.tools,
          disallowedTools: parsed.disallowedTools,
          model: parsed.model,
        }
      }
    } catch {
      continue
    }
  }

  const [enabledPluginSources, installedPlugins] = await Promise.all([
    getEnabledPlugins(),
    discoverInstalledPlugins(),
  ])
  const enabledPlugins = installedPlugins.filter((p) => enabledPluginSources.includes(p.source))
  const pluginResults = await Promise.all(
    enabledPlugins.map(async (plugin) => {
      const paths = getPluginComponentPaths(plugin)
      const agentPath = path.join(paths.agents, `${name}.md`)
      try {
        const content = await fs.readFile(agentPath, "utf-8")
        const parsed = parseAgentMd(content, `${name}.md`)
        if (parsed.description && parsed.prompt) {
          return {
            name: parsed.name || name,
            description: parsed.description,
            prompt: parsed.prompt,
            tools: parsed.tools,
            disallowedTools: parsed.disallowedTools,
            model: parsed.model,
          }
        }
      } catch {}
      return null
    }),
  )
  return pluginResults.find((r) => r !== null) ?? null
}

export async function scanAgentsDirectory(
  dir: string,
  source: "user" | "project" | "plugin",
  basePath?: string,
): Promise<FileAgent[]> {
  const agents: FileAgent[] = []

  try {
    await fs.access(dir)
    const entries = await fs.readdir(dir, { withFileTypes: true })

    for (const entry of entries) {
      if (entry.name.includes("..") || entry.name.includes("/") || entry.name.includes("\\")) {
        console.warn(`[agents] Skipping invalid filename: ${entry.name}`)
        continue
      }

      const { isFile } = await resolveDirentType(dir, entry)
      if (isFile && entry.name.endsWith(".md")) {
        const agentPath = path.join(dir, entry.name)
        try {
          const content = await fs.readFile(agentPath, "utf-8")
          const parsed = parseAgentMd(content, entry.name)

          if (parsed.description && parsed.prompt) {
            let displayPath: string
            if (source === "project" && basePath) {
              displayPath = path.relative(basePath, agentPath)
            } else {
              const homeDir = os.homedir()
              displayPath = agentPath.startsWith(homeDir)
                ? "~" + agentPath.slice(homeDir.length)
                : agentPath
            }

            agents.push({
              name: parsed.name || entry.name.replace(".md", ""),
              description: parsed.description,
              prompt: parsed.prompt,
              tools: parsed.tools,
              disallowedTools: parsed.disallowedTools,
              model: parsed.model,
              source,
              path: displayPath,
            })
          }
        } catch (err) {
          console.error(`[agents] Failed to read agent ${entry.name}:`, err)
        }
      }
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
      console.warn(`[agents] Could not scan directory ${dir}:`, err)
    }
  }

  return agents
}

const agentCache = new Map<string, ParsedAgent | null>()

export function clearAgentCache() {
  agentCache.clear()
  console.log("[agents] Cache cleared")
}

export async function buildAgentsOption(
  agentNames: string[],
  cwd?: string,
): Promise<
  Record<string, { description: string; prompt: string; tools?: string[]; model?: AgentModel }>
> {
  if (agentNames.length === 0) return {}

  const agents: Record<
    string,
    { description: string; prompt: string; tools?: string[]; model?: AgentModel }
  > = {}

  for (const name of agentNames) {
    const cacheKey = cwd ? `${name}:${cwd}` : name

    let agent = agentCache.get(cacheKey)
    if (agent === undefined) {
      console.log(`[agents] Cache MISS for ${name} - loading from disk`)
      agent = await loadAgent(name, cwd)
      agentCache.set(cacheKey, agent)
    } else {
      console.log(`[agents] Cache HIT for ${name}`)
    }

    if (agent) {
      agents[name] = {
        description: agent.description,
        prompt: agent.prompt,
        ...(agent.tools && { tools: agent.tools }),
        ...(agent.model && { model: agent.model }),
      }
    }
  }

  return agents
}
