import { describe, expect, it } from "vitest"
import {
  CodexProtocolDriftError,
  mapCodexNotification,
} from "../src/main/lib/agent-runtime/codex/events"
import { projectRuntimeActivityRows } from "../src/renderer/features/agents/runtime-activity/runtime-activity-model"
import { activity } from "./runtime-activity-test-helpers"

describe("direct Codex Runtime event mapping", () => {
  it("shows goal lifecycle states in Runtime Activity without exposing the objective", () => {
    const states = [
      ["active", "In progress"],
      ["paused", "Paused"],
      ["blocked", "Blocked"],
      ["usageLimited", "Usage limit reached"],
      ["budgetLimited", "Budget limit reached"],
      ["complete", "Complete"],
      ["futureState", "Status updated"],
    ]
    const source = [
      ...states.map(([status]) =>
        mapCodexNotification({
          method: "thread/goal/updated",
          params: { threadId: "goal-thread", goal: { status, objective: "private objective" } },
        }),
      ),
      mapCodexNotification({
        method: "thread/goal/cleared",
        params: { threadId: "goal-thread" },
      }),
    ].flat()

    expect(source.map((event) => event.providerThreadId)).toEqual(
      Array(source.length).fill("goal-thread"),
    )
    expect(JSON.stringify(source)).not.toContain("private objective")
    const rows = projectRuntimeActivityRows(
      source.map((event, index) =>
        activity(event.kind, event.payload, { ...event, sequence: index + 1 }),
      ),
    )
    expect(rows.map((row) => [row.label, row.content])).toEqual([
      ...states.map(([, message]) => ["Goal", message]),
      ["Goal", "Cleared"],
    ])
  })

  it("keeps each worker in a batch and its individual result under the parent", () => {
    const events = mapCodexNotification({
      method: "item/completed",
      params: {
        threadId: "parent",
        turnId: "turn",
        item: {
          type: "collabAgentToolCall",
          id: "call",
          tool: "wait",
          status: "completed",
          receiverThreadIds: ["first", "second"],
          agentsStates: {
            first: { status: "completed", message: "First assignment finished" },
            second: { status: "errored", message: "Second assignment failed" },
          },
        },
      },
    })
    expect(events).toMatchObject([
      {
        kind: "subagent",
        providerThreadId: "parent",
        payload: { agentId: "first", state: "completed", message: "First assignment finished" },
      },
      {
        kind: "subagent",
        providerThreadId: "parent",
        payload: { agentId: "second", state: "errored", message: "Second assignment failed" },
      },
    ])
  })

  it("fails closed on unknown execution and permission semantics", () => {
    expect(() =>
      mapCodexNotification({ method: "turn/futureExecution", params: { threadId: "thread-1" } }),
    ).toThrow(CodexProtocolDriftError)
    expect(() =>
      mapCodexNotification({ method: "item/futurePermission", params: { itemId: "item-1" } }),
    ).toThrow(CodexProtocolDriftError)

    const failed = mapCodexNotification({
      method: "error",
      params: {
        threadId: "thread-1",
        turnId: "turn-1",
        willRetry: false,
        error: { message: "TERMINAL_ERROR_A" },
      },
    })
    expect(failed).toMatchObject([
      { kind: "lifecycle", phase: "failed", payload: { detail: "TERMINAL_ERROR_A" } },
    ])
  })

  it("preserves current context usage and model window", () => {
    expect(
      mapCodexNotification({
        method: "thread/tokenUsage/updated",
        params: {
          threadId: "thread-1",
          turnId: "turn-1",
          tokenUsage: {
            last: {
              inputTokens: 42_057,
              cachedInputTokens: 39_680,
              outputTokens: 470,
              reasoningOutputTokens: 186,
            },
            modelContextWindow: 258_400,
          },
        },
      }),
    ).toMatchObject([
      {
        kind: "usage",
        payload: {
          inputTokens: 42_057,
          cachedTokens: 39_680,
          contextWindow: 258_400,
        },
      },
    ])
  })
})
