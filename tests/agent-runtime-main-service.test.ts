import Database from "better-sqlite3"
import { drizzle } from "drizzle-orm/better-sqlite3"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createAgentActivityStore } from "../src/main/lib/agent-runtime/activity-store"
import {
  getMainRuntimeLaunchService,
  resetMainRuntimeLaunchServicesForTests,
} from "../src/main/lib/main-run-launcher"
import { migrateDatabase } from "../src/main/lib/db/migrate"
import * as schema from "../src/main/lib/db/schema"
import { recoverInterruptedMcpRuns, type QueuedAgentRun } from "../src/main/lib/run-launch-service"
import type {
  HarnessAdapter,
  RuntimeAdapterContext,
  RuntimeAdapterSession,
} from "../src/shared/agent-runtime"
import { testRuntimeSnapshotSqlValues } from "./agent-runtime-test-db"
import type { AgentActivityAppend } from "../src/shared/agent-activity"
import { createCodexRuntimeAdapterFactory } from "../src/main/lib/agent-runtime/codex"
import { bindFilesystemRootIdentity } from "../src/main/lib/git/security/path-validation"
import { FakeCodexProtocolClient } from "./codex-runtime-test-helpers"

vi.mock("../src/main/lib/trpc/routers", () => ({
  createAppRouter: () => ({ createCaller: () => ({}) }),
}))
const activityInvalidation = vi.hoisted(() => vi.fn())
vi.mock("../src/main/lib/agent-runtime/activity-service", () => ({
  broadcastAgentActivityInvalidation: activityInvalidation,
}))
const invalidation = vi.hoisted(() => vi.fn())
const readRecord = vi.hoisted(() => vi.fn())
vi.mock("../src/main/lib/project-records/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/main/lib/project-records/client")>()),
  configuredProjectRecordsClient: async () => ({
    storeIdentity: async () => "fixture-store",
    read: readRecord,
  }),
}))
vi.mock("../src/main/lib/mcp-control/invalidation-bridge", () => ({
  publishLocalProductInvalidation: invalidation,
}))

let directory = ""
let path = ""
let sqlite: Database.Database

beforeEach(() => {
  invalidation.mockReset()
  readRecord.mockReset()
  activityInvalidation.mockReset()
  resetMainRuntimeLaunchServicesForTests()
  directory = mkdtempSync(join(tmpdir(), "flapstack-runtime-main-service-"))
  path = join(directory, "agents.db")
  sqlite = new Database(path)
  migrateDatabase(drizzle(sqlite, { schema }), sqlite, resolve(process.cwd(), "drizzle"))
})

afterEach(() => {
  resetMainRuntimeLaunchServicesForTests()
  vi.unstubAllGlobals()
  sqlite.close()
  rmSync(directory, { recursive: true, force: true })
})

describe("process-wide Runtime launch service", () => {
  it("binds a goal pause to the task chat across restart and owns the resumed turn through Stop", async () => {
    const threadId = "thread-1"
    const recordPath = "lanes/fixture/tasks.md"
    const recordId = "FIXTURE-1"
    const seed = "task-goal-seed"
    const chatId = `chat-${seed}`
    const subChatId = `sub-${seed}`
    seedDirectRun(seed)
    sqlite.prepare("UPDATE agent_runs SET status='success' WHERE id=?").run(seed)
    sqlite.prepare("UPDATE projects SET path=? WHERE id='project'").run(directory)
    sqlite
      .prepare("UPDATE chats SET scope='project', worktree_path=? WHERE id=?")
      .run(directory, chatId)
    sqlite
      .prepare("UPDATE sub_chats SET session_id=?, worktree_path=? WHERE id=?")
      .run(threadId, directory, subChatId)
    bindFilesystemRootIdentity(directory, drizzle(sqlite, { schema }))
    sqlite
      .prepare("INSERT INTO record_chat_links VALUES (?, ?, ?, ?, ?, ?)")
      .run(chatId, "fixture-store", recordPath, recordId, "canonical-project", "fixture-revision")
    const task = {
      id: recordId,
      kind: "task",
      state: "in_progress",
      projects: [{ id: "canonical-project" }],
    }
    readRecord.mockResolvedValue({
      path: recordPath,
      revision: "fixture-revision",
      document: { records: [task] },
    })

    const goal = {
      threadId,
      objective: "Private fixture objective",
      status: "active",
      createdAt: 1234,
    }
    const clients: FakeCodexProtocolClient[] = []
    let recoveredTurnStatus: "interrupted" | "inProgress" | null = null
    let loseStartReply = false
    const createClient = vi.fn(() => {
      const client = new FakeCodexProtocolClient()
      client.responses.set("model/list", {
        data: [{ id: "model", model: "model" }],
        nextCursor: null,
      })
      client.responses.set("thread/goal/get", () => ({ goal: { ...goal } }))
      client.responses.set("thread/goal/set", (params: Record<string, unknown>) => {
        goal.status = String(params.status)
        return { goal: { ...goal } }
      })
      client.responses.set("thread/read", () => ({
        thread: {
          id: threadId,
          ...(recoveredTurnStatus ? { status: { type: "notLoaded" } } : {}),
          turns: [{ id: "turn-1", status: recoveredTurnStatus ?? "inProgress" }],
        },
      }))
      if (loseStartReply) {
        client.responses.set("turn/start", () => {
          throw new Error("Lost the provider turn acknowledgment.")
        })
      }
      client.responses.set("turn/interrupt", () => {
        client.queue.emit({
          method: "turn/completed",
          params: { threadId, turn: { id: "turn-1", status: "interrupted" } },
        })
        return {}
      })
      clients.push(client)
      return client
    })
    const factory = createCodexRuntimeAdapterFactory({
      appendActivity: (runId, events) => {
        const store = createAgentActivityStore(sqlite)
        for (const event of events) store.append(runId, event)
      },
      resolveThreadParams: () => ({
        cwd: directory,
        approvalPolicy: "never",
        sandbox: "read-only",
      }),
      resolveCommand: () => "/fixture/codex",
      getBinaryVersion: async () => "0.172.0",
      createClient,
    })
    const probe = await factory().probe("codex")
    expect(probe.available).toBe(true)
    clients.length = 0
    createClient.mockClear()
    const getService = () =>
      getMainRuntimeLaunchService(path, { enableCodex: true, codexFactory: factory })
    const command = (runId: string, prompt: string): QueuedAgentRun => {
      const snapshot = [...testRuntimeSnapshotSqlValues("codex", "codex")]
      snapshot[4] = probe.versions.adapterVersion
      snapshot[5] = probe.versions.protocolVersion
      snapshot[6] = JSON.stringify(probe.capabilities)
      seedFollowupRun(runId, seed, "codex", snapshot, directory)
      const run = queued(runId)
      return {
        ...run,
        chatId,
        subChatId,
        prompt,
        interactiveChat: true,
        runtimeLaunch: {
          ...run.runtimeLaunch!,
          versions: probe.versions,
          capabilities: probe.capabilities,
        },
        worktreePath: directory,
        projectPath: directory,
      }
    }
    await getService().launch(command("pause-goal", "/goal pause"))
    expect(goal.status).toBe("paused")
    expect(clients[0].requests.filter(({ method }) => /^(thread|turn)\//.test(method))).toEqual([
      { method: "thread/goal/get", params: { threadId } },
      { method: "thread/goal/set", params: { threadId, status: "paused", origin: "user" } },
    ])
    expect(clients[0].closed).toBe(true)
    const receipt = sqlite
      .prepare(
        "SELECT payload_json FROM agent_activity_events WHERE run_id='pause-goal' AND provider='flapstack'",
      )
      .get() as { payload_json: string }
    expect(receipt.payload_json).not.toContain(goal.objective)
    expect(JSON.parse(receipt.payload_json)).toMatchObject({ eventType: "codex.goal-paused" })

    resetMainRuntimeLaunchServicesForTests()
    const reopened = getService()
    sqlite.prepare("DELETE FROM record_chat_links WHERE chat_id=?").run(chatId)
    await expect(reopened.launch(command("denied-goal", "/goal resume"))).rejects.toThrow(
      /not linked/,
    )
    expect(createClient).toHaveBeenCalledTimes(1)
    sqlite
      .prepare("INSERT INTO record_chat_links VALUES (?, ?, ?, ?, ?, ?)")
      .run(chatId, "fixture-store", recordPath, recordId, "canonical-project", "fixture-revision")
    readRecord.mockImplementationOnce(async () => {
      sqlite.prepare("DELETE FROM record_chat_links WHERE chat_id=?").run(chatId)
      return { path: recordPath, revision: "fixture-revision", document: { records: [task] } }
    })
    await expect(reopened.launch(command("detached-reading-goal", "/goal resume"))).rejects.toThrow(
      /task link changed/,
    )
    expect(createClient).toHaveBeenCalledTimes(1)
    sqlite
      .prepare("INSERT INTO record_chat_links VALUES (?, ?, ?, ?, ?, ?)")
      .run(chatId, "fixture-store", recordPath, recordId, "canonical-project", "fixture-revision")
    sqlite
      .prepare(
        "INSERT INTO sub_chats (id, chat_id, harness, session_id) VALUES ('alias', ?, 'codex', ?)",
      )
      .run(chatId, threadId)
    await expect(reopened.launch(command("aliased-goal", "/goal resume"))).rejects.toThrow(
      /exclusively own/,
    )
    expect(createClient).toHaveBeenCalledTimes(1)
    sqlite.prepare("DELETE FROM sub_chats WHERE id='alias'").run()
    goal.createdAt++
    await expect(reopened.launch(command("changed-goal", "/goal resume"))).rejects.toThrow(
      /pause receipt/,
    )
    expect(clients[1].requests.some(({ method }) => method === "thread/resume")).toBe(false)
    expect(clients[1].closed).toBe(true)
    goal.createdAt--

    const resumed = reopened.launch(command("resume-goal", "/goal resume"))
    const stopped = expect(resumed).rejects.toMatchObject({ name: "RuntimeLaunchCancelledError" })
    await vi.waitFor(() => expect(goal.status).toBe("active"))
    const client = clients[2]
    expect(client.requests.filter(({ method }) => method.startsWith("turn/"))).toEqual([
      expect.objectContaining({
        method: "turn/start",
        params: expect.objectContaining({ threadId, input: [] }),
      }),
    ])
    const started = client.requests.findIndex(({ method }) => method === "turn/start")
    const activated = client.requests.findIndex(({ method }) => method === "thread/goal/set")
    expect(activated).toBeGreaterThan(started)
    await expect(reopened.cancel("resume-goal", "user-cancelled")).resolves.toBe(true)
    await stopped
    expect(goal.status).toBe("paused")
    expect(client.requests.slice(-4)).toEqual([
      { method: "thread/goal/get", params: { threadId } },
      { method: "thread/goal/set", params: { threadId, status: "paused" } },
      { method: "thread/read", params: { threadId, includeTurns: true } },
      { method: "turn/interrupt", params: { threadId, turnId: "turn-1" } },
    ])
    expect(client.closed).toBe(true)
    const finishing = reopened.launch(command("finish-goal-turn", "/goal resume"))
    await vi.waitFor(() => expect(goal.status).toBe("active"))
    const finishingClient = clients[3]
    finishingClient.responses.set("thread/read", {
      thread: { id: threadId, turns: [{ id: "turn-2", status: "inProgress" }] },
    })
    finishingClient.queue.emit({
      method: "turn/completed",
      params: { threadId, turn: { id: "turn-1", status: "completed" } },
    })
    await finishing
    expect(goal.status).toBe("paused")
    expect(finishingClient.requests.filter(({ method }) => method === "turn/interrupt")).toEqual([
      { method: "turn/interrupt", params: { threadId, turnId: "turn-2" } },
    ])
    expect(finishingClient.closed).toBe(true)
    expect(
      sqlite.prepare("SELECT status FROM agent_runs WHERE id='finish-goal-turn'").get(),
    ).toEqual({ status: "success" })

    const failing = reopened.launch(command("failed-goal-turn", "/goal resume"))
    const failure = expect(failing).rejects.toThrow("The fixture requires a missing input.")
    await vi.waitFor(() => expect(goal.status).toBe("active"))
    const failingClient = clients[4]
    failingClient.responses.set("thread/read", {
      thread: { id: threadId, turns: [{ id: "turn-1", status: "failed" }] },
    })
    failingClient.queue.emit({
      method: "turn/completed",
      params: {
        threadId,
        turn: {
          id: "turn-1",
          status: "failed",
          error: { message: "The fixture requires a missing input." },
        },
      },
    })
    await failure
    expect(goal.status).toBe("paused")
    expect(failingClient.closed).toBe(true)
    expect(
      sqlite.prepare("SELECT status FROM agent_runs WHERE id='failed-goal-turn'").get(),
    ).toEqual({ status: "failure" })

    loseStartReply = true
    await expect(reopened.launch(command("lost-goal-start", "/goal resume"))).rejects.toThrow(
      "Lost the provider turn acknowledgment.",
    )
    loseStartReply = false
    const lostStartClient = clients.at(-1)!
    expect(lostStartClient.requests).toContainEqual({
      method: "turn/interrupt",
      params: { threadId, turnId: "turn-1" },
    })
    expect(lostStartClient.requests.some(({ method }) => method === "thread/goal/set")).toBe(false)
    expect(goal.status).toBe("paused")

    const originalOwner = sqlite
      .prepare(
        `SELECT payload_json FROM agent_activity_events WHERE run_id='finish-goal-turn'
       AND provider='flapstack' AND json_extract(payload_json, '$.eventType')='codex.goal-owned-turn'`,
      )
      .get() as { payload_json: string }
    const crashedRun = (runId: string) => {
      command(runId, "/goal resume")
      createAgentActivityStore(sqlite).append(runId, {
        provider: "flapstack",
        providerThreadId: threadId,
        providerTurnId: "turn-1",
        kind: "opaque-metadata",
        phase: "snapshot",
        displayClass: "metadata",
        privacyClass: "sensitive",
        payload: JSON.parse(originalOwner.payload_json),
      })
    }
    goal.status = "active"
    resetMainRuntimeLaunchServicesForTests()
    const recovery = getService()
    const beforeRecovery = createClient.mock.calls.length
    sqlite.prepare("DELETE FROM record_chat_links WHERE chat_id=?").run(chatId)
    crashedRun("recover-detached-goal")
    await expect(recovery.reconcileRun("recover-detached-goal")).resolves.toBe("uncertain")
    expect(createClient).toHaveBeenCalledTimes(beforeRecovery)
    expect(goal.status).toBe("active")
    expect(
      sqlite
        .prepare(
          `SELECT json_extract(payload_json, '$.detail') AS detail FROM agent_activity_events
       WHERE run_id='recover-detached-goal' AND json_extract(payload_json, '$.state')='uncertain'`,
        )
        .get(),
    ).toEqual({ detail: "The interrupted Codex goal no longer belongs to its linked task chat." })
    sqlite
      .prepare("INSERT INTO record_chat_links VALUES (?, ?, ?, ?, ?, ?)")
      .run(chatId, "fixture-store", recordPath, recordId, "canonical-project", "fixture-revision")
    crashedRun("recover-unknown-goal-turn")
    recoveredTurnStatus = "inProgress"
    await expect(recovery.reconcileRun("recover-unknown-goal-turn")).resolves.toBe("failed")
    expect(
      clients.at(-1)?.requests.filter(({ method }) => /^(thread|turn)\//.test(method)),
    ).toEqual([{ method: "thread/read", params: { threadId, includeTurns: true } }])
    expect(goal.status).toBe("active")
    expect(
      sqlite
        .prepare(
          `SELECT json_extract(payload_json, '$.message') AS message FROM agent_activity_events
       WHERE run_id='recover-unknown-goal-turn' AND json_extract(payload_json, '$.code')='codex-goal-recovery-blocked'`,
        )
        .get(),
    ).toEqual({ message: "Codex did not confirm a terminal receipt for the last owned goal turn." })
    recoveredTurnStatus = "interrupted"
    goal.createdAt++
    crashedRun("recover-replaced-goal")
    await expect(recovery.reconcileRun("recover-replaced-goal")).resolves.toBe("failed")
    expect(clients.at(-1)?.requests.some(({ method }) => method === "thread/goal/set")).toBe(false)
    expect(goal.status).toBe("active")
    goal.createdAt--
    crashedRun("recover-interrupted-goal-turn")
    await expect(recoverInterruptedMcpRuns(path, recovery)).resolves.toBe(0)
    expect(goal.status).toBe("paused")
    expect(
      clients.at(-1)?.requests.filter(({ method }) => /^(thread|turn)\//.test(method)),
    ).toEqual([
      { method: "thread/read", params: { threadId, includeTurns: true } },
      { method: "thread/goal/get", params: { threadId } },
      { method: "thread/goal/set", params: { threadId, status: "paused" } },
    ])
    const exactRecovery = sqlite
      .prepare(
        `SELECT provider_turn_id, json_extract(payload_json, '$.message') AS message FROM agent_activity_events
       WHERE run_id='recover-interrupted-goal-turn' AND json_extract(payload_json, '$.code')='codex-goal-recovery'`,
      )
      .get()
    expect(exactRecovery).toEqual({
      provider_turn_id: "turn-1",
      message: "Codex goal turn interrupted before restart.",
    })
    const afterRecovery = createClient.mock.calls.length
    await expect(recoverInterruptedMcpRuns(path, recovery)).resolves.toBe(0)
    expect(createClient).toHaveBeenCalledTimes(afterRecovery)
    expect(task.state).toBe("in_progress")
  })

  it("persists intent, session, turn, activity, and terminal lifecycle", async () => {
    seedDirectRun("durable")
    const value = directAdapter()
    value.reconcile = vi.fn(async () => "uncertain")
    const factory = vi.fn(() => value)
    const service = getMainRuntimeLaunchService(path, {
      codexFactory: factory,
      enableCodex: true,
    })

    await service.launch(queued("durable"))

    expect(factory).toHaveBeenCalledTimes(1)
    expect(sqlite.prepare("SELECT status FROM agent_runs WHERE id = 'durable'").get()).toEqual({
      status: "success",
    })
    expect(
      sqlite.prepare("SELECT session_id FROM sub_chats WHERE id = 'sub-durable'").get(),
    ).toEqual({ session_id: "thread-durable" })
    const events = sqlite
      .prepare(
        `SELECT kind, phase, provider_session_id, provider_thread_id, provider_turn_id
         FROM agent_activity_events WHERE run_id = 'durable' ORDER BY sequence`,
      )
      .all() as Array<Record<string, unknown>>
    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "lifecycle", phase: "started" }),
        expect.objectContaining({ provider_session_id: "session-durable" }),
        expect.objectContaining({ provider_thread_id: "thread-durable" }),
        expect.objectContaining({ provider_turn_id: "turn-durable" }),
        expect.objectContaining({ kind: "status", phase: "updated" }),
        expect.objectContaining({ kind: "lifecycle", phase: "completed" }),
      ]),
    )
    await expect(service.reconcileRun("durable")).resolves.toBe("completed")
    expect(value.reconcile).not.toHaveBeenCalled()
  })

  it("keeps a late first Codex session out of the chat after Stop", async () => {
    const first = "cancel-before-codex-turn"
    const second = "retry-cancelled-codex"
    seedDirectRun(first)
    const acceptedMessages = [
      {
        id: `mcp-${first}`,
        role: "user",
        parts: [{ type: "text", text: "Keep the accepted prompt while Codex starts." }],
      },
    ]
    sqlite
      .prepare("UPDATE sub_chats SET messages=? WHERE id=?")
      .run(JSON.stringify(acceptedMessages), `sub-${first}`)
    let release!: () => void
    let creating!: () => void
    const sessionPending = new Promise<void>((resolve) => {
      creating = resolve
    })
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const resumed = vi.fn()
    const service = getMainRuntimeLaunchService(path, {
      enableCodex: true,
      codexFactory: () => {
        const adapter = directAdapter()
        const start = adapter.startSession.bind(adapter)
        adapter.startSession = async (context) => {
          if (context.runId === first) {
            creating()
            await gate
          }
          return await start(context)
        }
        adapter.resumeSession = resumed
        return adapter
      },
    })
    const original = service.launch(queued(first))
    await sessionPending
    await service.cancel(first, "user-cancelled")
    release()
    await expect(original).rejects.toMatchObject({ name: "RuntimeLaunchCancelledError" })
    expect(
      sqlite.prepare("SELECT status, prompt_message_id FROM agent_runs WHERE id=?").get(first),
    ).toEqual({
      status: "cancelled",
      prompt_message_id: `mcp-${first}`,
    })
    expect(
      sqlite.prepare("SELECT session_id, messages FROM sub_chats WHERE id=?").get(`sub-${first}`),
    ).toEqual({ session_id: null, messages: JSON.stringify(acceptedMessages) })
    seedFollowupRun(second, first)
    await service.launch({ ...queued(second), chatId: `chat-${first}`, subChatId: `sub-${first}` })
    expect(resumed).not.toHaveBeenCalled()
    expect(
      sqlite.prepare("SELECT session_id FROM sub_chats WHERE id=?").get(`sub-${first}`),
    ).toEqual({ session_id: `thread-${second}` })
  })

  it("resumes a second Codex turn with the durable provider thread identity", async () => {
    seedDirectRun("first-turn")
    const resumed: RuntimeAdapterSession[] = []
    const prompts: string[] = []
    const factory = vi.fn(() => {
      const adapter = directAdapter()
      adapter.resumeSession = async (_context, session) => {
        resumed.push(session)
        return session
      }
      adapter.startTurn = async (_context, _session, prompt) => {
        prompts.push(prompt)
        return { providerTurnId: "turn" }
      }
      return adapter
    })
    const service = getMainRuntimeLaunchService(path, {
      codexFactory: factory,
      enableCodex: true,
    })
    await service.launch(queued("first-turn"))
    seedFollowupRun("second-turn", "first-turn")
    const followup = queued("second-turn")
    followup.chatId = "chat-first-turn"
    followup.subChatId = "sub-first-turn"
    followup.chatMode = "review"
    followup.prompt = "Follow up"

    await service.launch(followup)

    expect(resumed).toContainEqual({
      providerSessionId: null,
      providerThreadId: "thread-first-turn",
    })
    expect(prompts[1]).toContain("Review mode:")
    expect(prompts[1]).toContain("Follow up")
  })

  it("reads durable success after process-style service recreation without provider access", async () => {
    seedDirectRun("recreated-success")
    const service = getMainRuntimeLaunchService(path, {
      codexFactory: () => directAdapter(),
      enableCodex: true,
    })
    await service.launch(queued("recreated-success"))
    resetMainRuntimeLaunchServicesForTests()
    const factory = vi.fn(() => directAdapter())
    const recreated = getMainRuntimeLaunchService(path, {
      codexFactory: factory,
      enableCodex: false,
    })

    await expect(recreated.reconcileRun("recreated-success")).resolves.toBe("completed")
    expect(factory).not.toHaveBeenCalled()
  })

  it("persists the crash window identity and fails without replay", async () => {
    seedDirectRun("crash")
    const value = directAdapter()
    value.streamActivity = async function* () {
      throw new Error(
        "provider stderr Bearer secret-token from /Users/alice/private/project API_KEY=abcd",
      )
    }
    value.reconcile = vi.fn(async () => "uncertain")
    const service = getMainRuntimeLaunchService(path, {
      codexFactory: () => value,
      enableCodex: true,
    })

    await expect(service.launch(queued("crash"))).rejects.toThrow("provider stderr")
    expect(sqlite.prepare("SELECT status FROM agent_runs WHERE id = 'crash'").get()).toEqual({
      status: "failure",
    })
    const stored = JSON.stringify(
      sqlite
        .prepare(
          "SELECT provider_thread_id, provider_turn_id, payload_json FROM agent_activity_events WHERE run_id = 'crash'",
        )
        .all(),
    )
    expect(stored).toContain("thread-crash")
    expect(stored).toContain("turn-crash")
    expect(stored).not.toContain("secret-token")
    expect(stored).not.toContain("/Users/alice")
    expect(stored).not.toContain("abcd")
    expect(value.reconcile).toHaveBeenCalledTimes(1)
    await expect(service.reconcileRun("crash")).resolves.toBe("failed")
    expect(value.reconcile).toHaveBeenCalledTimes(1)
  })

  it("reconciles a restarted direct run by persisted identity and never requeues it", async () => {
    seedDirectRun("restart")
    createAgentActivityStore(sqlite).append("restart", {
      provider: "openai",
      kind: "lifecycle",
      phase: "started",
      displayClass: "status",
      privacyClass: "public",
      providerSessionId: "session-restart",
      providerThreadId: "thread-restart",
      providerTurnId: "turn-restart",
      payload: { state: "turn-started", detail: null },
      dedupKey: "restart-identity",
    })
    const value = directAdapter()
    value.startSession = vi.fn(value.startSession)
    value.startTurn = vi.fn(value.startTurn)
    value.reconcile = vi.fn(async () => "completed")
    const service = getMainRuntimeLaunchService(path, {
      codexFactory: () => value,
      enableCodex: false,
    })

    await expect(recoverInterruptedMcpRuns(path, service)).resolves.toBe(0)
    expect(sqlite.prepare("SELECT status FROM agent_runs WHERE id = 'restart'").get()).toEqual({
      status: "success",
    })
    expect(value.reconcile).toHaveBeenCalledTimes(1)
    expect(value.startSession).not.toHaveBeenCalled()
    expect(value.startTurn).not.toHaveBeenCalled()
  })

  it("keeps persisted cancellation terminal under cancel-versus-stream races", async () => {
    seedDirectRun("cancel")
    let started!: () => void
    let release!: () => void
    const streamStarted = new Promise<void>((resolve) => {
      started = resolve
    })
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const value = directAdapter()
    value.streamActivity = async function* () {
      started()
      await gate
    }
    value.cancel = vi.fn(async () => release())
    value.complete = vi.fn(async () => undefined)
    value.reconcile = vi.fn(async () => "completed")
    const service = getMainRuntimeLaunchService(path, {
      codexFactory: () => value,
      enableCodex: true,
    })
    const running = service.launch(queued("cancel"))
    await streamStarted

    await expect(
      Promise.all([service.cancel("cancel", "operator"), service.cancel("cancel", "operator")]),
    ).resolves.toEqual([true, true])
    await expect(running).rejects.toMatchObject({ name: "RuntimeLaunchCancelledError" })
    expect(sqlite.prepare("SELECT status FROM agent_runs WHERE id = 'cancel'").get()).toEqual({
      status: "cancelled",
    })
    expect(value.cancel).toHaveBeenCalledTimes(1)
    expect(value.complete).not.toHaveBeenCalled()
    expect(
      sqlite
        .prepare(
          "SELECT COUNT(*) count FROM agent_activity_events WHERE run_id = 'cancel' AND phase = 'completed'",
        )
        .get(),
    ).toEqual({ count: 0 })
    await expect(service.reconcileRun("cancel")).resolves.toBe("cancelled")
    expect(value.reconcile).not.toHaveBeenCalled()
  })
})

function seedDirectRun(
  runId: string,
  snapshotValues: readonly unknown[] = testRuntimeSnapshotSqlValues("codex", "codex"),
  chatPreference = "codex",
  harness: "codex" | "claude-code" = "codex",
): void {
  sqlite
    .prepare(
      "INSERT OR IGNORE INTO projects (id, name, path, created_at) VALUES ('project', 'Project', '/tmp/project', 1)",
    )
    .run()
  sqlite
    .prepare(
      `INSERT INTO chats
       (id, project_id, name, scope, permission_mode, harness, model, worktree_path, runtime_preference)
       VALUES (?, 'project', 'Chat', 'global', 'read-only', ?, 'model', '/tmp/project', ?)`,
    )
    .run(`chat-${runId}`, harness, chatPreference)
  sqlite
    .prepare(
      `INSERT INTO sub_chats
       (id, chat_id, harness, permission_mode, worktree_path, run_status, messages)
       VALUES (?, ?, ?, 'read-only', '/tmp/project', 'running', '[]')`,
    )
    .run(`sub-${runId}`, `chat-${runId}`, harness)
  sqlite
    .prepare(
      `INSERT INTO agent_runs (
        id, chat_id, sub_chat_id, harness, model, permission_mode, worktree_path,
        prompt_message_id, initial_prompt, status, started_at,
        runtime_snapshot_version, runtime_preference, runtime_preference_source,
        resolved_runtime, runtime_adapter_version, runtime_protocol_version,
        runtime_capability_snapshot, runtime_control_snapshot
      ) VALUES (?, ?, ?, ?, 'model', 'read-only', '/tmp/project', ?, 'Prompt', 'running', 1,
        ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(runId, `chat-${runId}`, `sub-${runId}`, harness, `mcp-${runId}`, ...snapshotValues)
}

function seedFollowupRun(
  runId: string,
  previousRunId: string,
  harness: "codex" | "claude-code" = "codex",
  snapshotValues = testRuntimeSnapshotSqlValues(harness, harness),
  worktreePath = "/tmp/project",
): void {
  sqlite
    .prepare("UPDATE sub_chats SET run_status = 'running' WHERE id = ?")
    .run(`sub-${previousRunId}`)
  sqlite
    .prepare(
      `INSERT INTO agent_runs (
        id, chat_id, sub_chat_id, harness, model, permission_mode, worktree_path,
        prompt_message_id, initial_prompt, status, started_at,
        runtime_snapshot_version, runtime_preference, runtime_preference_source,
        resolved_runtime, runtime_adapter_version, runtime_protocol_version,
        runtime_capability_snapshot, runtime_control_snapshot
      ) VALUES (?, ?, ?, ?, 'model', 'read-only', ?, ?, 'Follow up', 'running', 2,
        ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      runId,
      `chat-${previousRunId}`,
      `sub-${previousRunId}`,
      harness,
      worktreePath,
      `mcp-${runId}`,
      ...snapshotValues,
    )
}

function queued(runId: string, runtime: "codex" | "claude-code" = "codex"): QueuedAgentRun {
  return {
    runId,
    chatId: `chat-${runId}`,
    subChatId: `sub-${runId}`,
    harness: runtime,
    prompt: "Prompt",
    model: "model",
    reasoningEffort: "high",
    permissionMode: "read-only",
    customPermissions: null,
    worktreePath: "/tmp/project",
    projectPath: "/tmp/project",
    runtimeLaunch: {
      schemaVersion: 1,
      harness: runtime,
      model: "model",
      requestedPreference: runtime,
      preferenceSource: "chat",
      resolvedRuntime: runtime,
      compatibility: { compatible: true, harness: runtime, runtime, reason: null },
      versions: {
        adapterVersion: `${runtime}-test-adapter`,
        protocolVersion: `${runtime}-test-protocol`,
      },
      capabilities: availableProbe(runtime).capabilities,
      controls: {
        schemaVersion: 1,
        modelEffort: "high",
        modelThinking: true,
        reasoningDisplay: true,
        subagentActivity: true,
        hookDiagnostics: false,
      },
      permission: { mode: "read-only", customPermissions: null },
    },
  }
}

function directAdapter(runtime: "codex" | "claude-code" = "codex"): HarnessAdapter {
  return {
    runtime,
    probe: async () => availableProbe(runtime),
    startSession: async (context) => ({
      providerSessionId: `session-${context.runId}`,
      providerThreadId: `thread-${context.runId}`,
    }),
    resumeSession: async (_context: RuntimeAdapterContext, session: RuntimeAdapterSession) =>
      session,
    startTurn: async (context) => ({ providerTurnId: `turn-${context.runId}` }),
    async *streamActivity(context) {
      const event: AgentActivityAppend = {
        provider: "openai",
        kind: "status",
        phase: "updated",
        displayClass: "status",
        privacyClass: "public",
        payload: { message: "working", code: null },
        dedupKey: `status-${context.runId}`,
      }
      createAgentActivityStore(sqlite).append(context.runId, event)
      yield event
    },
    requestPermission: async () => ({ decision: "deny" }),
    requestInput: async () => ({ answers: {} }),
    cancel: async () => undefined,
    complete: async () => undefined,
    reconcile: async () => "completed",
    cleanup: async () => undefined,
  }
}

function availableProbe(runtime: "codex" | "claude-code" = "codex") {
  return {
    runtime,
    harness: runtime,
    available: true,
    versions: {
      adapterVersion: `${runtime}-test-adapter`,
      protocolVersion: `${runtime}-test-protocol`,
    },
    capabilities: {
      schemaVersion: 1 as const,
      status: "available" as const,
      capturedAt: "2026-07-14T00:00:00.000Z",
      controls: {
        modelThinking: { supported: true, reason: null },
        reasoningDisplay: { supported: true, reason: null },
        subagentActivity: { supported: true, reason: null },
        hookDiagnostics: { supported: true, reason: null },
      },
      execution: {
        continuation: { supported: true, reason: null },
        delegation: { supported: true, reason: null },
        structuredOutput: { supported: true, reason: null },
        cancellation: { supported: true, reason: null },
      },
      limitations: [],
      unavailableReason: null,
    },
    reason: null,
  }
}
