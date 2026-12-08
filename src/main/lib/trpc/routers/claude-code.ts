import { eq } from "drizzle-orm"
import { app, safeStorage } from "electron"
import { openExternalSafe } from "../../open-external"
import { execFile, spawn, type ChildProcessWithoutNullStreams } from "node:child_process"
import { randomUUID } from "node:crypto"
import { existsSync } from "node:fs"
import { promisify, stripVTControlCharacters } from "node:util"
import { z } from "zod"
import { getAuthManager } from "../../../index"
import { getBundledClaudeBinaryPath, getClaudeShellEnvironment } from "../../claude"
import { parseClaudeAuthOutput } from "../../claude/local-auth-output"
import { getExistingClaudeToken } from "../../claude-token"
import { decryptClaudeCredential, encryptClaudeCredential } from "../../claude-credential-storage"
import { anthropicAccounts, anthropicSettings, claudeCodeCredentials, getDatabase } from "../../db"
import { createId } from "../../db/utils"
import {
  readSelectedClaudeAccount,
  readSelectedClaudeAccountToken,
} from "../../provider-accounts/claude-token"
import { publicProcedure, router } from "../index"
import { childHarnessEnvironment } from "../../mcp-control/child-registration"
import { ProviderProbeCache, providerProbeKey } from "../../agent-runtime/probe-cache"
import { sleep } from "../../../../shared/sleep"

const execFileAsync = promisify(execFile)

function encryptToken(token: string): string {
  return encryptClaudeCredential(token, safeStorage)
}

function decryptToken(encrypted: string, migrateLegacy: (encrypted: string) => void): string {
  return decryptClaudeCredential(encrypted, safeStorage, migrateLegacy)
}

function storeOAuthToken(oauthToken: string, setAsActive = true): string {
  const authManager = getAuthManager()
  const user = authManager.getUser()

  const encryptedToken = encryptToken(oauthToken)
  const db = getDatabase()
  const newId = createId()

  db.insert(anthropicAccounts)
    .values({
      id: newId,
      oauthToken: encryptedToken,
      displayName: "Anthropic Account",
      connectedAt: new Date(),
      desktopUserId: user?.id ?? null,
    })
    .run()

  if (setAsActive) {
    db.insert(anthropicSettings)
      .values({
        id: "singleton",
        activeAccountId: newId,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: anthropicSettings.id,
        set: {
          activeAccountId: newId,
          updatedAt: new Date(),
        },
      })
      .run()
  }

  db.delete(claudeCodeCredentials).where(eq(claudeCodeCredentials.id, "default")).run()

  db.insert(claudeCodeCredentials)
    .values({
      id: "default",
      oauthToken: encryptedToken,
      connectedAt: new Date(),
      userId: user?.id ?? null,
    })
    .run()

  return newId
}

const CLAUDE_AUTH_STATUS_TTL_MS = 10_000
type ClaudeCliAuthState = "connected" | "not_logged_in" | "not_installed" | "unknown"
let claudeAuthStatusCache: { checkedAt: number; state: ClaudeCliAuthState } | null = null
let claudeAuthStatusEpoch = 0

function invalidateClaudeCliAuthStatus(): void {
  claudeAuthStatusEpoch++
  claudeAuthStatusCache = null
}

async function getClaudeCliAuthState(): Promise<ClaudeCliAuthState> {
  if (
    claudeAuthStatusCache &&
    Date.now() - claudeAuthStatusCache.checkedAt < CLAUDE_AUTH_STATUS_TTL_MS
  )
    return claudeAuthStatusCache.state

  const binary = getBundledClaudeBinaryPath()
  if (!existsSync(binary)) return "not_installed"
  const shellEnv = getClaudeShellEnvironment()
  const epoch = claudeAuthStatusEpoch
  const output = await execFileAsync(binary, ["auth", "status"], {
    env: { ...process.env, ...shellEnv },
    windowsHide: true,
    timeout: 12_000,
  }).catch((error: { stdout?: string }) => ({ stdout: error.stdout ?? "" }))
  let state: ClaudeCliAuthState = "unknown"
  try {
    const status = JSON.parse(output.stdout) as { loggedIn?: boolean }
    if (status.loggedIn === true) state = "connected"
    if (status.loggedIn === false) state = "not_logged_in"
  } catch {}
  if (epoch !== claudeAuthStatusEpoch) return "unknown"
  claudeAuthStatusCache = { checkedAt: Date.now(), state }
  return state
}

async function hasLoggedInClaudeCli() {
  return (await getClaudeCliAuthState()) === "connected"
}

type LocalClaudeAuthState =
  "starting" | "browser_open" | "waiting_for_code" | "verifying" | "success" | "error"

type LocalClaudeAuthStatus = {
  flowId: string
  state: LocalClaudeAuthState
  message: string
  oauthUrl: string | null
  needsCode: boolean
}

type LocalClaudeAuthSession = {
  status: LocalClaudeAuthStatus
  child: ChildProcessWithoutNullStreams
  timeout: ReturnType<typeof setTimeout> | null
  browserFallback: ReturnType<typeof setTimeout> | null
  cancelled: boolean
  output: string
}

let localClaudeAuthSession: LocalClaudeAuthSession | null = null

function setLocalClaudeAuthStatus(
  session: LocalClaudeAuthSession,
  update: Partial<Omit<LocalClaudeAuthStatus, "flowId">>,
): void {
  session.status = { ...session.status, ...update }
}

function stopLocalClaudeAuthSession(session: LocalClaudeAuthSession): void {
  session.cancelled = true
  invalidateClaudeCliAuthStatus()
  if (session.timeout) clearTimeout(session.timeout)
  if (session.browserFallback) clearTimeout(session.browserFallback)
  if (session.child.exitCode == null && session.child.signalCode == null) {
    session.child.kill("SIGTERM")
  }
}

function consumeLocalClaudeAuthOutput(session: LocalClaudeAuthSession, chunk: Buffer): void {
  const rawText = chunk.toString()
  const text = stripVTControlCharacters(rawText)
  session.output = `${session.output}${rawText}\n${text}`.slice(-40_000)
  const parsed = parseClaudeAuthOutput(session.output)

  if (parsed.verifying) {
    setLocalClaudeAuthStatus(session, {
      state: "verifying",
      message: "Verifying your Claude connection…",
    })
    return
  }

  if (parsed.waitingForCode) {
    setLocalClaudeAuthStatus(session, {
      state: "waiting_for_code",
      message:
        "Finish sign-in in your browser. Paste the authorization code only if Claude shows one.",
      oauthUrl: parsed.oauthUrl ?? session.status.oauthUrl,
      needsCode: true,
    })
    return
  }

  if (parsed.oauthUrl) {
    setLocalClaudeAuthStatus(session, {
      state: "browser_open",
      message: "Finish signing in to Claude in your browser.",
      oauthUrl: parsed.oauthUrl,
    })
  }
}

async function finishLocalClaudeAuthSession(
  session: LocalClaudeAuthSession,
  exitCode: number | null,
): Promise<void> {
  const isCurrent = () => localClaudeAuthSession === session && !session.cancelled
  if (!isCurrent()) return
  if (session.timeout) clearTimeout(session.timeout)
  if (session.browserFallback) clearTimeout(session.browserFallback)

  if (exitCode !== 0) {
    setLocalClaudeAuthStatus(session, {
      state: "error",
      message: "Claude login did not complete. Try again.",
      needsCode: false,
    })
    return
  }

  await sleep(400)
  if (!isCurrent()) return
  invalidateClaudeCliAuthStatus()
  const loggedIn = await hasLoggedInClaudeCli()
  if (!isCurrent()) return
  if (loggedIn) {
    const token = getExistingClaudeToken()?.trim()
    if (token) storeOAuthToken(token)
    setLocalClaudeAuthStatus(session, {
      state: "success",
      message: "Claude Code connected.",
      needsCode: false,
    })
    return
  }

  setLocalClaudeAuthStatus(session, {
    state: "error",
    message: "Claude login finished, but no usable credentials were found. Try again.",
    needsCode: false,
  })
}

function startLocalClaudeAuthSession(): LocalClaudeAuthStatus {
  if (localClaudeAuthSession) stopLocalClaudeAuthSession(localClaudeAuthSession)

  invalidateClaudeCliAuthStatus()
  const flowId = randomUUID()
  const shellEnv = getClaudeShellEnvironment()
  const child = spawn(getBundledClaudeBinaryPath(), ["auth", "login"], {
    env: { ...process.env, ...shellEnv },
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  })
  const status: LocalClaudeAuthStatus = {
    flowId,
    state: "starting",
    message: "Opening Claude sign-in…",
    oauthUrl: null,
    needsCode: false,
  }
  const session: LocalClaudeAuthSession = {
    status,
    child,
    cancelled: false,
    output: "",
    timeout: null,
    browserFallback: null,
  }
  localClaudeAuthSession = session

  session.timeout = setTimeout(
    () => {
      if (session.cancelled || session.status.state === "success") return
      setLocalClaudeAuthStatus(session, {
        state: "error",
        message: "Claude login timed out. Try again.",
        needsCode: false,
      })
      stopLocalClaudeAuthSession(session)
    },
    10 * 60 * 1000,
  )
  session.browserFallback = setTimeout(() => {
    if (session.status.state !== "starting") return
    setLocalClaudeAuthStatus(session, {
      state: "browser_open",
      message: "Finish signing in to Claude in your browser.",
    })
  }, 2_000)

  child.stdout.on("data", (chunk: Buffer) => consumeLocalClaudeAuthOutput(session, chunk))
  child.stderr.on("data", (chunk: Buffer) => consumeLocalClaudeAuthOutput(session, chunk))
  child.on("error", () => {
    if (session.cancelled) return
    if (session.timeout) clearTimeout(session.timeout)
    if (session.browserFallback) clearTimeout(session.browserFallback)
    setLocalClaudeAuthStatus(session, {
      state: "error",
      message:
        "Flapstack could not start Claude login. Check that the bundled Claude CLI is available.",
      needsCode: false,
    })
  })
  child.on("close", (code) => void finishLocalClaudeAuthSession(session, code))

  return status
}

const claudeCatalog = new ProviderProbeCache<
  {
    id: string
    alias: string
    label: string
    efforts: string[]
  }[]
>(30_000)

export const claudeCodeRouter = router({
  listModels: publicProcedure.query(() => {
    const binary = getBundledClaudeBinaryPath()
    const env = { ...process.env, ...getClaudeShellEnvironment() }
    const key = providerProbeKey(binary, env, env.CLAUDE_CONFIG_DIR)
    return claudeCatalog.get(key, async () => {
      const { query } = await import("@anthropic-ai/claude-agent-sdk")
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 12_000)
      async function* idle(): AsyncGenerator<never> {
        if (!controller.signal.aborted)
          await new Promise<void>((done) =>
            controller.signal.addEventListener("abort", () => done(), { once: true }),
          )
      }
      try {
        const discovery = query({
          prompt: idle(),
          options: {
            cwd: app.getPath("userData"),
            pathToClaudeCodeExecutable: binary,
            env: childHarnessEnvironment(env),
            abortController: controller,
            tools: [],
            mcpServers: {},
            strictMcpConfig: true,
            settings: { disableAllHooks: true },
            settingSources: [],
            persistSession: false,
            permissionMode: "dontAsk",
          },
        })
        try {
          const models = await discovery.supportedModels()
          if (!models.length) throw new Error("Claude Code returned no available models.")
          return models.map((row) => ({
            id: row.resolvedModel || row.value,
            alias: row.value,
            label: row.displayName,
            efforts: row.supportedEffortLevels ?? [],
          }))
        } finally {
          controller.abort()
          discovery.close()
        }
      } finally {
        clearTimeout(timer)
      }
    })
  }),
  hasExistingCliConfig: publicProcedure.query(() => {
    const shellEnv = getClaudeShellEnvironment()
    const hasSystemToken = !!getExistingClaudeToken()?.trim()
    const hasConfig = !!(
      shellEnv.ANTHROPIC_API_KEY ||
      shellEnv.ANTHROPIC_AUTH_TOKEN ||
      shellEnv.ANTHROPIC_BASE_URL ||
      hasSystemToken
    )
    return {
      hasConfig,
      hasApiKey: !!(shellEnv.ANTHROPIC_API_KEY || shellEnv.ANTHROPIC_AUTH_TOKEN),
      baseUrl: shellEnv.ANTHROPIC_BASE_URL || null,
      hasSystemToken,
    }
  }),

  getIntegration: publicProcedure.query(async () => {
    const db = getDatabase()
    const readStoredIntegration = () => {
      const selection = readSelectedClaudeAccount(db)
      if (selection) {
        let isConnected = false
        try {
          isConnected = Boolean(readSelectedClaudeAccountToken(db, selection, decryptToken).trim())
        } catch {
          // Why: An unusable selected account cannot fall through to another identity.
        }
        return {
          cliAuthState: "unknown" as const,
          isConnected,
          connectedAt: selection.account?.connectedAt?.toISOString() ?? null,
          accountId: selection.id,
          displayName: selection.account?.displayName ?? null,
        }
      }

      const legacy = db
        .select()
        .from(claudeCodeCredentials)
        .where(eq(claudeCodeCredentials.id, "default"))
        .get()
      if (!legacy?.oauthToken) return null

      let isConnected = false
      try {
        isConnected = Boolean(
          decryptToken(legacy.oauthToken, (oauthToken) => {
            db.update(claudeCodeCredentials)
              .set({ oauthToken })
              .where(eq(claudeCodeCredentials.id, "default"))
              .run()
          }).trim(),
        )
      } catch {
        // Why: The launcher treats the saved credential as authoritative.
      }
      return {
        cliAuthState: "unknown" as const,
        isConnected,
        connectedAt: legacy.connectedAt?.toISOString() ?? null,
        accountId: null,
        displayName: null,
      }
    }

    const stored = readStoredIntegration()
    if (stored) return stored
    const epoch = claudeAuthStatusEpoch
    const cliAuthState = await getClaudeCliAuthState().catch(() => "unknown" as const)
    const newlyStored = readStoredIntegration()
    if (newlyStored) return newlyStored

    const isConnected =
      epoch === claudeAuthStatusEpoch &&
      (cliAuthState === "connected" || Boolean(getExistingClaudeToken()?.trim()))
    return {
      cliAuthState,
      isConnected,
      connectedAt: null,
      accountId: isConnected ? "system-claude-code" : null,
      displayName: isConnected ? "Claude Code CLI" : null,
    }
  }),

  startAuth: publicProcedure.mutation(async () => {
    if (true) {
      throw new Error("Hosted Claude Code sandbox auth is disabled in Flapstack")
    }
    return {
      sandboxId: "",
      sandboxUrl: "",
      sessionId: "",
    }
  }),

  pollStatus: publicProcedure
    .input(
      z.object({
        sandboxUrl: z.string(),
        sessionId: z.string(),
      }),
    )
    .query(async ({ input }) => {
      void input
      return {
        state: "error" as const,
        oauthUrl: null,
        error: "Hosted Claude Code sandbox auth is disabled in Flapstack",
      }
    }),

  submitCode: publicProcedure
    .input(
      z.object({
        sandboxUrl: z.string(),
        sessionId: z.string(),
        code: z.string().min(1),
      }),
    )
    .mutation(async ({ input }) => {
      void input
      throw new Error("Hosted Claude Code sandbox auth is disabled in Flapstack")
    }),

  importToken: publicProcedure
    .input(
      z.object({
        token: z.string().min(1),
      }),
    )
    .mutation(async ({ input }) => {
      const oauthToken = input.token.trim()

      storeOAuthToken(oauthToken)

      console.log("[ClaudeCode] Token imported locally")
      return { success: true }
    }),

  importSystemToken: publicProcedure.mutation(async () => {
    const token = getExistingClaudeToken()?.trim()
    if (token) {
      storeOAuthToken(token)
      console.log("[ClaudeCode] Token imported from system")
      return { success: true }
    }

    if (await hasLoggedInClaudeCli()) {
      console.log("[ClaudeCode] Using authenticated local Claude CLI")
      return { success: true }
    }

    throw new Error("Claude CLI is not logged in. Complete `claude auth login`, then retry.")
  }),

  startLocalCliAuth: publicProcedure.mutation(() => startLocalClaudeAuthSession()),

  getLocalCliAuthStatus: publicProcedure
    .input(z.object({ flowId: z.string().uuid() }))
    .query(({ input }) => {
      if (!localClaudeAuthSession || localClaudeAuthSession.status.flowId !== input.flowId) {
        return {
          flowId: input.flowId,
          state: "error" as const,
          message: "This Claude login session expired. Start again.",
          oauthUrl: null,
          needsCode: false,
        }
      }
      return localClaudeAuthSession.status
    }),

  submitLocalCliAuthCode: publicProcedure
    .input(z.object({ flowId: z.string().uuid(), code: z.string().trim().min(1).max(10_000) }))
    .mutation(({ input }) => {
      const session = localClaudeAuthSession
      if (!session || session.status.flowId !== input.flowId || session.cancelled) {
        throw new Error("This Claude login session expired. Start again.")
      }
      if (session.child.exitCode != null || session.child.signalCode != null) {
        throw new Error("Claude login already finished. Start again.")
      }
      session.child.stdin.write(`${input.code.trim()}\n`)
      setLocalClaudeAuthStatus(session, {
        state: "verifying",
        message: "Verifying your Claude connection…",
        needsCode: false,
      })
      return session.status
    }),

  openLocalCliAuthBrowser: publicProcedure
    .input(z.object({ flowId: z.string().uuid() }))
    .mutation(async ({ input }) => {
      const session = localClaudeAuthSession
      if (!session || session.status.flowId !== input.flowId || !session.status.oauthUrl) {
        throw new Error("Claude sign-in URL is not ready yet.")
      }
      await openExternalSafe(session.status.oauthUrl)
      return { success: true }
    }),

  cancelLocalCliAuth: publicProcedure
    .input(z.object({ flowId: z.string().uuid() }))
    .mutation(({ input }) => {
      const session = localClaudeAuthSession
      if (session?.status.flowId === input.flowId) {
        stopLocalClaudeAuthSession(session)
        localClaudeAuthSession = null
      }
      return { success: true }
    }),

  disconnect: publicProcedure.mutation(() => {
    const db = getDatabase()

    const settings = db
      .select()
      .from(anthropicSettings)
      .where(eq(anthropicSettings.id, "singleton"))
      .get()

    if (settings?.activeAccountId) {
      db.delete(anthropicAccounts).where(eq(anthropicAccounts.id, settings.activeAccountId)).run()

      const firstRemaining = db.select().from(anthropicAccounts).limit(1).get()

      if (firstRemaining) {
        db.update(anthropicSettings)
          .set({
            activeAccountId: firstRemaining.id,
            updatedAt: new Date(),
          })
          .where(eq(anthropicSettings.id, "singleton"))
          .run()
      } else {
        db.update(anthropicSettings)
          .set({
            activeAccountId: null,
            updatedAt: new Date(),
          })
          .where(eq(anthropicSettings.id, "singleton"))
          .run()
      }
    }

    db.delete(claudeCodeCredentials).where(eq(claudeCodeCredentials.id, "default")).run()

    console.log("[ClaudeCode] Disconnected")
    return { success: true }
  }),

  openOAuthUrl: publicProcedure.input(z.string()).mutation(async ({ input: url }) => {
    await openExternalSafe(url)
    return { success: true }
  }),
})
