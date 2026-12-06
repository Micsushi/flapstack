export const USAGE_PROVIDER_IDS = [
  "codex",
  "anthropic",
  "cursor",
  "openrouter",
  "nanogpt",
  "local",
] as const
export type UsageProviderId = (typeof USAGE_PROVIDER_IDS)[number]

export const SAMPLE_SOURCES = [
  "daemon-poll",
  "app-poll",
  "startup-reconcile",
  "flapstack-run",
  "external-provider",
] as const
export type SampleSource = (typeof SAMPLE_SOURCES)[number]

export const COST_QUALITIES = ["exact", "provider-reported", "estimated", "unknown"] as const
export type CostQuality = (typeof COST_QUALITIES)[number]

export const PROVIDER_STATUSES = [
  "not-configured",
  "ok",
  "auth-failed",
  "rate-limited",
  "source-unavailable",
  "run-usage-only",
  "estimate-only",
  "not-installed",
  "not-logged-in",
] as const
export type ProviderStatusKind = (typeof PROVIDER_STATUSES)[number]

export type ProviderBillingKind = "subscription-quota" | "api-spend"

export interface UsageSampleInput {
  providerId: UsageProviderId
  billingKind?: ProviderBillingKind
  accountTag?: string | null
  source: SampleSource
  costQuality: CostQuality
  sourceTag?: string | null
  metricKey?: string | null
  capturedAt?: Date
  windowStart?: Date | null
  windowEnd?: Date | null
  inputTokens?: number | null
  outputTokens?: number | null
  reasoningTokens?: number | null
  totalTokens?: number | null
  requestCount?: number | null
  costUsd?: number | null
  costUsdEstimated?: number | null
  pricingVersion?: string | null
  currency?: string
  percentUsed?: number | null
  quotaUsed?: number | null
  quotaLimit?: number | null
  quotaUnit?: "provider-native" | "usd-micros" | null
  resetAt?: Date | null
  model?: string | null
  generationId?: string | null
  runId?: string | null
  rawPayload?: unknown
  dedupeKey?: string
}

export interface ProviderStatus {
  providerId: UsageProviderId
  accountTag?: string | null
  status: ProviderStatusKind
  detail?: string
  configured: boolean
  supportsDaemon: boolean
  supportsHistorical: boolean
}

export interface UsageSourceFailure {
  source: "admin" | "personal"
  accountTag: string
  status: Extract<ProviderStatusKind, "auth-failed" | "rate-limited" | "source-unavailable">
  detail: string
}

export interface UsageProviderContext {
  now: Date
  source: SampleSource
  getSecret(key: string): Promise<string | null>
  getPendingGenerationIds?(providerId: UsageProviderId, limit?: number): Promise<string[]>
  markGenerationReconciliation?(
    providerId: UsageProviderId,
    generationId: string,
    state: "retry" | "unavailable" | "resolved",
    detail?: string,
  ): Promise<void>
  log: (level: "info" | "warn" | "error", message: string, meta?: Record<string, unknown>) => void
  reportSourceFailure?: (failure: UsageSourceFailure) => void
}

export interface UsageProvider {
  readonly id: UsageProviderId
  readonly label: string
  readonly billingKind: ProviderBillingKind
  isConfigured(ctx: UsageProviderContext): Promise<boolean>
  getStatus(ctx: UsageProviderContext): Promise<ProviderStatus>
  pollLatest(ctx: UsageProviderContext): Promise<UsageSampleInput[]>
  reconcileSince(ctx: UsageProviderContext, since: Date | null): Promise<UsageSampleInput[]>
  supportsDaemon(): boolean
  supportsHistorical(): boolean
}

export class UsageNotImplementedError extends Error {
  constructor(
    public readonly providerId: UsageProviderId,
    public readonly capability: string,
  ) {
    super(
      `Usage provider "${providerId}" capability "${capability}" is scaffolded, not implemented`,
    )
    this.name = "UsageNotImplementedError"
  }
}

export class UsageProviderError extends Error {
  constructor(
    public readonly providerId: UsageProviderId,
    public readonly status: Extract<
      ProviderStatusKind,
      "auth-failed" | "rate-limited" | "source-unavailable"
    >,
    message: string,
  ) {
    super(message)
    this.name = "UsageProviderError"
  }
}
