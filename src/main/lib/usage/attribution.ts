import type Database from "better-sqlite3"
import { createHash } from "node:crypto"
import { AGENT_HARNESSES, type AgentHarness } from "../../../shared/harness-types"
import type {
  UsageAttributionSnapshot,
  UsageFactClassification,
  UsageSourceClass,
} from "../../../shared/advanced-usage"
import type { SampleSource, UsageSampleInput } from "./types"
import type { UsageDb } from "./store"
import { stringOrNull } from "./time"
type Sqlite = Database.Database
type Row = Record<string, unknown>

export type ResolvedUsageAttribution = {
  snapshot: UsageAttributionSnapshot
  model: string | null
}

export type UsageAttributionBackfillReport = {
  scanned: number
  attributed: number
  classified: number
  unresolved: number
}

const UNKNOWN_ATTRIBUTION: UsageAttributionSnapshot = {
  state: "unknown",
  harness: null,
  projectId: null,
  projectName: null,
  taskId: null,
  taskName: null,
  chatId: null,
  chatName: null,
  automationId: null,
  automationName: null,
  orchestrationId: null,
  orchestrationName: null,
  runId: null,
}

const HARNESSES = new Set<string>(AGENT_HARNESSES)

export function resolveUsageAttributionFromSqlite(
  sqlite: Sqlite,
  runId: string | null | undefined,
): ResolvedUsageAttribution {
  if (!runId) return { snapshot: { ...UNKNOWN_ATTRIBUTION }, model: null }

  try {
    const run = sqlite
      .prepare(
        `SELECT r.id AS run_id, r.harness, r.model,
                c.id AS chat_id, c.name AS chat_name, c.project_id AS chat_project_id,
                p_chat.name AS chat_project_name,
                t.id AS task_id, t.name AS task_name, t.project_id AS task_project_id,
                p_task.name AS task_project_name
         FROM agent_runs r
         LEFT JOIN chats c ON c.id = r.chat_id
         LEFT JOIN tasks t ON t.id = c.task_id
         LEFT JOIN projects p_chat ON p_chat.id = c.project_id
         LEFT JOIN projects p_task ON p_task.id = t.project_id
         WHERE r.id = ?`,
      )
      .get(runId) as Row | undefined
    if (!run) return { snapshot: { ...UNKNOWN_ATTRIBUTION }, model: null }

    const chatProjectId = stringOrNull(run.chat_project_id)
    const taskProjectId = stringOrNull(run.task_project_id)
    const projectConflict = Boolean(
      chatProjectId && taskProjectId && chatProjectId !== taskProjectId,
    )
    const projectId = projectConflict ? null : (taskProjectId ?? chatProjectId)
    const projectName = projectConflict
      ? null
      : taskProjectId
        ? normalizedName(run.task_project_name)
        : normalizedName(run.chat_project_name)
    const harnessValue = stringOrNull(run.harness)
    const harness =
      harnessValue && HARNESSES.has(harnessValue) ? (harnessValue as AgentHarness) : null
    const automations = distinctIdentityRows(
      sqlite,
      `SELECT a.id, a.name
       FROM automation_executions e
       JOIN automation_occurrences o ON o.id = e.occurrence_id
       JOIN automations a ON a.id = o.automation_id
       WHERE e.run_id = ?
       ORDER BY a.id`,
      runId,
    )
    const orchestrations = distinctIdentityRows(
      sqlite,
      `SELECT o.task_id AS id, t.name
       FROM orchestration_agents a
       JOIN task_orchestrations o ON o.task_id = a.task_id
       LEFT JOIN tasks t ON t.id = o.task_id
       WHERE a.run_id = ?
       ORDER BY o.task_id`,
      runId,
    )
    const automation = automations.length === 1 ? automations[0] : null
    const orchestration = orchestrations.length === 1 ? orchestrations[0] : null

    return {
      snapshot: {
        state: "attributed",
        harness,
        projectId,
        projectName,
        taskId: stringOrNull(run.task_id),
        taskName: normalizedName(run.task_name),
        chatId: stringOrNull(run.chat_id),
        chatName: normalizedName(run.chat_name),
        automationId: automation?.id ?? null,
        automationName: automation?.name ?? null,
        orchestrationId: orchestration?.id ?? null,
        orchestrationName: orchestration?.name ?? null,
        runId,
      },
      model: normalizedName(run.model),
    }
  } catch (error) {
    if (isMissingSchemaError(error)) {
      return { snapshot: { ...UNKNOWN_ATTRIBUTION }, model: null }
    }
    throw error
  }
}

function classifyUsageFact(
  sample: Pick<
    UsageSampleInput,
    | "providerId"
    | "accountTag"
    | "source"
    | "sourceTag"
    | "metricKey"
    | "capturedAt"
    | "windowStart"
    | "windowEnd"
    | "resetAt"
    | "generationId"
    | "runId"
  >,
): UsageFactClassification {
  const sourceClass: UsageSourceClass =
    sample.runId || sample.source === "flapstack-run"
      ? "flapstack-run"
      : sample.source === "external-provider"
        ? "external-provider"
        : "provider-account-total"

  if (sourceClass !== "provider-account-total") {
    return { sourceClass, dedupeStrategy: "exact-fact", dedupeGroupKey: null }
  }

  const windowIdentity = [
    sample.windowStart?.toISOString() ?? "open",
    sample.windowEnd?.toISOString() ?? sample.resetAt?.toISOString() ?? "current",
  ]
  const canonical = JSON.stringify([
    sample.providerId,
    sample.accountTag ?? "",
    sample.sourceTag ?? "",
    sample.metricKey ?? "",
    ...windowIdentity,
  ])
  const digest = createHash("sha256").update(canonical).digest("hex")
  return {
    sourceClass,
    dedupeStrategy: "overlap-group",
    dedupeGroupKey: `provider-account:${digest}`,
  }
}

export function prepareUsageFact(
  db: UsageDb,
  sample: UsageSampleInput,
): ResolvedUsageAttribution & { classification: UsageFactClassification } {
  return {
    ...resolveUsageAttributionFromSqlite(rawClient(db), sample.runId),
    classification: classifyUsageFact(sample),
  }
}

export function backfillUsageAttribution(db: UsageDb): UsageAttributionBackfillReport {
  const sqlite = rawClient(db)
  try {
    const rows = sqlite
      .prepare(
        `SELECT id, provider_id, account_tag, source, source_tag, metric_key, captured_at,
                window_start, window_end, reset_at, generation_id, run_id,
                attribution_state, source_class, dedupe_strategy
         FROM usage_samples
         WHERE source_class = 'unknown'
            OR dedupe_strategy = 'unknown'
            OR (attribution_state = 'unknown' AND run_id IS NOT NULL)
         ORDER BY id`,
      )
      .all() as Row[]
    let attributed = 0
    let classified = 0
    let unresolved = 0

    const updateClassification = sqlite.prepare(
      `UPDATE usage_samples
       SET source_class = CASE WHEN source_class = 'unknown' THEN ? ELSE source_class END,
           dedupe_strategy = CASE WHEN dedupe_strategy = 'unknown' THEN ? ELSE dedupe_strategy END,
           dedupe_group_key = CASE
             WHEN dedupe_strategy = 'unknown' THEN ?
             ELSE dedupe_group_key
           END
       WHERE id = ? AND (source_class = 'unknown' OR dedupe_strategy = 'unknown')`,
    )
    const updateAttribution = sqlite.prepare(
      `UPDATE usage_samples
       SET attribution_state = 'attributed',
           attribution_harness = ?, attribution_project_id = ?, attribution_project_name = ?,
           attribution_task_id = ?, attribution_task_name = ?,
           attribution_chat_id = ?, attribution_chat_name = ?,
           attribution_automation_id = ?, attribution_automation_name = ?,
           attribution_orchestration_id = ?, attribution_orchestration_name = ?,
           attribution_run_id = ?, model = COALESCE(model, ?)
       WHERE id = ? AND attribution_state = 'unknown'`,
    )

    const apply = sqlite.transaction(() => {
      for (const row of rows) {
        const sample = sampleFromRow(row)
        const classification = classifyUsageFact(sample)
        const classificationResult = updateClassification.run(
          classification.sourceClass,
          classification.dedupeStrategy,
          classification.dedupeGroupKey,
          row.id,
        )
        if (classificationResult.changes > 0) classified += 1

        if (row.attribution_state !== "unknown" || !sample.runId) continue
        const resolved = resolveUsageAttributionFromSqlite(sqlite, sample.runId)
        if (resolved.snapshot.state === "unknown") {
          unresolved += 1
          continue
        }
        const snapshot = resolved.snapshot
        const result = updateAttribution.run(
          snapshot.harness,
          snapshot.projectId,
          snapshot.projectName,
          snapshot.taskId,
          snapshot.taskName,
          snapshot.chatId,
          snapshot.chatName,
          snapshot.automationId,
          snapshot.automationName,
          snapshot.orchestrationId,
          snapshot.orchestrationName,
          snapshot.runId,
          resolved.model,
          row.id,
        )
        if (result.changes > 0) attributed += 1
      }
    })
    apply.immediate()
    return { scanned: rows.length, attributed, classified, unresolved }
  } catch (error) {
    if (isMissingSchemaError(error)) {
      return { scanned: 0, attributed: 0, classified: 0, unresolved: 0 }
    }
    throw error
  }
}

function rawClient(db: UsageDb): Sqlite {
  return (db as unknown as { $client: Sqlite }).$client
}

function distinctIdentityRows(sqlite: Sqlite, sql: string, runId: string) {
  const rows = sqlite.prepare(sql).all(runId) as Row[]
  const identities = new Map<string, { id: string; name: string | null }>()
  for (const row of rows) {
    const id = stringOrNull(row.id)
    if (id) identities.set(id, { id, name: normalizedName(row.name) })
  }
  return [...identities.values()]
}

function sampleFromRow(row: Row): UsageSampleInput {
  return {
    providerId: String(row.provider_id) as UsageSampleInput["providerId"],
    accountTag: stringOrNull(row.account_tag),
    source: String(row.source) as SampleSource,
    costQuality: "unknown",
    sourceTag: stringOrNull(row.source_tag),
    metricKey: stringOrNull(row.metric_key),
    capturedAt: dateOrUndefined(row.captured_at),
    windowStart: dateOrNull(row.window_start),
    windowEnd: dateOrNull(row.window_end),
    resetAt: dateOrNull(row.reset_at),
    generationId: stringOrNull(row.generation_id),
    runId: stringOrNull(row.run_id),
  }
}

function normalizedName(value: unknown): string | null {
  const string = stringOrNull(value)?.trim()
  return string ? string.slice(0, 256) : null
}

function dateOrUndefined(value: unknown): Date | undefined {
  return dateOrNull(value) ?? undefined
}

function dateOrNull(value: unknown): Date | null {
  if (value instanceof Date) return value
  if (typeof value !== "number" || !Number.isFinite(value)) return null
  return new Date(value < 10_000_000_000 ? value * 1_000 : value)
}

function isMissingSchemaError(error: unknown): boolean {
  return /no such (table|column)/i.test(error instanceof Error ? error.message : String(error))
}
