import Database from "better-sqlite3"
import { EventEmitter } from "node:events"
import { PassThrough } from "node:stream"
import type { ChildProcessWithoutNullStreams } from "node:child_process"
import { describe, expect, it, vi } from "vitest"
import { createCodexRuntimeAdapterFactory } from "../src/main/lib/agent-runtime/codex"
import { repairWorkerReplies } from "../src/main/lib/agent-runtime/worker-replies"
import { RuntimeTextChatChunkMapper } from "../src/renderer/features/agents/lib/runtime-text-chat-chunks"
import { mapCodexNotification } from "../src/main/lib/agent-runtime/codex/events"
import { coalesceReasoningDeltas } from "../src/main/lib/agent-runtime/codex/reasoning-stream"
import { spawnCodexProtocolClient } from "../src/main/lib/agent-runtime/codex/protocol-client"
import {
  collectActivity,
  FakeCodexProtocolClient,
  runtimeContext,
} from "./codex-runtime-test-helpers"

describe("direct Codex Runtime adapter", () => {
  it("marks the /goal command as user-authored when setting the native goal", async () => {
    const client = new FakeCodexProtocolClient()
    const adapter = createCodexRuntimeAdapterFactory({
      appendActivity: collectActivity().append,
      resolveThreadParams: () => ({ cwd: "/fixture" }),
      resolveCommand: () => "/fake/codex",
      getBinaryVersion: async () => "0.172.0",
      createClient: () => client,
    })()
    const context = runtimeContext()
    try {
      const session = await adapter.startSession(context)
      client.queue.emit({
        method: "turn/started",
        params: { threadId: "thread-1", turn: { id: "native-goal-turn" } },
      })

      await expect(
        adapter.startTurn(context, session, "/goal Preserve the objective"),
      ).resolves.toEqual({
        providerTurnId: "native-goal-turn",
      })
      expect(client.requests.filter(({ method }) => method.startsWith("turn/"))).toEqual([])
      expect(client.requests.at(-1)).toMatchObject({
        method: "thread/goal/set",
        params: {
          threadId: "thread-1",
          objective: "Preserve the objective",
          status: "active",
          origin: "user",
        },
      })
    } finally {
      await adapter.cleanup(context)
    }
  })

  it("streams the native paused goal snapshot after reopening the same thread", async () => {
    const client = new FakeCodexProtocolClient()
    const activity = collectActivity()
    const adapter = createCodexRuntimeAdapterFactory({
      appendActivity: activity.append,
      resolveThreadParams: () => ({ cwd: "/fixture" }),
      resolveCommand: () => "/fake/codex",
      getBinaryVersion: async () => "0.172.0",
      createClient: () => client,
    })()
    const context = runtimeContext()
    try {
      client.responses.set("thread/resume", () => {
        client.queue.emit({
          method: "thread/goal/updated",
          params: {
            threadId: "thread-1",
            turnId: null,
            goal: { threadId: "thread-1", objective: "Private fixture goal", status: "paused" },
          },
        })
        return { thread: { id: "thread-1", sessionId: "session-1" } }
      })
      const session = await adapter.resumeSession(context, {
        providerThreadId: "thread-1",
        providerSessionId: "session-1",
      })
      const turn = await adapter.startTurn(context, session, "Continue this chat")
      client.queue.emit({
        method: "turn/completed",
        params: { threadId: "thread-1", turn: { id: turn.providerTurnId, status: "completed" } },
      })
      for await (const _event of adapter.streamActivity(context, session, turn)) {
        // Consume through normal turn completion so the runtime persists Activity.
      }

      const statuses = activity.flat().filter((event) => event.kind === "status")
      expect(statuses).toMatchObject([
        {
          providerThreadId: "thread-1",
          providerTurnId: null,
          payload: { code: "codex-goal", message: "Paused" },
        },
      ])
      expect(JSON.stringify(statuses)).not.toContain("Private fixture goal")
      expect(client.requests.filter(({ method }) => method.startsWith("thread/goal/"))).toEqual([])
    } finally {
      await adapter.cleanup(context)
    }
  })

  it("targets steering to the active native turn and requires the matching provider receipt", async () => {
    const client = new FakeCodexProtocolClient()
    const adapter = createCodexRuntimeAdapterFactory({
      createClient: () => client,
      resolveThreadParams: () => ({ cwd: "/fixture" }),
      resolveCommand: () => "/fake/codex",
      getBinaryVersion: async () => "0.172.0",
      appendActivity: () => undefined,
    })()
    const ctx = runtimeContext()
    const session = await adapter.startSession(ctx)
    await expect(adapter.steer!(ctx, "too early")).rejects.toThrow(/no longer/)
    const turn = await adapter.startTurn(ctx, session, "first")
    client.responses.set("turn/steer", { turnId: turn.providerTurnId })
    await adapter.steer!(ctx, "change direction")
    expect(client.requests.at(-1)).toMatchObject({
      method: "turn/steer",
      params: {
        threadId: session.providerThreadId,
        expectedTurnId: turn.providerTurnId,
        input: [{ type: "text", text: "change direction", text_elements: [] }],
      },
    })
    client.responses.set("turn/steer", { turnId: "other" })
    await expect(adapter.steer!(ctx, "late")).rejects.toThrow(/did not confirm/)
    await adapter.cleanup(ctx)
  })

  it("reuses launch-owned worktree, MCP, image, permission, usage, and cancellation inputs", async () => {
    const client = new FakeCodexProtocolClient()
    const activity = collectActivity()
    const usage: unknown[] = []
    const adapter = createCodexRuntimeAdapterFactory({
      appendActivity: activity.append,
      resolveThreadParams: () => ({
        cwd: "/worktree",
        approvalPolicy: "on-request",
        sandbox: "workspace-write",
        config: { mcp_servers: { fixture: { command: "/mcp" } } },
      }),
      resolveTurnInput: (_context, prompt) => [
        { type: "text", text: prompt, text_elements: [] },
        { type: "image", url: "data:image/png;base64,REDACTED" },
      ],
      requestPermission: async () => ({ decision: "accept" }),
      onUsage: async (_context, event) => usage.push(event),
      resolveCommand: () => "/fake/codex",
      getBinaryVersion: async () => "0.172.0",
      createClient: () => client,
    })()
    const context = runtimeContext()
    context.outputSchema = {
      type: "object",
      properties: { result: { type: "string" } },
      required: ["result"],
    }
    const session = await adapter.startSession(context)
    const turn = await adapter.startTurn(context, session, "PROMPT_A")
    client.queue.emit({
      method: "thread/tokenUsage/updated",
      params: {
        threadId: "thread-1",
        turnId: "turn-1",
        tokenUsage: {
          last: { inputTokens: 2, outputTokens: 1, cachedInputTokens: 0, reasoningOutputTokens: 0 },
        },
      },
    })
    client.queue.emit({
      method: "item/completed",
      params: {
        threadId: "worker-thread",
        turnId: "worker-turn",
        item: { type: "agentMessage", id: "worker-reply", text: "Worker result" },
      },
    })
    client.queue.emit({
      method: "item/completed",
      params: {
        threadId: "thread-1",
        turnId: "turn-1",
        item: { type: "agentMessage", id: "parent-reply", text: "Parent result" },
      },
    })
    client.queue.emit({
      method: "turn/completed",
      params: { threadId: "thread-1", turn: { id: "turn-1", status: "completed", error: null } },
    })
    const streamed = []
    for await (const event of adapter.streamActivity(context, session, turn)) streamed.push(event)
    await adapter.complete(context)

    const threadStart = client.requests.find((request) => request.method === "thread/start")
    expect(threadStart?.params).toMatchObject({
      cwd: "/worktree",
      approvalPolicy: "on-request",
      config: { mcp_servers: { fixture: { command: "/mcp" } } },
    })
    const turnStart = client.requests.find((request) => request.method === "turn/start")
    expect(turnStart?.params?.outputSchema).toEqual(context.outputSchema)
    expect(turnStart?.params?.input).toEqual([
      { type: "text", text: "PROMPT_A", text_elements: [] },
      { type: "image", url: "data:image/png;base64,REDACTED" },
    ])
    expect(streamed.some((event) => event.kind === "usage")).toBe(true)
    expect(streamed.filter((event) => event.kind === "agent-text")).toEqual([
      expect.objectContaining({ payload: expect.objectContaining({ text: "Parent result" }) }),
    ])
    expect(activity.flat().some((event) => event.providerThreadId === "worker-thread")).toBe(false)
    expect(usage).toHaveLength(1)

    const permission = await client.serverRequest({
      id: 7,
      method: "item/commandExecution/requestApproval",
      params: { threadId: "thread-1", turnId: "turn-1", itemId: "command-1" },
    })
    expect(permission).toEqual({ decision: "accept" })
    expect(activity.flat().filter((event) => event.kind === "permission")).toHaveLength(2)
  })

  it("keeps a known native worker's streamed reply out of the parent transcript", async () => {
    const client = new FakeCodexProtocolClient()
    const activity = collectActivity()
    const adapter = createCodexRuntimeAdapterFactory({
      createClient: () => client,
      resolveCommand: () => "/fake/codex",
      getBinaryVersion: async () => "0.172.0",
      resolveThreadParams: () => ({ cwd: "/fixture" }),
      appendActivity: activity.append,
    })()
    const context = runtimeContext()
    try {
      const session = await adapter.startSession(context)
      const turn = await adapter.startTurn(context, session, "Start a helper and then summarize.")
      const emit = (method: string, params: Record<string, unknown>) =>
        client.queue.emit({ method, params: { threadId: "thread-1", turnId: "turn-1", ...params } })
      const worker = {
        type: "subAgentActivity",
        id: "spawn",
        agentThreadId: "worker-thread",
        agentPath: "/root/helper",
      }
      emit("item/started", { item: { ...worker, kind: "started" } })
      emit("item/agentMessage/delta", { itemId: "parent", delta: "The parent " })
      emit("item/agentMessage/delta", {
        threadId: "worker-thread",
        turnId: "worker-turn",
        itemId: "child",
        delta: "Worker reply",
      })
      emit("item/completed", {
        threadId: "worker-thread",
        turnId: "worker-turn",
        item: { type: "agentMessage", id: "child", text: "Worker reply", phase: "final_answer" },
      })
      emit("item/completed", { item: { ...worker, id: "finished", kind: "completed" } })
      emit("item/completed", {
        item: { type: "agentMessage", id: "parent", text: "The parent reply in full." },
      })
      emit("turn/completed", { turn: { id: "turn-1", status: "completed" } })

      const streamed = []
      for await (const event of adapter.streamActivity(context, session, turn)) streamed.push(event)

      expect(streamed.filter((event) => event.kind === "agent-text")).toMatchObject([
        { providerThreadId: "thread-1", phase: "delta", payload: { text: "The parent " } },
        {
          providerThreadId: "thread-1",
          phase: "completed",
          payload: { text: "The parent reply in full." },
        },
      ])
      expect(streamed).toContainEqual(
        expect.objectContaining({
          kind: "subagent",
          payload: expect.objectContaining({ agentId: "worker-thread", message: "Worker reply" }),
        }),
      )
      expect(activity.flat().filter((event) => event.kind === "agent-text")).toEqual(
        streamed.filter((event) => event.kind === "agent-text"),
      )
      const mapper = new RuntimeTextChatChunkMapper(context.runId)
      const chunks = streamed.flatMap((event) =>
        event.kind === "agent-text" &&
        (event.phase === "started" || event.phase === "delta" || event.phase === "completed")
          ? mapper.map({
              phase: event.phase,
              text: event.payload.text,
              providerItemId: event.providerItemId ?? null,
              providerMessageId: event.providerMessageId ?? null,
              contentIndex: event.contentIndex ?? null,
              sectionBoundary: event.sectionBoundary ?? null,
            })
          : [],
      )
      expect(chunks.map(({ type }) => type)).toEqual([
        "text-start",
        "text-delta",
        "text-delta",
        "text-end",
      ])
      expect(chunks.map(({ delta }) => delta).join("")).toBe("The parent reply in full.")
    } finally {
      await adapter.cleanup(context)
    }
  })

  it("enables concurrent summaries and preserves the native thread across an effort change", async () => {
    const initial = new FakeCodexProtocolClient()
    const resumed = new FakeCodexProtocolClient()
    const createClient = vi.fn().mockReturnValueOnce(initial).mockReturnValueOnce(resumed)
    for (const client of [initial, resumed]) {
      client.responses.set("config/read", {
        config: { model_reasoning_summary: "concise", model_auto_compact_token_limit: 65_000 },
        layers: [],
      })
    }
    const adapter = createCodexRuntimeAdapterFactory({
      createClient,
      resolveThreadParams: () => ({ cwd: "/project", config: { features: { hooks: true } } }),
      resolveCommand: () => "/fake/codex",
      getBinaryVersion: async () => "0.172.0",
      appendActivity: () => undefined,
    })()
    const first = runtimeContext()
    const session = await adapter.startSession(first)
    await adapter.startTurn(first, session, "first")
    await adapter.cleanup(first)
    const next = runtimeContext()
    next.launch.controls.modelEffort = "medium"
    const sameSession = await adapter.resumeSession(next, session)
    await adapter.startTurn(next, sameSession, "next")

    expect(sameSession.providerThreadId).toBe(session.providerThreadId)
    expect(resumed.requests.some((request) => request.method === "thread/start")).toBe(false)
    for (const [client, method] of [
      [initial, "thread/start"],
      [resumed, "thread/resume"],
    ] as const) {
      expect(client.requests.find((request) => request.method === method)?.params?.config).toEqual({
        features: { hooks: true, concurrent_reasoning_summaries: true },
        model_reasoning_summary: "concise",
      })
    }
    expect(
      resumed.requests.find((request) => request.method === "turn/start")?.params,
    ).toMatchObject({
      threadId: session.providerThreadId,
      effort: "medium",
      summary: "concise",
    })
    await adapter.cleanup(next)
  })

  it("retains the cancelled-first-turn prompt and resume config when a rollout is missing", async () => {
    const client = new FakeCodexProtocolClient()
    client.responses.set(
      "thread/resume",
      new Error(
        "[codex-runtime] thread/resume failed: no rollout found for thread id prior-thread",
      ),
    )
    const resolveThreadParams = vi.fn(() => ({
      cwd: "/project",
      config: { features: { hooks: true } },
    }))
    const adapter = createCodexRuntimeAdapterFactory({
      createClient: () => client,
      resolveThreadParams,
      resolveCommand: () => "/fake/codex",
      getBinaryVersion: async () => "0.172.0",
      cancelledFirstThreadContext: () => "Earlier cancelled user request.\n\n",
      appendActivity: () => undefined,
    })()
    const context = runtimeContext()
    try {
      const session = await adapter.resumeSession(context, {
        providerThreadId: "prior-thread",
        providerSessionId: null,
      })
      await adapter.startTurn(context, session, "Continue")

      expect(resolveThreadParams).toHaveBeenCalledExactlyOnceWith(context, "resume")
      const resumed = client.requests.find(({ method }) => method === "thread/resume")?.params
      const started = client.requests.find(({ method }) => method === "thread/start")?.params
      expect(started?.config).toEqual(resumed?.config)
      expect(started?.developerInstructions).toBeUndefined()
      expect(started?.dynamicTools).toBeUndefined()
      expect(started?.experimentalRawEvents).toBeUndefined()
      expect(client.requests.find(({ method }) => method === "turn/start")?.params).toMatchObject({
        threadId: session.providerThreadId,
        input: [{ type: "text", text: "Earlier cancelled user request.\n\nContinue" }],
      })
    } finally {
      await adapter.cleanup(context)
    }
  })

  it("coalesces public text by turn, item, stream and index without crossing a tool event", async () => {
    const client = new FakeCodexProtocolClient()
    const emit = (method: string, params: Record<string, unknown>) =>
      client.queue.emit({
        method,
        params: { threadId: "thread", turnId: "turn", itemId: "item", ...params },
      })
    emit("item/reasoning/summaryTextDelta", { summaryIndex: 0, delta: "checking " })
    emit("item/reasoning/textDelta", { contentIndex: 0, displayable: true, delta: "visible " })
    emit("item/reasoning/summaryTextDelta", { summaryIndex: 0, delta: "facts" })
    emit("item/reasoning/textDelta", { contentIndex: 0, displayable: true, delta: "detail" })
    emit("item/reasoning/summaryTextDelta", { summaryIndex: 1, delta: "next section" })
    emit("item/reasoning/textDelta", { contentIndex: 2, delta: "private detail" })
    emit("item/commandExecution/outputDelta", { itemId: "command", delta: "tool event" })
    emit("item/reasoning/summaryTextDelta", { summaryIndex: 0, delta: "later summary" })
    client.queue.finish()
    const result = []
    for await (const notification of coalesceReasoningDeltas(client.notifications())) {
      result.push(...mapCodexNotification(notification))
    }
    expect(result).toMatchObject([
      { kind: "reasoning-summary", summaryIndex: 0, payload: { text: "checking facts" } },
      { kind: "provider-visible-reasoning", contentIndex: 0, payload: { text: "visible detail" } },
      { kind: "reasoning-summary", summaryIndex: 1, payload: { text: "next section" } },
      { kind: "private-metadata", contentIndex: 2, payload: { metadata: { byteLength: 14 } } },
      { kind: "command", payload: { outputSummary: "tool event" } },
      { kind: "reasoning-summary", summaryIndex: 0, payload: { text: "later summary" } },
    ])
    expect(JSON.stringify(result)).not.toContain("private detail")
  })

  it("flushes live reasoning while the native stream is still waiting for its next event", async () => {
    const client = new FakeCodexProtocolClient()
    const results = coalesceReasoningDeltas(client.notifications())[Symbol.asyncIterator]()
    client.queue.emit({
      method: "item/reasoning/summaryTextDelta",
      params: {
        threadId: "thread",
        turnId: "turn",
        itemId: "item",
        summaryIndex: 0,
        delta: "Live",
      },
    })
    try {
      expect(await results.next()).toMatchObject({
        value: { params: { delta: "Live" } },
        done: false,
      })
    } finally {
      client.queue.finish()
      await results.return?.()
    }
  })

  it("requests public summaries per turn and clears them on resume when switched off", async () => {
    const client = new FakeCodexProtocolClient()
    const factory = createCodexRuntimeAdapterFactory({
      appendActivity: collectActivity().append,
      resolveThreadParams: () => ({ cwd: "/worktree" }),
      resolveCommand: () => "/fake/codex",
      getBinaryVersion: async () => "0.172.0",
      createClient: () => client,
    })
    const first = factory()
    const context = runtimeContext()
    const session = await first.startSession(context)
    await first.startTurn(context, session, "FIRST")

    const next = factory()
    const resumed = runtimeContext()
    resumed.launch.controls.reasoningDisplay = false
    const reopened = await next.resumeSession(resumed, session)
    await next.startTurn(resumed, reopened, "FOLLOW_UP")

    expect(
      client.requests
        .filter((request) => request.method === "turn/start")
        .map((request) => request.params?.summary),
    ).toEqual(["auto", "none"])
  })

  it("restores an archived Codex thread before retrying resume", async () => {
    const client = new FakeCodexProtocolClient()
    let resumeAttempts = 0
    client.responses.set("thread/resume", () => {
      resumeAttempts += 1
      if (resumeAttempts === 1)
        throw new Error("session thread-1 is archived. Run `codex unarchive thread-1` first.")
      return { thread: { id: "thread-1", sessionId: "session-1" } }
    })
    client.responses.set("thread/unarchive", { thread: { id: "thread-1" } })
    const adapter = createCodexRuntimeAdapterFactory({
      appendActivity: collectActivity().append,
      resolveThreadParams: () => ({ cwd: "/worktree" }),
      resolveCommand: () => "/fake/codex",
      getBinaryVersion: async () => "0.172.0",
      createClient: () => client,
    })()

    await expect(
      adapter.resumeSession(runtimeContext(), {
        providerSessionId: "session-1",
        providerThreadId: "thread-1",
      }),
    ).resolves.toEqual({ providerSessionId: "session-1", providerThreadId: "thread-1" })

    expect(
      client.requests
        .filter((request) => request.method.startsWith("thread/"))
        .map((request) => request.method),
    ).toEqual(["thread/resume", "thread/unarchive", "thread/resume"])
    expect(client.requests.find((request) => request.method === "thread/unarchive")).toEqual({
      method: "thread/unarchive",
      params: { threadId: "thread-1" },
      timeoutMs: 60_000,
    })
  })

  it("rejects a terminal failed turn instead of projecting provider failure as success", async () => {
    const client = new FakeCodexProtocolClient()
    const activity = collectActivity()
    const adapter = createCodexRuntimeAdapterFactory({
      appendActivity: activity.append,
      resolveThreadParams: () => ({ cwd: "/worktree" }),
      resolveCommand: () => "/fake/codex",
      getBinaryVersion: async () => "0.172.0",
      createClient: () => client,
    })()
    const context = runtimeContext()
    const session = await adapter.startSession(context)
    const turn = await adapter.startTurn(context, session, "PROMPT_A")
    client.queue.emit({
      method: "turn/completed",
      params: {
        threadId: "thread-1",
        turn: {
          id: "turn-1",
          status: "failed",
          error: { message: "Provider usage limit reached." },
        },
      },
    })

    const stream = async () => {
      for await (const _event of adapter.streamActivity(context, session, turn)) {
      }
    }
    await expect(stream()).rejects.toThrow("Provider usage limit reached")
    await expect(adapter.complete(context)).rejects.toThrow("Provider usage limit reached")
    await expect(adapter.reconcile(context)).resolves.toBe("uncertain")
    expect(activity.flat()).toContainEqual(
      expect.objectContaining({
        kind: "lifecycle",
        phase: "failed",
        payload: expect.objectContaining({ state: "turn-failed" }),
      }),
    )
  })
})

describe("Codex App Server JSON-RPC transport bounds", () => {
  it.each(["thread/resume", "thread/fork"])(
    "disables owner registrations from native config layers during %s",
    async (method) => {
      const fake = fakeChild()
      const client = spawnCodexProtocolClient({
        command: "/fixture/codex",
        spawnProcess: () => fake.child,
      })
      const frames: Array<{ method: string; params: Record<string, unknown> }> = []
      fake.stdin.on("data", (line) => {
        const frame = JSON.parse(line.toString())
        frames.push(frame)
        const result =
          frame.method === "config/read"
            ? {
                config: { mcp_servers: { publicConfigured: { command: "example" } } },
                layers: [
                  {
                    config: {
                      mcp_servers: {
                        "flapstack-app-control": { command: "example" },
                        publicGlobal: { command: "example" },
                        inlineRecords: { env: { PROJECT_RECORDS_TOKEN: "public-inline-marker" } },
                        stdioRecords: { env_vars: ["flapstack_project_records_token_file"] },
                        httpRecords: {
                          env_http_headers: { Authorization: "PROJECT_RECORDS_TOKEN_FILE" },
                        },
                        bearerRecords: {
                          bearer_token_env_var: " FLAPSTACK_PROJECT_RECORDS_TOKEN ",
                        },
                      },
                    },
                  },
                  {
                    disabledReason: "not trusted",
                    config: {
                      mcp_servers: {
                        publicAlias: { args: ["mcp-control-stdio.js", "--external"] },
                      },
                    },
                  },
                ],
              }
            : {}
        fake.stdout.write(JSON.stringify({ id: frame.id, result }) + "\n")
      })
      try {
        const servers = {
          flapstack: { command: "trusted-chat-fixture" },
          publicRun: { command: "example" },
          claimWorker: {
            env: {
              PROJECT_RECORDS_GRANT_FILE: "public-claim",
              PROJECT_RECORDS_ATTEMPT_ID: "public-attempt",
            },
          },
        }
        await client.request(method, {
          cwd: "/fixture",
          sandbox: "danger-full-access",
          config: { mcp_servers: servers },
        })
        expect(frames[0]).toMatchObject({
          method: "config/read",
          params: { cwd: "/fixture", includeLayers: true },
        })
        expect(frames[1].params.config).toEqual({
          mcp_servers: {
            ...servers,
            "flapstack-app-control": { enabled: false },
            publicAlias: { enabled: false },
            inlineRecords: { enabled: false },
            stdioRecords: { enabled: false },
            httpRecords: { enabled: false },
            bearerRecords: { enabled: false },
          },
        })
      } finally {
        await client.close()
      }
    },
  )

  it("fails closed on malformed stdout and kills the process", async () => {
    const fake = fakeChild()
    const client = spawnCodexProtocolClient({
      command: "/fake/codex",
      spawnProcess: () => fake.child,
    })
    const next = client.notifications()[Symbol.asyncIterator]().next()
    fake.stdout.write("not-json\n")
    await expect(next).rejects.toThrow("Malformed App Server stdout")
    await tick()
    expect(client.isAlive()).toBe(false)
    expect(fake.kills).toContain("SIGTERM")
  })

  it("caps notification and concurrent server-request buffers", async () => {
    const notifications = fakeChild()
    const notificationClient = spawnCodexProtocolClient({
      command: "/fake/codex",
      spawnProcess: () => notifications.child,
    })
    for (let index = 0; index < 2_049; index += 1) {
      notifications.stdout.write(
        `${JSON.stringify({ jsonrpc: "2.0", method: "account/updated", params: { index } })}\n`,
      )
    }
    await tick()
    expect(notificationClient.isAlive()).toBe(false)

    const requests = fakeChild()
    const requestClient = spawnCodexProtocolClient({
      command: "/fake/codex",
      spawnProcess: () => requests.child,
    })
    requestClient.setRequestHandler(async () => await new Promise(() => {}))
    for (let index = 0; index < 33; index += 1) {
      requests.stdout.write(
        `${JSON.stringify({ jsonrpc: "2.0", id: index + 1, method: "item/commandExecution/requestApproval", params: {} })}\n`,
      )
    }
    await tick()
    expect(requestClient.isAlive()).toBe(false)
  })

  it("does not treat child.killed as exit and rejects failed orphan cleanup", async () => {
    const stubborn = fakeChild({ exitOnKill: false })
    const client = spawnCodexProtocolClient({
      command: "/fake/codex",
      shutdownTimeoutMs: 5,
      spawnProcess: () => stubborn.child,
    })
    await expect(client.close()).rejects.toThrow("did not exit after SIGKILL")
    expect(stubborn.kills).toEqual(["SIGTERM", "SIGKILL"])
  })
})

function fakeChild(options: { exitOnKill?: boolean } = {}) {
  const stdout = new PassThrough()
  const stderr = new PassThrough()
  const stdin = new PassThrough()
  const emitter = new EventEmitter()
  const kills: string[] = []
  const child = Object.assign(emitter, {
    stdout,
    stderr,
    stdin,
    exitCode: null as number | null,
    signalCode: null as NodeJS.Signals | null,
    killed: false,
    kill(signal = "SIGTERM") {
      kills.push(signal)
      child.killed = true
      if (options.exitOnKill !== false) {
        child.exitCode = 0
        emitter.emit("exit", 0, signal)
      }
      return true
    },
  }) as unknown as ChildProcessWithoutNullStreams
  return {
    child,
    stdout,
    stderr,
    stdin,
    kills,
    signalExit(signal: NodeJS.Signals) {
      child.signalCode = signal
      emitter.emit("exit", null, signal)
    },
  }
}

async function tick(): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve))
  await new Promise((resolve) => setImmediate(resolve))
}

describe("repairWorkerReplies", () => {
  it("removes the saved worker part and restores the complete parent reply", () => {
    const db = new Database(":memory:")
    try {
      db.exec(`CREATE TABLE agent_activity_events (
        sub_chat_id TEXT, run_id TEXT, provider_thread_id TEXT, kind TEXT,
        phase TEXT, redaction_state TEXT, privacy_class TEXT, payload_json TEXT
      )`)
      const insert = db.prepare(`INSERT INTO agent_activity_events
        VALUES ('chat', 'run', ?, ?, 'completed', 'none', 'public', ?)`)
      const prefix = "The parent’s own answer starts with a summary."
      const full = prefix + " It ends with the findings."
      const child = "The helper’s separate reply."
      insert.run("parent", "subagent", JSON.stringify({ agentId: "parent", label: "/root" }))
      insert.run("parent", "subagent", JSON.stringify({ agentId: "worker" }))
      insert.run("parent", "agent-text", JSON.stringify({ text: full }))
      insert.run("worker", "agent-text", JSON.stringify({ text: child }))
      const part = (text: string) => ({ type: "text", text })
      const message = {
        id: "assistant",
        role: "assistant",
        metadata: { transport: "codex-runtime", runId: "run" },
        parts: [part(prefix), part(child)],
      }
      const other = { id: "other", role: "assistant", parts: [part(child)] }
      const repairedIds: string[] = []

      const repaired = repairWorkerReplies(
        db,
        "chat",
        JSON.stringify([message, other]),
        repairedIds,
      )
      expect(JSON.parse(repaired)).toEqual([{ ...message, parts: [part(full)] }, other])
      expect(repairedIds).toEqual(["assistant"])
      expect(repairWorkerReplies(db, "chat", repaired)).toBe(repaired)
    } finally {
      db.close()
    }
  })
})
