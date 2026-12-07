import { captureNamedCodexEnvironment, type NamedCodexAccounts } from "./codex"

type EnrollmentClient = {
  request: (method: string, input: Record<string, unknown>) => Promise<unknown>
  close: () => Promise<void>
}
type OpenEnrollmentClient = (
  home: string,
  env: NodeJS.ProcessEnv,
  signal: AbortSignal,
) => Promise<EnrollmentClient>

const publicFailure = "Could not save the named Codex API key. Check the key and try again."

export class NamedCodexApiKeyEnrollment {
  private readonly active = new Map<number, { id: string; controller: AbortController }>()

  cancel(owner: number, attemptId: string): boolean {
    const attempt = this.active.get(owner)
    if (!attempt || attempt.id !== attemptId) return false
    attempt.controller.abort()
    return true
  }

  async add(
    owner: number,
    input: { attemptId: string; label: string; key: string },
    accounts: NamedCodexAccounts,
    open: OpenEnrollmentClient,
    version: string,
  ): Promise<{ status: "saved" | "cancelled" }> {
    const key = input.key.trim()
    if (!key || key.length > 2048 || /\s/.test(key) || input.label.includes(key)) {
      throw new Error(publicFailure)
    }
    if (this.active.has(owner)) throw new Error("Finish the current API key enrollment first.")
    const controller = new AbortController()
    const { signal } = controller
    this.active.set(owner, { id: input.attemptId, controller })
    let revision: string | undefined
    let client: EnrollmentClient | undefined
    let closing: Promise<void> | undefined
    const close = () => {
      if (client && !closing) {
        closing = Promise.resolve().then(() => client?.close())
        void closing.catch(() => {})
      }
      return closing
    }
    const closeOnCancel = () => {
      close()?.catch(() => {})
    }
    signal.addEventListener("abort", closeOnCancel, { once: true })
    try {
      const attempt = accounts.begin({ label: input.label, mode: "api-key" })
      revision = attempt.id
      const assertCurrent = await accounts.prepareApiKey(revision, signal)
      assertCurrent()
      const env = captureNamedCodexEnvironment(attempt.home, true)
      for (const name of Object.keys(env)) {
        if (name.toUpperCase().startsWith("CODEX_") && name.toUpperCase() !== "CODEX_HOME")
          delete env[name]
        if (["RUST_LOG", "RUST_LOG_FORMAT"].includes(name.toUpperCase())) delete env[name]
      }
      client = await open(attempt.home, env, signal)
      signal.throwIfAborted()
      await client.request("initialize", {
        clientInfo: { name: "flapstack", title: "Flapstack", version },
      })
      signal.throwIfAborted()
      assertCurrent()
      const reply = await client.request("account/login/start", { type: "apiKey", apiKey: key })
      signal.throwIfAborted()
      if ((reply as { type?: unknown } | null)?.type !== "apiKey") throw new Error(publicFailure)
      const account = await client.request("account/read", { refreshToken: false })
      await close()
      assertCurrent()
      await accounts.admitApiKey(revision, key, account, signal)
      return { status: "saved" }
    } catch {
      // Why: Native output and errors can contain the submitted key.
      if (revision) {
        try {
          accounts.abandon(revision)
        } catch {}
      }
      if (signal.aborted) return { status: "cancelled" }
      throw new Error(publicFailure)
    } finally {
      signal.removeEventListener("abort", closeOnCancel)
      await close()?.catch(() => {})
      this.active.delete(owner)
    }
  }
}
