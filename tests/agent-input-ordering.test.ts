// @vitest-environment jsdom

import { afterAll, expect, it, vi } from "vitest"
import { AgentInputLifecycleService } from "../src/main/lib/agent-input/service"
import type { AgentInputChunk } from "../src/shared/agent-input"
import {
  askUserQuestionResultsAtom,
  expiredUserQuestionsAtom,
  pendingUserQuestionsAtom,
} from "../src/renderer/features/agents/atoms"
import {
  applyAgentInputSnapshot,
  handleAgentInputChunk,
  runQuestionAction,
} from "../src/renderer/features/agents/lib/agent-input-transport"
import { appStore } from "../src/renderer/lib/jotai-store"

vi.hoisted(() => vi.stubGlobal("localStorage", { getItem: () => null }))
afterAll(() => vi.unstubAllGlobals())

it("reconciles delayed question snapshots and expirations with newer requests", async () => {
  vi.useFakeTimers()
  const lifecycle = new AgentInputLifecycleService()
  const context = { chatId: "workspace", subChatId: "chat" }
  const poll = () => {
    const { revision, requests } = lifecycle.snapshot()
    return {
      revision,
      entries: requests.map((entry) => ({ ...entry, parentChatId: context.chatId })),
    }
  }
  const start = (requestId: string, timeoutMs?: number) => {
    const chunks: AgentInputChunk[] = []
    const resolution = lifecycle.create(
      {
        requestId,
        chatId: context.subChatId,
        runId: requestId,
        origin: { harness: "claude-code" },
        capability: { mode: "native", sameRun: true },
        questions: [
          {
            id: "confirm",
            question: "Continue?",
            multiSelect: false,
            allowCustom: true,
            options: [],
          },
        ],
        status: "pending",
        createdAt: Date.now(),
      },
      { timeoutMs, onChunk: (chunk) => chunks.push(chunk) },
    )
    return { chunks, resolution }
  }
  const pending = () => appStore.get(pendingUserQuestionsAtom).get(context.subChatId)?.toolUseId
  const expired = () => appStore.get(expiredUserQuestionsAtom).get(context.subChatId)?.toolUseId

  try {
    const earlyEmptyPoll = poll()
    const first = start("first", 10)
    handleAgentInputChunk(first.chunks[0], context)
    applyAgentInputSnapshot(earlyEmptyPoll)
    expect(pending()).toBe("first")
    const current = poll()
    applyAgentInputSnapshot({
      ...current,
      entries: current.entries.map((entry) => ({ ...entry, parentChatId: null })),
    })
    expect(pending()).toBe("first")
    await vi.advanceTimersByTimeAsync(10)
    await expect(first.resolution).resolves.toMatchObject({ status: "expired" })

    const newer = start("newer")
    const waitingForNewer = poll()
    applyAgentInputSnapshot(waitingForNewer)
    expect(pending()).toBe("newer")
    lifecycle.skip("newer")
    await newer.resolution
    applyAgentInputSnapshot(poll())
    applyAgentInputSnapshot(waitingForNewer)
    handleAgentInputChunk(newer.chunks[0], context)
    handleAgentInputChunk(first.chunks[1], context)
    expect(pending()).toBeUndefined()
    expect(expired()).toBeUndefined()
    expect(appStore.get(askUserQuestionResultsAtom).get("first")).toMatch(/expired/i)

    const latest = start("latest", 10)
    applyAgentInputSnapshot(poll())
    await vi.advanceTimersByTimeAsync(10)
    await expect(latest.resolution).resolves.toMatchObject({ status: "expired" })
    applyAgentInputSnapshot(poll())
    handleAgentInputChunk(latest.chunks[1], context)
    expect(pending()).toBeUndefined()
    expect(expired()).toBe("latest")

    const snapshotFirst = start("snapshot-first")
    const beforeStream = poll()
    applyAgentInputSnapshot({
      ...beforeStream,
      entries: beforeStream.entries.map((entry) => ({ ...entry, parentChatId: null })),
    })
    expect(pending()).toBeUndefined()
    handleAgentInputChunk(snapshotFirst.chunks[0], context)
    expect(pending()).toBe("snapshot-first")
    lifecycle.skip("snapshot-first")
    await snapshotFirst.resolution
    applyAgentInputSnapshot(poll())
    expect(pending()).toBeUndefined()
  } finally {
    lifecycle.dispose()
    vi.useRealTimers()
  }
})

it("allows one answer or skip per request while preserving independent requests and retries", async () => {
  const active = new Set<string>()
  const delivery = Promise.withResolvers<void>()
  const first = runQuestionAction(active, "first", () => delivery.promise)
  const duplicate = vi.fn(async () => {})
  await expect(runQuestionAction(active, "first", duplicate)).resolves.toBe(false)
  expect(duplicate).not.toHaveBeenCalled()
  await expect(runQuestionAction(active, "second", async () => {})).resolves.toBe(true)
  delivery.reject(new Error("Offline"))
  await expect(first).rejects.toThrow("Offline")
  await expect(runQuestionAction(active, "first", duplicate)).resolves.toBe(true)
  expect(duplicate).toHaveBeenCalledOnce()
})
