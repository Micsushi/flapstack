import { eq } from "drizzle-orm"
import {
  anthropicAccounts,
  anthropicSettings,
  claudeCodeCredentials,
  type getDatabase,
} from "../db"

type ClaudeDatabase = ReturnType<typeof getDatabase>

export function readSelectedClaudeAccount(db: ClaudeDatabase) {
  const settings = db
    .select({ accountId: anthropicSettings.activeAccountId })
    .from(anthropicSettings)
    .where(eq(anthropicSettings.id, "singleton"))
    .get()
  if (!settings?.accountId) return null

  const account = db
    .select({
      id: anthropicAccounts.id,
      email: anthropicAccounts.email,
      displayName: anthropicAccounts.displayName,
      connectedAt: anthropicAccounts.connectedAt,
      oauthToken: anthropicAccounts.oauthToken,
    })
    .from(anthropicAccounts)
    .where(eq(anthropicAccounts.id, settings.accountId))
    .get()
  return { id: settings.accountId, account }
}

export function readSelectedClaudeAccountToken(
  db: ClaudeDatabase,
  selection: NonNullable<ReturnType<typeof readSelectedClaudeAccount>>,
  decrypt: (ciphertext: string, migrate: (ciphertext: string) => void) => string,
): string {
  const { account } = selection
  if (!account?.oauthToken)
    throw new Error(
      "Selected Claude account is unavailable; reconnect it or select another account",
    )
  return decrypt(account.oauthToken, (oauthToken) => {
    db.update(anthropicAccounts)
      .set({ oauthToken })
      .where(eq(anthropicAccounts.id, account.id))
      .run()
  })
}

export function resolveClaudeAccountToken(
  db: ClaudeDatabase,
  decrypt: (ciphertext: string, migrate: (ciphertext: string) => void) => string,
  readSystemToken: () => string | null,
): string | null {
  const selection = readSelectedClaudeAccount(db)
  if (selection) return readSelectedClaudeAccountToken(db, selection, decrypt)

  const legacy = db
    .select()
    .from(claudeCodeCredentials)
    .where(eq(claudeCodeCredentials.id, "default"))
    .get()
  if (legacy?.oauthToken) {
    return decrypt(legacy.oauthToken, (oauthToken) => {
      db.update(claudeCodeCredentials)
        .set({ oauthToken })
        .where(eq(claudeCodeCredentials.id, "default"))
        .run()
    })
  }
  return readSystemToken()?.trim() || null
}
