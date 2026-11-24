import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  statSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { execFileSync } from "node:child_process"
import Database from "better-sqlite3"
import { drizzle } from "drizzle-orm/better-sqlite3"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"
import { eq, sql } from "drizzle-orm"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  agentRuns,
  attachments,
  chats,
  checkpoints,
  closeDatabase,
  fileChangeManifests,
  getDatabase,
  projects,
  subChats,
  tasks,
} from "../src/main/lib/db"
import {
  captureCheckpoint,
  captureRunManifest,
  restoreCheckpoint,
  resolveCleanHead,
} from "../src/main/lib/checkpoints"
import { chatsRouter } from "../src/main/lib/trpc/routers/chats"
import { createPortableDatabase } from "../src/main/lib/portability/database"
import { portableScopeRegistry } from "../src/main/lib/portability/scope-registry"
import { runsRouter } from "../src/main/lib/trpc/routers/runs"
import { sweepAbandonedCheckpointPreparations } from "../src/main/lib/checkpoint-preparation"
import {
  leaseCheckpointFiles,
  reclaimCheckpointFiles,
} from "../src/main/lib/checkpoint-file-retention"
import * as dbSchema from "../src/main/lib/db/schema"
import { getRunChangeReview, undoRunChangeSet } from "../src/main/lib/run-change-undo"
import { permissionsRouter } from "../src/main/lib/trpc/routers/permissions"
import { searchRouter } from "../src/main/lib/trpc/routers/search"
import { tasksRouter } from "../src/main/lib/trpc/routers/tasks"
import {
  getDetachedChatCheckoutPath,
  getResolvedWorktreeStatus,
  listWorktreeOptions,
  resolveDefaultWorktree,
} from "../src/main/lib/worktree-resolver"
import { createWorktree, getCurrentBranch } from "../src/main/lib/git/worktree"
import { createWorktreeForChat, removeWorktree } from "../src/main/lib/git"
import {
  assertRegisteredWorktree,
  bindRegisteredFilesystemRoot,
} from "../src/main/lib/git/security/path-validation"
// @ts-expect-error JavaScript test helper intentionally has no declaration file.
import { createIsolatedTestGitEnvironment } from "../scripts/lib/test-git-environment.mjs"

const electronState = vi.hoisted(() => ({
  userDataPath: "/tmp/flapstack-vitest-initial",
  homePath: "/tmp",
}))

vi.mock("electron", () => ({
  app: {
    getPath: (name: string) =>
      name === "home" ? electronState.homePath : electronState.userDataPath,
    getVersion: () => "0.0.0-test",
    isPackaged: false,
  },
  BrowserWindow: {
    fromId: () => null,
    getAllWindows: () => [],
    getFocusedWindow: () => null,
  },
  dialog: {
    showOpenDialog: vi.fn(),
  },
}))

vi.mock("drizzle-orm/better-sqlite3/migrator", () => ({
  migrate: vi.fn(),
}))

vi.mock("../src/main/index", () => ({
  getAuthManager: () => null,
}))

vi.mock("../src/main/lib/analytics", () => ({
  trackPRCreated: vi.fn(),
  trackWorkspaceArchived: vi.fn(),
  trackWorkspaceCreated: vi.fn(),
  trackWorkspaceDeleted: vi.fn(),
  trackProjectOpened: vi.fn(),
}))

vi.mock("../src/main/lib/git", () => ({
  createWorktreeForChat: vi.fn(),
  fetchGitHubPRStatus: vi.fn(),
  getGitRemoteInfo: vi.fn(async () => ({
    remoteUrl: null,
    provider: null,
    owner: null,
    repo: null,
  })),
  getWorktreeDiff: vi.fn(),
  removeWorktree: vi.fn(),
  sanitizeProjectName: (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
}))

vi.mock("../src/main/lib/git/worktree", () => ({
  createWorktree: vi.fn(),
  getCurrentBranch: vi.fn(),
  getDefaultBranch: vi.fn(async () => "main"),
}))

vi.mock("../src/main/lib/terminal/manager", () => ({
  terminalManager: {
    killByWorkspaceId: vi.fn(async () => ({ killed: 0 })),
  },
}))

const ctx = { getWindow: () => null }

let userDataDir: string
let homeDir: string

beforeEach(() => {
  vi.clearAllMocks()
  userDataDir = mkdtempSync(join(tmpdir(), "flapstack-e1-db-"))
  homeDir = mkdtempSync(join(tmpdir(), "flapstack-e1-home-"))
  electronState.userDataPath = userDataDir
  electronState.homePath = homeDir
  process.env.FLAPSTACK_DB_PATH = join(userDataDir, "agents.db")
  process.env.FLAPSTACK_CONFIG_DIR = userDataDir
  createTestSchema()
})

afterEach(() => {
  closeDatabase()
  delete process.env.FLAPSTACK_DB_PATH
  delete process.env.FLAPSTACK_CONFIG_DIR
  rmSync(userDataDir, { recursive: true, force: true })
  rmSync(homeDir, { recursive: true, force: true })
})

function createTestSchema() {
  const db = getDatabase()
  const statements = [
    "PRAGMA foreign_keys=ON",
    `CREATE TABLE projects (
      id text PRIMARY KEY NOT NULL,
      name text NOT NULL,
      path text NOT NULL UNIQUE,
      created_at integer,
      updated_at integer,
      git_remote_url text,
      git_provider text,
      git_owner text,
      git_repo text,
      icon_path text,
      default_permission_mode text DEFAULT 'ask-before-edits' NOT NULL,
      default_custom_permissions text,
      vault_context_sections text,
      pinned_at integer,
      archived_at integer
    )`,
    `CREATE TABLE filesystem_root_registrations (
      path text PRIMARY KEY NOT NULL,
      canonical_path text NOT NULL,
      device_id text,
      inode_id text,
      bound_at integer NOT NULL
    )`,
    `CREATE TABLE tasks (
      id text PRIMARY KEY NOT NULL,
      project_id text NOT NULL REFERENCES projects(id) ON DELETE cascade,
      name text NOT NULL,
      description text,
      status text DEFAULT 'backlog' NOT NULL,
      board_order text DEFAULT 'a0' NOT NULL,
      version integer DEFAULT 1 NOT NULL,
      source_type text,
      source_path text,
      source_candidate_id text,
      source_fingerprint text,
      default_permission_mode text DEFAULT 'ask-before-edits' NOT NULL,
      default_custom_permissions text,
      vault_context_sections text,
      primary_worktree_path text,
      primary_branch text,
      pinned_at integer,
      archived_at integer,
      created_at integer,
      updated_at integer
    )`,
    "CREATE INDEX tasks_project_id_idx ON tasks(project_id)",
    `CREATE TABLE chats (
      id text PRIMARY KEY NOT NULL,
      name text,
      project_id text REFERENCES projects(id) ON DELETE cascade,
      task_id text REFERENCES tasks(id) ON DELETE cascade,
      scope text DEFAULT 'project' NOT NULL,
      permission_mode text DEFAULT 'ask-before-edits' NOT NULL,
      custom_permissions text,
      harness text,
      model text,
      runtime_preference text,
      assigned_role text,
      lead_chat_id text,
      discussion_chat_id text,
      created_at integer,
      updated_at integer,
      archived_at integer,
      pinned_at integer,
      worktree_path text,
      branch text,
      base_branch text,
      pr_url text,
      pr_number integer,
      mcp_exposure_enabled integer DEFAULT false NOT NULL,
      parent_chat_id text,
      initiator_chat_id text,
      parent_run_id text,
      ancestor_chat_ids text
    )`,
    `CREATE TABLE agent_runtime_defaults (
      id text PRIMARY KEY NOT NULL,
      scope_type text NOT NULL,
      scope_id text,
      harness text NOT NULL,
      preference text NOT NULL,
      version integer DEFAULT 1 NOT NULL,
      created_at integer,
      updated_at integer
    )`,
    "CREATE INDEX chats_worktree_path_idx ON chats(worktree_path)",
    "CREATE INDEX chats_task_id_idx ON chats(task_id)",
    "CREATE INDEX chats_scope_idx ON chats(scope)",
    `CREATE TABLE sub_chats (
      id text PRIMARY KEY NOT NULL,
      name text,
      chat_id text NOT NULL REFERENCES chats(id) ON DELETE cascade,
      session_id text,
      stream_id text,
      mode text DEFAULT 'agent' NOT NULL,
      harness text,
      model text,
      permission_mode text,
      worktree_path text,
      run_status text,
      messages text DEFAULT '[]' NOT NULL,
      created_at integer,
      updated_at integer
    )`,
    "CREATE TABLE record_task_worktrees (chat_id TEXT)",
    "CREATE TABLE record_chat_links (chat_id TEXT)",
    `CREATE TABLE agent_runs (
      id text PRIMARY KEY NOT NULL,
      chat_id text NOT NULL REFERENCES chats(id) ON DELETE cascade,
      sub_chat_id text REFERENCES sub_chats(id) ON DELETE set null,
      harness text NOT NULL,
      model text,
      permission_mode text NOT NULL,
      custom_permissions text,
      worktree_path text,
      prompt_message_id text,
      initial_prompt text,
      vault_context_sections text,
      vault_context_manifest text,
      status text DEFAULT 'running' NOT NULL,
      started_at integer,
      completed_at integer,
      before_checkpoint_id text,
      after_checkpoint_id text,
      runtime_snapshot_version integer DEFAULT 0 NOT NULL,
      runtime_preference text DEFAULT 'flapstack-native' NOT NULL,
      runtime_preference_source text DEFAULT 'legacy' NOT NULL,
      resolved_runtime text DEFAULT 'flapstack-native' NOT NULL,
      runtime_adapter_version text DEFAULT 'legacy-stage3' NOT NULL,
      runtime_protocol_version text DEFAULT 'legacy-stage3' NOT NULL,
      runtime_capability_snapshot text DEFAULT '{}' NOT NULL,
      runtime_control_snapshot text DEFAULT '{}' NOT NULL,
      runtime_launch_identity text,
      provider_account_id text DEFAULT 'legacy-system-default' NOT NULL,
      provider_auth_mode text DEFAULT 'legacy' NOT NULL,
      provider_runtime_target text DEFAULT 'local' NOT NULL,
      provider_credential_revision text DEFAULT 'legacy' NOT NULL
    )`,
    "CREATE INDEX agent_runs_chat_id_idx ON agent_runs(chat_id)",
    `CREATE TABLE checkpoints (
      id text PRIMARY KEY NOT NULL,
      run_id text NOT NULL REFERENCES agent_runs(id) ON DELETE cascade,
      kind text NOT NULL,
      worktree_path text,
      git_commit text,
      git_status_json text,
      created_at integer
    )`,
    "CREATE INDEX checkpoints_run_id_idx ON checkpoints(run_id)",
    `CREATE TABLE file_change_manifests (
      id text PRIMARY KEY NOT NULL,
      run_id text NOT NULL REFERENCES agent_runs(id) ON DELETE cascade,
      file_path text NOT NULL,
      change_type text NOT NULL,
      additions integer DEFAULT 0 NOT NULL,
      deletions integer DEFAULT 0 NOT NULL,
      before_hash text,
      after_hash text
    )`,
    "CREATE INDEX file_change_manifests_run_id_idx ON file_change_manifests(run_id)",
    `CREATE TABLE attachments (
      id text PRIMARY KEY NOT NULL,
      chat_id text NOT NULL REFERENCES chats(id) ON DELETE cascade,
      task_id text REFERENCES tasks(id) ON DELETE set null,
      kind text NOT NULL,
      name text NOT NULL,
      source_path text,
      source_kind text,
      stored_path text,
      content_text text,
      byte_length integer,
      mime_type text,
      sha256 text,
      created_at integer
    )`,
    "CREATE INDEX attachments_chat_id_idx ON attachments(chat_id)",
    "CREATE INDEX attachments_task_id_idx ON attachments(task_id)",
    `CREATE TABLE voice_artifacts (
      id text PRIMARY KEY NOT NULL,
      chat_id text NOT NULL REFERENCES chats(id) ON DELETE cascade,
      sub_chat_id text REFERENCES sub_chats(id) ON DELETE set null,
      message_id text,
      kind text NOT NULL,
      text text NOT NULL,
      adapter_id text NOT NULL,
      synthesis_key text,
      voice_id text,
      rate_milli integer,
      audio_path text,
      mime_type text,
      byte_length integer DEFAULT 0 NOT NULL,
      created_at integer,
      last_played_at integer
    )`,
  ]

  for (const migration of [
    "0038_agent_profiles.sql",
    "0049_agent_profile_chat_bindings.sql",
    "0077_run_timings.sql",
    "0079_mcp_turn_settings.sql",
    "0081_codex_rewind_intent.sql",
  ]) {
    statements.push(
      ...readFileSync(join(process.cwd(), "drizzle", migration), "utf8").split(
        "--> statement-breakpoint",
      ),
    )
  }
  for (const statement of statements) {
    db.run(sql.raw(statement))
  }
}

function insertProject(name: string, values: Partial<typeof projects.$inferInsert> = {}) {
  return getDatabase()
    .insert(projects)
    .values({
      name,
      path: join(homeDir, name),
      ...values,
    })
    .returning()
    .get()
}

function insertTask(
  projectId: string,
  name: string,
  values: Partial<typeof tasks.$inferInsert> = {},
) {
  return getDatabase()
    .insert(tasks)
    .values({
      projectId,
      name,
      ...values,
    })
    .returning()
    .get()
}

function insertChat(values: Partial<typeof chats.$inferInsert>) {
  return getDatabase().insert(chats).values(values).returning().get()
}

describe("permanent chat deletion", () => {
  it("preserves metadata when worktree cleanup fails so deletion can be retried", async () => {
    const project = insertProject("delete-retry-project")
    const chat = insertChat({
      scope: "project",
      projectId: project.id,
      name: "Retry deletion",
      worktreePath: join(homeDir, "delete-retry-worktree"),
      branch: "flapstack/retry",
    })
    vi.mocked(removeWorktree).mockResolvedValue({ success: false, error: "worktree busy" })

    await expect(chatsRouter.createCaller(ctx).delete({ id: chat.id })).rejects.toThrow(
      /chat was not deleted/i,
    )
    expect(getDatabase().select().from(chats).where(eq(chats.id, chat.id)).get()).toBeDefined()
  })

  it("deletes successful archived cleanups but retains each failed retry handle", async () => {
    const project = insertProject("delete-archived-project")
    const failed = insertChat({
      scope: "project",
      projectId: project.id,
      name: "Failed archived deletion",
      worktreePath: join(homeDir, "failed-archived-worktree"),
      branch: "flapstack/failed",
      archivedAt: new Date(),
    })
    const successful = insertChat({
      scope: "project",
      projectId: project.id,
      name: "Successful archived deletion",
      worktreePath: join(homeDir, "successful-archived-worktree"),
      branch: "flapstack/successful",
      archivedAt: new Date(),
    })
    vi.mocked(removeWorktree).mockImplementation(async (_projectPath, worktreePath) =>
      worktreePath === failed.worktreePath
        ? { success: false, error: "worktree busy" }
        : { success: true },
    )

    await expect(
      chatsRouter.createCaller(ctx).deleteArchived({ ids: [failed.id, successful.id] }),
    ).resolves.toEqual({ deletedCount: 1, failedChatIds: [failed.id] })
    expect(getDatabase().select().from(chats).where(eq(chats.id, failed.id)).get()).toBeDefined()
    expect(
      getDatabase().select().from(chats).where(eq(chats.id, successful.id)).get(),
    ).toBeUndefined()
  })

  it("deletes a detached chat when its worktree and project are already absent", async () => {
    const missingWorktree = join(homeDir, "already-removed-worktree")
    const chat = insertChat({
      scope: "global",
      name: "Detached cleanup",
      worktreePath: missingWorktree,
      branch: "flapstack/detached",
    })

    await expect(chatsRouter.createCaller(ctx).delete({ id: chat.id })).resolves.toMatchObject({
      id: chat.id,
    })
    expect(removeWorktree).not.toHaveBeenCalled()
  })

  it("keeps the retry handle when an orphaned worktree directory still exists", async () => {
    const orphanedWorktree = join(homeDir, "orphaned-worktree")
    mkdirSync(orphanedWorktree)
    const chat = insertChat({
      scope: "global",
      name: "Orphaned cleanup",
      worktreePath: orphanedWorktree,
      branch: "flapstack/orphaned",
    })

    await expect(chatsRouter.createCaller(ctx).delete({ id: chat.id })).rejects.toThrow(
      /registered project/i,
    )
    expect(getDatabase().select().from(chats).where(eq(chats.id, chat.id)).get()).toBeDefined()
  })
})

describe("top-level chat forks", () => {
  it("creates one new sidebar chat instead of a second internal conversation", async () => {
    const db = getDatabase()
    const sourceChat = insertChat({ scope: "global", name: "Fix window drag and layout" })
    const sourceConversation = db
      .insert(subChats)
      .values({
        chatId: sourceChat.id,
        mode: "write",
        messages: JSON.stringify([
          { id: "user-1", role: "user", parts: [{ type: "text", text: "Fix it" }] },
          {
            id: "assistant-1",
            role: "assistant",
            parts: [{ type: "text", text: "Working on it" }],
            metadata: { sdkMessageUuid: "sdk-1" },
          },
        ]),
      })
      .returning()
      .get()

    const result = await chatsRouter.createCaller(ctx).forkSubChat({
      subChatId: sourceConversation.id,
      messageId: "assistant-1",
    })

    expect(result.chat).toMatchObject({ name: "Fix window drag and layout (2)", scope: "global" })
    expect(result.subChat.chatId).toBe(result.chat.id)
    expect(db.select().from(subChats).where(eq(subChats.chatId, sourceChat.id)).all()).toHaveLength(
      1,
    )
    expect(
      db.select().from(subChats).where(eq(subChats.chatId, result.chat.id)).all(),
    ).toHaveLength(1)

    const forkedMessages = JSON.parse(result.subChat.messages)
    expect(forkedMessages).toHaveLength(2)
    expect(forkedMessages[1].metadata).toMatchObject({
      sdkMessageUuid: "sdk-1",
      shouldForkResume: true,
    })
  })

  it("keeps a pending Codex rewind from copying the native session into a fork", async () => {
    const db = getDatabase()
    const chat = insertChat({ scope: "global", harness: "codex" })
    const conversation = db
      .insert(subChats)
      .values({
        chatId: chat.id,
        harness: "codex",
        sessionId: "native-thread",
        messages: JSON.stringify([{ id: "selected", role: "user" }]),
        codexRewindIntent: JSON.stringify({
          messageId: "selected",
          threadId: "native-thread",
          targetId: "native-turn",
          headBefore: "native-turn",
          headAfter: null,
          transcriptHash: "fixture",
        }),
      })
      .returning()
      .get()

    await expect(
      chatsRouter.createCaller(ctx).forkSubChat({
        subChatId: conversation.id,
        messageId: "selected",
      }),
    ).rejects.toThrow(/pending Codex rewind/)
    expect(db.select().from(chats).all()).toHaveLength(1)
    expect(
      db.select().from(subChats).where(eq(subChats.sessionId, "native-thread")).all(),
    ).toHaveLength(1)
  })
})

it("rejects a delayed full transcript save that would erase a post-rewind turn", async () => {
  const db = getDatabase()
  const chat = insertChat({ scope: "global", harness: "codex" })
  const keep = { id: "kept", role: "user" }
  const conversation = db
    .insert(subChats)
    .values({
      chatId: chat.id,
      harness: "codex",
      messages: JSON.stringify([keep]),
      codexRewindDiscarded: JSON.stringify({
        messageIds: ["discarded"],
        runIds: ["discarded-run"],
      }),
    })
    .returning()
    .get()

  const caller = chatsRouter.createCaller(ctx)
  const continuation = JSON.stringify(
    [
      keep,
      { id: "next-user", role: "user" },
      { id: "next-assistant", role: "assistant", metadata: { runId: "next-run" } },
    ],
    null,
    2,
  )
  const saved = await caller.updateSubChatMessages({
    id: conversation.id,
    messages: continuation,
  })
  expect(saved?.messages).toBe(continuation)
  for (const stale of [
    { id: "discarded", role: "user" },
    { id: "alternate-assistant-id", role: "assistant", metadata: { runId: "discarded-run" } },
  ]) {
    await expect(
      caller.updateSubChatMessages({
        id: conversation.id,
        messages: JSON.stringify([keep, stale]),
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" })
  }
  expect(db.select().from(subChats).where(eq(subChats.id, conversation.id)).get()?.messages).toBe(
    continuation,
  )
})

describe("chat export visibility", () => {
  it("excludes hidden file payloads from local JSON clipboard/export data", async () => {
    const db = getDatabase()
    const chat = insertChat({ scope: "global", name: "Hidden file export" })
    const secret = "sk-proj-hidden-export-secret"
    db.insert(subChats)
      .values({
        chatId: chat.id,
        messages: JSON.stringify([
          {
            id: "current",
            role: "user",
            parts: [
              { type: "text", text: "visible current" },
              { type: "file-content", content: secret, name: "current.txt" },
            ],
          },
          {
            id: "legacy",
            role: "user",
            content: [
              { type: "text", text: "visible legacy" },
              { type: "file-content", text: secret, name: "legacy.txt" },
            ],
          },
        ]),
      })
      .run()

    const exported = await chatsRouter.createCaller(ctx).exportChat({
      chatId: chat.id,
      format: "json",
    })
    expect(exported.content).toContain("visible current")
    expect(exported.content).toContain("visible legacy")
    expect(exported.content).not.toContain(secret)
    expect(exported.content).not.toContain("file-content")
  })
})

describe("Stage 1 E1 scope lifecycle", () => {
  it("creates, lists, validates, and moves project/task/global chats", async () => {
    const db = getDatabase()
    const project = insertProject("alpha", { defaultPermissionMode: "read-only" })
    const otherProject = insertProject("beta")
    const taskCaller = tasksRouter.createCaller(ctx)
    const chatCaller = chatsRouter.createCaller(ctx)

    const task = await taskCaller.create({
      projectId: project.id,
      name: "Build parser",
      description: "scope lifecycle task",
    })
    expect(task.defaultPermissionMode).toBe("read-only")

    db.update(projects)
      .set({ defaultPermissionMode: "full-access" })
      .where(eq(projects.id, project.id))
      .run()
    const laterTask = await taskCaller.create({ projectId: project.id, name: "New default task" })
    expect(laterTask.defaultPermissionMode).toBe("full-access")
    expect(db.select().from(tasks).where(eq(tasks.id, task.id)).get()?.defaultPermissionMode).toBe(
      "read-only",
    )

    const globalChat = await chatCaller.create({
      scope: "global",
      name: "Global notes",
      useWorktree: false,
    })
    expect(globalChat).toMatchObject({
      scope: "global",
      projectId: null,
      taskId: null,
      mcpExposureEnabled: true,
    })

    const projectChat = await chatCaller.create({
      scope: "project",
      projectId: project.id,
      name: "Project notes",
      useWorktree: false,
    })
    expect(projectChat).toMatchObject({
      scope: "project",
      projectId: project.id,
      taskId: null,
      permissionMode: "full-access",
      worktreePath: project.path,
    })
    const taskChat = await chatCaller.create({
      scope: "task",
      taskId: task.id,
      name: "Task notes",
      useWorktree: false,
    })
    expect(taskChat).toMatchObject({
      scope: "task",
      projectId: project.id,
      taskId: task.id,
      permissionMode: "read-only",
      worktreePath: project.path,
    })

    await expect(
      chatCaller.create({
        scope: "global",
        projectId: project.id,
        name: "Invalid global",
        useWorktree: false,
      }),
    ).rejects.toThrow("Global chats cannot have projectId or taskId")
    await expect(
      chatCaller.create({ scope: "project", name: "Invalid project", useWorktree: false }),
    ).rejects.toThrow("Project chats require projectId and cannot have taskId")
    await expect(
      chatCaller.create({
        scope: "task",
        projectId: otherProject.id,
        taskId: task.id,
        name: "Invalid task project",
        useWorktree: false,
      }),
    ).rejects.toThrow("Task does not belong to project")

    expect((await chatCaller.list({ scope: "global" })).map((chat) => chat.id)).toEqual([
      globalChat.id,
    ])
    expect(
      (await chatCaller.list({ projectId: project.id })).map((chat) => chat.id).sort(),
    ).toEqual([projectChat.id, taskChat.id].sort())
    expect((await taskCaller.listChats({ taskId: task.id })).map((chat) => chat.id)).toEqual([
      taskChat.id,
    ])

    const movedToTask = await chatCaller.move({
      id: projectChat.id,
      scope: "task",
      taskId: task.id,
    })
    expect(movedToTask).toMatchObject({
      scope: "task",
      projectId: project.id,
      taskId: task.id,
      worktreePath: project.path,
    })

    const movedToProject = await chatCaller.move({
      id: projectChat.id,
      scope: "project",
      projectId: project.id,
    })
    expect(movedToProject).toMatchObject({
      scope: "project",
      projectId: project.id,
      taskId: null,
      worktreePath: project.path,
    })

    const movedAcrossProjects = await chatCaller.move({
      id: projectChat.id,
      scope: "project",
      projectId: otherProject.id,
    })
    expect(movedAcrossProjects).toMatchObject({
      scope: "project",
      projectId: otherProject.id,
      taskId: null,
      worktreePath: otherProject.path,
      branch: null,
    })

    await chatCaller.move({
      id: projectChat.id,
      scope: "project",
      projectId: project.id,
    })

    const movedDefaultToGlobal = await chatCaller.move({
      id: projectChat.id,
      scope: "global",
    })
    expect(movedDefaultToGlobal).toMatchObject({
      scope: "global",
      projectId: null,
      taskId: null,
      worktreePath: null,
      branch: null,
    })

    const customWorktreePath = join(homeDir, "explicit-custom-worktree")
    const customChat = insertChat({
      scope: "project",
      projectId: project.id,
      name: "Custom checkout",
      worktreePath: customWorktreePath,
      branch: "custom/test",
    })
    const movedCustomToGlobal = await chatCaller.move({ id: customChat.id, scope: "global" })
    expect(movedCustomToGlobal).toMatchObject({
      scope: "global",
      projectId: null,
      taskId: null,
      worktreePath: customWorktreePath,
      branch: "custom/test",
    })

    const movedCustomToProject = await chatCaller.move({
      id: customChat.id,
      scope: "project",
      projectId: otherProject.id,
    })
    expect(movedCustomToProject).toMatchObject({
      scope: "project",
      projectId: otherProject.id,
      taskId: null,
      worktreePath: customWorktreePath,
      branch: "custom/test",
    })

    const generatedChat = insertChat({
      scope: "project",
      projectId: project.id,
      name: "Generated checkout",
      worktreePath: join(homedir(), ".flapstack", "worktrees", "project", "generated-chat"),
      branch: "flapstack/generated-chat",
      baseBranch: "main",
    })
    const movedGenerated = await chatCaller.move({
      id: generatedChat.id,
      scope: "project",
      projectId: otherProject.id,
    })
    expect(movedGenerated).toMatchObject({
      projectId: otherProject.id,
      worktreePath: otherProject.path,
      branch: null,
      baseBranch: null,
    })
  })

  it("persists chat permission selector changes and resolves them for launches", async () => {
    const project = insertProject("permissions", { defaultPermissionMode: "read-only" })
    const chat = insertChat({
      scope: "project",
      projectId: project.id,
      name: "Permission chat",
      permissionMode: "read-only",
    })
    const subChat = getDatabase()
      .insert(subChats)
      .values({ chatId: chat.id, permissionMode: "read-only" })
      .returning()
      .get()
    const caller = permissionsRouter.createCaller(ctx)

    expect(await caller.resolveForChat({ chatId: chat.id })).toMatchObject({
      mode: "read-only",
      source: "chat",
    })

    await caller.setChatMode({
      chatId: chat.id,
      mode: "auto-edit-project-only",
      scope: "current-chat",
    })

    expect(getDatabase().select().from(chats).where(eq(chats.id, chat.id)).get()).toMatchObject({
      permissionMode: "auto-edit-project-only",
    })
    expect(
      getDatabase().select().from(subChats).where(eq(subChats.id, subChat.id)).get(),
    ).toMatchObject({ permissionMode: "auto-edit-project-only" })
    expect(await caller.resolveForChat({ chatId: chat.id })).toMatchObject({
      mode: "auto-edit-project-only",
      source: "chat",
    })
  })

  it("atomically synchronizes all live permission rows and preserves run snapshots", async () => {
    const db = getDatabase()
    const firstProject = insertProject("permissions-all-one", {
      defaultPermissionMode: "read-only",
    })
    const secondProject = insertProject("permissions-all-two", {
      defaultPermissionMode: "auto-edit-project-only",
    })
    const task = insertTask(firstProject.id, "Permission task", {
      defaultPermissionMode: "read-only",
    })
    const activeChat = insertChat({
      scope: "task",
      projectId: firstProject.id,
      taskId: task.id,
      name: "Active permission chat",
      permissionMode: "read-only",
    })
    const archivedChat = insertChat({
      scope: "project",
      projectId: secondProject.id,
      name: "Archived permission chat",
      permissionMode: "auto-edit-project-only",
      archivedAt: new Date(),
    })
    const activeSubChat = db
      .insert(subChats)
      .values({ chatId: activeChat.id, permissionMode: "read-only" })
      .returning()
      .get()
    db.insert(subChats)
      .values({ chatId: archivedChat.id, permissionMode: "auto-edit-project-only" })
      .run()
    const historicalRun = db
      .insert(agentRuns)
      .values({
        chatId: activeChat.id,
        subChatId: activeSubChat.id,
        harness: "claude-code",
        permissionMode: "read-only",
        status: "running",
      })
      .returning()
      .get()
    const caller = permissionsRouter.createCaller(ctx)

    expect(await caller.getPreferences()).toEqual({
      globalDefault: "ask-before-edits",
      changeBehavior: "ask",
    })

    const result = await caller.setChatMode({
      chatId: activeChat.id,
      mode: "full-access",
      scope: "all-chats",
      rememberBehavior: "all-chats",
    })

    expect(result).toMatchObject({
      mode: "full-access",
      scope: "all-chats",
      changeBehavior: "all-chats",
      updatedChats: 2,
      updatedSubChats: 2,
    })
    expect(
      db
        .select()
        .from(projects)
        .all()
        .every((row) => row.defaultPermissionMode === "full-access"),
    ).toBe(true)
    expect(
      db
        .select()
        .from(tasks)
        .all()
        .every((row) => row.defaultPermissionMode === "full-access"),
    ).toBe(true)
    expect(
      db
        .select()
        .from(chats)
        .all()
        .every((row) => row.permissionMode === "full-access"),
    ).toBe(true)
    expect(
      db
        .select()
        .from(subChats)
        .all()
        .every((row) => row.permissionMode === "full-access"),
    ).toBe(true)
    expect(
      db.select().from(agentRuns).where(eq(agentRuns.id, historicalRun.id)).get(),
    ).toMatchObject({ permissionMode: "read-only", status: "running" })
    expect(await caller.getPreferences()).toEqual({
      globalDefault: "full-access",
      changeBehavior: "all-chats",
    })

    const managedChats = await caller.listChatModes()
    expect(managedChats).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: activeChat.id,
          projectName: firstProject.name,
          taskName: task.name,
          permissionMode: "full-access",
          archivedAt: null,
        }),
        expect.objectContaining({
          id: archivedChat.id,
          projectName: secondProject.name,
          permissionMode: "full-access",
        }),
      ]),
    )

    await caller.setChangeBehavior({ behavior: "ask" })
    expect((await caller.getPreferences()).changeBehavior).toBe("ask")
  })

  it("restores permission preferences when scoped synchronization fails", async () => {
    const caller = permissionsRouter.createCaller(ctx)
    expect(await caller.getPreferences()).toEqual({
      globalDefault: "ask-before-edits",
      changeBehavior: "ask",
    })

    await expect(
      caller.setChatMode({
        chatId: "missing-chat",
        mode: "full-access",
        scope: "all-chats",
        rememberBehavior: "all-chats",
      }),
    ).rejects.toThrow("Chat not found")

    expect(await caller.getPreferences()).toEqual({
      globalDefault: "ask-before-edits",
      changeBehavior: "ask",
    })
  })
})

describe("Stage 1 E1 worktree resolution", () => {
  it("treats a symlink alias of the default checkout as the same checkout", async () => {
    const checkout = join(homeDir, "canonical-checkout")
    const alias = join(homeDir, "checkout-alias")
    mkdirSync(checkout)
    execFileSync("git", ["init", "-q", checkout])
    symlinkSync(checkout, alias, process.platform === "win32" ? "junction" : "dir")
    const project = insertProject("alias-project", { path: checkout })
    bindRegisteredFilesystemRoot(checkout)
    const chat = insertChat({
      scope: "project",
      projectId: project.id,
      name: "Aliased default",
      worktreePath: alias,
    })

    expect(listWorktreeOptions(chat.id)).toEqual([
      { path: checkout, label: "Project checkout", kind: "project", isDefault: true },
    ])
    expect(await getResolvedWorktreeStatus(chat.id)).toMatchObject({
      status: "ok",
      path: realpathSync(checkout),
      isDefault: true,
    })
  })

  it("resolves global, project, task primary, and selected worktree options", () => {
    const project = insertProject("worktrees")
    const task = insertTask(project.id, "Primary task", {
      primaryWorktreePath: join(homeDir, "task-primary"),
      primaryBranch: "task/primary-task",
    })
    const globalChat = insertChat({ scope: "global", name: "Global" })
    const projectChat = insertChat({
      scope: "project",
      projectId: project.id,
      name: "Project",
      worktreePath: join(homeDir, "custom-project-worktree"),
    })
    const taskChat = insertChat({
      scope: "task",
      projectId: project.id,
      taskId: task.id,
      name: "Task",
    })

    expect(resolveDefaultWorktree(globalChat)).toBeNull()
    expect(listWorktreeOptions(globalChat.id)).toEqual([])

    expect(resolveDefaultWorktree(projectChat)).toBe(project.path)
    expect(listWorktreeOptions(projectChat.id)).toEqual([
      { path: project.path, label: "Project checkout", kind: "project", isDefault: true },
      {
        path: join(homeDir, "custom-project-worktree"),
        label: "Selected worktree",
        kind: "custom",
        isDefault: false,
      },
    ])

    expect(resolveDefaultWorktree(taskChat)).toBe(task.primaryWorktreePath)
    expect(listWorktreeOptions(taskChat.id)).toEqual([
      { path: project.path, label: "Project checkout", kind: "project", isDefault: false },
      {
        path: task.primaryWorktreePath,
        label: "Task worktree",
        kind: "task",
        isDefault: true,
      },
    ])
  })

  it("uses task ids in primary worktree branch and path slugs to avoid name collisions", async () => {
    const project = insertProject("collision-worktrees")
    const firstTask = insertTask(project.id, "Same task")
    const secondTask = insertTask(project.id, "Same task")
    const caller = tasksRouter.createCaller(ctx)

    const first = await caller.ensurePrimaryWorktree({ id: firstTask.id })
    const second = await caller.ensurePrimaryWorktree({ id: secondTask.id })

    expect(first.primaryBranch).not.toBe(second.primaryBranch)
    expect(first.primaryWorktreePath).not.toBe(second.primaryWorktreePath)
    expect(first.primaryBranch).toContain(firstTask.id.slice(-8))
    expect(second.primaryBranch).toContain(secondTask.id.slice(-8))
    expect(vi.mocked(createWorktree)).toHaveBeenCalledTimes(2)
  })

  it("passes a named and chosen location to Git worktree creation", async () => {
    const project = insertProject("named-worktree")
    mkdirSync(project.path, { recursive: true })
    execFileSync("git", ["init", "--quiet", project.path])
    bindRegisteredFilesystemRoot(project.path)
    const chat = insertChat({
      scope: "project",
      projectId: project.id,
      name: "Named worktree chat",
    })
    const parentDirectory = join(homeDir, "chosen-parent")
    const worktreePath = join(parentDirectory, "feature-name")
    vi.mocked(createWorktreeForChat).mockResolvedValue({
      success: true,
      worktreePath,
      branch: "random-branch",
      baseBranch: "main",
    })

    const result = await chatsRouter.createCaller(ctx).createWorktreeForExistingChat({
      id: chat.id,
      name: "Feature Name",
      parentDirectory,
    })

    expect(createWorktreeForChat).toHaveBeenCalledWith(
      project.path,
      "named-worktree",
      chat.id,
      undefined,
      undefined,
      expect.objectContaining({
        worktreeName: "Feature Name",
        parentDirectory,
      }),
    )
    expect(result.worktreePath).toBe(worktreePath)
  })

  it("repairs every chat sharing a dead checkout and persists the valid fallback", async () => {
    const project = insertProject("repair-checkouts")
    mkdirSync(project.path, { recursive: true })
    execFileSync("git", ["init", "--quiet", project.path])
    bindRegisteredFilesystemRoot(project.path)
    const repairedPath = realpathSync(project.path)
    vi.mocked(getCurrentBranch).mockImplementation(async (candidate) => {
      if (candidate === project.path || candidate.endsWith("/repair-checkouts")) return "main"
      throw new Error("checkout missing")
    })

    const stalePath = join(homeDir, "deleted-worktree")
    const first = insertChat({
      scope: "project",
      projectId: project.id,
      name: "First stale chat",
      worktreePath: stalePath,
    })
    const second = insertChat({
      scope: "project",
      projectId: project.id,
      name: "Second stale chat",
      worktreePath: stalePath,
    })
    const conversation = getDatabase()
      .insert(subChats)
      .values({ chatId: first.id, worktreePath: stalePath })
      .returning()
      .get()
    const validOverride = join(homeDir, "still-valid-worktree")
    const overriddenConversation = getDatabase()
      .insert(subChats)
      .values({ chatId: first.id, worktreePath: validOverride })
      .returning()
      .get()

    const result = await chatsRouter.createCaller(ctx).repairUnavailableCheckout({
      id: first.id,
      unavailablePath: stalePath,
    })

    expect(result).toMatchObject({
      status: "repaired",
      path: repairedPath,
      branch: "main",
    })
    expect(result.status === "repaired" ? result.repairedChatIds.sort() : []).toEqual(
      [first.id, second.id].sort(),
    )
    expect(getDatabase().select().from(chats).where(eq(chats.id, first.id)).get()).toMatchObject({
      worktreePath: repairedPath,
      branch: "main",
    })
    expect(getDatabase().select().from(chats).where(eq(chats.id, second.id)).get()).toMatchObject({
      worktreePath: repairedPath,
      branch: "main",
    })
    expect(
      getDatabase().select().from(subChats).where(eq(subChats.id, conversation.id)).get(),
    ).toMatchObject({ worktreePath: repairedPath })
    expect(
      getDatabase().select().from(subChats).where(eq(subChats.id, overriddenConversation.id)).get(),
    ).toMatchObject({ worktreePath: validOverride })
  })

  it("keeps project placement and falls back to no project files when every checkout is gone", async () => {
    vi.mocked(getCurrentBranch).mockResolvedValue(null)
    const project = insertProject("missing-project")
    const missingWorktree = join(homeDir, "missing-worktree")
    const chat = insertChat({
      scope: "project",
      projectId: project.id,
      name: "Detached fallback",
      worktreePath: missingWorktree,
    })
    const otherChat = insertChat({
      scope: "project",
      projectId: project.id,
      name: "Another detached fallback",
      worktreePath: missingWorktree,
    })

    const result = await chatsRouter.createCaller(ctx).repairUnavailableCheckout({
      id: chat.id,
      unavailablePath: missingWorktree,
    })

    expect(result).toMatchObject({
      status: "repaired",
      path: realpathSync(getDetachedChatCheckoutPath(chat.id)),
      detached: true,
    })
    expect(getDatabase().select().from(chats).where(eq(chats.id, chat.id)).get()).toMatchObject({
      scope: "project",
      projectId: project.id,
      worktreePath: realpathSync(getDetachedChatCheckoutPath(chat.id)),
    })
    expect(
      getDatabase().select().from(chats).where(eq(chats.id, otherChat.id)).get(),
    ).toMatchObject({ worktreePath: missingWorktree })
    expect(result.status === "repaired" ? result.repairedChatIds : []).toEqual([chat.id])
    expect(await getResolvedWorktreeStatus(chat.id)).toMatchObject({
      status: "detached",
      path: realpathSync(getDetachedChatCheckoutPath(chat.id)),
    })
  })

  it("repairs only the selected chat when inherited checkout paths are null", async () => {
    const project = insertProject("repair-null-checkout")
    mkdirSync(project.path, { recursive: true })
    execFileSync("git", ["init", "--quiet", project.path])
    bindRegisteredFilesystemRoot(project.path)
    vi.mocked(getCurrentBranch).mockResolvedValue("main")
    const first = insertChat({ scope: "project", projectId: project.id, name: "First inherited" })
    const second = insertChat({ scope: "project", projectId: project.id, name: "Second inherited" })

    const result = await chatsRouter.createCaller(ctx).repairUnavailableCheckout({
      id: first.id,
      unavailablePath: join(homeDir, "deleted-inherited-checkout"),
    })

    expect(result.status === "repaired" ? result.repairedChatIds : []).toEqual([first.id])
    expect(getDatabase().select().from(chats).where(eq(chats.id, first.id)).get()).toMatchObject({
      worktreePath: realpathSync(project.path),
    })
    expect(getDatabase().select().from(chats).where(eq(chats.id, second.id)).get()).toMatchObject({
      worktreePath: null,
    })
  })

  it("detects a recreated checkout before send and explicitly reconnects it", async () => {
    const project = insertProject("recreated-checkout")
    mkdirSync(project.path, { recursive: true })
    execFileSync("git", ["init", "--quiet", project.path])
    const chat = insertChat({
      scope: "project",
      projectId: project.id,
      name: "Recreated checkout",
      worktreePath: project.path,
    })
    bindRegisteredFilesystemRoot(project.path)
    const previous = join(homeDir, "recreated-checkout-previous")
    renameSync(project.path, previous)
    mkdirSync(project.path)
    execFileSync("git", ["init", "--quiet", project.path])
    vi.mocked(getCurrentBranch).mockResolvedValue("main")

    await expect(getResolvedWorktreeStatus(chat.id)).resolves.toMatchObject({
      status: "replaced",
      error: expect.stringContaining("deleted and recreated or replaced"),
    })
    expect(() => assertRegisteredWorktree(project.path)).toThrow(/filesystem identity changed/)

    await expect(
      chatsRouter.createCaller(ctx).reconnectReplacedCheckout({
        id: chat.id,
        path: project.path,
      }),
    ).resolves.toMatchObject({ status: "reconnected", path: realpathSync(project.path) })
    await expect(getResolvedWorktreeStatus(chat.id)).resolves.toMatchObject({ status: "ok" })
    expect(assertRegisteredWorktree(project.path)).toMatchObject({
      canonicalPath: realpathSync(project.path),
    })
  })
})

describe("Stage 1 E1 search archive and scope filters", () => {
  it("searches scoped projects, tasks, chats, messages, and attachments with archived handling", async () => {
    const db = getDatabase()
    const activeProject = insertProject("needle active project")
    const otherProject = insertProject("needle other project")
    const archivedProject = insertProject("needle archived project", { archivedAt: new Date() })
    const activeTask = insertTask(activeProject.id, "needle active task", {
      description: "needle task description",
    })
    const archivedTask = insertTask(activeProject.id, "needle archived task", {
      archivedAt: new Date(),
    })
    const childOfArchivedProject = insertTask(archivedProject.id, "needle hidden parent task")
    const projectChat = insertChat({
      scope: "project",
      projectId: activeProject.id,
      name: "needle project chat",
    })
    const taskChat = insertChat({
      scope: "task",
      projectId: activeProject.id,
      taskId: activeTask.id,
      name: "needle task chat",
    })
    const otherProjectChat = insertChat({
      scope: "project",
      projectId: otherProject.id,
      name: "needle other project chat",
    })
    const archivedChat = insertChat({
      scope: "project",
      projectId: activeProject.id,
      name: "needle archived chat",
      archivedAt: new Date(),
    })
    const childOfArchivedTaskChat = insertChat({
      scope: "task",
      projectId: activeProject.id,
      taskId: archivedTask.id,
      name: "needle hidden task-parent chat",
    })
    const childOfArchivedProjectChat = insertChat({
      scope: "task",
      projectId: archivedProject.id,
      taskId: childOfArchivedProject.id,
      name: "needle hidden project-parent chat",
    })

    const messageSubChat = db
      .insert(subChats)
      .values({ chatId: taskChat.id, messages: "needle message body" })
      .returning()
      .get()
    db.insert(subChats)
      .values({ chatId: archivedChat.id, messages: "needle archived chat message" })
      .run()
    db.insert(subChats)
      .values({ chatId: childOfArchivedTaskChat.id, messages: "needle archived task message" })
      .run()
    db.insert(subChats)
      .values({
        chatId: childOfArchivedProjectChat.id,
        messages: "needle archived project message",
      })
      .run()
    db.insert(attachments)
      .values({
        chatId: taskChat.id,
        taskId: activeTask.id,
        kind: "text",
        name: "needle active attachment",
        contentText: "needle attachment text",
      })
      .run()
    db.insert(attachments)
      .values({
        chatId: archivedChat.id,
        kind: "text",
        name: "needle archived chat attachment",
      })
      .run()
    db.insert(attachments)
      .values({
        chatId: childOfArchivedTaskChat.id,
        taskId: archivedTask.id,
        kind: "text",
        name: "needle archived task attachment",
      })
      .run()

    const caller = searchRouter.createCaller(ctx)
    for (const scope of ["project", "task", "chat"] as const) {
      for (const scopeId of [undefined, "", "   "]) {
        await expect(caller.query({ query: "needle", scope, scopeId })).rejects.toMatchObject({
          code: "BAD_REQUEST",
        })
      }
    }
    await expect(caller.query({ query: "   " })).rejects.toMatchObject({ code: "BAD_REQUEST" })
    const allActive = await caller.query({ query: "needle" })
    expect(await caller.query({ query: "  needle  " })).toEqual(allActive)
    const allActiveKeys = allActive.map((result) => `${result.type}:${result.title}`).sort()

    expect(allActiveKeys).toEqual([
      "attachment:needle active attachment",
      "chat:needle other project chat",
      "chat:needle project chat",
      "chat:needle task chat",
      "message:needle task chat",
      "project:needle active project",
      "project:needle other project",
      "task:needle active task",
    ])
    expect(allActive).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ title: "needle archived chat" }),
        expect.objectContaining({ title: "needle hidden task-parent chat" }),
        expect.objectContaining({ title: "needle hidden project-parent chat" }),
      ]),
    )
    expect(await caller.query({ query: "attachment text" })).toEqual([])

    const projectScoped = await caller.query({
      query: "needle",
      scope: "project",
      scopeId: activeProject.id,
    })
    expect(projectScoped.map((result) => `${result.type}:${result.title}`).sort()).toEqual([
      "attachment:needle active attachment",
      "chat:needle project chat",
      "chat:needle task chat",
      "message:needle task chat",
      "task:needle active task",
    ])
    expect(projectScoped).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ projectId: otherProject.id })]),
    )

    const taskScoped = await caller.query({
      query: "needle",
      scope: "task",
      scopeId: activeTask.id,
    })
    expect(taskScoped.map((result) => `${result.type}:${result.title}`).sort()).toEqual([
      "attachment:needle active attachment",
      "chat:needle task chat",
      "message:needle task chat",
    ])

    const chatScoped = await caller.query({
      query: "needle",
      scope: "chat",
      scopeId: taskChat.id,
    })
    expect(chatScoped).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: "chat", chatId: taskChat.id }),
        expect.objectContaining({
          type: "message",
          chatId: taskChat.id,
          subChatId: messageSubChat.id,
        }),
        expect.objectContaining({ type: "attachment", chatId: taskChat.id }),
      ]),
    )

    const withArchived = await caller.query({ query: "needle", includeArchived: true })
    expect(withArchived).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: "project", title: "needle archived project" }),
        expect.objectContaining({ type: "task", title: "needle archived task" }),
        expect.objectContaining({ type: "task", title: "needle hidden parent task" }),
        expect.objectContaining({ type: "chat", title: "needle archived chat" }),
        expect.objectContaining({ type: "chat", title: "needle hidden task-parent chat" }),
        expect.objectContaining({ type: "chat", title: "needle hidden project-parent chat" }),
      ]),
    )

    const archivedProjectScope = await caller.query({
      query: "needle",
      scope: "project",
      scopeId: archivedProject.id,
      includeArchived: true,
    })
    expect(archivedProjectScope.map((result) => `${result.type}:${result.title}`).sort()).toEqual([
      "chat:needle hidden project-parent chat",
      "message:needle hidden project-parent chat",
      "task:needle hidden parent task",
    ])
  })

  it("post-filters message JSON candidates to text parts and returns clean snippets", async () => {
    const db = getDatabase()
    const project = insertProject("json-search-project")
    const chat = insertChat({
      scope: "project",
      projectId: project.id,
      name: "JSON search chat",
    })
    const falsePositive = db
      .insert(subChats)
      .values({
        chatId: chat.id,
        messages: JSON.stringify([
          {
            role: "assistant",
            metadata: { model: "jsonneedle-model" },
            parts: [{ type: "text", text: "metadata only" }],
          },
        ]),
      })
      .returning()
      .get()
    const nonArrayPayload = db
      .insert(subChats)
      .values({
        chatId: chat.id,
        messages: JSON.stringify({ metadata: { hidden: "jsonneedle" } }),
      })
      .returning()
      .get()
    const malformedPayload = db
      .insert(subChats)
      .values({ chatId: chat.id, messages: '{"metadata":"jsonneedle"' })
      .returning()
      .get()
    const trueMatch = db
      .insert(subChats)
      .values({
        chatId: chat.id,
        messages: JSON.stringify([
          {
            id: "message-jsonneedle",
            role: "assistant",
            metadata: { model: "other-model" },
            parts: [{ type: "text", text: "actual jsonneedle message body" }],
          },
        ]),
      })
      .returning()
      .get()
    const legacyReasoningMatch = db
      .insert(subChats)
      .values({
        chatId: chat.id,
        messages: JSON.stringify([
          {
            id: "message-legacy-reasoning",
            role: "assistant",
            parts: [
              { type: "tool-ReasoningOutput", input: { text: "legacy jsonneedle reasoning" } },
              { type: "tool-Bash", input: { command: "hidden jsonneedle command" } },
            ],
          },
        ]),
      })
      .returning()
      .get()
    const structuredQuestionMatch = db
      .insert(subChats)
      .values({
        chatId: chat.id,
        messages: JSON.stringify([
          {
            id: "message-structured-question",
            role: "assistant",
            metadata: { privateValue: "private-jsonneedle" },
            parts: [
              {
                type: "tool-AskUserQuestion",
                input: {
                  questions: [
                    { question: "Which jsonneedle branch?", secret: "private-jsonneedle" },
                  ],
                  privatePrompt: "private-jsonneedle",
                },
                result: { answers: { branch: "codex/jsonneedle" } },
              },
            ],
          },
        ]),
      })
      .returning()
      .get()

    const results = await searchRouter.createCaller(ctx).query({ query: "jsonneedle" })

    expect(results).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "message",
          chatId: chat.id,
          subChatId: trueMatch.id,
          messageId: "message-jsonneedle",
          snippet: "actual jsonneedle message body",
        }),
        expect.objectContaining({
          type: "message",
          chatId: chat.id,
          subChatId: legacyReasoningMatch.id,
          messageId: "message-legacy-reasoning",
          snippet: "legacy jsonneedle reasoning",
        }),
        expect.objectContaining({
          type: "message",
          chatId: chat.id,
          subChatId: structuredQuestionMatch.id,
          messageId: "message-structured-question",
          snippet: expect.stringContaining("Which jsonneedle branch?"),
        }),
      ]),
    )
    expect(results).toHaveLength(3)
    expect(results).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ subChatId: falsePositive.id }),
        expect.objectContaining({ subChatId: nonArrayPayload.id }),
        expect.objectContaining({ subChatId: malformedPayload.id }),
        expect.objectContaining({
          type: "message",
          chatId: chat.id,
          subChatId: legacyReasoningMatch.id,
          snippet: expect.stringContaining("hidden jsonneedle command"),
        }),
      ]),
    )
    expect(await searchRouter.createCaller(ctx).query({ query: "private-jsonneedle" })).toEqual([])
  })
})

describe("Stage 1 E1 checkpoint capture", () => {
  it("removes only marked abandoned private preparation files", async () => {
    const profile = join(homeDir, "warm-cleanup")
    mkdirSync(profile)
    function directory(suffix: string, marked: boolean, unrelated = false) {
      const name = "checkpoint-warm-2147483647-" + suffix,
        dir = join(profile, name)
      mkdirSync(dir)
      if (marked)
        writeFileSync(
          join(dir, ".flapstack-checkpoint-preparation"),
          "flapstack-checkpoint-preparation-v1\n" + name,
        )
      writeFileSync(join(dir, "a".repeat(64)), "private original")
      if (unrelated) writeFileSync(join(dir, "personal.txt"), "keep")
      return dir
    }
    const stale = directory("ABC123", true),
      unnamed = directory("DEF456", false),
      other = directory("GHI789", true, true)
    await sweepAbandonedCheckpointPreparations(profile)
    expect(existsSync(stale)).toBe(false)
    expect(existsSync(unnamed)).toBe(true)
    expect(readFileSync(join(other, "personal.txt"), "utf8")).toBe("keep")
  })
  it("revalidates prepared private copies against the selected writable checkout and current staged tree", async () => {
    const caller = runsRouter.createCaller(ctx),
      db = getDatabase()
    function workspace(name: string, mode = "full-access") {
      const root = join(homeDir, name)
      mkdirSync(root)
      execFileSync("git", ["init"], { cwd: root })
      const project = insertProject(name, { path: root, defaultPermissionMode: mode })
      bindRegisteredFilesystemRoot(root)
      const chat = insertChat({
        scope: "project",
        projectId: project.id,
        permissionMode: mode,
        worktreePath: root,
      })
      const run = db
        .insert(agentRuns)
        .values({ chatId: chat.id, harness: "codex", permissionMode: mode, worktreePath: root })
        .returning()
        .get()
      for (const name of ["kept.txt", "changed.txt", "staged.txt"])
        writeFileSync(join(root, name), "old\r\n")
      writeFileSync(join(root, "uncached.txt"), "fall back\r\n")
      return { root, project, run }
    }
    const opened = workspace("opened"),
      other = workspace("other"),
      restricted = workspace("restricted", "read-only")
    const dirs = () =>
      readdirSync(userDataDir).filter((name) => name.startsWith("checkpoint-warm-"))
    const lease = () => crypto.randomUUID()
    const select = (
      entry: ReturnType<typeof workspace>,
      key: string,
      perm: "full-access" | "read-only" = "full-access",
    ) =>
      caller.prepareSelectedCheckout({
        scope: "project",
        lease: key,
        id: entry.project.id,
        path: entry.root,
        permissionMode: perm,
      })
    const waitForPrepared = () =>
      vi.waitFor(
        () =>
          expect(
            dirs().some(
              (dir) =>
                readdirSync(join(userDataDir, dir)).filter((name) => /^[a-f0-9]{64}$/.test(name))
                  .length === 4,
            ),
          ).toBe(true),
        { timeout: 6000, interval: 50 },
      )
    await select(restricted, lease())
    await select(opened, lease(), "read-only")
    await new Promise((resolve) => setTimeout(resolve, 220))
    expect(dirs()).toEqual([])
    expect(
      JSON.parse(
        (await captureCheckpoint(restricted.run.id, restricted.root, "before")).gitStatusJson!,
      ).skipped,
    ).toBe(true)
    const abandoned = lease()
    await select(other, abandoned)
    await waitForPrepared()
    const abandonedDir = dirs()[0]!
    await caller.prepareSelectedCheckout({ scope: "release", lease: abandoned })
    await vi.waitFor(() => expect(existsSync(join(userDataDir, abandonedDir))).toBe(false), {
      timeout: 6000,
    })
    const immediateLease = lease()
    await select(other, immediateLease)
    const immediate = JSON.parse(
      (await captureCheckpoint(other.run.id, other.root, "before")).gitStatusJson!,
    )
    expect(immediate.fileCapture).toMatchObject({ copied: 4, preparedFiles: 0 })
    const chosen = lease()
    await select(opened, chosen)
    await waitForPrepared()
    const cachePath = join(userDataDir, dirs()[0]!)
    const unavailable = readdirSync(cachePath).find(
      (name) =>
        /^[0-9a-f]{64}$/.test(name) &&
        readFileSync(join(cachePath, name), "utf8") === "fall back\r\n",
    )!
    rmSync(join(cachePath, unavailable))
    await caller.prepareSelectedCheckout({ scope: "release", lease: immediateLease })
    writeFileSync(join(opened.root, "changed.txt"), "new\r\n")
    execFileSync("git", ["add", "staged.txt"], { cwd: opened.root })
    writeFileSync(join(opened.root, "staged.txt"), "unstaged\n")
    const before = JSON.parse(
      (await captureCheckpoint(opened.run.id, opened.root, "before")).gitStatusJson!,
    )
    expect(before.fileCapture).toMatchObject({ preparedFiles: 1, preparedBytes: 5, copied: 3 })
    const stored = (name: string) =>
      readFileSync(join(userDataDir, "checkpoint-files", before.originals[name]), "utf8")
    expect(stored("kept.txt")).toBe("old\r\n")
    expect(stored("uncached.txt")).toBe("fall back\r\n")
    expect(stored("changed.txt")).toBe("new\r\n")
    expect(stored("staged.txt")).toBe("unstaged\n")
    expect(before.indexTree).toBe(
      execFileSync("git", ["write-tree"], { cwd: opened.root, encoding: "utf8" }).trim(),
    )
    writeFileSync(join(opened.root, "kept.txt"), "later edit\n")
    expect(stored("kept.txt")).toBe("old\r\n")
    await vi.waitFor(() => expect(dirs()).toEqual([]), { timeout: 5000 })
  })

  it("defers cleanup during capture in another connection or when a portability backup may own files", async () => {
    const db = getDatabase()
    leaseCheckpointFiles(db)()
    const store = join(userDataDir, "checkpoint-files")
    mkdirSync(store)
    const key = "a".repeat(64)
    writeFileSync(join(store, key), "not yet published")
    writeFileSync(join(store, "unrecognized"), "leave alone")
    const writer = new Database(join(userDataDir, "agents.db"))
    try {
      const release = leaseCheckpointFiles(drizzle(writer, { schema: dbSchema }))
      try {
        expect(await reclaimCheckpointFiles(db)).toBe(0)
      } finally {
        release()
      }
      expect(readFileSync(join(store, key), "utf8")).toBe("not yet published")
    } finally {
      writer.close()
    }
    const backup = join(userDataDir, "portability", "operations")
    mkdirSync(backup, { recursive: true })
    expect(await reclaimCheckpointFiles(db)).toBe(0)
    rmSync(backup, { recursive: true })
    expect(await reclaimCheckpointFiles(db)).toBe(1)
    expect(readFileSync(join(store, "unrecognized"), "utf8")).toBe("leave alone")
  })

  it("preserves pre-upgrade originals and offline portable history while reclaiming later orphans", async () => {
    const db = getDatabase(),
      store = join(userDataDir, "checkpoint-files")
    mkdirSync(store)
    const legacy = "1".repeat(64),
      exported = "2".repeat(64),
      later = "3".repeat(64)
    writeFileSync(join(store, legacy), "pre-upgrade")
    leaseCheckpointFiles(db)()
    writeFileSync(join(store, exported), "exported")
    await createPortableDatabase({
      sourcePath: join(userDataDir, "agents.db"),
      destinationPath: join(homeDir, "offline", "portable.sqlite3"),
      scopes: portableScopeRegistry.resolveSelection([{ id: "history" }]),
    })
    writeFileSync(join(store, later), "new orphan")
    expect(await reclaimCheckpointFiles(db)).toBe(1)
    expect(readdirSync(store).sort()).toEqual([legacy, exported])
  })

  it("bounds each sweep and holds orphaned files while an older run or sibling database may own them", async () => {
    const db = getDatabase(),
      store = join(userDataDir, "checkpoint-files")
    leaseCheckpointFiles(db)()
    mkdirSync(store)
    for (let i = 0; i < 130; i++)
      writeFileSync(join(store, i.toString(16).padStart(64, "0")), "unused")
    const chat = insertChat({ name: "Running" })
    const run = db
      .insert(agentRuns)
      .values({ chatId: chat.id, harness: "codex", permissionMode: "full-access" })
      .returning()
      .get()
    expect(await reclaimCheckpointFiles(db)).toBe(0)
    db.update(agentRuns)
      .set({ completedAt: new Date(), status: "success" })
      .where(eq(agentRuns.id, run.id))
      .run()
    const path = join(userDataDir, "backup.snapshot")
    const backup = new Database(path)
    backup.exec("CREATE TABLE previous_checkpoint (key TEXT)")
    backup.close()
    expect(await reclaimCheckpointFiles(db)).toBe(0)
    rmSync(path)
    expect(await reclaimCheckpointFiles(db)).toBe(128)
    expect(await reclaimCheckpointFiles(db)).toBe(2)
  })

  it("retains a key in an older checkpoint shape and skips unreadable checkpoint histories", async () => {
    const db = getDatabase()
    leaseCheckpointFiles(db)()
    const chat = insertChat({ name: "Old snapshot" })
    const run = db
      .insert(agentRuns)
      .values({
        chatId: chat.id,
        harness: "codex",
        permissionMode: "full-access",
        status: "success",
        completedAt: new Date(),
      })
      .returning()
      .get()
    const key = "b".repeat(64),
      orphan = "c".repeat(64),
      store = join(userDataDir, "checkpoint-files")
    mkdirSync(store)
    writeFileSync(join(store, key), "restorable")
    writeFileSync(join(store, orphan), "orphan")
    const snapshot = db
      .insert(checkpoints)
      .values({ runId: run.id, kind: "before", gitStatusJson: "incomplete snapshot" })
      .returning()
      .get()
    expect(await reclaimCheckpointFiles(db)).toBe(0)
    db.update(checkpoints)
      .set({ gitStatusJson: JSON.stringify({ originals: { untouched: key } }) })
      .where(eq(checkpoints.id, snapshot.id))
      .run()
    expect(await reclaimCheckpointFiles(db)).toBe(1)
    expect(readFileSync(join(store, key), "utf8")).toBe("restorable")
  })

  it("reclaims only original versions unreferenced after permanent chat deletion", async () => {
    const db = getDatabase()
    const work = join(homeDir, "retention-repo")
    mkdirSync(work)
    execFileSync("git", ["init", "-q"], { cwd: work })
    const project = insertProject("Retention", { path: work })
    const kept = insertChat({ projectId: project.id, name: "Kept" })
    const removed = insertChat({ projectId: project.id, name: "Removed" })
    const run = (chatId: string) =>
      db
        .insert(agentRuns)
        .values({ chatId, harness: "codex", permissionMode: "full-access", worktreePath: work })
        .returning()
        .get()
    const a = run(kept.id),
      b = run(removed.id)
    const original = join(work, "binary")
    const files = join(userDataDir, "checkpoint-files")
    const stored = () =>
      readdirSync(files)
        .map((name) => statSync(join(files, name)).size)
        .sort((a, b) => a - b)
    writeFileSync(original, Buffer.alloc(8192, 1))
    const retained = await captureCheckpoint(a.id, work, "before")
    await captureCheckpoint(a.id, work, "after")
    await captureCheckpoint(b.id, work, "before")
    expect(stored()).toEqual([8192])
    writeFileSync(original, Buffer.alloc(10240, 2))
    await captureCheckpoint(b.id, work, "after")
    expect(stored()).toEqual([8192, 10240])
    const rewritten = run(removed.id)
    writeFileSync(original, Buffer.alloc(10240, 2))
    await captureCheckpoint(rewritten.id, work, "before")
    expect(stored()).toEqual([8192, 10240, 10240])
    db.update(agentRuns).set({ completedAt: new Date(), status: "success" }).run()
    await chatsRouter.createCaller(ctx).delete({ id: removed.id })
    expect(db.select().from(checkpoints).where(eq(checkpoints.runId, b.id)).all()).toHaveLength(0)
    expect(stored()).toEqual([8192])
    await restoreCheckpoint(retained.id)
    expect(readFileSync(original)).toEqual(Buffer.alloc(8192, 1))
  })

  it("retains clean HEAD directly and keeps excluded files and repos outside capture and undo", async () => {
    const db = getDatabase()
    const root = join(homeDir, "fast-head-repo")
    const nested = join(root, "nested [fixture]")
    const excludedFile = "notes/Local [Write].txt"
    mkdirSync(nested, { recursive: true })
    const fixture = createIsolatedTestGitEnvironment()
    function git(cwd: string, ...args: string[]) {
      return execFileSync("git", args, { cwd, env: fixture.env, encoding: "utf8" }).trim()
    }
    try {
      git(root, "init", "-q")
      git(root, "config", "core.autocrlf", "false")
      git(root, "config", "core.ignorecase", "false")
      writeFileSync(join(root, "tracked.txt"), "base\n")
      git(root, "add", ".")
      git(root, "commit", "-qm", "Base")
      git(nested, "init", "-q")
      writeFileSync(join(nested, "local.txt"), "nested change\n")
      mkdirSync(join(root, "notes"))
      writeFileSync(join(root, excludedFile), "excluded file\n")
      const exclusions = [
        process.platform === "win32" ? excludedFile.toLowerCase() : excludedFile,
        "nested [fixture]",
      ]
      const { id: projectId } = insertProject("Clean HEAD", { path: root })
      const chat = insertChat({ projectId, name: "Fast capture" })
      const run = db
        .insert(agentRuns)
        .values({
          chatId: chat.id,
          harness: "codex",
          permissionMode: "full-access",
          worktreePath: root,
        })
        .returning()
        .get()
      const tree = git(root, "rev-parse", "HEAD^{tree}")
      const indexPath = git(root, "rev-parse", "--path-format=absolute", "--git-path", "index")
      const originalIndex = readFileSync(indexPath)
      expect(await resolveCleanHead(root)).toBeNull()
      expect(await resolveCleanHead(root, exclusions)).toMatchObject({ tree })
      const before = await captureCheckpoint(run.id, root, "before", db, indexPath, exclusions)
      expect(JSON.parse(before.gitStatusJson!)).toEqual({
        available: true,
        files: {},
        treeCommit: tree,
        indexTree: tree,
        crlfPaths: [],
        excludePaths: exclusions,
      })
      expect(readFileSync(indexPath)).toEqual(originalIndex)

      writeFileSync(join(root, "tracked.txt"), "changed\n")
      writeFileSync(join(nested, "local.txt"), "later nested change\n")
      writeFileSync(join(root, excludedFile), "later excluded file\n")
      await captureCheckpoint(run.id, root, "after", db, indexPath, exclusions)
      const manifest = await captureRunManifest(run.id, db)
      expect(manifest.map((entry) => entry.filePath)).toEqual(["tracked.txt"])
      const otherFiles = ["notes/local w.txt", "local [write].txt"]
      for (const file of otherFiles) writeFileSync(join(root, file), "undo this file\n")
      await expect(restoreCheckpoint(before.id)).resolves.toBe(true)
      expect(readFileSync(join(root, "tracked.txt"), "utf8")).toBe("base\n")
      expect(readFileSync(join(nested, "local.txt"), "utf8")).toBe("later nested change\n")
      expect(readFileSync(join(root, excludedFile), "utf8")).toBe("later excluded file\n")
      for (const file of otherFiles) expect(existsSync(join(root, file))).toBe(false)

      git(root, "update-index", "--assume-unchanged", "tracked.txt")
      writeFileSync(join(root, "tracked.txt"), "hidden\n")
      expect(await resolveCleanHead(root, exclusions)).toBeNull()
      await expect(
        captureCheckpoint(run.id, root, "before", db, indexPath, ["tracked.txt"]),
      ).rejects.toThrow("outside tracked paths")
    } finally {
      fixture.cleanup()
    }
  })

  it("restores the exact pre-run worktree and index", async () => {
    const db = getDatabase()
    const worktreePath = join(homeDir, "editable-repo")
    mkdirSync(worktreePath, { recursive: true })
    execFileSync("git", ["init"], { cwd: worktreePath })
    execFileSync("git", ["config", "core.autocrlf", "false"], { cwd: worktreePath })
    writeFileSync(join(worktreePath, "tracked.txt"), "base\n")
    execFileSync("git", ["add", "tracked.txt"], { cwd: worktreePath })
    const isolatedGit = createIsolatedTestGitEnvironment()
    try {
      execFileSync("git", ["commit", "-m", "base"], {
        cwd: worktreePath,
        env: isolatedGit.env,
      })
    } finally {
      isolatedGit.cleanup()
    }

    writeFileSync(join(worktreePath, "tracked.txt"), "staged\n")
    execFileSync("git", ["add", "tracked.txt"], { cwd: worktreePath })
    writeFileSync(join(worktreePath, "tracked.txt"), "unstaged\n")
    writeFileSync(join(worktreePath, "preexisting-untracked.txt"), "keep\n")

    const project = insertProject("editable-project", { path: worktreePath })
    const chat = insertChat({
      scope: "project",
      projectId: project.id,
      name: "Editable chat",
      worktreePath,
    })
    const run = db
      .insert(agentRuns)
      .values({
        chatId: chat.id,
        harness: "codex",
        permissionMode: "ask-before-edits",
        worktreePath,
      })
      .returning()
      .get()
    const checkpoint = await captureCheckpoint(run.id, worktreePath, "before")

    writeFileSync(join(worktreePath, "tracked.txt"), "agent edit\n")
    writeFileSync(join(worktreePath, "agent-created.txt"), "remove\n")
    execFileSync("git", ["add", "-A"], { cwd: worktreePath })

    await restoreCheckpoint(checkpoint.id)

    expect(readFileSync(join(worktreePath, "tracked.txt"), "utf8")).toBe("unstaged\n")
    expect(readFileSync(join(worktreePath, "preexisting-untracked.txt"), "utf8")).toBe("keep\n")
    expect(existsSync(join(worktreePath, "agent-created.txt"))).toBe(false)
    expect(
      execFileSync("git", ["show", ":tracked.txt"], { cwd: worktreePath, encoding: "utf8" }),
    ).toBe("staged\n")

    const brokenCheckpoint = await captureCheckpoint(run.id, worktreePath, "after")
    execFileSync(
      "git",
      ["update-ref", "-d", `refs/flapstack/checkpoint-indexes/${brokenCheckpoint.id}`],
      { cwd: worktreePath },
    )
    writeFileSync(join(worktreePath, "tracked.txt"), "live state\n")
    execFileSync("git", ["add", "tracked.txt"], { cwd: worktreePath })
    writeFileSync(join(worktreePath, "live-untracked.txt"), "live\n")
    const statusBeforeFailedRestore = execFileSync("git", ["status", "--porcelain=v1"], {
      cwd: worktreePath,
      encoding: "utf8",
    })

    await expect(restoreCheckpoint(brokenCheckpoint.id)).rejects.toThrow()
    expect(
      execFileSync("git", ["status", "--porcelain=v1"], {
        cwd: worktreePath,
        encoding: "utf8",
      }),
    ).toBe(statusBeforeFailedRestore)
    expect(readFileSync(join(worktreePath, "tracked.txt"), "utf8")).toBe("live state\n")
    expect(readFileSync(join(worktreePath, "live-untracked.txt"), "utf8")).toBe("live\n")
  })

  it("does not reconstruct an interrupted postimage from the checkout on restart", async () => {
    const db = getDatabase()
    const chat = insertChat({ scope: "global", name: "Interrupted final image" })
    const run = db
      .insert(agentRuns)
      .values({ chatId: chat.id, harness: "codex", permissionMode: "full-access" })
      .returning()
      .get()
    db.update(agentRuns)
      .set({ status: "success", completedAt: new Date() })
      .where(eq(agentRuns.id, run.id))
      .run()
    db.run(
      sql`INSERT INTO agent_run_timing_marks(run_id,phase,at_ms) VALUES(${run.id},'undo-requested',1)`,
    )
    await expect(undoRunChangeSet(run.id)).rejects.toThrow("final state could not be verified")
    expect(db.select().from(checkpoints).where(eq(checkpoints.runId, run.id)).all()).toEqual([])
  })

  it("reviews and undoes physical CRLF, mixed endings and staged files without losing later edits", async () => {
    const root = join(homeDir, "newline-repo")
    mkdirSync(root)
    const git = (...args: string[]) => execFileSync("git", args, { cwd: root })
    const write = (name: string, bytes: string) => writeFileSync(join(root, name), bytes)
    const read = (name: string) => readFileSync(join(root, name), "utf8")
    git("init")
    git("config", "core.autocrlf", "true")
    write(".gitattributes", "*.txt text\nencoded.dat working-tree-encoding=UTF-16LE text\n")
    const encoded = Buffer.from("encoded\r\n", "utf16le")
    writeFileSync(join(root, "encoded.dat"), encoded)
    write("clean.txt", "base\r\nkeep\r\n")
    write("eol.txt", "line\r\n")
    write("untouched.txt", "leave\r\n")
    write("mixed.txt", "left\r\nmiddle\nend\r\n")
    write("staged.txt", "index\r\n")
    git("add", "-A")
    git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-m", "initial")
    write("staged.txt", "staged\r\n")
    git("add", "staged.txt")
    write("staged.txt", "unstaged\nsecond\r\n")
    const db = getDatabase(),
      project = insertProject("newline-project", { path: root })
    const chat = insertChat({
      scope: "project",
      projectId: project.id,
      name: "Newlines",
      worktreePath: root,
    })
    const run = db
      .insert(agentRuns)
      .values({
        chatId: chat.id,
        harness: "codex",
        permissionMode: "full-access",
        worktreePath: root,
      })
      .returning()
      .get()
    await captureCheckpoint(run.id, root, "before")
    const json = '{\r\n  "value": "from response"\r\n}\r\n'
    write("new.json", json)
    write("clean.txt", "changed\r\nkeep\r\n")
    write("mixed.txt", "changed\r\nmiddle\nend\r\n")
    writeFileSync(join(root, "encoded.dat"), Buffer.from("edited\r\n", "utf16le"))
    write("eol.txt", "line\n")
    write("staged.txt", "response\r\n")
    write("untouched.txt", "leave\r\n")
    await captureCheckpoint(run.id, root, "after")
    const files = await captureRunManifest(run.id)
    expect(files.map((f) => f.filePath).sort()).toEqual([
      "clean.txt",
      "encoded.dat",
      "eol.txt",
      "mixed.txt",
      "new.json",
      "staged.txt",
    ])
    const review = await getRunChangeReview(run.id)
    expect(review.diff).toContain("from response")
    write("new.json", json.replaceAll("\r\n", "\n"))
    expect(await undoRunChangeSet(run.id)).toMatchObject({
      success: false,
      conflicts: [{ filePath: "new.json" }],
    })
    expect(read("clean.txt")).toBe("changed\r\nkeep\r\n")
    write("new.json", json)
    const undone = await undoRunChangeSet(run.id)
    expect(undone.success).toBe(true)
    if (!undone.success || !("recoveryCommit" in undone))
      throw Error("Expected a new recovery commit")
    expect(git("show", undone.recoveryCommit + ":new.json").toString()).toBe(json)
    expect(existsSync(join(root, "new.json"))).toBe(false)
    expect(read("clean.txt")).toBe("base\r\nkeep\r\n")
    expect(read("mixed.txt")).toBe("left\r\nmiddle\nend\r\n")
    expect(read("eol.txt")).toBe("line\r\n")
    expect(readFileSync(join(root, "encoded.dat"))).toEqual(encoded)
    expect(read("staged.txt")).toBe("unstaged\nsecond\r\n")
    expect(git("show", ":staged.txt").toString()).toBe("staged\n")
    expect((await getRunChangeReview(run.id)).diff).toBe(review.diff)
  })

  it("stores unavailable non-git checkpoints and creates an explicit no-change manifest", async () => {
    const db = getDatabase()
    const worktreePath = join(homeDir, "not-a-git-repo")
    mkdirSync(worktreePath, { recursive: true })
    const project = insertProject("checkpoint-project")
    const chat = insertChat({ scope: "project", projectId: project.id, name: "Checkpoint chat" })
    const run = db
      .insert(agentRuns)
      .values({
        chatId: chat.id,
        harness: "codex",
        permissionMode: "ask-before-edits",
        worktreePath,
      })
      .returning()
      .get()

    const before = await captureCheckpoint(run.id, worktreePath, "before")
    const after = await captureCheckpoint(run.id, worktreePath, "after")
    const manifest = await captureRunManifest(run.id)

    expect(before).toMatchObject({ runId: run.id, kind: "before", worktreePath, gitCommit: null })
    expect(after).toMatchObject({ runId: run.id, kind: "after", worktreePath, gitCommit: null })
    expect(JSON.parse(before.gitStatusJson ?? "{}")).toMatchObject({
      available: false,
      error: "Worktree is not a git repository",
      files: {},
    })
    expect(manifest).toEqual([
      expect.objectContaining({
        runId: run.id,
        filePath: "",
        changeType: "none",
        additions: 0,
        deletions: 0,
        beforeHash: null,
        afterHash: null,
      }),
    ])
    expect(db.select().from(checkpoints).where(eq(checkpoints.runId, run.id)).all()).toHaveLength(2)
    expect(
      db.select().from(fileChangeManifests).where(eq(fileChangeManifests.runId, run.id)).all(),
    ).toHaveLength(1)
  })
})
