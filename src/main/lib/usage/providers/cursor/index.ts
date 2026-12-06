import {
  type ProviderStatus,
  type UsageProvider,
  type UsageProviderContext,
  type UsageSampleInput,
} from "../../types"
import { probeAdminSource, pollAdminSource } from "./source-admin"
import { probeCliSource, pollCliSource } from "./source-cli"
import { probeInternalSource, pollInternalSource, type CursorSourceResult } from "./source-internal"

export { detectCursorCredentials, detectCursorToken, cursorStateDbCandidates } from "./token"
export type { CursorCredentialsResult, CursorTokenResult } from "./token"

interface CursorSource {
  tag: "internal" | "admin" | "cli"
  probe: (manualToken?: string | null) => CursorSourceResult
  poll: (ctx: UsageProviderContext) => Promise<UsageSampleInput[]>
}

const SOURCES: CursorSource[] = [
  { tag: "internal", probe: probeInternalSource, poll: pollInternalSource },
  { tag: "admin", probe: probeAdminSource, poll: pollAdminSource },
  { tag: "cli", probe: probeCliSource, poll: pollCliSource },
]

async function selectActiveSource(
  ctx: UsageProviderContext,
): Promise<{ source: CursorSource; probe: CursorSourceResult } | null> {
  const manualToken = await ctx.getSecret("cursor.access_token")
  for (const source of SOURCES) {
    const probe = source.probe(source.tag === "internal" ? manualToken : undefined)
    if (probe.available) return { source, probe }
  }
  return null
}

export function createCursorProvider(): UsageProvider {
  return {
    id: "cursor",
    label: "Cursor",
    billingKind: "subscription-quota",

    async isConfigured(ctx) {
      return (await selectActiveSource(ctx)) != null
    },

    async getStatus(ctx): Promise<ProviderStatus> {
      const active = await selectActiveSource(ctx)
      if (active) {
        return {
          providerId: "cursor",
          status: active.probe.status === "ok" ? "ok" : "source-unavailable",
          detail: active.probe.detail,
          configured: true,
          supportsDaemon: true,
          supportsHistorical: false,
        }
      }
      const internal = probeInternalSource(await ctx.getSecret("cursor.access_token"))
      return {
        providerId: "cursor",
        status:
          internal.status === "not-installed"
            ? "not-installed"
            : internal.status === "not-logged-in"
              ? "not-logged-in"
              : "source-unavailable",
        detail: internal.detail,
        configured: false,
        supportsDaemon: true,
        supportsHistorical: false,
      }
    },

    async pollLatest(ctx): Promise<UsageSampleInput[]> {
      const active = await selectActiveSource(ctx)
      if (!active) return []
      const samples = await active.source.poll(ctx)
      return samples.map((s) => ({ ...s, sourceTag: active.source.tag }))
    },

    async reconcileSince(ctx): Promise<UsageSampleInput[]> {
      return this.pollLatest(ctx)
    },

    supportsDaemon: () => true,
    supportsHistorical: () => false,
  }
}
