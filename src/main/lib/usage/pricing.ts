import type { UsageProviderId } from "./types"
import { createHash } from "node:crypto"

export interface ModelPricing {
  providerId: UsageProviderId
  model: string
  inputPerMTok: number
  cachedInputPerMTok?: number
  outputPerMTok: number
  reasoningPerMTok?: number
  version?: string
}

export interface TokenCounts {
  inputTokens?: number | null
  cachedInputTokens?: number | null
  outputTokens?: number | null
  reasoningTokens?: number | null
}

export interface CostEstimate {
  costUsd: number
  pricingVersion: string
}

export const CODEX_ROLLOUT_STANDARD_PRICE = {
  providerId: "codex",
  model: "gpt-5.3-codex",
  inputPerMTok: 1.75,
  cachedInputPerMTok: 0.175,
  outputPerMTok: 14,
  version: "openai-gpt-5.3-codex-standard-2026-12-07",
  snapshotDate: "2026-12-07",
  source: "https://developers.openai.com/api/docs/models/gpt-5.3-codex",
} satisfies ModelPricing & { snapshotDate: string; source: string }

const SEED_PRICING: ModelPricing[] = [
  { providerId: "openrouter", model: "*", inputPerMTok: 0, outputPerMTok: 0 },
  { providerId: "nanogpt", model: "*", inputPerMTok: 0, outputPerMTok: 0 },
]

const cache = new Map<string, ModelPricing>()
for (const p of SEED_PRICING) cache.set(cacheKey(p.providerId, p.model), p)

function cacheKey(providerId: UsageProviderId, model: string): string {
  return `${providerId}:${model}`
}

function getModelPricing(
  providerId: UsageProviderId,
  model: string | null | undefined,
): ModelPricing | null {
  if (model) {
    const exact = cache.get(cacheKey(providerId, model))
    if (exact) return exact
    const providerPrefix = `${providerId}/`
    if (model.startsWith(providerPrefix)) {
      const native = cache.get(cacheKey(providerId, model.slice(providerPrefix.length)))
      if (native) return native
    }
  }
  return cache.get(cacheKey(providerId, "*")) ?? null
}

export function upsertModelPricing(pricing: ModelPricing): void {
  cache.set(cacheKey(pricing.providerId, pricing.model), pricing)
}

export function estimateCostWithProvenance(
  providerId: UsageProviderId,
  model: string | null | undefined,
  tokens: TokenCounts,
): CostEstimate | null {
  const pricing = getModelPricing(providerId, model)
  if (!pricing) return null
  return estimateWithModelPricing(pricing, tokens)
}

export function estimateWithModelPricing(
  pricing: ModelPricing,
  tokens: TokenCounts,
): CostEstimate | null {
  if (pricing.model === "*" && pricing.inputPerMTok === 0 && pricing.outputPerMTok === 0) {
    return null
  }
  const input = ((tokens.inputTokens ?? 0) / 1_000_000) * pricing.inputPerMTok
  const cachedTokens = tokens.cachedInputTokens ?? 0
  if (cachedTokens > 0 && pricing.cachedInputPerMTok === undefined) return null
  const cached = (cachedTokens / 1_000_000) * (pricing.cachedInputPerMTok ?? 0)
  const output = ((tokens.outputTokens ?? 0) / 1_000_000) * pricing.outputPerMTok
  const reasoning =
    ((tokens.reasoningTokens ?? 0) / 1_000_000) *
    (pricing.reasoningPerMTok ?? pricing.outputPerMTok)
  return {
    costUsd: input + cached + output + reasoning,
    pricingVersion: pricing.version?.trim() || pricingFingerprint(pricing),
  }
}

function pricingFingerprint(pricing: ModelPricing): string {
  const digest = createHash("sha256")
    .update(
      JSON.stringify({
        providerId: pricing.providerId,
        model: pricing.model,
        inputPerMTok: pricing.inputPerMTok,
        cachedInputPerMTok: pricing.cachedInputPerMTok,
        outputPerMTok: pricing.outputPerMTok,
        reasoningPerMTok: pricing.reasoningPerMTok ?? pricing.outputPerMTok,
      }),
    )
    .digest("hex")
    .slice(0, 16)
  return `price-${digest}`
}
