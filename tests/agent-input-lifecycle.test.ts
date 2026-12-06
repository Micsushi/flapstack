import { describe, expect, it, vi } from "vitest"
import { AgentInputLifecycleService } from "../src/main/lib/agent-input/service"
import type { AgentInputRequest } from "../src/shared/agent-input"

function request(overrides: Partial<AgentInputRequest> = {}): AgentInputRequest {
  return {
    requestId: "request-1",
    chatId: "chat-1",
    runId: "run-1",
    origin: { harness: "claude-code" },
    capability: { mode: "native", sameRun: true },
    questions: [
      {
        id: "question-1",
        question: "Continue?",
        options: [
          { id: "yes", label: "Yes" },
          { id: "no", label: "No" },
        ],
        multiSelect: false,
        allowCustom: true,
      },
    ],
    status: "pending",
    createdAt: 1,
    ...overrides,
  }
}

describe("agent input lifecycle", () => {
  it("interrupts a rejected registration without interrupting a replacement generation", async () => {
    const service = new AgentInputLifecycleService()
    const logs = vi.spyOn(console, "error").mockImplementation(() => {})
    try {
      const failed = service.create(request(), {
        async onChunk(chunk) {
          if (chunk.type === "agent-input-request") throw new Error("Delivery failed")
        },
      })
      await expect(failed).resolves.toMatchObject({ status: "interrupted" })
      expect(service.list()).toEqual([])

      let rejectDelivery!: (error: Error) => void
      const delivery = new Promise<void>((_resolve, reject) => {
        rejectDelivery = reject
      })
      const old = service.create(request(), {
        onChunk: (chunk) => (chunk.type === "agent-input-request" ? delivery : undefined),
      })
      service.cancel("request-1")
      await old
      const replacement = service.create(request({ runId: "replacement" }))
      rejectDelivery(new Error("Previous delivery failed"))
      await Promise.resolve()
      expect(service.list()).toMatchObject([{ runId: "replacement" }])
      expect(logs).toHaveBeenCalledTimes(2)
      service.skip("request-1")
      await expect(replacement).resolves.toMatchObject({ status: "skipped" })
    } finally {
      service.dispose()
      logs.mockRestore()
    }
  })

  it("settles despite rejected terminal delivery and continues notifying subscribers", async () => {
    const service = new AgentInputLifecycleService()
    const logs = vi.spyOn(console, "error").mockImplementation(() => {})
    const observer = vi.fn()
    const unsubscribeFailing = service.subscribe(async (event) => {
      if (event.status === "cancelled") throw new Error("Observer failed")
    })
    const unsubscribeObserver = service.subscribe(observer)
    try {
      const first = service.create(request(), {
        async onChunk(chunk) {
          if (chunk.type === "agent-input-status") throw new Error("Settlement delivery failed")
        },
      })
      const second = service.create(request({ requestId: "request-2", runId: "run-2" }))
      expect(service.cancelByChat("chat-1")).toBe(2)
      await expect(Promise.all([first, second])).resolves.toMatchObject([
        { status: "cancelled" },
        { status: "cancelled" },
      ])
      expect(service.list()).toEqual([])
      expect(observer.mock.calls.map(([event]) => event.status)).toEqual([
        "pending",
        "pending",
        "cancelled",
        "cancelled",
      ])
      expect(logs).toHaveBeenCalledTimes(3)
    } finally {
      unsubscribeFailing()
      unsubscribeObserver()
      service.dispose()
      logs.mockRestore()
    }
  })

  it("answers exactly once and never resumes twice", async () => {
    const service = new AgentInputLifecycleService()
    const result = service.create(request())
    expect(
      service.answer({
        requestId: "request-1",
        mode: "structured",
        answers: { "question-1": ["Yes"] },
        submittedAt: 2,
      }),
    ).toBe(true)
    expect(
      service.answer({
        requestId: "request-1",
        mode: "structured",
        answers: { "question-1": ["No"] },
        submittedAt: 3,
      }),
    ).toBe(false)
    await expect(result).resolves.toMatchObject({ status: "answered" })
  })

  it("supports independent pending requests across chats and serializes within a run", () => {
    const service = new AgentInputLifecycleService()
    void service.create(request())
    void service.create(request({ requestId: "request-2", chatId: "chat-2", runId: "run-2" }))
    expect(service.list()).toHaveLength(2)
    expect(() => service.create(request({ requestId: "request-3" }))).toThrow(/already has/i)
    service.dispose()
  })

  it("cleans up on abort, timeout, chat stop, and dispose", async () => {
    vi.useFakeTimers()
    const service = new AgentInputLifecycleService()
    const controller = new AbortController()
    const aborted = service.create(request(), { signal: controller.signal })
    controller.abort()
    await expect(aborted).resolves.toMatchObject({ status: "cancelled" })

    const expired = service.create(request({ requestId: "request-2", runId: "run-2" }), {
      timeoutMs: 10,
    })
    await vi.advanceTimersByTimeAsync(10)
    await expect(expired).resolves.toMatchObject({ status: "expired" })

    void service.create(request({ requestId: "request-3", runId: "run-3" }))
    expect(service.cancelByChat("chat-1")).toBe(1)
    expect(service.list()).toHaveLength(0)
    vi.useRealTimers()
  })
})
