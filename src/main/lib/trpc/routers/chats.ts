import { moveStoredChat } from "../../projects/move-chat"
import { and, desc, eq, inArray, isNotNull, isNull, ne, notExists, or, sql } from "drizzle-orm"
import { createHash } from "node:crypto"
import { app, BrowserWindow, dialog } from "electron"
import * as fs from "fs/promises"
import * as path from "path"
import { simpleGit } from "simple-git"
import { TRPCError } from "@trpc/server"
import { z } from "zod"
import { AGENT_HARNESSES } from "../../../../shared/harness-types"
import { markStoppedChatTurns } from "../../../../shared/stopped-chat-turn"
import { getAuthManager } from "../../../index"
import {
  trackPRCreated,
  trackWorkspaceArchived,
  trackWorkspaceCreated,
  trackWorkspaceDeleted,
} from "../../analytics"
import {
  agentRuns,
  agentProfileChatBindings,
  chats,
  chatTagAssignments,
  chatTags,
  fileChangeManifests,
  getDatabase,
  getDatabasePath,
  getSqliteDatabase,
  projects,
  subChats,
  tasks,
  withDatabaseOperation,
} from "../../db"
import { applyAutomaticChatTags, CHAT_TAG_COLORS, CHAT_TAG_ICONS } from "../../chat-tags"
import { listUndoneRunIds } from "../../run-change-undo"
import { reclaimCheckpointFiles } from "../../checkpoint-file-retention"
import { applyAutomaticAgentChatLabels, listAgentChatLabels } from "../../chat-agent-labels"
import { getChatAssignment, updateChatAssignment } from "../../chat-assignment"
import { updateChatAssignmentSchema } from "../../../../shared/chat-assignment"
import { dismissFailedChatWait, listAgentChatWaits } from "../../chat-waits"
import { restoreCheckpoint } from "../../checkpoints"
import { withSubChatRewindGuard } from "../../sub-chat-rewind-guard"
import {
  codexRewindTargets,
  filterCodexDiscardedMessages,
  rewindCodexToUserMessage,
} from "../../agent-runtime/codex/rewind"
import {
  createWorktreeForChat,
  fetchGitHubPRStatus,
  getWorktreeDiff,
  removeWorktree,
  sanitizeProjectName,
} from "../../git"
import {
  assertRegisteredFilesystemRoot,
  bindFilesystemRootIdentity,
  rebindRegisteredFilesystemRoot,
} from "../../git/security/path-validation"
import { readFileInsideRoot } from "../../path-safety"
import type { WorktreeSetupResult } from "../../git/worktree-config"
import { gitCache } from "../../git/cache"
import { splitUnifiedDiffByFile } from "../../git/diff-parser"
import { readDiffReview } from "../../diff-annotations/review"
import { execWithShellEnv } from "../../git/shell-env"
import { applyRollbackStash } from "../../git/stash"
import { checkInternetConnection, checkOllamaStatus } from "../../ollama"
import {
  generateChatMetadataWithOllama,
  type OllamaMetadataRequestTiming,
} from "../../ollama/chat-metadata"
import { applyAutomaticChatTitle } from "../../automatic-chat-title"
import { repairWorkerReplies } from "../../agent-runtime/worker-replies"
import { isStartupTraceEnabled } from "../../startup-trace"
import { terminalManager } from "../../terminal/manager"
import {
  getDetachedChatCheckoutPath,
  getResolvedWorktreeStatus,
  isDetachedChatCheckoutPath,
  listWorktreeOptions,
  resolveDefaultWorktree,
  validateCustomWorktreePath,
} from "../../worktree-resolver"
import { publicProcedure, router } from "../index"
import { ensureTaskPrimaryWorktree } from "./tasks"
import { deleteVoiceHistoryForChat } from "../../speech/history"
import { getNextChatForkName } from "../../chat-fork-name"
import { formatChatHandoff } from "../../chat-handoff"
import { getPermissionPreferences } from "../../permissions"
import { omitHiddenFileContentFromMessage } from "../../../../shared/chat-visible-content"
import {
  agentRuntimePreferenceSchema,
  type AgentRuntimePreference,
} from "../../../../shared/agent-runtime"
import { customPermissionCapabilitiesSchema } from "../../../../shared/permission-capabilities"
import { createRuntimeChatLifecycleService } from "../../agent-runtime/chat-lifecycle"
import { CrossProviderDelegationService } from "../../agent-runtime/cross-provider-delegation"
import { getMainRuntimeLaunchService } from "../../main-run-launcher"
import { CHAT_MODES } from "../../../../shared/chat-mode"
import { ensureGlobalChatRuntimePath } from "../../global-chat-runtime"
import { mergeRuntimeMessages } from "../../agent-runtime/message-merge"
import {
  AGENT_PROFILE_LAUNCH_BLOCKING_CONFLICT_CODES,
  agentProfileVersionRefSchema,
} from "../../../../shared/agent-profiles"
import { AgentProfileChatBindingService } from "../../agent-profiles/chat-binding"
import {
  CHAT_TITLE_STYLES,
  KEEP_CHAT_TITLE,
  fallbackChatMetadata,
  fallbackChatTitleSuggestion,
  inferHighConfidenceChatTags,
} from "../../../../shared/chat-metadata"

const newChatPermissionModeSchema = z.enum([
  "read-only",
  "ask-before-edits",
  "auto-edit-project-only",
  "full-access",
])
const chatTagColorSchema = z.enum(CHAT_TAG_COLORS)
const chatTagIconSchema = z.enum(CHAT_TAG_ICONS)

async function stopChatTerminals(chat: { id: string; branch: string | null }): Promise<void> {
  if (!chat.branch) return
  try {
    const result = await terminalManager.killByWorkspaceId(chat.id)
    if (result.failed > 0) throw new Error(`${result.failed} terminal stop(s) remain unconfirmed`)
  } catch (cause) {
    throw new TRPCError({
      code: "CONFLICT",
      message:
        "Terminal cleanup did not complete. The chat remains available; retry the operation.",
      cause,
    })
  }
}

function normalizedTagName(name: string) {
  const clean = name.trim().replace(/\s+/g, " ")
  if (!clean) throw new Error("Tag name is required")
  return { name: clean, normalizedName: clean.toLocaleLowerCase() }
}

const runtimeDelegationInputSchema = z.object({
  sourceChatId: z.string().trim().min(1).max(200),
  targetHarness: z.enum(AGENT_HARNESSES),
  targetModel: z.string().trim().min(1).max(240),
  preference: agentRuntimePreferenceSchema,
  requestId: z.string().trim().min(8).max(200),
  name: z.string().trim().min(1).max(200).optional(),
  objective: z.string().trim().min(1).max(100_000),
  selectedMessageIds: z.array(z.string().trim().min(1).max(512)).max(1_000).optional(),
  selectedFileRefs: z.array(z.string().trim().min(1).max(512)).max(1_000).optional(),
  selectedArtifactRefs: z.array(z.string().trim().min(1).max(512)).max(1_000).optional(),
  requiredCapabilities: z.array(z.string().trim().min(1).max(512)).max(100).optional(),
  outputSchema: z.record(z.string(), z.unknown()).nullable().optional(),
  priorAttemptId: z.string().trim().min(1).max(512).nullable().optional(),
  deadline: z.string().datetime().nullable().optional(),
  confirmedPreviewDigest: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  authorityRestrictions: z
    .object({
      permissionMode: z
        .enum(["read-only", "ask-before-edits", "auto-edit-project-only", "full-access", "custom"])
        .optional(),
      customPermissions: customPermissionCapabilitiesSchema.nullable().optional(),
      allowedToolTiers: z
        .array(z.enum(["read", "project-write", "shell", "git", "network"]))
        .max(5)
        .optional(),
      network: z.boolean().optional(),
      maxDescendantDepth: z.number().int().min(0).max(64).optional(),
      tokenBudget: z.number().int().positive().nullable().optional(),
      costBudgetMicros: z.number().int().nonnegative().nullable().optional(),
    })
    .strict()
    .optional(),
})

function runtimeDelegationService() {
  const databasePath = getDatabasePath()
  return new CrossProviderDelegationService(databasePath, getMainRuntimeLaunchService(databasePath))
}

async function probedRuntimePreferenceLifecycle(input: {
  chatId: string
  preference: AgentRuntimePreference
}) {
  const database = getDatabase()
  const identity = createRuntimeChatLifecycleService(database).preferenceIdentity(input)
  const probe = await getMainRuntimeLaunchService(getDatabasePath()).probe(
    identity.runtime,
    identity.harness,
  )
  return createRuntimeChatLifecycleService(database, (harness, runtime) =>
    harness === identity.harness && runtime === identity.runtime ? probe : null,
  )
}

async function probedRuntimeLifecycle(
  input: Parameters<ReturnType<typeof createRuntimeChatLifecycleService>["targetIdentity"]>[0],
) {
  const database = getDatabase()
  const identity = createRuntimeChatLifecycleService(database).targetIdentity(input)
  const probe = await getMainRuntimeLaunchService(getDatabasePath()).probe(
    identity.runtime,
    identity.harness,
  )
  return {
    lifecycle: createRuntimeChatLifecycleService(database, (harness, runtime) =>
      harness === identity.harness && runtime === identity.runtime ? probe : null,
    ),
    probe,
  }
}

type CheckoutRepairResult =
  | {
      status: "repaired"
      path: string
      branch: string | null
      repairedChatIds: string[]
      detached: boolean
    }
  | { status: "cancelled" }

async function persistChatCheckout(input: {
  chatId: string
  requestedPath: string
  repairMatchingChats: boolean
  matchingPath?: string | null
}): Promise<CheckoutRepairResult> {
  const db = getDatabase()
  const chat = db.select().from(chats).where(eq(chats.id, input.chatId)).get()
  if (!chat) throw new Error("Chat not found")

  const target = await validateCustomWorktreePath(input.requestedPath)
  if (!target.valid) throw new Error(target.error)

  bindFilesystemRootIdentity(target.path)

  let affected = [{ id: chat.id }]
  const matchingPath = input.matchingPath?.trim() || chat.worktreePath
  if (input.repairMatchingChats && chat.projectId && matchingPath) {
    const matching = db
      .select({ id: chats.id })
      .from(chats)
      .where(and(eq(chats.projectId, chat.projectId), eq(chats.worktreePath, matchingPath)))
      .all()
    affected = [{ id: chat.id }, ...matching.filter((candidate) => candidate.id !== chat.id)]
  }

  const repairedChatIds = affected.map((row) => row.id)
  if (repairedChatIds.length === 0) repairedChatIds.push(chat.id)
  const updatedAt = new Date()

  db.transaction((tx) => {
    tx.update(chats)
      .set({
        worktreePath: target.path,
        branch: target.branch,
        baseBranch: null,
        updatedAt,
      })
      .where(inArray(chats.id, repairedChatIds))
      .run()

    const staleSubChatPathCondition = matchingPath
      ? or(isNull(subChats.worktreePath), eq(subChats.worktreePath, matchingPath))
      : isNull(subChats.worktreePath)
    tx.update(subChats)
      .set({ worktreePath: target.path, updatedAt })
      .where(and(inArray(subChats.chatId, repairedChatIds), staleSubChatPathCondition))
      .run()
  })

  return {
    status: "repaired",
    path: target.path,
    branch: target.branch,
    repairedChatIds,
    detached: isDetachedChatCheckoutPath(target.path),
  }
}

async function ensureDetachedChatCheckout(chatId: string): Promise<string> {
  const checkoutPath = getDetachedChatCheckoutPath(chatId)
  await fs.mkdir(checkoutPath, { recursive: true })
  const git = simpleGit(checkoutPath)
  if (!(await git.checkIsRepo())) await git.init()
  return checkoutPath
}

type WorktreeSetupFailurePayload = {
  kind: "create-failed" | "setup-failed"
  message: string
  projectId: string
}

function sendWorktreeSetupFailure(
  windowId: number | null,
  payload: WorktreeSetupFailurePayload,
): void {
  const targets: BrowserWindow[] = []

  if (windowId !== null) {
    const window = BrowserWindow.fromId(windowId)
    if (window && !window.isDestroyed()) {
      targets.push(window)
    }
  }

  if (targets.length === 0) {
    targets.push(...BrowserWindow.getAllWindows())
  }

  for (const window of targets) {
    if (window.isDestroyed()) continue
    window.webContents.send("worktree:setup-failed", payload)
  }
}

/**
 * Generate commit message using local Ollama model
 * Used for commit message generation in offline mode
 * @param diff - The diff text
 * @param fileCount - Number of files changed
 * @param additions - Lines added
 * @param deletions - Lines deleted
 * @param model - Optional model to use (if not provided, uses recommended model)
 */
async function generateCommitMessageWithOllama(
  diff: string,
  fileCount: number,
  additions: number,
  deletions: number,
  model?: string | null,
): Promise<string | null> {
  try {
    const ollamaStatus = await checkOllamaStatus()
    if (!ollamaStatus.available) {
      return null
    }

    const modelToUse = model || ollamaStatus.recommendedModel || ollamaStatus.models[0]
    if (!modelToUse) {
      console.error("[Ollama] No model available")
      return null
    }

    const prompt = `Generate a conventional commit message for these changes. Use format: type: short description

Types: feat (new feature), fix (bug fix), docs, style, refactor, test, chore

Changes: ${fileCount} files, +${additions}/-${deletions} lines

Diff (truncated):
${diff.slice(0, 3000)}

Commit message:`

    const response = await fetch("http://localhost:11434/api/generate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: modelToUse,
        prompt,
        stream: false,
        options: {
          temperature: 0.3,
          num_predict: 50,
        },
      }),
    })

    if (!response.ok) {
      console.error("[Ollama] Generate commit message failed:", response.status)
      return null
    }

    const data = await response.json()
    const result = data.response?.trim()
    if (result) {
      const firstLine = result.split("\n")[0]?.trim()
      if (firstLine && firstLine.length > 0 && firstLine.length < 100) {
        return firstLine
      }
    }
    return null
  } catch (error) {
    console.error("[Ollama] Generate commit message error:", error)
    return null
  }
}

async function filesystemEntryExists(filePath: string): Promise<boolean> {
  try {
    await fs.lstat(filePath)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false
    throw error
  }
}

function assertExpectedDiffWorktree(
  actualPath: string | null | undefined,
  expectedPath: string | undefined,
) {
  if (expectedPath !== undefined && actualPath !== expectedPath) {
    throw new TRPCError({
      code: "CONFLICT",
      message: "The chat worktree changed. Refresh the chat and try again.",
    })
  }
}

const diffWorktreeInput = z.object({
  chatId: z.string(),
  expectedWorktreePath: z.string().optional(),
})

export const chatsRouter = router({
  list: publicProcedure
    .input(
      z.object({
        projectId: z.string().optional(),
        taskId: z.string().optional(),
        scope: z.enum(["global", "project", "task"]).optional(),
      }),
    )
    .query(({ input }) => {
      const db = getDatabase()
      const conditions = [isNull(chats.archivedAt)]
      if (input.projectId) conditions.push(eq(chats.projectId, input.projectId))
      if (input.taskId) conditions.push(eq(chats.taskId, input.taskId))
      if (input.scope) conditions.push(eq(chats.scope, input.scope))

      return db
        .select()
        .from(chats)
        .where(and(...conditions))
        .orderBy(desc(chats.pinnedAt), desc(chats.updatedAt))
        .all()
    }),

  listArchived: publicProcedure
    .input(
      z.object({
        projectId: z.string().optional(),
        taskId: z.string().optional(),
        scope: z.enum(["global", "project", "task"]).optional(),
      }),
    )
    .query(({ input }) => {
      const db = getDatabase()
      const conditions = [isNotNull(chats.archivedAt)]
      if (input.projectId) conditions.push(eq(chats.projectId, input.projectId))
      if (input.taskId) conditions.push(eq(chats.taskId, input.taskId))
      if (input.scope) conditions.push(eq(chats.scope, input.scope))
      return db
        .select()
        .from(chats)
        .where(and(...conditions))
        .orderBy(desc(chats.archivedAt))
        .all()
    }),

  archiveSummary: publicProcedure.query(() => {
    const db = getDatabase()
    const chatCount = Number(
      db
        .select({ value: sql<number>`count(*)` })
        .from(chats)
        .where(isNotNull(chats.archivedAt))
        .get()?.value ?? 0,
    )
    const projectCount = Number(
      db
        .select({ value: sql<number>`count(*)` })
        .from(projects)
        .where(isNotNull(projects.archivedAt))
        .get()?.value ?? 0,
    )
    const taskCount = Number(
      db
        .select({ value: sql<number>`count(*)` })
        .from(tasks)
        .where(isNotNull(tasks.archivedAt))
        .get()?.value ?? 0,
    )
    return { chatCount, projectCount, taskCount, total: chatCount + projectCount + taskCount }
  }),

  listTags: publicProcedure.query(() => {
    return getDatabase().select().from(chatTags).orderBy(chatTags.normalizedName).all()
  }),

  listTagAssignments: publicProcedure.query(() => {
    return getDatabase()
      .select({ chatId: chatTagAssignments.chatId, tag: chatTags })
      .from(chatTagAssignments)
      .innerJoin(chatTags, eq(chatTagAssignments.tagId, chatTags.id))
      .orderBy(chatTags.normalizedName, chatTags.id)
      .all()
  }),

  getAssignment: publicProcedure
    .input(z.object({ subChatId: z.string().min(1).max(200) }).strict())
    .query(({ input }) => getChatAssignment(getSqliteDatabase(), input.subChatId)),

  updateAssignment: publicProcedure
    .input(updateChatAssignmentSchema)
    .mutation(({ input }) => updateChatAssignment(getSqliteDatabase(), input)),

  listAgentMetadata: publicProcedure.query(() => {
    const database = getSqliteDatabase()
    return {
      labels: listAgentChatLabels(database),
      waits: listAgentChatWaits(database),
      runStatuses: getDatabase()
        .select({
          id: subChats.id,
          chatId: subChats.chatId,
          created_at: subChats.createdAt,
          attentionRunId: sql<string | null>`CASE
            WHEN ${subChats.runStatus} IN ('failure', 'failed', 'error', 'interrupted', 'needs-input', 'waiting_for_input', 'blocked')
              OR (${subChats.harness} = 'local' AND ${subChats.runStatus} = 'running' AND ${subChats.streamId} IS NULL)
            THEN (
              SELECT r.id FROM agent_runs r
              WHERE r.chat_id = sub_chats.chat_id AND r.sub_chat_id = sub_chats.id
                AND (r.status IN ('failure', 'failed', 'error', 'interrupted')
                  OR sub_chats.run_status IN ('needs-input', 'waiting_for_input', 'blocked'))
              ORDER BY r.started_at DESC, r.rowid DESC LIMIT 1
            )
          END`,
          runStatus: sql<string | null>`CASE
            WHEN ${subChats.harness} = 'local'
              AND ${subChats.runStatus} = 'running'
              AND ${subChats.streamId} IS NULL
            THEN COALESCE((
              SELECT r.status FROM agent_runs r
              WHERE r.chat_id = sub_chats.chat_id AND r.sub_chat_id = sub_chats.id
              ORDER BY r.started_at DESC, r.rowid DESC LIMIT 1
            ), ${subChats.runStatus})
            ELSE ${subChats.runStatus}
          END`,
        })
        .from(subChats)
        .all(),
    }
  }),

  dismissAgentWait: publicProcedure
    .input(z.object({ waitId: z.string().min(1) }))
    .mutation(({ input }) => {
      return { dismissed: dismissFailedChatWait(getSqliteDatabase(), input.waitId) }
    }),

  createTag: publicProcedure
    .input(
      z.object({
        name: z.string().max(32),
        color: chatTagColorSchema,
        icon: chatTagIconSchema.nullable().optional(),
      }),
    )
    .mutation(({ input }) => {
      const names = normalizedTagName(input.name)
      try {
        return getDatabase()
          .insert(chatTags)
          .values({ ...names, color: input.color, icon: input.icon ?? null })
          .returning()
          .get()
      } catch (error) {
        if (error instanceof Error && /unique/i.test(error.message)) {
          throw new Error(`A tag named '${names.name}' already exists`)
        }
        throw error
      }
    }),

  updateTag: publicProcedure
    .input(
      z.object({
        id: z.string(),
        name: z.string().max(32),
        color: chatTagColorSchema,
        icon: chatTagIconSchema.nullable().optional(),
      }),
    )
    .mutation(({ input }) => {
      const names = normalizedTagName(input.name)
      const updated = getDatabase()
        .update(chatTags)
        .set({
          ...names,
          color: input.color,
          ...(input.icon === undefined ? {} : { icon: input.icon }),
          updatedAt: new Date(),
        })
        .where(eq(chatTags.id, input.id))
        .returning()
        .get()
      if (!updated) throw new Error("Tag not found")
      return updated
    }),

  deleteTag: publicProcedure.input(z.object({ id: z.string() })).mutation(({ input }) => {
    getDatabase().delete(chatTags).where(eq(chatTags.id, input.id)).run()
    return { success: true }
  }),

  assignTag: publicProcedure
    .input(z.object({ chatId: z.string(), tagId: z.string() }))
    .mutation(({ input }) => {
      getDatabase().insert(chatTagAssignments).values(input).onConflictDoNothing().run()
      return { success: true }
    }),

  unassignTag: publicProcedure
    .input(z.object({ chatId: z.string(), tagId: z.string() }))
    .mutation(({ input }) => {
      getDatabase()
        .delete(chatTagAssignments)
        .where(
          and(
            eq(chatTagAssignments.chatId, input.chatId),
            eq(chatTagAssignments.tagId, input.tagId),
          ),
        )
        .run()
      return { success: true }
    }),

  get: publicProcedure.input(z.object({ id: z.string() })).query(({ input }) => {
    const db = getDatabase()
    const chat = db.select().from(chats).where(eq(chats.id, input.id)).get()
    if (!chat) return null

    const chatSubChats = db
      .select()
      .from(subChats)
      .where(eq(subChats.chatId, input.id))
      .orderBy(subChats.createdAt)
      .all()

    const project = chat.projectId
      ? db.select().from(projects).where(eq(projects.id, chat.projectId)).get()
      : null

    return {
      ...chat,
      subChats: chatSubChats.map((subChat) => ({
        ...subChat,
        messages: repairWorkerReplies(getSqliteDatabase(), subChat.id, subChat.messages),
      })),
      project,
    }
  }),

  getMetadata: publicProcedure.input(z.object({ id: z.string() })).query(async ({ input }) => {
    const db = getDatabase()
    const chat = db.select().from(chats).where(eq(chats.id, input.id)).get()
    if (!chat) return null

    const savedControls = sql`CASE WHEN json_valid(${agentRuns.runtimeControlSnapshot}) THEN ${agentRuns.runtimeControlSnapshot} END`
    const chatSubChats = db
      .select({
        id: subChats.id,
        name: subChats.name,
        chatId: subChats.chatId,
        sessionId: subChats.sessionId,
        streamId: subChats.streamId,
        mode: subChats.mode,
        harness: subChats.harness,
        model: subChats.model,
        permissionMode: subChats.permissionMode,
        worktreePath: subChats.worktreePath,
        runStatus: subChats.runStatus,
        recentModel: agentRuns.model,
        recentEffort: sql<string | null>`json_extract(${savedControls}, '$.modelEffort')`,
        recentReasoning: sql<number | null>`json_extract(${savedControls}, '$.reasoningDisplay')`,
        createdAt: subChats.createdAt,
        updatedAt: subChats.updatedAt,
      })
      .from(subChats)
      .leftJoin(
        agentRuns,
        eq(
          agentRuns.id,
          sql`(
        SELECT r.id FROM agent_runs r
        WHERE r.chat_id = ${subChats.chatId} AND r.sub_chat_id = ${subChats.id}
          AND r.harness = coalesce(${subChats.harness}, ${chat.harness})
        ORDER BY r.started_at DESC, r.rowid DESC LIMIT 1
      )`,
        ),
      )
      .where(eq(subChats.chatId, input.id))
      .orderBy(subChats.createdAt)
      .all()

    const project = chat.projectId
      ? db.select().from(projects).where(eq(projects.id, chat.projectId)).get()
      : null

    const globalRuntimePath =
      chat.scope === "global"
        ? await ensureGlobalChatRuntimePath(app.getPath("userData"), chat.id)
        : null

    return {
      ...chat,
      subChats: chatSubChats.map(
        ({ recentModel, recentEffort, recentReasoning, ...conversation }) => ({
          ...conversation,
          ...(recentModel || recentEffort || recentReasoning != null
            ? {
                lastRunSelection: {
                  model: recentModel,
                  effort: recentEffort,
                  reasoningDisplay: recentReasoning == null ? null : Boolean(recentReasoning),
                },
              }
            : {}),
        }),
      ),
      project,
      globalRuntimePath,
      hasProviderIntent: createRuntimeChatLifecycleService(db).hasProviderIntent(input.id),
    }
  }),

  getTranscript: publicProcedure
    .input(z.object({ chatId: z.string(), subChatId: z.string() }))
    .query(({ input }) => {
      const row = getDatabase()
        .select({
          id: subChats.id,
          chatId: subChats.chatId,
          messages: subChats.messages,
          updatedAt: subChats.updatedAt,
        })
        .from(subChats)
        .where(and(eq(subChats.id, input.subChatId), eq(subChats.chatId, input.chatId)))
        .get()
      if (!row?.messages) return row ? { ...row, workerReplyRepairs: [] as string[] } : row
      const workerReplyRepairs: string[] = []
      const transcript = {
        ...row,
        messages: repairWorkerReplies(
          getSqliteDatabase(),
          input.subChatId,
          row.messages,
          workerReplyRepairs,
        ),
        workerReplyRepairs,
      }
      const stopped = getSqliteDatabase()
        .prepare(
          `SELECT r.prompt_message_id AS prompt FROM agent_runs r
           WHERE r.chat_id = ? AND r.sub_chat_id = ? AND r.status = 'cancelled'
             AND r.prompt_message_id IS NOT NULL AND NOT EXISTS (
               SELECT 1 FROM agent_runs later WHERE later.chat_id = r.chat_id
                 AND later.sub_chat_id = r.sub_chat_id AND later.prompt_message_id = r.prompt_message_id
                 AND later.rowid > r.rowid)`,
        )
        .all(input.chatId, input.subChatId) as Array<{ prompt: string }>
      if (!stopped.length) return transcript
      let messages
      try {
        messages = JSON.parse(transcript.messages)
        if (!Array.isArray(messages) || messages.some((message) => !message?.id)) return transcript
      } catch {
        return transcript
      }
      const marked = markStoppedChatTurns(messages, new Set(stopped.map((row) => row.prompt)))
      return marked === messages ? transcript : { ...transcript, messages: JSON.stringify(marked) }
    }),

  listWorktreeOptions: publicProcedure.input(z.object({ id: z.string() })).query(({ input }) => {
    return listWorktreeOptions(input.id)
  }),

  resolveWorktreeStatus: publicProcedure
    .input(z.object({ id: z.string(), path: z.string().optional() }))
    .query(({ input }) => getResolvedWorktreeStatus(input.id, input.path)),

  validateCustomWorktreePath: publicProcedure
    .input(z.object({ path: z.string().min(1) }))
    .query(({ input }) => validateCustomWorktreePath(input.path)),

  selectWorktree: publicProcedure
    .input(z.object({ id: z.string(), path: z.string().min(1) }))
    .mutation(({ input }) =>
      persistChatCheckout({
        chatId: input.id,
        requestedPath: input.path,
        repairMatchingChats: false,
      }),
    ),

  repairUnavailableCheckout: publicProcedure
    .input(z.object({ id: z.string(), unavailablePath: z.string().optional() }))
    .mutation(async ({ input }) => {
      const options = listWorktreeOptions(input.id)
      for (const option of options) {
        if (option.path === input.unavailablePath) continue
        if (option.kind === "detached") continue
        const status = await getResolvedWorktreeStatus(input.id, option.path)
        if (status.status !== "ok") continue
        return persistChatCheckout({
          chatId: input.id,
          requestedPath: option.path,
          repairMatchingChats: true,
          matchingPath: input.unavailablePath,
        })
      }

      return persistChatCheckout({
        chatId: input.id,
        requestedPath: await ensureDetachedChatCheckout(input.id),
        repairMatchingChats: false,
      })
    }),

  reconnectReplacedCheckout: publicProcedure
    .input(z.object({ id: z.string(), path: z.string().min(1) }))
    .mutation(async ({ input }) => {
      const db = getDatabase()
      const chat = db.select().from(chats).where(eq(chats.id, input.id)).get()
      if (!chat) throw new Error("Chat not found")
      const currentPath = chat.worktreePath ?? resolveDefaultWorktree(chat)
      if (currentPath !== input.path) {
        throw new Error("The Chat checkout changed before reconnect. Review it again.")
      }
      const status = await getResolvedWorktreeStatus(input.id, input.path)
      if (status.status !== "replaced") {
        throw new Error("This checkout is no longer in the replaced-folder state.")
      }
      const registration = rebindRegisteredFilesystemRoot(input.path)
      return {
        status: "reconnected" as const,
        path: registration.canonicalPath,
        branch: status.branch,
      }
    }),

  chooseReplacementCheckout: publicProcedure
    .input(z.object({ id: z.string() }))
    .mutation(async ({ input, ctx }) => {
      const window = ctx.getWindow?.()
      if (!window) throw new Error("No window available for checkout selection")
      const selection = await dialog.showOpenDialog(window, {
        properties: ["openDirectory"],
        title: "Choose the Git repository folder itself, not its parent folder",
        buttonLabel: "Use this repository",
      })
      if (selection.canceled || selection.filePaths.length === 0) {
        return { status: "cancelled" } as const
      }

      return persistChatCheckout({
        chatId: input.id,
        requestedPath: selection.filePaths[0]!,
        repairMatchingChats: true,
      })
    }),

  chooseCheckout: publicProcedure
    .input(z.object({ id: z.string() }))
    .mutation(async ({ input, ctx }) => {
      const window = ctx.getWindow?.()
      if (!window) throw new Error("No window available for checkout selection")
      const selection = await dialog.showOpenDialog(window, {
        properties: ["openDirectory"],
        title: "Choose an existing Git checkout",
        buttonLabel: "Use this checkout",
      })
      if (selection.canceled || selection.filePaths.length === 0) {
        return { status: "cancelled" } as const
      }

      return persistChatCheckout({
        chatId: input.id,
        requestedPath: selection.filePaths[0]!,
        repairMatchingChats: false,
      })
    }),

  chooseWorktreeParentDirectory: publicProcedure.mutation(async ({ ctx }) => {
    const window = ctx.getWindow?.()
    if (!window) throw new Error("No window available for folder selection")
    const selection = await dialog.showOpenDialog(window, {
      properties: ["openDirectory", "createDirectory"],
      title: "Choose where to create the worktree",
      buttonLabel: "Use this location",
    })
    return selection.canceled ? null : (selection.filePaths[0] ?? null)
  }),

  createWorktreeForExistingChat: publicProcedure
    .input(
      z.object({
        id: z.string(),
        baseBranch: z.string().optional(),
        branchType: z.enum(["local", "remote"]).optional(),
        name: z.string().trim().min(1).max(100).optional(),
        parentDirectory: z.string().trim().min(1).max(4_096).optional(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const db = getDatabase()
      const requestingWindowId = ctx.getWindow?.()?.id ?? null
      const chat = db.select().from(chats).where(eq(chats.id, input.id)).get()
      if (!chat) throw new Error("Chat not found")
      if (chat.scope === "global") throw new Error("Global chats do not have project worktrees")
      const activeRuns = db
        .select({ id: agentRuns.id })
        .from(agentRuns)
        .where(
          and(eq(agentRuns.chatId, chat.id), inArray(agentRuns.status, ["pending", "running"])),
        )
        .limit(1)
      if (activeRuns.get())
        throw new Error("Wait for the chat’s active runs before changing its checkout.")

      const task = chat.taskId
        ? db.select().from(tasks).where(eq(tasks.id, chat.taskId)).get()
        : null
      const projectId = chat.projectId ?? task?.projectId
      const project = projectId
        ? db.select().from(projects).where(eq(projects.id, projectId)).get()
        : null
      if (!project) throw new Error("Project not found")

      assertRegisteredFilesystemRoot(project.path, db)
      if (!(await simpleGit(project.path).checkIsRepo()))
        throw new Error("The project folder is not a Git repository.")
      const result = await createWorktreeForChat(
        project.path,
        sanitizeProjectName(project.name),
        chat.id,
        input.baseBranch,
        input.branchType,
        {
          worktreeName: input.name,
          parentDirectory: input.parentDirectory,
          onSetupComplete: (setupResult: WorktreeSetupResult) => {
            if (setupResult.success) return
            const message =
              setupResult.errors[0] || "Worktree setup failed. Check your setup commands."
            sendWorktreeSetupFailure(requestingWindowId, {
              kind: "setup-failed",
              message,
              projectId: project.id,
            })
          },
        },
      )

      if (!result.success || !result.worktreePath) {
        throw new Error(result.error || "Worktree creation failed")
      }

      const worktreePath = result.worktreePath
      return db.transaction((tx) => {
        const updatedAt = new Date()
        const updatedChat = tx
          .update(chats)
          .set({ worktreePath, branch: result.branch, baseBranch: result.baseBranch, updatedAt })
          .where(
            and(
              eq(chats.id, chat.id),
              notExists(activeRuns),
              eq(chats.projectId, project.id),
              chat.taskId ? eq(chats.taskId, chat.taskId) : isNull(chats.taskId),
              isNull(chats.archivedAt),
              chat.worktreePath
                ? eq(chats.worktreePath, chat.worktreePath)
                : isNull(chats.worktreePath),
            ),
          )
          .returning()
          .get()
        if (!updatedChat)
          throw new Error(
            `The chat or its active runs changed during creation. The new checkout is retained at ${worktreePath}.`,
          )
        const inherited = chat.worktreePath
          ? or(isNull(subChats.worktreePath), eq(subChats.worktreePath, chat.worktreePath))
          : isNull(subChats.worktreePath)
        tx.update(subChats)
          .set({ worktreePath, updatedAt })
          .where(and(eq(subChats.chatId, chat.id), inherited))
          .run()
        return updatedChat
      })
    }),

  create: publicProcedure
    .input(
      z.object({
        projectId: z.string().optional(),
        taskId: z.string().optional(),
        scope: z.enum(["global", "project", "task"]).default("project"),
        harness: z.string().optional(),
        name: z.string().optional(),
        model: z.string().optional(),
        runtimePreference: agentRuntimePreferenceSchema.optional(),
        permissionMode: newChatPermissionModeSchema.optional(),
        initialMessage: z.string().optional(),
        initialMessageParts: z
          .array(
            z.union([
              z.object({ type: z.literal("text"), text: z.string() }),
              z.object({
                type: z.literal("data-image"),
                data: z.object({
                  url: z.string(),
                  mediaType: z.string().optional(),
                  filename: z.string().optional(),
                  base64Data: z.string().optional(),
                }),
              }),
              z.object({
                type: z.literal("file-content"),
                filePath: z.string(),
                content: z.string(),
              }),
            ]),
          )
          .optional(),
        baseBranch: z.string().optional(),
        branchType: z.enum(["local", "remote"]).optional(),
        useWorktree: z.boolean().default(true),
        mode: z.enum(CHAT_MODES).default("write"),
        agentProfile: agentProfileVersionRefSchema.optional(),
        confirmedAgentProfileDigest: z
          .string()
          .regex(/^[0-9a-f]{64}$/)
          .optional(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const traceStarted =
        !app.isPackaged && isStartupTraceEnabled() ? performance.now() : undefined
      console.log("[chats.create] called with:", input)
      const db = getDatabase()
      const requestingWindowId = ctx.getWindow?.()?.id ?? null

      let project = input.projectId
        ? db.select().from(projects).where(eq(projects.id, input.projectId)).get()
        : null
      const task = input.taskId
        ? db.select().from(tasks).where(eq(tasks.id, input.taskId)).get()
        : null

      if (input.scope === "global" && (input.projectId || input.taskId)) {
        throw new Error("Global chats cannot have projectId or taskId")
      }
      if (input.scope === "project" && (!input.projectId || input.taskId)) {
        throw new Error("Project chats require projectId and cannot have taskId")
      }
      if (input.scope === "task") {
        if (!task) throw new Error("Task not found")
        if (input.projectId && input.projectId !== task.projectId) {
          throw new Error("Task does not belong to project")
        }
        project = db.select().from(projects).where(eq(projects.id, task.projectId)).get()
      }

      console.log("[chats.create] found project:", project)
      if (input.scope !== "global" && !project) throw new Error("Project not found")
      const permissionPreferences = getPermissionPreferences()
      const inheritedMode =
        task?.defaultPermissionMode ??
        project?.defaultPermissionMode ??
        permissionPreferences.globalDefault
      const inheritedCustomPermissions =
        task?.defaultCustomPermissions ??
        project?.defaultCustomPermissions ??
        (permissionPreferences.globalCustomPermissions
          ? JSON.stringify(permissionPreferences.globalCustomPermissions)
          : null)
      let confirmedProfileDigest: string | null = null
      let confirmedProfileWorktreeStrategy:
        "inherit" | "task-primary" | "existing" | "attached-branch" | "none" | null = null
      if (input.agentProfile || input.confirmedAgentProfileDigest) {
        if (!input.agentProfile || !input.confirmedAgentProfileDigest) {
          throw new Error(
            "Agent Profile selection requires both an exact version and confirmed preview digest.",
          )
        }
        const preview = new AgentProfileChatBindingService(db).previewForNewChat({
          scope: input.scope,
          projectId: project?.id,
          taskId: task?.id,
          permissionMode: input.permissionMode ?? inheritedMode,
          runtimePreference: input.runtimePreference ?? "auto",
          profile: input.agentProfile,
        })
        const blocker = preview.conflicts.find((conflict) =>
          (AGENT_PROFILE_LAUNCH_BLOCKING_CONFLICT_CODES as readonly string[]).includes(
            conflict.code,
          ),
        )
        if (blocker) throw new Error(`${blocker.message} ${blocker.repair}`)
        if (preview.unresolvedRequirements.length) {
          throw new Error("The selected Agent Profile has unresolved requirements.")
        }
        if (preview.digest !== input.confirmedAgentProfileDigest) {
          throw new Error(
            "Agent Profile preview changed before Chat creation. Review and confirm it again.",
          )
        }
        confirmedProfileDigest = preview.digest
        confirmedProfileWorktreeStrategy = preview.capability.worktreeStrategy
        if (confirmedProfileWorktreeStrategy === "task-primary" && !task) {
          throw new Error(
            "The selected Agent Profile requires a task-primary worktree. Create this Chat from a task.",
          )
        }
      }

      const chat = db
        .insert(chats)
        .values({
          name: input.name,
          projectId: project?.id ?? null,
          taskId: task?.id ?? null,
          scope: input.scope,
          permissionMode: input.permissionMode ?? inheritedMode,
          customPermissions:
            input.permissionMode === undefined && inheritedMode === "custom"
              ? inheritedCustomPermissions
              : null,
          mcpExposureEnabled: true,
          harness: input.harness,
          model: input.model,
          runtimePreference: input.runtimePreference,
        })
        .returning()
        .get()
      console.log(`[chats.create] created chat ${chat.id}`)

      let initialMessages = "[]"
      const initialMetadata =
        input.model || input.harness
          ? {
              ...(input.model ? { model: input.model } : {}),
              ...(input.harness ? { harness: input.harness } : {}),
            }
          : undefined

      if (input.initialMessageParts && input.initialMessageParts.length > 0) {
        initialMessages = JSON.stringify([
          {
            id: `msg-${Date.now()}`,
            role: "user",
            parts: input.initialMessageParts,
            ...(initialMetadata ? { metadata: initialMetadata } : {}),
          },
        ])
      } else if (input.initialMessage) {
        initialMessages = JSON.stringify([
          {
            id: `msg-${Date.now()}`,
            role: "user",
            parts: [{ type: "text", text: input.initialMessage }],
            ...(initialMetadata ? { metadata: initialMetadata } : {}),
          },
        ])
      }

      const subChat = db
        .insert(subChats)
        .values({
          chatId: chat.id,
          harness: input.harness,
          model: input.model,
          mode: input.mode,
          messages: initialMessages,
        })
        .returning()
        .get()
      const transcriptPersistedMs =
        traceStarted === undefined ? undefined : performance.now() - traceStarted
      console.log(`[chats.create] created sub-chat ${subChat.id}`)
      if (input.agentProfile) {
        try {
          const bound = new AgentProfileChatBindingService(db).bind({
            chatId: chat.id,
            profile: input.agentProfile,
            expectedDigest: confirmedProfileDigest ?? undefined,
          })
          if (bound.digest !== confirmedProfileDigest) {
            throw new Error("Agent Profile binding digest no longer matches the confirmed preview.")
          }
        } catch (error) {
          db.delete(chats).where(eq(chats.id, chat.id)).run()
          throw new Error(
            `Agent Profile changed while creating the Chat. No Chat was retained; review it again. ${
              error instanceof Error ? error.message : String(error)
            }`,
          )
        }
      }

      let worktreeResult: {
        worktreePath?: string
        branch?: string
        baseBranch?: string
      } = {}

      const worktreeStrategy = confirmedProfileWorktreeStrategy ?? "inherit"
      const useTaskPrimary =
        worktreeStrategy === "task-primary" ||
        (worktreeStrategy === "inherit" &&
          input.scope === "task" &&
          Boolean(input.useWorktree || task?.primaryWorktreePath))
      const useManagedWorktree =
        worktreeStrategy === "attached-branch" ||
        (worktreeStrategy === "inherit" && input.useWorktree)

      if (input.scope === "global") {
        console.log("[chats.create] global scope - no worktree")
      } else if (useTaskPrimary && task) {
        const taskWithWorktree = task.primaryWorktreePath
          ? task
          : await ensureTaskPrimaryWorktree(task.id)
        console.log("[chats.create] task scope - using task primary worktree")
        db.update(chats)
          .set({
            worktreePath: taskWithWorktree.primaryWorktreePath,
            branch: taskWithWorktree.primaryBranch,
          })
          .where(eq(chats.id, chat.id))
          .run()
        worktreeResult = {
          worktreePath: taskWithWorktree.primaryWorktreePath ?? undefined,
          branch: taskWithWorktree.primaryBranch ?? undefined,
        }
      } else if (useManagedWorktree && project) {
        console.log(
          "[chats.create] creating worktree with baseBranch:",
          input.baseBranch,
          "type:",
          input.branchType,
        )
        const result = await createWorktreeForChat(
          project.path,
          sanitizeProjectName(project.name),
          chat.id,
          input.baseBranch,
          input.branchType,
          {
            onSetupComplete: (setupResult: WorktreeSetupResult) => {
              if (setupResult.success) return
              const message =
                setupResult.errors[0] || "Worktree setup failed. Check your setup commands."
              sendWorktreeSetupFailure(requestingWindowId, {
                kind: "setup-failed",
                message,
                projectId: project.id,
              })
            },
          },
        )
        console.log("[chats.create] worktree result:", result)

        if (result.success && result.worktreePath) {
          db.update(chats)
            .set({
              worktreePath: result.worktreePath,
              branch: result.branch,
              baseBranch: result.baseBranch,
            })
            .where(eq(chats.id, chat.id))
            .run()
          worktreeResult = {
            worktreePath: result.worktreePath,
            branch: result.branch,
            baseBranch: result.baseBranch,
          }
        } else {
          console.warn(`[Worktree] Failed: ${result.error}`)
          sendWorktreeSetupFailure(requestingWindowId, {
            kind: "create-failed",
            message: result.error || "Worktree creation failed.",
            projectId: project.id,
          })
          db.update(chats).set({ worktreePath: project.path }).where(eq(chats.id, chat.id)).run()
          worktreeResult = { worktreePath: project.path }
        }
      } else if (project && worktreeStrategy !== "none") {
        console.log("[chats.create] local mode - using project path directly")
        db.update(chats).set({ worktreePath: project.path }).where(eq(chats.id, chat.id)).run()
        worktreeResult = { worktreePath: project.path }
      }

      const persistedChat = db.select().from(chats).where(eq(chats.id, chat.id)).get() ?? chat
      const globalRuntimePath =
        input.scope === "global"
          ? await ensureGlobalChatRuntimePath(app.getPath("userData"), chat.id)
          : null
      const response = {
        ...persistedChat,
        subChats: [subChat],
        project,
        globalRuntimePath,
      }

      trackWorkspaceCreated({
        id: chat.id,
        projectId: project?.id ?? null,
        useWorktree: input.useWorktree,
      })

      console.log(`[chats.create] returning chat ${chat.id}`)
      if (traceStarted === undefined) return response
      return {
        ...response,
        creationTiming: { transcriptPersistedMs, readyMs: performance.now() - traceStarted },
      }
    }),

  rename: publicProcedure
    .input(
      z.object({ id: z.string(), name: z.string().min(1), expectedName: z.string().optional() }),
    )
    .mutation(({ input }) => {
      const db = getDatabase()
      return db.transaction((tx) => {
        if (input.expectedName !== undefined) {
          const current = tx
            .select({ name: chats.name, archivedAt: chats.archivedAt })
            .from(chats)
            .where(eq(chats.id, input.id))
            .get()
          if (!current || current.archivedAt)
            throw new TRPCError({ code: "NOT_FOUND", message: "Chat not found" })
          if (current.name !== input.expectedName)
            throw new TRPCError({ code: "CONFLICT", message: "The chat title has changed" })
        }
        const updatedChat = tx
          .update(chats)
          .set({ name: input.name, updatedAt: new Date() })
          .where(eq(chats.id, input.id))
          .returning()
          .get()
        const canonicalSubChat = tx
          .select({ id: subChats.id })
          .from(subChats)
          .where(eq(subChats.chatId, input.id))
          .orderBy(subChats.createdAt)
          .get()
        if (canonicalSubChat) {
          tx.update(subChats)
            .set({ name: input.name, updatedAt: new Date() })
            .where(eq(subChats.id, canonicalSubChat.id))
            .run()
        }
        return updatedChat
      })
    }),

  pin: publicProcedure.input(z.object({ id: z.string() })).mutation(({ input }) => {
    const db = getDatabase()
    return db
      .update(chats)
      .set({ pinnedAt: new Date(), updatedAt: new Date() })
      .where(eq(chats.id, input.id))
      .returning()
      .get()
  }),

  unpin: publicProcedure.input(z.object({ id: z.string() })).mutation(({ input }) => {
    const db = getDatabase()
    return db
      .update(chats)
      .set({ pinnedAt: null, updatedAt: new Date() })
      .where(eq(chats.id, input.id))
      .returning()
      .get()
  }),

  move: publicProcedure
    .input(
      z.object({
        id: z.string(),
        scope: z.enum(["global", "project", "task"]),
        projectId: z.string().optional(),
        taskId: z.string().optional(),
      }),
    )
    .mutation(({ input }) => moveStoredChat(getSqliteDatabase(), input)),

  archive: publicProcedure
    .input(
      z.object({
        id: z.string(),
      }),
    )
    .mutation(async ({ input }) => {
      const db = getDatabase()

      const chat = db.select().from(chats).where(eq(chats.id, input.id)).get()

      if (chat) await stopChatTerminals(chat)

      const result = db
        .update(chats)
        .set({ archivedAt: new Date() })
        .where(eq(chats.id, input.id))
        .returning()
        .get()

      trackWorkspaceArchived(input.id)

      if (chat?.worktreePath) {
        gitCache.invalidateStatus(chat.worktreePath)
        gitCache.invalidateParsedDiff(chat.worktreePath)
      }

      return result
    }),

  restore: publicProcedure.input(z.object({ id: z.string() })).mutation(({ input }) => {
    const db = getDatabase()
    const chat = db.select().from(chats).where(eq(chats.id, input.id)).get()
    if (chat?.projectId) {
      const project = db.select().from(projects).where(eq(projects.id, chat.projectId)).get()
      if (!project || project.archivedAt) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: "Restore the project before restoring this chat.",
        })
      }
    }
    if (chat?.taskId) {
      const task = db.select().from(tasks).where(eq(tasks.id, chat.taskId)).get()
      if (!task || task.archivedAt) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: "This chat belongs to an archived historical task and cannot be restored here.",
        })
      }
    }
    return db
      .update(chats)
      .set({ archivedAt: null })
      .where(eq(chats.id, input.id))
      .returning()
      .get()
  }),

  archiveBatch: publicProcedure
    .input(z.object({ chatIds: z.array(z.string()) }))
    .mutation(async ({ input }) => {
      const db = getDatabase()
      if (input.chatIds.length === 0) return []

      const selectedChats = db
        .select({ id: chats.id, branch: chats.branch })
        .from(chats)
        .where(inArray(chats.id, input.chatIds))
        .all()

      const stops = await Promise.allSettled(selectedChats.map(stopChatTerminals))
      const failedIds = selectedChats
        .filter((_, index) => stops[index]?.status === "rejected")
        .map((chat) => chat.id)
      if (failedIds.length > 0) {
        throw new TRPCError({
          code: "CONFLICT",
          message: `Terminal cleanup failed for ${failedIds.join(", ")}. No chats were archived; retry the operation.`,
        })
      }

      return db
        .update(chats)
        .set({ archivedAt: new Date() })
        .where(inArray(chats.id, input.chatIds))
        .returning()
        .all()
    }),

  delete: publicProcedure.input(z.object({ id: z.string() })).mutation(async ({ input }) => {
    const db = getDatabase()

    const chat = db.select().from(chats).where(eq(chats.id, input.id)).get()

    if (chat) await stopChatTerminals(chat)

    if (chat?.worktreePath && chat?.branch) {
      const project = chat.projectId
        ? db.select().from(projects).where(eq(projects.id, chat.projectId)).get()
        : null
      if (!project) {
        if (await filesystemEntryExists(chat.worktreePath)) {
          throw new TRPCError({
            code: "CONFLICT",
            message: "Worktree cleanup requires the registered project; chat was not deleted",
          })
        }
      } else {
        const result = await removeWorktree(project.path, chat.worktreePath)
        if (!result.success) {
          throw new TRPCError({
            code: "CONFLICT",
            message: `Worktree cleanup failed; chat was not deleted: ${result.error}`,
          })
        }
      }
    }

    trackWorkspaceDeleted(input.id)

    if (chat?.worktreePath) {
      gitCache.invalidateStatus(chat.worktreePath)
      gitCache.invalidateParsedDiff(chat.worktreePath)
    }

    await deleteVoiceHistoryForChat(input.id)
    const deleted = db.delete(chats).where(eq(chats.id, input.id)).returning().get()
    if (deleted) await reclaimCheckpointFiles(db)
    return deleted
  }),

  deleteArchived: publicProcedure
    .input(z.object({ ids: z.array(z.string().trim().min(1).max(200)).max(1_000) }).optional())
    .mutation(async ({ input }) => {
      const db = getDatabase()
      const requestedIds = input?.ids ? [...new Set(input.ids)] : null
      if (requestedIds?.length === 0) return { deletedCount: 0, failedChatIds: [] }

      const archivedCondition = requestedIds
        ? and(isNotNull(chats.archivedAt), inArray(chats.id, requestedIds))
        : isNotNull(chats.archivedAt)
      const archivedChats = db.select().from(chats).where(archivedCondition).all()

      let deletedCount = 0
      const failedChatIds: string[] = []
      for (const chat of archivedChats) {
        try {
          await stopChatTerminals(chat)
          const current = db.select().from(chats).where(eq(chats.id, chat.id)).get()
          if (!current?.archivedAt) continue
          if (chat.worktreePath && chat.branch) {
            const project = chat.projectId
              ? db.select().from(projects).where(eq(projects.id, chat.projectId)).get()
              : null
            if (!project) {
              if (await filesystemEntryExists(chat.worktreePath)) {
                failedChatIds.push(chat.id)
                continue
              }
            } else {
              const result = await removeWorktree(project.path, chat.worktreePath)
              if (!result.success) {
                console.warn(`[Worktree] Cleanup failed: ${result.error}`)
                failedChatIds.push(chat.id)
                continue
              }
            }
          }

          await deleteVoiceHistoryForChat(chat.id)
          const deleted = db
            .delete(chats)
            .where(and(eq(chats.id, chat.id), isNotNull(chats.archivedAt)))
            .returning()
            .get()
          if (!deleted) continue
          deletedCount += 1
          trackWorkspaceDeleted(chat.id)

          if (chat.worktreePath) {
            gitCache.invalidateStatus(chat.worktreePath)
            gitCache.invalidateParsedDiff(chat.worktreePath)
          }
        } catch (error) {
          console.warn(
            `[chats.deleteArchived] Cleanup failed for ${chat.id}; retained for retry:`,
            error,
          )
          failedChatIds.push(chat.id)
        }
      }

      if (deletedCount) await reclaimCheckpointFiles(db)
      return { deletedCount, failedChatIds }
    }),

  setIdleProvider: publicProcedure
    .input(
      z.object({
        chatId: z.string().trim().min(1).max(200),
        subChatId: z.string().trim().min(1).max(200),
        harness: z.enum(AGENT_HARNESSES),
      }),
    )
    .mutation(({ input }) =>
      createRuntimeChatLifecycleService(getDatabase()).setEmptyChatProvider({
        ...input,
        useDefaultRuntime: true,
      }),
    ),

  setRuntimePreference: publicProcedure
    .input(
      z.object({
        chatId: z.string().trim().min(1).max(200),
        preference: agentRuntimePreferenceSchema,
      }),
    )
    .mutation(async ({ input }) =>
      (await probedRuntimePreferenceLifecycle(input)).setEmptyChatPreference(input),
    ),

  previewRuntimeContinuation: publicProcedure
    .input(
      z.object({
        sourceChatId: z.string().trim().min(1).max(200),
        targetHarness: z.enum(AGENT_HARNESSES).optional(),
        targetModel: z.string().trim().min(1).max(240).optional(),
        preference: agentRuntimePreferenceSchema,
        requestId: z.string().trim().min(8).max(200),
        name: z.string().trim().min(1).max(200).optional(),
        compactSourceSubChatId: z.string().trim().min(1).max(200).optional(),
        fullHistory: z.literal(true).optional(),
        selectedMessageIds: z.array(z.string().trim().min(1).max(512)).max(1_000).optional(),
        selectedFileRefs: z.array(z.string().trim().min(1).max(512)).max(1_000).optional(),
        selectedArtifactRefs: z.array(z.string().trim().min(1).max(512)).max(1_000).optional(),
      }),
    )
    .query(async ({ input }) => {
      const { lifecycle } = await probedRuntimeLifecycle(input)
      const preview = lifecycle.previewContinuation(input)
      return input.fullHistory ? { ...preview, contextText: "" } : preview
    }),

  continueWithRuntime: publicProcedure
    .input(
      z.object({
        sourceChatId: z.string().trim().min(1).max(200),
        targetHarness: z.enum(AGENT_HARNESSES).optional(),
        targetModel: z.string().trim().min(1).max(240).optional(),
        preference: agentRuntimePreferenceSchema,
        requestId: z.string().trim().min(8).max(200),
        name: z.string().trim().min(1).max(200).optional(),
        compactSourceSubChatId: z.string().trim().min(1).max(200).optional(),
        fullHistory: z.literal(true).optional(),
        selectedMessageIds: z.array(z.string().trim().min(1).max(512)).max(1_000).optional(),
        selectedFileRefs: z.array(z.string().trim().min(1).max(512)).max(1_000).optional(),
        selectedArtifactRefs: z.array(z.string().trim().min(1).max(512)).max(1_000).optional(),
        confirmedPreviewDigest: z
          .string()
          .regex(/^[a-f0-9]{64}$/)
          .optional(),
      }),
    )
    .mutation(async ({ input }) => {
      const { lifecycle } = await probedRuntimeLifecycle(input)
      return lifecycle.continueWithRuntime(input)
    }),

  previewRuntimeDelegation: publicProcedure
    .input(runtimeDelegationInputSchema.omit({ confirmedPreviewDigest: true }))
    .query(async ({ input }) => {
      const { probe } = await probedRuntimeLifecycle(input)
      return runtimeDelegationService().preview(input, probe)
    }),

  delegateToRuntime: publicProcedure
    .input(runtimeDelegationInputSchema)
    .mutation(async ({ input }) => {
      const { probe } = await probedRuntimeLifecycle(input)
      return runtimeDelegationService().delegate(input, probe)
    }),

  reconcileRuntimeDelegation: publicProcedure
    .input(z.object({ attemptId: z.string().trim().min(1).max(512) }))
    .query(({ input }) => runtimeDelegationService().reconcile(input.attemptId)),

  cancelRuntimeDelegation: publicProcedure
    .input(
      z.object({
        attemptId: z.string().trim().min(1).max(512),
        reason: z.string().trim().min(1).max(2_000),
      }),
    )
    .mutation(({ input }) => runtimeDelegationService().cancel(input.attemptId, input.reason)),

  undoRuntimeContinuation: publicProcedure
    .input(
      z.object({
        sourceChatId: z.string().trim().min(1).max(200),
        targetChatId: z.string().trim().min(1).max(200),
      }),
    )
    .mutation(({ input }) =>
      createRuntimeChatLifecycleService(getDatabase()).undoContinuation(input),
    ),

  getSubChat: publicProcedure.input(z.object({ id: z.string() })).query(({ input }) => {
    const db = getDatabase()
    const subChat = db.select().from(subChats).where(eq(subChats.id, input.id)).get()

    if (!subChat) return null

    const chat = db.select().from(chats).where(eq(chats.id, subChat.chatId)).get()

    const project = chat?.projectId
      ? db.select().from(projects).where(eq(projects.id, chat.projectId)).get()
      : null

    return { ...subChat, chat: chat ? { ...chat, project } : null }
  }),

  createSubChat: publicProcedure
    .input(
      z.object({
        chatId: z.string(),
        name: z.string().optional(),
        mode: z.enum(CHAT_MODES).default("write"),
      }),
    )
    .mutation(({ input }) => {
      const db = getDatabase()
      const existingConversation = db
        .select({ id: subChats.id })
        .from(subChats)
        .where(eq(subChats.chatId, input.chatId))
        .get()
      if (existingConversation) {
        throw new TRPCError({
          code: "CONFLICT",
          message: "Each sidebar chat supports exactly one conversation",
        })
      }
      return db
        .insert(subChats)
        .values({
          chatId: input.chatId,
          name: input.name,
          mode: input.mode,
          messages: "[]",
        })
        .returning()
        .get()
    }),

  forkSubChat: publicProcedure
    .input(
      z.object({
        subChatId: z.string(),
        messageId: z.string(),
        messageIndex: z.number().int().nonnegative().optional(),
        name: z.string().optional(),
      }),
    )
    .mutation(async ({ input }) => {
      const db = getDatabase()

      const sourceSubChat = db.select().from(subChats).where(eq(subChats.id, input.subChatId)).get()
      if (!sourceSubChat) throw new Error("Source sub-chat not found")
      const sourceChat = db.select().from(chats).where(eq(chats.id, sourceSubChat.chatId)).get()
      if (!sourceChat) throw new Error("Source chat not found")

      const allMessages = JSON.parse(sourceSubChat.messages || "[]")
      let cutoffIndex = allMessages.findIndex((m: any) => m.id === input.messageId)
      if (
        cutoffIndex === -1 &&
        input.messageIndex !== undefined &&
        input.messageIndex < allMessages.length
      ) {
        cutoffIndex = input.messageIndex
      }
      if (cutoffIndex === -1) throw new Error("Message not found")

      const messagesToFork = allMessages.slice(0, cutoffIndex + 1)
      const startsFresh = allMessages[cutoffIndex].role === "user"

      const lastAssistant = startsFresh
        ? undefined
        : [...messagesToFork].reverse().find((m: any) => m.role === "assistant")
      const forkAtSdkUuid = lastAssistant?.metadata?.sdkMessageUuid || null

      const forkedMessages = messagesToFork.map((msg: any, i: number) => ({
        ...msg,
        id: `fork-${Date.now()}-${i}-${Math.random().toString(36).slice(2, 7)}`,
        metadata: {
          ...msg.metadata,
          shouldResume: undefined,
          ...(startsFresh && { shouldForkResume: undefined }),
          ...(msg === lastAssistant &&
            forkAtSdkUuid && {
              shouldForkResume: true,
            }),
        },
      }))

      let forkName = input.name
      if (!forkName) {
        const scopeConditions = [eq(chats.scope, sourceChat.scope)]
        scopeConditions.push(
          sourceChat.projectId
            ? eq(chats.projectId, sourceChat.projectId)
            : isNull(chats.projectId),
        )
        scopeConditions.push(
          sourceChat.taskId ? eq(chats.taskId, sourceChat.taskId) : isNull(chats.taskId),
        )
        const siblings = db
          .select({ name: chats.name })
          .from(chats)
          .where(and(...scopeConditions))
          .all()
        forkName = getNextChatForkName(
          sourceChat.name,
          siblings.map(({ name }) => name),
        )
      }

      const { newChat, newSubChat } = db.transaction(
        (tx) => {
          const current = tx
            .select({
              sessionId: subChats.sessionId,
              messages: subChats.messages,
              rewindIntent: subChats.codexRewindIntent,
            })
            .from(subChats)
            .where(eq(subChats.id, sourceSubChat.id))
            .get()
          if (current?.rewindIntent)
            throw new Error("Confirm the pending Codex rewind before forking this conversation.")
          if (
            !current ||
            current.sessionId !== sourceSubChat.sessionId ||
            current.messages !== sourceSubChat.messages
          )
            throw new Error("The conversation changed. Select the message again.")
          const newChat = tx
            .insert(chats)
            .values({
              name: forkName,
              projectId: sourceChat.projectId,
              taskId: sourceChat.taskId,
              scope: sourceChat.scope,
              permissionMode: sourceChat.permissionMode,
              customPermissions: sourceChat.customPermissions,
              mcpExposureEnabled: sourceChat.mcpExposureEnabled,
              harness: sourceChat.harness,
              model: sourceChat.model,
              runtimePreference: sourceChat.runtimePreference,
              reasoningEffort: sourceChat.reasoningEffort,
              worktreePath: sourceChat.worktreePath,
              branch: sourceChat.branch,
              baseBranch: sourceChat.baseBranch,
            })
            .returning()
            .get()
          const newSubChat = tx
            .insert(subChats)
            .values({
              chatId: newChat.id,
              name: forkName,
              mode: sourceSubChat.mode,
              harness: sourceSubChat.harness,
              model: sourceSubChat.model,
              reasoningEffort: sourceSubChat.reasoningEffort,
              needsProviderHandoff: startsFresh || sourceSubChat.needsProviderHandoff,
              permissionMode: sourceSubChat.permissionMode,
              worktreePath: sourceSubChat.worktreePath,
              messages: JSON.stringify(forkedMessages),
              sessionId: startsFresh ? null : sourceSubChat.sessionId,
            })
            .returning()
            .get()
          const binding = tx
            .select()
            .from(agentProfileChatBindings)
            .where(eq(agentProfileChatBindings.chatId, sourceChat.id))
            .get()
          if (binding)
            tx.insert(agentProfileChatBindings)
              .values({ ...binding, chatId: newChat.id, boundAt: new Date(), frozenAt: null })
              .run()
          return { newChat, newSubChat }
        },
        { behavior: "immediate" },
      )

      if (!startsFresh && sourceSubChat.sessionId) {
        try {
          const { app } = await import("electron")
          const userDataPath = app.getPath("userData")
          const sourceDir = path.join(userDataPath, "claude-sessions", input.subChatId, "projects")
          const targetDir = path.join(userDataPath, "claude-sessions", newSubChat.id, "projects")

          const sourceDirExists = await fs
            .stat(sourceDir)
            .then(() => true)
            .catch(() => false)

          if (sourceDirExists) {
            await fs.cp(sourceDir, targetDir, { recursive: true })
          }
        } catch (err) {
          console.warn("[forkSubChat] Failed to copy session files:", err)
          for (const m of forkedMessages) {
            if (m.metadata?.shouldForkResume) {
              delete m.metadata.shouldForkResume
            }
          }
          db.update(subChats)
            .set({ messages: JSON.stringify(forkedMessages) })
            .where(eq(subChats.id, newSubChat.id))
            .run()
        }
      }

      console.log("[forkSubChat] Created", {
        id: newSubChat.id,
        name: forkName,
        messages: forkedMessages.length,
      })

      return {
        chat: newChat,
        subChat: newSubChat,
        messageCount: forkedMessages.length,
        forkAtSdkUuid,
      }
    }),

  updateSubChatMessages: publicProcedure
    .input(z.object({ id: z.string(), messages: z.string() }))
    .mutation(({ input }) => {
      const db = getDatabase()
      return db.transaction(
        (tx) => {
          const current = tx
            .select({ discarded: subChats.codexRewindDiscarded })
            .from(subChats)
            .where(eq(subChats.id, input.id))
            .get()
          if (!current) return undefined
          if (filterCodexDiscardedMessages(current.discarded, input.messages) !== input.messages) {
            throw new TRPCError({
              code: "CONFLICT",
              message: "This transcript includes rewound messages. Reload the chat before saving.",
            })
          }
          return tx
            .update(subChats)
            .set({ messages: input.messages, updatedAt: new Date() })
            .where(eq(subChats.id, input.id))
            .returning()
            .get()
        },
        { behavior: "immediate" },
      )
    }),

  mergeRuntimeSubChatMessages: publicProcedure
    .input(z.object({ id: z.string(), messages: z.string() }))
    .mutation(({ input }) => {
      const db = getDatabase()
      return db.transaction((tx) => {
        const current = tx.select().from(subChats).where(eq(subChats.id, input.id)).get()
        if (!current) throw new Error("Sub-chat not found")
        const messages = mergeRuntimeMessages(
          current.messages,
          filterCodexDiscardedMessages(current.codexRewindDiscarded, input.messages),
        )
        return tx
          .update(subChats)
          .set({ messages, updatedAt: new Date() })
          .where(eq(subChats.id, input.id))
          .returning()
          .get()
      })
    }),

  codexRewindTargets: publicProcedure
    .input(z.object({ subChatId: z.string().min(1).max(256) }))
    .query(({ input }) => codexRewindTargets(getSqliteDatabase(), input.subChatId)),

  rewindCodexToUserMessage: publicProcedure
    .input(
      z.object({
        subChatId: z.string().min(1).max(256),
        userMessageId: z.string().min(1).max(256),
      }),
    )
    .mutation(async ({ input }) => {
      try {
        const result = await withDatabaseOperation(() =>
          rewindCodexToUserMessage(getSqliteDatabase(), { ...input, recoveryOnly: true }),
        )
        return { ...result, messages: result.messages as any[] }
      } catch (error) {
        return {
          success: false as const,
          error: error instanceof Error ? error.message : "Codex rewind could not be confirmed.",
        }
      }
    }),

  editLatestUserMessage: publicProcedure
    .input(z.object({ subChatId: z.string(), userMessageId: z.string() }))
    .mutation(async ({ input }) => {
      return withSubChatRewindGuard(input.subChatId, async () => {
        const db = getDatabase()
        const subChat = db.select().from(subChats).where(eq(subChats.id, input.subChatId)).get()
        if (!subChat) throw new TRPCError({ code: "NOT_FOUND", message: "Chat not found" })
        if (subChat.codexRewindIntent)
          throw new TRPCError({
            code: "CONFLICT",
            message: "Confirm the pending Codex rewind first.",
          })

        const activeRun = db
          .select({ id: agentRuns.id })
          .from(agentRuns)
          .where(
            and(
              eq(agentRuns.subChatId, input.subChatId),
              inArray(agentRuns.status, ["pending", "running"]),
            ),
          )
          .get()
        if (activeRun) {
          throw new TRPCError({ code: "CONFLICT", message: "Stop the current response first" })
        }

        const messages = JSON.parse(subChat.messages || "[]") as any[]
        const userIndex = messages.findIndex(
          (message) => message.id === input.userMessageId && message.role === "user",
        )
        let latestUserIndex = -1
        for (let index = messages.length - 1; index >= 0; index -= 1) {
          if (messages[index]?.role === "user") {
            latestUserIndex = index
            break
          }
        }
        if (userIndex === -1 || userIndex !== latestUserIndex) {
          throw new TRPCError({
            code: "CONFLICT",
            message: "Only the latest sent message can be edited",
          })
        }

        const run = db
          .select({ beforeCheckpointId: agentRuns.beforeCheckpointId })
          .from(agentRuns)
          .where(
            and(
              eq(agentRuns.subChatId, input.subChatId),
              eq(agentRuns.promptMessageId, input.userMessageId),
            ),
          )
          .orderBy(desc(agentRuns.startedAt))
          .get()

        let filesRestored = false
        if (run?.beforeCheckpointId) {
          filesRestored = await restoreCheckpoint(run.beforeCheckpointId)
        }

        let truncatedMessages = messages.slice(0, userIndex).map((message) => {
          const { shouldResume, shouldForkResume, ...metadata } = message.metadata || {}
          return { ...message, metadata }
        })
        let previousAssistantIndex = -1
        for (let index = truncatedMessages.length - 1; index >= 0; index -= 1) {
          if (truncatedMessages[index]?.role === "assistant") {
            previousAssistantIndex = index
            break
          }
        }
        if (previousAssistantIndex >= 0) {
          const previousAssistant = truncatedMessages[previousAssistantIndex]
          truncatedMessages[previousAssistantIndex] = {
            ...previousAssistant,
            metadata: { ...previousAssistant.metadata, shouldResume: true },
          }
        }

        db.update(subChats)
          .set({
            messages: JSON.stringify(truncatedMessages),
            sessionId:
              previousAssistantIndex >= 0
                ? (truncatedMessages[previousAssistantIndex]?.metadata?.sessionId ?? null)
                : null,
            streamId: null,
            updatedAt: new Date(),
          })
          .where(eq(subChats.id, input.subChatId))
          .run()

        return {
          success: true as const,
          messages: truncatedMessages,
          filesRestored,
          restoration: filesRestored ? ("checkpoint" as const) : ("conversation-only" as const),
        }
      })
    }),

  rollbackToMessage: publicProcedure
    .input(
      z.object({
        subChatId: z.string(),
        sdkMessageUuid: z.string(),
      }),
    )
    .mutation(
      async ({
        input,
      }): Promise<{ success: false; error: string } | { success: true; messages: any[] }> => {
        return withSubChatRewindGuard(input.subChatId, async () => {
          const db = getDatabase()

          const subChat = db.select().from(subChats).where(eq(subChats.id, input.subChatId)).get()
          if (!subChat) {
            return { success: false, error: "Sub-chat not found" }
          }
          if (subChat.codexRewindIntent)
            return { success: false, error: "Confirm the pending Codex rewind first." }

          const messages = JSON.parse(subChat.messages || "[]")
          const targetIndex = messages.findIndex(
            (m: any) => m.metadata?.sdkMessageUuid === input.sdkMessageUuid,
          )

          if (targetIndex === -1) {
            return { success: false, error: "Message not found" }
          }

          const chat = db.select().from(chats).where(eq(chats.id, subChat.chatId)).get()

          if (chat?.worktreePath) {
            const res = await applyRollbackStash(chat.worktreePath, input.sdkMessageUuid)
            if (!res.success) {
              return { success: false, error: `Git rollback failed: ${res.error}` }
            }
            if (!res.checkpointFound) {
              return { success: false, error: "Checkpoint not found - cannot rollback git state" }
            }
          }

          let truncatedMessages = messages.slice(0, targetIndex + 1)

          truncatedMessages = truncatedMessages.map((m: any, i: number) => {
            const { shouldResume, ...restMeta } = m.metadata || {}
            return {
              ...m,
              metadata: {
                ...restMeta,
                ...(i === truncatedMessages.length - 1 && { shouldResume: true }),
              },
            }
          })

          db.update(subChats)
            .set({
              messages: JSON.stringify(truncatedMessages),
              updatedAt: new Date(),
            })
            .where(eq(subChats.id, input.subChatId))
            .returning()
            .get()

          return {
            success: true,
            messages: truncatedMessages,
          }
        })
      },
    ),

  updateSubChatSession: publicProcedure
    .input(z.object({ id: z.string(), sessionId: z.string().nullable() }))
    .mutation(({ input }) => {
      const db = getDatabase()
      return db
        .update(subChats)
        .set({ sessionId: input.sessionId })
        .where(eq(subChats.id, input.id))
        .returning()
        .get()
    }),

  updateSubChatMode: publicProcedure
    .input(z.object({ id: z.string(), mode: z.enum(CHAT_MODES) }))
    .mutation(({ input }) => {
      const db = getDatabase()
      return db
        .update(subChats)
        .set({ mode: input.mode })
        .where(eq(subChats.id, input.id))
        .returning()
        .get()
    }),

  applyAutomaticTitle: publicProcedure
    .input(
      z.object({
        subChatId: z.string(),
        parentChatId: z.string(),
        name: z.string().trim().min(1).max(80),
      }),
    )
    .mutation(({ input }) => {
      const result = applyAutomaticChatTitle(getSqliteDatabase(), input)
      if (!result) throw new TRPCError({ code: "NOT_FOUND", message: "Chat not found" })
      return result
    }),

  renameSubChat: publicProcedure
    .input(z.object({ id: z.string(), name: z.string().min(1) }))
    .mutation(({ input }) => {
      const db = getDatabase()
      return db.transaction((tx) => {
        const updatedSubChat = tx
          .update(subChats)
          .set({ name: input.name, updatedAt: new Date() })
          .where(eq(subChats.id, input.id))
          .returning()
          .get()
        if (updatedSubChat) {
          tx.update(chats)
            .set({ name: input.name, updatedAt: new Date() })
            .where(eq(chats.id, updatedSubChat.chatId))
            .run()
        }
        return updatedSubChat
      })
    }),

  deleteSubChat: publicProcedure.input(z.object({ id: z.string() })).mutation(({ input }) => {
    const db = getDatabase()
    return db.delete(subChats).where(eq(subChats.id, input.id)).returning().get()
  }),

  getDiff: publicProcedure.input(diffWorktreeInput).query(async ({ input }) => {
    const db = getDatabase()
    const chat = db.select().from(chats).where(eq(chats.id, input.chatId)).get()
    assertExpectedDiffWorktree(chat?.worktreePath, input.expectedWorktreePath)

    if (!chat?.worktreePath) {
      return { diff: null, error: "No worktree path" }
    }

    const result = await getWorktreeDiff(chat.worktreePath, chat.baseBranch ?? undefined)

    if (input.expectedWorktreePath !== undefined) {
      const latest = db.select().from(chats).where(eq(chats.id, input.chatId)).get()
      assertExpectedDiffWorktree(latest?.worktreePath, input.expectedWorktreePath)
    }

    if (!result.success) {
      return { diff: null, error: result.error }
    }

    return { diff: result.diff || "" }
  }),

  getDiffReview: publicProcedure
    .input(
      z.object({
        chatId: z.string(),
        diffHash: z.string().regex(/^[a-f0-9]{64}$/),
        fileKey: z.string().max(8192),
        offset: z
          .number()
          .int()
          .min(0)
          .max(8 * 1024 * 1024)
          .default(0),
      }),
    )
    .subscription(async function* ({ input, signal }) {
      signal = AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(30_000)])
      const db = getDatabase()
      const chat = db.select().from(chats).where(eq(chats.id, input.chatId)).get()
      if (!chat?.worktreePath || chat.archivedAt) throw new Error("Review scope is unavailable")
      const root = assertRegisteredFilesystemRoot(chat.worktreePath, db)
      const current = await getWorktreeDiff(root.canonicalPath, undefined, {
        onlyUncommitted: true,
        signal,
      })
      signal?.throwIfAborted()
      if (
        !current.success ||
        current.diff === undefined ||
        createHash("sha256").update(current.diff).digest("hex") !== input.diffHash
      )
        throw new Error("Diff changed. Refresh before loading this section.")
      const result = await readDiffReview(
        root.canonicalPath,
        current.diff,
        input.fileKey,
        input.offset,
        signal,
      )
      if (result.kind === "image") {
        const after = await getWorktreeDiff(root.canonicalPath, undefined, {
          onlyUncommitted: true,
          signal,
        })
        if (!after.success || after.diff !== current.diff)
          throw new Error("Image diff changed while loading. Refresh the review.")
      }
      signal.throwIfAborted()
      const latest = db.select().from(chats).where(eq(chats.id, input.chatId)).get()
      if (
        latest?.worktreePath !== chat.worktreePath ||
        latest.archivedAt ||
        latest.projectId !== chat.projectId
      )
        throw new Error("Review scope changed")
      assertRegisteredFilesystemRoot(chat.worktreePath, db)
      yield result
    }),

  getParsedDiff: publicProcedure
    .input(
      diffWorktreeInput.extend({
        includeContents: z.boolean().default(true),
        knownDiffHash: z.string().optional(),
      }),
    )
    .query(async ({ input }) => {
      const db = getDatabase()
      const chat = db.select().from(chats).where(eq(chats.id, input.chatId)).get()
      assertExpectedDiffWorktree(chat?.worktreePath, input.expectedWorktreePath)

      if (!chat?.worktreePath) {
        return {
          files: [],
          totalAdditions: 0,
          totalDeletions: 0,
          fileContents: {},
          diffHash: "",
          unchanged: false as const,
          error: "No worktree path",
        }
      }

      const root = assertRegisteredFilesystemRoot(chat.worktreePath, db)
      const verifyReviewRoot = () => {
        const latest = db.select().from(chats).where(eq(chats.id, input.chatId)).get()
        if (latest?.worktreePath !== chat.worktreePath)
          throw new Error("Review worktree changed; refresh the diff")
        assertRegisteredFilesystemRoot(chat.worktreePath!, db)
      }
      const result = await getWorktreeDiff(root.canonicalPath, chat.baseBranch ?? undefined, {
        onlyUncommitted: true,
      })
      verifyReviewRoot()

      if (!result.success) {
        return {
          files: [],
          totalAdditions: 0,
          totalDeletions: 0,
          fileContents: {},
          diffHash: "",
          unchanged: false as const,
          error: result.error,
        }
      }

      const diffHash = createHash("sha256")
        .update(result.diff || "")
        .digest("hex")
      type ParsedDiffResponse = {
        files: ReturnType<typeof splitUnifiedDiffByFile>
        totalAdditions: number
        totalDeletions: number
        fileContents: Record<string, string>
        diffHash: string
        unchanged?: false
      }

      if (input.knownDiffHash && input.knownDiffHash === diffHash) {
        return { unchanged: true as const, diffHash }
      }

      const cacheKey = input.includeContents ? diffHash : `${diffHash}:no-contents`
      const fullCached = gitCache.getParsedDiff<ParsedDiffResponse>(chat.worktreePath, diffHash)
      if (input.includeContents) {
        if (fullCached) return fullCached
      } else {
        const summaryCached = gitCache.getParsedDiff<ParsedDiffResponse>(
          chat.worktreePath,
          cacheKey,
        )
        if (summaryCached) return summaryCached

        if (fullCached) {
          const summary = { ...fullCached, fileContents: {} }
          gitCache.setParsedDiff(chat.worktreePath, cacheKey, summary)
          return summary
        }
      }

      const files = splitUnifiedDiffByFile(result.diff || "").map((file) => ({
        ...file,
        observedDiffHash: diffHash,
      }))

      const totalAdditions = files.reduce((sum, f) => sum + f.additions, 0)
      const totalDeletions = files.reduce((sum, f) => sum + f.deletions, 0)

      const MAX_PREFETCH = 20
      const MAX_FILE_SIZE = 2 * 1024 * 1024

      const fileContents: Record<string, string> = {}

      if (input.includeContents) {
        const filesToFetch = files
          .filter((f) => !f.isBinary && !f.isDeletedFile)
          .slice(0, MAX_PREFETCH)
          .map((f) => ({
            key: f.key,
            filePath: f.newPath !== "/dev/null" ? f.newPath : f.oldPath,
          }))
          .filter((f) => f.filePath && f.filePath !== "/dev/null")

        await Promise.all(
          filesToFetch.map(async ({ key, filePath }) => {
            try {
              const content = (
                await readFileInsideRoot(root.canonicalPath, filePath, { maxBytes: MAX_FILE_SIZE })
              ).toString("utf-8")

              const checkLength = Math.min(content.length, 8192)
              for (let i = 0; i < checkLength; i++) {
                if (content.charCodeAt(i) === 0) {
                  return
                }
              }

              fileContents[key] = content
            } catch {}
          }),
        )
      }

      verifyReviewRoot()
      const response: ParsedDiffResponse = {
        files,
        totalAdditions,
        totalDeletions,
        fileContents,
        diffHash,
        unchanged: false,
      }

      gitCache.setParsedDiff(chat.worktreePath, cacheKey, response)
      return response
    }),

  /**
   * Generate a commit message using AI based on the diff
   * @param chatId - The chat ID to get worktree path from
   * @param filePaths - Optional list of file paths to generate message for (if not provided, uses all changed files)
   * @param ollamaModel - Optional Ollama model for offline generation
   */
  generateCommitMessage: publicProcedure
    .input(
      z.object({
        chatId: z.string(),
        filePaths: z.array(z.string()).optional(),
        ollamaModel: z.string().nullish(),
      }),
    )
    .mutation(async ({ input }) => {
      const db = getDatabase()
      const chat = db.select().from(chats).where(eq(chats.id, input.chatId)).get()

      if (!chat?.worktreePath) {
        throw new Error("No worktree path")
      }

      const result = await getWorktreeDiff(chat.worktreePath, chat.baseBranch ?? undefined)

      if (!result.success || !result.diff) {
        throw new Error("Failed to get diff")
      }

      let files = splitUnifiedDiffByFile(result.diff)

      if (input.filePaths && input.filePaths.length > 0) {
        const selectedPaths = new Set(input.filePaths)
        files = files.filter((f) => {
          const filePath = f.newPath !== "/dev/null" ? f.newPath : f.oldPath
          return (
            selectedPaths.has(filePath) ||
            [...selectedPaths].some((sp) => filePath.endsWith(sp) || sp.endsWith(filePath))
          )
        })
        console.log(
          `[generateCommitMessage] Filtered ${files.length} files from ${input.filePaths.length} selected paths`,
        )
      }

      if (files.length === 0) {
        throw new Error("No changes to commit")
      }

      const filteredDiff = files.map((f) => f.diffText).join("\n")
      const additions = files.reduce((sum, f) => sum + f.additions, 0)
      const deletions = files.reduce((sum, f) => sum + f.deletions, 0)

      const hasInternet = await checkInternetConnection()

      if (!hasInternet) {
        console.log("[generateCommitMessage] Offline - trying Ollama...")
        const ollamaMessage = await generateCommitMessageWithOllama(
          filteredDiff,
          files.length,
          additions,
          deletions,
          input.ollamaModel,
        )
        if (ollamaMessage) {
          console.log("[generateCommitMessage] Generated via Ollama:", ollamaMessage)
          return { message: ollamaMessage }
        }
        console.log("[generateCommitMessage] Ollama failed, using heuristic fallback")
      } else {
        console.log("[generateCommitMessage] Hosted API disabled, using heuristic fallback")
      }

      const fileNames = files.map((f) => {
        const filePath = f.newPath !== "/dev/null" ? f.newPath : f.oldPath
        return path.posix.basename(filePath) || filePath
      })

      const hasNewFiles = files.some((f) => f.oldPath === "/dev/null")
      const hasDeletedFiles = files.some((f) => f.newPath === "/dev/null")
      const hasOnlyDeletions = files.every((f) => f.additions === 0 && f.deletions > 0)

      const allPaths = files.map((f) => (f.newPath !== "/dev/null" ? f.newPath : f.oldPath))
      const hasTestFiles = allPaths.some((p) => p.includes("test") || p.includes("spec"))
      const hasDocFiles = allPaths.some((p) => p.endsWith(".md") || p.includes("doc"))
      const hasConfigFiles = allPaths.some(
        (p) =>
          p.includes("config") ||
          p.endsWith(".json") ||
          p.endsWith(".yaml") ||
          p.endsWith(".yml") ||
          p.endsWith(".toml"),
      )

      let prefix = "chore"
      if (hasNewFiles && !hasDeletedFiles) {
        prefix = "feat"
      } else if (hasOnlyDeletions) {
        prefix = "chore"
      } else if (hasTestFiles && !hasDocFiles && !hasConfigFiles) {
        prefix = "test"
      } else if (hasDocFiles && !hasTestFiles && !hasConfigFiles) {
        prefix = "docs"
      } else if (allPaths.some((p) => p.includes("fix") || p.includes("bug"))) {
        prefix = "fix"
      } else if (files.length > 0 && files.every((f) => f.additions > 0 || f.deletions > 0)) {
        prefix = "fix"
      }

      const uniqueFileNames = [...new Set(fileNames)]
      let message: string

      if (uniqueFileNames.length === 1) {
        message = `${prefix}: update ${uniqueFileNames[0]}`
      } else if (uniqueFileNames.length <= 3) {
        message = `${prefix}: update ${uniqueFileNames.join(", ")}`
      } else {
        message = `${prefix}: update ${uniqueFileNames.length} files`
      }

      console.log("[generateCommitMessage] Generated fallback message:", message)
      return { message }
    }),

  suggestTitle: publicProcedure
    .input(
      z.object({
        chatId: z.string().min(1),
        promptId: z.string().min(1),
        currentTitle: z.string().min(1).max(200),
        titleStyle: z.enum(CHAT_TITLE_STYLES),
        ollamaModel: z.string().nullish(),
        recentTurns: z
          .array(
            z.object({
              promptPreview: z.string().max(100),
              responsePreview: z.string().max(164).nullable(),
            }),
          )
          .min(2)
          .max(3),
      }),
    )
    .query(async ({ input }) => {
      const chat = getDatabase()
        .select({ name: chats.name, archivedAt: chats.archivedAt })
        .from(chats)
        .where(eq(chats.id, input.chatId))
        .get()
      if (!chat || chat.archivedAt || chat.name !== input.currentTitle) return null
      const generated = await generateChatMetadataWithOllama({
        currentTitle: input.currentTitle,
        userMessage: JSON.stringify(input.recentTurns),
        titleStyle: input.titleStyle,
        includeTags: false,
        model: input.ollamaModel,
      })
      const suggested =
        generated?.title ??
        fallbackChatTitleSuggestion(
          input.currentTitle,
          input.recentTurns.map((turn) => turn.promptPreview),
          input.titleStyle,
        )
      if (
        !suggested ||
        suggested.toLowerCase() === KEEP_CHAT_TITLE.toLowerCase() ||
        suggested.toLowerCase() === input.currentTitle.toLowerCase()
      )
        return null
      return suggested
    }),

  generateSubChatName: publicProcedure
    .input(
      z.object({
        userMessage: z.string().max(100_000),
        chatId: z.string().optional(),
        generateTitle: z.boolean().default(true),
        titleStyle: z.enum(CHAT_TITLE_STYLES).default("concise"),
        autoTag: z.boolean().default(false),
        tagConfidencePercent: z.number().int().min(50).max(100).default(95),
        ollamaModel: z.string().nullish(),
      }),
    )
    .mutation(async ({ input }) => {
      const fallback = fallbackChatMetadata(input.userMessage, input.titleStyle)
      const traceEnabled = !app.isPackaged && isStartupTraceEnabled()
      let namingProviderTiming: OllamaMetadataRequestTiming | undefined
      try {
        const generated =
          input.generateTitle || input.autoTag
            ? await generateChatMetadataWithOllama({
                userMessage: input.userMessage,
                titleStyle: input.titleStyle,
                includeTags: input.autoTag,
                model: input.ollamaModel,
                onRequestSettled: traceEnabled
                  ? (timing) => {
                      namingProviderTiming = timing
                    }
                  : undefined,
              })
            : null
        const inferredCandidates = input.autoTag
          ? inferHighConfidenceChatTags(input.userMessage)
          : []
        const candidates = inferredCandidates.map((candidate) => {
          const generatedCandidate = generated?.tags.find((tag) => tag.key === candidate.key)
          return generatedCandidate
            ? {
                ...candidate,
                confidence: Math.min(candidate.confidence, generatedCandidate.confidence),
              }
            : candidate
        })
        const appliedTags =
          input.autoTag && input.chatId
            ? applyAutomaticChatTags(getSqliteDatabase(), {
                chatId: input.chatId,
                candidates,
                minimumConfidence: input.tagConfidencePercent / 100,
              })
            : []
        const appliedAgentLabels =
          input.autoTag && input.chatId
            ? applyAutomaticAgentChatLabels(getSqliteDatabase(), {
                chatId: input.chatId,
                candidates,
                minimumConfidence: input.tagConfidencePercent / 100,
              })
            : []

        if (generated) {
          console.log("[generateSubChatName] Generated chat metadata via Ollama")
        } else if (input.generateTitle || input.autoTag) {
          console.log("[generateSubChatName] Local model unavailable, using safe fallback")
        }
        return {
          name: input.generateTitle ? (generated?.title ?? fallback.title) : null,
          appliedTags: appliedTags.map((tag) => tag.name),
          appliedAgentLabels: appliedAgentLabels.map((label) => label.key),
          ...(traceEnabled && { namingProviderTiming }),
        }
      } catch (error) {
        console.error("[generateSubChatName] Error:", error)
        return {
          name: input.generateTitle ? fallback.title : null,
          appliedTags: [] as string[],
          appliedAgentLabels: [] as string[],
          ...(traceEnabled && { namingProviderTiming }),
        }
      }
    }),

  getPrContext: publicProcedure.input(z.object({ chatId: z.string() })).query(async ({ input }) => {
    const db = getDatabase()
    const chat = db.select().from(chats).where(eq(chats.id, input.chatId)).get()

    if (!chat?.worktreePath) {
      return null
    }

    try {
      const git = simpleGit(chat.worktreePath)
      const status = await git.status()

      let hasUpstream = false
      try {
        const tracking = await git.raw(["rev-parse", "--abbrev-ref", "@{upstream}"])
        hasUpstream = !!tracking.trim()
      } catch {
        hasUpstream = false
      }

      return {
        branch: chat.branch || status.current || "unknown",
        baseBranch: chat.baseBranch || "main",
        uncommittedCount: status.files.length,
        hasUpstream,
      }
    } catch (error) {
      console.error("[getPrContext] Error:", error)
      return null
    }
  }),

  updatePrInfo: publicProcedure
    .input(
      z.object({
        chatId: z.string(),
        prUrl: z.string(),
        prNumber: z.number(),
      }),
    )
    .mutation(async ({ input }) => {
      const db = getDatabase()
      const result = db
        .update(chats)
        .set({
          prUrl: input.prUrl,
          prNumber: input.prNumber,
        })
        .where(eq(chats.id, input.chatId))
        .returning()
        .get()

      trackPRCreated({
        workspaceId: input.chatId,
        prNumber: input.prNumber,
      })

      return result
    }),

  getPrStatus: publicProcedure.input(z.object({ chatId: z.string() })).query(async ({ input }) => {
    const db = getDatabase()
    const chat = db.select().from(chats).where(eq(chats.id, input.chatId)).get()

    if (!chat?.worktreePath) {
      return null
    }

    return await fetchGitHubPRStatus(chat.worktreePath)
  }),

  mergePr: publicProcedure
    .input(
      z.object({
        chatId: z.string(),
        method: z.enum(["merge", "squash", "rebase"]).default("squash"),
      }),
    )
    .mutation(async ({ input }) => {
      const db = getDatabase()
      const chat = db.select().from(chats).where(eq(chats.id, input.chatId)).get()

      if (!chat?.worktreePath || !chat?.prNumber) {
        throw new Error("No PR to merge")
      }

      const prStatus = await fetchGitHubPRStatus(chat.worktreePath)
      if (prStatus?.pr?.mergeable === "CONFLICTING") {
        throw new Error(
          "MERGE_CONFLICT: This PR has merge conflicts with the base branch. " +
            "Please sync your branch with the latest changes from main to resolve conflicts.",
        )
      }

      try {
        await execWithShellEnv(
          "gh",
          ["pr", "merge", String(chat.prNumber), `--${input.method}`, "--delete-branch"],
          { cwd: chat.worktreePath },
        )
        return { success: true }
      } catch (error) {
        console.error("[mergePr] Error:", error)
        const errorMsg = error instanceof Error ? error.message : "Failed to merge PR"

        if (
          errorMsg.includes("not mergeable") ||
          errorMsg.includes("merge conflict") ||
          errorMsg.includes("cannot be cleanly created") ||
          errorMsg.includes("CONFLICTING")
        ) {
          throw new Error(
            "MERGE_CONFLICT: This PR has merge conflicts with the base branch. " +
              "Please sync your branch with the latest changes from main to resolve conflicts.",
          )
        }

        throw new Error(errorMsg)
      }
    }),

  getFileStats: publicProcedure
    .input(
      z.object({
        openSubChatIds: z.array(z.string()).optional(),
        chatIds: z.array(z.string()).optional(),
      }),
    )
    .query(async ({ input }) => {
      const db = getDatabase()

      if (
        (!input.openSubChatIds || input.openSubChatIds.length === 0) &&
        (!input.chatIds || input.chatIds.length === 0)
      ) {
        return []
      }

      const transcriptFields = {
        chatId: subChats.chatId,
        subChatId: subChats.id,
        messages: subChats.messages,
        checkout: sql<string | null>`coalesce(${chats.worktreePath}, ${projects.path})`,
      }
      const transcripts = db
        .select(transcriptFields)
        .from(subChats)
        .innerJoin(chats, eq(chats.id, subChats.chatId))
        .leftJoin(projects, eq(projects.id, chats.projectId))
      let allChats

      if (input.chatIds && input.chatIds.length > 0) {
        allChats = transcripts
          .where(
            and(
              inArray(subChats.chatId, input.chatIds),
              sql`(${subChats.messages} LIKE '%tool-Edit%' OR ${subChats.messages} LIKE '%tool-Write%')`,
            ),
          )
          .all()
      } else {
        allChats = transcripts.where(inArray(subChats.id, input.openSubChatIds!)).all()
      }

      const statsMap = new Map<
        string,
        { additions: number; deletions: number; fileCount: number }
      >()
      const recordedRuns = db
        .select({
          chatId: agentRuns.chatId,
          runId: agentRuns.id,
          worktreePath: agentRuns.worktreePath,
          additions: sql<number>`sum(${fileChangeManifests.additions})`,
          deletions: sql<number>`sum(${fileChangeManifests.deletions})`,
          fileCount: sql<number>`count(*)`,
        })
        .from(agentRuns)
        .innerJoin(
          fileChangeManifests,
          and(
            eq(fileChangeManifests.runId, agentRuns.id),
            ne(fileChangeManifests.changeType, "none"),
            ne(fileChangeManifests.filePath, ""),
          ),
        )
        .where(
          input.chatIds?.length
            ? inArray(agentRuns.chatId, input.chatIds)
            : inArray(agentRuns.subChatId, input.openSubChatIds!),
        )
        .groupBy(agentRuns.id)
        .all()
      const recordedIds = new Set(recordedRuns.map((row) => row.runId))
      const undone = await listUndoneRunIds(recordedRuns)
      for (const row of recordedRuns) {
        if (undone.has(row.runId)) continue
        const total = statsMap.get(row.chatId) ?? { additions: 0, deletions: 0, fileCount: 0 }
        total.additions += row.additions
        total.deletions += row.deletions
        total.fileCount += row.fileCount
        statsMap.set(row.chatId, total)
      }

      for (const row of allChats) {
        if (!row.messages || !row.chatId) continue
        const chatId = row.chatId

        try {
          const messages = JSON.parse(row.messages) as Array<{
            role: string
            metadata?: { runId?: string; transport?: string }
            parts?: Array<{
              type: string
              input?: {
                file_path?: string
                old_string?: string
                new_string?: string
                content?: string
              }
            }>
          }>

          const fileStates = new Map<
            string,
            { originalContent: string | null; currentContent: string }
          >()

          for (const msg of messages) {
            if (msg.role !== "assistant") continue
            if (
              msg.metadata?.runId &&
              (recordedIds.has(msg.metadata.runId) ||
                ["codex-runtime", "claude-code-runtime", "antigravity-runtime"].includes(
                  msg.metadata.transport ?? "",
                ))
            )
              continue
            for (const part of msg.parts || []) {
              if (part.type === "tool-Edit" || part.type === "tool-Write") {
                const filePath = part.input?.file_path
                if (!filePath) continue
                if (row.checkout) {
                  const relative = path.relative(row.checkout, path.resolve(row.checkout, filePath))
                  if (
                    relative === ".." ||
                    relative.startsWith(`..${path.sep}`) ||
                    path.isAbsolute(relative)
                  )
                    continue
                }
                if (
                  filePath.includes("claude-sessions") ||
                  filePath.includes("Application Support")
                )
                  continue

                const oldString = part.input?.old_string || ""
                const newString = part.input?.new_string || part.input?.content || ""

                const existing = fileStates.get(filePath)
                if (existing) {
                  existing.currentContent = newString
                } else {
                  fileStates.set(filePath, {
                    originalContent: part.type === "tool-Write" ? null : oldString,
                    currentContent: newString,
                  })
                }
              }
            }
          }

          let subChatAdditions = 0
          let subChatDeletions = 0
          let subChatFileCount = 0

          for (const [, state] of fileStates) {
            const original = state.originalContent || ""
            if (original === state.currentContent) continue

            const oldLines = original ? original.split("\n").length : 0
            const newLines = state.currentContent ? state.currentContent.split("\n").length : 0

            if (!original) {
              subChatAdditions += newLines
            } else {
              subChatAdditions += newLines
              subChatDeletions += oldLines
            }
            subChatFileCount += 1
          }

          const existing = statsMap.get(chatId) || {
            additions: 0,
            deletions: 0,
            fileCount: 0,
          }
          existing.additions += subChatAdditions
          existing.deletions += subChatDeletions
          existing.fileCount += subChatFileCount
          statsMap.set(chatId, existing)
        } catch {}
      }

      return Array.from(statsMap.entries()).map(([chatId, stats]) => ({
        chatId,
        ...stats,
      }))
    }),

  getPendingPlanApprovals: publicProcedure
    .input(z.object({ openSubChatIds: z.array(z.string()) }))
    .query(({ input }) => {
      const db = getDatabase()

      if (input.openSubChatIds.length === 0) {
        return []
      }

      const allSubChats = db
        .select({
          chatId: subChats.chatId,
          subChatId: subChats.id,
          mode: subChats.mode,
          messages: subChats.messages,
        })
        .from(subChats)
        .where(inArray(subChats.id, input.openSubChatIds))
        .all()

      const pendingApprovals: Array<{ subChatId: string; chatId: string }> = []

      for (const row of allSubChats) {
        if (!row.subChatId || !row.chatId) continue

        if (row.mode !== "plan") continue

        if (!row.messages) continue

        try {
          const messages = JSON.parse(row.messages) as Array<{
            role: string
            content?: string
            parts?: Array<{
              type: string
              text?: string
              output?: unknown
            }>
          }>

          const hasCompletedExitPlanMode = (): boolean => {
            for (let i = messages.length - 1; i >= 0; i--) {
              const msg = messages[i]
              if (!msg) continue

              if (msg.role === "assistant" && msg.parts) {
                const exitPlanPart = msg.parts.find((p) => p.type === "tool-ExitPlanMode")
                if (exitPlanPart && exitPlanPart.output !== undefined) {
                  return true
                }
              }
            }
            return false
          }

          if (hasCompletedExitPlanMode()) {
            pendingApprovals.push({
              subChatId: row.subChatId,
              chatId: row.chatId,
            })
          }
        } catch {}
      }

      return pendingApprovals
    }),

  getWorktreeStatus: publicProcedure
    .input(z.object({ chatId: z.string() }))
    .query(async ({ input }) => {
      const db = getDatabase()
      const chat = db.select().from(chats).where(eq(chats.id, input.chatId)).get()

      if (!chat?.worktreePath || !chat?.branch) {
        return { hasWorktree: false, uncommittedCount: 0 }
      }

      try {
        const git = simpleGit(chat.worktreePath)
        const status = await git.status()

        return {
          hasWorktree: true,
          uncommittedCount: status.files.length,
        }
      } catch (error) {
        console.warn("[getWorktreeStatus] Error checking worktree:", error)
        return { hasWorktree: false, uncommittedCount: 0 }
      }
    }),

  exportChat: publicProcedure
    .input(
      z.object({
        chatId: z.string(),
        subChatId: z.string().optional(),
        format: z.enum(["json", "markdown", "text", "handoff"]).default("markdown"),
      }),
    )
    .query(async ({ input }) => {
      const db = getDatabase()
      const chat = db.select().from(chats).where(eq(chats.id, input.chatId)).get()

      if (!chat) {
        throw new Error("Chat not found")
      }

      const project = chat.projectId
        ? db.select().from(projects).where(eq(projects.id, chat.projectId)).get()
        : null

      let chatSubChats
      if (input.subChatId) {
        const singleSubChat = db
          .select()
          .from(subChats)
          .where(and(eq(subChats.id, input.subChatId), eq(subChats.chatId, input.chatId)))
          .get()

        if (!singleSubChat) {
          throw new Error("Sub-chat not found")
        }
        chatSubChats = [singleSubChat]
      } else {
        chatSubChats = db
          .select()
          .from(subChats)
          .where(eq(subChats.chatId, input.chatId))
          .orderBy(subChats.createdAt)
          .all()
      }

      const allMessages: Array<{
        subChatId: string
        subChatName: string | null
        createdAt?: Date
        messages: Array<{
          id: string
          role: string
          createdAt?: Date | string
          parts: Array<{ type: string; text?: string; [key: string]: any }>
          metadata?: any
        }>
      }> = []

      for (const subChat of chatSubChats) {
        try {
          const messages = JSON.parse(subChat.messages || "[]")
          allMessages.push({
            subChatId: subChat.id,
            subChatName: subChat.name,
            createdAt: subChat.createdAt ?? undefined,
            messages,
          })
        } catch {}
      }

      const sanitizeFilename = (name: string): string => {
        return (
          name
            .replace(/[<>:"/\\|?*\x00-\x1F]/g, "_")
            .replace(/\s+/g, "_")
            .replace(/_+/g, "_")
            .replace(/^_|_$/g, "")
            .slice(0, 100) || "chat"
        )
      }

      const exportName =
        input.subChatId && chatSubChats[0]?.name
          ? `${chat.name || "chat"}-${chatSubChats[0].name}`
          : chat.name || "chat"
      const safeFilename = sanitizeFilename(exportName)

      if (input.format === "handoff") {
        return {
          format: "handoff" as const,
          content: formatChatHandoff({
            chat: {
              id: chat.id,
              name: chat.name,
              branch: chat.branch,
              createdAt: chat.createdAt ?? undefined,
            },
            project,
            conversations: allMessages,
          }),
          filename: `${safeFilename}-${chat.id.slice(0, 8)}-handoff.md`,
        }
      }

      if (input.format === "json") {
        return {
          format: "json" as const,
          content: JSON.stringify(
            {
              exportedAt: new Date().toISOString(),
              chat: {
                id: chat.id,
                name: chat.name,
                createdAt: chat.createdAt,
                branch: chat.branch,
                baseBranch: chat.baseBranch,
                prUrl: chat.prUrl,
              },
              project: project
                ? {
                    id: project.id,
                    name: project.name,
                    path: project.path,
                  }
                : null,
              conversations: allMessages.map((conversation) => ({
                ...conversation,
                messages: conversation.messages.map(omitHiddenFileContentFromMessage),
              })),
            },
            null,
            2,
          ),
          filename: `${safeFilename}-${chat.id.slice(0, 8)}.json`,
        }
      }

      if (input.format === "text") {
        let text = `# ${chat.name || "Untitled Chat"}\n`
        text += `exported: ${new Date().toISOString()}\n`
        if (project) {
          text += `project: ${project.name}\n`
        }
        text += `\n---\n\n`

        for (const subChatData of allMessages) {
          if (subChatData.subChatName) {
            text += `## ${subChatData.subChatName}\n\n`
          }

          for (const msg of subChatData.messages) {
            const role = msg.role === "user" ? "You" : "Assistant"
            text += `${role}:\n`

            for (const part of msg.parts || []) {
              if (part.type === "text" && part.text) {
                text += `${part.text}\n`
              } else if (part.type?.startsWith("tool-") && part.toolName) {
                text += `[used ${part.toolName} tool]\n`
              }
            }
            text += "\n"
          }
        }

        return {
          format: "text" as const,
          content: text,
          filename: `${safeFilename}-${chat.id.slice(0, 8)}.txt`,
        }
      }

      let markdown = `# ${chat.name || "Untitled Chat"}\n\n`
      markdown += `**Exported:** ${new Date().toISOString()}\n\n`
      if (project) {
        markdown += `**Project:** ${project.name}\n\n`
      }
      if (chat.branch) {
        markdown += `**Branch:** \`${chat.branch}\`\n\n`
      }
      if (chat.prUrl) {
        markdown += `**PR:** [${chat.prUrl}](${chat.prUrl})\n\n`
      }
      markdown += `---\n\n`

      for (const subChatData of allMessages) {
        if (subChatData.subChatName) {
          markdown += `## ${subChatData.subChatName}\n\n`
        }

        for (const msg of subChatData.messages) {
          const role = msg.role === "user" ? "**You**" : "**Assistant**"
          markdown += `### ${role}\n\n`

          for (const part of msg.parts || []) {
            if (part.type === "text" && part.text) {
              markdown += `${part.text}\n\n`
            } else if (part.type?.startsWith("tool-") && part.toolName) {
              const toolName = part.toolName
              if (toolName === "Bash" && part.input?.command) {
                markdown += `\`\`\`bash\n${part.input.command}\n\`\`\`\n\n`
              } else if ((toolName === "Edit" || toolName === "Write") && part.input?.file_path) {
                markdown += `> Modified: \`${part.input.file_path}\`\n\n`
              } else if (toolName === "Read" && part.input?.file_path) {
                markdown += `> Read: \`${part.input.file_path}\`\n\n`
              } else {
                markdown += `> *Used ${toolName} tool*\n\n`
              }
            }
          }
        }
      }

      return {
        format: "markdown" as const,
        content: markdown,
        filename: `${safeFilename}-${chat.id.slice(0, 8)}.md`,
      }
    }),

  getChatStats: publicProcedure
    .input(
      z.object({
        chatId: z.string(),
        subChatId: z.string().optional(),
      }),
    )
    .query(({ input }) => {
      const db = getDatabase()

      let chatSubChats
      if (input.subChatId) {
        const singleSubChat = db
          .select()
          .from(subChats)
          .where(and(eq(subChats.id, input.subChatId), eq(subChats.chatId, input.chatId)))
          .get()

        chatSubChats = singleSubChat ? [singleSubChat] : []
      } else {
        chatSubChats = db
          .select()
          .from(subChats)
          .where(eq(subChats.chatId, input.chatId))
          .orderBy(subChats.updatedAt)
          .all()
      }

      let messageCount = 0
      let userMessageCount = 0
      let assistantMessageCount = 0
      let toolCalls = 0
      const toolUsage: Record<string, number> = {}
      let totalInputTokens = 0
      let totalOutputTokens = 0
      let contextWindow = 0
      let latestContextTokens = 0
      const usageByRun = new Map<string, number>()
      let usageWithoutRun = 0

      for (const subChat of chatSubChats) {
        try {
          const messages = JSON.parse(subChat.messages || "[]") as Array<{
            role: string
            parts?: Array<{ type: string; toolName?: string }>
            metadata?: {
              runId?: string
              transport?: string
              model?: string
              inputTokens?: number
              outputTokens?: number
              totalTokens?: number
              cacheReadInputTokens?: number
              cacheCreationInputTokens?: number
              modelContextWindow?: number
              usage?: {
                inputTokens?: number
                outputTokens?: number
                contextWindow?: number
              }
            }
          }>

          for (const msg of messages) {
            messageCount++
            if (msg.role === "user") {
              userMessageCount++
            } else if (msg.role === "assistant") {
              assistantMessageCount++

              for (const part of msg.parts || []) {
                if (part.type?.startsWith("tool-") && part.toolName) {
                  toolCalls++
                  toolUsage[part.toolName] = (toolUsage[part.toolName] || 0) + 1
                }
              }

              if (msg.metadata) {
                const outputTokens =
                  msg.metadata.usage?.outputTokens ?? msg.metadata.outputTokens ?? 0
                const inputTokens =
                  msg.metadata.usage?.inputTokens ??
                  msg.metadata.inputTokens ??
                  (msg.metadata.totalTokens == null
                    ? 0
                    : Math.max(0, msg.metadata.totalTokens - outputTokens))
                const cachedTokens =
                  (msg.metadata.cacheReadInputTokens ?? 0) +
                  (msg.metadata.cacheCreationInputTokens ?? 0)
                const normalizedModel = msg.metadata.model?.toLowerCase() ?? ""
                const inputIncludesCachedTokens =
                  msg.metadata.transport === "codex-runtime" ||
                  normalizedModel.includes("codex") ||
                  normalizedModel.startsWith("gpt-")
                const countedInputTokens =
                  inputTokens + (inputIncludesCachedTokens ? 0 : cachedTokens)
                const messageTotalTokens = Math.max(
                  typeof msg.metadata.totalTokens === "number" &&
                    Number.isFinite(msg.metadata.totalTokens) &&
                    msg.metadata.totalTokens > 0
                    ? msg.metadata.totalTokens
                    : 0,
                  countedInputTokens + outputTokens,
                )

                totalInputTokens += countedInputTokens
                totalOutputTokens += outputTokens
                if (messageTotalTokens > 0) {
                  if (msg.metadata.runId) {
                    usageByRun.set(
                      msg.metadata.runId,
                      Math.max(usageByRun.get(msg.metadata.runId) ?? 0, messageTotalTokens),
                    )
                  } else {
                    usageWithoutRun += messageTotalTokens
                  }
                }
                contextWindow =
                  msg.metadata.usage?.contextWindow ??
                  msg.metadata.modelContextWindow ??
                  contextWindow
                latestContextTokens = countedInputTokens
              }
            }
          }
        } catch {}
      }

      const totalTokens =
        usageWithoutRun + [...usageByRun.values()].reduce((sum, value) => sum + value, 0)

      return {
        messageCount,
        userMessageCount,
        assistantMessageCount,
        toolCalls,
        toolUsage,
        totalInputTokens,
        totalOutputTokens,
        totalTokens,
        contextWindow,
        latestContextTokens,
        subChatCount: chatSubChats.length,
      }
    }),
})
