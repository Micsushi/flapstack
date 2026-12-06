// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest"

const prepare = vi.hoisted(() => vi.fn())
const launch = vi.hoisted(() => vi.fn())
const cancel = vi.hoisted(() => vi.fn())
const toastError = vi.hoisted(() => vi.fn())

vi.mock("../src/renderer/lib/trpc", () => ({
  trpc: {},
  trpcClient: {
    agentRuntimeChat: {
      prepare: { mutate: prepare },
      launch: { subscribe: launch },
      cancel: { mutate: cancel },
    },
  },
}))
vi.mock("../src/renderer/contexts/TRPCProvider", () => ({ getQueryClient: () => null }))
vi.mock("sonner", () => ({ toast: { error: toastError } }))

import {
  createDirectRuntimeStream,
  DirectRuntimeAcknowledgmentError,
} from "../src/renderer/features/agents/lib/direct-runtime-chat-transport"
import { pendingAuthRetryMessageAtom } from "../src/renderer/features/agents/atoms"
import { agentsLoginModalOpenAtom, claudeLoginModalConfigAtom } from "../src/renderer/lib/atoms"
import { appStore } from "../src/renderer/lib/jotai-store"

const input = {
  chatId: "chat",
  subChatId: "subchat",
  harness: "claude-code" as const,
  prompt: "Continue the task",
  model: "claude-opus-5-5",
  mode: "write" as const,
  reasoningEffort: "medium" as const,
  reasoningEnabled: true,
  images: [],
  hotlineEnabled: false,
}

afterEach(() => {
  prepare.mockReset()
  launch.mockReset()
  cancel.mockReset()
  toastError.mockReset()
  appStore.set(pendingAuthRetryMessageAtom, null)
  appStore.set(agentsLoginModalOpenAtom, false)
  appStore.set(claudeLoginModalConfigAtom, {})
})

it("retains the exact launched run when the direct subscription loses its acknowledgment", async () => {
  prepare.mockResolvedValueOnce({ direct: true })
  let observer: { onError(error: Error): void } | undefined
  const unsubscribe = vi.fn()
  launch.mockImplementationOnce((_input, nextObserver) => {
    observer = nextObserver
    return { unsubscribe }
  })

  const stream = await createDirectRuntimeStream({
    ...input,
    harness: "codex",
    model: null,
    prompt: "Keep this accepted turn.",
    promptMessageId: "fixture-accepted-prompt",
  })
  const read = stream!.getReader().read()
  expect(launch).toHaveBeenCalledOnce()
  const attempt = launch.mock.calls[0]![0]
  expect(attempt).toMatchObject({
    runId: expect.any(String),
    prompt: "Keep this accepted turn.",
    promptMessageId: "fixture-accepted-prompt",
  })

  observer!.onError(new Error("Fixture connection closed before acknowledgment"))
  await expect(read).rejects.toBeInstanceOf(DirectRuntimeAcknowledgmentError)
  await expect(read).rejects.toMatchObject({ runId: attempt.runId })
  expect(unsubscribe).toHaveBeenCalledOnce()
  expect(cancel).not.toHaveBeenCalled()
  expect(launch).toHaveBeenCalledOnce()
})

describe("direct Claude Runtime authentication", () => {
  it("routes an authentication readiness failure into the existing login and retry flow", async () => {
    prepare.mockRejectedValueOnce(
      new Error("Claude Code authentication required. Connect Claude Code, then retry."),
    )

    await expect(createDirectRuntimeStream(input)).rejects.toThrow(
      "Claude Code authentication required",
    )
    expect(appStore.get(pendingAuthRetryMessageAtom)).toEqual({
      subChatId: "subchat",
      provider: "claude-code",
      prompt: "Continue the task",
      readyToRetry: false,
    })
    expect(toastError).toHaveBeenCalledWith(
      "Claude Code authentication required",
      expect.objectContaining({
        action: expect.objectContaining({ label: "Connect" }),
      }),
    )

    const toastOptions = toastError.mock.calls[0]?.[1] as { action: { onClick(): void } }
    toastOptions.action.onClick()
    expect(appStore.get(agentsLoginModalOpenAtom)).toBe(true)
    expect(appStore.get(claudeLoginModalConfigAtom)).toEqual({
      hideCustomModelSettingsLink: true,
      autoStartAuth: true,
    })
  })

  it("cancels a mid-run Claude authentication failure before exposing retry", async () => {
    prepare.mockResolvedValueOnce({ direct: true })
    let observer: { onData(event: unknown): void } | undefined
    const unsubscribe = vi.fn()
    launch.mockImplementationOnce((_input, nextObserver) => {
      observer = nextObserver
      return { unsubscribe }
    })
    let finishCancellation: (() => void) | undefined
    cancel.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        finishCancellation = resolve
      }),
    )

    const stream = await createDirectRuntimeStream(input)
    const read = stream!.getReader().read()
    observer!.onData({
      type: "activity-batch",
      events: [
        {
          kind: "warning",
          phase: "failed",
          payload: { code: "authentication_failed", message: "Please run /login" },
        },
      ],
    })

    expect(cancel).toHaveBeenCalledOnce()
    expect(unsubscribe).not.toHaveBeenCalled()
    expect(appStore.get(pendingAuthRetryMessageAtom)).toBeNull()

    finishCancellation!()
    await expect(read).rejects.toThrow("Claude Code authentication required")
    expect(unsubscribe).toHaveBeenCalledOnce()
    expect(cancel.mock.invocationCallOrder[0]).toBeLessThan(unsubscribe.mock.invocationCallOrder[0])
    expect(appStore.get(pendingAuthRetryMessageAtom)).toMatchObject({
      subChatId: "subchat",
      provider: "claude-code",
      prompt: "Continue the task",
      readyToRetry: false,
    })
  })
})
