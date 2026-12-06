import type { OpencodeProviderId } from "./contract"
import { DEFAULT_OPENCODE_MODELS } from "../../../../shared/model-catalog"

export type OpencodeProviderChip = "purple" | "rose"

export type OpencodeProviderDefinition = {
  id: OpencodeProviderId
  label: string
  opencodeProviderId: string
  baseUrl: string
  allowsCustomBaseUrl: boolean
  chip: OpencodeProviderChip
  docsUrl: string
  modelsEndpoint: string
}

export const OPENCODE_PROVIDERS: Record<OpencodeProviderId, OpencodeProviderDefinition> = {
  openrouter: {
    id: "openrouter",
    label: "OpenRouter",
    opencodeProviderId: "openrouter",
    baseUrl: "https://openrouter.ai/api/v1",
    allowsCustomBaseUrl: false,
    chip: "purple",
    docsUrl: "https://openrouter.ai/docs",
    modelsEndpoint: "https://openrouter.ai/api/v1/models",
  },
  nanogpt: {
    id: "nanogpt",
    label: "NanoGPT",
    opencodeProviderId: "nanogpt",
    baseUrl: "https://nano-gpt.com/api/v1",
    allowsCustomBaseUrl: true,
    chip: "rose",
    docsUrl: "https://docs.nano-gpt.com",
    modelsEndpoint: "https://nano-gpt.com/api/v1/models",
  },
}

export type OpencodeModelInfo = {
  id: string
  label: string
  supportsReasoning?: boolean
  supportsTools?: boolean
  supportedParameters?: string[]
  inputModalities?: string[]
  outputModalities?: string[]
  contextWindow?: number
  pricing?: {
    inputPerMTok: number
    outputPerMTok: number
    reasoningPerMTok?: number
  }
}

export const OPENCODE_SEED_MODELS: Record<OpencodeProviderId, OpencodeModelInfo[]> = {
  openrouter: DEFAULT_OPENCODE_MODELS.openrouter.map((model) => ({
    id: model.id.replace(/^openrouter\//, ""),
    label: model.name,
    supportsReasoning: true,
    supportsTools: true,
  })),
  nanogpt: DEFAULT_OPENCODE_MODELS.nanogpt.map((model) => ({
    id: model.id.replace(/^nanogpt\//, ""),
    label: model.name,
    supportsReasoning: true,
    supportsTools: true,
  })),
}

export function toOpencodeModelString(provider: OpencodeProviderId, modelId: string): string {
  return `${OPENCODE_PROVIDERS[provider].opencodeProviderId}/${modelId}`
}

export function parseOpencodeModelString(model: string): { providerId: string; modelId: string } {
  const slash = model.indexOf("/")
  if (slash === -1) {
    return { providerId: model, modelId: "" }
  }
  return { providerId: model.slice(0, slash), modelId: model.slice(slash + 1) }
}

export function getProviderDefinition(provider: OpencodeProviderId): OpencodeProviderDefinition {
  return OPENCODE_PROVIDERS[provider]
}
