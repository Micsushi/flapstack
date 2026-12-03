import {
  AgentProfileChatBindingError,
  AgentProfileChatBindingService,
} from "./agent-profiles/chat-binding"
import { REASONING_EFFORTS, type ReasoningEffort } from "../../shared/model-catalog"
import type Database from "better-sqlite3"
import { drizzle } from "drizzle-orm/better-sqlite3"
import { openAppDatabase } from "./db/access"
import * as dbSchema from "./db/schema"
import { createHash } from "node:crypto"
import { randomUUID } from "node:crypto"
import { AGENT_HARNESSES, type AgentHarness } from "../../shared/harness-types"
import type { ResolvedRuntimeLaunch } from "../../shared/agent-runtime"
import type { CodexThreadVisibility } from "../../shared/codex-thread-visibility"
import type { AgentProfileRuntimeAuthority } from "../../shared/agent-profiles"
import { resolvedLaunchFromSnapshotRow } from "./agent-runtime/snapshot"
import { mcpTargetPermissionAllowed } from "./mcp-control/permission-ceiling"
import type { McpCallerIdentity } from "./mcp-control/types"
import { redactMcpAuditSummary } from "./mcp-control/audit-storage"
import { nowEpochSeconds } from "./db/timestamps"
import { applyAutomaticChatTitle } from "./automatic-chat-title"
import { isUntitledChatName } from "../../shared/chat-title"
import { fallbackChatMetadata } from "../../shared/chat-metadata"
import { claimPendingRunWithinUsageBudget } from "./usage/budgets"
import { createDatabaseLocalModelRunPersistence } from "./harness/local-model-stream"
import {
  orchestrationAgentDefinitionSchema,
  orchestrationPermissionModeSchema,
  type OrchestrationAgentDefinition,
} from "../../shared/agent-orchestration"
import { parseCustomPermissionCapabilities } from "../../shared/permission-capabilities"
import { normalizeChatMode, type ChatMode } from "../../shared/chat-mode"
import { resolveChatModePermission } from "../../shared/chat-mode"
import type { RunPermissionMode } from "../../shared/harness-types"
import { getPermissionPreferences } from "./permissions"
import {
  constructRuntimeSnapshot,
  runtimePermissionSnapshot,
  runtimeSnapshotSqlValues,
} from "./agent-runtime/snapshot"
import {
  crossProviderTaskEnvelopeSchema,
  type CrossProviderTaskEnvelope,
} from "../../shared/runtime-composition"
import { resolveAgentHotlineEnabled } from "../../shared/agent-hotline"
import { readDurableAgentProfileRuntimeAuthority } from "./agent-profiles/runtime-authority"
import { canonicalJson } from "./agent-profiles/values"
import { parseDurableOrchestrationAgentDefinition } from "./agent-orchestration/durable-definition"
import { isSubChatRewinding } from "./sub-chat-rewind-guard"
import type { ProviderAccountSnapshot } from "../../shared/provider-account"
import { providerAccountSnapshotFromRow } from "./provider-accounts/snapshot"

export type QueuedAgentRun = {
  runId: string
  chatId: string
  subChatId: string
  harness: AgentHarness
  prompt: string
  images?: Array<{ base64Data: string; mediaType: string; filename?: string }>
  chatMode?: ChatMode
  hotlineEnabled?: boolean
  model: string | null
  reasoningEffort: ReasoningEffort | null
  permissionMode: string
  customPermissions: string | null
  worktreePath: string | null
  projectPath: string | null
  codexSummaryStyle?: "concise" | "detailed"
  codexThreadVisibility?: CodexThreadVisibility
  interactiveChat?: boolean
  localEndpoint?: string
  requiredLocalToolTiers?: Array<"read" | "project-write" | "shell" | "git" | "network">
  runtimeLaunch?: ResolvedRuntimeLaunch
  profileRuntimeAuthority?: AgentProfileRuntimeAuthority
  profileInstructions?: string
  providerAccount: ProviderAccountSnapshot
  outputSchema?: Record<string, unknown> | null
}

export type AgentRunLauncher = (run: QueuedAgentRun) => Promise<void>

export type AgentRunReconciliationState =
  "running" | "completed" | "cancelled" | "failed" | "uncertain"

export type InterruptedRuntimeRecoveryAuthority = {
  reconcile(run: QueuedAgentRun): Promise<AgentRunReconciliationState>
}

type Row = Record<string, unknown>

export type QueueChatRunResult =
  | { ok: true; runId: string; created: boolean; status: string }
  | { ok: false; code: "stale-target" | "invalid-input" | "permission-denied"; message: string }

/** Queue one durable MCP-owned run without starting a provider process. */
export function queueChatRun(
  db: Database.Database,
  input: {
    chatId: string
    subChatId?: string
    initialPrompt: string
    idempotencyKey: string
    harness?: AgentHarness
    model?: string
    reasoningEffort?: NonNullable<QueuedAgentRun["reasoningEffort"]>
    vaultContextSectionIds?: string[]
  },
  caller?: McpCallerIdentity,
): QueueChatRunResult {
  const chat = db.prepare("SELECT * FROM chats WHERE id = ?").get(input.chatId) as Row | undefined
  if (!chat || chat.archived_at) {
    return { ok: false, code: "stale-target", message: "Chat is missing or archived." }
  }
  const subChat = db
    .prepare(
      "SELECT id, name, messages, mode, harness, permission_mode, worktree_path, model, reasoning_effort FROM sub_chats WHERE chat_id = ? AND (? IS NULL OR id = ?) ORDER BY created_at, id LIMIT 1",
    )
    .get(input.chatId, input.subChatId ?? null, input.subChatId ?? null) as Row | undefined
  if (!subChat) {
    return { ok: false, code: "stale-target", message: "Chat conversation is missing." }
  }
  const turnOverrides =
    caller || input.harness || input.model || input.reasoningEffort
      ? JSON.stringify({
          harness: input.harness,
          model: input.model,
          reasoningEffort: input.reasoningEffort,
        })
      : null
  const promptMessageId = `mcp-${input.idempotencyKey}`
  const vaultSections =
    input.vaultContextSectionIds === undefined ? null : JSON.stringify(input.vaultContextSectionIds)
  const replay = (row: Row): QueueChatRunResult => {
    if (
      row.sub_chat_id !== subChat.id ||
      row.initial_prompt !== input.initialPrompt ||
      (row.turn_overrides ?? "{}") !== (turnOverrides ?? "{}") ||
      row.vault_context_sections !== vaultSections
    )
      return {
        ok: false,
        code: "invalid-input",
        message: "Run request identity was reused with different content or target.",
      }
    return { ok: true, runId: String(row.id), created: false, status: String(row.status) }
  }
  const existing = db
    .prepare(
      "SELECT id, status, sub_chat_id, initial_prompt, vault_context_sections, turn_overrides FROM agent_runs WHERE chat_id = ? AND prompt_message_id = ?",
    )
    .get(input.chatId, promptMessageId) as Row | undefined
  if (existing) {
    return replay(existing)
  }

  const profiles = new AgentProfileChatBindingService(db)
  const binding = profiles.get(input.chatId)
  const profile = binding?.snapshot.capability
  if (
    (input.harness && profile?.harness && input.harness !== profile.harness) ||
    (input.model && profile?.modelPreference && input.model !== profile.modelPreference) ||
    (input.reasoningEffort &&
      profile?.reasoningEffort &&
      input.reasoningEffort !== profile.reasoningEffort)
  ) {
    return {
      ok: false,
      code: "permission-denied",
      message: "This turn conflicts with the bound Agent Profile.",
    }
  }
  const harness = (profile?.harness ??
    input.harness ??
    subChat.harness ??
    chat.harness) as AgentHarness
  if (!AGENT_HARNESSES.includes(harness)) {
    return { ok: false, code: "invalid-input", message: "Chat does not use a launchable harness." }
  }
  if (isSubChatRewinding(String(subChat.id))) {
    return {
      ok: false,
      code: "permission-denied",
      message: "Message history is being rewound; retry after it finishes.",
    }
  }
  const sameHarness = harness === (subChat.harness ?? chat.harness)
  const model =
    input.model ??
    profile?.modelPreference ??
    (sameHarness ? (subChat.model ?? chat.model) : null) ??
    null
  const storedEffort =
    input.reasoningEffort ??
    profile?.reasoningEffort ??
    (sameHarness ? (subChat.reasoning_effort ?? chat.reasoning_effort) : null)
  const reasoningEffort = isReasoningEffort(storedEffort) ? storedEffort : null
  if ((harness === "openrouter" || harness === "nanogpt" || harness === "local") && !model) {
    return { ok: false, code: "invalid-input", message: `${harness} chats require a model.` }
  }

  const runId = stableMcpRunId(input.chatId, input.idempotencyKey)
  const preferences = getPermissionPreferences()
  const requestedPermissionMode = String(
    profile?.permissionMode ??
      subChat.permission_mode ??
      chat.permission_mode ??
      preferences.globalDefault,
  ) as RunPermissionMode
  const permissionMode = resolveChatModePermission(
    normalizeChatMode(typeof subChat.mode === "string" ? subChat.mode : null),
    requestedPermissionMode,
  )
  const customPermissions =
    permissionMode !== "custom"
      ? null
      : profile?.customPermissions
        ? JSON.stringify(profile.customPermissions)
        : typeof chat.custom_permissions === "string"
          ? chat.custom_permissions
          : null
  if (caller && !mcpTargetPermissionAllowed(caller, permissionMode, customPermissions)) {
    return {
      ok: false,
      code: "permission-denied",
      message: "The target run exceeds the caller's permissions.",
    }
  }
  if (permissionMode === "custom" && !customPermissions) {
    return {
      ok: false,
      code: "permission-denied",
      message: "Custom permission settings are missing for this conversation.",
    }
  }
  const transaction = db.transaction(() => {
    const materialized = profiles.materializeForRun({
      chatId: input.chatId,
      runId,
      expectedHarness: harness,
    })
    if ((materialized?.snapshotId ?? null) !== (binding?.snapshot.snapshotId ?? null))
      throw new AgentProfileChatBindingError(
        "run-conflict",
        "The chat's Agent Profile changed before launch.",
      )
    const runtimeSnapshot = constructRuntimeSnapshot(db, {
      chatId: input.chatId,
      harness,
      model: model as string | null,
      controls: {
        modelEffort: reasoningEffort,
        serviceTier: materialized?.launch.serviceTier ?? null,
      },
      permission: runtimePermissionSnapshot(permissionMode, customPermissions),
    })
    db.prepare(
      `UPDATE sub_chats SET run_status = CASE WHEN EXISTS (
      SELECT 1 FROM agent_runs WHERE sub_chat_id = ? AND status = 'running'
    ) THEN 'running' ELSE 'pending' END WHERE id = ?`,
    ).run(subChat.id, subChat.id)
    db.prepare(
      `INSERT INTO agent_runs (
        id, chat_id, sub_chat_id, harness, model, reasoning_effort, turn_overrides, permission_mode, custom_permissions,
        worktree_path, prompt_message_id, initial_prompt, vault_context_sections,
        runtime_snapshot_version, runtime_preference, runtime_preference_source, resolved_runtime,
        runtime_adapter_version, runtime_protocol_version, runtime_capability_snapshot,
        runtime_control_snapshot, provider_account_id, provider_auth_mode,
        provider_runtime_target, provider_credential_revision, status, started_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
    ).run(
      runId,
      input.chatId,
      subChat.id,
      harness,
      model,
      reasoningEffort,
      turnOverrides,
      permissionMode,
      customPermissions,
      subChat.worktree_path ?? chat.worktree_path ?? null,
      promptMessageId,
      input.initialPrompt,
      vaultSections,
      ...runtimeSnapshotSqlValues(runtimeSnapshot),
      nowEpochSeconds(),
    )
    if (
      isUntitledChatName(chat.name as string | null) &&
      isUntitledChatName(subChat.name as string | null)
    ) {
      const { title } = fallbackChatMetadata(input.initialPrompt, "concise")
      if (!isUntitledChatName(title)) {
        applyAutomaticChatTitle(db, {
          parentChatId: input.chatId,
          subChatId: String(subChat.id),
          name: title,
        })
      }
    }
  })
  try {
    transaction.immediate()
  } catch (error) {
    const raced = db
      .prepare(
        "SELECT id, status, sub_chat_id, initial_prompt, vault_context_sections, turn_overrides FROM agent_runs WHERE id = ? AND chat_id = ?",
      )
      .get(runId, input.chatId) as Row | undefined
    if (raced) {
      return replay(raced)
    }
    if (error instanceof AgentProfileChatBindingError)
      return { ok: false, code: "permission-denied", message: error.message }
    throw error
  }
  return { ok: true, runId, created: true, status: "pending" }
}

function stableMcpRunId(chatId: string, idempotencyKey: string): string {
  const value = createHash("sha256")
    .update("flapstack-mcp-run\0")
    .update(chatId)
    .update("\0")
    .update(idempotencyKey)
    .digest("hex")
    .slice(0, 32)
  return `${value.slice(0, 8)}-${value.slice(8, 12)}-4${value.slice(13, 16)}-a${value.slice(17, 20)}-${value.slice(20)}`
}

/** Projects durable run truth without invoking a provider authority. */
export function loadAgentRunReconciliationState(
  databasePath: string,
  runId: string,
): AgentRunReconciliationState {
  const db = openAppDatabase(databasePath)
  db.pragma("foreign_keys = ON")
  db.pragma("busy_timeout = 5000")
  try {
    const row = db.prepare("SELECT status FROM agent_runs WHERE id = ?").get(runId) as
      { status: string } | undefined
    if (!row) return "uncertain"
    if (row.status === "running") return "running"
    if (row.status === "success") return "completed"
    if (row.status === "cancelled") return "cancelled"
    if (row.status === "failure") return "failed"
    return "uncertain"
  } finally {
    db.close()
  }
}

/** Loads one still-running durable launch by identity without resolving or replaying it. */
export function loadRunningAgentRun(databasePath: string, runId: string): QueuedAgentRun | null {
  const db = openAppDatabase(databasePath)
  db.pragma("foreign_keys = ON")
  db.pragma("busy_timeout = 5000")
  try {
    const runtimeProjection = runtimeSnapshotProjection(db)
    const row = db
      .prepare(
        `SELECT r.id, r.chat_id, r.sub_chat_id, r.harness, r.model, r.permission_mode,
          r.custom_permissions, ${runtimeProjection}, r.worktree_path, r.prompt_message_id,
          r.initial_prompt, s.messages, s.mode chat_mode, c.project_id, p.path project_path,
          oa.definition orchestration_definition,
          rca.task_envelope runtime_composition_task_envelope
         FROM agent_runs r
         JOIN chats c ON c.id = r.chat_id
         JOIN sub_chats s ON s.id = r.sub_chat_id
         LEFT JOIN projects p ON p.id = c.project_id
         LEFT JOIN orchestration_agents oa ON oa.run_id = r.id
         LEFT JOIN runtime_composition_attempts rca ON rca.run_id = r.id
         WHERE r.id = ? AND r.status = 'running' AND r.completed_at IS NULL`,
      )
      .get(runId) as Row | undefined
    return row ? queuedRun(db, row) : null
  } finally {
    db.close()
  }
}

/** Native MCP can requeue. Direct Runtime intent must reconcile and never replay. */
export async function recoverInterruptedMcpRuns(
  databasePath: string,
  authority?: InterruptedRuntimeRecoveryAuthority,
): Promise<number> {
  const db = openAppDatabase(databasePath)
  db.pragma("foreign_keys = ON")
  db.pragma("busy_timeout = 5000")
  try {
    const runtimeProjection = runtimeSnapshotProjection(db)
    const now = nowEpochSeconds()
    createDatabaseLocalModelRunPersistence(drizzle(db, { schema: dbSchema })).recoverAbandoned(
      new Date(now * 1_000),
    )
    const runs = db
      .prepare(
        `SELECT r.id, r.chat_id, r.sub_chat_id, r.harness, r.model, r.permission_mode,
          r.custom_permissions, ${runtimeProjection}, r.worktree_path, r.prompt_message_id,
          r.initial_prompt, s.messages, s.mode chat_mode, c.project_id, p.path project_path,
          oa.definition orchestration_definition,
          rca.task_envelope runtime_composition_task_envelope
         FROM agent_runs r
         JOIN chats c ON c.id = r.chat_id
         JOIN sub_chats s ON s.id = r.sub_chat_id
         LEFT JOIN projects p ON p.id = c.project_id
         LEFT JOIN orchestration_agents oa ON oa.run_id = r.id
         LEFT JOIN runtime_composition_attempts rca ON rca.run_id = r.id
         WHERE r.status = 'running' AND r.completed_at IS NULL`,
      )
      .all() as Row[]
    const direct: QueuedAgentRun[] = []
    const workerRuns = new Set<string>()
    const affectedSubChats = new Set<string>()
    let recovered = 0
    const recover = db.transaction(() => {
      for (const run of runs) {
        affectedSubChats.add(String(run.sub_chat_id))
        const isMcp =
          typeof run.prompt_message_id === "string" && run.prompt_message_id.startsWith("mcp-")
        const runtime = String(run.resolved_runtime ?? "flapstack-native")
        if (run.harness === "local") {
          db.prepare("UPDATE agent_runs SET status = 'failure', completed_at = ? WHERE id = ?").run(
            now,
            run.id,
          )
        } else if (runtime === "codex" || runtime === "claude-code") {
          try {
            const queued = queuedRun(db, run)
            if (!queued) throw new Error("Interrupted direct Runtime has no durable prompt.")
            direct.push(queued)
            if (
              hasUnfinishedWorkers(db, queued.runId) ||
              db
                .prepare(
                  `SELECT 1 FROM chats WHERE (id = ? AND parent_run_id IS NOT NULL)
               OR (parent_run_id = ? AND id IN (SELECT chat_id FROM agent_runs WHERE status = 'running'))`,
                )
                .get(queued.chatId, queued.runId)
            )
              workerRuns.add(queued.runId)
          } catch {
            markFailed(db, String(run.id), String(run.sub_chat_id))
          }
        } else if (isMcp && runtime === "flapstack-native") {
          db.prepare("UPDATE agent_runs SET status = 'pending' WHERE id = ?").run(run.id)
          recovered += 1
        } else {
          db.prepare(
            "UPDATE agent_runs SET status = 'cancelled', completed_at = ? WHERE id = ?",
          ).run(now, run.id)
        }
      }

      for (const subChatId of affectedSubChats) {
        db.prepare(
          `UPDATE sub_chats SET run_status = COALESCE((
             SELECT status FROM agent_runs
             WHERE sub_chat_id = ? AND status IN ('pending','running')
             ORDER BY CASE WHEN status = 'running' THEN 0 ELSE 1 END, started_at, id
             LIMIT 1
           ), (
             SELECT status FROM agent_runs
             WHERE sub_chat_id = ?
             ORDER BY started_at DESC, id DESC
             LIMIT 1
           ), run_status), updated_at = ? WHERE id = ?`,
        ).run(subChatId, subChatId, now, subChatId)
      }
    })
    recover.immediate()
    for (const run of direct) {
      const workerInterrupted =
        workerRuns.has(run.runId) &&
        !db
          .prepare(
            "SELECT 1 FROM agent_activity_events WHERE run_id=? AND kind='lifecycle' AND phase IN ('failed','cancelled') LIMIT 1",
          )
          .get(run.runId)
      let state: AgentRunReconciliationState = "uncertain"
      try {
        state = authority ? await authority.reconcile(run) : "uncertain"
      } catch {
        state = "uncertain"
      }
      if (workerInterrupted && ["uncertain", "failed", "cancelled"].includes(state))
        projectTerminalRun(db, run.runId, run.subChatId, "interrupted")
      else if (state === "uncertain" || state === "failed") markFailed(db, run.runId, run.subChatId)
      else if (state === "completed") projectTerminalRun(db, run.runId, run.subChatId, "success")
      else if (state === "cancelled") projectTerminalRun(db, run.runId, run.subChatId, "cancelled")
    }
    return recovered
  } finally {
    db.close()
  }
}

/**
 * Claims and starts durable pending runs through the app's existing harness
 * launch path. Claiming is atomic, so repeated polls and app restarts cannot
 * start the same run twice.
 */
export async function drainPendingMcpRuns(
  databasePath: string,
  launch: AgentRunLauncher,
  options: { waitForCompletion?: boolean } = {},
): Promise<number> {
  const db = openAppDatabase(databasePath)
  db.pragma("foreign_keys = ON")
  db.pragma("busy_timeout = 5000")
  let started = 0
  const launches: Promise<void>[] = []
  try {
    const runtimeProjection = runtimeSnapshotProjection(db)
    const pending = db
      .prepare(
        `SELECT r.id, r.chat_id, r.sub_chat_id, r.harness, r.model, r.permission_mode,
          r.custom_permissions, ${runtimeProjection},
          r.worktree_path, r.prompt_message_id, r.initial_prompt, s.messages, s.mode chat_mode,
          c.project_id, p.path project_path,
          oa.definition orchestration_definition,
          rca.task_envelope runtime_composition_task_envelope
         FROM agent_runs r
         JOIN chats c ON c.id = r.chat_id
         JOIN sub_chats s ON s.id = r.sub_chat_id
         LEFT JOIN projects p ON p.id = c.project_id
         LEFT JOIN orchestration_agents oa ON oa.run_id = r.id
         LEFT JOIN runtime_composition_attempts rca ON rca.run_id = r.id
         WHERE r.status = 'pending' AND r.prompt_message_id LIKE 'mcp-%'
           AND NOT EXISTS (
             SELECT 1 FROM orchestration_transition_events workflow_owner
             WHERE workflow_owner.run_id = r.id
               AND workflow_owner.dedup_key LIKE 'workflow-materialized:%'
           )
           AND NOT EXISTS (
             SELECT 1 FROM agent_runs active
             WHERE active.sub_chat_id = r.sub_chat_id
               AND active.status = 'running'
           )
           AND NOT EXISTS (
             SELECT 1 FROM agent_runs earlier
             WHERE earlier.sub_chat_id = r.sub_chat_id
               AND earlier.status = 'pending'
               AND earlier.prompt_message_id LIKE 'mcp-%'
               AND (earlier.started_at < r.started_at OR
                    (earlier.started_at = r.started_at AND earlier.rowid < r.rowid))
           )
         ORDER BY r.started_at, r.rowid`,
      )
      .all() as Row[]

    for (const row of pending) {
      let run: QueuedAgentRun | null = null
      try {
        run = queuedRun(db, row)
      } catch (error) {
        markFailed(db, String(row.id), String(row.sub_chat_id))
        appendCorruptLaunchAudit(db, row, error)
        continue
      }
      if (!run) {
        markFailed(db, String(row.id), String(row.sub_chat_id))
        continue
      }
      const claimed = claimPendingRunWithinUsageBudget(db, String(row.id))
      if (!claimed.claimed) continue
      if (
        run.runtimeLaunch &&
        (run.runtimeLaunch.resolvedRuntime !== "flapstack-native" || run.harness === "antigravity")
      ) {
        // Persist at launch, not enqueue: an active provider owns its transcript until it finishes.
        const conversation = db
          .prepare("SELECT messages FROM sub_chats WHERE id = ?")
          .get(row.sub_chat_id) as { messages: string }
        let messages: Array<Record<string, unknown>>
        try {
          const parsed: unknown = JSON.parse(conversation.messages)
          if (
            !Array.isArray(parsed) ||
            parsed.some((message) => !message || typeof message !== "object")
          )
            throw new Error("Conversation history is invalid.")
          messages = parsed
        } catch (error) {
          markFailed(db, String(row.id), String(row.sub_chat_id))
          appendCorruptLaunchAudit(db, row, error)
          continue
        }
        if (!messages.some((message) => message.id === row.prompt_message_id)) {
          messages.push({
            id: String(row.prompt_message_id),
            role: "user",
            parts: [{ type: "text", text: run.prompt }],
          })
          db.prepare("UPDATE sub_chats SET messages = ?, updated_at = ? WHERE id = ?").run(
            JSON.stringify(messages),
            nowEpochSeconds(),
            row.sub_chat_id,
          )
        }
      }
      db.prepare("UPDATE sub_chats SET run_status = 'running' WHERE id = ?").run(row.sub_chat_id)
      started += 1
      const launched = launch(run)
        .then(() => recordLaunchOutcome(databasePath, run, "completed"))
        .catch((error: unknown) =>
          recordLaunchOutcome(
            databasePath,
            run,
            "failed",
            error instanceof Error ? error.message : "Harness launch failed.",
          ),
        )
      if (options.waitForCompletion) launches.push(launched)
    }
    if (options.waitForCompletion) await Promise.all(launches)
    return started
  } finally {
    db.close()
  }
}

function appendCorruptLaunchAudit(db: Database.Database, row: Row, error: unknown): void {
  const run: QueuedAgentRun = {
    runId: String(row.id),
    chatId: String(row.chat_id),
    subChatId: String(row.sub_chat_id),
    harness: row.harness as AgentHarness,
    prompt: "[corrupt Runtime snapshot]",
    model: typeof row.model === "string" ? row.model : null,
    reasoningEffort: null,
    permissionMode: String(row.permission_mode),
    customPermissions: null,
    worktreePath: null,
    projectPath: null,
    providerAccount: {
      provider: String(row.harness ?? "unknown"),
      accountId: "legacy-system-default",
      authMode: "legacy",
      runtimeTarget: "local",
      credentialRevision: "legacy",
    },
  }
  appendLaunchAudit(
    db,
    run,
    "failed",
    error instanceof Error ? error.message : "Corrupt Runtime snapshot.",
  )
}

/** @deprecated Use the MCP-specific name; retained for existing callers. */
export const drainPendingAgentRuns = drainPendingMcpRuns

function recordLaunchOutcome(
  databasePath: string,
  run: QueuedAgentRun,
  status: "completed" | "failed",
  error?: string,
): void {
  const db = openAppDatabase(databasePath)
  db.pragma("foreign_keys = ON")
  db.pragma("busy_timeout = 5000")
  try {
    if (status === "failed") markFailed(db, run.runId, run.subChatId)
    appendLaunchAudit(db, run, status, error)
  } finally {
    db.close()
  }
}

function appendLaunchAudit(
  db: Database.Database,
  run: QueuedAgentRun,
  status: "completed" | "failed",
  error?: string,
): void {
  const source = findLaunchAuditSource(db, run.runId)
  if (!source) return
  db.prepare(
    `INSERT INTO mcp_audit_records (
      id, invocation_id, status, caller_chat_id, caller_run_id, tool_name, tier,
      caller_snapshot, chat_snapshot, run_snapshot, input_summary, result_summary, duration_ms,
      created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
  ).run(
    randomUUID(),
    source.invocation_id,
    status,
    source.caller_chat_id,
    source.caller_run_id,
    source.tool_name,
    source.tier,
    source.caller_snapshot,
    source.chat_snapshot,
    redactMcpAuditSummary({ runId: run.runId }),
    source.input_summary,
    redactMcpAuditSummary({
      runId: run.runId,
      outcome: status,
      ...(error
        ? {
            error: {
              byteLength: Buffer.byteLength(error),
              sha256: createHash("sha256").update(error).digest("hex"),
            },
          }
        : {}),
    }),
    nowEpochSeconds(),
  )
}

function findLaunchAuditSource(db: Database.Database, runId: string): Row | undefined {
  const orchestration = db
    .prepare("SELECT task_id FROM orchestration_agents WHERE run_id = ?")
    .get(runId) as Row | undefined
  if (typeof orchestration?.task_id === "string") {
    const contextHash = createHash("sha256").update(orchestration.task_id).digest("hex")
    return db
      .prepare(
        `SELECT invocation_id, caller_chat_id, caller_run_id, tool_name, tier,
          caller_snapshot, chat_snapshot, input_summary
         FROM mcp_audit_records
         WHERE status = 'completed' AND tool_name = 'orchestrate_task'
           AND json_extract(run_snapshot, '$.contextHash') = ?
         ORDER BY created_at DESC, id DESC LIMIT 1`,
      )
      .get(contextHash) as Row | undefined
  }
  return db
    .prepare(
      `SELECT invocation_id, caller_chat_id, caller_run_id, tool_name, tier,
        caller_snapshot, chat_snapshot, input_summary
       FROM mcp_audit_records
       WHERE status = 'completed'
         AND tool_name IN ('launch_run', 'spawn_thread')
         AND (instr(result_summary, ?) > 0 OR instr(result_summary, ?) > 0)
       ORDER BY created_at DESC, id DESC LIMIT 1`,
    )
    .get(createHash("sha256").update(runId).digest("hex"), runId) as Row | undefined
}

function queuedRun(db: Database.Database, row: Row): QueuedAgentRun | null {
  if (!AGENT_HARNESSES.includes(row.harness as AgentHarness)) return null
  const prompt =
    (typeof row.initial_prompt === "string" ? row.initial_prompt.trim() : "") ||
    findPrompt(row.messages, row.prompt_message_id)
  if (!prompt) return null
  const durableDefinition = parseDurableOrchestrationDefinition(row.orchestration_definition)
  const taskEnvelope = parseDurableRuntimeCompositionTaskEnvelope(
    row.runtime_composition_task_envelope,
  )
  const profileAuthority = readDurableAgentProfileRuntimeAuthority(db, String(row.id))
  if (profileAuthority.kind === "invalid") {
    throw new Error("Durable run has invalid frozen Agent Profile provenance.")
  }
  if (
    durableDefinition?.profileRuntimeAuthority &&
    (profileAuthority.kind !== "authority" ||
      canonicalJson(profileAuthority.authority) !==
        canonicalJson(durableDefinition.profileRuntimeAuthority))
  ) {
    throw new Error("Durable run Agent Profile authority does not match its frozen snapshot.")
  }
  const regularProfile =
    profileAuthority.kind === "authority" &&
    db.prepare("SELECT 1 FROM agent_profile_run_bindings WHERE run_id=?").get(row.id)
      ? new AgentProfileChatBindingService(db).materializeForRun({
          chatId: String(row.chat_id),
          runId: String(row.id),
          expectedHarness: String(row.harness),
        })
      : null
  const localInputs = validateDurableLocalLaunchInputs(row, durableDefinition)
  return {
    runId: String(row.id),
    chatId: String(row.chat_id),
    subChatId: String(row.sub_chat_id),
    harness: row.harness as AgentHarness,
    prompt,
    chatMode: normalizeChatMode(row.chat_mode),
    hotlineEnabled: resolveAgentHotlineEnabled(parseDurableMessages(row.messages)),
    model: typeof row.model === "string" ? row.model : null,
    reasoningEffort: isReasoningEffort(row.reasoning_effort)
      ? row.reasoning_effort
      : (durableDefinition?.reasoningEffort ?? null),
    permissionMode: String(row.permission_mode),
    customPermissions: typeof row.custom_permissions === "string" ? row.custom_permissions : null,
    worktreePath: typeof row.worktree_path === "string" ? row.worktree_path : null,
    projectPath: typeof row.project_path === "string" ? row.project_path : null,
    ...localInputs,
    ...(regularProfile ? { profileInstructions: regularProfile.instructions } : {}),
    ...(taskEnvelope ? { outputSchema: taskEnvelope.outputSchema } : {}),
    ...(profileAuthority.kind === "authority"
      ? { profileRuntimeAuthority: profileAuthority.authority }
      : {}),
    runtimeLaunch: resolvedLaunchFromSnapshotRow(row),
    providerAccount: providerAccountSnapshotFromRow(row),
  }
}

function parseDurableRuntimeCompositionTaskEnvelope(
  value: unknown,
): CrossProviderTaskEnvelope | null {
  if (value === null || value === undefined) return null
  try {
    if (typeof value !== "string") throw new Error("task envelope is not text")
    return crossProviderTaskEnvelopeSchema.parse(JSON.parse(value))
  } catch {
    throw new Error("Durable Runtime composition task envelope is malformed.")
  }
}

function parseDurableMessages(value: unknown): unknown[] {
  if (typeof value !== "string") return []
  try {
    const parsed = JSON.parse(value) as unknown
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

function parseDurableOrchestrationDefinition(value: unknown): OrchestrationAgentDefinition | null {
  if (value === null || value === undefined) return null
  try {
    if (typeof value !== "string") throw new Error("definition is not text")
    return parseDurableOrchestrationAgentDefinition(value)
  } catch {
    throw new Error("Durable orchestration agent definition is malformed.")
  }
}

function validateDurableLocalLaunchInputs(
  row: Row,
  definition: OrchestrationAgentDefinition | null,
): Pick<QueuedAgentRun, "localEndpoint" | "requiredLocalToolTiers"> {
  if (String(row.harness) !== "local") return {}
  const model = typeof row.model === "string" ? row.model : ""
  if (!model || model !== model.trim() || model.length > 200) {
    throw new Error("Durable local Runtime model identity is invalid.")
  }
  const permission = orchestrationPermissionModeSchema.safeParse(row.permission_mode)
  if (!permission.success) {
    throw new Error("Durable local Runtime permission mode is invalid.")
  }
  const customPermissions = parseDurableCustomPermissions(row.custom_permissions, permission.data)
  if (definition) {
    if (
      definition.harness !== "local" ||
      definition.model !== model ||
      definition.permissionMode !== permission.data ||
      JSON.stringify(definition.customPermissions ?? null) !== JSON.stringify(customPermissions)
    ) {
      throw new Error(
        "Durable local Runtime launch snapshot does not match its orchestration input.",
      )
    }
  }
  return {
    ...(definition?.localEndpoint ? { localEndpoint: definition.localEndpoint } : {}),
    requiredLocalToolTiers: definition?.requiredLocalToolTiers ?? [],
  }
}

function parseDurableCustomPermissions(
  value: unknown,
  permissionMode: OrchestrationAgentDefinition["permissionMode"],
) {
  if (permissionMode !== "custom") {
    if (value !== null && value !== undefined) {
      throw new Error("Durable local Runtime custom permissions are forbidden for this mode.")
    }
    return null
  }
  if (typeof value !== "string") {
    throw new Error("Durable local Runtime custom permissions are missing.")
  }
  try {
    const parsed = parseCustomPermissionCapabilities(JSON.parse(value))
    if (!parsed) throw new Error("custom permissions are invalid")
    return parsed
  } catch {
    throw new Error("Durable local Runtime custom permissions are malformed.")
  }
}

function isReasoningEffort(
  value: unknown,
): value is NonNullable<QueuedAgentRun["reasoningEffort"]> {
  return REASONING_EFFORTS.some((effort) => effort === value)
}

export function findPrompt(messagesValue: unknown, promptMessageId: unknown): string {
  if (typeof messagesValue !== "string" || typeof promptMessageId !== "string") return ""
  try {
    const messages = JSON.parse(messagesValue) as Array<Record<string, unknown>>
    const message = messages.find((candidate) => candidate.id === promptMessageId)
    if (!message || !Array.isArray(message.parts)) return ""
    return message.parts
      .filter((part): part is { type: string; text: string } => {
        return Boolean(
          part &&
          typeof part === "object" &&
          (part as { type?: unknown }).type === "text" &&
          typeof (part as { text?: unknown }).text === "string",
        )
      })
      .map((part) => part.text)
      .join("\n")
      .trim()
  } catch {
    return ""
  }
}

function markFailed(db: Database.Database, runId: string, subChatId: string): void {
  projectTerminalRun(db, runId, subChatId, "failure")
}

function hasUnfinishedWorkers(db: Database.Database, runId: string) {
  return Boolean(
    db
      .prepare(
        `SELECT 1 FROM (
       SELECT json_extract(payload_json, '$.state') AS state,
         row_number() OVER (PARTITION BY json_extract(payload_json, '$.agentId')
           ORDER BY sequence DESC) AS latest
       FROM agent_activity_events WHERE run_id = ? AND kind = 'subagent'
         AND redaction_state = 'none' AND privacy_class IN ('public', 'sensitive')
         AND json_valid(payload_json) AND json_extract(payload_json, '$.agentId') IS NOT NULL
         AND json_extract(payload_json, '$.state') <> 'interacted'
     ) WHERE latest = 1 AND state IN ('pending','pendingInit','running','started','inProgress','spawnAgent')
     LIMIT 1`,
      )
      .get(runId),
  )
}

function projectTerminalRun(
  db: Database.Database,
  runId: string,
  subChatId: string,
  terminal: "success" | "failure" | "cancelled" | "interrupted",
): void {
  const now = nowEpochSeconds()
  const project = () => {
    const transition = db
      .prepare(
        `UPDATE agent_runs SET status = ?, completed_at = COALESCE(completed_at, ?)
         WHERE id = ? AND (
           (status IN ('pending','running') AND completed_at IS NULL)
           OR (? = 'interrupted' AND status IN ('failure','cancelled'))
         )`,
      )
      .run(terminal, now, runId, terminal)
    if (transition.changes === 0) return
    db.prepare(
      `UPDATE sub_chats SET run_status = COALESCE((
         SELECT status FROM agent_runs
         WHERE sub_chat_id = ? AND id <> ? AND status IN ('pending','running')
         ORDER BY CASE WHEN status = 'running' THEN 0 ELSE 1 END, started_at, id
         LIMIT 1
       ), ?), updated_at = ? WHERE id = ?`,
    ).run(subChatId, runId, terminal, now, subChatId)
  }
  if (db.inTransaction) project()
  else db.transaction(project).immediate()
}

function runtimeSnapshotProjection(db: Database.Database): string {
  const columns = db.prepare("PRAGMA table_info(agent_runs)").all() as Array<{ name: string }>
  const accountProjection = columns.some((column) => column.name === "provider_account_id")
    ? "r.provider_account_id, r.provider_auth_mode, r.provider_runtime_target, r.provider_credential_revision"
    : "'legacy-system-default' provider_account_id, 'legacy' provider_auth_mode, 'local' provider_runtime_target, 'legacy' provider_credential_revision"
  if (columns.some((column) => column.name === "runtime_snapshot_version")) {
    return `${columns.some((column) => column.name === "reasoning_effort") ? "r.reasoning_effort" : "NULL reasoning_effort"},
      r.runtime_snapshot_version, r.runtime_preference,
      r.runtime_preference_source, r.resolved_runtime, r.runtime_adapter_version,
      r.runtime_protocol_version, r.runtime_capability_snapshot, r.runtime_control_snapshot,
      ${accountProjection}`
  }
  return `0 runtime_snapshot_version, 'flapstack-native' runtime_preference,
    'legacy' runtime_preference_source, 'flapstack-native' resolved_runtime,
    'legacy-stage3' runtime_adapter_version, 'legacy-stage3' runtime_protocol_version,
    '{}' runtime_capability_snapshot, '{}' runtime_control_snapshot,
    'legacy-system-default' provider_account_id, 'legacy' provider_auth_mode,
    'local' provider_runtime_target, 'legacy' provider_credential_revision`
}
