import { createHash, randomUUID } from "node:crypto"
import { lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import type Database from "better-sqlite3"
import type { ProviderAccountSnapshot } from "../../../shared/provider-account"
import { secureNewCodexHomeDirectory, verifyNewCodexAuthFile } from "./codex-home-permissions"

const prefix = "codex-managed:"
const ownedConfig = 'cli_auth_credentials_store = "file"\n'
const revisionPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const unavailable = "The selected Codex account is unavailable. Choose Default or another account."

type NamedMode = "subscription" | "api-key"

type Account = {
  auth_mode: NamedMode
  id: string
  label: string
  current_revision: string | null
  provider_identity: string | null
  epoch: number
  removed: number
}
type Home = {
  revision: string
  account_id: string
  expected_epoch: number
  state: "pending" | "ready" | "cleanup"
  root_identity: string | null
  home_identity: string | null
  api_key_file_identity: string | null
}
type AccountRead = {
  account?: { type?: unknown } | null
  userId?: unknown
}

export function isNamedCodexAccount(accountId: string): boolean {
  return accountId.startsWith(prefix)
}

export function selectedNamedCodexAccount(db: Database.Database): ProviderAccountSnapshot | null {
  if (
    !db
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE name = 'codex_managed_selection' AND type = 'table'",
      )
      .get()
  )
    return null
  const row = db
    .prepare(
      `
    SELECT s.account_id, a.current_revision, a.removed, a.auth_mode
    FROM codex_managed_selection s LEFT JOIN codex_managed_accounts a ON a.id = s.account_id
    WHERE s.singleton = 1
  `,
    )
    .get() as
    | {
        account_id: string
        current_revision: string | null
        removed: number | null
        auth_mode: NamedMode
      }
    | undefined
  if (!row) return null
  if (row.removed !== 0 || !row.current_revision || !revisionPattern.test(row.current_revision))
    throw new Error(unavailable)
  return {
    provider: "openai",
    accountId: row.account_id,
    authMode: row.auth_mode,
    runtimeTarget: "local",
    credentialRevision: row.current_revision,
  }
}

export class NamedCodexAccounts {
  constructor(
    private readonly database: Database.Database,
    private readonly userData: string,
  ) {}

  list() {
    const selection = this.database
      .prepare("SELECT account_id FROM codex_managed_selection WHERE singleton = 1")
      .get() as { account_id: string } | undefined
    const rows = this.database
      .prepare(
        "SELECT * FROM codex_managed_accounts WHERE current_revision IS NOT NULL ORDER BY label, id",
      )
      .all() as Account[]
    return {
      selected: selection?.account_id ?? null,
      accounts: rows.map((account) => ({
        id: account.id,
        label: account.label,
        credentialRevision: account.current_revision,
        mode: account.auth_mode,
        status: this.status(account),
        canReauthenticate: Boolean(!account.removed && account.provider_identity),
      })),
    }
  }

  select(accountId: string | null) {
    this.database
      .transaction(() => {
        if (accountId === null) {
          this.database.prepare("DELETE FROM codex_managed_selection WHERE singleton = 1").run()
          return
        }
        const account = this.active(accountId)
        this.checkedHome(account.current_revision, "ready", accountId)
        this.database
          .prepare(
            `
        INSERT INTO codex_managed_selection(singleton, account_id) VALUES (1, ?)
        ON CONFLICT(singleton) DO UPDATE SET account_id = excluded.account_id
      `,
          )
          .run(accountId)
      })
      .immediate()
  }

  rename(accountId: string, label: string) {
    const result = this.database
      .prepare(
        `
      UPDATE codex_managed_accounts SET label = ?
      WHERE id = ? AND current_revision IS NOT NULL AND removed = 0
    `,
      )
      .run(accountLabel(label), accountId)
    if (result.changes !== 1) throw new Error(unavailable)
  }

  setRemoved(accountId: string, removed: boolean) {
    this.database
      .transaction(() => {
        const result = this.database
          .prepare(
            `
        UPDATE codex_managed_accounts SET removed = ?, epoch = epoch + 1
        WHERE id = ? AND current_revision IS NOT NULL AND removed <> ?
      `,
          )
          .run(Number(removed), accountId, Number(removed))
        if (result.changes !== 1) throw new Error(unavailable)
        if (removed) {
          this.database
            .prepare("DELETE FROM codex_managed_selection WHERE account_id = ?")
            .run(accountId)
        }
      })
      .immediate()
  }

  begin(intent: { label: string; mode?: NamedMode } | { accountId: string }): {
    id: string
    home: string
  } {
    const revision = randomUUID()
    this.database
      .transaction(() => {
        const existing = "accountId" in intent ? this.active(intent.accountId) : null
        if (existing && (existing.auth_mode !== "subscription" || !existing.provider_identity))
          throw new Error(
            "This account cannot be verified for reauthentication. Add it as a new account.",
          )
        const id = existing?.id ?? prefix + randomUUID()
        if ("label" in intent) {
          this.database
            .prepare("INSERT INTO codex_managed_accounts(id, label, auth_mode) VALUES (?, ?, ?)")
            .run(id, accountLabel(intent.label), intent.mode ?? "subscription")
        }
        this.database
          .prepare(
            `
        INSERT INTO codex_managed_homes(revision, account_id, expected_epoch, state)
        VALUES (?, ?, ?, 'pending')
      `,
          )
          .run(revision, id, existing?.epoch ?? 0)
      })
      .immediate()
    try {
      const root = this.root()
      mkdirSync(root, { recursive: true, mode: 0o700 })
      const rootIdentity = directoryIdentity(root)
      const home = this.home(revision)
      mkdirSync(home, { mode: 0o700 })
      const homeIdentity = directoryIdentity(home)
      this.database
        .prepare(
          `
        UPDATE codex_managed_homes SET root_identity = ?, home_identity = ?
        WHERE revision = ? AND state = 'pending'
      `,
        )
        .run(rootIdentity, homeIdentity, revision)
      writeFileSync(join(home, "config.toml"), ownedConfig, { flag: "wx", mode: 0o600 })
      return { id: revision, home }
    } catch {
      this.abandon(revision)
      throw new Error("Could not prepare a private Codex account directory.")
    }
  }

  async admitChatGpt(
    revision: string,
    result: unknown,
    signal: AbortSignal,
    isCurrent: () => boolean,
    onCommitted: () => void,
  ): Promise<boolean> {
    if (!isCurrent()) return false
    signal.throwIfAborted()
    const response = result as AccountRead | null
    if (response?.account?.type !== "chatgpt")
      throw new Error("Codex did not admit a ChatGPT account.")
    const attempt = this.pendingAttempt(revision, "subscription")
    const home = this.checkedHome(revision, "pending", attempt.account_id)
    const authFile = join(home, "auth.json")
    const verifiedIdentity = fileIdentity(authFile)
    await verifyNewCodexAuthFile(authFile, signal)
    if (!isCurrent()) return false
    signal.throwIfAborted()
    this.database
      .transaction(() => {
        if (
          this.checkAttempt(attempt, "subscription") !== home ||
          fileIdentity(authFile) !== verifiedIdentity
        )
          throw new Error(unavailable)
        const identity = providerIdentity(response, home)?.digest ?? null
        if (fileIdentity(authFile) !== verifiedIdentity) throw new Error(unavailable)
        const account = this.account(attempt.account_id)!
        if (account.current_revision && (!identity || identity !== account.provider_identity)) {
          throw new Error(
            "Sign in with the same ChatGPT account and workspace. Your existing account was kept.",
          )
        }
        this.database
          .prepare(
            `
        UPDATE codex_managed_accounts SET current_revision = ?, provider_identity = ?, epoch = epoch + 1
        WHERE id = ?
      `,
          )
          .run(revision, identity, account.id)
        this.database
          .prepare("UPDATE codex_managed_homes SET state = 'ready' WHERE revision = ?")
          .run(revision)
      })
      .immediate()
    onCommitted()
    return true
  }

  prepareApiKey(revision: string, signal: AbortSignal): Promise<() => void> {
    return this.prepareHome(revision, "api-key", signal)
  }

  prepareChatGpt(revision: string, signal: AbortSignal): Promise<() => void> {
    return this.prepareHome(revision, "subscription", signal)
  }

  private async prepareHome(revision: string, mode: NamedMode, signal: AbortSignal) {
    signal.throwIfAborted()
    const attempt = this.pendingAttempt(revision, mode)
    const home = this.checkedHome(revision, "pending", attempt.account_id, false)
    const config = join(home, "config.toml")
    const stat = lstatSync(config, { bigint: true })
    const assertCurrent = () => {
      signal.throwIfAborted()
      this.checkAttempt(attempt, mode, false)
      const current = lstatSync(config, { bigint: true })
      if (
        current.dev !== stat.dev ||
        current.ino !== stat.ino ||
        current.birthtimeNs !== stat.birthtimeNs ||
        current.mtimeNs !== stat.mtimeNs
      )
        throw new Error(unavailable)
    }
    await secureNewCodexHomeDirectory(home, signal)
    assertCurrent()
    return assertCurrent
  }

  async admitApiKey(revision: string, key: string, result: unknown, signal: AbortSignal) {
    if ((result as AccountRead | null)?.account?.type !== "apiKey") throw new Error(unavailable)
    signal.throwIfAborted()
    const attempt = this.pendingAttempt(revision, "api-key")
    const home = this.checkedHome(revision, "pending", attempt.account_id)
    const authFile = join(home, "auth.json")
    const identity = fileIdentity(authFile)
    await verifyNewCodexAuthFile(authFile, signal)
    signal.throwIfAborted()
    this.database
      .transaction(() => {
        if (this.checkAttempt(attempt, "api-key") !== home || fileIdentity(authFile) !== identity)
          throw new Error(unavailable)
        const auth = JSON.parse(readFileSync(authFile, "utf8")) as {
          OPENAI_API_KEY?: unknown
          tokens?: unknown
        } | null
        if (
          !key ||
          auth?.OPENAI_API_KEY !== key ||
          auth.tokens != null ||
          fileIdentity(authFile) !== identity
        )
          throw new Error(unavailable)
        this.database
          .prepare(
            `
        UPDATE codex_managed_accounts SET current_revision = ?, epoch = epoch + 1 WHERE id = ?
      `,
          )
          .run(revision, attempt.account_id)
        this.database
          .prepare(
            `
        UPDATE codex_managed_homes SET state = 'ready', api_key_file_identity = ? WHERE revision = ?
      `,
          )
          .run(identity, revision)
      })
      .immediate()
  }

  private pendingAttempt(revision: string, mode: NamedMode): Home {
    const attempt = this.database
      .prepare("SELECT * FROM codex_managed_homes WHERE revision = ? AND state = 'pending'")
      .get(revision) as Home | undefined
    const account = attempt && this.account(attempt.account_id)
    if (
      !attempt ||
      !account ||
      account.auth_mode !== mode ||
      (mode === "api-key" && account.current_revision) ||
      account.removed ||
      account.epoch !== attempt.expected_epoch
    )
      throw new Error(unavailable)
    return attempt
  }

  private checkAttempt(attempt: Home, mode: NamedMode, requireAuth = true): string {
    const current = this.pendingAttempt(attempt.revision, mode)
    if (
      current.account_id !== attempt.account_id ||
      current.expected_epoch !== attempt.expected_epoch ||
      current.root_identity !== attempt.root_identity ||
      current.home_identity !== attempt.home_identity
    )
      throw new Error(unavailable)
    return this.checkedHome(attempt.revision, "pending", attempt.account_id, requireAuth)
  }

  abandon(revision: string) {
    this.database
      .prepare(
        "UPDATE codex_managed_homes SET state = 'cleanup' WHERE revision = ? AND state = 'pending'",
      )
      .run(revision)
  }

  snapshot(accountId: string): ProviderAccountSnapshot {
    const account = this.active(accountId)
    return {
      provider: "openai",
      accountId,
      authMode: account.auth_mode,
      runtimeTarget: "local",
      credentialRevision: account.current_revision,
    }
  }

  verifyIdentity(
    snapshot: ProviderAccountSnapshot,
    response: unknown,
  ): { workspaceId: string } | null {
    const home = this.resolve(snapshot)
    if (snapshot.authMode === "api-key") return null
    const expected = this.account(snapshot.accountId)?.provider_identity
    if (!expected) return null
    const account = response as AccountRead | null
    const identity = account?.account?.type === "chatgpt" ? providerIdentity(account, home) : null
    if (!identity || identity.digest !== expected) throw new Error(unavailable)
    return { workspaceId: identity.workspaceId }
  }

  resolve(snapshot: ProviderAccountSnapshot): string {
    if (
      snapshot.provider !== "openai" ||
      snapshot.runtimeTarget !== "local" ||
      this.account(snapshot.accountId)?.auth_mode !== snapshot.authMode
    )
      throw new Error(unavailable)
    return this.checkedHome(snapshot.credentialRevision, "ready", snapshot.accountId)
  }

  private status(account: Account): "removed" | "ready" | "unavailable" {
    if (account.removed) return "removed"
    try {
      this.checkedHome(account.current_revision!, "ready", account.id)
      return "ready"
    } catch {
      return "unavailable"
    }
  }

  private account(id: string) {
    return this.database.prepare("SELECT * FROM codex_managed_accounts WHERE id = ?").get(id) as
      Account | undefined
  }

  private active(id: string): Account & { current_revision: string } {
    const account = this.account(id)
    if (!account || account.removed || !account.current_revision) throw new Error(unavailable)
    return { ...account, current_revision: account.current_revision }
  }

  private checkedHome(
    revision: string,
    state: Home["state"],
    accountId: string,
    requireAuth = true,
  ): string {
    try {
      const entry = this.database
        .prepare(
          "SELECT * FROM codex_managed_homes WHERE revision = ? AND state = ? AND account_id = ?",
        )
        .get(revision, state, accountId) as Home | undefined
      const home = this.home(revision)
      if (
        !entry ||
        directoryIdentity(this.root()) !== entry.root_identity ||
        directoryIdentity(home) !== entry.home_identity
      )
        throw new Error(unavailable)
      const config = join(home, "config.toml")
      checkFile(config, 1024)
      if (readFileSync(config, "utf8") !== ownedConfig) throw new Error(unavailable)
      if (!requireAuth) return home
      const authFile = join(home, "auth.json")
      checkFile(authFile, 1024 * 1024)
      if (
        state === "ready" &&
        this.account(accountId)?.auth_mode === "api-key" &&
        fileIdentity(authFile) !== entry.api_key_file_identity
      )
        throw new Error(unavailable)
      return home
    } catch {
      throw new Error(unavailable)
    }
  }

  private root() {
    return join(realpathSync.native(resolve(this.userData)), "codex-managed")
  }

  private home(revision: string) {
    if (!revisionPattern.test(revision)) throw new Error(unavailable)
    return join(this.root(), revision)
  }
}

function accountLabel(label: string): string {
  const checked = label.trim()
  if (checked.length < 1 || checked.length > 80)
    throw new Error("Enter an account name from 1 to 80 characters.")
  return checked
}

function providerIdentity(response: AccountRead, home: string) {
  const userId = response.userId
  if (typeof userId !== "string" || !userId || userId.length > 200) return null
  const auth = JSON.parse(readFileSync(join(home, "auth.json"), "utf8")) as {
    tokens?: { account_id?: unknown }
  } | null
  const workspace = auth?.tokens?.account_id
  if (typeof workspace !== "string" || !workspace || workspace.length > 200) return null
  return {
    workspaceId: workspace,
    digest: createHash("sha256")
      .update(JSON.stringify([userId, workspace]))
      .digest("hex"),
  }
}

function directoryIdentity(directory: string) {
  const stat = lstatSync(directory, { bigint: true })
  if (!stat.isDirectory() || stat.isSymbolicLink() || realpathSync.native(directory) !== directory)
    throw new Error(unavailable)
  if (
    process.platform !== "win32" &&
    (stat.uid !== BigInt(process.getuid!()) || stat.mode & 0o077n)
  )
    throw new Error(unavailable)
  return [stat.dev, stat.ino, stat.birthtimeNs].join(":")
}

function checkFile(file: string, maxBytes: number) {
  const stat = lstatSync(file, { bigint: true })
  if (
    !stat.isFile() ||
    stat.nlink !== 1n ||
    stat.size === 0n ||
    stat.size > BigInt(maxBytes) ||
    realpathSync.native(file) !== file
  )
    throw new Error(unavailable)
  if (
    process.platform !== "win32" &&
    (stat.uid !== BigInt(process.getuid!()) || stat.mode & 0o077n)
  )
    throw new Error(unavailable)
}

function fileIdentity(file: string) {
  const stat = lstatSync(file, { bigint: true })
  return [stat.dev, stat.ino, stat.birthtimeNs, stat.ctimeNs, stat.mtimeNs, stat.size].join(":")
}

export function captureNamedCodexEnvironment(home: string, apiKey = false): NodeJS.ProcessEnv {
  const env = { ...process.env }
  for (const key of Object.keys(env)) {
    if (apiKey && ["OPENAI_BASE_URL", "OPENAI_API_BASE"].includes(key.toUpperCase()))
      delete env[key]
    if (
      ["CODEX_HOME", "CODEX_API_KEY", "CODEX_ACCESS_TOKEN", "OPENAI_API_KEY"].includes(
        key.toUpperCase(),
      )
    )
      delete env[key]
  }
  env.CODEX_HOME = home
  return env
}
