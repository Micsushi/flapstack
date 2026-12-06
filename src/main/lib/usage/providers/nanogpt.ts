import { estimateCostWithProvenance } from "../pricing"
import { getProviderJson } from "./http"
import { upsertModelPricing } from "../pricing"
import {
  type ProviderStatus,
  type UsageProvider,
  type UsageProviderContext,
  type UsageSampleInput,
} from "../types"

const SECRET_KEY = "nanogpt.api_key"

export function buildEstimatedNanoGptSample(params: {
  model: string
  inputTokens?: number
  outputTokens?: number
  reasoningTokens?: number
  source: UsageSampleInput["source"]
}): UsageSampleInput | null {
  const estimated = estimateCostWithProvenance("nanogpt", params.model, params)
  if (estimated == null) return null
  return {
    providerId: "nanogpt",
    source: params.source,
    costQuality: "estimated",
    model: params.model,
    inputTokens: params.inputTokens ?? null,
    outputTokens: params.outputTokens ?? null,
    reasoningTokens: params.reasoningTokens ?? null,
    costUsdEstimated: estimated.costUsd,
    pricingVersion: estimated.pricingVersion,
  }
}

export function createNanoGptProvider(): UsageProvider {
  return {
    id: "nanogpt",
    label: "NanoGPT",
    billingKind: "api-spend",

    async isConfigured(ctx) {
      return (await ctx.getSecret(SECRET_KEY)) != null
    },

    async getStatus(ctx): Promise<ProviderStatus> {
      const configured = (await ctx.getSecret(SECRET_KEY)) != null
      return {
        providerId: "nanogpt",
        status: configured ? "run-usage-only" : "not-configured",
        detail: configured
          ? "NanoGPT run usage and estimates are available after Track E run capture; NanoGPT exposes no documented account-wide history."
          : "Add a NanoGPT API key.",
        configured,
        supportsDaemon: true,
        supportsHistorical: false,
      }
    },

    async pollLatest(ctx: UsageProviderContext): Promise<UsageSampleInput[]> {
      const apiKey = await ctx.getSecret(SECRET_KEY)
      if (!apiKey) return []
      const payload = await getProviderJson<NanoGptModelsResponse>({
        providerId: "nanogpt",
        url: "https://nano-gpt.com/api/v1/models?detailed=true",
        apiKey,
      })
      for (const model of payload.data ?? []) {
        const input = pricePerMillion(model.pricing?.prompt, model.pricing?.unit)
        const output = pricePerMillion(model.pricing?.completion, model.pricing?.unit)
        if (input != null && output != null)
          upsertModelPricing({
            providerId: "nanogpt",
            model: model.id,
            inputPerMTok: input,
            outputPerMTok: output,
            reasoningPerMTok:
              pricePerMillion(model.pricing?.internal_reasoning, model.pricing?.unit) ?? undefined,
          })
      }
      return []
    },

    async reconcileSince(
      ctx: UsageProviderContext,
      _since: Date | null,
    ): Promise<UsageSampleInput[]> {
      return this.pollLatest(ctx)
    },

    supportsDaemon: () => true,
    supportsHistorical: () => false,
  }
}

interface NanoGptModelsResponse {
  data?: Array<{
    id: string
    pricing?: {
      prompt?: string | number
      completion?: string | number
      internal_reasoning?: string | number
      unit?: string
    }
  }>
}
function pricePerMillion(value: unknown, unit: unknown): number | null {
  if (unit !== "per_million_tokens") return null
  const perMillion =
    typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN
  return Number.isFinite(perMillion) && perMillion >= 0 ? perMillion : null
}
