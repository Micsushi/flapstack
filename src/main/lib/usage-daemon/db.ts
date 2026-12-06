import { openAppDatabase } from "../db/access"
import { drizzle } from "drizzle-orm/better-sqlite3"
import { existsSync } from "node:fs"
import * as schema from "../db/schema"
import { backfillUsageAttribution } from "../usage/attribution"
import { applyUsageStorePragmas, type UsageDb } from "../usage/store"

export function resolveSharedDbPath(): string {
  const explicit = process.env.FLAPSTACK_DB_PATH
  if (explicit) return explicit
  throw new Error(
    "FLAPSTACK_DB_PATH is not set; the daemon needs the app's SQLite path to write usage samples.",
  )
}

export function openDaemonDb(): { db: UsageDb; close: () => void } {
  const path = resolveSharedDbPath()
  if (!existsSync(path)) {
    throw new Error(`Shared usage DB not found at ${path}; launch the app once to create it.`)
  }
  const sqlite = openAppDatabase(path)
  applyUsageStorePragmas(sqlite)
  const db = drizzle(sqlite, { schema })
  backfillUsageAttribution(db)
  return { db, close: () => sqlite.close() }
}
