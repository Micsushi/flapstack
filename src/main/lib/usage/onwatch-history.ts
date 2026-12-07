import Database from "better-sqlite3"
import { openAppDatabase } from "../db/access"
import { existsSync, statSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { ONWATCH_UNASSIGNED_ACCOUNT } from "../../../shared/advanced-usage"
import { ONWATCH_COST_IMPORT, ONWATCH_QUOTA_IMPORT } from "./source-tags"

import type { UsageProviderId } from "./types"

type SupportedProvider = Extract<UsageProviderId, "codex" | "anthropic">

interface OnWatchHistoryRow {
  snapshotId: number
  capturedAt: string
  metricKey: string
  percentUsed: number
  resetAt: string | null
}

interface OnWatchCostHistoryRow {
  capturedAt: number
  inputTokens: number
  outputTokens: number
  totalTokens: number
  costUsd: number
}

export interface OnWatchHistorySyncResult {
  available: boolean
  imported: number
  sourcePath: string
}

let completedSignature = ""
let lastSyncAttemptAt = 0
let pendingSync: Promise<OnWatchHistorySyncResult> | null = null
let repairedDestination: string | undefined
const SYNC_DEBOUNCE_MS = 60 * 60 * 1_000

function onWatchDatabasePath(): string {
  return process.env.ONWATCH_DB_PATH ?? join(homedir(), ".onwatch", "data", "onwatch.db")
}

function repairImportedProvenance(destinationPath: string) {
  if (repairedDestination === destinationPath) return
  const db = openAppDatabase(destinationPath, { fileMustExist: true })
  try {
    db.transaction(() => {
      db.prepare(
        `UPDATE usage_samples SET account_tag = ?, source_tag = 'onwatch-quota-history',
          source_class = 'external-provider', dedupe_strategy = 'exact-fact', dedupe_group_key = NULL
        WHERE ${ONWATCH_QUOTA_IMPORT} AND (account_tag <> ? OR source_tag = 'personal-oauth' OR source_class <> 'external-provider')`,
      ).run(ONWATCH_UNASSIGNED_ACCOUNT, ONWATCH_UNASSIGNED_ACCOUNT)
      db.prepare(
        `UPDATE usage_samples SET account_tag = ?, window_start = captured_at, window_end = captured_at + 600,
          source_class = 'external-provider', dedupe_strategy = 'exact-fact', dedupe_group_key = NULL
        WHERE ${ONWATCH_COST_IMPORT} AND (account_tag <> ? OR window_start IS NULL OR window_end IS NULL OR source_class <> 'external-provider')`,
      ).run(ONWATCH_UNASSIGNED_ACCOUNT, ONWATCH_UNASSIGNED_ACCOUNT)
    })()
    repairedDestination = destinationPath
  } finally {
    db.close()
  }
}

function readHistoryRows(
  db: Database.Database,
  providerId: SupportedProvider,
): OnWatchHistoryRow[] {
  const snapshotsTable = providerId === "codex" ? "codex_snapshots" : "anthropic_snapshots"
  const quotaTable = providerId === "codex" ? "codex_quota_values" : "anthropic_quota_values"
  return db
    .prepare(
      `SELECT
         snapshots.id AS snapshotId,
         snapshots.captured_at AS capturedAt,
         quotas.quota_name AS metricKey,
         quotas.utilization AS percentUsed,
         quotas.resets_at AS resetAt
       FROM ${snapshotsTable} snapshots
       INNER JOIN ${quotaTable} quotas ON quotas.snapshot_id = snapshots.id
       WHERE quotas.quota_name IN ('five_hour', 'seven_day')
       ORDER BY snapshots.id ASC`,
    )
    .all() as OnWatchHistoryRow[]
}

function readCostHistoryRows(
  db: Database.Database,
  providerId: SupportedProvider,
): OnWatchCostHistoryRow[] {
  const provider = providerId === "codex" ? "openai" : "anthropic"
  return db
    .prepare(
      `SELECT
         CAST(strftime('%s', captured_at) / 600 AS INTEGER) * 600 AS capturedAt,
         SUM(prompt_tokens) AS inputTokens,
         SUM(completion_tokens) AS outputTokens,
         SUM(total_tokens) AS totalTokens,
         SUM(COALESCE(cost_usd, 0)) AS costUsd
       FROM api_integration_usage_events
       WHERE provider = ?
       GROUP BY CAST(strftime('%s', captured_at) / 600 AS INTEGER)
       ORDER BY capturedAt ASC`,
    )
    .all(provider) as OnWatchCostHistoryRow[]
}

function toSqliteTimestamp(value: string | null): number | null {
  if (!value) return null
  const timestamp = Date.parse(value)
  return Number.isFinite(timestamp) ? Math.floor(timestamp / 1_000) : null
}

function syncHistory(destinationPath: string, sourcePath: string): OnWatchHistorySyncResult {
  const source = new Database(sourcePath, { readonly: true, fileMustExist: true })
  const destination = openAppDatabase(destinationPath, { fileMustExist: true })
  destination.pragma("busy_timeout = 5000")

  try {
    const insert = destination.prepare(
      `INSERT INTO usage_samples (
         id, provider_id, account_tag, source, cost_quality, source_tag, metric_key,
         captured_at, currency, percent_used, reset_at, dedupe_key, created_at, source_class, dedupe_strategy
       ) VALUES (
         @id, @providerId, @accountTag, 'external-provider', 'unknown', 'onwatch-quota-history',
         @metricKey, @capturedAt, 'USD', @percentUsed, @resetAt, @dedupeKey, @createdAt, 'external-provider', 'exact-fact'
       )
       ON CONFLICT(dedupe_key) DO NOTHING`,
    )
    const insertCost = destination.prepare(
      `INSERT INTO usage_samples (
         id, provider_id, account_tag, source, cost_quality, source_tag, metric_key,
         captured_at, window_start, window_end, input_tokens, output_tokens, total_tokens,
         cost_usd_estimated_micros, currency, dedupe_key, created_at, source_class, dedupe_strategy
       ) VALUES (
         @id, @providerId, @accountTag, 'external-provider', 'estimated',
         'onwatch-cost-history', 'local-token-cost', @capturedAt, @capturedAt, @capturedAt + 600, @inputTokens,
         @outputTokens, @totalTokens, @costUsdEstimated, 'USD', @dedupeKey, @createdAt, 'external-provider', 'exact-fact'
       )
       ON CONFLICT(dedupe_key) DO UPDATE SET
         captured_at = excluded.captured_at,
         window_start = excluded.window_start,
         window_end = excluded.window_end,
         input_tokens = excluded.input_tokens,
         output_tokens = excluded.output_tokens,
         total_tokens = excluded.total_tokens,
         cost_usd_estimated_micros = excluded.cost_usd_estimated_micros`,
    )
    const now = Math.floor(Date.now() / 1_000)
    let imported = 0
    const importProvider = destination.transaction((providerId: SupportedProvider) => {
      for (const row of readHistoryRows(source, providerId)) {
        const capturedAt = toSqliteTimestamp(row.capturedAt)
        if (capturedAt == null || !Number.isFinite(row.percentUsed)) continue
        const dedupeKey = `onwatch|${providerId}|${row.snapshotId}|${row.metricKey}`
        const result = insert.run({
          id: dedupeKey,
          providerId,
          accountTag: ONWATCH_UNASSIGNED_ACCOUNT,
          metricKey: row.metricKey,
          capturedAt,
          percentUsed: row.percentUsed,
          resetAt: toSqliteTimestamp(row.resetAt),
          dedupeKey,
          createdAt: now,
        })
        imported += result.changes
      }
      for (const row of readCostHistoryRows(source, providerId)) {
        if (!Number.isFinite(row.capturedAt) || !Number.isFinite(row.costUsd)) continue
        const dedupeKey = `onwatch-cost|${providerId}|${row.capturedAt}`
        const result = insertCost.run({
          id: dedupeKey,
          providerId,
          accountTag: ONWATCH_UNASSIGNED_ACCOUNT,
          capturedAt: row.capturedAt,
          inputTokens: row.inputTokens,
          outputTokens: row.outputTokens,
          totalTokens: row.totalTokens,
          costUsdEstimated: Math.round(row.costUsd * 1_000_000),
          dedupeKey,
          createdAt: now,
        })
        imported += result.changes
      }
    })
    importProvider("codex")
    importProvider("anthropic")
    return { available: true, imported, sourcePath }
  } finally {
    destination.close()
    source.close()
  }
}

export async function syncOnWatchUsageHistory(
  destinationPath: string,
): Promise<OnWatchHistorySyncResult> {
  const sourcePath = onWatchDatabasePath()
  if (!existsSync(destinationPath)) {
    return { available: false, imported: 0, sourcePath }
  }
  try {
    repairImportedProvenance(destinationPath)
  } catch {
    return { available: false, imported: 0, sourcePath }
  }
  if (!existsSync(sourcePath)) return { available: false, imported: 0, sourcePath }

  if (pendingSync) return pendingSync
  if (Date.now() - lastSyncAttemptAt < SYNC_DEBOUNCE_MS) {
    return { available: true, imported: 0, sourcePath }
  }

  const stat = statSync(sourcePath)
  const walPath = `${sourcePath}-wal`
  const walStat = existsSync(walPath) ? statSync(walPath) : null
  const signature = `${sourcePath}|${destinationPath}|${stat.size}|${stat.mtimeMs}|${walStat?.size ?? 0}|${walStat?.mtimeMs ?? 0}`
  if (signature === completedSignature) {
    return { available: true, imported: 0, sourcePath }
  }
  lastSyncAttemptAt = Date.now()
  pendingSync = Promise.resolve().then(() => syncHistory(destinationPath, sourcePath))
  try {
    const result = await pendingSync
    completedSignature = signature
    return result
  } catch (error) {
    console.warn(
      `[usage] Could not import local OnWatch history: ${error instanceof Error ? error.message : String(error)}`,
    )
    return { available: false, imported: 0, sourcePath }
  } finally {
    pendingSync = null
  }
}
