import { toast } from "sonner"
import { getQueryKey } from "@trpc/react-query"
import type { ChatMode } from "../../../../shared/chat-mode"
import { getQueryClient } from "../../../contexts/TRPCProvider"
import { trpc, trpcClient } from "../../../lib/trpc"
import { RuntimeActivityChatChunkMapper } from "./runtime-activity-chat-chunks"
import { directRuntimeFinishMetadata, type DirectRuntimeUsage } from "./runtime-finish-metadata"
import { RuntimeResponseLabelFilter, RuntimeTextChatChunkMapper } from "./runtime-text-chat-chunks"
import {
  agentsLoginModalOpenAtom,
  claudeLoginModalConfigAtom,
  codexThreadVisibilityAtom,
  codexSummaryPreferencesAtom,
} from "../../../lib/atoms"
import { appStore } from "../../../lib/jotai-store"
import { createStreamChunkBatcher } from "../../../lib/stream-chunk-batcher"
import { pendingAuthRetryMessageAtom } from "../atoms"

const steerableRuns = new Map<string, string>()

export function getSteerableRun(subChatId: string) {
  return steerableRuns.get(subChatId)
}

export class DirectRuntimeAcknowledgmentError extends Error {
  constructor(
    readonly runId: string,
    message: string,
  ) {
    super(message)
  }
}

type DirectRuntimeHarness = "codex" | "claude-code" | "antigravity"
type RuntimeEffort = "minimal" | "none" | "low" | "medium" | "high" | "xhigh" | "max" | "ultra"

export async function createDirectRuntimeStream(input: {
  submittedAtMs?: number
  chatId: string
  subChatId: string
  harness: DirectRuntimeHarness
  prompt: string
  promptMessageId?: string
  model: string | null
  mode: ChatMode
  reasoningEffort: RuntimeEffort | null
  reasoningEnabled: boolean
  images: Array<{ base64Data: string; mediaType: string; filename?: string }>
  hotlineEnabled: boolean
  vaultContextGraphSelection?: {
    nodeIds: string[]
    expectedGenerationId: string
    expansion?: {
      depth: number
      direction: "outgoing" | "incoming" | "both"
      maxNodes: number
    }
  }
  abortSignal?: AbortSignal
}): Promise<ReadableStream<any> | null> {
  const resolution = await trpcClient.agentRuntimeChat.prepare
    .mutate({
      chatId: input.chatId,
      subChatId: input.subChatId,
      harness: input.harness,
      model: input.model,
      mode: input.mode,
      reasoningEffort: input.reasoningEffort,
      reasoningEnabled: input.reasoningEnabled,
    })
    .catch((error) => {
      if (input.harness === "claude-code" && isClaudeRuntimeAuthenticationError(error)) {
        showClaudeRuntimeAuthenticationRequired(input)
        throw new Error("Claude Code authentication required")
      }
      throw error
    })
  const preparedAtMs = Date.now()
  if (!resolution.direct) {
    refreshPinnedRuntimeSelection(input.chatId)
    return null
  }

  const runId = crypto.randomUUID()
  let cancelStream: (() => void) | null = null
  return new ReadableStream({
    start(controller) {
      let closed = false
      const chunks = createStreamChunkBatcher<any>({
        deliver: (batch) => {
          for (const chunk of batch) controller.enqueue(chunk)
        },
      })
      const activityMapper = new RuntimeActivityChatChunkMapper(runId)
      const textMapper = new RuntimeTextChatChunkMapper(
        runId,
        new RuntimeResponseLabelFilter(!input.hotlineEnabled),
      )
      let startedAtMs = Date.now()
      let latestUsage: DirectRuntimeUsage | undefined
      let subscription: { unsubscribe(): void } | null = null
      const clearSteering = () => {
        if (steerableRuns.get(input.subChatId) === runId) steerableRuns.delete(input.subChatId)
      }
      const close = () => {
        clearSteering()
        if (closed) return
        closed = true
        input.abortSignal?.removeEventListener("abort", abort)
        chunks.flush()
        try {
          controller.close()
        } catch {}
      }
      const fail = (error: Error) => {
        clearSteering()
        if (closed) return
        closed = true
        chunks.cancel()
        input.abortSignal?.removeEventListener("abort", abort)
        subscription?.unsubscribe()
        toast.error(`${runtimeLabel(input.harness)} Runtime stream ended with an error`, {
          description: error.message,
        })
        controller.error(error)
      }
      const failClaudeAuthentication = async () => {
        clearSteering()
        if (closed) return
        closed = true
        input.abortSignal?.removeEventListener("abort", abort)
        chunks.cancel()
        await trpcClient.agentRuntimeChat.cancel.mutate({ runId }).catch(() => undefined)
        subscription?.unsubscribe()
        showClaudeRuntimeAuthenticationRequired(input)
        controller.error(
          new DirectRuntimeAcknowledgmentError(runId, "Claude Code authentication required"),
        )
      }
      const handleClaudeAuthenticationFailure = () => {
        failClaudeAuthentication().catch(() => {
          console.warn("[direct-runtime-chat] Could not finish authentication failure cleanup.")
          controller.error(new Error("Claude Code authentication required"))
        })
      }
      function abort() {
        if (closed) return
        void trpcClient.agentRuntimeChat.cancel.mutate({ runId }).catch(() => undefined)
        subscription?.unsubscribe()
        for (const chunk of textMapper.finish()) chunks.push(chunk)
        for (const chunk of activityMapper.finish()) chunks.push(chunk)
        chunks.push({
          type: "message-metadata",
          messageMetadata: directRuntimeFinishMetadata({
            runId,
            harness: input.harness,
            startedAtMs,
            durationMs: Date.now() - startedAtMs,
            stoppedByUser: true,
            usage: latestUsage,
          }),
        })
        chunks.push({ type: "finish" })
        close()
      }
      cancelStream = abort
      if (input.abortSignal?.aborted) {
        abort()
        return
      }
      input.abortSignal?.addEventListener("abort", abort, { once: true })

      subscription = trpcClient.agentRuntimeChat.launch.subscribe(
        {
          submittedAtMs: input.submittedAtMs,
          preparedAtMs,
          expectedRuntimePreference: resolution.runtimePreference,
          runId,
          chatId: input.chatId,
          subChatId: input.subChatId,
          harness: input.harness,
          prompt: input.prompt,
          ...(input.images.length > 0 ? { images: input.images } : {}),
          ...(input.promptMessageId ? { promptMessageId: input.promptMessageId } : {}),
          model: input.model,
          mode: input.mode,
          reasoningEffort: input.reasoningEffort,
          reasoningEnabled: input.reasoningEnabled,
          ...(input.harness === "codex" && input.reasoningEnabled && input.model
            ? {
                codexSummaryStyle: appStore.get(codexSummaryPreferencesAtom)[
                  JSON.stringify([input.model, input.reasoningEffort])
                ],
              }
            : {}),
          codexThreadVisibility: appStore.get(codexThreadVisibilityAtom),
          ...(input.vaultContextGraphSelection
            ? { vaultContextGraphSelection: input.vaultContextGraphSelection }
            : {}),
        },
        {
          onData(event) {
            if (closed) return
            if (event.type === "launch-rejected") {
              const error = new Error(event.message)
              if (input.harness === "claude-code" && isClaudeRuntimeAuthenticationError(error))
                showClaudeRuntimeAuthenticationRequired(input)
              fail(error)
            } else if (event.type === "started") {
              if (input.harness !== "antigravity") steerableRuns.set(input.subChatId, runId)
              chunks.push({ type: "start", messageId: `reply-${runId}` })
              refreshPinnedRuntimeSelection(input.chatId)
              startedAtMs = Date.now()
            } else if (event.type === "assistant-text") {
              for (const chunk of activityMapper.beforeText()) chunks.push(chunk)
              for (const chunk of textMapper.map(event)) chunks.push(chunk)
            } else if (event.type === "activity-batch") {
              if (
                input.harness === "claude-code" &&
                hasClaudeRuntimeAuthenticationFailure(event.events)
              ) {
                handleClaudeAuthenticationFailure()
                return
              }
              const usage = event.events.findLast(
                (item) =>
                  item.kind === "usage" &&
                  item.phase === "snapshot" &&
                  item.payload.inputTokens != null,
              )
              if (usage?.kind === "usage") latestUsage = usage.payload
              const activityChunks = activityMapper.map(event.events)
              if (activityChunks.length > 0) {
                for (const chunk of activityChunks) chunks.push(chunk)
              }
              if (usage?.kind === "usage") {
                chunks.push({
                  type: "message-metadata",
                  messageMetadata: directRuntimeFinishMetadata({
                    runId,
                    harness: input.harness,
                    startedAtMs,
                    durationMs: Date.now() - startedAtMs,
                    usage: latestUsage,
                  }),
                })
              }
            } else if (event.type === "finished") {
              for (const chunk of textMapper.finish()) chunks.push(chunk)
              for (const chunk of activityMapper.finish()) chunks.push(chunk)
              chunks.push({
                type: "message-metadata",
                messageMetadata: directRuntimeFinishMetadata({
                  runId,
                  harness: input.harness,
                  startedAtMs,
                  durationMs: event.durationMs,
                  usage: latestUsage,
                }),
              })
              chunks.push({ type: "finish" })
              close()
            }
          },
          onError(error) {
            if (closed) return
            if (error.data?.code === "BAD_REQUEST") {
              fail(new Error(error.message))
              return
            }
            if (input.harness === "claude-code" && isClaudeRuntimeAuthenticationError(error)) {
              handleClaudeAuthenticationFailure()
              return
            }
            fail(new DirectRuntimeAcknowledgmentError(runId, error.message))
          },
          onComplete: close,
        },
      )
    },
    cancel() {
      cancelStream?.()
    },
  })
}

export function isClaudeRuntimeAuthenticationError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  return (
    /\b(authentication[ _-](?:required|failed)|not logged in|login required|invalid[ _-](?:api[ _-]?key|oauth|token)|(?:api[ _-]?key|oauth(?: token)?|access token|credentials?)\s+(?:is |are |has )?(?:missing|expired|invalid)|(?:missing|expired|invalid)\s+(?:api[ _-]?key|oauth(?: token)?|access token|credentials?))\b/i.test(
      message,
    ) ||
    /\b(?:api(?: error)?|http(?: error| status)?)\s*:?\s*401\b/i.test(message) ||
    /\b401\s+(?:unauthorized|authentication failed)\b/i.test(message) ||
    /(?:^|[^a-z0-9])\/login\b/i.test(message)
  )
}

export function hasClaudeRuntimeAuthenticationFailure(events: readonly unknown[]): boolean {
  return events.some((event) => {
    if (!event || typeof event !== "object") return false
    const activity = event as { kind?: unknown; phase?: unknown; payload?: unknown }
    if ((activity.kind !== "status" && activity.kind !== "warning") || activity.phase !== "failed")
      return false
    const payload = activity.payload
    if (!payload || typeof payload !== "object") return false
    const { code, message } = payload as { code?: unknown; message?: unknown }
    if (code === "auth-error") return true
    return isClaudeRuntimeAuthenticationError(
      [typeof code === "string" ? code : "", typeof message === "string" ? message : ""].join(" "),
    )
  })
}

function showClaudeRuntimeAuthenticationRequired(input: {
  subChatId: string
  prompt: string
  images: Array<{ base64Data: string; mediaType: string; filename?: string }>
}): void {
  appStore.set(pendingAuthRetryMessageAtom, {
    subChatId: input.subChatId,
    provider: "claude-code",
    prompt: input.prompt,
    ...(input.images.length > 0 ? { images: input.images } : {}),
    readyToRetry: false,
  })
  toast.error("Claude Code authentication required", {
    description:
      "Flapstack uses your local Claude Code credentials. Connect Claude Code, then retry this message.",
    duration: 12000,
    action: {
      label: "Connect",
      onClick: openClaudeLoginModal,
    },
  })
}

function openClaudeLoginModal(): void {
  appStore.set(claudeLoginModalConfigAtom, {
    hideCustomModelSettingsLink: true,
    autoStartAuth: true,
  })
  appStore.set(agentsLoginModalOpenAtom, true)
}

function refreshPinnedRuntimeSelection(chatId: string): void {
  const queryClient = getQueryClient()
  if (!queryClient) return
  queryClient
    .invalidateQueries({
      queryKey: getQueryKey(trpc.chats.get, { id: chatId }, "query"),
      exact: true,
    })
    .catch(() => {
      console.warn("[direct-runtime-chat] Could not refresh the pinned runtime selection.")
    })
}

export function splitCodexRuntimeModel(selection: string): {
  model: string
  effort: RuntimeEffort | null
} {
  const match = selection.trim().match(/^(.*)\/(minimal|none|low|medium|high|xhigh|max|ultra)$/i)
  if (!match) return { model: selection.trim(), effort: null }
  return { model: match[1], effort: match[2].toLowerCase() as RuntimeEffort }
}

function runtimeLabel(harness: DirectRuntimeHarness): string {
  if (harness === "antigravity") return "Gemini"
  return harness === "codex" ? "Codex" : "Claude Code"
}
