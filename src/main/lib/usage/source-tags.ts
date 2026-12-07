import type { SampleSource, UsageSampleInput } from "./types"

const MICROS_PER_USD = 1_000_000

export function usdToMicros(usd: number | null | undefined): number | null {
  if (usd == null || !Number.isFinite(usd)) return null
  return Math.round(usd * MICROS_PER_USD)
}

export function microsToUsd(micros: number | null | undefined): number | null {
  if (micros == null || !Number.isFinite(micros)) return null
  return micros / MICROS_PER_USD
}

function isPollSource(source: SampleSource): boolean {
  return source === "daemon-poll" || source === "app-poll" || source === "startup-reconcile"
}

export function deriveDedupeKey(sample: UsageSampleInput): string {
  if (sample.dedupeKey) return sample.dedupeKey
  const bucket = isPollSource(sample.source) ? "poll" : sample.source
  const observedAt = isPollSource(sample.source)
    ? sample.capturedAt
    : (sample.windowEnd ?? sample.windowStart ?? sample.capturedAt)
  const window = observedAt
    ? new Date(Math.floor(observedAt.getTime() / 60_000) * 60_000).toISOString()
    : new Date(Math.floor(Date.now() / 60_000) * 60_000).toISOString()
  return [
    sample.providerId,
    sample.accountTag ?? "default",
    sample.sourceTag ?? "-",
    sample.metricKey ?? "-",
    sample.generationId ?? "-",
    bucket,
    window,
  ].join("|")
}
