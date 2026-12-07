import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { z } from "zod"
import {
  PINNED_CODEX_APP_SERVER_VERSION,
  resolveCodexRuntimeCommand,
} from "../agent-runtime/codex/binary"
import { spawnCodexProtocolClient } from "../agent-runtime/codex/protocol-client"
import { captureNamedCodexEnvironment, type NamedCodexAccounts } from "../provider-accounts/codex"
import type { ProviderAccountSnapshot } from "../../../shared/provider-account"

const execFileAsync = promisify(execFile)
const windowSchema = z.object({
  usedPercent: z.number().min(0).max(100),
  windowDurationMins: z.number().int().positive().nullish(),
  resetsAt: z.number().int().min(0).max(8_640_000_000_000).nullish(),
})
const usageSchema = z.object({
  accountId: z.string().min(1),
  ordinaryUsageAllowed: z.boolean(),
  rateLimits: z.unknown().optional(),
  rateLimitsByLimitId: z.object({ codex: z.unknown().optional() }).nullish(),
  rateLimitResetCredits: z.unknown().optional(),
})
const limitsSchema = z.object({
  primary: z.unknown().optional(),
  secondary: z.unknown().optional(),
})
const resetsSchema = z.object({
  availableCount: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  credits: z.array(z.unknown()).nullish().catch(null),
})
const creditSchema = z.object({
  status: z.literal("available"),
  expiresAt: z.number().int().min(0).max(8_640_000_000_000),
})

export async function readNamedCodexSubscription(
  accounts: NamedCodexAccounts,
  target: ProviderAccountSnapshot,
  currentSelection: () => ProviderAccountSnapshot | null,
) {
  const stillSelected = () => {
    const current = currentSelection()
    return (
      current?.accountId === target.accountId &&
      current.credentialRevision === target.credentialRevision
    )
  }
  const unverified = { status: "unverified" } as const
  const unavailable = { status: "unavailable" } as const
  if (!stillSelected()) return unverified
  let home: string
  try {
    home = accounts.resolve(target)
  } catch {
    return unverified
  }
  const verifyIdentity = (response: unknown) => {
    try {
      return accounts.verifyIdentity(target, response)
    } catch {
      return null
    }
  }

  let client: ReturnType<typeof spawnCodexProtocolClient> | undefined
  try {
    const env = captureNamedCodexEnvironment(home)
    const command = resolveCodexRuntimeCommand()
    const { stdout } = await execFileAsync(command, ["--version"], {
      cwd: home,
      env,
      timeout: 10_000,
      windowsHide: true,
    })
    if (
      !new RegExp(
        `^codex(?:-cli)?\\s+${PINNED_CODEX_APP_SERVER_VERSION.replaceAll(".", "\\.")}$`,
        "i",
      ).test(stdout.trim())
    ) {
      return { status: "unsupported" } as const
    }
    if (!stillSelected()) return unverified
    client = spawnCodexProtocolClient({ command, cwd: home, env, disableInheritedMcp: true })
    await client.request("initialize", {
      clientInfo: { name: "flapstack", title: "Flapstack", version: "1" },
      capabilities: { experimentalApi: true },
    })
    const identity = verifyIdentity(await client.request("account/read", { refreshToken: false }))
    if (!identity || !stillSelected()) return unverified

    const usage = usageSchema.safeParse(await client.request("account/rateLimits/read"))
    if (!usage.success || usage.data.accountId !== identity.workspaceId || !stillSelected())
      return unverified
    const nativeAfter = await client.request("account/read", { refreshToken: false })
    await client.close().catch(() => {})
    client = undefined
    const confirmed = verifyIdentity(nativeAfter)
    if (confirmed?.workspaceId !== identity.workspaceId || !stillSelected()) return unverified

    const capturedAtMs = Date.now()
    const limits = limitsSchema.safeParse(
      usage.data.rateLimitsByLimitId?.codex ?? usage.data.rateLimits,
    )
    const resets = resetsSchema.safeParse(usage.data.rateLimitResetCredits)
    let nextKnownExpiryMs: number | null = null
    if (resets.success && resets.data.availableCount > 0) {
      for (const raw of resets.data.credits ?? []) {
        const credit = creditSchema.safeParse(raw)
        if (!credit.success || credit.data.expiresAt * 1_000 <= capturedAtMs) continue
        const expiry = credit.data.expiresAt * 1_000
        nextKnownExpiryMs =
          nextKnownExpiryMs === null ? expiry : Math.min(nextKnownExpiryMs, expiry)
      }
    }
    return {
      status: "reported" as const,
      accountId: target.accountId,
      credentialRevision: target.credentialRevision,
      capturedAtMs,
      primary: limits.success ? (windowSchema.safeParse(limits.data.primary).data ?? null) : null,
      secondary: limits.success
        ? (windowSchema.safeParse(limits.data.secondary).data ?? null)
        : null,
      bankedResets: resets.success
        ? { count: resets.data.availableCount, nextKnownExpiryMs }
        : null,
    }
  } catch {
    return unavailable
  } finally {
    await client?.close().catch(() => {})
  }
}
