import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { childHarnessEnvironment } from "../../mcp-control/child-registration"
import { eventArray, eventFiniteNumber, eventRecord, eventString } from "../event-values"
import { ProviderProbeCache, providerProbeKey } from "../probe-cache"
import { resolveAntigravityBinary } from "./adapter"

type SubscriptionWindow = {
  key: "five_hour" | "seven_day"
  percentLeft: number
  resetAt: Date | null
}

const geminiBuckets = new Map<string, SubscriptionWindow["key"]>([
  ["gemini-5h", "five_hour"],
  ["gemini-weekly", "seven_day"],
])
const cache = new ProviderProbeCache<SubscriptionWindow[]>(60_000)
const exec = promisify(execFile)

export async function antigravitySubscriptionQuota(): Promise<SubscriptionWindow[]> {
  const binary = resolveAntigravityBinary()
  if (!binary) return []
  const env = childHarnessEnvironment(process.env)
  return cache.get(providerProbeKey(binary, env, env.GEMINI_HOME), async () => {
    try {
      const options = { env, windowsHide: true, timeout: 15_000, maxBuffer: 256_000 }
      const help = await exec(binary, ["--help"], options)
      // Older releases can treat an unknown subcommand as a model prompt.
      if (!/^\s+usage\s+/m.test(help.stdout + "\n" + help.stderr)) return []
      const { stdout } = await exec(binary, ["usage", "--json"], options)
      return parseSubscriptionQuota(stdout)
    } catch {
      return []
    }
  })
}

function parseSubscriptionQuota(stdout: string): SubscriptionWindow[] {
  const result = eventRecord(JSON.parse(stdout))
  const command = eventRecord(result.command)
  if (result.status !== "SUCCESS" || command.name !== "usage") return []

  const windows = new Map<SubscriptionWindow["key"], SubscriptionWindow>()
  const now = Date.now()
  for (const group of eventArray(eventRecord(command.data).groups)) {
    for (const value of eventArray(eventRecord(group).buckets)) {
      const bucket = eventRecord(value)
      const key = geminiBuckets.get(eventString(bucket.id) ?? "")
      const fraction = eventFiniteNumber(bucket.remaining_fraction)
      if (!key || fraction == null || fraction < 0 || fraction > 1) continue
      const reset = Date.parse(eventString(bucket.reset_time) ?? "")
      windows.set(key, {
        key,
        percentLeft: Math.round(fraction * 1_000) / 10,
        resetAt: reset > now ? new Date(reset) : null,
      })
    }
  }
  return [...windows.values()]
}
