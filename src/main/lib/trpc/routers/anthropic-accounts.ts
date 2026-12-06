import { eq, sql } from "drizzle-orm"
import { safeStorage } from "electron"
import { z } from "zod"
import { getAuthManager } from "../../../index"
import { anthropicAccounts, anthropicSettings, claudeCodeCredentials, getDatabase } from "../../db"
import { createId } from "../../db/utils"
import { publicProcedure, router } from "../index"
import { clearClaudeCaches } from "./claude"
import { decryptClaudeCredential, encryptClaudeCredential } from "../../claude-credential-storage"

function encryptToken(token: string): string {
  return encryptClaudeCredential(token, safeStorage)
}

function decryptToken(encrypted: string, migrateLegacy: (encrypted: string) => void): string {
  return decryptClaudeCredential(encrypted, safeStorage, migrateLegacy)
}

export const anthropicAccountsRouter = router({
  list: publicProcedure.query(() => {
    const db = getDatabase()

    try {
      const accounts = db
        .select({
          id: anthropicAccounts.id,
          email: anthropicAccounts.email,
          displayName: anthropicAccounts.displayName,
          connectedAt: anthropicAccounts.connectedAt,
          lastUsedAt: anthropicAccounts.lastUsedAt,
        })
        .from(anthropicAccounts)
        .orderBy(anthropicAccounts.connectedAt)
        .all()

      if (accounts.length > 0) {
        return accounts.map((acc) => ({
          ...acc,
          connectedAt: acc.connectedAt?.toISOString() ?? null,
          lastUsedAt: acc.lastUsedAt?.toISOString() ?? null,
        }))
      }
    } catch {}

    try {
      const legacyCred = db
        .select()
        .from(claudeCodeCredentials)
        .where(eq(claudeCodeCredentials.id, "default"))
        .get()

      if (legacyCred?.oauthToken) {
        return [
          {
            id: "legacy-default",
            email: null,
            displayName: "Anthropic Account",
            connectedAt: legacyCred.connectedAt?.toISOString() ?? null,
            lastUsedAt: null,
          },
        ]
      }
    } catch {}

    return []
  }),

  getActive: publicProcedure.query(() => {
    const db = getDatabase()

    try {
      const settings = db
        .select()
        .from(anthropicSettings)
        .where(eq(anthropicSettings.id, "singleton"))
        .get()

      if (settings?.activeAccountId) {
        const account = db
          .select({
            id: anthropicAccounts.id,
            email: anthropicAccounts.email,
            displayName: anthropicAccounts.displayName,
            connectedAt: anthropicAccounts.connectedAt,
          })
          .from(anthropicAccounts)
          .where(eq(anthropicAccounts.id, settings.activeAccountId))
          .get()

        if (account) {
          return {
            ...account,
            connectedAt: account.connectedAt?.toISOString() ?? null,
          }
        }
      }
    } catch {}

    try {
      const legacyCred = db
        .select()
        .from(claudeCodeCredentials)
        .where(eq(claudeCodeCredentials.id, "default"))
        .get()

      if (legacyCred?.oauthToken) {
        return {
          id: "legacy-default",
          email: null,
          displayName: "Anthropic Account",
          connectedAt: legacyCred.connectedAt?.toISOString() ?? null,
        }
      }
    } catch {}

    return null
  }),

  setActive: publicProcedure.input(z.object({ accountId: z.string() })).mutation(({ input }) => {
    const db = getDatabase()

    const account = db
      .select()
      .from(anthropicAccounts)
      .where(eq(anthropicAccounts.id, input.accountId))
      .get()

    if (!account) {
      throw new Error("Account not found")
    }

    let encryptedToken = account.oauthToken
    decryptToken(account.oauthToken, (oauthToken) => {
      db.update(anthropicAccounts)
        .set({ oauthToken })
        .where(eq(anthropicAccounts.id, account.id))
        .run()
      encryptedToken = oauthToken
    })

    db.insert(anthropicSettings)
      .values({
        id: "singleton",
        activeAccountId: input.accountId,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: anthropicSettings.id,
        set: {
          activeAccountId: input.accountId,
          updatedAt: new Date(),
        },
      })
      .run()

    db.update(anthropicAccounts)
      .set({ lastUsedAt: new Date() })
      .where(eq(anthropicAccounts.id, input.accountId))
      .run()

    db.delete(claudeCodeCredentials).where(eq(claudeCodeCredentials.id, "default")).run()

    db.insert(claudeCodeCredentials)
      .values({
        id: "default",
        oauthToken: encryptedToken,
        connectedAt: new Date(),
      })
      .run()

    clearClaudeCaches()

    console.log(`[AnthropicAccounts] Switched to account: ${input.accountId}`)
    return { success: true }
  }),

  add: publicProcedure
    .input(
      z.object({
        oauthToken: z.string().min(1),
        email: z.string().optional(),
        displayName: z.string().optional(),
      }),
    )
    .mutation(({ input }) => {
      const db = getDatabase()
      const authManager = getAuthManager()
      const user = authManager.getUser()

      const encryptedToken = encryptToken(input.oauthToken)
      const newId = createId()

      db.insert(anthropicAccounts)
        .values({
          id: newId,
          email: input.email ?? null,
          displayName: input.displayName || input.email || "Anthropic Account",
          oauthToken: encryptedToken,
          connectedAt: new Date(),
          desktopUserId: user?.id ?? null,
        })
        .run()

      const countResult = db
        .select({ count: sql<number>`count(*)` })
        .from(anthropicAccounts)
        .get()

      if (countResult?.count === 1) {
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

      console.log(`[AnthropicAccounts] Added new account: ${newId}`)
      return { id: newId, success: true }
    }),

  rename: publicProcedure
    .input(
      z.object({
        accountId: z.string(),
        displayName: z.string().min(1),
      }),
    )
    .mutation(({ input }) => {
      const db = getDatabase()

      const result = db
        .update(anthropicAccounts)
        .set({ displayName: input.displayName })
        .where(eq(anthropicAccounts.id, input.accountId))
        .run()

      if (result.changes === 0) {
        throw new Error("Account not found")
      }

      console.log(
        `[AnthropicAccounts] Renamed account ${input.accountId} to "${input.displayName}"`,
      )
      return { success: true }
    }),

  remove: publicProcedure.input(z.object({ accountId: z.string() })).mutation(({ input }) => {
    const db = getDatabase()

    const activeChanged = db.transaction((tx) => {
      const settings = tx
        .select()
        .from(anthropicSettings)
        .where(eq(anthropicSettings.id, "singleton"))
        .get()

      tx.delete(anthropicAccounts).where(eq(anthropicAccounts.id, input.accountId)).run()

      if (settings?.activeAccountId === input.accountId) {
        const firstRemaining = tx.select().from(anthropicAccounts).limit(1).get()

        tx.delete(claudeCodeCredentials).where(eq(claudeCodeCredentials.id, "default")).run()

        if (firstRemaining) {
          let encryptedToken = firstRemaining.oauthToken
          decryptToken(encryptedToken, (oauthToken) => {
            tx.update(anthropicAccounts)
              .set({ oauthToken })
              .where(eq(anthropicAccounts.id, firstRemaining.id))
              .run()
            encryptedToken = oauthToken
          })
          tx.insert(claudeCodeCredentials)
            .values({
              id: "default",
              oauthToken: encryptedToken,
              connectedAt: new Date(),
            })
            .run()
          tx.update(anthropicSettings)
            .set({
              activeAccountId: firstRemaining.id,
              updatedAt: new Date(),
            })
            .where(eq(anthropicSettings.id, "singleton"))
            .run()
        } else {
          tx.update(anthropicSettings)
            .set({
              activeAccountId: null,
              updatedAt: new Date(),
            })
            .where(eq(anthropicSettings.id, "singleton"))
            .run()
        }
        return true
      }
      return false
    })

    if (activeChanged) clearClaudeCaches()

    console.log(`[AnthropicAccounts] Removed account: ${input.accountId}`)
    return { success: true }
  }),

  hasAccounts: publicProcedure.query(() => {
    const db = getDatabase()
    const countResult = db
      .select({ count: sql<number>`count(*)` })
      .from(anthropicAccounts)
      .get()

    return { hasAccounts: (countResult?.count ?? 0) > 0 }
  }),

  migrateLegacy: publicProcedure.mutation(() => {
    const db = getDatabase()

    const existingAccounts = db
      .select({ count: sql<number>`count(*)` })
      .from(anthropicAccounts)
      .get()

    if ((existingAccounts?.count ?? 0) > 0) {
      return { migrated: false, reason: "accounts_exist" }
    }

    const legacyCred = db
      .select()
      .from(claudeCodeCredentials)
      .where(eq(claudeCodeCredentials.id, "default"))
      .get()

    if (!legacyCred?.oauthToken) {
      return { migrated: false, reason: "no_legacy" }
    }

    let encryptedToken = legacyCred.oauthToken
    decryptToken(legacyCred.oauthToken, (oauthToken) => {
      db.update(claudeCodeCredentials)
        .set({ oauthToken })
        .where(eq(claudeCodeCredentials.id, "default"))
        .run()
      encryptedToken = oauthToken
    })
    const newId = createId()

    db.insert(anthropicAccounts)
      .values({
        id: newId,
        oauthToken: encryptedToken,
        displayName: "Anthropic Account",
        connectedAt: legacyCred.connectedAt,
        desktopUserId: legacyCred.userId,
      })
      .run()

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

    return { migrated: true, accountId: newId }
  }),
})
