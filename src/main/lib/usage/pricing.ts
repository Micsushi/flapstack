import type { UsageProviderId } from "./types"
import { createHash } from "node:crypto"

export interface ModelPricing {
  providerId: UsageProviderId
  model: string
  inputPerMTok: number
  outputPerMTok: number
  reasoningPerMTok?: number
  version?: string
}

export interface TokenCounts {
  inputTokens?: number | null
  outputTokens?: number | null
  reasoningTokens?: number | null
}

export interface CostEstimate {
  costUsd: number
  pricingVersion: string
}

const SEED_PRICING: ModelPricing[] = [
  { providerId: "openrouter", model: "*", inputPerMTok: 0, outputPerMTok: 0 },
  { providerId: "nanogpt", model: "*", inputPerMTok: 0, outputPerMTok: 0 },
]

const cache = new Map<string, ModelPricing>()
for (const p of SEED_PRICING) cache.set(cacheKey(p.providerId, p.model), p)

function cacheKey(providerId: UsageProviderId, model: string): string {
  return `${providerId}:${model}`
}

export function getModelPricing(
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

export function estimateCostUsd(
  providerId: UsageProviderId,
  model: string | null | undefined,
  tokens: TokenCounts,
): number | null {
  return estimateCostWithProvenance(providerId, model, tokens)?.costUsd ?? null
}

export function estimateCostWithProvenance(
  providerId: UsageProviderId,
  model: string | null | undefined,
  tokens: TokenCounts,
): CostEstimate | null {
  const pricing = getModelPricing(providerId, model)
  if (!pricing) return null
  if (pricing.model === "*" && pricing.inputPerMTok === 0 && pricing.outputPerMTok === 0) {
    return null
  }
  const input = ((tokens.inputTokens ?? 0) / 1_000_000) * pricing.inputPerMTok
  const output = ((tokens.outputTokens ?? 0) / 1_000_000) * pricing.outputPerMTok
  const reasoning =
    ((tokens.reasoningTokens ?? 0) / 1_000_000) *
    (pricing.reasoningPerMTok ?? pricing.outputPerMTok)
  return {
    costUsd: input + output + reasoning,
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
        outputPerMTok: pricing.outputPerMTok,
        reasoningPerMTok: pricing.reasoningPerMTok ?? pricing.outputPerMTok,
      }),
    )
    .digest("hex")
    .slice(0, 16)
  return `price-${digest}`
}
