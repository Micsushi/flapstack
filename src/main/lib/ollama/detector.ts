import { z } from "zod"
import { requestOllamaJson } from "./request-json"

const discoverySchema = z.object({
  models: z.array(z.object({ name: z.string().min(1).max(512) })).max(10_000),
  version: z.string().optional(),
})

export interface OllamaStatus {
  available: boolean
  version?: string
  models: string[]
  recommendedModel?: string
}

export async function checkOllamaStatus(): Promise<OllamaStatus> {
  try {
    const data = discoverySchema.parse(
      await requestOllamaJson("/api/tags", { timeoutMs: 2_000, maxBytes: 2 * 1024 * 1024 }),
    )
    const models = data.models.map((model) => model.name)

    const codingModels = [
      "qwen2.5-coder:7b",
      "qwen2.5-coder:3b",
      "qwen2.5-coder:1.5b",
      "qwen3-coder:30b",
      "qwen3-coder:14b",
      "qwen3-coder:8b",
      "qwen3-coder:4b",
      "deepseek-coder:6.7b",
      "deepseek-coder:33b",
      "codestral:22b",
    ]

    let recommendedModel = codingModels.find((m) => models.includes(m))

    if (!recommendedModel) {
      recommendedModel = models.find(
        (m: string) =>
          (m.includes("qwen") && m.includes("coder")) ||
          (m.includes("deepseek") && m.includes("coder")) ||
          m.includes("codestral"),
      )
    }

    return {
      available: true,
      models,
      recommendedModel: recommendedModel || models[0],
      version: data.version,
    }
  } catch {
    return { available: false, models: [] }
  }
}

export function getOllamaConfig(modelName?: string): {
  model: string
  token: string
  baseUrl: string
} {
  return {
    model: modelName || "qwen2.5-coder:7b",
    token: "ollama",
    baseUrl: "http://localhost:11434",
  }
}
