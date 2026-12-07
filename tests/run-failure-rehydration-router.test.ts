import Database from "better-sqlite3"
import { drizzle } from "drizzle-orm/better-sqlite3"
import { migrate } from "drizzle-orm/better-sqlite3/migrator"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { afterEach, expect, it, vi } from "vitest"
import { closeDatabase } from "../src/main/lib/db"
import * as schema from "../src/main/lib/db/schema"
import { testRuntimeSnapshotSqlValues } from "./agent-runtime-test-db"
import { runsRouter } from "../src/main/lib/trpc/routers/runs"
import { createAgentActivityStore } from "../src/main/lib/agent-runtime/activity-store"
import {
  getComposerRunIssue,
  presentRunError,
} from "../src/renderer/features/agents/main/run-error-presentation"
import { RunErrorNotice } from "../src/renderer/features/agents/main/run-error-notice"
import { Children, isValidElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"

vi.mock("electron", () => ({
  app: { getPath: () => "/tmp/flapstack-run-recovery-test", isPackaged: false },
}))

let directory = ""
let sqlite: Database.Database | undefined
const previousPath = process.env.FLAPSTACK_DB_PATH
afterEach(() => {
  closeDatabase()
  sqlite?.close()
  if (previousPath === undefined) delete process.env.FLAPSTACK_DB_PATH
  else process.env.FLAPSTACK_DB_PATH = previousPath
  if (directory) rmSync(directory, { recursive: true, force: true })
})

it("reads the latest intent across statuses without crossing chat boundaries or losing timestamp ties", async () => {
  directory = mkdtempSync(join(tmpdir(), "flapstack-run-recovery-"))
  const filename = join(directory, "agents.db")
  sqlite = new Database(filename)
  migrate(drizzle(sqlite, { schema }), { migrationsFolder: resolve(process.cwd(), "drizzle") })
  sqlite.prepare("INSERT INTO projects (id,name,path) VALUES ('p','Fixture',?)").run(directory)
  for (const chat of ["a", "b"]) {
    sqlite.prepare("INSERT INTO chats (id,project_id) VALUES (?, 'p')").run(chat)
    sqlite.prepare("INSERT INTO sub_chats (id,chat_id) VALUES (?,?)").run(`${chat}-sub`, chat)
  }
  process.env.FLAPSTACK_DB_PATH = filename
  const caller = runsRouter.createCaller({ getWindow: () => null })
  const add = sqlite.prepare(
    "INSERT INTO agent_runs (id,chat_id,sub_chat_id,harness,permission_mode,status,prompt_message_id,started_at,runtime_snapshot_version,runtime_preference,runtime_preference_source,resolved_runtime,runtime_adapter_version,runtime_protocol_version,runtime_capability_snapshot,runtime_control_snapshot) VALUES (?,?,?,'codex','read-only',?,?,?,?,?,?,?,?,?,?,?)",
  )
  add.run("failed", "a", "a-sub", "failure", "intent", 100, ...testRuntimeSnapshotSqlValues())
  add.run(
    "sibling",
    "b",
    "b-sub",
    "failure",
    "other-intent",
    200,
    ...testRuntimeSnapshotSqlValues(),
  )
  expect(await caller.latestForSubChat({ chatId: "a", subChatId: "a-sub" })).toEqual({
    id: "failed",
    limitKind: null,
    subChatId: "a-sub",
    status: "failure",
    promptMessageId: "intent",
    failureKind: "failed",
  })
  expect(await caller.latestForSubChat({ chatId: "b", subChatId: "a-sub" })).toBeUndefined()
  for (const status of ["pending", "running", "success", "cancelled", "failure"]) {
    add.run(status, "a", "a-sub", status, "intent", 100, ...testRuntimeSnapshotSqlValues())
    expect(await caller.latestForSubChat({ chatId: "a", subChatId: "a-sub" })).toMatchObject({
      id: status,
      status,
    })
  }
  add.run(
    "later-time",
    "a",
    "a-sub",
    "success",
    "new-intent",
    101,
    ...testRuntimeSnapshotSqlValues(),
  )
  add.run(
    "late-import-old",
    "a",
    "a-sub",
    "failure",
    "old-intent",
    99,
    ...testRuntimeSnapshotSqlValues(),
  )
  expect(await caller.latestForSubChat({ chatId: "a", subChatId: "a-sub" })).toMatchObject({
    id: "later-time",
    status: "success",
    promptMessageId: "new-intent",
  })
})

it("keeps a lost acknowledgment on its accepted prompt across relaunch and only offers Retry for a confirmed failure", async () => {
  directory = mkdtempSync(join(tmpdir(), "flapstack-run-recovery-"))
  const filename = join(directory, "agents.db")
  sqlite = new Database(filename)
  migrate(drizzle(sqlite, { schema }), { migrationsFolder: resolve(process.cwd(), "drizzle") })
  process.env.FLAPSTACK_DB_PATH = filename
  const target = { chatId: "fixture-chat", subChatId: "fixture-sub-chat" }
  const runId = "fixture-direct-run"
  const promptMessageId = "fixture-accepted-prompt"
  const messages = [
    {
      id: promptMessageId,
      role: "user",
      parts: [{ type: "text", text: "Keep this accepted turn." }],
    },
  ]
  sqlite.prepare("INSERT INTO projects (id,name,path) VALUES ('p','Fixture',?)").run(directory)
  sqlite.prepare("INSERT INTO chats (id,project_id) VALUES (?, 'p')").run(target.chatId)
  sqlite
    .prepare("INSERT INTO sub_chats (id,chat_id,messages) VALUES (?,?,?)")
    .run(target.subChatId, target.chatId, JSON.stringify(messages))
  sqlite
    .prepare(
      `INSERT INTO agent_runs (id,chat_id,sub_chat_id,harness,permission_mode,status,prompt_message_id,started_at,runtime_snapshot_version,runtime_preference,runtime_preference_source,resolved_runtime,runtime_adapter_version,runtime_protocol_version,runtime_capability_snapshot,runtime_control_snapshot)
     VALUES (?,?,?,'codex','read-only','failure',?,100,?,?,?,?,?,?,?,?)`,
    )
    .run(
      runId,
      target.chatId,
      target.subChatId,
      promptMessageId,
      ...testRuntimeSnapshotSqlValues("codex", "codex"),
    )
  const activity = createAgentActivityStore(sqlite)
  const nativeIdentity = {
    providerThreadId: "fixture-native-thread",
    providerTurnId: "fixture-native-turn",
  }
  const lifecycle = {
    kind: "lifecycle",
    displayClass: "status",
    privacyClass: "public",
  } as const
  activity.append(runId, {
    ...lifecycle,
    ...nativeIdentity,
    provider: "runtime",
    phase: "started",
    dedupKey: "runtime:turn-started",
    payload: { state: "turn-started", detail: null },
  })
  const host = () => runsRouter.createCaller({ getWindow: () => null }).latestForSubChat(target)
  activity.append(runId, {
    ...lifecycle,
    provider: "runtime",
    phase: "failed",
    dedupKey: "runtime:lifecycle:failed",
    payload: { state: "failed", detail: "Provider interruption was not acknowledged" },
  })
  expect(await host()).toMatchObject({ failureKind: "uncertain" })
  activity.append(runId, {
    ...lifecycle,
    provider: "runtime",
    phase: "failed",
    dedupKey: "runtime:lifecycle:uncertain",
    payload: { state: "uncertain", detail: "Acknowledgment lost" },
  })

  const newRunIds: string[] = []
  type LatestRun = Awaited<
    ReturnType<ReturnType<typeof runsRouter.createCaller>["latestForSubChat"]>
  >
  const renderComposer = (run: LatestRun, unacknowledgedRunId?: string) => {
    const issue = getComposerRunIssue({
      run,
      subChatId: target.subChatId,
      messages,
      status: unacknowledgedRunId ? "error" : "ready",
      retryingRunId: null,
      unacknowledgedRunId,
    })
    expect(issue).not.toBeNull()
    const notice = RunErrorNotice({
      issue: issue!,
      presentation: presentRunError(undefined, "win32", null, issue),
      checking: false,
      onCheckStatus: vi.fn(),
      onRetry: () => newRunIds.push("fresh-fixture-run"),
    })
    const retry = Children.toArray(notice.props.children).find(
      (child) =>
        isValidElement<{ "aria-label"?: string }>(child) &&
        child.props["aria-label"] === "Retry failed message",
    )
    if (isValidElement<{ onClick: () => void }>(retry)) retry.props.onClick()
    return renderToStaticMarkup(notice)
  }

  expect(renderComposer(undefined, runId)).toContain("Run outcome unknown")
  expect(await host()).toMatchObject({ id: runId, promptMessageId, failureKind: "uncertain" })
  closeDatabase()
  expect(renderComposer(await host())).toContain("Check run status")
  expect(newRunIds).toEqual([])
  expect(sqlite.prepare("SELECT id FROM agent_runs").all()).toEqual([{ id: runId }])
  expect(sqlite.prepare("SELECT messages FROM sub_chats WHERE id=?").get(target.subChatId)).toEqual(
    { messages: JSON.stringify(messages) },
  )

  activity.append(runId, {
    ...lifecycle,
    ...nativeIdentity,
    providerThreadId: "different-thread",
    provider: "codex-app-server",
    phase: "failed",
    payload: { state: "turn-failed", detail: null },
  })
  expect(await host()).toMatchObject({ failureKind: "uncertain" })
  activity.append(runId, {
    ...lifecycle,
    ...nativeIdentity,
    provider: "codex-app-server",
    phase: "cancelled",
    payload: { state: "turn-interrupted", detail: null },
  })
  expect(renderComposer(await host(), runId)).toContain("Run interrupted")
  expect(newRunIds).toEqual([])
  activity.append(runId, {
    ...lifecycle,
    ...nativeIdentity,
    provider: "codex-app-server",
    phase: "failed",
    payload: { state: "turn-failed", detail: "Confirmed host failure" },
  })
  expect(await host()).toMatchObject({ failureKind: "uncertain" })
  // Why: Remove the conflicting cancellation to exercise the same turn's confirmed failure.
  sqlite
    .prepare(
      "DELETE FROM agent_activity_events WHERE run_id=? AND provider='codex-app-server' AND phase='cancelled'",
    )
    .run(runId)
  const confirmed = await host()
  expect(confirmed).toMatchObject({ failureKind: "failed" })
  expect(renderComposer(confirmed, runId)).toContain('aria-label="Retry failed message"')
  expect(newRunIds).toEqual(["fresh-fixture-run"])
})
