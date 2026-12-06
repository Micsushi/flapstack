import { UsageEngine, type EngineDeps, type ProviderRunResult } from "./engine"
import { getLatestSampleAt } from "./store"
import { getUsageProvider } from "./registry"
import type { UsageProviderId } from "./types"

export interface CatchUpResult {
  results: ProviderRunResult[]
  limitedProviders: UsageProviderId[]
}

export async function runStartupCatchUp(deps: EngineDeps): Promise<CatchUpResult> {
  const engine = new UsageEngine("app", deps)
  const results = await engine.runOnce("reconcile")
  const limitedProviders: UsageProviderId[] = []
  for (const result of results) {
    const provider = getUsageProvider(result.providerId)
    if (provider && !provider.supportsHistorical()) {
      limitedProviders.push(result.providerId)
    }
  }
  return { results, limitedProviders }
}

export async function runManualRefresh(
  deps: EngineDeps,
  providerId?: UsageProviderId,
): Promise<CatchUpResult> {
  const engine = new UsageEngine("app", deps)
  if (providerId) {
    const result = await engine.runProviderById(providerId, "reconcile")
    const provider = getUsageProvider(providerId)
    return {
      results: result ? [result] : [],
      limitedProviders: provider && !provider.supportsHistorical() ? [providerId] : [],
    }
  }
  return runStartupCatchUp(deps)
}

export async function getReconcileWatermark(
  deps: Pick<EngineDeps, "db">,
  providerId: UsageProviderId,
): Promise<Date | null> {
  return getLatestSampleAt(deps.db, providerId)
}
